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
    #[cfg(test)]
    #[serde(skip)]
    Selection,
}

impl Plugin {
    pub fn source(self) -> &'static str {
        match self {
            Self::Json => JSON_PACKAGE,
            Self::Daily => include_str!("daily.js"),
            #[cfg(test)]
            Self::Selection => include_str!("selection.js"),
        }
    }

    pub fn file(self) -> &'static str {
        match self {
            Self::Json => "json-format.plugin.json",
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
}

fn digest(source: &str) -> String {
    format!("{:x}", Sha256::digest(source.as_bytes()))
}

// The file is a single JS expression with a JSON comment, never an archive or a path.
// Exact bytes from the application are the only trusted source until OS sandbox validation.
fn validate(plugin: Plugin, source: &str) -> Result<(), &'static str> {
    if source.len() > super::runtime::MAX_INPUT {
        return Err("size");
    }
    let header = source
        .lines()
        .next()
        .and_then(|s| s.strip_prefix("// "))
        .ok_or("manifest")?;
    let info: Manifest = serde_json::from_str(header).map_err(|_| "manifest")?;
    let (id, name, permission) = match plugin {
        Plugin::Json => ("clipo.json-format", "JSON Format", "selectedText"),
        Plugin::Daily => ("clipo.daily", "Daily Notes", "knowledge.proposeCreate"),
        #[cfg(test)]
        Plugin::Selection => ("clipo.selection", "Change Case", "editor.replaceSelection"),
    };
    if info.id != id
        || info.name != name
        || info.version != "1.0.0"
        || info.api_version != 1
        || info.permissions != [permission]
    {
        return Err("incompatible");
    }
    if source != plugin.source() {
        return Err("untrusted");
    }
    Ok(())
}

pub fn status(plugin: Plugin, path: &Path) -> Status {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Status::Available,
        Ok(meta) if meta.is_file() && meta.len() <= 2 * 1024 * 1024 => (),
        _ => return Status::Invalid,
    }
    let Some(record) = fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Installation>(&bytes).ok())
    else {
        return Status::Invalid;
    };
    if validate(plugin, &record.package).is_err() {
        return Status::Invalid;
    }
    if record.enabled && record.approved_digest == Some(digest(plugin.source())) {
        Status::Enabled
    } else {
        Status::Disabled
    }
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
    let current = status(plugin, path);
    let enabled = match action {
        Change::Install => {
            validate(plugin, local.as_deref().unwrap_or(plugin.source()))?;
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
    let record = Installation {
        enabled,
        approved_digest: enabled.then(|| digest(plugin.source())),
        package: plugin.source().into(),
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
