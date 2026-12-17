mod archive;
mod drawio;
pub mod local;
pub mod market;
mod package;
pub mod runtime;
mod signed;
pub mod standalone;
pub mod ui;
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
use tauri::{State, Window};

#[derive(Default)]
pub struct PluginHost(Mutex<Option<Invocation>>, standalone::Jobs);

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalRequest {
    id: String,
    digest: String,
}

fn resolve(path: &Path, local: Option<&LocalRequest>) -> Result<String, String> {
    match local {
        Some(request) => Ok(local::authorized(
            path.parent().ok_or("storage")?,
            &request.id,
            &request.digest,
        )?),
        None if package::status(Plugin::Json, path) == Status::Enabled => {
            Ok(package::JSON_PACKAGE.into())
        }
        None => Err("disabled".into()),
    }
}

struct Invocation {
    local: Option<LocalRequest>,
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

fn location(plugin: Plugin, window: &Window, state: &AppState) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err("denied".into());
    }
    Ok(state.storage_paths.root().join(plugin.file()))
}

#[tauri::command]
pub async fn plugin_status(
    webview: tauri::Webview,
    plugin: Option<Plugin>,
    window: Window,
    state: State<'_, AppState>,
) -> Result<Status, String> {
    let plugin = plugin.unwrap_or(Plugin::Json);
    if plugin.editor_id().is_some() {
        return Ok(ui::view_package::editor_release(webview, plugin)
            .await?
            .status);
    }
    Ok(package::status(plugin, &location(plugin, &window, &state)?))
}

#[tauri::command]
pub fn plugin_change(
    plugin: Option<Plugin>,
    workspace: State<workspace::WorkspaceHost>,
    window: Window,
    state: State<AppState>,
    host: State<PluginHost>,
    action: Change,
    local: Option<String>,
) -> Result<Status, String> {
    let plugin = plugin.unwrap_or(Plugin::Json);
    let path = location(plugin, &window, &state)?;
    if plugin.editor_id().is_some() {
        use tauri::Manager;
        return window
            .state::<ui::UiHost>()
            .change(&window, plugin, action, local);
    }
    if plugin != Plugin::Json {
        return workspace.change(plugin, &path, action, local);
    }
    host.change(&path, action, local)
}

impl PluginHost {
    fn change(&self, path: &Path, action: Change, local: Option<String>) -> Result<Status, String> {
        let mut active = self.0.lock().map_err(|_| "host")?;
        let status = package::change(Plugin::Json, path, action, local)?;
        if let Some(call) = active.take_if(|c| c.local.is_none()) {
            call.stop.store(true, Ordering::Release);
        }
        Ok(status)
    }

    #[cfg(test)]
    fn begin(
        &self,
        path: &Path,
        db: &Database,
        id: i64,
        text: &str,
        token: String,
    ) -> Result<Arc<AtomicBool>, String> {
        self.begin_call(path, db, id, text, token, None)
            .map(|(flag, _)| flag)
    }

    fn begin_call(
        &self,
        path: &Path,
        db: &Database,
        id: i64,
        text: &str,
        token: String,
        local: Option<LocalRequest>,
    ) -> Result<(Arc<AtomicBool>, String), String> {
        if token.is_empty() || token.len() > 64 {
            return Err("token".into());
        }
        let stop = Arc::new(AtomicBool::new(false));
        let program;
        {
            let mut active = self.0.lock().map_err(|_| "host")?;
            program = resolve(path, local.as_ref())?;
            verify(db, id, text)?;
            if let Some(old) = active.take() {
                old.stop.store(true, Ordering::Release);
            }
            *active = Some(Invocation {
                local,
                token,
                id,
                source: text.to_owned(),
                stop: stop.clone(),
                started: Instant::now(),
                preview: None,
            });
        }

        Ok((stop, program))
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
        resolve(path, call.local.as_ref())?;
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
            || resolve(path, call.local.as_ref()).is_err()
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
pub fn plugin_cancel(window: tauri::Webview, host: State<PluginHost>, token: String) {
    if window.label() == "main" {
        host.cancel(Some(&token));
    }
}

#[tauri::command]
pub async fn plugin_preview(
    webview: tauri::Webview,
    local: Option<LocalRequest>,
    state: State<'_, AppState>,
    host: State<'_, PluginHost>,
    id: i64,
    text: String,
    token: String,
) -> Result<String, String> {
    if webview.label() != "main" {
        return Err("denied".into());
    }
    let path = location(Plugin::Json, &webview.window(), &state)?;
    let (stop, program) = host.begin_call(&path, &state.db, id, &text, token, local)?;
    let flag = stop.clone();
    let result = tauri::async_runtime::spawn_blocking(move || runtime::run(program, text, flag))
        .await
        .unwrap_or_else(|_| Err("worker".into()));
    host.finish(&path, &state.db, &stop, result)
}

#[tauri::command]
pub fn plugin_confirm(
    webview: tauri::Webview,
    app: tauri::AppHandle,
    state: State<AppState>,
    host: State<PluginHost>,
    token: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("denied".into());
    }
    let path = location(Plugin::Json, &webview.window(), &state)?;
    let db = state.db.clone();
    host.confirm(&path, &db, &token, |text| {
        crate::commands::set_clipboard_item(app, text, "text".into(), None, None, None, state)
    })
}

#[cfg(test)]
mod tests;
