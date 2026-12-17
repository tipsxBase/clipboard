//! An attachment editor receives a single scene, never a file path or a collection handle.
use super::*;
use crate::db::sync::assets;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::Cursor;

const MAX_FILE: usize = 10 * 1024 * 1024;
const MAX_SCENE: usize = 2 * 1024 * 1024;
const MAX_PIXELS: u64 = 16_777_216;
type Render = (String, oneshot::Sender<Option<(String, String)>>);
pub(super) struct Note {
    seed: Option<String>,
    render: Option<Render>,
    completed: bool,
}

fn scene_ok(plugin: Plugin, scene: &str) -> bool {
    if scene.is_empty() || scene.len() > MAX_SCENE {
        return false;
    }
    match plugin {
        Plugin::Canvas => serde_json::from_str::<Value>(scene).is_ok_and(|v| {
            (v["type"] == "excalidraw" && v["version"] == 2 && v["elements"].is_array())
                || (v["version"] == 1 && v["lines"].is_array())
        }),
        Plugin::Drawio => {
            !scene.to_ascii_uppercase().contains("<!DOCTYPE")
                && (scene.trim_start().starts_with("<mxfile")
                    || scene.trim_start().starts_with("<mxGraphModel"))
        }
        _ => false,
    }
}

fn decoder(bytes: &[u8]) -> Result<png::Reader<Cursor<&[u8]>>, String> {
    if bytes.len() > MAX_FILE {
        return Err("size".into());
    }
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_limits(png::Limits {
        bytes: 64 * 1024 * 1024,
    });
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let reader = decoder.read_info().map_err(|_| "png")?;
    let (w, h) = reader.info().size();
    if w > 8192
        || h > 8192
        || w as u64 * h as u64 > MAX_PIXELS
        || reader.info().animation_control.is_some()
    {
        return Err("size".into());
    }
    Ok(reader)
}

fn unpack(data: &[u8]) -> Result<(Plugin, String), String> {
    let mut reader = decoder(data)?;
    let info = reader.info();
    let mut chunks = info
        .uncompressed_latin1_text
        .iter()
        .filter(|chunk| chunk.keyword == "ClipoDrawing");
    let tag = &chunks.next().ok_or("not_drawing")?.text;
    if chunks.next().is_some() {
        return Err("duplicate".into());
    }
    let (id, encoded) = tag.split_once(':').ok_or("format")?;
    let plugin = [Plugin::Canvas, Plugin::Drawio]
        .into_iter()
        .find(|p| p.editor_id() == Some(id))
        .ok_or("format")?;
    if encoded.len() > MAX_SCENE.div_ceil(3) * 4 {
        return Err("size".into());
    }
    let scene =
        String::from_utf8(STANDARD.decode(encoded).map_err(|_| "scene")?).map_err(|_| "scene")?;
    if !scene_ok(plugin, &scene) {
        return Err("scene".into());
    }
    let mut pixels = vec![0; reader.output_buffer_size().ok_or("size")?];
    reader.next_frame(&mut pixels).map_err(|_| "png")?;
    reader.finish().map_err(|_| "png")?;
    Ok((plugin, scene))
}

fn pack(plugin: Plugin, scene: &str, preview: &str) -> Result<Vec<u8>, String> {
    if !scene_ok(plugin, scene) || preview.len() > MAX_FILE * 2 {
        return Err("size".into());
    }
    let bytes = STANDARD
        .decode(
            preview
                .strip_prefix("data:image/png;base64,")
                .ok_or("png")?,
        )
        .map_err(|_| "png")?;
    let mut reader = decoder(&bytes)?;
    let mut pixels = vec![0; reader.output_buffer_size().ok_or("size")?];
    let info = reader.next_frame(&mut pixels).map_err(|_| "png")?;
    reader.finish().map_err(|_| "png")?;
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, info.width, info.height);
    encoder.set_color(info.color_type);
    encoder.set_depth(info.bit_depth);
    encoder
        .add_text_chunk(
            "ClipoDrawing".into(),
            format!(
                "{}:{}",
                plugin.editor_id().ok_or("plugin")?,
                STANDARD.encode(scene)
            ),
        )
        .map_err(|_| "metadata")?;
    let mut writer = encoder.write_header().map_err(|_| "png")?;
    writer
        .write_image_data(&pixels[..info.buffer_size()])
        .map_err(|_| "png")?;
    writer.finish().map_err(|_| "png")?;
    drop(pixels);
    if unpack(&out)? != (plugin, scene.to_owned()) {
        return Err("roundtrip".into());
    }
    Ok(out)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Source {
    New { plugin: Plugin },
    Copy { plugin: Plugin, key: String },
    Image { src: String },
}

#[tauri::command]
pub async fn drawing_list(
    window: Window,
    plugin: Plugin,
    host: State<'_, UiHost>,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("denied".into());
    }
    let namespace = host.require_collection(plugin)?;
    Ok(host.db.private_record(namespace, StorageRequest::List)?)
}

#[tauri::command]
pub async fn drawing_open(
    window: Window,
    id: String,
    source: Source,
    host: State<'_, UiHost>,
) -> Result<String, String> {
    label(&window, &id)?;
    let (plugin, seed) = match source {
        Source::New { plugin } => (plugin, None),
        Source::Copy { plugin, key } => {
            let namespace = host.require_collection(plugin)?;
            let mut item = host
                .db
                .private_record(namespace, StorageRequest::Get { key })?;
            let scene = item["value"].take().as_str().ok_or("missing")?.to_owned();
            if !scene_ok(plugin, &scene) {
                return Err("scene".into());
            }
            (plugin, Some(scene))
        }
        Source::Image { src } => {
            if src.len() > MAX_FILE * 2 {
                return Err("size".into());
            }
            let dir = host.root.join("images");
            let (plugin, scene) = tauri::async_runtime::spawn_blocking(move || {
                unpack(&assets::editor_image(&dir, &src)?)
            })
            .await
            .map_err(|_| "read")??;
            (plugin, Some(scene))
        }
    };
    let namespace = host.authorize(plugin)?;
    open_editor(
        window,
        id,
        plugin,
        host,
        Some(Note {
            seed,
            render: None,
            completed: false,
        }),
    )
    .await?;
    Ok(namespace.to_owned())
}

#[tauri::command]
pub fn drawing_seed(
    webview: tauri::Webview,
    host: State<UiHost>,
) -> Result<Option<String>, String> {
    let active = host.active.lock().map_err(|_| "host")?;
    let session = active.get(webview.label()).ok_or("expired")?;
    host.authorize_session(session)?;
    Ok(session.note.as_ref().ok_or("denied")?.seed.clone())
}

#[tauri::command]
pub fn drawing_render(
    webview: tauri::Webview,
    nonce: String,
    scene: Option<String>,
    preview: Option<String>,
    host: State<UiHost>,
) -> Result<(), String> {
    let mut active = host.active.lock().map_err(|_| "host")?;
    let session = active.get_mut(webview.label()).ok_or("expired")?;
    host.authorize_session(session)?;
    let note = session.note.as_mut().ok_or("denied")?;
    let (_, send) = note
        .render
        .take_if(|(token, _)| token == &nonce)
        .ok_or("expired")?;
    send.send(scene.zip(preview)).map_err(|_| "expired".into())
}

#[tauri::command]
pub async fn drawing_finish(
    window: Window,
    id: String,
    host: State<'_, UiHost>,
) -> Result<String, String> {
    let label = label(&window, &id)?;
    let view = window.get_webview(&label).ok_or("expired")?;
    let nonce = format!("{:032x}", rand::random::<u128>());
    let (send, recv) = oneshot::channel();
    let plugin = {
        let mut active = host.active.lock().map_err(|_| "host")?;
        let session = active.get_mut(&label).ok_or("expired")?;
        host.authorize_session(session)?;
        let note = session.note.as_mut().ok_or("denied")?;
        if note.completed || note.render.as_ref().is_some_and(|(_, s)| !s.is_closed()) {
            return Err("busy".into());
        }
        note.render = Some((nonce.clone(), send));
        session.plugin
    };
    view.eval(format!("window.finishDrawing('{nonce}')"))
        .map_err(|_| "render")?;
    let (scene, preview) = tokio::time::timeout(Duration::from_secs(15), recv)
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "expired")?
        .ok_or("render")?;
    let data = tauri::async_runtime::spawn_blocking(move || pack(plugin, &scene, &preview))
        .await
        .map_err(|_| "png")??;
    let dir = host.root.join("images");
    let name = format!("editor_{nonce}.png");
    let mut active = host.active.lock().map_err(|_| "host")?;
    let session = active
        .get_mut(&label)
        .filter(|s| s.plugin == plugin)
        .ok_or("expired")?;
    host.authorize_session(session)?;
    let note = session.note.as_mut().ok_or("expired")?;
    if note.completed {
        return Err("expired".into());
    }
    std::fs::create_dir_all(&dir).map_err(|_| "storage")?;
    assets::save(&dir, &name, &data)?;
    note.completed = true;
    Ok(dir.join(name).to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn preview() -> String {
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, 2, 1);
        encoder.set_color(png::ColorType::Rgb);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[1, 2, 3, 4, 5, 6]).unwrap();
        writer.finish().unwrap();
        format!("data:image/png;base64,{}", STANDARD.encode(out))
    }

    #[test]
    fn both_scene_formats_survive_png_and_inline_markdown() {
        let dir = tempfile::tempdir().unwrap();
        for (plugin, scene) in [
            (
                Plugin::Canvas,
                r#"{"type":"excalidraw","version":2,"elements":[],"title":"流程图"}"#,
            ),
            (Plugin::Drawio, r#"<mxfile><diagram name="架构"/></mxfile>"#),
        ] {
            let bytes = pack(plugin, scene, &preview()).unwrap();
            let inline = format!("data:image/png;base64,{}", STANDARD.encode(&bytes));
            let image = assets::editor_image(dir.path(), &inline).unwrap();
            assert_eq!(unpack(&image).unwrap(), (plugin, scene.into()));
            assert!(unpack(&bytes[..bytes.len() / 2]).is_err());
            let pixels = image::load_from_memory(&image).unwrap().into_rgb8();
            assert_eq!(pixels.as_raw(), &[1, 2, 3, 4, 5, 6]);
        }
    }

    #[test]
    fn rejects_ordinary_png_wrong_scene_type_and_oversized_input() {
        let png = preview();
        assert!(unpack(&STANDARD.decode(png.split_once(',').unwrap().1).unwrap()).is_err());
        assert!(pack(Plugin::Canvas, "<mxfile/>", &png).is_err());
        assert!(pack(Plugin::Drawio, "<!DOCTYPE svg><svg/>", &png).is_err());
        assert!(pack(
            Plugin::Drawio,
            "<mxfile/>",
            "data:image/svg+xml;base64,abcd"
        )
        .is_err());
        assert!(pack(
            Plugin::Drawio,
            &format!("<mxfile>{}</mxfile>", "x".repeat(MAX_SCENE)),
            &png
        )
        .is_err());
        assert!(unpack(&vec![0; MAX_FILE + 1]).is_err());
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn no_workspace_access_from_a_note_session() {
        let root = tempfile::tempdir().unwrap();
        let host = UiHost::for_example(root.path());
        let plugin = Plugin::Canvas;
        let path = root.path().join(plugin.file());
        super::super::view_package::install_fixture(root.path(), plugin);
        package::change(plugin, &path, Change::Enable, None).unwrap();
        host.active.lock().unwrap().insert(
            "board-note".into(),
            Session {
                payload: super::super::view_package::installed(root.path(), plugin).unwrap(),
                plugin,
                ready: None,
                selected: None,
                flush: None,
                sequence: 0,
                note: Some(Note {
                    seed: None,
                    render: None,
                    completed: false,
                }),
            },
        );
        assert_eq!(
            host.storage("board-note", StorageRequest::List),
            Err("denied")
        );
        assert_eq!(
            host.collection("board-note", CollectionRequest::Get { key: "one".into() }),
            Err("expired")
        );
        assert!(!allowed("board-note", "drawing_finish"));
        assert!(!allowed("main", "drawing_render"));
        assert!(!allowed("popup", "drawing_open"));
    }
}
