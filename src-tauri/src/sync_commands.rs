use crate::{
    db::sync::{
        engine::{probe, Session},
        store::{Settings, Store},
    },
    opencode_chat,
    state::AppState,
};
use serde_json::{json, Value};
use tauri::{Emitter, Manager};
use tokio::sync::Mutex;

#[derive(Default)]
pub struct Controller {
    session: Mutex<Option<Session>>,
    wake: tokio::sync::Notify,
    status: std::sync::Mutex<Option<Result<String, String>>>,
}
fn check(window: &tauri::Window) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Open the main window".into());
    }
    Ok(())
}
async fn run(app: &tauri::AppHandle, s: &Session) -> Result<usize, String> {
    let chat = if s.streams.contains(&"chat") {
        opencode_chat::stage_sync_history(
            &app.state::<AppState>(),
            &app.state::<opencode_chat::ChatControl>(),
        )
        .await
    } else {
        Ok(())
    };
    let count = s.run().await?;
    if count > 0 {
        let _ = app.emit("sync-changed", count);
        let _ = app.emit("clipboard-update", Value::Null);
    }
    chat.map_err(|_| "Chat unavailable. Other data synchronized".to_string())?;
    Ok(count)
}
fn record(ctrl: &Controller, result: Result<usize, String>) -> Result<usize, String> {
    *ctrl.status.lock().unwrap() = Some(match &result {
        Ok(_) => Ok(chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()),
        Err(e) => Err(e.clone()),
    });
    result
}
pub fn foreground(app: &tauri::AppHandle) {
    if let Some(ctrl) = app.try_state::<Controller>() {
        ctrl.wake.notify_one();
    }
}
pub fn install(app: &tauri::AppHandle) {
    app.manage(Controller::default());
    app.manage(Preview::default());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let ctrl = app.state::<Controller>();
        {
            let mut guard = ctrl.session.lock().await;
            let state = app.state::<AppState>();
            if guard.is_none() {
                if let Ok(Some(session)) =
                    Session::restore(state.db.clone(), state.storage_paths.root().to_owned()).await
                {
                    *guard = Some(session);
                    ctrl.wake.notify_one();
                }
            }
        }
        let mut delay = 60;
        loop {
            let ctrl = app.state::<Controller>();
            let _ =
                tokio::time::timeout(std::time::Duration::from_secs(delay), ctrl.wake.notified())
                    .await;
            let Ok(guard) = ctrl.session.try_lock() else {
                continue;
            };
            if let Some(session) = guard.as_ref() {
                let result = record(&ctrl, run(&app, session).await);
                delay = if result.is_err() {
                    (delay * 2).min(600)
                } else {
                    60
                };
            } else {
                delay = 60
            }
        }
    });
}
#[tauri::command]
pub async fn sync_action(
    window: tauri::Window,
    action: String,
    settings: Option<Settings>,
) -> Result<Value, String> {
    check(&window)?;
    let app = window.app_handle();
    let ctrl = app.state::<Controller>();
    let state = app.state::<AppState>();
    if action == "test" {
        return Ok(
            json!({"empty":probe(settings.ok_or("Missing settings")?,state.storage_paths.root()).await?}),
        );
    }
    let mut guard = ctrl.session.lock().await;
    match action.as_str() {
        "status" => {
            let session = guard.as_ref();
            let (provider, path) = match session.map(|s| &s.store) {
                Some(Store::Folder(path)) => ("folder", path.to_str()),
                Some(Store::Http(_, _, settings)) => (settings.provider.as_str(), None),
                None => ("", None),
            };
            let result = ctrl.status.lock().unwrap();
            return Ok(json!({
                "saved": state.db.resume_device()?.is_some(),
                "active": session.is_some(),
                "provider": provider,
                "folder": provider == "folder",
                "path": path,
                "history": session.is_some_and(|s| s.streams.contains(&"history")),
                "chat": session.is_some_and(|s| s.streams.contains(&"chat")),
                "last": result.as_ref().and_then(|r| r.as_ref().ok()),
                "error": result.as_ref().and_then(|r| r.as_ref().err()),
            }));
        }
        "stop" => {
            *guard = None;
            *ctrl.status.lock().unwrap() = None;
            state.db.forget_sync().await?;
            return Ok(Value::Null);
        }
        "restore" => {
            if guard.is_some() {
                return Err("Already unlocked".into());
            }
            *guard =
                Session::restore(state.db.clone(), state.storage_paths.root().to_owned()).await?;
        }
        "create" | "join" => {
            if guard.is_some() {
                return Err("Stop the current session first".into());
            }
            if state.db.resume_device()?.is_some() {
                return Err("Stop the saved session first".into());
            }
            *guard = Some(
                Session::connect(
                    state.db.clone(),
                    state.storage_paths.root(),
                    settings.ok_or("Missing settings")?,
                    action == "create",
                )
                .await?,
            );
            // A locked or unsupported credential store must not disable manual sync.
            if let Some(session) = guard.as_ref() {
                let _ = session.remember().await;
            }
        }
        "run" => {}
        _ => return Err("Unknown sync action".into()),
    }
    Ok(json!({"batches":record(&ctrl,run(app,guard.as_ref().ok_or("Unlock first")?).await)?}))
}

#[tauri::command]
pub fn received_chats(
    window: tauri::Window,
    state: tauri::State<AppState>,
) -> Result<Vec<Value>, String> {
    check(&window)?;
    state.db.received_chats()
}

#[derive(Default)]
struct Preview(std::sync::Mutex<Option<crate::db::sync::markdown::Plan>>);
#[tauri::command]
pub async fn markdown_transfer(
    window: tauri::Window,
    action: String,
    article: Option<i64>,
    group: Option<i64>,
    keep: bool,
) -> Result<Value, String> {
    check(&window)?;
    let app = window.app_handle();
    let db = app.state::<AppState>().db.clone();
    let preview = app.state::<Preview>();
    if action == "cancel" {
        preview.0.lock().unwrap().take();
        return Ok(Value::Null);
    }
    if action == "import" {
        let plan = preview
            .0
            .lock()
            .unwrap()
            .take()
            .ok_or("Select files again")?;
        return Ok(json!(db.import_markdown(plan, keep)?));
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let picker = rfd::AsyncFileDialog::new();
        let selected = match action.as_str() {
            "file" => picker.add_filter("Markdown", &["md"]).pick_file().await,
            "directory" | "export" | "folder" => picker.pick_folder().await,
            _ => return Err("Invalid action".into()),
        };
        let Some(file) = selected else {
            return Ok(Value::Null);
        };
        if action == "folder" {
            return Ok(json!(file.path()));
        }
        if action == "export" {
            for ancestor in file.path().ancestors() {
                if ancestor.join("clipo-v1.json").exists() {
                    return Err("Choose a folder outside the sync repository".into());
                }
            }
            return Ok(json!(db.export_markdown(
                file.path(),
                &app.state::<AppState>().storage_paths.images_dir(),
                group,
                article,
                keep
            )?));
        }
        let plan = db.preview_markdown(file.path())?;
        let report = json!(plan.report);
        *preview.0.lock().unwrap() = Some(plan);
        Ok(report)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Err("File picker unavailable on this platform".into())
}
