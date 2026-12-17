//! Only an opaque device identifier goes into SQLite. All connection details,
//! scope and unlock material belong to one local OS credential.
use super::*;
use keyring::Entry;
use zeroize::{Zeroize, Zeroizing};

const UNAVAILABLE: &str = "System credential store unavailable";
const INVALID: &str = "Saved sync session unavailable";
const SERVICE: &str = "Clipo.sync.v1";

fn entry(device: &str) -> Res<Entry> {
    if !cfg!(any(
        target_os = "macos",
        target_os = "windows",
        target_os = "linux"
    )) || !is_id(device)
    {
        return Err(UNAVAILABLE.into());
    }
    Entry::new(SERVICE, device).map_err(|_| UNAVAILABLE.into())
}

#[derive(Serialize, Deserialize)]
struct Profile {
    device: String,
    settings: Settings,
    manifest: Vec<u8>,
    key: [u8; 32],
}
impl Drop for Profile {
    fn drop(&mut self) {
        self.key.zeroize();
        self.settings.app_password.zeroize();
        self.settings.secret_key.zeroize();
    }
}

impl Database {
    pub fn resume_device(&self) -> Res<Option<String>> {
        self.conn
            .lock()
            .unwrap()
            .query_row("SELECT device FROM sync_resume WHERE slot=1", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(sql)
    }
    fn disable_resume(&self) -> Res<Option<String>> {
        // Disable startup first, even when the keychain is currently locked.
        let device = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                "DELETE FROM sync_resume WHERE slot=1 RETURNING device",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(sql)?;
        Ok(device)
    }
    pub async fn forget_sync(&self) -> Res<()> {
        if let Some(device) = self.disable_resume()? {
            tokio::task::spawn_blocking(move || remove(&entry(&device)?))
                .await
                .map_err(|_| UNAVAILABLE)??;
        }
        Ok(())
    }
}

fn remove(item: &Entry) -> Res<()> {
    match item.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(UNAVAILABLE.into()),
    }
}
impl Session {
    fn profile(&self) -> Res<Profile> {
        let mut settings = Settings {
            enabled: true,
            history: self.streams.contains(&"history"),
            chat: self.streams.contains(&"chat"),
            ..Default::default()
        };
        match &self.store {
            Store::Folder(dir) => {
                settings.provider = "folder".into();
                settings.folder = dir.to_str().ok_or(INVALID)?.into();
            }
            Store::Http(_, _, source) => {
                settings.provider = source.provider.clone();
                match source.provider.as_str() {
                    "webdav" => {
                        settings.url = source.url.clone();
                        settings.user = source.user.clone();
                        settings.app_password = source.app_password.clone();
                    }
                    "s3" => {
                        settings.endpoint = source.endpoint.clone();
                        settings.region = source.region.clone();
                        settings.bucket = source.bucket.clone();
                        settings.prefix = source.prefix.clone();
                        settings.access_key = source.access_key.clone();
                        settings.secret_key = source.secret_key.clone();
                    }
                    _ => return Err(INVALID.into()),
                }
            }
        }
        Ok(Profile {
            device: self.device.clone(),
            settings,
            manifest: self.manifest.clone(),
            key: self.vault.0,
        })
    }
    pub async fn remember(&self) -> Res<()> {
        let profile = self.profile()?;
        let db = self.db.clone();
        tokio::task::spawn_blocking(move || {
            let item = entry(&profile.device)?;
            profile.save(&db, &item)
        })
        .await
        .map_err(|_| UNAVAILABLE)?
    }
    pub async fn restore(db: Arc<Database>, root: PathBuf) -> Res<Option<Self>> {
        let Some(device) = db.resume_device()? else {
            return Ok(None);
        };
        tokio::task::spawn_blocking(move || {
            let item = entry(&device)?;
            Self::load(db, &root, &item).map(Some)
        })
        .await
        .map_err(|_| UNAVAILABLE)?
    }
    fn load(db: Arc<Database>, root: &Path, item: &Entry) -> Res<Self> {
        let bytes = Zeroizing::new(item.get_secret().map_err(|_| UNAVAILABLE)?);
        let mut profile: Profile = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        let manifest: Manifest = serde_json::from_slice(&profile.manifest).map_err(|_| INVALID)?;
        let settings = std::mem::take(&mut profile.settings);
        if !settings.enabled
            || !is_id(&manifest.id)
            || db.resume_device()?.as_ref() != Some(&profile.device)
        {
            return Err(INVALID.into());
        }
        let mut streams = vec!["core"];
        if settings.history {
            streams.push("history")
        }
        if settings.chat {
            streams.push("chat")
        }
        {
            let c = db.conn.lock().unwrap();
            for stream in &streams {
                let found=c.query_row("SELECT EXISTS(SELECT 1 FROM sync_state s JOIN sync_active a USING(repository)
                    WHERE s.repository=? AND s.device=? AND a.stream=?)",params![manifest.id,profile.device,stream],|r|r.get::<_,bool>(0)).map_err(sql)?;
                if !found {
                    return Err(INVALID.into());
                }
            }
        }
        // Never create or rebind a repository on startup. run() compares the
        // exact saved manifest before the first transfer, even after a retry.
        Ok(Self {
            db,
            store: Store::new(settings, root)?,
            repo: manifest.id,
            device: profile.device.clone(),
            vault: Vault(profile.key),
            images: root.join("images"),
            streams,
            manifest: std::mem::take(&mut profile.manifest),
        })
    }
}
impl Profile {
    fn save(&self, db: &Database, item: &Entry) -> Res<()> {
        let bytes = Zeroizing::new(serde_json::to_vec(self).map_err(|_| INVALID)?);
        item.set_secret(&bytes).map_err(|_| UNAVAILABLE)?;
        if let Err(error) = db.conn.lock().unwrap().execute(
            "INSERT OR REPLACE INTO sync_resume VALUES(1,?)",
            [&self.device],
        ) {
            let _ = remove(item);
            return Err(sql(error));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use keyring::mock::MockCredential;
    fn open(dir: &Path) -> Arc<Database> {
        Arc::new(
            Database::new(
                dir.join("test.db"),
                Arc::new(crate::crypto::Crypto::new(dir.join("test.key"))),
            )
            .unwrap(),
        )
    }
    fn mock() -> Entry {
        Entry::new_with_credential(Box::<MockCredential>::default())
    }
    fn deny(item: &Entry) {
        item.get_credential()
            .downcast_ref::<MockCredential>()
            .unwrap()
            .set_error(keyring::Error::Invalid(
                "locked".into(),
                "fixture-secret".into(),
            ))
    }
    #[test]
    fn restart_uses_saved_scope_and_pins_manifest() {
        tauri::async_runtime::block_on(async {
            let local = tempfile::tempdir().unwrap();
            let remote = tempfile::tempdir().unwrap();
            let root = local.path();
            let item = mock();
            let db = open(root);
            assert_eq!(db.resume_device().unwrap(), None);
            let session = Session::connect(
                db.clone(),
                root,
                Settings {
                    enabled: true,
                    provider: "folder".into(),
                    folder: remote.path().to_str().unwrap().into(),
                    password: "fixture-repository-password".into(),
                    history: true,
                    chat: false,
                    ..Default::default()
                },
                true,
            )
            .await
            .unwrap();
            let profile = session.profile().unwrap();
            deny(&item);
            assert_eq!(profile.save(&db, &item).unwrap_err(), UNAVAILABLE);
            assert!(db.resume_device().unwrap().is_none());
            profile.save(&db, &item).unwrap();
            let encoded = item.get_secret().unwrap();
            assert!(!String::from_utf8_lossy(&encoded).contains("fixture-repository-password"));
            drop(profile);
            drop(session);
            drop(db);
            let db = open(root);
            deny(&item);
            assert_eq!(
                Session::load(db.clone(), root, &item).err().unwrap(),
                UNAVAILABLE
            );
            assert!(db.resume_device().unwrap().is_some());
            let resumed = Session::load(db.clone(), root, &item).unwrap();
            assert_eq!(resumed.streams, ["core", "history"]);
            db.create_knowledge_group("New".into(), None, None).unwrap();
            assert_eq!(resumed.run().await.unwrap(), 1);
            std::fs::write(remote.path().join(MANIFEST), b"other repository").unwrap();
            db.create_knowledge_group("Pending".into(), None, None)
                .unwrap();
            assert!(resumed.run().await.is_err());
            assert_eq!(resumed.store.list().await.unwrap().len(), 2);
            assert_eq!(db.disable_resume().unwrap(), Some(resumed.device.clone()));
            assert!(Session::load(db, root, &item).is_err());
            remove(&item).unwrap();
            assert!(matches!(item.get_secret(), Err(keyring::Error::NoEntry)));
        });
    }
    #[test]
    fn provider_secrets_are_scoped_and_never_written_to_sqlite() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let db = open(root);
        let repo = vault::random_id();
        let device = queue::bind(&db.conn.lock().unwrap(), &repo, false, true).unwrap();
        for provider in ["webdav", "s3"] {
            let store = Store::new(
                Settings {
                    provider: provider.into(),
                    url: "https://example.invalid/dav".into(),
                    user: "fixture-user".into(),
                    app_password: "fixture-webdav".into(),
                    endpoint: "https://example.invalid".into(),
                    access_key: "access".into(),
                    secret_key: "fixture-s3".into(),
                    region: "test".into(),
                    bucket: "bucket".into(),
                    ..Default::default()
                },
                root,
            )
            .unwrap();
            let session=Session{db:db.clone(),repo:repo.clone(),device:device.clone(),vault:Vault([42;32]),store,
                images:root.join("images"),streams:vec!["core","chat"],manifest:serde_json::to_vec(&serde_json::json!({"version":1,"id":repo,"salt":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"wrapped":[]})).unwrap()};
            let item = mock();
            session.profile().unwrap().save(&db, &item).unwrap();
            let raw = String::from_utf8(item.get_secret().unwrap()).unwrap();
            assert_eq!(raw.contains("fixture-webdav"), provider == "webdav");
            assert_eq!(raw.contains("fixture-s3"), provider == "s3");
            let restored = Session::load(db.clone(), root, &item).unwrap();
            assert_eq!(restored.streams, ["core", "chat"]);
            item.set_secret(b"invalid").unwrap();
            assert!(Session::load(db.clone(), root, &item).is_err());
        }
        drop(db);
        let raw = std::fs::read(root.join("test.db")).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("fixture-"));
    }
}
