//! Only validated, inert data crosses from the script worker to the host UI.
pub mod records;
use super::{local, runtime, PluginHost};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::Manager;

pub(super) type Jobs = Mutex<HashMap<String, Arc<AtomicBool>>>;
const MAX_STATE: usize = 64 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    state: Value,
    action: Option<String>,
    values: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Block {
    Heading {
        text: String,
    },
    Text {
        text: String,
    },
    Field {
        key: String,
        label: String,
        value: String,
    },
    Button {
        key: String,
        label: String,
    },
    Check {
        key: String,
        label: String,
        checked: bool,
    },
    List {
        items: Vec<String>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Frame {
    state: Value,
    blocks: Vec<Block>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    record: Option<records::Summary>,
}

fn valid_key(key: &str) -> bool {
    key.len() <= 64
        && key.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn valid_state(state: &Value) -> bool {
    serde_json::to_vec(state).is_ok_and(|v| v.len() <= MAX_STATE)
}
fn encode(event: Event) -> Result<String, &'static str> {
    if !valid_state(&event.state)
        || event.values.len() > 16
        || event.action.as_deref().is_some_and(|key| !valid_key(key))
        || event
            .values
            .iter()
            .any(|(k, v)| !valid_key(k) || v.encode_utf16().count() > 2048)
    {
        return Err("invalid_event");
    }
    let input = serde_json::to_string(&event).map_err(|_| "invalid_event")?;
    if input.len() > runtime::MAX_INPUT {
        return Err("size");
    }
    Ok(input)
}

fn decode(raw: &str) -> Result<Frame, &'static str> {
    if raw.len() > runtime::MAX_INPUT {
        return Err("size");
    }
    let frame: Frame = serde_json::from_str(raw).map_err(|_| "invalid_view")?;
    if !valid_state(&frame.state) || !(1..=128).contains(&frame.blocks.len()) {
        return Err("invalid_view");
    }
    let mut keys = HashSet::new();
    let mut fields = 0;
    for block in &frame.blocks {
        let valid = match block {
            Block::Text { text } | Block::Heading { text } => text.len() <= 8192,
            Block::List { items } => items.len() <= 100 && items.iter().all(|s| s.len() <= 1024),
            Block::Field { key, label, .. }
            | Block::Button { key, label }
            | Block::Check { key, label, .. } => {
                if let Block::Field { value, .. } = block {
                    fields += 1;
                    if fields > 16 || value.encode_utf16().count() > 2048 {
                        return Err("invalid_view");
                    }
                }
                valid_key(key)
                    && keys.insert(key)
                    && !label.trim().is_empty()
                    && label.len() <= 1024
            }
        };
        if !valid {
            return Err("invalid_view");
        }
    }
    Ok(frame)
}

fn dispatch(
    root: &Path,
    host: &PluginHost,
    id: String,
    digest: String,
    mut event: Event,
    target: Option<(&crate::db::Database, records::Target)>,
    run: impl FnOnce(String, String, Arc<AtomicBool>) -> Result<String, String>,
) -> Result<Frame, &'static str> {
    let save = event.action.is_some();
    let authorize = if target.is_some() {
        local::authorized_collection
    } else {
        local::authorized_view
    };
    let stop = Arc::new(AtomicBool::new(false));
    let (source, input, record) = {
        let mut jobs = host.1.lock().map_err(|_| "host")?;
        let source = authorize(root, &id, &digest)?;
        let record = target
            .map(|(db, target)| records::Record::load(db, &id, &digest, target, &mut event))
            .transpose()?;
        let input = encode(event)?;
        if let Some(old) = jobs.insert(id.clone(), stop.clone()) {
            old.store(true, Ordering::Release);
        }
        (source, input, record)
    };
    // Never hold the installation lock while waiting on the isolated process.
    let result = run(source, input, stop.clone())
        .map_err(|_| "execution_failed")
        .and_then(|raw| decode(&raw));
    let mut jobs = host.1.lock().map_err(|_| "host")?;
    if !jobs
        .get(&id)
        .is_some_and(|current| Arc::ptr_eq(current, &stop))
    {
        return Err("stale");
    }
    jobs.remove(&id);
    authorize(root, &id, &digest)?;
    let mut frame = result?;
    if let Some(record) = record {
        frame.record = Some(record.finish(&frame.state, save)?);
    }
    Ok(frame)
}

#[tauri::command]
pub async fn plugin_view_event(
    webview: tauri::Webview,
    id: String,
    digest: String,
    event: Event,
    record: Option<records::Target>,
) -> Result<Frame, &'static str> {
    if webview.label() != "main" {
        return Err("denied");
    }
    if !cfg!(target_os = "macos") {
        return Err("unsupported");
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = webview.state::<crate::state::AppState>();
        dispatch(
            state.storage_paths.root(),
            &webview.state::<PluginHost>(),
            id,
            digest,
            event,
            record.map(|target| (state.db.as_ref(), target)),
            runtime::run,
        )
    })
    .await
    .map_err(|_| "worker")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::{archive, package};
    use serde_json::json;

    fn script() -> String {
        let archive::Package::Standalone(source) = archive::decode_with(
            include_bytes!("../../../plugin-sdk/fixtures/checklist-1.0.0.clpx"),
            None,
        )
        .unwrap() else {
            panic!()
        };
        source
    }

    #[test]
    fn manifest_and_legacy_admission_are_distinct() {
        let source = script();
        assert!(local::is_view(&source).unwrap());
        assert!(local::validate_source(&source).is_err());
        for bad in [
            source.replace("example.checklist", "clipo.canvas"),
            source.replace("standalone", "collection"),
            source.replace("workspace.view", "selectedText"),
            source.replace("workspace.view", "workspace.view\",\"storage.private"),
            source.replace("panels-top-left", "unknown"),
            source.replace("任务清单", "\u{202e}spoof"),
        ] {
            assert!(local::is_view(&bad).is_err());
        }
    }

    #[test]
    fn only_bounded_host_controls_can_be_displayed() {
        let check =
            |blocks: Value| decode(&json!({"state":null,"blocks":blocks}).to_string()).is_ok();
        assert!(check(
            json!([{"type":"list","items":["a","b"]},{"type":"text","text":"<b>plain text</b>"}])
        ));
        assert!(!check(json!([])));
        for bad in [
            json!({"type":"html","text":"<iframe>"}),
            json!({"type":"button","key":"a","label":"click","url":"file:///"}),
            json!({"type":"button","key":"__proto__","label":"click"}),
            json!({"type":"field","key":"a","label":"input","value":"a".repeat(2049)}),
            json!({"type":"list","items":vec!["x";101]}),
        ] {
            assert!(!check(json!([bad])));
        }
        assert!(!check(
            json!([{"type":"button","key":"a","label":"add"},{"type":"check","key":"a","label":"done","checked":true}])
        ));
        assert!(encode(Event {
            action: None,
            state: json!("x".repeat(MAX_STATE)),
            values: BTreeMap::new()
        })
        .is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn installation_grants_only_the_view_and_revokes_pending_results() {
        use local::Action;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let host = PluginHost::default();
        let id = "example.checklist".to_owned();
        let source = script();
        let hash = package::digest(&source);
        let change = |action| local::apply(root, &host, Some(action), None).unwrap();
        let install = change(Action::Install {
            source: source.clone(),
        });
        let entry = &serde_json::to_value(install).unwrap()[0];
        assert_eq!(entry["enabled"], false);
        assert_eq!(entry["contributes"]["activity"]["title"], "任务清单");
        assert!(local::authorized_view(root, &id, &hash).is_err());
        let enable = || {
            change(Action::Enable {
                id: id.clone(),
                digest: hash.clone(),
            });
        };
        enable();
        assert!(local::authorized(root, &id, &hash).is_err());
        let event = || Event {
            action: None,
            state: Value::Null,
            values: BTreeMap::new(),
        };
        let reply = r#"{"blocks":[{"type":"heading","text":"Tasks"}],"state":[]}"#;
        assert!(dispatch(
            root,
            &host,
            id.clone(),
            hash.clone(),
            event(),
            None,
            |s, input, _| {
                assert_eq!(s, source);
                assert_eq!(
                    serde_json::from_str::<Value>(&input).unwrap(),
                    json!({"state":null,"values":{},"action":null})
                );
                Ok(reply.into())
            }
        )
        .is_ok());
        let result = dispatch(
            root,
            &host,
            id.clone(),
            hash.clone(),
            event(),
            None,
            |_, _, stop| {
                change(Action::Disable { id: id.clone() });
                enable();
                assert!(stop.load(Ordering::Acquire));
                Ok(reply.into())
            },
        );
        assert!(matches!(result, Err("stale")));
        change(Action::Install {
            source: source.replace("1.0.0", "1.0.1"),
        });
        assert!(local::authorized_view(root, &id, &hash).is_err());
        change(Action::Switch {
            id: id.clone(),
            version: "1.0.0".into(),
        });
        assert!(local::authorized_view(root, &id, &hash).is_err());
        enable();
        change(Action::Uninstall { id: id.clone() });
        assert!(local::authorized_view(root, &id, &hash).is_err());
        let text = include_str!("../../../website/static/plugins/line-count.js");
        change(Action::Install {
            source: text.into(),
        });
        change(Action::Enable {
            id: "example.line-count".into(),
            digest: package::digest(text),
        });
        assert!(
            local::authorized_view(root, "example.line-count", &package::digest(text)).is_err()
        );
    }
}
