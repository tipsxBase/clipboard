// The index authorizes distribution, never execution. Identity, permissions,
// compatibility and the decoded runtime bytes remain independent checks.
use super::{
    archive, local,
    package::{Plugin, Release},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature;
use serde::{Deserialize, Serialize};

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::Path,
    sync::Mutex,
};

const KEY: &str = "VBbHlzNmsQSrhAU3AeECNICDcDE/qpDwDmWDFieLlYc=";
const LIMIT: usize = 256 * 1024;
const CACHE: &str = "plugin-catalog.json";
const HISTORY_LIMIT: usize = 16 * 1024 * 1024;
static LOCK: Mutex<()> = Mutex::new(());
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Row {
    pub id: String,
    pub version: String,
    name: String,
    api_version: u32,
    permissions: Vec<String>,
    publisher: String,
    pub url: String,
    pub size: usize,
    pub sha256: String,
    content_sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    script_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    record_hash: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Proof {
    sequence: u64,
    payload: String,
    signature: String,
}

pub(super) fn hash(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
}
pub(super) fn version(s: &str) -> Result<[u32; 3]> {
    if !local::version(s) {
        return Err("version");
    }
    let mut parts = s.split('.').map(|x| x.parse::<u32>().unwrap());
    Ok([
        parts.next().unwrap(),
        parts.next().unwrap(),
        parts.next().unwrap(),
    ])
}
impl Row {
    pub(super) fn editor(&self) -> Option<Plugin> {
        match self.id.as_str() {
            "clipo.canvas" => Some(Plugin::Canvas),
            "clipo.drawio" => Some(Plugin::Drawio),
            _ => None,
        }
    }
    pub(super) fn release(&self) -> Result<Release> {
        Ok(Release {
            version: self.version.clone(),
            sha256: self.content_sha256.clone(),
            script: self.script_hash.clone().ok_or("invalid")?,
            record_hash: self.record_hash.clone().ok_or("invalid")?,
        })
    }
    fn validate(&self) -> Result<()> {
        let v = version(&self.version)?;
        if self.api_version != 1
            || self.url != format!("{}-{}.clpx", self.id, self.version)
            || self.id.split('.').next() != Some(self.publisher.as_str())
            || !(22..=128 * 1024 * 1024).contains(&self.size)
            || !digest(&self.sha256)
            || !digest(&self.content_sha256)
        {
            return Err("invalid");
        }
        if let Some(plugin) = self.editor() {
            let release = self.release()?;
            let old = plugin.release(true)?;
            if self.name
                != if plugin == Plugin::Canvas {
                    "Excalidraw"
                } else {
                    "Draw.io"
                }
                || self.permissions != ["workspace.view", "storage.private", "editor.drawing"]
                || !digest(&release.record_hash)
                || !STANDARD
                    .decode(&release.script)
                    .is_ok_and(|s| s.len() == 32)
                || v < version(&old.version)?
                || (release.version == old.version && release != old)
            {
                return Err("incompatible");
            }
        } else {
            if self.script_hash.is_some() || self.record_hash.is_some() || self.size > 524288 {
                return Err("invalid");
            }
            local::validate_source(&format!("// {}\nx", self.manifest()))?;
        }
        Ok(())
    }
    fn manifest(&self) -> serde_json::Value {
        serde_json::json!({"id":self.id,"name":self.name,"apiVersion":self.api_version,
            "version":self.version,"permissions":self.permissions})
    }
    pub(super) fn unpack(&self, bytes: &[u8]) -> Result<archive::Package> {
        if bytes.len() != self.size || hash(bytes) != self.sha256 {
            return Err("integrity");
        }
        let result = archive::decode_with(bytes, Some(self))?;
        match &result {
            archive::Package::Text(s)
                if self.editor().is_none() && hash(s.as_bytes()) == self.content_sha256 =>
            {
                let raw = s
                    .lines()
                    .next()
                    .and_then(|h| h.strip_prefix("// "))
                    .ok_or("manifest")?;
                if serde_json::from_str::<serde_json::Value>(raw).map_err(|_| "manifest")?
                    != self.manifest()
                {
                    return Err("manifest");
                }
            }
            archive::Package::View(p, v)
                if Some(*p) == self.editor() && v.release == self.release()? =>
            {
                let record = super::ui::view_package::record(*p, v)?;
                let raw = record
                    .lines()
                    .next()
                    .and_then(|h| h.strip_prefix("<!-- ")?.strip_suffix(" -->"))
                    .ok_or("manifest")?;
                let mut expected = self.manifest();
                let icon = if *p == Plugin::Canvas {
                    "pencil-ruler"
                } else {
                    "network"
                };
                expected["contributes"] = serde_json::json!({"activity":{"title":self.name,"icon":icon},"view":{"type":"collection"}});
                if serde_json::from_str::<serde_json::Value>(raw).map_err(|_| "manifest")?
                    != expected
                {
                    return Err("manifest");
                }
                let bytes = if *p == Plugin::Drawio {
                    super::drawio::split(&v.bytes)?.0
                } else {
                    &v.bytes
                };
                let page = std::str::from_utf8(bytes).map_err(|_| "invalid")?;
                let script = page
                    .split_once("<script>")
                    .and_then(|(_, s)| s.rsplit_once("</script>"))
                    .ok_or("invalid")?
                    .0;
                let normalized = if script.contains('\r') {
                    Some(script.replace("\r\n", "\n").replace('\r', "\n"))
                } else {
                    None
                };
                if STANDARD.encode(ring::digest::digest(
                    &ring::digest::SHA256,
                    normalized.as_deref().unwrap_or(script).as_bytes(),
                )) != v.release.script
                {
                    return Err("integrity");
                }
            }
            _ => return Err("integrity"),
        }
        Ok(result)
    }
}
impl Proof {
    fn verify(&self) -> Result<Vec<Row>> {
        let key = STANDARD.decode(KEY).map_err(|_| "key")?;
        self.verify_with(&key)
    }
    fn verify_with(&self, key: &[u8]) -> Result<Vec<Row>> {
        if !(1..=9007199254740991).contains(&self.sequence) || self.payload.len() > LIMIT {
            return Err("invalid");
        }
        let sig = STANDARD.decode(&self.signature).map_err(|_| "signature")?;
        let message = format!("clipo-packages-v1\n{}\n{}", self.sequence, self.payload);
        signature::UnparsedPublicKey::new(&signature::ED25519, key)
            .verify(message.as_bytes(), &sig)
            .map_err(|_| "signature")?;
        let rows: Vec<Row> = serde_json::from_str(&self.payload).map_err(|_| "invalid")?;
        let mut ids = HashSet::new();
        for row in &rows {
            if !ids.insert(&row.id) {
                return Err("duplicate");
            }
            row.validate()?;
        }
        Ok(rows)
    }
    pub(super) fn write(&self, path: &Path) -> Result<()> {
        local::write(
            path,
            &serde_json::to_vec(self).map_err(|_| "invalid")?,
            true,
        )
    }
}
fn read(path: &Path, max: usize) -> Result<Vec<u8>> {
    let m = fs::symlink_metadata(path).map_err(|_| "storage")?;
    if !m.is_file() || m.len() > max as u64 {
        return Err("storage");
    }
    let mut b = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(max as u64 + 1).read_to_end(&mut b))
        .map_err(|_| "storage")?;
    if b.len() > max {
        return Err("size");
    }
    Ok(b)
}
pub(super) fn receipt(root: &Path, p: Plugin, v: &str) -> Result<Release> {
    version(v)?;
    let id = p.editor_id().ok_or("denied")?;
    let mut path = root.to_owned();
    for part in ["plugins", id, v] {
        path.push(part);
        local::directory(&path, false)?;
    }
    let proof: Proof =
        serde_json::from_slice(&read(&path.join("release.json"), LIMIT)?).map_err(|_| "invalid")?;
    proof
        .verify()?
        .iter()
        .find(|row| row.id == id && row.version == v)
        .ok_or("untrusted")?
        .release()
}
fn history(root: &Path) -> Result<Vec<Proof>> {
    let path = root.join(CACHE);
    if !path.try_exists().map_err(|_| "storage")? {
        return Ok(vec![]);
    }
    let all: Vec<Proof> =
        serde_json::from_slice(&read(&path, HISTORY_LIMIT)?).map_err(|_| "invalid")?;
    if all.is_empty() {
        return Err("invalid");
    }
    Ok(all)
}
fn advance(previous: &[Proof], candidate: &Proof, rows: &[Row]) -> Result<Vec<Proof>> {
    if let Some(last) = previous.last() {
        if candidate.sequence < last.sequence
            || (candidate.sequence == last.sequence && last != candidate)
        {
            return Err("rollback");
        }
    }
    // Retain a signed high-water mark for withdrawn IDs, not just current entries.
    let mut known = HashMap::new();
    for (i, p) in previous.iter().enumerate() {
        for row in p.verify()? {
            known.insert(row.id.clone(), (i, row));
        }
    }
    for row in rows {
        if let Some((_, old)) = known.remove(&row.id) {
            if version(&row.version)? < version(&old.version)?
                || (row.version == old.version && *row != old)
            {
                return Err("conflict");
            }
        }
    }
    let keep: HashSet<_> = known.values().map(|(i, _)| *i).collect();
    let mut out: Vec<_> = previous
        .iter()
        .enumerate()
        .filter(|(i, _)| keep.contains(i))
        .map(|(_, p)| p.clone())
        .collect();
    out.push(candidate.clone());
    Ok(out)
}
pub(super) fn accept(root: &Path, raw: &str) -> Result<Vec<Row>> {
    if raw.len() > LIMIT {
        return Err("size");
    }
    let proof: Proof = serde_json::from_str(raw).map_err(|_| "invalid")?;
    let rows = proof.verify()?;
    let _guard = LOCK.lock().map_err(|_| "host")?;
    let old = history(root)?;
    let next = advance(&old, &proof, &rows)?;
    if old != next {
        let data = serde_json::to_vec(&next).map_err(|_| "invalid")?;
        if data.len() > HISTORY_LIMIT {
            return Err("size");
        }
        local::write(&root.join(CACHE), &data, true)?;
    }
    Ok(rows)
}
pub(super) fn cached(root: &Path) -> Result<Option<Vec<Row>>> {
    history(root)?.pop().map(|p| p.verify()).transpose()
}
pub(super) fn current(root: &Path) -> Result<(Proof, Vec<Row>)> {
    let proof = history(root)?.pop().ok_or("missing")?;
    let rows = proof.verify()?;
    Ok((proof, rows))
}
pub(super) fn select(root: &Path, id: &str, v: &str) -> Result<(Proof, Row)> {
    let (proof, rows) = current(root)?;
    let row = rows
        .into_iter()
        .find(|r| r.id == id && r.version == v)
        .ok_or("stale")?;
    Ok((proof, row))
}
pub(super) fn commit<T>(
    root: &Path,
    proof: &Proof,
    write: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let _guard = LOCK.lock().map_err(|_| "host")?;
    if current(root)?.0 != *proof {
        return Err("stale");
    }
    write()
}

#[cfg(test)]
mod tests {
    use super::*;
    const RAW: &str = include_str!("../../../plugin-sdk/packages.fixture.json");

    #[test]
    fn signature_cache_and_withdrawn_identity_are_bound() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let rows = accept(root, RAW).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(accept(root, RAW).unwrap(), rows);
        let (old, stored) = current(root).unwrap();
        assert_eq!(stored, rows);
        assert!(accept(root, &RAW.replace("Excalidraw", "Forged")).is_err());
        let mut bad = old.clone();
        bad.sequence += 1;
        assert!(accept(root, &serde_json::to_string(&bad).unwrap()).is_err());
        assert!(select(root, "clipo.canvas", "1.4.2").is_err());
        assert_eq!(current(root).unwrap().0, old);
        let prior = vec![old.clone()];
        let mut changed = rows.clone();
        changed[0].content_sha256 = "0".repeat(64);
        assert!(advance(&prior, &bad, &changed).is_err());
        changed[0].version = "0.9.0".into();
        assert!(advance(&prior, &bad, &changed).is_err());
        assert_eq!(advance(&prior, &bad, &rows[1..]).unwrap().len(), 2);
        assert!(advance(&[bad], &old, &rows).is_err());
        assert!(commit(root, &old, || Ok(())).is_ok());
        fs::write(root.join(CACHE), b"[]").unwrap();
        assert!(current(root).is_err());
        assert!(accept(root, RAW).is_err());
    }

    #[test]
    fn signature_is_independent_of_release_pins_and_cannot_expand_permissions() {
        use ring::{
            rand::SystemRandom,
            signature::{Ed25519KeyPair, KeyPair},
        };
        let seed = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let key = Ed25519KeyPair::from_pkcs8(seed.as_ref()).unwrap();
        let proof: Proof = serde_json::from_str(RAW).unwrap();
        let mut row = proof.verify().unwrap()[1].clone();
        let sign = |r: &Row| {
            let payload = serde_json::to_string(&[r]).unwrap();
            let signature =
                STANDARD.encode(key.sign(format!("clipo-packages-v1\n2\n{payload}").as_bytes()));
            Proof {
                payload,
                signature,
                sequence: 2,
            }
        };
        row.version = "1.4.2".into();
        row.url = "clipo.canvas-1.4.2.clpx".into();
        // Build a compatible shell outside the compiled pins. The temporary
        // verifier is confined to this test, including the negative cases.
        let mut manifest = row.manifest();
        manifest["contributes"] = serde_json::json!({
            "activity": {"title": "Excalidraw", "icon": "pencil-ruler"},
            "view": {"type": "collection"},
        });
        let page = "<style>\n  :root {\n    font: 13px system-ui;}\n</style><script>\n  window.encodeDrawing ??= null;</script>";
        let source = format!("<!-- {manifest} -->\n{page}");
        let bytes = archive::tests::zip(&[
            ("manifest.json", &manifest.to_string()),
            ("index.html", page),
        ]);
        row.size = bytes.len();
        row.sha256 = hash(&bytes);
        row.content_sha256 = hash(source.as_bytes());
        row.record_hash = Some(hash(
            format!("{source}\n<!-- {} -->", row.content_sha256).as_bytes(),
        ));
        row.script_hash = Some(STANDARD.encode(ring::digest::digest(
            &ring::digest::SHA256,
            b"\n  window.encodeDrawing ??= null;",
        )));
        let next = sign(&row);
        assert!(next.verify().is_err());
        let verified = next.verify_with(key.public_key().as_ref()).unwrap();
        assert_eq!(verified, [row.clone()]);
        assert!(archive::decode_with(&bytes, None).is_err());
        assert!(matches!(
            verified[0].unpack(&bytes).unwrap(),
            archive::Package::View(Plugin::Canvas, _)
        ));
        for field in ["script", "record", "content"] {
            let mut bad = row.clone();
            match field {
                "script" => bad.script_hash = Some(STANDARD.encode([0; 32])),
                "record" => bad.record_hash = Some("0".repeat(64)),
                _ => bad.content_sha256 = "0".repeat(64),
            }
            let verified = sign(&bad).verify_with(key.public_key().as_ref()).unwrap();
            assert!(verified[0].unpack(&bytes).is_err());
        }
        for keyname in ["permissions", "url", "publisher", "name", "size", "version"] {
            let mut bad = row.clone();
            match keyname {
                "permissions" => bad.permissions.push("network".into()),
                "url" => bad.url = "../x.clpx".into(),
                "publisher" => bad.publisher = "other".into(),
                "name" => bad.name = "other".into(),
                "size" => bad.size = usize::MAX,
                _ => bad.version = "../1".into(),
            }
            assert!(sign(&bad).verify_with(key.public_key().as_ref()).is_err());
        }
    }
}
