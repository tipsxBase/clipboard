mod package;
pub mod runtime;
pub mod workspace;

use crate::{db::Database, state::AppState};
use package::{Change, Plugin, Status};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow};

#[derive(Default)]
pub struct PluginHost(Mutex<Option<Invocation>>);

struct Invocation {
    token: String,
    id: i64,
    source: String,
    stop: Arc<AtomicBool>,
    started: Instant,
    preview: Option<String>,
}

impl PluginHost {
    pub fn cancel(&self, token: Option<&str>) {
        if let Ok(mut active) = self.0.lock() {
            if let Some(call) = active.as_ref() {
                if token.is_none() || token == Some(&call.token) {
                    call.stop.store(true, Ordering::Release);
                    *active = None;
                }
            }
        }
    }
}

fn location(plugin: Plugin, window: &WebviewWindow, state: &AppState) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err("denied".into());
    }
    Ok(state.storage_paths.root().join(plugin.file()))
}

#[tauri::command]
pub fn plugin_status(
    plugin: Option<Plugin>,
    window: WebviewWindow,
    state: State<AppState>,
) -> Result<Status, String> {
    let plugin = plugin.unwrap_or(Plugin::Json);
    Ok(package::status(plugin, &location(plugin, &window, &state)?))
}

#[tauri::command]
pub fn plugin_change(
    plugin: Option<Plugin>,
    workspace: State<workspace::WorkspaceHost>,
    window: WebviewWindow,
    state: State<AppState>,
    host: State<PluginHost>,
    action: Change,
    local: Option<String>,
) -> Result<Status, String> {
    let plugin = plugin.unwrap_or(Plugin::Json);
    let path = location(plugin, &window, &state)?;
    if plugin != Plugin::Json {
        return workspace.change(plugin, &path, action, local);
    }
    host.change(&path, action, local)
}

impl PluginHost {
    fn change(&self, path: &Path, action: Change, local: Option<String>) -> Result<Status, String> {
        let mut active = self.0.lock().map_err(|_| "host")?;
        let status = package::change(Plugin::Json, path, action, local)?;
        if let Some(call) = active.take() {
            call.stop.store(true, Ordering::Release);
        }
        Ok(status)
    }

    fn begin(
        &self,
        path: &Path,
        db: &Database,
        id: i64,
        text: &str,
        token: String,
    ) -> Result<Arc<AtomicBool>, String> {
        if token.is_empty() || token.len() > 64 {
            return Err("token".into());
        }
        let stop = Arc::new(AtomicBool::new(false));
        {
            let mut active = self.0.lock().map_err(|_| "host")?;
            if package::status(Plugin::Json, path) != Status::Enabled {
                return Err("disabled".into());
            }
            verify(db, id, text)?;
            if let Some(old) = active.take() {
                old.stop.store(true, Ordering::Release);
            }
            *active = Some(Invocation {
                token,
                id,
                source: text.to_owned(),
                stop: stop.clone(),
                started: Instant::now(),
                preview: None,
            });
        }

        Ok(stop)
    }

    fn finish(
        &self,
        path: &Path,
        db: &Database,
        stop: &Arc<AtomicBool>,
        result: Result<String, String>,
    ) -> Result<String, String> {
        let mut active = self.0.lock().map_err(|_| "host")?;
        let mut call = active
            .take_if(|c| Arc::ptr_eq(&c.stop, stop))
            .ok_or("cancelled")?;
        let preview = result?;
        if package::status(Plugin::Json, path) != Status::Enabled {
            return Err("disabled".into());
        }
        verify(db, call.id, &call.source)?;
        call.preview = Some(preview.clone());
        *active = Some(call);
        Ok(preview)
    }

    fn confirm(
        &self,
        path: &Path,
        db: &Database,
        token: &str,
        copy: impl FnOnce(String) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut active = self.0.lock().map_err(|_| "host")?;
        let call = active.take_if(|c| c.token == token).ok_or("stale")?;
        if call.started.elapsed() > Duration::from_secs(120)
            || package::status(Plugin::Json, path) != Status::Enabled
        {
            return Err("stale".into());
        }
        verify(db, call.id, &call.source)?;

        // Hold the session lock until the copy commits so revocation is serialized.
        copy(call.preview.ok_or("stale")?)
    }
}
fn verify(db: &Database, id: i64, text: &str) -> Result<(), String> {
    if text.len() > runtime::MAX_INPUT {
        return Err("input_limit".into());
    }
    let record = db
        .get_agent_clipboard_text(id)
        .map_err(|_| "stale")?
        .ok_or("stale")?;
    if record.content != text {
        return Err("stale".into());
    }
    Ok(())
}

#[tauri::command]
pub fn plugin_cancel(window: WebviewWindow, host: State<PluginHost>, token: String) {
    if window.label() == "main" {
        host.cancel(Some(&token));
    }
}

#[tauri::command]
pub async fn plugin_preview(
    window: WebviewWindow,
    state: State<'_, AppState>,
    host: State<'_, PluginHost>,
    id: i64,
    text: String,
    token: String,
) -> Result<String, String> {
    let path = location(Plugin::Json, &window, &state)?;
    let stop = host.begin(&path, &state.db, id, &text, token)?;
    let flag = stop.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        runtime::run(package::JSON_PACKAGE.into(), text, flag)
    })
    .await
    .unwrap_or_else(|_| Err("worker".into()));
    host.finish(&path, &state.db, &stop, result)
}

#[tauri::command]
pub fn plugin_confirm(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: State<AppState>,
    host: State<PluginHost>,
    token: String,
) -> Result<(), String> {
    let path = location(Plugin::Json, &window, &state)?;
    let db = state.db.clone();
    host.confirm(&path, &db, &token, |text| {
        crate::commands::set_clipboard_item(app, text, "text".into(), None, None, None, state)
    })
}

#[cfg(test)]
mod tests;
