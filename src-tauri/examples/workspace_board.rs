//! Native smoke test for the production commands, with no user profile or app services.
use clipo_lib::plugins::ui::{self, UiHost};
use sha2::{Digest, Sha256};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, Window};

const ID: &str = "00000000-0000-4000-8000-000000000001";

#[cfg(target_os = "macos")]
async fn frame(view: &tauri::Webview) -> Result<(f64, f64, bool), String> {
    let (send, recv) = tokio::sync::oneshot::channel();
    view.with_webview(move |wv| {
        // SAFETY: Tauri lends a live WKWebView (an NSView subclass) on the main thread.
        let native = unsafe { &*wv.inner().cast::<objc2_app_kit::NSView>() };
        let rect = native.convertRect_toView(native.bounds(), None);
        let _ = send.send((
            rect.origin.x,
            rect.origin.y + rect.size.height,
            native.isHiddenOrHasHiddenAncestor(),
        ));
    })
    .map_err(|e| e.to_string())?;
    recv.await.map_err(|e| e.to_string())
}

async fn verify(
    window: Window,
    root: &std::path::Path,
    restart: bool,
    updated: bool,
) -> Result<(), String> {
    let host = || window.state::<UiHost>();
    let label = format!("board-{ID}");
    if root.join("previous").is_dir() {
        for plugin in [ui::Plugin::Canvas, ui::Plugin::Drawio] {
            if ui::board_open(window.clone(), ID.into(), plugin, host())
                .await
                .is_ok()
                || window.get_webview(&label).is_some()
            {
                return Err("missing package opened".into());
            }
        }
        println!("verified missing packages cannot open even with a legacy grant");
        return Ok(());
    }
    for round in 0..2 {
        ui::board_open(window.clone(), ID.into(), ui::Plugin::Canvas, host()).await?;
        let view = window.get_webview(&label).ok_or("no board")?;
        let place = |seq, visible: bool| {
            ui::board_layout(
                window.clone(),
                ID.into(),
                seq,
                visible.then(|| {
                    serde_json::from_value(
                        serde_json::json!({"x":48,"y":82,"width":600,"height":400}),
                    )
                    .unwrap()
                }),
                host(),
            )
        };
        place(1, true)?;
        place(2, false)?;
        #[cfg(target_os = "macos")]
        if !frame(&view).await?.2 {
            return Err("still visible after hide".into());
        }
        place(3, true)?;
        place(2, false)?;
        #[cfg(target_os = "macos")]
        {
            let parent = frame(&window.get_webview("main").ok_or("missing main")?).await?;
            let child = frame(&view).await?;
            let offset = (child.0 - parent.0, parent.1 - child.1);
            println!("AppKit offset {offset:?}, hidden {}", child.2);
            if offset != (48., 82.) || child.2 {
                return Err("incorrect native placement".into());
            }
        }
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        let rect = view.bounds().map_err(|e| e.to_string())?;
        let pos = rect.position.to_logical::<i32>(scale);
        let size = rect.size.to_logical::<u32>(scale);
        println!("native layout {pos:?} {size:?}");
        if (pos.x, pos.y, size.width, size.height) != (48, 82, 600, 400) {
            return Err("shifted".into());
        }
        // Exercise the real embedded page and its IPC in an isolated test window.
        // Install assertions before asking the production close guard to flush.
        let seed = !restart && round == 0;
        let main = window.get_webview("main").ok_or("missing shell")?;
        let request = |op: serde_json::Value| {
            ui::collection_request(main.clone(), ID.into(), serde_json::from_value(op).unwrap())
        };
        use serde_json::json;
        if seed {
            let points: Vec<_> = (0..12002).map(|i| [i, i + 1]).collect();
            let first=request(json!({"op":"create","summary":"第一张","value":json!({"version":1,"lines":[points]}).to_string()})).await?;
            let second=request(json!({"op":"create","summary":"第二张","value":json!({"version":1,"lines":[]}).to_string()})).await?;
            for row in [first, second] {
                if !ui::collection_select(
                    window.clone(),
                    ID.into(),
                    Some(row["key"].as_str().unwrap().into()),
                    host(),
                )
                .await?
                {
                    return Err("selection refused".into());
                }
            }
        }
        let edit = seed || (updated && round == 0);
        view.eval(format!("window.upgraded = {updated}; window.seedFixture = {edit}; window.productionFlush = window.flushBoard; window.flushBoard = undefined;"))
            .map_err(|e| e.to_string())?;
        view.eval(include_str!("workspace_board/verify.js"))
            .map_err(|e| e.to_string())?;
        if !ui::board_flush(window.clone(), ID.into(), host()).await? {
            return Err("board refused flush".into());
        }
        let page =
            request(json!({"op":"list","query":"张","sort":"recent","offset":0,"limit":1})).await?;
        let newest = &page["items"][0];
        if page["total"] != 2
            || newest["summary"] != "第二张"
            || newest["key"] != page["selected"]
            || newest.get("value").is_some()
        {
            return Err("wrong page or active record".into());
        }
        let detail = request(json!({"op":"get","key":newest["key"]})).await?;
        let drawing: serde_json::Value =
            serde_json::from_str(detail["value"].as_str().unwrap()).unwrap();
        if updated && drawing["elements"].as_array().unwrap().len() < 2 {
            return Err("patch did not persist the new rectangle".into());
        }
        if drawing["elements"][0]["type"] != "rectangle" {
            return Err("missing saved rectangle".into());
        }
        let older =
            request(json!({"op":"list","query":"","sort":"recent","offset":1,"limit":1})).await?;
        let detail = request(json!({"op":"get","key":older["items"][0]["key"]})).await?;
        let drawing: serde_json::Value =
            serde_json::from_str(detail["value"].as_str().unwrap()).unwrap();
        if drawing["lines"][0][12001][1] != 12002 {
            return Err("missing long stroke".into());
        }
        println!(
            "verified {} in process {}",
            if seed {
                "autosave"
            } else {
                "restored titles and strokes"
            },
            std::process::id()
        );
        if round == 0 {
            place(4, false)?;
            view.eval("window.flushBoard = window.productionFlush")
                .map_err(|e| e.to_string())?;
            if !restart || updated || root.join("rollback").is_file() {
                verify_note(&window, ui::Plugin::Canvas, newest["key"].as_str().unwrap()).await?;
            }
            verify_drawio(&window, restart, updated).await?;
            place(5, true)?;
        }
        if round == 0 || !restart {
            ui::board_close(window.clone(), ID.into(), host())?;
        } else {
            std::fs::write(root.join("canvas.plugin.json"), "{}").map_err(|e| e.to_string())?;
            if place(4, true).is_ok() {
                return Err("invalid grant accepted".into());
            }
        }
        if place(4, true).is_ok() {
            return Err("accepted stale layout".into());
        }
        for _ in 0..50 {
            if window.get_webview(&label).is_none() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        if window.get_webview(&label).is_some() {
            return Err("leaked view".into());
        }
    }
    Ok(())
}

async fn verify_note(window: &Window, plugin: ui::Plugin, key: &str) -> Result<(), String> {
    use ui::drawing::{drawing_finish, drawing_open, Source};
    let host = || window.state::<UiHost>();
    let id = || format!("{:032x}0000", rand::random::<u128>());
    let first = id();
    println!("opening note {plugin:?}");
    let kind = drawing_open(
        window.clone(),
        first.clone(),
        Source::Copy {
            plugin,
            key: key.to_owned(),
        },
        host(),
    )
    .await?;
    ui::board_layout(
        window.clone(),
        first.clone(),
        1,
        Some(
            serde_json::from_value(serde_json::json!({"x":48,"y":82,"width":800,"height":520}))
                .unwrap(),
        ),
        host(),
    )?;
    let path = drawing_finish(window.clone(), first.clone(), host()).await?;
    let img = image::open(&path).map_err(|_| "PNG decode")?;
    println!("PNG {} x {}", img.width(), img.height());
    if img.width() < 10 || img.height() < 10 {
        return Err("empty preview".into());
    }
    assert!(drawing_finish(window.clone(), first.clone(), host())
        .await
        .is_err());
    ui::board_close(window.clone(), first, host())?;
    let src = format!(
        "asset://localhost/{}",
        percent_encoding::utf8_percent_encode(&path, percent_encoding::NON_ALPHANUMERIC)
    );
    let second = id();
    let restored = drawing_open(
        window.clone(),
        second.clone(),
        Source::Image { src },
        host(),
    )
    .await?;
    assert_eq!(restored, kind);
    ui::board_close(window.clone(), second, host())?;
    println!("verified {plugin:?} embedded PNG export and reopen");
    Ok(())
}

async fn verify_drawio(window: &Window, restart: bool, updated: bool) -> Result<(), String> {
    use serde_json::json;
    const DRAW: &str = "00000000-0000-4000-8000-000000000002";
    let host = || window.state::<UiHost>();
    println!("opening Draw.io alongside Excalidraw");
    ui::board_open(window.clone(), DRAW.into(), ui::Plugin::Drawio, host()).await?;
    let view = window
        .get_webview(&format!("board-{DRAW}"))
        .ok_or("missing Draw.io")?;
    ui::board_layout(
        window.clone(),
        DRAW.into(),
        1,
        Some(serde_json::from_value(json!({"x":48,"y":82,"width":800,"height":520})).unwrap()),
        host(),
    )?;
    let main = window.get_webview("main").unwrap();
    let request = |op| {
        ui::collection_request(
            main.clone(),
            DRAW.into(),
            serde_json::from_value(op).unwrap(),
        )
    };
    let list = || request(json!({"op":"list","query":"","sort":"recent","offset":0,"limit":10}));
    let page = list().await?;
    if page["total"] != u64::from(restart) {
        return Err("wrong diagram collection".into());
    }
    let previous_revision = if !restart {
        let xml = r#"<mxfile><diagram name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Offline" vertex="1" parent="1"><mxGeometry x="20" y="20" width="80" height="50" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>"#;
        let row = request(json!({"op":"create","summary":"Flowchart","value":xml})).await?;
        if !ui::collection_select(
            window.clone(),
            DRAW.into(),
            Some(row["key"].as_str().unwrap().into()),
            host(),
        )
        .await?
        {
            return Err("Draw.io load failed".into());
        }
        row["revision"].clone()
    } else {
        page["items"][0]["revision"].clone()
    };
    if !restart || updated {
        view.eval(r#"for(const actionName of ['selectAll','duplicate'])document.querySelector('iframe').contentWindow.postMessage(JSON.stringify({action:'invokeAction',actionName}),'*')"#).map_err(|e|e.to_string())?;

        if !ui::board_flush(window.clone(), DRAW.into(), host()).await? {
            return Err("Draw.io flush failed".into());
        }
        if list().await?["items"][0]["revision"] == previous_revision {
            return Err("Draw.io edit missing".into());
        }
    }
    let page = list().await?;
    let key = &page["items"][0]["key"];
    if page["selected"] != *key {
        return Err("Draw.io selection missing".into());
    }
    let data = request(json!({"op":"get","key":key})).await?;
    if !data["value"].as_str().unwrap().contains("<mxfile") {
        return Err("invalid diagram".into());
    }
    if !ui::board_flush(window.clone(), DRAW.into(), host()).await? {
        return Err("Draw.io did not restore".into());
    }
    if !restart || updated || std::env::current_dir().unwrap().join("rollback").is_file() {
        ui::board_layout(window.clone(), DRAW.into(), 2, None, host())?;
        verify_note(window, ui::Plugin::Drawio, key.as_str().unwrap()).await?;
    }
    if restart {
        std::fs::write(
            std::env::current_dir().unwrap().join("drawio.plugin.json"),
            "{}",
        )
        .map_err(|e| e.to_string())?;
        if list().await.is_ok() {
            return Err("revoked Draw.io still accessible".into());
        }
        if !ui::board_flush(window.clone(), ID.into(), host()).await? {
            return Err("Excalidraw affected by revocation".into());
        }
    }
    ui::board_close(window.clone(), DRAW.into(), host())?;
    println!("verified Draw.io XML, restart={restart}");
    Ok(())
}

fn snapshot(root: &std::path::Path) -> Vec<(String, String, String)> {
    let db = rusqlite::Connection::open_with_flags(
        root.join("scratch.clipdb"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let mut select = db
        .prepare("SELECT revision,summary,value FROM plugin_private ORDER BY sequence")
        .unwrap();
    let records = select
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(records.len(), 3);
    for (_, summary, value) in &records {
        assert!(!summary.contains("第一张") && !summary.contains("第二张"));
        assert!(!value.contains("mxfile") && !value.contains("lines") && !value.starts_with('{'));
    }
    assert!(records[0].2.len() > 100_000);
    records
}

fn main() {
    // The controller owns the temporary directory across all child lifetimes.
    // No CLI flags, user data directories or application settings are involved.
    let root = std::env::current_dir().unwrap();
    let prefix = "clipo-board-test-";
    let in_fixture = root
        .file_name()
        .is_some_and(|s| s.to_string_lossy().starts_with(prefix))
        && root.parent() == Some(std::env::temp_dir().canonicalize().unwrap().as_path());
    let sibling = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let canvas = sibling.join("clipo-plugin-excalidraw/dist");
    let diagram_dir = sibling.join("clipo-plugin-drawio/dist");
    let patches =
        canvas.join("board.package").is_file() && diagram_dir.join("drawio.package").is_file();
    let approved = |path: std::path::PathBuf| {
        let source = std::fs::read_to_string(path).unwrap();
        serde_json::json!({"enabled":true,"approvedDigest":format!("{:x}",Sha256::digest(source.as_bytes())),"package":source}).to_string()
    };
    let record = approved(canvas.join("bundled/board.package"));
    let saved =
        in_fixture.then(|| std::fs::read_to_string(root.join("canvas.plugin.json")).unwrap());
    let updated =
        in_fixture && patches && saved.as_ref() == Some(&approved(canvas.join("board.package")));
    let child = in_fixture && (saved.as_ref() == Some(&record) || updated);
    assert!(!in_fixture || child, "missing fixture grant");
    if !child {
        let dir = tempfile::Builder::new().prefix(prefix).tempdir().unwrap();

        let grant = approved(diagram_dir.join("bundled/drawio.package"));
        let mut prior: Option<Vec<(String, String, String)>> = None;
        if !patches {
            println!("No sibling editor builds, skipping cross-version phases");
        }
        for phase in if patches {
            vec![0, 1, 2, 3, 4]
        } else {
            vec![0, 1, 4]
        } {
            std::fs::write(dir.path().join("drawio.plugin.json"), grant.to_string()).unwrap();
            // The stale-session check deliberately corrupts the previous grant.
            std::fs::write(dir.path().join("canvas.plugin.json"), &record).unwrap();
            if phase == 0 {
                for (id, v, source) in [
                    ("clipo.canvas", "1.4.0", &canvas),
                    ("clipo.drawio", "1.1.0", &diagram_dir),
                ] {
                    let path = dir.path().join("plugins").join(id).join(v);
                    std::fs::create_dir_all(&path).unwrap();
                    std::fs::write(
                        path.join("editor.clipoview"),
                        ui::view_package::verified_editor_bytes(
                            &source.join("bundled").join(format!("{id}.clpx")),
                            id,
                        )
                        .unwrap(),
                    )
                    .unwrap();
                }
                println!("testing standalone editor packages");
            } else if phase == 2 {
                for (id, v, source, file, registration) in [
                    (
                        "clipo.canvas",
                        "1.4.1",
                        &canvas,
                        "board.package",
                        "canvas.plugin.json",
                    ),
                    (
                        "clipo.drawio",
                        "1.1.1",
                        &diagram_dir,
                        "drawio.package",
                        "drawio.plugin.json",
                    ),
                ] {
                    let path = dir.path().join("plugins").join(id).join(v);
                    std::fs::create_dir_all(&path).unwrap();
                    std::fs::write(
                        path.join("editor.clipoview"),
                        ui::view_package::verified_editor_bytes(
                            &source.join(format!("{id}.clpx")),
                            id,
                        )
                        .unwrap(),
                    )
                    .unwrap();
                    std::fs::write(dir.path().join(registration), approved(source.join(file)))
                        .unwrap();
                }
                println!("testing patch editors and saving edits in both formats");
            } else if phase == 3 {
                std::fs::write(dir.path().join("rollback"), b"").unwrap();
                println!("rolling back to both original editors with patch directories retained");
            } else if phase == 4 {
                std::fs::rename(dir.path().join("plugins"), dir.path().join("previous")).unwrap();
                println!("testing missing resources with legacy grants");
            }
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .current_dir(dir.path())
                .status()
                .unwrap();
            assert!(status.success(), "native workspace test failed");
            let rows = snapshot(dir.path());
            if phase == 2 {
                let saved = prior.as_ref().unwrap();
                assert_eq!(saved.iter().filter(|row| rows.contains(row)).count(), 1);
                println!("verified edits in both editors and unchanged legacy drawing");
            } else if let Some(saved) = &prior {
                assert_eq!(saved, &rows);
                println!("verified 3 encrypted records, unchanged revisions and ciphertext after restart");
            }
            prior = Some(rows);
        }
        return;
    }
    let restart = root.join("scratch.clipdb").is_file();
    println!(
        "native workspace pid={} restart={restart}",
        std::process::id()
    );
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    tauri::Builder::default()
        .manage(UiHost::for_example(&root))
        .invoke_handler(ui::guard(tauri::generate_handler![
            ui::private_storage,
            ui::drawing::drawing_seed,
            ui::drawing::drawing_render
        ]))
        .register_uri_scheme_protocol("clipoboard", ui::resource)
        .setup(move |app| {
            let builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External("about:blank".parse()?),
            )
            .title("Clipo · Workspace smoke test")
            .inner_size(900., 640.);
            #[cfg(target_os = "macos")]
            let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay);
            builder.build()?;
            let window = app.get_window("main").unwrap();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = verify(window, &root, restart, updated).await;
                println!("workspace board: {result:?}");
                if result.is_err() {
                    std::process::exit(1);
                }
                handle.exit(0);
            });
            Ok(())
        })
        .run(context)
        .expect("workspace smoke test");
}
