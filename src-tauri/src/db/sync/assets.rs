use super::{
    data::Event,
    store::{Store, MAX},
    vault::Vault,
    Res,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::{fs, io::Write, path::Path};

pub fn image_type(data: &[u8]) -> Res<&'static str> {
    match image::guess_format(data) {
        Ok(image::ImageFormat::Png) => Ok("png"),
        Ok(image::ImageFormat::Jpeg) => Ok("jpeg"),
        Ok(image::ImageFormat::Bmp) => Ok("bmp"),
        Ok(image::ImageFormat::Gif) => Ok("gif"),
        Ok(image::ImageFormat::WebP) => Ok("webp"),
        _ => Err("Unsupported image".into()),
    }
}
pub fn read(root: &Path, path: &Path) -> Res<Vec<u8>> {
    let base = root.canonicalize().map_err(|_| "Missing image directory")?;
    let file = path.canonicalize().map_err(|_| "Missing image")?;
    if !file.starts_with(base)
        || !file.is_file()
        || file.metadata().map_err(|_| "Missing image")?.len() > MAX as u64
    {
        return Err("Image outside storage or too large".into());
    }
    let bytes = fs::read(file).map_err(|_| "Image read failed")?;
    image_type(&bytes)?;
    Ok(bytes)
}
pub fn save(dir: &Path, name: &str, bytes: &[u8]) -> Res<()> {
    let path = dir.join(name);
    if path.exists() {
        if read(dir, &path)? == bytes {
            return Ok(());
        }
        return Err("Image collision".into());
    }
    let mut f = tempfile::NamedTempFile::new_in(dir).map_err(|_| "Image directory unavailable")?;
    f.write_all(bytes).map_err(|_| "Image write failed")?;
    f.persist_noclobber(path)
        .map_err(|_| "Image publish failed")?;
    Ok(())
}
// Only editor-owned files can leave the machine through a Markdown reference.
pub fn editor_image(dir: &Path, source: &str) -> Res<Vec<u8>> {
    if let Some(data) = source.strip_prefix("data:image/") {
        return STANDARD
            .decode(data.split_once(";base64,").ok_or("Unsupported image")?.1)
            .map_err(|_| "Invalid image".into());
    }
    let raw = [
        "asset://localhost/",
        "http://asset.localhost/",
        "https://asset.localhost/",
    ]
    .into_iter()
    .find_map(|prefix| source.strip_prefix(prefix))
    .ok_or("Unsupported image reference")?;
    let path = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .map_err(|_| "Invalid image path")?;
    let path = Path::new(path.as_ref());
    if path.parent() != Some(dir)
        || !path
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with("editor_"))
        || path.is_symlink()
    {
        return Err("Image outside editor storage".into());
    }
    read(dir, path)
}
fn editor_url(path: &Path) -> String {
    let base = if cfg!(windows) {
        "http://asset.localhost/"
    } else {
        "asset://localhost/"
    };
    format!(
        "{base}{}",
        percent_encoding::utf8_percent_encode(
            &path.to_string_lossy(),
            percent_encoding::NON_ALPHANUMERIC
        )
    )
}
async fn put(store: &Store, v: &Vault, bytes: &[u8]) -> Res<String> {
    image_type(bytes)?;
    let name = format!("image-{}", v.object(bytes));
    if !store.create(&name, &v.seal(&name, bytes)?).await?
        && v.open(&name, &store.get(&name).await?)? != bytes
    {
        return Err("Inconsistent image".into());
    }
    Ok(name)
}
async fn get(store: &Store, v: &Vault, name: &str) -> Res<Vec<u8>> {
    if !name.starts_with("image-") || name.len() != 70 {
        return Err("Invalid image reference".into());
    }
    let raw = v.open(name, &store.get(name).await?)?;
    if name[6..] != v.object(&raw) {
        return Err("Image authentication failed".into());
    }
    Ok(raw)
}
pub async fn transfer(e: &mut Event, store: &Store, v: &Vault, dir: &Path, send: bool) -> Res<()> {
    if e.body.is_null() {
        return Ok(());
    }
    if e.table == "history" && e.body["kind"] == "image" {
        let content = e.body["content"].as_str().ok_or("Invalid image")?;
        let value = if send {
            put(store, v, &read(dir, Path::new(content))?).await?
        } else {
            let bytes = get(store, v, content).await?;
            let file = format!(
                "sync_{}_{}.{}",
                v.object(e.uuid.as_bytes()),
                &content[6..],
                image_type(&bytes)?
            );
            save(dir, &file, &bytes)?;
            dir.join(file).to_string_lossy().into_owned()
        };
        e.body["content"] = Value::String(value);
    }
    if e.table == "knowledge_items" {
        let text = e.body["content"].as_str().ok_or("Invalid article")?;
        let re =
            regex::Regex::new(r#"!\[[^\]\n]*\]\(([^\s)]+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?\)"#)
                .unwrap();
        let mut out = String::new();
        let mut pos = 0;
        for cap in re.captures_iter(text) {
            let m = cap.get(1).unwrap();
            let src = m.as_str();
            let value = if send {
                if ![
                    "data:image/",
                    "asset://localhost/",
                    "http://asset.localhost/",
                    "https://asset.localhost/",
                ]
                .iter()
                .any(|prefix| src.starts_with(prefix))
                {
                    continue;
                }
                let raw = editor_image(dir, src)?;
                format!("clipo-object:{}", put(store, v, &raw).await?)
            } else if let Some(name) = src.strip_prefix("clipo-object:") {
                let bytes = get(store, v, name).await?;
                let file = format!("editor_{}.{}", &name[6..], image_type(&bytes)?);
                save(dir, &file, &bytes)?;
                editor_url(&dir.join(file))
            } else {
                continue;
            };
            out.push_str(&text[pos..m.start()]);
            if out.len() + value.len() > MAX {
                return Err("Article too large".into());
            }
            out.push_str(&value);
            pos = m.end();
        }
        out.push_str(&text[pos..]);
        e.body["content"] = Value::String(out)
    }
    Ok(())
}

#[test]
fn missing_and_external_images_are_rejected() {
    let d = tempfile::tempdir().unwrap();
    let base = d.path().join("images");
    fs::create_dir(&base).unwrap();
    fs::write(d.path().join("outside"), b"\x89PNG\r\n\x1a\n").unwrap();
    assert!(read(&base, &base.join("missing.png")).is_err());
    assert!(read(&base, &base.join("../outside")).is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(d.path().join("outside"), base.join("escape")).unwrap();
        assert!(read(&base, &base.join("escape")).is_err());
    }
}

#[test]
fn editor_images_move_without_paths() {
    tauri::async_runtime::block_on(async {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("images A");
        let dest = root.path().join("images B");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&dest).unwrap();
        let path = source.join("editor_1.png");
        let bytes = b"\x89PNG\r\n\x1a\n";
        fs::write(&path, bytes).unwrap();
        let mut event = Event {
            table: "knowledge_items".into(),
            uuid: "test".into(),
            body: serde_json::json!({"content":format!("![test]({} \"流程图\")",editor_url(&path))}),
            clock: Default::default(),
            writer: "test".into(),
        };
        let store = Store::Folder(root.path().into());
        let v = Vault([42; 32]);
        transfer(&mut event, &store, &v, &source, true)
            .await
            .unwrap();
        assert!(event.body["content"]
            .as_str()
            .unwrap()
            .starts_with("![test](clipo-object:image-"));
        transfer(&mut event, &store, &v, &dest, false)
            .await
            .unwrap();
        let link = event.body["content"]
            .as_str()
            .unwrap()
            .strip_prefix("![test](")
            .unwrap()
            .strip_suffix(" \"流程图\")")
            .unwrap();
        assert_eq!(editor_image(&dest, link).unwrap(), bytes);
        assert!(editor_image(&source, link).is_err());
    })
}
