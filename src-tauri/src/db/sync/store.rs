use super::*;
use reqwest::{Client, Method, Url};
use ring::{digest, hmac};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use vault::hex;
pub const MAX: usize = 64 * 1024 * 1024;

#[derive(Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub provider: String,
    #[serde(skip_serializing)]
    pub password: String,
    pub url: String,
    pub user: String,
    pub app_password: String,
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub prefix: String,
    pub access_key: String,
    pub secret_key: String,
    pub folder: String,
    pub history: bool,
    pub chat: bool,
}
pub enum Store {
    Folder(PathBuf),
    Http(Client, Url, Box<Settings>),
}
fn valid(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}
fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}
fn sha(data: &[u8]) -> String {
    hex(digest::digest(&digest::SHA256, data).as_ref())
}
fn mac(key: &[u8], data: &str) -> Vec<u8> {
    hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), data.as_bytes())
        .as_ref()
        .to_vec()
}
fn sign(
    req: reqwest::RequestBuilder,
    c: &Settings,
    u: &Url,
    m: &Method,
    body: &[u8],
) -> reqwest::RequestBuilder {
    let time = chrono::Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let day = &time[..8];
    let hash = sha(body);
    let host = match u.port() {
        Some(port) => format!("{}:{port}", u.host_str().unwrap_or("")),
        None => u.host_str().unwrap_or("").to_owned(),
    };
    let headers = "host;x-amz-content-sha256;x-amz-date";
    let canonical=format!("{m}\n{}\n{}\nhost:{host}\nx-amz-content-sha256:{hash}\nx-amz-date:{time}\n\n{headers}\n{hash}",u.path(),u.query().unwrap_or(""));
    let scope = format!("{day}/{}/s3/aws4_request", c.region);
    let string = format!(
        "AWS4-HMAC-SHA256\n{time}\n{scope}\n{}",
        sha(canonical.as_bytes())
    );
    let mut key = format!("AWS4{}", c.secret_key).into_bytes();
    for part in [day, &c.region, "s3", "aws4_request"] {
        key = mac(&key, part)
    }
    req.header("x-amz-date", time)
        .header("x-amz-content-sha256", hash)
        .header(
            "Authorization",
            format!(
                "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={headers}, Signature={}",
                c.access_key,
                hex(&mac(&key, &string))
            ),
        )
}
fn xml_values(data: &[u8], tag: &[u8]) -> Res<Vec<String>> {
    use quick_xml::{events::Event, Reader};
    let mut reader = Reader::from_str(std::str::from_utf8(data).map_err(|_| "Invalid XML")?);
    let mut values = vec![];
    loop {
        match reader.read_event().map_err(|_| "Invalid XML")? {
            Event::Start(t) if t.local_name().as_ref() == tag => {
                let raw = reader.read_text(t.name()).map_err(|_| "Invalid XML")?;
                values.push(
                    quick_xml::escape::unescape(&raw)
                        .map_err(|_| "Invalid XML")?
                        .into_owned(),
                );
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(values)
}
impl Store {
    pub fn new(mut c: Settings, root: &Path) -> Res<Self> {
        if c.provider == "folder" {
            let dir = fs::canonicalize(&c.folder).map_err(|_| "Choose an existing folder")?;
            let local = fs::canonicalize(root).map_err(|_| "Invalid app data directory")?;
            if !dir.is_dir() || dir.starts_with(&local) || local.starts_with(&dir) {
                return Err("Choose a separate folder".into());
            }
            return Ok(Self::Folder(dir));
        }
        let target = match c.provider.as_str() {
            "webdav" => &c.url,
            "s3" => {
                if !valid(&c.bucket)
                    || c.region.is_empty()
                    || c.access_key.is_empty()
                    || c.secret_key.is_empty()
                {
                    return Err("Incomplete S3 settings".into());
                }
                let prefix = c.prefix.trim_matches('/');
                if !prefix.is_empty() && !prefix.split('/').all(valid) {
                    return Err("Invalid S3 prefix".into());
                }
                c.prefix = format!("{}/", if prefix.is_empty() { "Clipo" } else { prefix });
                &c.endpoint
            }
            _ => return Err("Invalid provider".into()),
        };
        let mut base = Url::parse(target).map_err(|_| "Invalid URL")?;
        if base.scheme() != "https"
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return Err("Use an HTTPS URL without credentials or query".into());
        }
        if !base.path().ends_with('/') {
            base.path_segments_mut()
                .map_err(|_| "Invalid path")?
                .push("");
        }
        if c.provider == "s3" {
            base = base
                .join(&format!("{}/", c.bucket))
                .map_err(|_| "Invalid bucket")?;
        }
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|_| "Network unavailable")?;
        Ok(Self::Http(client, base, Box::new(c)))
    }
    async fn request(&self, method: Method, path: &str, body: &[u8]) -> Res<(u16, Vec<u8>)> {
        let Self::Http(client, base, c) = self else {
            return Err("Invalid storage".into());
        };
        let url = base.join(path).map_err(|_| "Invalid object path")?;
        let mut req = client.request(method.clone(), url.clone());
        if method == Method::PUT {
            req = req.header("If-None-Match", "*").body(body.to_vec());
        }
        if c.provider == "s3" {
            req = sign(req, c, &url, &method, body)
        } else {
            if !c.user.is_empty() {
                req = req.basic_auth(&c.user, Some(&c.app_password))
            }
            if method.as_str() == "PROPFIND" {
                req = req.header("Depth", "1")
            }
        }
        let mut response = req.send().await.map_err(|_| "Connection failed")?;
        let status = response.status().as_u16();
        if !matches!(status, 200 | 201 | 204 | 207 | 412) {
            return Err(format!("Storage HTTP {status}"));
        }
        let mut out = vec![];
        while let Some(chunk) = response.chunk().await.map_err(|_| "Interrupted download")? {
            if out.len() + chunk.len() > MAX {
                return Err("Object exceeds 64 MiB".into());
            }
            out.extend_from_slice(&chunk)
        }
        Ok((status, out))
    }
    pub async fn list(&self) -> Res<Vec<String>> {
        let mut names = vec![];
        match self {
            Self::Folder(dir) => {
                for entry in fs::read_dir(dir).map_err(|_| "Cannot read folder")? {
                    let name = entry
                        .map_err(|_| "Cannot list folder")?
                        .file_name()
                        .to_string_lossy()
                        .into_owned();
                    if !name.starts_with(".clipo-tmp-") {
                        names.push(name)
                    }
                }
            }
            Self::Http(_, base, c) if c.provider == "webdav" => {
                let (status, data) = self
                    .request(Method::from_bytes(b"PROPFIND").unwrap(), "", &[])
                    .await?;
                let hrefs = xml_values(&data, b"href")?;
                if status != 207 || hrefs.is_empty() {
                    return Err("Invalid WebDAV directory".into());
                }
                for href in hrefs {
                    let u = base.join(&href).map_err(|_| "Invalid WebDAV response")?;
                    if u.path().trim_end_matches('/') == base.path().trim_end_matches('/') {
                        continue;
                    }
                    names.push(
                        u.path()
                            .trim_end_matches('/')
                            .rsplit('/')
                            .next()
                            .unwrap_or("")
                            .to_owned(),
                    );
                }
            }
            Self::Http(_, _, c) => {
                let mut cursor = String::new();
                loop {
                    let query = format!("?{cursor}list-type=2&prefix={}", encode(&c.prefix));
                    let (_, data) = self.request(Method::GET, &query, &[]).await?;
                    if xml_values(&data, b"IsTruncated")?.is_empty() {
                        return Err("Invalid S3 listing".into());
                    }
                    for key in xml_values(&data, b"Key")? {
                        if let Some(name) = key.strip_prefix(&c.prefix) {
                            if !name.is_empty() {
                                names.push(name.to_owned())
                            }
                        }
                    }
                    if xml_values(&data, b"IsTruncated")?[0] != "true" {
                        break;
                    }
                    let next = xml_values(&data, b"NextContinuationToken")?
                        .pop()
                        .ok_or("Missing S3 cursor")?;
                    let part = format!("continuation-token={}&", encode(&next));
                    if cursor == part {
                        return Err("Repeated S3 cursor".into());
                    }
                    cursor = part;
                }
            }
        }
        Ok(names)
    }
    fn key(&self, name: &str) -> String {
        match self {
            Self::Http(_, _, c) if c.provider == "s3" => format!("{}{name}", c.prefix),
            _ => name.into(),
        }
    }
    pub async fn get(&self, name: &str) -> Res<Vec<u8>> {
        if !valid(name) {
            return Err("Invalid object name".into());
        }
        match self {
            Self::Folder(dir) => {
                let path = dir.join(name);
                let meta = fs::symlink_metadata(&path).map_err(|_| "Object not available yet")?;
                if !meta.is_file() || meta.len() > MAX as u64 {
                    return Err("Invalid object".into());
                }
                fs::read(path).map_err(|_| "Read failed".into())
            }
            _ => {
                let (status, data) = self.request(Method::GET, &self.key(name), &[]).await?;
                if status != 200 {
                    return Err("Invalid read response".into());
                }
                Ok(data)
            }
        }
    }
    pub async fn create(&self, name: &str, data: &[u8]) -> Res<bool> {
        if !valid(name) || data.len() > MAX {
            return Err("Invalid name or object exceeds 64 MiB".into());
        }
        match self {
            Self::Folder(dir) => {
                let mut file = tempfile::Builder::new()
                    .prefix(".clipo-tmp-")
                    .tempfile_in(dir)
                    .map_err(|_| "Folder is not writable")?;
                file.write_all(data)
                    .and_then(|_| file.as_file().sync_all())
                    .map_err(|_| "Write failed")?;
                match file.persist_noclobber(dir.join(name)) {
                    Ok(_) => Ok(true),
                    Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
                    Err(_) => Err("Cannot publish".into()),
                }
            }
            _ => {
                let (status, _) = self.request(Method::PUT, &self.key(name), data).await?;
                match status {
                    200 | 201 | 204 => Ok(true),
                    412 => Ok(false),
                    _ => Err("Unexpected upload response".into()),
                }
            }
        }
    }
}

#[test]
fn listing_and_no_overwrite() {
    assert_eq!(
        xml_values(
            b"<d:multistatus><d:href>/vault/a</d:href></d:multistatus>",
            b"href"
        )
        .unwrap(),
        vec!["/vault/a"]
    );
    assert_eq!(
        xml_values(
            b"<ListBucketResult><Key>p/file</Key></ListBucketResult>",
            b"Key"
        )
        .unwrap(),
        vec!["p/file"]
    );
    let dir = tempfile::tempdir().unwrap();
    let store = Store::Folder(dir.path().into());
    tauri::async_runtime::block_on(async {
        assert!(store.create("test", b"one").await.unwrap());
        assert!(!store.create("test", b"two").await.unwrap());
        assert_eq!(store.get("test").await.unwrap(), b"one");
        assert!(store.get("../test").await.is_err());
    });
}

#[cfg(test)]
mod protocol_tests {
    use super::*;
    use tiny_http::{Response, Server};
    #[test]
    fn webdav_listing_conditions_and_failures() {
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = Url::parse(&format!("http://{}/dav/", server.server_addr())).unwrap();
        let worker = std::thread::spawn(move || {
            for code in [207, 201, 412, 401, 507] {
                let request = server
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap()
                    .unwrap();
                assert!(request
                    .headers()
                    .iter()
                    .any(|h| h.field.equiv("Authorization")));
                if code == 207 {
                    assert_eq!(request.method().as_str(), "PROPFIND");
                    assert!(request
                        .headers()
                        .iter()
                        .any(|h| h.field.equiv("Depth") && h.value.as_str() == "1"));
                } else {
                    assert_eq!(request.url(), "/dav/batch.enc");
                    assert!(request
                        .headers()
                        .iter()
                        .any(|h| h.field.equiv("If-None-Match") && h.value.as_str() == "*"));
                }
                request.respond(Response::from_string("<d:multistatus><d:href>/dav/</d:href><d:href>/dav/batch.enc</d:href></d:multistatus>").with_status_code(code)).unwrap();
            }
        });
        let store = Store::Http(
            Client::builder().no_proxy().build().unwrap(),
            base,
            Box::new(Settings {
                provider: "webdav".into(),
                user: "fixture".into(),
                app_password: "synthetic".into(),
                ..Default::default()
            }),
        );
        tauri::async_runtime::block_on(async {
            assert_eq!(store.list().await.unwrap(), vec!["batch.enc"]);
            assert!(store.create("batch.enc", b"1").await.unwrap());
            assert!(!store.create("batch.enc", b"2").await.unwrap());
            for code in [401, 507] {
                assert_eq!(
                    store.create("batch.enc", b"3").await.unwrap_err(),
                    format!("Storage HTTP {code}")
                )
            }
        });
        worker.join().unwrap();
    }
    #[test]
    fn s3_paginated_listing_and_conditional_put() {
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = Url::parse(&format!("http://{}/bucket/", server.server_addr())).unwrap();
        let worker = std::thread::spawn(move || {
            for (path,code,body) in [
                ("/bucket/?list-type=2&prefix=user%2F",200,"<IsTruncated>true</IsTruncated><Key>user/a</Key><NextContinuationToken>a+/=</NextContinuationToken>"),
                ("/bucket/?continuation-token=a%2B%2F%3D&list-type=2&prefix=user%2F",200,"<IsTruncated>false</IsTruncated><Key>other/x</Key><Key>user/b</Key>"),
                ("/bucket/user/c",201,""),("/bucket/user/c",412,""),("/bucket/user/c",403,"")
            ]{
                let request=server.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
                assert_eq!(request.url(),path);
                assert!(request.headers().iter().any(|h|h.field.equiv("Authorization")&&h.value.as_str().starts_with("AWS4-HMAC-SHA256 Credential=fixture/")));
                if code!=200{assert!(request.headers().iter().any(|h|h.field.equiv("If-None-Match")))}
                request.respond(Response::from_string(format!("<ListBucketResult>{body}</ListBucketResult>")).with_status_code(code)).unwrap();
            }
        });
        let store = Store::Http(
            Client::builder().no_proxy().build().unwrap(),
            base,
            Box::new(Settings {
                provider: "s3".into(),
                prefix: "user/".into(),
                region: "test".into(),
                access_key: "fixture".into(),
                secret_key: "synthetic".into(),
                ..Default::default()
            }),
        );
        tauri::async_runtime::block_on(async {
            assert_eq!(store.list().await.unwrap(), vec!["a", "b"]);
            assert!(store.create("c", b"1").await.unwrap());
            assert!(!store.create("c", b"2").await.unwrap());
            assert_eq!(
                store.create("c", b"3").await.unwrap_err(),
                "Storage HTTP 403"
            );
        });
        worker.join().unwrap();
    }
}
