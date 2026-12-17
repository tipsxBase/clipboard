//! The main view owns the collection. Workers receive a single JSON value,
//! never record IDs, revisions, database handles or authorization parameters.
use super::{local, PluginHost};
use crate::db::{plugin_collection::CollectionRequest, Database};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use tauri::Manager;

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pub key: String,
    pub revision: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Summary {
    key: String,
    revision: String,
    summary: String,
}

fn namespace(id: &str, digest: &str) -> String {
    // IDs cannot contain '/' and the digest is verified against the exact
    // installed source. A local developer cannot claim an official namespace.
    format!("local/{id}/{digest}")
}

fn manage(
    root: &Path,
    host: &PluginHost,
    db: &Database,
    id: &str,
    digest: &str,
    request: CollectionRequest,
) -> Result<Value> {
    let _guard = host.1.lock().map_err(|_| "host")?;
    local::authorized_collection(root, id, digest)?;
    // Only a validated event may replace content. New records start uninitialized.
    match &request {
        CollectionRequest::Update { .. } => return Err("denied"),
        CollectionRequest::Create { value, .. } if value != "null" => return Err("denied"),
        _ => (),
    }
    db.collection(&namespace(id, digest), request)
}

#[tauri::command]
pub async fn plugin_view_collection(
    webview: tauri::Webview,
    id: String,
    digest: String,
    request: CollectionRequest,
) -> std::result::Result<Value, &'static str> {
    if webview.label() != "main" {
        return Err("denied");
    }
    tauri::async_runtime::spawn_blocking(move || {
        let app = webview.state::<crate::state::AppState>();
        manage(
            app.storage_paths.root(),
            &webview.state::<PluginHost>(),
            &app.db,
            &id,
            &digest,
            request,
        )
    })
    .await
    .map_err(|_| "worker")?
}

pub(super) struct Record<'a> {
    db: &'a Database,
    namespace: String,
    header: Summary,
}

impl<'a> Record<'a> {
    // Called inside the grant lock before the worker starts.
    pub(super) fn load(
        db: &'a Database,
        id: &str,
        digest: &str,
        target: Target,
        event: &mut super::Event,
    ) -> Result<Self> {
        if !event.state.is_null() || event.action.is_some() != target.revision.is_some() {
            return Err("invalid_event");
        }
        let namespace = namespace(id, digest);
        let mut doc = db.collection(&namespace, CollectionRequest::Get { key: target.key })?;
        if target
            .revision
            .as_ref()
            .is_some_and(|v| doc["revision"] != *v)
        {
            return Err("conflict");
        }
        event.state =
            serde_json::from_str(doc["value"].as_str().ok_or("corrupt")?).map_err(|_| "corrupt")?;
        doc["value"].take();
        let header = serde_json::from_value(doc).map_err(|_| "corrupt")?;
        Ok(Self {
            db,
            namespace,
            header,
        })
    }

    // Called only after rechecking both the job and the grant. The database
    // compares the revision in its write transaction, including after restart.
    pub(super) fn finish(self, state: &Value, save: bool) -> Result<Summary> {
        let row = self.header;
        if !save {
            let current = self.db.collection(
                &self.namespace,
                CollectionRequest::Get {
                    key: row.key.clone(),
                },
            )?;
            if current["revision"] != row.revision {
                return Err("conflict");
            }
            return Ok(row);
        }
        let result = self.db.collection(
            &self.namespace,
            CollectionRequest::Update {
                key: row.key,
                revision: row.revision,
                summary: row.summary,
                value: serde_json::to_string(state).map_err(|_| "invalid_view")?,
            },
        )?;
        serde_json::from_value(result).map_err(|_| "storage")
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::{
        crypto::Crypto,
        plugins::{
            archive,
            local::Action,
            package,
            standalone::{dispatch, Event},
        },
    };
    use serde_json::json;
    use std::sync::Arc;

    const ID: &str = "example.checklist";
    fn source() -> String {
        let archive::Package::Standalone(src) = archive::decode_with(
            include_bytes!("../../../../plugin-sdk/example.checklist.clpx"),
            None,
        )
        .unwrap() else {
            panic!()
        };
        src
    }

    fn database(root: &Path) -> Database {
        Database::new(
            root.join("data.db"),
            Arc::new(Crypto::new(root.join("key"))),
        )
        .unwrap()
    }
    fn install(root: &Path, host: &PluginHost, source: String) -> String {
        let digest = package::digest(&source);
        local::apply(root, host, Some(Action::Install { source }), None).unwrap();
        assert!(local::authorized_collection(root, ID, &digest).is_err());
        local::apply(
            root,
            host,
            Some(Action::Enable {
                id: ID.into(),
                digest: digest.clone(),
            }),
            None,
        )
        .unwrap();
        digest
    }
    fn call(
        root: &Path,
        host: &PluginHost,
        db: &Database,
        digest: &str,
        r: Value,
    ) -> Result<Value> {
        manage(
            root,
            host,
            db,
            ID,
            digest,
            serde_json::from_value(r).unwrap(),
        )
    }
    fn create() -> Value {
        json!({"op":"create","summary":"私人列表","value":"null"})
    }
    fn listing() -> Value {
        json!({"op":"list","query":"","sort":"recent","offset":0,"limit":25})
    }
    fn input(action: Option<&str>) -> Event {
        serde_json::from_value(json!({"state":null,"values":{"title":"记得归档"},"action":action}))
            .unwrap()
    }
    fn target(row: &Value) -> Target {
        Target {
            key: row["key"].as_str().unwrap().to_owned(),
            revision: row["revision"].as_str().map(str::to_owned),
        }
    }

    #[test]
    fn manages_only_its_approved_content_and_retains_data_on_reinstall() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let host = PluginHost::default();
        let db = database(root);
        let digest = install(root, &host, source());
        let api = |r| call(root, &host, &db, &digest, r);
        assert!(local::authorized_view(root, ID, &digest).is_err());
        assert!(local::authorized(root, ID, &digest).is_err());
        assert!(api(json!({"op":"create","summary":"abc","value":"1"})).is_err());
        let row = api(create()).unwrap();
        let key = &row["key"];
        let get = || json!({"op":"get","key":key});
        let page = api(listing()).unwrap();
        assert_eq!(page["items"][0], row);
        let renamed =
            api(json!({"op":"rename","key":key,"revision":row["revision"],"summary":"第二个标题"}))
                .unwrap();
        assert_eq!(
            api(json!({"op":"delete","key":key,"revision":row["revision"]})),
            Err("conflict")
        );
        let copy = api(
            json!({"op":"duplicate","key":key,"revision":renamed["revision"],"summary":"副本"}),
        )
        .unwrap();
        assert_ne!(key, &copy["key"]);
        api(json!({"op":"delete","key":copy["key"],"revision":copy["revision"]})).unwrap();
        assert_eq!(api(listing()).unwrap()["total"], 1);
        let other = source().replace(ID, "example.other");
        let other_hash = package::digest(&other);
        local::apply(root, &host, Some(Action::Install { source: other }), None).unwrap();
        local::apply(
            root,
            &host,
            Some(Action::Enable {
                id: "example.other".into(),
                digest: other_hash.clone(),
            }),
            None,
        )
        .unwrap();
        assert_eq!(
            manage(
                root,
                &host,
                &db,
                "example.other",
                &other_hash,
                serde_json::from_value(get()).unwrap()
            ),
            Err("missing")
        );
        let newer = install(root, &host, source().replace("1.1.0", "1.1.1"));
        assert!(api(listing()).is_err());
        assert_eq!(call(root, &host, &db, &newer, get()), Err("missing"));
        local::apply(
            root,
            &host,
            Some(Action::Switch {
                id: ID.into(),
                version: "1.1.0".into(),
            }),
            None,
        )
        .unwrap();
        assert!(api(get()).is_err());
        local::apply(
            root,
            &host,
            Some(Action::Enable {
                id: ID.into(),
                digest: digest.clone(),
            }),
            None,
        )
        .unwrap();
        assert_eq!(api(get()).unwrap()["summary"], "第二个标题");
        local::apply(root, &host, Some(Action::Uninstall { id: ID.into() }), None).unwrap();
        assert!(api(get()).is_err());
        assert_eq!(install(root, &host, source()), digest);
        assert_eq!(api(get()).unwrap()["summary"], "第二个标题");
    }

    #[test]
    fn rejected_frames_conflicts_and_revocation_never_commit() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let host = PluginHost::default();
        let db = database(root);
        let hash = install(root, &host, source());
        let api = |r| call(root, &host, &db, &hash, r).unwrap();
        let row = api(create());
        let key = &row["key"];
        let reply =
            json!({"state":["discard me"],"blocks":[{"type":"text","text":"ok"}]}).to_string();
        let result = dispatch(
            root,
            &host,
            ID.into(),
            hash.clone(),
            input(Some("add")),
            Some((&db, target(&row))),
            |_, _, _| Ok(r#"{"state":1,"blocks":[]}"#.into()),
        );
        assert!(matches!(result, Err("invalid_view")));
        let result = dispatch(
            root,
            &host,
            ID.into(),
            hash.clone(),
            input(Some("add")),
            Some((&db, target(&row))),
            |_, input, _| {
                let data: Value = serde_json::from_str(&input).unwrap();
                assert_eq!(
                    data,
                    json!({"state":null,"action":"add","values":{"title":"记得归档"}})
                );
                api(
                    json!({"op":"rename","key":key,"revision":row["revision"],"summary":"concurrent"}),
                );
                Ok(reply.clone())
            },
        );
        assert!(matches!(result, Err("conflict")));
        let current = api(json!({"op":"get","key":key}));
        assert_eq!(current["value"], "null");
        let result = dispatch(
            root,
            &host,
            ID.into(),
            hash.clone(),
            input(Some("add")),
            Some((&db, target(&current))),
            |_, _, _| {
                local::apply(root, &host, Some(Action::Disable { id: ID.into() }), None).unwrap();
                Ok(reply)
            },
        );
        assert!(matches!(result, Err("stale")));
        local::apply(
            root,
            &host,
            Some(Action::Enable {
                id: ID.into(),
                digest: hash.clone(),
            }),
            None,
        )
        .unwrap();
        assert_eq!(api(json!({"op":"get","key":key})), current);
    }

    #[test]
    #[ignore = "requires a built debug Clipo worker and macOS sandbox"]
    fn real_checklist_reopens_in_a_fresh_host() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let binary = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("clipo");
        let worker = |source, input, stop| {
            crate::plugins::runtime::supervise(
                std::process::Command::new(&binary),
                source,
                input,
                stop,
            )
        };
        let host = PluginHost::default();
        let db = database(root);
        let hash = install(root, &host, source());
        let row = call(root, &host, &db, &hash, create()).unwrap();
        let mut header = target(&row);
        for action in ["add", "toggle-0"] {
            let frame = dispatch(
                root,
                &host,
                ID.into(),
                hash.clone(),
                input(Some(action)),
                Some((&db, header)),
                worker,
            )
            .unwrap();
            let next = frame.record.unwrap();
            header = Target {
                key: next.key,
                revision: Some(next.revision),
            };
        }
        let copy = call(
            root,
            &host,
            &db,
            &hash,
            json!({"op":"duplicate","key":row["key"],"revision":header.revision,"summary":"副本"}),
        )
        .unwrap();
        dispatch(
            root,
            &host,
            ID.into(),
            hash.clone(),
            input(Some("clear")),
            Some((&db, target(&copy))),
            worker,
        )
        .unwrap();
        drop(db);
        drop(host);
        let raw = rusqlite::Connection::open(root.join("data.db")).unwrap();
        let (title, body): (String, String) = raw
            .query_row(
                "SELECT summary,value FROM plugin_private WHERE key=?",
                [row["key"].as_str().unwrap()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(!title.contains("私人列表") && !body.contains("记得归档"));
        drop(raw);
        let db = database(root);
        let host = PluginHost::default();
        for (key, expected) in [
            (header.key, json!([{"title":"记得归档","done":true}])),
            (copy["key"].as_str().unwrap().into(), json!([])),
        ] {
            let mut event = input(None);
            event.values.clear();
            let frame = dispatch(
                root,
                &host,
                ID.into(),
                hash.clone(),
                event,
                Some((
                    &db,
                    Target {
                        key,
                        revision: None,
                    },
                )),
                worker,
            )
            .unwrap();
            assert_eq!(frame.state, expected);
            let raw = serde_json::to_value(frame).unwrap();
            assert_eq!(raw["blocks"][2]["value"], "");
        }
    }
}
