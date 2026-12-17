use super::ui::view_package::Payload;
use tauri::http::{Request, Response};

const PARAMS: &str = "embed=1&proto=json&offline=1&local=1&noSaveBtn=1&noExitBtn=1&spin=1";
pub(super) const ASSETS: &[(&str, &str, usize, usize)] = include!("drawio_index.rs");

pub(super) fn frame_url(url: &tauri::Url) -> bool {
    let origin = if cfg!(windows) {
        "http://clipoboard.localhost"
    } else {
        "clipoboard://localhost"
    };
    url.as_str() == format!("{origin}/index.html?{PARAMS}")
}

// Both reviewed versions have the same pinned WAR and resource index.
pub(super) fn split(bytes: &[u8]) -> Result<(&[u8], &[u8]), &'static str> {
    let n = bytes
        .len()
        .checked_sub(ASSETS.last().ok_or("invalid")?.3)
        .ok_or("invalid")?;
    if n == 0 {
        return Err("invalid");
    }
    Ok(bytes.split_at(n))
}

pub(super) fn response(req: &Request<Vec<u8>>, payload: Option<&Payload>) -> Response<Vec<u8>> {
    let denied = || Response::builder().status(403).body(Vec::new()).unwrap();
    if req.method() != "GET" || req.uri().host() != Some("localhost") {
        return denied();
    }
    let Some(payload) = payload else {
        return denied();
    };
    let Ok((page, data)) = split(&payload.bytes) else {
        return denied();
    };
    let path = req.uri().path();
    let (mime, body, policy) = if path == "/" && req.uri().query().is_none() {
        let hash = &payload.release.script;
        ("text/html; charset=utf-8",page,
        format!("default-src 'none'; frame-ancestors 'none'; frame-src 'self'; script-src 'sha256-{hash}'; style-src 'unsafe-inline'; connect-src ipc: http://ipc.localhost; base-uri 'none'; form-action 'none'"))
    } else {
        let name = percent_encoding::percent_decode_str(path.strip_prefix('/').unwrap_or(""))
            .decode_utf8_lossy();
        if name == "index.html" && req.uri().query() != Some(PARAMS) {
            return denied();
        }
        let Ok(i) = ASSETS.binary_search_by(|row| row.0.cmp(name.as_ref())) else {
            return denied();
        };
        let (_, mime, start, end) = ASSETS[i];
        let Some(asset) = data.get(start..end) else {
            return denied();
        };
        (mime,asset,"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self'".to_owned())
    };
    Response::builder()
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", policy)
        .body(body.to_vec())
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_embedded_editor_and_consistent_index() {
        let req = Request::get("clipoboard://localhost/")
            .body(Vec::new())
            .unwrap();
        assert_eq!(response(&req, None).status(), 403);
        assert!(ASSETS
            .windows(2)
            .all(|pair| pair[0].0 < pair[1].0 && pair[0].3 == pair[1].2));
        assert!(split(&[]).is_err());
    }

    #[test]
    #[ignore = "requires local official editor fixtures"]
    fn serves_only_indexed_editor_assets_and_fixed_entry() {
        let payload =
            crate::plugins::ui::view_package::fixture(crate::plugins::package::Plugin::Drawio);
        let get = |path: &str| {
            response(
                &Request::get(format!("clipoboard://localhost/{path}"))
                    .body(Vec::new())
                    .unwrap(),
                Some(&payload),
            )
        };
        assert!(ASSETS.windows(2).all(|pair| pair[0].0 < pair[1].0));
        for path in [
            "index.html",
            "index.html?embed=1",
            "WEB-INF/web.xml",
            "../index.html",
            "plugins/sql.js",
            "missing.js",
        ] {
            assert_eq!(get(path).status(), 403);
        }
        let outer = get("");
        assert_eq!(outer.status(), 200);
        assert!(outer.headers()["Content-Security-Policy"]
            .to_str()
            .unwrap()
            .contains("script-src 'sha256-"));
        assert!(std::str::from_utf8(outer.body()).unwrap().contains(PARAMS));
        let frame = get(&format!("index.html?{PARAMS}"));
        assert_eq!(frame.status(), 200);
        let csp = frame.headers()["Content-Security-Policy"].to_str().unwrap();
        assert!(csp.contains("connect-src 'self'"));
        assert!(!csp.contains("ipc:") && !csp.contains("https:") && !csp.contains("unsafe-eval"));
        assert_eq!(
            get("js/app.min.js").headers()["Content-Type"],
            "application/javascript"
        );
    }
}
