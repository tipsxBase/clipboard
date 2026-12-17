use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};
use tempfile::NamedTempFile;

pub const JSON_PACKAGE: &str = include_str!("json-format.js");

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Plugin {
    Json,
    Daily,
    Canvas,
    Drawio,
    #[cfg(test)]
    #[serde(skip)]
    Selection,
}

// Version selection is derived from the trusted installation record, never a
// directory name or a version string supplied by an editor.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Release {
    pub version: String,
    pub sha256: String,
    pub script: String,
    pub record_hash: String,
}

impl Plugin {
    pub(super) fn release(self, updated: bool) -> Result<Release, &'static str> {
        Ok(match (self, updated) {
            (Self::Canvas, false) => Release {
                version: "1.4.0".into(),
                sha256: "2f865258b517ab243d404e44ba8d5d79e2ebc2bc1708bc22b10f3e73fc68b975".into(),
                script: "weW1Qz2UI1G2dd5aSCNNLe4TW3KmDGXbwrA6mrsUqkw=".into(),
                record_hash: "708d5ba367937b37ee68835a393e421120e16192901127abdc10933dfff4494c"
                    .into(),
            },
            (Self::Drawio, false) => Release {
                version: "1.1.0".into(),
                sha256: "3436164ff1ab34b98a5775c94fc6a5d2231a0ba97f87a0e9bbc22212d627bba8".into(),
                script: "D4nQWAhbDwb/M3Uv+kwWTK8Bzt+ePBTqxjPvPA5CiIM=".into(),
                record_hash: "4a0a4c21f3474a2ba4efeffa8a4bbb1bf1b0ac588a2a5defd965497e220b412e"
                    .into(),
            },
            (Self::Canvas, true) => Release {
                version: "1.4.1".into(),
                sha256: "1b4b4596c67b79a29c0c0e661afe4ebf3346a65ca2b8857a6b93b7a1374fc3e7".into(),
                script: "wdWtRD/rqoP5GQ8uFh3R9XChDLcdKg7gtAD0m0ZjiAk=".into(),
                record_hash: "e5a56e60d13a49f9689b7d4e4518135f7c556ba9b1aa3ba8a56e38d17564d2fb"
                    .into(),
            },
            (Self::Drawio, true) => Release {
                version: "1.1.1".into(),
                sha256: "93a5d2eb0d4b169fba912e4b8c40716a49274ad6a32c44614f490b725606b2f9".into(),
                script: "Z1HVTlqTEoMppXPFOfDYRcGW2ByHQ3wkIg91oRG4Wzo=".into(),
                record_hash: "b38ea16bb30006017c0a2b8933aee4c3f208717dc3a78465e2930f3e8e5e33ee"
                    .into(),
            },
            _ => return Err("denied"),
        })
    }

    pub(super) fn editor_id(self) -> Option<&'static str> {
        match self {
            Self::Canvas => Some("clipo.canvas"),
            Self::Drawio => Some("clipo.drawio"),
            _ => None,
        }
    }

    pub(super) fn text_source(self) -> Option<&'static str> {
        match self {
            Self::Json => Some(JSON_PACKAGE),
            Self::Daily => Some(include_str!("daily.js")),
            Self::Canvas | Self::Drawio => None,
            #[cfg(test)]
            Self::Selection => Some(include_str!("selection.js")),
        }
    }

    pub fn file(self) -> &'static str {
        match self {
            Self::Json => "json-format.plugin.json",
            Self::Canvas => "canvas.plugin.json",
            Self::Drawio => "drawio.plugin.json",
            Self::Daily => "daily.plugin.json",
            #[cfg(test)]
            Self::Selection => "selection.plugin.json",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    id: String,
    name: String,
    version: String,
    api_version: u32,
    permissions: Vec<String>,
    contributes: Option<Contributions>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Contributions {
    pub activity: Option<Activity>,
    pub view: View,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Activity {
    pub title: String,
    pub icon: Icon,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Icon {
    PencilRuler,
    PanelsTopLeft,
    Calendar,
    Network,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct View {
    pub r#type: ViewKind,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ViewKind {
    Standalone,
    Collection,
}

pub(super) fn contributions(plugin: Plugin, path: &Path) -> Option<Contributions> {
    let (status, source) = read(plugin, path);
    if status != Status::Enabled {
        return None;
    }
    validate(plugin, &source?, path).ok()?.contributes
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Installation {
    enabled: bool,
    approved_digest: Option<String>,
    package: String,
}

#[derive(Clone, Copy, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Available,
    Disabled,
    Enabled,
    Invalid,
    Missing,
}

pub(super) fn digest(source: &str) -> String {
    format!("{:x}", Sha256::digest(source.as_bytes()))
}

// A view receipt is metadata only. The full external file is verified separately.
fn receipt_release(plugin: Plugin, source: &str, path: &Path) -> Result<Release, &'static str> {
    let hash = digest(source);
    if let Some(pinned) = [plugin.release(false)?, plugin.release(true)?]
        .into_iter()
        .find(|release| release.record_hash == hash)
    {
        return Ok(pinned);
    }
    let header = source
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("<!-- ")?.strip_suffix(" -->"))
        .ok_or("manifest")?;
    let m: Manifest = serde_json::from_str(header).map_err(|_| "manifest")?;
    let release = super::signed::receipt(path.parent().ok_or("storage")?, plugin, &m.version)?;
    if release.record_hash != hash {
        return Err("untrusted");
    }
    Ok(release)
}

fn validate(plugin: Plugin, source: &str, path: &Path) -> Result<Manifest, &'static str> {
    if source.len() > super::runtime::MAX_INPUT {
        return Err("size");
    }
    let header = source
        .lines()
        .next()
        .and_then(|s| match plugin {
            Plugin::Canvas | Plugin::Drawio => s.strip_prefix("<!-- ")?.strip_suffix(" -->"),
            _ => s.strip_prefix("// "),
        })
        .ok_or("manifest")?;
    let info: Manifest = serde_json::from_str(header).map_err(|_| "manifest")?;
    let (id, name, permission) = match plugin {
        Plugin::Json => ("clipo.json-format", "JSON Format", "selectedText"),
        Plugin::Canvas => ("clipo.canvas", "Excalidraw", "workspace.view"),
        Plugin::Drawio => ("clipo.drawio", "Draw.io", "workspace.view"),
        Plugin::Daily => ("clipo.daily", "Daily Notes", "knowledge.proposeCreate"),
        #[cfg(test)]
        Plugin::Selection => ("clipo.selection", "Change Case", "editor.replaceSelection"),
    };
    let (version, permissions) = if plugin.editor_id().is_some() {
        (
            receipt_release(plugin, source, path)?.version,
            vec![permission, "storage.private", "editor.drawing"],
        )
    } else {
        ("1.0.0".to_owned(), vec![permission])
    };
    if info.id != id
        || info.name != name
        || info.version != version
        || info.api_version != 1
        || info.permissions != permissions
    {
        return Err("incompatible");
    }
    if let Some(c) = &info.contributes {
        if !info.permissions.iter().any(|v| v == "workspace.view")
            || (c.view.r#type == ViewKind::Collection
                && !info.permissions.iter().any(|v| v == "storage.private"))
            || c.activity.as_ref().is_some_and(|a| {
                a.title.trim().is_empty()
                    || a.title.len() > 64
                    || a.title.chars().any(char::is_control)
            })
        {
            return Err("contributes");
        }
    }
    if plugin
        .text_source()
        .is_some_and(|expected| expected != source)
    {
        return Err("untrusted");
    }
    Ok(info)
}

fn read(plugin: Plugin, path: &Path) -> (Status, Option<String>) {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (Status::Available, None),
        Ok(meta) if meta.is_file() && meta.len() <= 2 * 1024 * 1024 => (),
        _ => return (Status::Invalid, None),
    }
    let Some(record) = fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Installation>(&bytes).ok())
    else {
        return (Status::Invalid, None);
    };
    if validate(plugin, &record.package, path).is_err() {
        return (Status::Invalid, None);
    }
    let enabled = record.enabled && record.approved_digest == Some(digest(&record.package));
    (
        if enabled {
            Status::Enabled
        } else {
            Status::Disabled
        },
        Some(record.package),
    )
}

pub fn status(plugin: Plugin, path: &Path) -> Status {
    read(plugin, path).0
}

pub(super) fn selected(plugin: Plugin, path: &Path) -> Result<(Status, Release), &'static str> {
    let (status, source) = read(plugin, path);
    let release = match source {
        Some(source) => receipt_release(plugin, &source, path)?,
        None => plugin.release(false)?,
    };
    Ok((status, release))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Change {
    Install,
    Enable,
    Disable,
    Uninstall,
}

pub fn change(
    plugin: Plugin,
    path: &Path,
    action: Change,
    local: Option<String>,
) -> Result<Status, &'static str> {
    if plugin.editor_id().is_some() && (local.is_some() || matches!(action, Change::Install)) {
        return Err("external_package_required");
    }
    let (current, source) = read(plugin, path);
    let enabled = match action {
        Change::Install => {
            validate(
                plugin,
                local.as_deref().or(plugin.text_source()).ok_or("missing")?,
                path,
            )?;
            if current != Status::Available {
                return Err("already_installed");
            }
            false
        }
        Change::Enable if current == Status::Disabled => true,
        Change::Disable if current == Status::Enabled => false,
        Change::Uninstall if current != Status::Available => {
            fs::remove_file(path).map_err(|_| "storage")?;
            return Ok(Status::Available);
        }
        _ => return Err("conflict"),
    };
    save(
        plugin,
        path,
        current,
        source
            .or_else(|| plugin.text_source().map(str::to_owned))
            .ok_or("missing")?,
        enabled,
    )
}

pub(super) fn switch_editor(
    plugin: Plugin,
    path: &Path,
    source: String,
) -> Result<Status, &'static str> {
    plugin.editor_id().ok_or("denied")?;
    validate(plugin, &source, path)?;
    let current = status(plugin, path);
    if !matches!(current, Status::Available | Status::Disabled) {
        return Err("conflict");
    }
    save(plugin, path, current, source, false)
}

fn save(
    plugin: Plugin,
    path: &Path,
    current: Status,
    source: String,
    enabled: bool,
) -> Result<Status, &'static str> {
    let record = Installation {
        enabled,
        approved_digest: enabled.then(|| digest(&source)),
        package: source,
    };
    let mut tmp = NamedTempFile::new_in(path.parent().ok_or("storage")?).map_err(|_| "storage")?;
    tmp.write_all(&serde_json::to_vec(&record).map_err(|_| "storage")?)
        .map_err(|_| "storage")?;
    tmp.as_file().sync_all().map_err(|_| "storage")?;
    if current == Status::Available {
        tmp.persist_noclobber(path).map_err(|_| "storage")?;
    } else {
        tmp.persist(path).map_err(|_| "storage")?;
    }
    Ok(status(plugin, path))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lifecycle_and_digest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("plugin");
        assert!(change(Plugin::Json, &path, Change::Enable, None).is_err());
        assert_eq!(
            change(
                Plugin::Json,
                &path,
                Change::Install,
                Some(JSON_PACKAGE.into())
            )
            .unwrap(),
            Status::Disabled
        );
        assert_eq!(
            change(Plugin::Json, &path, Change::Enable, None).unwrap(),
            Status::Enabled
        );
        let saved = fs::read_to_string(&path).unwrap();
        for invalid in [
            JSON_PACKAGE.replace("clipo.json-format", "../x"),
            JSON_PACKAGE.replace("apiVersion\":1", "apiVersion\":2"),
            format!("{JSON_PACKAGE} "),
            "// {}".into(),
        ] {
            assert!(change(Plugin::Json, &path, Change::Install, Some(invalid)).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), saved);
        }
        assert_eq!(status(Plugin::Json, &path), Status::Enabled);
        fs::write(&path, saved.replace(&digest(JSON_PACKAGE), "wrong")).unwrap();
        assert_eq!(status(Plugin::Json, &path), Status::Disabled);
        change(Plugin::Json, &path, Change::Enable, None).unwrap();
        assert_eq!(
            change(Plugin::Json, &path, Change::Disable, None).unwrap(),
            Status::Disabled
        );
        assert_eq!(
            change(Plugin::Json, &path, Change::Uninstall, None).unwrap(),
            Status::Available
        );
        assert_eq!(status(Plugin::Json, &path), Status::Available);
    }
}
