//! Only reviewed full-file digests select an editor. Never trust version strings
//! from a file picker or choose the newest directory on disk.
use super::UiHost;
use crate::plugins::{
    archive, local,
    package::{self, Plugin, Release, Status},
    signed,
};
use ring::digest::{digest, SHA256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::Manager;

type Result<T> = std::result::Result<T, &'static str>;

pub(in crate::plugins) struct Payload {
    pub bytes: Vec<u8>,
    pub release: Release,
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EditorInfo {
    pub(in crate::plugins) status: Status,
    version: Option<String>,
    fallback: Option<String>,
}

fn info(root: &Path, plugin: Plugin) -> Result<EditorInfo> {
    let (status, release) = package::selected(plugin, &root.join(plugin.file()))?;
    let selected = matches!(status, Status::Enabled | Status::Disabled);
    let status = if selected && load(root, plugin, release.clone()).is_err() {
        // A legacy bundled grant is not evidence of a usable external editor.
        Status::Missing
    } else {
        status
    };
    let fallback = if selected {
        previous(root, plugin, &release)?
    } else {
        None
    };
    Ok(EditorInfo {
        status,
        version: selected.then_some(release.version),
        fallback: fallback.map(|r| r.version),
    })
}

fn location(
    root: &Path,
    plugin: Plugin,
    release: Release,
    create: bool,
) -> Result<Option<PathBuf>> {
    let mut path = root.to_path_buf();
    for segment in [
        "plugins",
        plugin.editor_id().ok_or("denied")?,
        release.version.as_str(),
    ] {
        path.push(segment);
        if !create && !path.try_exists().map_err(|_| "storage")? {
            return Ok(None);
        }
        local::directory(&path, create)?;
    }
    Ok(Some(path.join("editor.clipoview")))
}

#[cfg(test)]
fn verified(path: &Path, plugin: Plugin) -> Result<Payload> {
    verify_bytes(read_bytes(path)?, plugin)
}
fn read_bytes(path: &Path) -> Result<Vec<u8>> {
    let max = 128 * 1024 * 1024;
    let meta = fs::symlink_metadata(path).map_err(|_| "storage")?;
    if !meta.is_file() || meta.len() > max {
        return Err("invalid");
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)
        .and_then(|f| f.take(max + 1).read_to_end(&mut bytes))
        .map_err(|_| "storage")?;
    Ok(bytes)
}

pub(in crate::plugins) fn verify_bytes(bytes: Vec<u8>, plugin: Plugin) -> Result<Payload> {
    let hash: String = digest(&SHA256, &bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let release = [plugin.release(false)?, plugin.release(true)?]
        .into_iter()
        .find(|r| r.sha256 == hash)
        .ok_or("integrity")?;
    Ok(Payload { bytes, release })
}

fn load(root: &Path, plugin: Plugin, release: Release) -> Result<Arc<Payload>> {
    let path = location(root, plugin, release.clone(), false)?.ok_or("missing")?;
    let bytes = read_bytes(&path)?;
    if signed::hash(&bytes) != release.sha256 {
        return Err("integrity");
    }
    Ok(Arc::new(Payload { bytes, release }))
}

pub(super) fn installed(root: &Path, plugin: Plugin) -> Result<Arc<Payload>> {
    let (status, release) = package::selected(plugin, &root.join(plugin.file()))?;
    if !matches!(status, Status::Enabled | Status::Disabled) {
        return Err("denied");
    }
    load(root, plugin, release)
}

fn versions(root: &Path, plugin: Plugin) -> Result<Vec<String>> {
    let base = root.join("plugins");
    if !base.try_exists().map_err(|_| "storage")? {
        return Ok(vec![]);
    }
    local::directory(&base, false)?;
    let path = base.join(plugin.editor_id().ok_or("denied")?);
    if !path.try_exists().map_err(|_| "storage")? {
        return Ok(vec![]);
    }
    local::directory(&path, false)?;
    let mut names: Vec<_> = fs::read_dir(&path)
        .map_err(|_| "storage")?
        .flatten()
        .filter(|f| f.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|f| f.file_name().into_string().ok())
        .filter(|s| local::version(s))
        .collect();
    names.sort_by_key(|s| std::cmp::Reverse(signed::version(s).unwrap()));
    Ok(names)
}
fn previous(root: &Path, plugin: Plugin, current: &Release) -> Result<Option<Release>> {
    for v in versions(root, plugin)? {
        if signed::version(&v)? >= signed::version(&current.version)? {
            continue;
        }
        let release = [plugin.release(false)?, plugin.release(true)?]
            .into_iter()
            .find(|r| r.version == v)
            .or_else(|| signed::receipt(root, plugin, &v).ok());
        if let Some(r) = release {
            if load(root, plugin, r.clone()).is_ok() {
                return Ok(Some(r));
            }
        }
    }
    Ok(None)
}
pub(super) fn remove(root: &Path, plugin: Plugin) -> Result<()> {
    for v in versions(root, plugin)? {
        let dir = root
            .join("plugins")
            .join(plugin.editor_id().ok_or("denied")?)
            .join(v);
        local::directory(&dir, false)?;
        for name in ["editor.clipoview", "release.json"] {
            match fs::remove_file(dir.join(name)) {
                Ok(()) => (),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(_) => return Err("storage"),
            }
        }
    }
    Ok(())
}

pub(in crate::plugins) fn record(plugin: Plugin, payload: &Payload) -> Result<String> {
    let release = &payload.release;
    let source = match plugin {
        Plugin::Canvas => {
            // Reconstruct the original SDK receipt from the verified page.
            // Strip only the inserted CSS and editor script, retaining the shell.
            let page = std::str::from_utf8(&payload.bytes).map_err(|_| "invalid")?;
            let header_end = page.find("<style>").ok_or("invalid")? + "<style>".len();
            let layout_start = page
                .find("\n  :root {\n    font: 13px system-ui;")
                .ok_or("invalid")?;
            let layout_end = page.find("<script>").ok_or("invalid")? + "<script>".len();
            let tail_start = page
                .rfind("\n  window.encodeDrawing ??=")
                .ok_or("invalid")?;
            let layout = page.get(layout_start..layout_end).ok_or("invalid")?;
            format!(
                "{}{layout}{}\n<!-- {} -->",
                &page[..header_end],
                &page[tail_start..],
                release.sha256
            )
        }
        Plugin::Drawio => {
            let page = crate::plugins::drawio::split(&payload.bytes)?.0;
            std::str::from_utf8(page).map_err(|_| "invalid")?.to_owned()
        }
        _ => return Err("denied"),
    };
    if package::digest(&source) != release.record_hash {
        return Err("integrity");
    }
    Ok(source)
}

// Repairing a missing package must never bring an old approval back to life,
// even if the process exits between staging the file and committing the receipt.
fn revoke_missing(root: &Path, plugin: Plugin, before: &EditorInfo) -> Result<()> {
    let path = root.join(plugin.file());
    if before.status == Status::Missing && package::status(plugin, &path) == Status::Enabled {
        package::change(plugin, &path, package::Change::Disable, None)?;
    }
    Ok(())
}

fn install(root: &Path, plugin: Plugin, payload: Payload) -> Result<EditorInfo> {
    install_with(root, plugin, payload, None)
}
fn install_with(
    root: &Path,
    plugin: Plugin,
    payload: Payload,
    proof: Option<&signed::Proof>,
) -> Result<EditorInfo> {
    let before = info(root, plugin)?;
    if !matches!(before.status, Status::Available | Status::Missing)
        && !(before.status == Status::Disabled
            && before.version.as_ref() != Some(&payload.release.version))
    {
        return Err("conflict");
    }
    let source = record(plugin, &payload)?;
    let target = location(root, plugin, payload.release, true)?.ok_or("storage")?;
    revoke_missing(root, plugin, &before)?;
    if let Some(proof) = proof {
        proof.write(&target.with_file_name("release.json"))?;
    }
    local::write(&target, &payload.bytes, true)?;
    package::switch_editor(plugin, &root.join(plugin.file()), source)?;
    info(root, plugin)
}

fn rollback(root: &Path, plugin: Plugin) -> Result<EditorInfo> {
    let before = info(root, plugin)?;
    if !matches!(before.status, Status::Disabled | Status::Missing) || before.fallback.is_none() {
        return Err("conflict");
    }
    let (_, current) = package::selected(plugin, &root.join(plugin.file()))?;
    let payload = load(
        root,
        plugin,
        previous(root, plugin, &current)?.ok_or("missing")?,
    )?;
    let source = record(plugin, &payload)?;
    revoke_missing(root, plugin, &before)?;
    package::switch_editor(plugin, &root.join(plugin.file()), source)?;
    info(root, plugin)
}

#[tauri::command]
pub async fn editor_release(webview: tauri::Webview, plugin: Plugin) -> Result<EditorInfo> {
    if webview.label() != "main" || plugin.editor_id().is_none() {
        return Err("denied");
    }
    let root = webview.state::<UiHost>().root.clone();
    tauri::async_runtime::spawn_blocking(move || info(&root, plugin))
        .await
        .map_err(|_| "worker")?
}

enum Source {
    Archive(Payload, Option<signed::Proof>),
    Online(Vec<u8>, EditorInfo, signed::Row, signed::Proof),
    Rollback,
}

#[cfg(test)]
fn upgrade_from(root: &Path, plugin: Plugin) -> Result<EditorInfo> {
    upgrade_to(root, plugin, &plugin.release(true)?.version)
}
fn upgrade_to(root: &Path, plugin: Plugin, next: &str) -> Result<EditorInfo> {
    let current = info(root, plugin)?;
    if current.status == Status::Available
        || (current.status == Status::Missing
            && signed::version(current.version.as_deref().ok_or("conflict")?)?
                <= signed::version(next)?)
        || (current.status == Status::Disabled
            && signed::version(current.version.as_deref().ok_or("conflict")?)?
                < signed::version(next)?)
    {
        Ok(current)
    } else {
        Err("conflict")
    }
}

#[cfg(test)]
fn online_payload(bytes: Vec<u8>, plugin: Plugin) -> Result<Payload> {
    let payload = verify_bytes(bytes, plugin)?;
    if payload.release != plugin.release(true)? {
        return Err("integrity");
    }
    Ok(payload)
}

async fn switch(webview: tauri::Webview, plugin: Plugin, source: Source) -> Result<EditorInfo> {
    if webview.label() != "main" || plugin.editor_id().is_none() {
        return Err("denied");
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (payload, expected, proof) = match source {
            Source::Archive(payload, proof) => (Some(payload), None, proof),
            Source::Online(bytes, status, row, proof) => {
                let archive::Package::View(id, payload) = row.unpack(&bytes)? else {
                    return Err("invalid");
                };
                if id != plugin {
                    return Err("incompatible");
                }
                (Some(payload), Some((status, row)), Some(proof))
            }
            Source::Rollback => (None, None, None),
        };
        let host = app.state::<UiHost>();
        let active = host.active.lock().map_err(|_| "host")?;
        if active.values().any(|session| session.plugin == plugin) {
            return Err("busy");
        }
        if let Some((expected, row)) = expected {
            if upgrade_to(&host.root, plugin, &row.version)? != expected {
                return Err("conflict");
            }
        }
        if let Some(proof) = proof {
            return signed::commit(&host.root, &proof, || {
                install_with(&host.root, plugin, payload.ok_or("invalid")?, Some(&proof))
            });
        }
        match payload {
            Some(p) => install(&host.root, plugin, p),
            None => rollback(&host.root, plugin),
        }
    })
    .await
    .map_err(|_| "worker")?
}

#[tauri::command]
pub async fn download_plugin_view(
    webview: tauri::Webview,
    plugin: Plugin,
    version: String,
    progress: tauri::ipc::Channel<u8>,
) -> Result<EditorInfo> {
    if webview.label() != "main" || plugin.editor_id().is_none() {
        return Err("denied");
    }
    if !cfg!(any(target_os = "macos", windows)) {
        return Err("unsupported");
    }
    // Never hold the session lock during a network request. Recheck at commit.
    let before = {
        let host = webview.state::<UiHost>();
        let active = host.active.lock().map_err(|_| "host")?;
        if active.values().any(|session| session.plugin == plugin) {
            return Err("busy");
        }
        host.root.clone()
    };
    let (before, proof, row) = tauri::async_runtime::spawn_blocking(move || {
        let (proof, row) = signed::select(&before, plugin.editor_id().ok_or("denied")?, &version)?;
        Ok::<_, &'static str>((upgrade_to(&before, plugin, &version)?, proof, row))
    })
    .await
    .map_err(|_| "worker")??;
    let bytes = crate::plugins::market::package_bytes(&row, |n| {
        let _ = progress.send(n);
    })
    .await?;
    switch(webview, plugin, Source::Online(bytes, before, row, proof)).await
}

#[tauri::command]
pub async fn rollback_plugin_view(webview: tauri::Webview, plugin: Plugin) -> Result<EditorInfo> {
    switch(webview, plugin, Source::Rollback).await
}

#[tauri::command]
pub async fn import_plugin_package(webview: tauri::Webview) -> Result<Option<&'static str>> {
    if webview.label() != "main" {
        return Err("denied");
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        let Some(file) = rfd::AsyncFileDialog::new()
            .add_filter("Clipo", &["clpx", "clipoview", "js"])
            .pick_file()
            .await
        else {
            return Ok(None);
        };
        let root = webview.state::<UiHost>().root.clone();
        let (package, proof) =
            tauri::async_runtime::spawn_blocking(move || archive::read_import(file.path(), &root))
                .await
                .map_err(|_| "worker")??;
        match package {
            archive::Package::Standalone(source) => {
                if !cfg!(target_os = "macos") {
                    return Err("unsupported");
                }
                local::apply(
                    &webview.state::<UiHost>().root,
                    &webview.state::<crate::plugins::PluginHost>(),
                    Some(local::Action::Install { source }),
                    None,
                )?;
                return Ok(Some("standalone"));
            }
            archive::Package::Text(source) => {
                local::local_plugins(
                    webview.clone(),
                    webview.state(),
                    webview.state(),
                    Some(local::Action::Install { source }),
                )?;
            }
            archive::Package::View(plugin, payload) => {
                switch(webview, plugin, Source::Archive(payload, proof)).await?;
                return Ok(plugin.editor_id());
            }
        }
        Ok(Some("text"))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    Err("unsupported")
}

#[tauri::command]
pub async fn import_plugin_view(webview: tauri::Webview, plugin: Plugin) -> Result<EditorInfo> {
    if webview.label() != "main" || plugin.editor_id().is_none() {
        return Err("denied");
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        let Some(file) = rfd::AsyncFileDialog::new()
            .add_filter("Clipo", &["clpx", "clipoview"])
            .pick_file()
            .await
        else {
            return editor_release(webview, plugin).await;
        };
        let root = webview.state::<UiHost>().root.clone();
        let (package, proof) =
            tauri::async_runtime::spawn_blocking(move || archive::read_import(file.path(), &root))
                .await
                .map_err(|_| "worker")??;
        let archive::Package::View(id, payload) = package else {
            return Err("invalid");
        };
        if id != plugin {
            return Err("untrusted");
        }
        switch(webview, plugin, Source::Archive(payload, proof)).await
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    Err("unsupported")
}

/// Used by the native smoke test to exercise the same verification as the picker.
/// Does not write any installation state or authorize a plugin.
#[doc(hidden)]
pub fn verified_editor_bytes(path: &Path, id: &str) -> Result<Vec<u8>> {
    match archive::read(path)? {
        archive::Package::View(plugin, payload) if plugin.editor_id() == Some(id) => {
            Ok(payload.bytes)
        }
        _ => Err("untrusted"),
    }
}

#[cfg(test)]
fn original(plugin: Plugin) -> PathBuf {
    let folder = match plugin {
        Plugin::Canvas => "excalidraw",
        Plugin::Drawio => "drawio",
        _ => panic!("expected editor"),
    };
    Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
        "../../clipo-plugin-{folder}/dist/bundled/{}.clipoview",
        plugin.editor_id().unwrap()
    ))
}

#[cfg(test)]
pub(in crate::plugins) fn fixture(plugin: Plugin) -> Payload {
    verified(&original(plugin), plugin).unwrap()
}

#[cfg(test)]
pub(super) fn install_fixture(root: &Path, plugin: Plugin) -> Status {
    install(root, plugin, fixture(plugin)).unwrap().status
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::package::Change;

    #[test]
    #[ignore = "requires independent CLPX editor builds"]
    fn clpx_import_preserves_identity_and_rollback() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        signed::accept(
            root,
            include_str!("../../../plugin-sdk/packages.fixture.json"),
        )
        .unwrap();
        for plugin in [Plugin::Canvas, Plugin::Drawio] {
            let old = original(plugin);
            let new = old
                .parent()
                .unwrap()
                .parent()
                .unwrap()
                .join(old.file_name().unwrap());
            for file in [old, new] {
                let (archive::Package::View(id, payload), proof) =
                    archive::read_import(&file.with_extension("clpx"), root).unwrap()
                else {
                    panic!()
                };
                assert_eq!(id, plugin);
                assert_eq!(payload.bytes, fs::read(&file).unwrap());
                let release = payload.release.clone();
                assert_eq!(proof.is_some(), release == plugin.release(true).unwrap());
                let info = install_with(root, plugin, payload, proof.as_ref()).unwrap();
                assert_eq!(info.status, Status::Disabled);
                if proof.is_some() {
                    assert_eq!(
                        signed::receipt(root, plugin, &release.version).unwrap(),
                        release
                    );
                    let path = root
                        .join("plugins")
                        .join(plugin.editor_id().unwrap())
                        .join(&release.version)
                        .join("release.json");
                    fs::write(path, b"{}").unwrap();
                    assert!(signed::receipt(root, plugin, &release.version).is_err());
                }
                assert_eq!(
                    installed(root, plugin).unwrap().bytes,
                    fs::read(&file).unwrap()
                );
            }
            assert_eq!(
                rollback(root, plugin).unwrap().version,
                Some(plugin.release(false).unwrap().version)
            );
        }
    }

    #[tokio::test]
    #[ignore = "downloads the signed public catalog and three CLPX packages into a temporary profile"]
    async fn signed_market_end_to_end() {
        use crate::plugins::{local, market};
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        let rows = signed::accept(root, &market::download_index().await.unwrap()).unwrap();
        assert_eq!(rows.len(), 3);
        for row in rows {
            let (proof, selected) = signed::select(root, &row.id, &row.version).unwrap();
            assert_eq!(row, selected);
            let mut bytes = market::package_bytes(&row, |_| {}).await.unwrap();
            let package = row.unpack(&bytes).unwrap();
            bytes[0] ^= 1;
            assert!(row.unpack(&bytes).is_err());
            match package {
                archive::Package::Standalone(_) => panic!("unsupported market entry"),
                archive::Package::Text(source) => {
                    assert_eq!(
                        local::change(root, local::Action::Install { source }).unwrap(),
                        row.id
                    );
                    assert!(local::check_update(root, &row.id, &row.version).is_err());
                }
                archive::Package::View(p, payload) => {
                    let original = fixture(p);
                    install(root, p, original).unwrap();
                    let result = signed::commit(root, &proof, || {
                        install_with(root, p, payload, Some(&proof))
                    })
                    .unwrap();
                    assert_eq!(result.status, Status::Disabled);
                    assert_eq!(result.version.as_deref(), Some(row.version.as_str()));
                    let release = signed::receipt(root, p, &row.version).unwrap();
                    assert_eq!(release, row.release().unwrap());
                    assert_eq!(installed(root, p).unwrap().release, release);
                    assert_eq!(
                        rollback(root, p).unwrap().version,
                        Some(p.release(false).unwrap().version)
                    );
                    remove(root, p).unwrap();
                    assert!(signed::receipt(root, p, &row.version).is_err());
                }
            }
        }
    }
    #[test]
    fn empty_profile_requires_external_package() {
        let t = tempfile::tempdir().unwrap();
        for p in [Plugin::Canvas, Plugin::Drawio] {
            let root = t.path();
            assert_eq!(info(root, p).unwrap().status, Status::Available);
            assert_eq!(info(root, p).unwrap().fallback, None);
            assert!(package::change(p, &root.join(p.file()), Change::Install, None).is_err());
            assert!(installed(root, p).is_err());
            assert!(rollback(root, p).is_err());
            assert!(online_payload(vec![0; 100], p).is_err());
            assert!(!root.join(p.file()).exists());
        }
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn old_bundled_grant_requires_explicit_repair_and_reapproval() {
        let t = tempfile::tempdir().unwrap();
        for p in [Plugin::Canvas, Plugin::Drawio] {
            let root = t.path();
            let path = root.join(p.file());
            let source = record(p, &fixture(p)).unwrap();
            let legacy = serde_json::json!({"package":source,"enabled":true,"approvedDigest":package::digest(&source)});
            fs::write(&path, legacy.to_string()).unwrap();
            assert_eq!(info(root, p).unwrap().status, Status::Missing);
            assert!(installed(root, p).is_err());
            assert!(rollback(root, p).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), legacy.to_string());
            let parent = original(p).parent().unwrap().parent().unwrap().to_owned();
            let update = parent.join(original(p).file_name().unwrap());
            let downloaded = online_payload(fs::read(update).unwrap(), p).unwrap();
            let fixed = install(root, p, downloaded).unwrap();
            assert_eq!(fixed.status, Status::Disabled);
            assert_eq!(fixed.fallback, None);
            assert!(rollback(root, p).is_err());
            // A manually imported original works even without a cached copy.
            let old = install(root, p, fixture(p)).unwrap();
            assert_eq!(old.version, Some(p.release(false).unwrap().version));
            assert_eq!(old.status, Status::Disabled);
            package::change(p, &path, Change::Enable, None).unwrap();
            assert_eq!(info(root, p).unwrap().status, Status::Enabled);
            fs::write(
                location(root, p, p.release(false).unwrap(), false)
                    .unwrap()
                    .unwrap(),
                b"damaged",
            )
            .unwrap();
            assert_eq!(info(root, p).unwrap().status, Status::Missing);
            assert_eq!(install_fixture(root, p), Status::Disabled);
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&fs::read(&path).unwrap()).unwrap()
                    ["approvedDigest"],
                serde_json::Value::Null
            );
        }
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn imports_verified_views_only_and_uninstalls_separately() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        for plugin in [Plugin::Canvas, Plugin::Drawio] {
            let file = original(plugin);
            assert!(installed(root, plugin).is_err());
            let other = if plugin == Plugin::Canvas {
                Plugin::Drawio
            } else {
                Plugin::Canvas
            };
            assert!(verified(&file, other).is_err());
            let payload = verified(&file, plugin).unwrap();
            assert_eq!(
                install(root, plugin, payload).unwrap().status,
                Status::Disabled
            );
            let actual = installed(root, plugin).unwrap();
            assert_eq!(actual.bytes, fs::read(&file).unwrap());
            let version = plugin.release(false).unwrap();
            fs::write(
                location(root, plugin, version, false).unwrap().unwrap(),
                b"changed",
            )
            .unwrap();
            assert!(installed(root, plugin).is_err());
            remove(root, plugin).unwrap();
            assert!(installed(root, plugin).is_err());
            package::change(plugin, &root.join(plugin.file()), Change::Uninstall, None).unwrap();
        }
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn online_installs_reject_truncation_and_downgrade_even_with_a_valid_fallback() {
        for plugin in [Plugin::Canvas, Plugin::Drawio] {
            assert!(online_payload(vec![0; 100], plugin).is_err());
            assert!(online_payload(fs::read(original(plugin)).unwrap(), plugin).is_err());
        }
    }

    #[tokio::test]
    #[ignore = "downloads both public drawing releases into isolated profiles"]
    async fn official_market_install_and_upgrade() {
        let t = tempfile::tempdir().unwrap();
        for plugin in [Plugin::Canvas, Plugin::Drawio] {
            let root = t.path();
            let path = root.join(plugin.file());
            let release = plugin.release(true).unwrap();
            let mut last = 0;
            let bytes = crate::plugins::market::view_bytes(plugin, &release.version, |n| {
                assert!(n > last && n <= 100);
                last = n;
            })
            .await
            .unwrap();
            assert_eq!(last, 100);
            assert_eq!(
                upgrade_from(root, plugin).unwrap().status,
                Status::Available
            );
            for status in [Status::Available, Status::Disabled] {
                assert_eq!(upgrade_from(root, plugin).unwrap().status, status);
                let payload = online_payload(bytes.clone(), plugin).unwrap();
                let result = install(root, plugin, payload).unwrap();
                assert_eq!(result.status, Status::Disabled);
                assert_eq!(result.version, Some(release.version.clone()));
                assert!(upgrade_from(root, plugin).is_err());
                assert_eq!(installed(root, plugin).unwrap().bytes, bytes);
                assert_eq!(
                    package::change(plugin, &path, Change::Enable, None).unwrap(),
                    Status::Enabled
                );
                assert!(rollback(root, plugin).is_err());
                package::change(plugin, &path, Change::Disable, None).unwrap();
                let back = if status == Status::Available {
                    assert_eq!(result.fallback, None);
                    assert!(rollback(root, plugin).is_err());
                    install(root, plugin, fixture(plugin)).unwrap()
                } else {
                    rollback(root, plugin).unwrap()
                };
                assert_eq!(back.status, Status::Disabled);
                assert_eq!(back.version, Some(plugin.release(false).unwrap().version));
            }
        }
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn version_text_and_self_declared_digest_do_not_authorize_an_update() {
        let t = tempfile::tempdir().unwrap();
        for p in [Plugin::Canvas, Plugin::Drawio] {
            let path = t.path().join(p.file());
            let fake = record(p, &fixture(p)).unwrap().replacen(
                &p.release(false).unwrap().version,
                &p.release(true).unwrap().version,
                1,
            );
            fs::write(&path,serde_json::to_vec(&serde_json::json!({"enabled":true,"approvedDigest":package::digest(&fake),"package":fake})).unwrap()).unwrap();
            assert_eq!(package::status(p, &path), Status::Invalid);
            assert!(installed(t.path(), p).is_err());
        }
    }

    #[test]
    #[ignore = "requires the two locally built independent releases"]
    fn upgrade_and_rollback_require_distinct_grants() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        for (p, folder) in [(Plugin::Canvas, "excalidraw"), (Plugin::Drawio, "drawio")] {
            let path = root.join(p.file());
            let host = UiHost::for_example(root);
            let mut session = super::super::Session {
                plugin: p,
                payload: Arc::new(fixture(p)),
                note: None,
                ready: None,
                sequence: 0,
                selected: None,
                flush: None,
            };
            let package_path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
                "../../clipo-plugin-{folder}/dist/{}.clipoview",
                p.editor_id().unwrap()
            ));
            let import = || install(root, p, verified(&package_path, p)?);
            let change = |action| package::change(p, &path, action, None).unwrap();
            install(root, p, verified(&original(p), p).unwrap()).unwrap();
            assert_eq!(change(Change::Enable), Status::Enabled);
            let baseline = fs::read(&path).unwrap();
            assert!(import().is_err());
            assert_eq!(fs::read(&path).unwrap(), baseline);
            change(Change::Disable);
            let prior = fs::read(&path).unwrap();
            let target = location(root, p, p.release(true).unwrap(), true)
                .unwrap()
                .unwrap();
            let bad = root.join("truncated");
            fs::write(&bad, b"broken").unwrap();
            assert!(verified(&bad, p).is_err());
            assert_eq!(fs::read(&path).unwrap(), prior);
            assert_eq!(
                installed(root, p).unwrap().release,
                p.release(false).unwrap()
            );
            let info = import().unwrap();
            assert_eq!(info.status, Status::Disabled);
            assert_eq!(info.version, Some(p.release(true).unwrap().version));
            assert_eq!(info.fallback, Some(p.release(false).unwrap().version));
            let registration: serde_json::Value =
                serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert!(registration["approvedDigest"].is_null());
            assert_eq!(registration.as_object().unwrap().len(), 3);
            assert_eq!(change(Change::Enable), Status::Enabled);
            assert!(rollback(root, p).is_err());
            assert!(host.authorize_session(&session).is_err());
            session.payload = installed(root, p).unwrap();
            assert!(host.authorize_session(&session).is_ok());
            assert_ne!(baseline, fs::read(&path).unwrap());
            assert_eq!(
                installed(root, p).unwrap().release,
                p.release(true).unwrap()
            );
            change(Change::Disable);
            fs::rename(&target, root.join(folder)).unwrap();
            assert!(installed(root, p).is_err());
            fs::copy(original(p), &target).unwrap();
            assert!(installed(root, p).is_err());
            assert_eq!(rollback(root, p).unwrap().status, Status::Disabled);
            assert_eq!(fs::read(&path).unwrap(), prior);
            assert_eq!(change(Change::Enable), Status::Enabled);
            assert_eq!(
                installed(root, p).unwrap().release,
                p.release(false).unwrap()
            );
            assert_eq!(fs::read(&path).unwrap(), baseline);
            assert!(host.authorize_session(&session).is_err());
        }
    }
}
