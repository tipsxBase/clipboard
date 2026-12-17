//! External scripts receive only the capability matching their validated entry point.
use super::{
    package::{digest, Contributions, ViewKind},
    runtime::MAX_INPUT,
    PluginHost,
};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    id: String,
    name: String,
    version: String,
    api_version: u32,
    permissions: Vec<String>,
    contributes: Option<Contributions>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct State {
    active_version: String,
    enabled: bool,
    approved_digest: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: String,
    name: String,
    version: String,
    digest: String,
    enabled: bool,
    versions: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    contributes: Option<Contributions>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Install { source: String },
    Switch { id: String, version: String },
    Enable { id: String, digest: String },
    Disable { id: String },
    Uninstall { id: String },
}

fn identifier(id: &str) -> bool {
    id.len() <= 80
        && id.contains('.')
        && !id.starts_with("clipo.")
        && id.split('.').all(|part| {
            part.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

pub(super) fn version(v: &str) -> bool {
    v.split('.').count() == 3
        && v.split('.')
            .all(|s| s.parse::<u32>().is_ok_and(|n| n.to_string() == s))
}

pub(super) fn validate_source(source: &str) -> Result<()> {
    if is_view(source)? {
        return Err("manifest");
    }
    Ok(())
}

pub(super) fn is_view(source: &str) -> Result<bool> {
    Ok(parse(source)?.contributes.is_some())
}

fn parse(source: &str) -> Result<Manifest> {
    if source.len() > MAX_INPUT {
        return Err("size");
    }
    let (header, body) = source.split_once('\n').ok_or("manifest")?;
    let m: Manifest = serde_json::from_str(header.strip_prefix("// ").ok_or("manifest")?)
        .map_err(|_| "manifest")?;
    if !identifier(&m.id)
        || !version(&m.version)
        || m.api_version != 1
        || m.name.trim().is_empty()
        || m.name.len() > 100
        || m.name
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        || body.trim().is_empty()
    {
        return Err("manifest");
    }
    match &m.contributes {
        None if m.permissions == ["selectedText"] => (),
        Some(c)
            if ((c.view.r#type == ViewKind::Standalone && m.permissions == ["workspace.view"])
                || (c.view.r#type == ViewKind::Collection
                    && m.permissions == ["workspace.view", "storage.private"]))
                && c.activity.as_ref().is_none_or(|activity| {
                    let title = &activity.title;
                    !title.trim().is_empty()
                        && title.len() <= 64
                        && !title.chars().any(|c| {
                            c.is_control()
                                || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                        })
                }) =>
        {
            ()
        }
        _ => return Err("manifest"),
    }
    Ok(m)
}

pub(super) fn directory(path: &Path, create: bool) -> Result<()> {
    if create {
        match fs::create_dir(path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err("storage"),
        }
    }
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_dir()) {
        return Err("storage");
    }
    Ok(())
}
fn dir(root: &Path, id: &str, create: bool) -> Result<PathBuf> {
    if !identifier(id) {
        return Err("id");
    }
    let parent = root.join("plugins");
    directory(&parent, create)?;
    let path = parent.join(id);
    directory(&path, create)?;
    Ok(path)
}
fn read(path: &Path) -> Result<String> {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() <= MAX_INPUT as u64) {
        return Err("invalid");
    }
    let mut s = String::new();
    fs::File::open(path)
        .map_err(|_| "storage")?
        .take(MAX_INPUT as u64 + 1)
        .read_to_string(&mut s)
        .map_err(|_| "invalid")?;
    if s.len() > MAX_INPUT {
        return Err("size");
    }
    Ok(s)
}
pub(super) fn write(path: &Path, bytes: &[u8], overwrite: bool) -> Result<()> {
    let mut file = NamedTempFile::new_in(path.parent().ok_or("storage")?).map_err(|_| "storage")?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|_| "storage")?;
    if overwrite {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    }
    .map_err(|_| "storage")?;
    Ok(())
}
fn state(path: &Path) -> Result<State> {
    serde_json::from_str(&read(&path.join("current.json"))?).map_err(|_| "invalid")
}
fn load(path: &Path, id: &str, v: &str) -> Result<(Manifest, String)> {
    if !version(v) {
        return Err("version");
    }
    let base = path.join(v);
    directory(&base, false)?;
    let source = read(&base.join("main.js"))?;
    let m = parse(&source)?;
    if m.id != id || m.version != v {
        return Err("invalid");
    }
    Ok((m, source))
}

pub(super) fn authorized(root: &Path, id: &str, expected: &str) -> Result<String> {
    authorized_script(root, id, expected, None)
}
pub(super) fn authorized_view(root: &Path, id: &str, expected: &str) -> Result<String> {
    authorized_script(root, id, expected, Some(ViewKind::Standalone))
}
pub(super) fn authorized_collection(root: &Path, id: &str, expected: &str) -> Result<String> {
    authorized_script(root, id, expected, Some(ViewKind::Collection))
}
fn authorized_script(
    root: &Path,
    id: &str,
    expected: &str,
    view: Option<ViewKind>,
) -> Result<String> {
    if !cfg!(target_os = "macos") {
        return Err("unsupported");
    }
    let path = dir(root, id, false)?;
    let s = state(&path)?;
    if !s.enabled || s.approved_digest.as_deref() != Some(expected) {
        return Err("disabled");
    }
    let (m, source) = load(&path, id, &s.active_version)?;
    if m.contributes.map(|c| c.view.r#type) != view || digest(&source) != expected {
        return Err("untrusted");
    }
    Ok(source)
}

fn names(path: &Path) -> Result<Vec<String>> {
    let mut list = fs::read_dir(path)
        .map_err(|_| "storage")?
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .collect::<Vec<_>>();
    list.sort();
    Ok(list)
}

fn list(root: &Path) -> Result<Vec<Entry>> {
    let parent = root.join("plugins");
    if !parent.try_exists().map_err(|_| "storage")? {
        return Ok(vec![]);
    }
    directory(&parent, false)?;
    let mut entries = vec![];
    for id in names(&parent)? {
        let Ok(path) = dir(root, &id, false) else {
            continue;
        };
        let Ok(s) = state(&path) else { continue };
        let versions = names(&path)?
            .into_iter()
            .filter(|n| version(n) && directory(&path.join(n), false).is_ok())
            .collect();
        let (name, hash, contributes) = match load(&path, &id, &s.active_version) {
            Ok((m, source)) => (m.name, digest(&source), m.contributes),
            Err(_) => (id.clone(), String::new(), None),
        };
        let enabled = !hash.is_empty() && s.enabled && s.approved_digest.as_ref() == Some(&hash);
        entries.push(Entry {
            id,
            name,
            version: s.active_version,
            digest: hash,
            enabled,
            versions,
            contributes,
        });
    }
    Ok(entries)
}

pub(super) fn check_update(root: &Path, id: &str, v: &str) -> Result<()> {
    if let Some(installed) = list(root)?.into_iter().find(|entry| entry.id == id) {
        if super::signed::version(&installed.version)? >= super::signed::version(v)? {
            return Err("conflict");
        }
    }
    Ok(())
}

pub(super) fn change(root: &Path, action: Action) -> Result<String> {
    let (id, v) = match action {
        Action::Install { source } => {
            let m = parse(&source)?;
            let path = dir(root, &m.id, true)?;
            let base = path.join(&m.version);
            directory(&base, true)?;
            let file = base.join("main.js");
            if file.try_exists().map_err(|_| "storage")? {
                if read(&file)? != source {
                    return Err("conflict");
                }
                if state(&path).is_ok_and(|s| s.active_version == m.version) {
                    return Err("conflict");
                }
            } else {
                write(&file, source.as_bytes(), false)?;
            }
            (m.id, m.version)
        }
        Action::Switch { id, version } => {
            load(&dir(root, &id, false)?, &id, &version)?;
            (id, version)
        }
        Action::Uninstall { id } => {
            let path = dir(root, &id, false)?;
            // Only remove managed files, never traverse links or unrelated files.
            fs::remove_file(path.join("current.json")).map_err(|_| "storage")?;
            for name in names(&path)?.into_iter().filter(|n| version(n)) {
                let version_path = path.join(name);
                if directory(&version_path, false).is_ok() {
                    let _ = fs::remove_file(version_path.join("main.js"));
                    let _ = fs::remove_dir(version_path);
                }
            }
            let _ = fs::remove_dir(path);
            return Ok(id);
        }
        Action::Enable { id, digest: hash } => {
            if !cfg!(target_os = "macos") {
                return Err("unsupported");
            }
            let path = dir(root, &id, false)?;
            let mut s = state(&path)?;
            let (_, source) = load(&path, &id, &s.active_version)?;
            if digest(&source) != hash {
                return Err("stale");
            }
            s.enabled = true;
            s.approved_digest = Some(hash);
            save(&path, &s)?;
            return Ok(id);
        }
        Action::Disable { id } => {
            let s = state(&dir(root, &id, false)?)?;
            (id, s.active_version)
        }
    };
    save(
        &dir(root, &id, false)?,
        &State {
            active_version: v,
            enabled: false,
            approved_digest: None,
        },
    )?;
    Ok(id)
}
fn save(path: &Path, state: &State) -> Result<()> {
    write(
        &path.join("current.json"),
        &serde_json::to_vec(state).map_err(|_| "storage")?,
        true,
    )
}

#[tauri::command]
pub fn local_plugins(
    webview: tauri::Webview,
    state: tauri::State<AppState>,
    host: tauri::State<PluginHost>,
    action: Option<Action>,
) -> Result<Vec<Entry>> {
    if webview.label() != "main" {
        return Err("denied");
    }
    if !cfg!(target_os = "macos") {
        return Err("unsupported");
    }
    if let Some(Action::Install { source }) = &action {
        validate_source(source)?;
    }
    apply(state.storage_paths.root(), &host, action, None)
}

pub(super) fn apply(
    root: &Path,
    host: &PluginHost,
    action: Option<Action>,
    update: Option<(&str, &str)>,
) -> Result<Vec<Entry>> {
    let mut active = host.0.lock().map_err(|_| "host")?;
    if let Some((id, version)) = update {
        check_update(root, id, version)?;
    }
    if let Some(action) = action {
        let mut jobs = host.1.lock().map_err(|_| "host")?;
        let id = change(root, action)?;
        if let Some(stop) = jobs.remove(&id) {
            stop.store(true, Ordering::Release);
        }
        if let Some(call) = active.take_if(|c| c.local.as_ref().is_some_and(|l| l.id == id)) {
            call.stop.store(true, Ordering::Release);
        }
    }
    list(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    const SAMPLE: &str = include_str!("../../../website/static/plugins/line-count.js");
    const ID: &str = "example.line-count";
    fn install(root: &Path, s: &str) -> Result<String> {
        change(root, Action::Install { source: s.into() })
    }

    #[test]
    fn external_package_is_static_and_cannot_request_bundled_identity_or_capabilities() {
        let t = tempfile::tempdir().unwrap();
        for bad in [
            SAMPLE.replace(ID, "clipo.canvas"),
            SAMPLE.replace(ID, "../abc"),
            SAMPLE.replace(ID, "CLIPO.json"),
            SAMPLE.replace("1.0.0", "../"),
            SAMPLE.replace("selectedText", "storage.private"),
            SAMPLE.replace("selectedText", "editor.drawing"),
            SAMPLE.replace("Version\":1", "Version\":2"),
            format!("\u{feff}{SAMPLE}"),
            " ".repeat(MAX_INPUT + 1),
        ] {
            assert!(install(t.path(), &bad).is_err(), "{:.120}", bad);
        }
        assert!(list(t.path()).unwrap().is_empty());
        let static_only = format!(
            "{}\nthrow new Error('not run')",
            SAMPLE.lines().next().unwrap()
        );
        install(t.path(), &static_only).unwrap();
        assert!(!list(t.path()).unwrap()[0].enabled);
    }
    #[test]
    #[cfg(unix)]
    fn no_linked_version_dirs() {
        let t = tempfile::tempdir().unwrap();
        let path = dir(t.path(), ID, true).unwrap();
        std::os::unix::fs::symlink(t.path(), path.join("1.0.0")).unwrap();
        assert!(install(t.path(), SAMPLE).is_err());
        assert!(!t.path().join("main.js").exists());
    }
    #[test]
    #[cfg(target_os = "macos")]
    fn authorization_is_per_version_and_preserved_only_on_failed_install() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        install(root, SAMPLE).unwrap();
        let hash = digest(SAMPLE);
        assert!(authorized(root, ID, &hash).is_err());
        let grant = || {
            change(
                root,
                Action::Enable {
                    id: ID.into(),
                    digest: hash.clone(),
                },
            )
        };
        grant().unwrap();
        assert!(install(root, &format!("{SAMPLE} ")).is_err());
        assert_eq!(authorized(root, ID, &hash).unwrap(), SAMPLE);
        install(root, &SAMPLE.replace("1.0.0", "2.0.0")).unwrap();
        assert!(grant().is_err());
        assert_eq!(list(root).unwrap()[0].versions.len(), 2);
        change(
            root,
            Action::Switch {
                id: ID.into(),
                version: "1.0.0".into(),
            },
        )
        .unwrap();
        assert!(authorized(root, ID, &hash).is_err());
        grant().unwrap();
        fs::write(
            dir(root, ID, false).unwrap().join("1.0.0/main.js"),
            format!("{SAMPLE} "),
        )
        .unwrap();
        assert!(authorized(root, ID, &hash).is_err());
        assert!(!list(root).unwrap()[0].enabled);
        change(root, Action::Uninstall { id: ID.into() }).unwrap();
        assert!(list(root).unwrap().is_empty());
    }
}
