pub mod drawing;
#[path = "view_package.rs"]
pub mod view_package;
pub use super::package::Contributions;
pub use super::package::Plugin;
use super::package::{self, Change, Status};
pub use crate::db::plugin_collection::CollectionRequest;
pub use crate::db::plugin_private::Request as StorageRequest;
use crate::db::Database;

use serde::Deserialize;
use serde_json::Value;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::Emitter;
use tauri::{
    http::{Request, Response},
    webview::NewWindowResponse,
    LogicalPosition, LogicalSize, Manager, Rect, State, WebviewBuilder, WebviewUrl, Window,
};
use tokio::sync::oneshot;

pub fn trusted(label: &str) -> bool {
    matches!(label, "main" | "popup") || label.starts_with("screenshot")
}

struct Session {
    payload: Arc<view_package::Payload>,
    note: Option<drawing::Note>,
    plugin: Plugin,
    ready: Option<oneshot::Sender<()>>,
    sequence: u32,
    selected: Option<String>,
    flush: Option<(String, oneshot::Sender<bool>)>,
}

pub struct UiHost {
    db: Arc<Database>,
    active: Mutex<HashMap<String, Session>>,
    root: PathBuf,
}

impl UiHost {
    pub(crate) fn new(root: &Path, db: Arc<Database>) -> Self {
        Self {
            db,
            active: Mutex::default(),
            root: root.to_owned(),
        }
    }

    /// Isolated desktop example. The caller owns the temporary fixture directory.
    pub fn for_example(root: &Path) -> Self {
        let crypto = Arc::new(crate::crypto::Crypto::new(root.join("scratch.key")));
        let db = Database::new(root.join("scratch.clipdb"), crypto).expect("fixture database");
        Self::new(root, Arc::new(db))
    }

    fn storage(
        &self,
        label: &str,
        request: StorageRequest,
    ) -> Result<serde_json::Value, &'static str> {
        // Serialize revocation with requests. Initial restore precedes the ready event.
        let mut active = self.active.lock().map_err(|_| "host")?;
        let session = active
            .get_mut(label)
            .filter(|s| s.note.is_none())
            .ok_or("denied")?;
        let namespace = self.authorize_session(session)?;
        let result = self.db.private_record(namespace, request)?;
        if let Some(key) = result.get("key").and_then(Value::as_str) {
            session.selected = Some(key.to_owned());
        } else if result.is_null() {
            session.selected = None;
        }
        Ok(result)
    }

    fn authorize(&self, plugin: Plugin) -> Result<&'static str, &'static str> {
        let namespace = plugin.editor_id().ok_or("denied")?;
        if package::status(plugin, &self.root.join(plugin.file())) != Status::Enabled {
            return Err("denied");
        }
        Ok(namespace)
    }

    // An old session must never inherit a different version's grant, even
    // when an installation record is restored outside the settings window.
    fn authorize_session(&self, session: &Session) -> Result<&'static str, &'static str> {
        let plugin = session.plugin;
        let (status, active) = package::selected(plugin, &self.root.join(plugin.file()))?;
        let loaded = &session.payload.release;
        if status != Status::Enabled || &active != loaded {
            return Err("denied");
        }
        plugin.editor_id().ok_or("denied")
    }

    fn require_collection(&self, plugin: Plugin) -> Result<&'static str, &'static str> {
        self.authorize(plugin)?;
        view_package::installed(&self.root, plugin)?;
        self.collection_namespace(plugin)
    }

    fn collection_namespace(&self, plugin: Plugin) -> Result<&'static str, &'static str> {
        if package::contributions(plugin, &self.root.join(plugin.file()))
            .ok_or("missing")?
            .view
            .r#type
            != package::ViewKind::Collection
        {
            return Err("denied");
        }
        plugin.editor_id().ok_or("denied")
    }

    fn collection(&self, label: &str, request: CollectionRequest) -> Result<Value, &'static str> {
        let active = self.active.lock().map_err(|_| "host")?;
        let session = active
            .get(label)
            .filter(|s| s.ready.is_none() && s.note.is_none())
            .ok_or("expired")?;
        self.authorize_session(session)?;
        let namespace = self.collection_namespace(session.plugin)?;
        let list = matches!(&request, CollectionRequest::List { .. });
        let mut result = self.db.collection(namespace, request)?;
        if list {
            result["selected"] = serde_json::json!(session.selected);
        }
        Ok(result)
    }

    fn editor(&self, label: &str) -> Option<Plugin> {
        let active = self.active.lock().ok()?;
        let session = active.get(label)?;
        self.authorize_session(session).ok()?;
        Some(session.plugin)
    }

    pub(crate) fn release(&self, window: &Window, expected: Option<&str>) {
        let mut active = self.active.lock().unwrap();
        let labels = match expected {
            Some(id) => active
                .remove(id)
                .map(|_| id.to_owned())
                .into_iter()
                .collect::<Vec<_>>(),
            None => active.drain().map(|(id, _)| id).collect(),
        };
        drop(active);
        for label in labels {
            Self::destroy(window, &label);
        }
    }

    fn destroy(window: &Window, label: &str) {
        if let Some(view) = window.get_webview(label) {
            let _ = view.hide();
            let _ = view.close();
        }
    }

    pub(super) fn change(
        &self,
        window: &Window,
        plugin: Plugin,
        action: Change,
        local: Option<String>,
    ) -> Result<Status, String> {
        let mut current = self.active.lock().map_err(|_| "host")?;
        if matches!(action, Change::Enable) {
            view_package::installed(&self.root, plugin)?;
        }
        if matches!(action, Change::Uninstall) {
            view_package::remove(&self.root, plugin)?;
        }
        let status = package::change(plugin, &self.root.join(plugin.file()), action, local)?;
        let old: Vec<_> = current
            .iter()
            .filter(|(_, s)| s.plugin == plugin)
            .map(|(id, _)| id.clone())
            .collect();
        current.retain(|_, s| s.plugin != plugin);
        drop(current);
        for label in old {
            Self::destroy(window, &label);
        }
        Ok(status)
    }
}

fn response(
    active: bool,
    req: &Request<Vec<u8>>,
    payload: Option<&view_package::Payload>,
) -> Response<Vec<u8>> {
    let Some(payload) = payload else {
        return Response::builder().status(403).body(Vec::new()).unwrap();
    };
    let html = payload.bytes.as_slice();
    let allowed = active
        && req.method() == "GET"
        && req.uri().host() == Some("localhost")
        && req.uri().path() == "/"
        && req.uri().query().is_none();
    let hash = &payload.release.script;
    Response::builder().status(if allowed {200} else {403})
        .header("Content-Type","text/html; charset=utf-8")
        .header("Cache-Control","no-store")
        .header("Content-Security-Policy",format!("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src ipc: http://ipc.localhost; script-src 'sha256-{hash}'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:"))
        .body(if allowed {html.to_vec()} else {vec![]}).unwrap()
}

pub fn resource(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    req: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let host = ctx.app_handle().state::<UiHost>();
    let editor = host.active.lock().ok().and_then(|active| {
        let session = active.get(ctx.webview_label())?;
        host.authorize_session(session).ok()?;
        Some((session.plugin, session.payload.clone()))
    });
    match editor {
        Some((Plugin::Drawio, bytes)) => super::drawio::response(&req, Some(&bytes)),
        Some((Plugin::Canvas, bytes)) => response(true, &req, Some(&bytes)),
        _ => response(false, &req, None),
    }
}

fn label(window: &Window, id: &str) -> Result<String, String> {
    if window.label() != "main"
        || id.len() != 36
        || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
    {
        return Err("denied".into());
    }
    Ok(format!("board-{id}"))
}

#[tauri::command]
pub async fn board_open(
    window: Window,
    id: String,
    plugin: Plugin,
    host: State<'_, UiHost>,
) -> Result<(), String> {
    open_editor(window, id, plugin, host, None).await
}

async fn open_editor(
    window: Window,
    id: String,
    plugin: Plugin,
    host: State<'_, UiHost>,
    note: Option<drawing::Note>,
) -> Result<(), String> {
    let inline = note.is_some();
    let label = label(&window, &id)?;
    host.authorize(plugin)?;
    let root = host.root.clone();
    let payload =
        tauri::async_runtime::spawn_blocking(move || view_package::installed(&root, plugin))
            .await
            .map_err(|_| "worker")??;
    let (send, recv) = oneshot::channel();
    {
        let mut active = host.active.lock().map_err(|_| "host")?;
        let (status, selected) = package::selected(plugin, &host.root.join(plugin.file()))?;
        if status != Status::Enabled || selected != payload.release {
            return Err("stale".into());
        }
        if active.contains_key(&label)
            || active.values().any(|session| {
                if inline {
                    session.note.is_some()
                } else {
                    session.note.is_none() && session.plugin == plugin
                }
            })
        {
            return Err("busy".into());
        }
        active.insert(
            label.clone(),
            Session {
                payload,
                plugin,
                note,
                ready: Some(send),
                sequence: 0,
                selected: None,
                flush: None,
            },
        );
    }
    let url = tauri::Url::parse("clipoboard://localhost/").unwrap();
    let builder = WebviewBuilder::new(&label, WebviewUrl::CustomProtocol(url.clone()))
        .incognito(true)
        .focused(false)
        .devtools(false)
        .disable_drag_drop_handler()
        .on_navigation(move |to| {
            to == &url
                || (cfg!(windows) && to.as_str() == "http://clipoboard.localhost/")
                || (plugin == Plugin::Drawio && super::drawio::frame_url(to))
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_document_title_changed(|view, title| {
            let host = view.state::<UiHost>();
            let mut active = host.active.lock().unwrap();
            let Some(session) = active.get_mut(view.label()) else {
                return;
            };
            if title == "board-failed-v1" {
                session.ready.take();
            } else if title == "board-ready-v1" {
                if let Some(send) = session.ready.take() {
                    let _ = send.send(());
                }
            } else if let Some((_, send)) = session.flush.take_if(|(nonce, _)| {
                title == format!("saved-{nonce}") || title == format!("failed-{nonce}")
            }) {
                let _ = send.send(title.starts_with("saved-"));
            }
        });
    let builder = if inline {
        builder.initialization_script("window.__clipoNote = true;")
    } else {
        builder
    };
    // Never hold the session lock across a native call (resource callbacks re-enter).
    let result = async {
        let view = window
            .add_child(
                builder,
                LogicalPosition::new(-10, -10),
                LogicalSize::new(1, 1),
            )
            .map_err(|_| "create")?;
        if host.editor(&label) != Some(plugin) {
            let _ = view.close();
            return Err("cancelled");
        }
        view.hide().map_err(|_| "hide")?;
        tokio::time::timeout(
            Duration::from_secs(if plugin == Plugin::Drawio { 15 } else { 5 }),
            recv,
        )
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "cancelled")?;
        if host.editor(&label) != Some(plugin) {
            return Err("cancelled");
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        host.release(&window, Some(&label));
    }
    result.map_err(String::from)
}

#[derive(Deserialize)]
pub struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Bounds {
    fn valid(&self, w: u32, h: u32) -> bool {
        self.x >= 0
            && self.y >= 0
            && self.width > 0
            && self.height > 0
            && self.width <= w.saturating_sub(self.x as u32)
            && self.height <= h.saturating_sub(self.y as u32)
    }
}

#[tauri::command]
pub fn board_layout(
    window: Window,
    id: String,
    sequence: u32,
    bounds: Option<Bounds>,
    host: State<UiHost>,
) -> Result<(), String> {
    let label = label(&window, &id)?;
    {
        let mut active = host.active.lock().map_err(|_| "host")?;
        let session = active
            .get_mut(&label)
            .filter(|s| s.ready.is_none())
            .ok_or("expired")?;
        if sequence <= session.sequence {
            return Ok(());
        }
        session.sequence = sequence;
    }
    let view = window.get_webview(&label).ok_or("missing")?;
    let Some(b) = bounds else {
        return view.hide().map_err(|_| "hide".into());
    };
    if host.editor(&label).is_none() {
        host.release(&window, Some(&label));
        return Err("denied".into());
    }
    let apply = || -> tauri::Result<()> {
        let size = window
            .inner_size()?
            .to_logical::<u32>(window.scale_factor()?);
        if !b.valid(size.width, size.height) {
            return view.hide();
        }
        view.set_bounds(Rect {
            position: LogicalPosition::new(b.x, b.y).into(),
            size: LogicalSize::new(b.width, b.height).into(),
        })?;
        view.show()
    };
    apply().map_err(|_| "layout".into())
}

// The host waits for a fresh acknowledgement from this exact view. A stale
// acknowledgement must never authorize a later close after more edits.
#[tauri::command]
pub async fn board_flush(
    window: Window,
    id: String,
    host: State<'_, UiHost>,
) -> Result<bool, String> {
    editor_call(window, id, host, None).await
}

#[tauri::command]
pub async fn collection_select(
    window: Window,
    id: String,
    key: Option<String>,
    host: State<'_, UiHost>,
) -> Result<bool, String> {
    if key.as_ref().is_some_and(|k| {
        k.is_empty()
            || k.len() > 128
            || !k
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    }) {
        return Err("key".into());
    }
    editor_call(window, id, host, Some(serde_json::json!(key))).await
}

async fn editor_call(
    window: Window,
    id: String,
    host: State<'_, UiHost>,
    selection: Option<Value>,
) -> Result<bool, String> {
    let label = label(&window, &id)?;
    let view = window.get_webview(&label).ok_or("missing")?;
    let nonce = format!("{:032x}", rand::random::<u128>());
    let (send, recv) = oneshot::channel();
    {
        let mut active = host.active.lock().map_err(|_| "host")?;
        let session = active
            .get_mut(&label)
            .filter(|s| s.ready.is_none() && s.note.is_none())
            .ok_or("expired")?;
        host.authorize_session(session)?;
        if selection.is_some() {
            host.collection_namespace(session.plugin)?;
        }
        session.flush = Some((nonce.clone(), send));
    }
    let script = match selection {
        None => format!("window.flushBoard('{nonce}')"),
        Some(key) => format!("window.openRecord('{nonce}',{key})"),
    };
    view.eval(script).map_err(|_| "flush")?;
    tokio::time::timeout(Duration::from_secs(5), recv)
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "cancelled".into())
}

#[tauri::command]
pub fn board_close(window: Window, id: String, host: State<UiHost>) -> Result<(), String> {
    host.release(&window, Some(&label(&window, &id)?));
    Ok(())
}

#[tauri::command]
pub async fn plugin_contributions(
    webview: tauri::Webview,
    plugin: Plugin,
    host: State<'_, UiHost>,
) -> Result<Contributions, String> {
    if webview.label() != "main" {
        return Err("denied".into());
    }
    host.authorize(plugin)?;
    let root = host.root.clone();
    tauri::async_runtime::spawn_blocking(move || view_package::installed(&root, plugin))
        .await
        .map_err(|_| "worker")??;
    host.authorize(plugin)?;
    Ok(
        package::contributions(plugin, &host.root.join(plugin.file())).unwrap_or(Contributions {
            activity: None,
            view: package::View {
                r#type: package::ViewKind::Standalone,
            },
        }),
    )
}

// Send invalidation only to the trusted shell. Never broadcast titles or values.
fn changed(view: &tauri::Webview, label: &str) {
    if let Some(id) = label.strip_prefix("board-") {
        let _ = view.emit_to(
            tauri::EventTarget::webview("main"),
            "collection-changed",
            id,
        );
    }
}

#[tauri::command]
pub async fn collection_request(
    webview: tauri::Webview,
    id: String,
    request: CollectionRequest,
) -> Result<Value, String> {
    if webview.label() != "main" {
        return Err("denied".into());
    }
    let label = label(&webview.window(), &id)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let notify = request.changes_data();
        let result = webview.state::<UiHost>().collection(&label, request)?;
        if notify {
            changed(&webview, &label);
        }
        Ok(result)
    })
    .await
    .map_err(|_| "storage")?
}

#[tauri::command]
pub async fn private_storage(
    webview: tauri::Webview,
    request: StorageRequest,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let notify = matches!(
            &request,
            StorageRequest::Put { .. } | StorageRequest::Delete { .. }
        );
        let result = webview
            .state::<UiHost>()
            .storage(webview.label(), request)?;
        if notify {
            changed(&webview, webview.label());
        }
        Ok(result)
    })
    .await
    .map_err(|_| "storage")?
}

fn allowed(label: &str, command: &str) -> bool {
    if matches!(
        command,
        "rail_tooltip"
            | "drawing_open"
            | "drawing_list"
            | "drawing_finish"
            | "board_open"
            | "board_layout"
            | "board_flush"
            | "board_close"
            | "collection_request"
            | "collection_select"
            | "plugin_contributions"
            | "local_plugins"
            | "plugin_view_event"
            | "plugin_view_collection"
            | "plugin_market"
            | "download_text_plugin"
            | "download_plugin_view"
            | "import_plugin_package"
            | "import_plugin_view"
            | "editor_release"
            | "rollback_plugin_view"
            | "plugin_preview"
            | "plugin_confirm"
            | "plugin_cancel"
    ) {
        return label == "main";
    }
    if matches!(
        command,
        "private_storage" | "drawing_seed" | "drawing_render"
    ) {
        label.starts_with("board-")
    } else {
        trusted(label)
    }
}

pub fn guard(
    dispatch: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    move |invoke| {
        if allowed(
            invoke.message.webview_ref().label(),
            invoke.message.command(),
        ) {
            dispatch(invoke)
        } else {
            invoke.resolver.reject("denied");
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_host_views_can_dispatch() {
        assert!(allowed("main", "import_plugin_package"));
        for label in ["board-abc", "popup", "screenshot_1"] {
            assert!(!allowed(label, "rail_tooltip"));
            assert!(!allowed(label, "import_plugin_package"));
        }
        for label in [
            "main",
            "popup",
            "screenshot_1",
            "screenshot-scroll-controls",
        ] {
            assert!(trusted(label));
        }
        for label in ["board-abc", "main-child", ""] {
            assert!(!trusted(label));
        }
        for raw in [
            include_str!("../../capabilities/default.json"),
            include_str!("../../capabilities/desktop.json"),
        ] {
            let acl: serde_json::Value = serde_json::from_str(raw).unwrap();
            assert!(acl.get("windows").is_none());
            assert!(acl["webviews"]
                .as_array()
                .unwrap()
                .iter()
                .all(|v| trusted(v.as_str().unwrap())));
        }
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn storage_requires_a_live_granted_view_and_survives_reinstall() {
        let dir = tempfile::tempdir().unwrap();
        let host = UiHost::for_example(dir.path());
        let label = "board-test";
        let activate = || {
            host.active.lock().unwrap().insert(
                label.into(),
                Session {
                    payload: Arc::new(view_package::fixture(Plugin::Canvas)),
                    plugin: Plugin::Canvas,
                    note: None,
                    ready: None,
                    sequence: 0,
                    selected: None,
                    flush: None,
                },
            );
        };
        let change = |action| {
            if matches!(action, Change::Install) {
                return view_package::install_fixture(&host.root, Plugin::Canvas);
            }
            package::change(
                Plugin::Canvas,
                &host.root.join(Plugin::Canvas.file()),
                action,
                None,
            )
            .unwrap()
        };
        let list = || host.storage(label, StorageRequest::List);
        let page = |id: &str| {
            host.collection(id,serde_json::from_value(serde_json::json!({"op":"list","query":"","sort":"recent","offset":0,"limit":2})).unwrap())
        };
        assert!(allowed("main", "collection_request"));
        for source in ["popup", "screenshot_1", label] {
            assert!(!allowed(source, "collection_request"));
            assert!(!allowed(source, "collection_select"));
            assert!(!allowed(source, "plugin_market"));
            assert!(!allowed(source, "plugin_view_event"));
            assert!(!allowed(source, "plugin_view_collection"));
            assert!(!allowed(source, "download_text_plugin"));
            assert!(!allowed(source, "download_plugin_view"));
            assert!(!allowed(source, "plugin_contributions"));
        }
        assert!(!allowed("main", "private_storage"));
        assert!(!allowed(label, "plugin_change"));
        assert!(allowed(label, "private_storage"));
        activate();
        change(Change::Install);
        assert_eq!(list(), Err("denied"));
        change(Change::Enable);
        assert_eq!(
            host.storage("board-old", StorageRequest::List),
            Err("denied")
        );
        host.storage(
            label,
            StorageRequest::Put {
                key: "one".into(),
                revision: None,
                summary: "retained".into(),
                value: "drawing".into(),
            },
        )
        .unwrap();
        assert_eq!(page("board-old"), Err("expired"));
        assert_eq!(page(label).unwrap()["total"], 1);
        change(Change::Disable);
        assert_eq!(page(label), Err("denied"));
        assert_eq!(list(), Err("denied"));
        change(Change::Uninstall);
        assert_eq!(list(), Err("denied"));
        host.active.lock().unwrap().remove(label);
        change(Change::Install);
        change(Change::Enable);
        assert_eq!(list(), Err("denied"));
        activate();
        assert_eq!(list().unwrap()[0]["summary"], "retained");
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn editors_have_independent_grants_and_identical_keys_never_collide() {
        let dir = tempfile::tempdir().unwrap();
        let host = UiHost::for_example(dir.path());
        for (label, plugin) in [("board-a", Plugin::Canvas), ("board-b", Plugin::Drawio)] {
            let path = dir.path().join(plugin.file());
            assert!(
                package::change(plugin, &path, Change::Install, Some("invalid".into())).is_err()
            );
            assert_eq!(
                view_package::install_fixture(dir.path(), plugin),
                Status::Disabled
            );
            package::change(plugin, &path, Change::Enable, None).unwrap();
            host.active.lock().unwrap().insert(
                label.into(),
                Session {
                    payload: Arc::new(view_package::fixture(plugin)),
                    plugin,
                    note: None,
                    ready: None,
                    sequence: 0,
                    selected: None,
                    flush: None,
                },
            );
            host.storage(
                label,
                StorageRequest::Put {
                    key: "same".into(),
                    revision: None,
                    summary: label.into(),
                    value: label.into(),
                },
            )
            .unwrap();
        }
        for label in ["board-a", "board-b"] {
            let row = host
                .storage(label, StorageRequest::Get { key: "same".into() })
                .unwrap();
            assert_eq!(row["value"], label);
        }
        package::change(
            Plugin::Drawio,
            &dir.path().join(Plugin::Drawio.file()),
            Change::Disable,
            None,
        )
        .unwrap();
        assert_eq!(host.editor("board-b"), None);
        assert_eq!(host.storage("board-b", StorageRequest::List), Err("denied"));
        assert_eq!(host.editor("board-a"), Some(Plugin::Canvas));
        assert_eq!(
            host.storage("board-a", StorageRequest::List).unwrap()[0]["summary"],
            "board-a"
        );
    }

    #[test]
    fn resource_is_exact_and_has_no_external_sources() {
        let get = |url: &str| Request::get(url).body(Vec::new()).unwrap();
        let root = get("clipoboard://localhost/");
        let payload = view_package::Payload {
            bytes: b"fixture".to_vec(),
            release: Plugin::Canvas.release(true).unwrap(),
        };
        assert_eq!(response(true, &root, None).status(), 403);
        assert_eq!(response(false, &root, Some(&payload)).status(), 403);
        for url in [
            "clipoboard://other/",
            "clipoboard://localhost/?file=x",
            "clipoboard://localhost/file",
        ] {
            assert_eq!(response(true, &get(url), Some(&payload)).status(), 403);
        }
        let page = response(true, &root, Some(&payload));
        assert_eq!(page.status(), 200);
        let policy = page.headers()["Content-Security-Policy"].to_str().unwrap();
        assert!(policy.contains("default-src 'none'"));
        assert_eq!(policy.matches("sha256-").count(), 1);
        assert!(
            policy.contains("script-src 'sha256-")
                && !policy.contains("unsafe-eval")
                && policy.contains("connect-src ipc: http://ipc.localhost;")
        );
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn grant_covers_html_and_is_independent() {
        let dir = tempfile::tempdir().unwrap();
        let p = Plugin::Canvas;
        let path = dir.path().join(p.file());
        assert!(package::change(p, &path, Change::Install, Some("invalid".into())).is_err());
        assert_eq!(
            view_package::install_fixture(dir.path(), p),
            Status::Disabled
        );
        assert_eq!(
            package::change(p, &path, Change::Enable, None).unwrap(),
            Status::Enabled
        );
        assert_eq!(package::status(Plugin::Daily, &path), Status::Invalid);
        let saved = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, saved.replace("board-ready-v1", "altered")).unwrap();
        assert_eq!(package::status(p, &path), Status::Invalid);
    }

    #[test]
    fn reject_overflow_and_offscreen_layouts() {
        let mut b = Bounds {
            x: 48,
            y: 82,
            width: 952,
            height: 718,
        };
        assert!(b.valid(1000, 800));
        assert!(!b.valid(1000, 799));
        b.x = -1;
        assert!(!b.valid(1000, 800));
        b.x = 1;
        b.width = u32::MAX;
        assert!(!b.valid(1000, 800));
    }
}
