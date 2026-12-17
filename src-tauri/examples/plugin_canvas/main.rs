//! Standalone lab. No Clipo initialization, user database, plugins or dev server.
mod layout;
use base64::{engine::general_purpose::STANDARD, Engine};
use layout::{Layout, BOARD, HOST};
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use tauri::{
    webview::NewWindowResponse, LogicalPosition, LogicalSize, Manager, Rect, State, Webview,
    WebviewBuilder, WebviewUrl, WindowBuilder,
};

#[tauri::command]
fn place(webview: Webview, layout: Layout, latest: State<'_, Mutex<u64>>) -> Result<(), String> {
    let mut last = latest.lock().map_err(|_| "layout unavailable")?;
    layout.check(webview.label(), *last)?;
    *last = layout.seq;
    let canvas = webview.get_webview(BOARD).ok_or("missing canvas")?;
    let apply = || -> tauri::Result<()> {
        let window = webview.window();
        // DOM coordinates are relative to the note view, not the decorated window.
        let scale = window.scale_factor()?;
        let bounds = webview.bounds()?;
        let origin = bounds.position.to_logical::<i32>(scale);
        let size = bounds.size.to_logical::<i32>(scale);
        // WKWebView reserves the native title area in the note page. The child
        // frame uses window coordinates. AppKit already reports logical points.
        #[cfg(target_os = "macos")]
        let (frame_top, viewport) = {
            use objc2_app_kit::NSWindow;
            let Some(_main) = objc2::MainThreadMarker::new() else {
                return canvas.hide();
            };
            // SAFETY: this live Tauri window owns the NSWindow on the main thread.
            let native = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
            let content = native.contentLayoutRect();
            let (top, height) = layout::content_area(
                native.frame().size.height,
                content.origin.y,
                content.size.height,
                size.height,
            );
            (origin.y + top, height)
        };
        #[cfg(not(target_os = "macos"))]
        let (frame_top, viewport) = (origin.y, size.height);
        let Some(c) = layout.clip(viewport).filter(|_| size.width > 80) else {
            return canvas.hide();
        };
        let inset = if layout.expanded { 0 } else { 40 };
        canvas.set_bounds(Rect {
            position: LogicalPosition::new(origin.x + inset, frame_top + c.y).into(),
            size: LogicalSize::new((size.width - 2 * inset) as u32, c.height as u32).into(),
        })?;
        canvas.eval(format!(
            "window.positionBoard?.({},{},{})",
            layout.slot, c.offset, c.full_height
        ))?;
        canvas.show()
    };
    apply().map_err(|e| {
        let _ = canvas.hide();
        e.to_string()
    })
}

fn page(label: &'static str) -> WebviewBuilder<tauri::Wry> {
    let url = tauri::Url::parse(&format!("{label}lab://localhost/")).unwrap();
    let expected = url.clone();
    WebviewBuilder::new(label, WebviewUrl::CustomProtocol(url))
        .incognito(true)
        .disable_drag_drop_handler()
        .on_navigation(move |to| {
            to == &expected
                || (cfg!(any(windows, target_os = "android"))
                    && to.as_str() == format!("http://{label}lab.localhost/"))
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_document_title_changed(|view, title| {
            if view.label() == BOARD && title == "denied" {
                if let Some(host) = view.get_webview(HOST) {
                    let _ = host.eval("window.refreshBoard?.()");
                }
            }
            if matches!(
                title.as_str(),
                "ready" | "denied" | "failed" | "smoke passed" | "smoke failed" | "CSP blocked"
            ) {
                println!("{} {title}", view.label());
            }
        })
}

// Only immutable, compiled-in HTML is served. Bind inline code to its exact bytes.
fn policy(html: &str) -> String {
    let hash = |tag: &str| {
        let body = html
            .split_once(&format!("<{tag}>"))
            .and_then(|(_, tail)| tail.split_once(&format!("</{tag}>")))
            .map(|(body, _)| body)
            .unwrap_or("");
        STANDARD.encode(Sha256::digest(body.replace("\r\n", "\n").as_bytes()))
    };
    format!("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src ipc: http://ipc.localhost; script-src 'sha256-{}'; style-src 'sha256-{}'", hash("script"), hash("style"))
}

fn resource(
    actual: &str,
    expected: &str,
    path: &str,
    html: &'static str,
) -> tauri::http::Response<Vec<u8>> {
    let allowed = actual == expected && path == "/";
    tauri::http::Response::builder()
        .status(if allowed { 200 } else { 403 })
        .header("Content-Security-Policy", policy(html))
        .header("Content-Type", "text/html; charset=utf-8")
        .body(if allowed {
            html.as_bytes().to_vec()
        } else {
            vec![]
        })
        .unwrap()
}

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let builder = tauri::Builder::default();
    // Leave Cmd+Z to the focused canvas. The default Edit menu sends it to
    // AppKit's text undo manager, which has no record of canvas strokes.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(|app| {
        use tauri::menu::{MenuBuilder, SubmenuBuilder};
        let lab = SubmenuBuilder::new(app, "Clipo")
            .close_window()
            .separator()
            .quit()
            .build()?;
        MenuBuilder::new(app).item(&lab).build()
    });
    builder
        .manage(Mutex::new(0u64))
        .register_uri_scheme_protocol("notelab", |ctx, req| {
            resource(
                ctx.webview_label(),
                HOST,
                req.uri().path(),
                include_str!("note.html"),
            )
        })
        .register_uri_scheme_protocol("canvaslab", |ctx, req| {
            resource(
                ctx.webview_label(),
                BOARD,
                req.uri().path(),
                include_str!("canvas.html"),
            )
        })
        .invoke_handler(tauri::generate_handler![place])
        .setup(|app| {
            let window = WindowBuilder::new(app, "canvas-lab")
                .title("Clipo · P3.0 画布实验")
                .inner_size(920., 720.)
                .min_inner_size(600., 420.)
                .build()?;
            window.add_child(
                page(HOST).auto_resize(),
                LogicalPosition::new(0, 0),
                window.inner_size()?,
            )?;
            let canvas = window.add_child(
                page(BOARD),
                LogicalPosition::new(0, 0),
                LogicalSize::new(1, 1),
            )?;
            canvas.hide()?;
            Ok(())
        })
        .run(context)
        .expect("canvas lab");
}

#[test]
fn resources_are_view_scoped() {
    assert_eq!(resource(BOARD, HOST, "/", "note").status(), 403);
    assert_eq!(resource(BOARD, BOARD, "/other", "canvas").status(), 403);
    assert_eq!(resource(HOST, HOST, "/", "note").status(), 200);
}

#[test]
fn only_bundled_code_and_local_ipc_are_allowed() {
    let note = include_str!("note.html");
    let canvas = include_str!("canvas.html");
    let response = resource(BOARD, BOARD, "/", canvas);
    let csp = response.headers()["Content-Security-Policy"]
        .to_str()
        .unwrap();
    assert!(csp.starts_with("default-src 'none';"));
    assert!(csp.contains("connect-src ipc: http://ipc.localhost;"));
    assert!(!csp.contains("unsafe-inline"));
    assert_ne!(policy(note), csp);
    assert_ne!(policy(&canvas.replace("paint()", "changed()")), csp);
}
