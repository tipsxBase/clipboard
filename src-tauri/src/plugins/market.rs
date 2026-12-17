// Only the main UI may fetch a registry file. Never accept a URL from IPC.
#[cfg(test)]
use super::package::Plugin;
use super::{archive, local, signed};
use reqwest::{redirect::Policy, Client, StatusCode};
use std::time::Duration;
use tauri::Manager;

const BASE: &str = "https://raw.githubusercontent.com/tipsxBase/clipo-plugins/main/registry/";
const LIMIT: usize = 256 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

#[cfg(test)]
fn address(file: Option<&str>) -> Result<String> {
    let name = match file {
        None => "index.json",
        Some("views.json") => "views.json",
        Some(name)
            if name.len() <= 160
                && name.ends_with(".js")
                && name.as_bytes()[0].is_ascii_lowercase()
                && name.bytes().all(|b| {
                    b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-')
                }) =>
        {
            name
        }
        _ => return Err("denied"),
    };
    Ok(format!("{BASE}{name}"))
}

async fn receive(
    url: &str,
    limit: usize,
    seconds: u64,
    mut progress: impl FnMut(u8),
) -> Result<Vec<u8>> {
    let mut response = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|_| "network")?
        .get(url)
        .send()
        .await
        .map_err(|_| "network")?;
    if response.status() != StatusCode::OK {
        return Err("network");
    }
    if response
        .content_length()
        .is_some_and(|len| len > limit as u64)
    {
        return Err("size");
    }
    let mut bytes = Vec::with_capacity(limit);
    let mut last = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
        if chunk.len() > limit - bytes.len() {
            return Err("size");
        }
        bytes.extend_from_slice(&chunk);
        let percent = (bytes.len() * 100 / limit) as u8;
        if percent > last {
            progress(percent);
            last = percent;
        }
    }
    Ok(bytes)
}

async fn download(url: &str) -> Result<String> {
    String::from_utf8(receive(url, LIMIT, 15, |_| {}).await?).map_err(|_| "integrity")
}

// Neither the downloaded catalog nor IPC can supply a binary URL or grant trust.
#[cfg(test)]
fn view_target(plugin: Plugin, version: &str) -> Result<(String, usize)> {
    let release = plugin.release(true)?;
    if version != release.version {
        return Err("incompatible");
    }
    let id = plugin.editor_id().ok_or("denied")?;
    let size = match plugin {
        Plugin::Canvas => 25_183_770,
        Plugin::Drawio => 84_674_646,
        _ => return Err("denied"),
    };
    Ok((format!("https://raw.githubusercontent.com/tipsxBase/clipo-plugins/view-packages/{id}-{version}.clipoview"), size))
}

#[cfg(test)]
pub(super) async fn view_bytes(
    plugin: Plugin,
    version: &str,
    progress: impl FnMut(u8),
) -> Result<Vec<u8>> {
    let (url, size) = view_target(plugin, version)?;
    let bytes = receive(&url, size, 240, progress).await?;
    if bytes.len() != size {
        return Err("integrity");
    }
    Ok(bytes)
}

pub(super) async fn package_bytes(row: &signed::Row, progress: impl FnMut(u8)) -> Result<Vec<u8>> {
    let url = format!(
        "https://raw.githubusercontent.com/tipsxBase/clipo-plugins/view-packages/{}",
        row.url
    );
    let bytes = receive(&url, row.size, 240, progress).await?;
    if bytes.len() != row.size {
        return Err("integrity");
    }
    Ok(bytes)
}

pub(super) async fn download_index() -> Result<String> {
    download(&format!("{BASE}packages.json")).await
}

#[tauri::command]
pub async fn plugin_market(
    webview: tauri::Webview,
    cached: bool,
) -> Result<Option<Vec<signed::Row>>> {
    if webview.label() != "main" {
        return Err("denied");
    }
    let root = webview
        .state::<crate::state::AppState>()
        .storage_paths
        .root()
        .to_owned();
    let raw = if cached {
        None
    } else {
        Some(download_index().await?)
    };
    tauri::async_runtime::spawn_blocking(move || match raw {
        Some(raw) => signed::accept(&root, &raw).map(Some),
        None => signed::cached(&root),
    })
    .await
    .map_err(|_| "worker")?
}

#[tauri::command]
pub async fn download_text_plugin(
    webview: tauri::Webview,
    id: String,
    version: String,
    progress: tauri::ipc::Channel<u8>,
) -> Result<Vec<local::Entry>> {
    if webview.label() != "main" {
        return Err("denied");
    }
    if !cfg!(target_os = "macos") {
        return Err("unsupported");
    }
    let root = webview
        .state::<crate::state::AppState>()
        .storage_paths
        .root()
        .to_owned();
    let (proof, row) = signed::select(&root, &id, &version)?;
    if row.editor().is_some() {
        return Err("denied");
    }
    let bytes = package_bytes(&row, |value| {
        let _ = progress.send(value);
    })
    .await?;
    tauri::async_runtime::spawn_blocking(move || {
        let archive::Package::Text(source) = row.unpack(&bytes)? else {
            return Err("invalid");
        };
        signed::commit(&root, &proof, || {
            local::apply(
                &root,
                &webview.state::<super::PluginHost>(),
                Some(local::Action::Install { source }),
                Some((&id, &version)),
            )
        })
    })
    .await
    .map_err(|_| "worker")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_registry_only() {
        assert!(view_target(Plugin::Daily, "1.1.1").is_err());
        assert!(view_target(Plugin::Canvas, "../1.4.1").is_err());
        assert!(view_target(Plugin::Drawio, "1.4.1").is_err());
        assert_eq!(
            address(Some("views.json")).unwrap(),
            format!("{BASE}views.json")
        );
        assert_eq!(address(None).unwrap(), format!("{BASE}index.json"));
        assert_eq!(
            address(Some("a.b-1.js")).unwrap(),
            format!("{BASE}a.b-1.js")
        );
        for name in [
            "",
            "index.json",
            "a/b.js",
            "../a.js",
            "https://host/a.js",
            "a%2fb.js",
            "a?b.js",
            "a#b.js",
            "a\\b.js",
            "a.js\n",
        ] {
            assert!(address(Some(name)).is_err());
        }
    }

    #[tokio::test]
    async fn limits_untrusted_responses() {
        use std::{
            io::{Read, Write},
            net::TcpListener,
        };
        async fn fixture(body: &[u8]) -> Result<String> {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/", listener.local_addr().unwrap());
            let data = body.to_vec();
            std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = [0; 2048];
                let _ = socket.read(&mut request);
                let _ = socket.write_all(&data);
            });
            download(&url).await
        }
        assert_eq!(
            fixture(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[]")
                .await
                .unwrap(),
            "[]"
        );
        assert_eq!(
            fixture(b"HTTP/1.1 302 Found\r\nLocation: /other\r\n\r\n").await,
            Err("network")
        );
        assert_eq!(
            fixture(b"HTTP/1.1 200 OK\r\nContent-Length: 262145\r\n\r\n").await,
            Err("size")
        );
        assert_eq!(
            fixture(b"HTTP/1.1 200 OK\r\n\r\n\xff").await,
            Err("integrity")
        );
        let mut large = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        large.extend(vec![b'a'; LIMIT + 1]);
        assert_eq!(fixture(&large).await, Err("size"));
    }

    #[tokio::test]
    #[ignore = "manual public registry smoke test"]
    async fn public_registry() {
        use sha2::{Digest, Sha256};
        let index = download(&address(None).unwrap()).await.unwrap();
        let rows: Vec<serde_json::Value> = serde_json::from_str(&index).unwrap();
        let row = rows
            .iter()
            .find(|row| row["id"] == "example.line-count")
            .unwrap();
        let source = download(&address(Some(row["url"].as_str().unwrap())).unwrap())
            .await
            .unwrap();
        let hash = format!("{:x}", Sha256::digest(source.as_bytes()));
        assert_eq!(row["sha256"], hash);
        #[cfg(target_os = "macos")]
        {
            use crate::plugins::local::{authorized, change, Action};
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            let id = change(
                root,
                Action::Install {
                    source: source.clone(),
                },
            )
            .unwrap();
            assert_eq!(row["id"], id);
            assert!(authorized(root, &id, &hash).is_err());
            change(
                root,
                Action::Enable {
                    id: id.clone(),
                    digest: hash.clone(),
                },
            )
            .unwrap();
            assert_eq!(authorized(root, &id, &hash).unwrap(), source);
        }
    }
}
