//! CLPX is a transport format. No archive path is ever used as a filesystem path.
use super::{
    drawio, local,
    package::Plugin,
    runtime::MAX_INPUT,
    ui::view_package::{verify_bytes, Payload},
};
use std::{
    collections::HashSet,
    fs,
    io::{Cursor, Read},
    path::Path,
};
use zip::{CompressionMethod, ZipArchive};

type Result<T> = std::result::Result<T, &'static str>;
const LIMIT: usize = 128 * 1024 * 1024;
const MAX_FILES: usize = 4096;
const MANIFEST: &str = "manifest.json";

pub(super) enum Package {
    Text(String),
    Standalone(String),
    View(Plugin, Payload),
}

pub(super) fn read(path: &Path) -> Result<Package> {
    Ok(read_inner(path, None)?.0)
}
pub(super) fn read_import(
    path: &Path,
    root: &Path,
) -> Result<(Package, Option<super::signed::Proof>)> {
    read_inner(path, Some(root))
}
fn read_inner(path: &Path, root: Option<&Path>) -> Result<(Package, Option<super::signed::Proof>)> {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .ok_or("invalid")?
        .to_ascii_lowercase();
    let limit = match ext.as_str() {
        "js" => MAX_INPUT,
        "clipoview" | "clpx" => LIMIT,
        _ => return Err("invalid"),
    };
    let meta = fs::symlink_metadata(path).map_err(|_| "storage")?;
    if !meta.is_file() || meta.len() > limit as u64 {
        return Err("size");
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)
        .and_then(|file| file.take(limit as u64 + 1).read_to_end(&mut bytes))
        .map_err(|_| "storage")?;
    if bytes.len() > limit {
        return Err("size");
    }
    // An archive downloaded separately can use the same verified catalog after a manual refresh.
    if ext == "clpx" {
        if let Some((proof, rows)) = root.and_then(|dir| super::signed::current(dir).ok()) {
            let hash = super::signed::hash(&bytes);
            if let Some(row) = rows
                .iter()
                .find(|r| r.editor().is_some() && r.sha256 == hash)
            {
                return Ok((row.unpack(&bytes)?, Some(proof)));
            }
        }
    }
    let package = match ext.as_str() {
        "js" => text(bytes),
        "clipoview" => {
            let id = bytes.split(|b| *b == b'\n').next().ok_or("manifest")?;
            let manifest = std::str::from_utf8(id)
                .map_err(|_| "manifest")?
                .strip_prefix("<!-- ")
                .and_then(|line| line.strip_suffix(" -->"))
                .ok_or("manifest")?;
            let plugin = view_id(manifest)?;
            Ok(Package::View(plugin, verify_bytes(bytes, plugin)?))
        }
        _ => decode(&bytes),
    }?;
    Ok((package, None))
}

fn text(bytes: Vec<u8>) -> Result<Package> {
    let source = String::from_utf8(bytes).map_err(|_| "manifest")?;
    local::validate_source(&source)?;
    Ok(Package::Text(source))
}

fn view_id(manifest: &str) -> Result<Plugin> {
    #[derive(serde::Deserialize)]
    struct Identity {
        id: String,
    }
    if manifest.len() > 16384 {
        return Err("size");
    }
    let identity: Identity = serde_json::from_str(manifest).map_err(|_| "manifest")?;
    match identity.id.as_str() {
        "clipo.canvas" => Ok(Plugin::Canvas),
        "clipo.drawio" => Ok(Plugin::Drawio),
        _ => Err("untrusted"),
    }
}

fn safe_name(name: &str) -> bool {
    name.len() <= 512
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_., ()/-".contains(&c))
        && name
            .split('/')
            .all(|s| !s.is_empty() && !s.ends_with(['.', ' ']))
        && (matches!(name, "manifest.json" | "main.js" | "index.html")
            || name.starts_with("assets/"))
}

type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;

// Check the directory before allocating decompression buffers. zip::ZipArchive
// de-duplicates exact names, so compare its count with the ZIP32 trailer too.
fn open(bytes: &[u8]) -> Result<Archive<'_>> {
    if !(22..=LIMIT).contains(&bytes.len()) {
        return Err("size");
    }
    let end = &bytes[bytes.len() - 22..];
    let count = u16::from_le_bytes([end[10], end[11]]) as usize;
    let directory_size = u32::from_le_bytes(end[12..16].try_into().unwrap()) as usize;
    let directory = u32::from_le_bytes(end[16..20].try_into().unwrap()) as usize;
    if end[..8] != *b"PK\x05\x06\0\0\0\0"
        || end[8..10] != end[10..12]
        || end[20..] != [0, 0]
        || !(2..=MAX_FILES).contains(&count)
        || directory_size > count * (46 + 512)
        || directory.checked_add(directory_size) != Some(bytes.len() - 22)
    {
        return Err("invalid");
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| "invalid")?;
    if zip.offset() != 0 || zip.len() != count || zip.central_directory_start() != directory as u64
    {
        return Err("invalid");
    }
    let mut seen = HashSet::new();
    let mut total = 0;
    let mut offset = 0;
    let mut central = directory;
    for i in 0..count {
        let f = zip.by_index_raw(i).map_err(|_| "invalid")?;
        let name = f.name();
        let size = f.size();
        if !safe_name(name)
            || f.name_raw() != name.as_bytes()
            || !seen.insert(name.to_ascii_lowercase())
            || f.encrypted()
            || !f.is_file()
            || f.unix_mode()
                .is_some_and(|m| !matches!(m & 0o170000, 0 | 0o100000))
            || f.compression() != CompressionMethod::Deflated
            || size == 0
            || size > LIMIT as u64
            || (name == MANIFEST && size > 16384)
            || (name == "main.js" && size > MAX_INPUT as u64)
        {
            return Err("invalid");
        }
        total += size;
        if total > LIMIT as u64 {
            return Err("size");
        }
        // The SDK emits one contiguous stream of files, no data descriptors,
        // extra fields or comments. Local and central metadata must agree.
        let local = bytes
            .get(offset..offset + 30 + name.len())
            .ok_or("invalid")?;
        let header = bytes
            .get(central..central + 46 + name.len())
            .ok_or("invalid")?;
        if f.header_start() != offset as u64
            || f.data_start() != (offset + local.len()) as u64
            || !local.starts_with(b"PK\x03\x04")
            || !header.starts_with(b"PK\x01\x02")
            || local[4..30] != header[6..32]
            || local[28..30] != [0, 0]
            || header[32..36] != [0; 4]
            || local[30..] != *name.as_bytes()
            || header[46..] != *name.as_bytes()
            || !matches!(u16::from_le_bytes([local[6], local[7]]), 0 | 0x800)
            || f.compressed_size() > LIMIT as u64
        {
            return Err("invalid");
        }
        offset += local.len() + f.compressed_size() as usize;
        central += header.len();
    }
    if offset != directory || central != bytes.len() - 22 {
        return Err("invalid");
    }
    Ok(zip)
}

fn entry(zip: &mut Archive<'_>, name: &str, out: &mut Vec<u8>) -> Result<()> {
    let f = zip.by_name(name).map_err(|_| "invalid")?;
    let size = f.size();
    if size as usize > LIMIT - out.len() {
        return Err("size");
    }
    let n = f.take(size + 1).read_to_end(out).map_err(|_| "integrity")?;
    if n as u64 != size {
        return Err("integrity");
    }
    Ok(())
}

fn decode(bytes: &[u8]) -> Result<Package> {
    decode_with(bytes, None)
}
pub(super) fn decode_with(bytes: &[u8], signed: Option<&super::signed::Row>) -> Result<Package> {
    let mut zip = open(bytes)?;
    let mut header = Vec::new();
    entry(&mut zip, MANIFEST, &mut header)?;
    let manifest = std::str::from_utf8(&header).map_err(|_| "manifest")?;
    if manifest.contains(['\r', '\n']) {
        return Err("manifest");
    }
    if zip.index_for_name("main.js").is_some() {
        if zip.len() != 2 {
            return Err("invalid");
        }
        let mut source = format!("// {manifest}\n").into_bytes();
        entry(&mut zip, "main.js", &mut source)?;
        let source = String::from_utf8(source).map_err(|_| "manifest")?;
        return if local::is_view(&source)? {
            Ok(Package::Standalone(source))
        } else {
            Ok(Package::Text(source))
        };
    }
    // Normalize only the reviewed editor profiles to their pinned runtime bytes.
    let plugin = view_id(manifest)?;
    let assets = if plugin == Plugin::Drawio {
        drawio::ASSETS
    } else {
        &[]
    };
    if zip.len() != 2 + assets.len() {
        return Err("invalid");
    }
    let mut body = format!("<!-- {manifest} -->\n").into_bytes();
    entry(&mut zip, "index.html", &mut body)?;
    if plugin == Plugin::Drawio {
        let mut assets = assets.to_vec();
        assets.sort_unstable_by_key(|a| a.2);
        let page = body.len();
        for (name, _, start, end) in assets {
            entry(&mut zip, &format!("assets/{name}"), &mut body)?;
            if body.len() != page + end || end <= start {
                return Err("integrity");
            }
        }
    }
    let payload = if let Some(row) = signed {
        if row.editor() != Some(plugin) {
            return Err("incompatible");
        }
        let release = row.release()?;
        if super::signed::hash(&body) != release.sha256 {
            return Err("integrity");
        }
        Payload {
            bytes: body,
            release,
        }
    } else {
        verify_bytes(body, plugin)?
    };
    Ok(Package::View(plugin, payload))
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::io::Write;
    use zip::{write::SimpleFileOptions, ZipWriter};

    pub(in crate::plugins) fn zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in entries {
            writer
                .start_file(
                    *name,
                    SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
                )
                .unwrap();
            writer.write_all(data.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }
    const HEADER: &str = r#"{"id":"example.count","name":"Count","version":"1.0.0","apiVersion":1,"permissions":["selectedText"]}"#;
    #[test]
    fn text_round_trip_and_invalid_shapes() {
        let good = zip(&[(MANIFEST, HEADER), ("main.js", "(s) => s")]);
        assert!(
            matches!(decode(&good),Ok(Package::Text(s)) if s==format!("// {HEADER}\n(s) => s"))
        );
        for bad in [
            zip(&[(MANIFEST, HEADER), ("main.js", "a"), ("index.html", "b")]),
            zip(&[(MANIFEST, HEADER), ("index.html", "b")]),
            zip(&[
                (MANIFEST, &HEADER.replace("example.count", "clipo.canvas")),
                ("main.js", "a"),
            ]),
            zip(&[
                (MANIFEST, &HEADER.replace("selectedText", "workspace.view")),
                ("main.js", "a"),
            ]),
            zip(&[
                (MANIFEST, &HEADER.replace("example.count", "clipo.canvas")),
                ("index.html", "forged"),
            ]),
            zip(&[(MANIFEST, HEADER), ("main.js", &"a".repeat(MAX_INPUT + 1))]),
            good[..good.len() - 2].to_vec(),
        ] {
            assert!(decode(&bad).is_err());
        }
        for name in [
            "/tmp/a",
            "assets/../secret",
            "assets/./x",
            "assets/a\\b",
            "assets/a:b",
            "assets//x",
            "assets/a.",
            "assets/x%20",
        ] {
            assert!(open(&zip(&[(MANIFEST, HEADER), (name, "a")])).is_err());
        }
    }

    #[test]
    fn corrupt_ambiguous_and_oversized_archives_are_rejected() {
        let bytes = zip(&[(MANIFEST, HEADER), ("main.js", "a")]);
        let index = bytes.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        let mut damaged = bytes.clone();
        // Keep local and central descriptors consistent but give the entry
        // an incorrect CRC. Changing a Deflate flag can leave the bytes identical.
        damaged[14] ^= 1;
        damaged[index + 16] ^= 1;
        assert!(decode(&damaged).is_err());
        for pos in [30, index + 16, bytes.len() - 12] {
            let mut altered = bytes.clone();
            altered[pos] ^= 1;
            assert!(open(&altered).is_err(), "altered byte {pos}");
        }
        let mut link = bytes.clone();
        link[index + 5] = 3; // Unix host, upper 16 external attribute bits are st_mode.
        link[index + 40..index + 42].copy_from_slice(&0o120777u16.to_le_bytes());
        assert!(open(&link).is_err());
        let mut big = bytes.clone();
        for offset in [22, index + 24] {
            big[offset..offset + 4].copy_from_slice(&u32::MAX.to_le_bytes());
        }
        assert!(open(&big).is_err());
        let mut dup = zip(&[(MANIFEST, HEADER), ("assets/a", "a"), ("assets/b", "b")]);
        for i in 0..dup.len() - 8 {
            if &dup[i..i + 8] == b"assets/b" {
                dup[i + 7] = b'a';
            }
        }
        assert!(open(&dup).is_err());
    }

    #[test]
    #[ignore = "requires the independent SDK build"]
    fn sdk_text_install_matches_single_file_and_starts_disabled() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../clipo-plugin-sdk/example.line-count.clpx");
        let Package::Text(source) = read(&path).unwrap() else {
            panic!()
        };
        let Package::Text(legacy) = read(&path.with_extension("js")).unwrap() else {
            panic!()
        };
        assert_eq!(source, legacy);
        let temp = tempfile::tempdir().unwrap();
        let id = local::change(temp.path(), local::Action::Install { source }).unwrap();
        let current = temp.path().join("plugins").join(id).join("current.json");
        let state: serde_json::Value = serde_json::from_slice(&fs::read(current).unwrap()).unwrap();
        assert_eq!(state["enabled"], false);
        assert!(state["approvedDigest"].is_null());
    }
}
