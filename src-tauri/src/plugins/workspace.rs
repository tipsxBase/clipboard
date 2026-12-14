use super::{
    location,
    package::{self, Change, Plugin, Status},
    runtime,
};
use crate::{db::Database, state::AppState};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Target {
    Daily { group: i64, name: String },
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    token: String,
    title: Option<String>,
    text: String,
}

struct Pending {
    plugin: Plugin,
    request: String,
    started: Instant,
    stop: Arc<AtomicBool>,
    group: Option<(i64, String)>,
    preview: Preview,
}

#[derive(Default)]
pub struct WorkspaceHost(Mutex<Option<Pending>>);

impl WorkspaceHost {
    pub(super) fn change(
        &self,
        plugin: Plugin,
        path: &Path,
        action: Change,
        local: Option<String>,
    ) -> Result<Status, String> {
        let mut active = self.0.lock().map_err(|_| "host")?;
        let status = package::change(plugin, path, action, local)?;
        if let Some(call) = active.take_if(|call| call.plugin == plugin) {
            call.stop.store(true, Ordering::Release);
        }
        Ok(status)
    }

    pub fn cancel(&self, request: Option<&str>) {
        if let Ok(mut active) = self.0.lock() {
            if let Some(call) = active.take_if(|call| request.is_none_or(|id| id == call.request)) {
                call.stop.store(true, Ordering::Release);
            }
        }
    }

    fn confirm(&self, root: &Path, db: &Database, token: &str) -> Result<Option<i64>, String> {
        let mut active = self.0.lock().map_err(|_| "host")?;
        let call = active
            .as_ref()
            .filter(|call| call.preview.token == token && !call.preview.text.is_empty())
            .ok_or("stale")?;
        if call.started.elapsed() > Duration::from_secs(120)
            || package::status(call.plugin, &root.join(call.plugin.file())) != Status::Enabled
        {
            return Err("stale".into());
        }
        if let Some((group, name)) = &call.group {
            // Retain the proposal for a lost response. SQLite returns the same receipt on retry.
            let id = db
                .commit_plugin_note(
                    token,
                    *group,
                    name,
                    call.preview.title.as_deref().ok_or("title")?,
                    &call.preview.text,
                )
                .map_err(|_| "storage")?
                .ok_or("group_changed")?;
            Ok(Some(id))
        } else {
            *active = None;
            Ok(None)
        }
    }
}

#[tauri::command]
pub async fn workspace_preview(
    window: WebviewWindow,
    state: State<'_, AppState>,
    host: State<'_, WorkspaceHost>,
    target: Target,
    request: String,
) -> Result<Preview, String> {
    if window.label() != "main" || request.is_empty() || request.len() > 64 {
        return Err("denied".into());
    }
    let (plugin, group, title, input) = match target {
        Target::Daily { group, name } => {
            if state
                .db
                .plugin_group_name(group)
                .map_err(|_| "storage")?
                .as_ref()
                != Some(&name)
            {
                return Err("group_changed".into());
            }
            let day = chrono::Local::now().format("%Y-%m-%d").to_string();
            (Plugin::Daily, Some((group, name)), Some(day.clone()), day)
        }
    };
    let path = location(plugin, &window, &state)?;
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut active = host.0.lock().map_err(|_| "host")?;
        if package::status(plugin, &path) != Status::Enabled {
            return Err("disabled".into());
        }
        if let Some(old) = active.take() {
            old.stop.store(true, Ordering::Release);
        }
        *active = Some(Pending {
            plugin,
            request,
            started: Instant::now(),
            stop: stop.clone(),
            group,
            preview: Preview {
                token: format!("{:032x}", rand::random::<u128>()),
                title,
                text: String::new(),
            },
        });
    }
    let flag = stop.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        runtime::run(plugin.source().into(), input, flag)
    })
    .await
    .unwrap_or_else(|_| Err("worker".into()));
    let mut active = host.0.lock().map_err(|_| "host")?;
    let mut call = active
        .take_if(|c| Arc::ptr_eq(&c.stop, &stop))
        .ok_or("cancelled")?;
    if package::status(plugin, &path) != Status::Enabled {
        return Err("disabled".into());
    }
    call.preview.text = result?;
    let preview = call.preview.clone();
    *active = Some(call);
    Ok(preview)
}

#[tauri::command]
pub fn workspace_cancel(window: WebviewWindow, host: State<WorkspaceHost>, request: String) {
    if window.label() == "main" {
        host.cancel(Some(&request));
    }
}

#[tauri::command]
pub fn workspace_confirm(
    window: WebviewWindow,
    state: State<AppState>,
    host: State<WorkspaceHost>,
    token: String,
) -> Result<Option<i64>, String> {
    if window.label() != "main" {
        return Err("denied".into());
    }
    host.confirm(state.storage_paths.root(), &state.db, &token)
}
