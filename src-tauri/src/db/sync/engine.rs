use super::{
    super::Database,
    data::Event,
    store::{Settings, Store},
    vault::{Manifest, Vault},
    *,
};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
#[path = "credentials.rs"]
mod credentials;
const MANIFEST: &str = "clipo-v1.json";
pub struct Session {
    pub db: Arc<Database>,
    pub store: Store,
    pub repo: String,
    device: String,
    vault: Vault,
    images: PathBuf,
    pub streams: Vec<&'static str>,
    manifest: Vec<u8>,
}
fn cursor(c: &Connection, repo: &str, stream: &str, device: &str) -> Res<u64> {
    Ok(c.query_row(
        "SELECT sequence FROM sync_cursor WHERE repository=? AND stream=? AND device=?",
        params![repo, stream, device],
        |r| r.get(0),
    )
    .optional()
    .map_err(sql)?
    .unwrap_or(0))
}
fn advance(c: &Connection, repo: &str, stream: &str, device: &str, n: u64) -> Res<()> {
    c.execute(
        "INSERT OR REPLACE INTO sync_cursor VALUES(?,?,?,?)",
        params![repo, stream, device, n],
    )
    .map_err(sql)?;
    Ok(())
}
pub async fn probe(settings: Settings, root: &Path) -> Res<bool> {
    let store = Store::new(settings, root)?;
    let names = store.list().await?;
    if names.is_empty() {
        return Ok(true);
    }
    let m: Manifest =
        serde_json::from_slice(&store.get(MANIFEST).await?).map_err(|_| "Unknown repository")?;
    if !is_id(&m.id) {
        return Err("Unknown repository".into());
    }
    Ok(false)
}
impl Session {
    pub async fn connect(
        db: Arc<Database>,
        root: &Path,
        mut settings: Settings,
        create: bool,
    ) -> Res<Self> {
        if !settings.enabled || settings.password.is_empty() {
            return Err("Enable sync and enter the repository password".into());
        }
        let mut streams = vec!["core"];
        let (history, chat) = (settings.history, settings.chat);
        if history {
            streams.push("history")
        }
        if chat {
            streams.push("chat")
        }
        let password = std::mem::take(&mut settings.password);
        let store = Store::new(settings, root)?;
        Self::bind(db, root, store, password, streams, create).await
    }
    async fn bind(
        db: Arc<Database>,
        root: &Path,
        store: Store,
        password: String,
        streams: Vec<&'static str>,
        create: bool,
    ) -> Res<Self> {
        let password = zeroize::Zeroizing::new(password);
        let (history, chat) = (streams.contains(&"history"), streams.contains(&"chat"));
        let (manifest, repo, vault) = if create {
            if !store.list().await?.is_empty() {
                return Err("Choose an empty repository".into());
            }
            let (m, vault) = Manifest::create(&password)?;
            let bytes = serde_json::to_vec(&m).map_err(|_| "Invalid manifest")?;
            if !store.create(MANIFEST, &bytes).await? {
                return Err("Repository already exists".into());
            }
            (bytes, m.id, vault)
        } else {
            let bytes = store.get(MANIFEST).await?;
            let m: Manifest = serde_json::from_slice(&bytes).map_err(|_| "Unknown repository")?;
            let vault = m.unlock(&password)?;
            (bytes, m.id, vault)
        };
        // An identical conditional PUT tests no-overwrite support without changing content.
        if store.create(MANIFEST, &manifest).await? {
            return Err("Storage lacks conditional writes".into());
        }
        let device = {
            let mut c = db.conn.lock().unwrap();
            let tx = c.transaction().map_err(sql)?;
            let device = queue::bind(&tx, &repo, history, chat).map_err(sql)?;
            tx.commit().map_err(sql)?;
            device
        };
        Ok(Self {
            db,
            store,
            repo,
            device,
            vault,
            images: root.join("images"),
            streams,
            manifest,
        })
    }
    fn pending(&self, stream: &str) -> Res<Option<(u64, Vec<u8>)>> {
        self.db
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT seq,data FROM sync_pending WHERE repository=? AND stream=?",
                params![self.repo, stream],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(sql)
    }
    async fn prepare(&self, stream: &str) -> Res<Option<(u64, Vec<u8>)>> {
        if let Some(saved) = self.pending(stream)? {
            return Ok(Some(saved));
        }
        let (n, mut drafts) = {
            let c = self.db.conn.lock().unwrap();
            let seq = cursor(&c, &self.repo, stream, &self.device)? + 1;
            (
                seq,
                data::drafts(&c, &self.repo, stream, &self.device, seq)?,
            )
        };
        if drafts.is_empty() {
            return Ok(None);
        }
        for (_, e) in &mut drafts {
            assets::transfer(e, &self.store, &self.vault, &self.images, true).await?;
        }
        let name = format!("{}-{stream}-{n}.enc", self.device);
        let raw = serde_json::to_vec(&drafts.iter().map(|(_, e)| e).collect::<Vec<_>>())
            .map_err(|_| "Invalid batch")?;
        let bytes = self.vault.seal(&name, &raw)?;
        if bytes.len() > store::MAX {
            return Err("Batch too large".into());
        }
        let mut c = self.db.conn.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        for (revision, e) in &drafts {
            if tx
                .execute("DELETE FROM sync_outbox WHERE revision=?", [revision])
                .map_err(sql)?
                != 1
            {
                return Err("Local changes pending retry".into());
            }
            data::save_head(&tx, &self.repo, e)?;
        }
        tx.execute(
            "INSERT INTO sync_pending VALUES(?,?,?,?)",
            params![self.repo, stream, n, bytes],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)?;
        Ok(Some((n, bytes)))
    }
    async fn push(&self, stream: &str) -> Res<usize> {
        let mut sent = 0;
        while let Some((seq, bytes)) = self.prepare(stream).await? {
            let name = format!("{}-{stream}-{seq}.enc", self.device);
            if !self.store.create(&name, &bytes).await? && self.store.get(&name).await? != bytes {
                return Err("Device sequence collision".into());
            }
            let mut c = self.db.conn.lock().unwrap();
            let tx = c.transaction().map_err(sql)?;
            advance(&tx, &self.repo, stream, &self.device, seq)?;
            tx.execute(
                "DELETE FROM sync_pending WHERE repository=? AND stream=?",
                params![self.repo, stream],
            )
            .map_err(sql)?;
            tx.commit().map_err(sql)?;
            sent += 1;
        }
        Ok(sent)
    }
    async fn pull(&self, stream: &str, device: &str, seq: u64, name: &str) -> Res<usize> {
        let at = cursor(&self.db.conn.lock().unwrap(), &self.repo, stream, device)?;
        if at >= seq {
            return Ok(0);
        }
        if at + 1 != seq {
            return Err("Waiting for earlier batch".into());
        }
        let raw = self.vault.open(name, &self.store.get(name).await?)?;
        let mut events: Vec<Event> =
            serde_json::from_slice(&raw).map_err(|_| "Invalid encrypted batch")?;
        for e in &mut events {
            if e.writer != format!("{device}-{stream}-{seq}")
                || e.clock.get(&format!("{device}-{stream}")) != Some(&seq)
                || (stream == "chat") != (e.table == "chat")
                || (stream == "history" && e.table != "history")
                || (e.table == "history"
                    && !e.body.is_null()
                    && !(e.body["kind"] == "text" || e.body["kind"] == "image"))
            {
                return Err("Unexpected batch contents".into());
            }
            assets::transfer(e, &self.store, &self.vault, &self.images, false).await?;
        }
        events.sort_by_key(|e| match (e.table.as_str(), e.body.is_null()) {
            ("knowledge_groups" | "collections", false) => 0,
            ("knowledge_groups" | "collections", true) => 2,
            _ => 1,
        });
        let mut c = self.db.conn.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        tx.execute("INSERT INTO sync_muted VALUES(1)", [])
            .map_err(sql)?;
        let mut changed = vec![];
        for e in &events {
            if tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sync_outbox WHERE repository=? AND uuid=?)",
                    params![self.repo, e.uuid],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(sql)?
            {
                return Err("Local changes pending retry".into());
            }
            if data::apply(&tx, &self.repo, e)? {
                changed.push(e)
            }
        }
        for e in changed {
            data::links(&tx, e)?;
        }
        data::resolve_links(&tx)?;
        advance(&tx, &self.repo, stream, device, seq)?;
        tx.execute("DELETE FROM sync_muted", []).map_err(sql)?;
        tx.commit().map_err(sql)?;
        Ok(1)
    }
    pub async fn run(&self) -> Res<usize> {
        if self.store.get(MANIFEST).await? != self.manifest {
            return Err("Repository identity changed".into());
        }
        let mut entries = vec![];
        for name in self.store.list().await? {
            if name == MANIFEST || name.starts_with("image-") {
                continue;
            }
            let parts: Vec<_> = name.strip_suffix(".enc").unwrap_or("").split('-').collect();
            if parts.len() != 3 || !is_id(parts[0]) {
                return Err("Unexpected repository file or conflict".into());
            }
            if !self.streams.contains(&parts[1]) {
                continue;
            }
            let seq = parts[2].parse::<u64>().map_err(|_| "Invalid sequence")?;
            entries.push((parts[1].to_owned(), parts[0].to_owned(), seq, name))
        }
        let mut count = 0;
        let mut error = None;
        let mut blocked = vec![];
        for stream in &self.streams {
            match self.push(stream).await {
                Ok(n) => count += n,
                Err(reason) => {
                    blocked.push(*stream);
                    error = Some(reason)
                }
            }
        }
        entries.sort();
        for (stream, dev, n, name) in entries {
            if dev == self.device || blocked.contains(&stream.as_str()) {
                continue;
            }
            match self.pull(&stream, &dev, n, &name).await {
                Ok(k) => count += k,
                Err(err) => error = Some(err),
            }
        }
        if let Some(err) = error {
            return Err(err);
        }
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn open(root: &Path) -> Arc<Database> {
        fs::create_dir_all(root.join("images")).unwrap();
        Arc::new(
            Database::new(
                root.join("app.db"),
                Arc::new(crate::crypto::Crypto::new(root.join("secret"))),
            )
            .unwrap(),
        )
    }
    fn config(dir: &Path) -> Settings {
        Settings {
            enabled: true,
            provider: "folder".into(),
            folder: dir.to_string_lossy().into_owned(),
            password: "test fixture".into(),
            history: true,
            chat: true,
            ..Default::default()
        }
    }
    fn count(db: &Database, q: &str) -> usize {
        db.conn
            .lock()
            .unwrap()
            .query_row(q, [], |r| r.get(0))
            .unwrap()
    }
    #[test]
    fn two_devices_resume_conflict_and_replay() {
        tauri::async_runtime::block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            let (a, b, share) = (root.join("a"), root.join("b"), root.join("repo"));
            fs::create_dir(&share).unwrap();
            let db = open(&a);
            let g = db
                .create_knowledge_group("Group".into(), None, None)
                .unwrap();
            for t in ["First", "Second"] {
                db.create_knowledge_item(
                    t.into(),
                    "".into(),
                    "[[First]]".into(),
                    Some(g.id),
                    "manual".into(),
                    None,
                    vec![],
                    None,
                )
                .unwrap();
            }
            let left = Session::connect(db.clone(), &a, config(&share), true)
                .await
                .unwrap();
            let (seq, cipher) = left.prepare("core").await.unwrap().unwrap();
            left.store
                .create(&format!("{}-core-{seq}.enc", left.device), &cipher)
                .await
                .unwrap();
            drop(left);
            drop(db);
            let left = Session::connect(open(&a), &a, config(&share), false)
                .await
                .unwrap();
            assert_eq!(left.run().await.unwrap(), 1);
            let peer = open(&b);
            let group = peer
                .create_knowledge_group("Other".into(), None, None)
                .unwrap();
            peer.create_knowledge_item(
                "Unrelated".into(),
                "".into(),
                "".into(),
                Some(group.id),
                "manual".into(),
                None,
                vec![],
                None,
            )
            .unwrap();
            let right = Session::connect(peer, &b, config(&share), false)
                .await
                .unwrap();
            assert_eq!(right.run().await.unwrap(), 2);
            assert_eq!(
                count(&right.db, "SELECT count(*) FROM knowledge_item_links"),
                2
            );
            assert_eq!(right.run().await.unwrap(), 0);
            for (session, text) in [(&left, "mac"), (&right, "win")] {
                session
                    .db
                    .conn
                    .lock()
                    .unwrap()
                    .execute(
                        "UPDATE knowledge_items SET content=? WHERE title='First'",
                        [text],
                    )
                    .unwrap();
            }
            left.run().await.unwrap();
            right.run().await.unwrap();
            left.run().await.unwrap();
            for session in [&left, &right] {
                assert_eq!(count(&session.db,"SELECT count(DISTINCT content) FROM knowledge_items WHERE title LIKE 'First%'"),2);
                assert_eq!(session.run().await.unwrap(), 0);
            }
            assert_eq!(
                right
                    .pull("core", &left.device, 4, "missing.enc")
                    .await
                    .unwrap_err(),
                "Waiting for earlier batch"
            );
            assert_eq!(
                cursor(
                    &right.db.conn.lock().unwrap(),
                    &right.repo,
                    "core",
                    &left.device
                )
                .unwrap(),
                2
            );
            let session = serde_json::json!({"id":"test-session","title":"Shared"});
            left.db
                .stage_chat(
                    &session,
                    &[serde_json::json!({"type":"user","id":"a","text":"/knowledge?source=1"})],
                )
                .unwrap();
            left.run().await.unwrap();
            right.run().await.unwrap();
            assert_eq!(
                right.db.received_chats().unwrap()[0]["messages"][0]["text"],
                "/knowledge?source=2"
            );
            left.db.stage_chat(&serde_json::json!({"id":"test-session","title":"Renamed","time":{"archived":2}}),&[]).unwrap();
            left.run().await.unwrap();
            right.run().await.unwrap();
            let updated = right.db.received_chats().unwrap();
            assert_eq!(updated.len(), 1);
            assert_eq!(updated[0]["title"], "Renamed");
            assert_eq!(updated[0]["archived"], true);
            left.db.forget_chat("test-session").unwrap();
            left.run().await.unwrap();
            right.run().await.unwrap();
            assert!(right.db.received_chats().unwrap().is_empty());
            left.db
                .conn
                .lock()
                .unwrap()
                .execute("DELETE FROM knowledge_items WHERE title='Second'", [])
                .unwrap();
            right
                .db
                .conn
                .lock()
                .unwrap()
                .execute(
                    "UPDATE knowledge_items SET content='recovered' WHERE title='Second'",
                    [],
                )
                .unwrap();
            left.run().await.unwrap();
            right.run().await.unwrap();
            left.run().await.unwrap();
            for s in [&left, &right] {
                assert_eq!(
                    count(
                        &s.db,
                        "SELECT count(*) FROM knowledge_items WHERE title='Second'"
                    ),
                    0
                );
                assert_eq!(
                    count(
                        &s.db,
                        "SELECT count(*) FROM knowledge_items WHERE content='recovered'"
                    ),
                    1
                );
            }
            let file = a.join("images/test.png");
            fs::write(&file, b"\x89PNG\r\n\x1a\n").unwrap();
            left.db.conn.lock().unwrap().execute("INSERT INTO history(content,kind,timestamp) VALUES(?1,'image','a'),(?1,'image','b')",[file.to_str().unwrap()]).unwrap();
            left.db.conn.lock().unwrap().execute_batch("INSERT INTO history(content,kind,timestamp,is_sensitive) VALUES('private','text','',1),('public','text','',0)").unwrap();
            left.run().await.unwrap();
            let names = left.store.list().await.unwrap();
            assert_eq!(names.iter().filter(|s| s.starts_with("image-")).count(), 1);
            let mirror = root.join("mirror");
            fs::create_dir(&mirror).unwrap();
            for n in &names {
                if !n.starts_with("image-") {
                    fs::copy(share.join(n), mirror.join(n)).unwrap();
                }
            }
            let mut right = right;
            right.store = Store::Folder(mirror.clone());
            assert!(right.run().await.is_err());
            assert_eq!(count(&right.db, "SELECT count(*) FROM history"), 0);
            for n in &names {
                if n.starts_with("image-") {
                    fs::copy(share.join(n), mirror.join(n)).unwrap();
                }
            }
            right.run().await.unwrap();
            assert_eq!(count(&right.db, "SELECT count(*) FROM history"), 3);
            assert_eq!(
                count(
                    &right.db,
                    "SELECT count(*) FROM history WHERE content='private'"
                ),
                0
            );
            assert_eq!(right.run().await.unwrap(), 0);
            left.db
                .conn
                .lock()
                .unwrap()
                .execute("UPDATE history SET is_snippet=1 WHERE content='public'", [])
                .unwrap();
            left.run().await.unwrap();
            for n in left.store.list().await.unwrap() {
                if !mirror.join(&n).exists() {
                    fs::copy(share.join(&n), mirror.join(n)).unwrap();
                }
            }
            right.run().await.unwrap();
            assert_eq!(
                count(
                    &right.db,
                    "SELECT count(*) FROM history WHERE content='public' AND is_snippet=1"
                ),
                1
            );
            fs::write(mirror.join(MANIFEST), b"different").unwrap();
            assert!(right.run().await.is_err());
        })
    }

    #[test]
    fn protocol_tests_two_http_peers() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use tiny_http::{Response, Server};
        tauri::async_runtime::block_on(async {
            for provider in ["webdav", "s3"] {
                let server = Server::http("127.0.0.1:0").unwrap();
                let base = reqwest::Url::parse(&format!("http://{}/bucket/", server.server_addr()))
                    .unwrap();
                let stop = Arc::new(AtomicBool::new(false));
                let flag = stop.clone();
                let worker = std::thread::spawn(move || {
                    let mut objects = std::collections::BTreeMap::<String, Vec<u8>>::new();
                    while !flag.load(Ordering::Relaxed) {
                        let Some(mut request) = server
                            .recv_timeout(std::time::Duration::from_millis(50))
                            .unwrap()
                        else {
                            continue;
                        };
                        let key = request
                            .url()
                            .split('?')
                            .next()
                            .unwrap()
                            .strip_prefix("/bucket/")
                            .unwrap()
                            .to_owned();
                        let (code, bytes) = match request.method().as_str() {
                            "PROPFIND" => {
                                let mut body = "<multistatus><href>/bucket/</href>".to_string();
                                for name in objects.keys() {
                                    body.push_str(&format!("<href>/bucket/{name}</href>"))
                                }
                                (207, (body + "</multistatus>").into_bytes())
                            }
                            "GET" if key.is_empty() => {
                                let mut body = "<ListBucketResult><IsTruncated>false</IsTruncated>"
                                    .to_string();
                                for name in objects.keys() {
                                    body.push_str(&format!("<Key>{name}</Key>"))
                                }
                                (200, (body + "</ListBucketResult>").into_bytes())
                            }
                            "GET" => (200, objects.get(&key).unwrap().clone()),
                            "PUT" if objects.contains_key(&key) => (412, vec![]),
                            "PUT" => {
                                let mut bytes = vec![];
                                request.as_reader().read_to_end(&mut bytes).unwrap();
                                assert!(!String::from_utf8_lossy(&bytes).contains("private-note"));
                                objects.insert(key, bytes);
                                (201, vec![])
                            }
                            _ => panic!("Unexpected request"),
                        };
                        request
                            .respond(Response::from_data(bytes).with_status_code(code))
                            .unwrap();
                    }
                });
                let root = tempfile::tempdir().unwrap();
                let new_store = || {
                    Store::Http(
                        reqwest::Client::builder().no_proxy().build().unwrap(),
                        base.clone(),
                        Box::new(Settings {
                            provider: provider.into(),
                            prefix: "p/".into(),
                            user: "test".into(),
                            region: "test".into(),
                            access_key: "test".into(),
                            secret_key: "fixture".into(),
                            ..Default::default()
                        }),
                    )
                };
                let a = root.path().join("a");
                let b = root.path().join("b");
                let contender = root.path().join("other");
                let (first, second) = tokio::join!(
                    Session::bind(
                        open(&a),
                        &a,
                        new_store(),
                        "fixture".into(),
                        vec!["core", "history", "chat"],
                        true
                    ),
                    Session::bind(
                        open(&contender),
                        &contender,
                        new_store(),
                        "fixture".into(),
                        vec!["core", "history", "chat"],
                        true
                    )
                );
                let (left, a) = match (first, second) {
                    (Ok(winner), Err(_)) => (winner, a),
                    (Err(_), Ok(winner)) => (winner, contender),
                    _ => panic!("Exactly one device must initialize the repository"),
                };
                let group = left
                    .db
                    .create_knowledge_group("Notes".into(), None, None)
                    .unwrap();
                left.db
                    .create_knowledge_item(
                        "private-note".into(),
                        "".into(),
                        "body".into(),
                        Some(group.id),
                        "manual".into(),
                        None,
                        vec![],
                        None,
                    )
                    .unwrap();
                left.db.conn.lock().unwrap().execute_batch("INSERT INTO history(content,kind,timestamp) VALUES('private-note','text','')").unwrap();
                left.run().await.unwrap();
                let peer = open(&b);
                let right = Session::bind(
                    peer.clone(),
                    &b,
                    new_store(),
                    "fixture".into(),
                    vec!["core"],
                    false,
                )
                .await
                .unwrap();
                assert_eq!(right.run().await.unwrap(), 1);
                assert_eq!(count(&peer, "SELECT count(*) FROM history"), 0);
                let right = Session::bind(
                    peer.clone(),
                    &b,
                    new_store(),
                    "fixture".into(),
                    vec!["core", "history", "chat"],
                    false,
                )
                .await
                .unwrap();
                assert_eq!(right.run().await.unwrap(), 1);
                assert_eq!(count(&peer, "SELECT count(*) FROM history"), 1);
                assert_eq!(right.run().await.unwrap(), 0);
                for s in [&left, &right] {
                    s.db.conn
                        .lock()
                        .unwrap()
                        .execute("UPDATE knowledge_items SET content=?", [&s.device])
                        .unwrap();
                    s.db.stage_chat(
                        &serde_json::json!({"id":"session","title":"private-note"}),
                        &[serde_json::json!({"id":"u","type":"user","text":"private-note"})],
                    )
                    .unwrap();
                }
                let image = a.join("images/p.png");
                fs::write(&image, b"\x89PNG\r\n\x1a\n").unwrap();
                left.db
                    .conn
                    .lock()
                    .unwrap()
                    .execute(
                        "INSERT INTO history(content,kind,timestamp) VALUES(?,'image','')",
                        [image.to_str().unwrap()],
                    )
                    .unwrap();
                left.run().await.unwrap();
                right.run().await.unwrap();
                left.run().await.unwrap();
                for s in [&left, &right] {
                    assert_eq!(count(&s.db, "SELECT count(*) FROM knowledge_items"), 2);
                    assert_eq!(s.db.received_chats().unwrap().len(), 1);
                    assert_eq!(
                        count(&s.db, "SELECT count(*) FROM history WHERE kind='image'"),
                        1
                    );
                }
                stop.store(true, Ordering::Relaxed);
                worker.join().unwrap();
            }
        });
    }
}
