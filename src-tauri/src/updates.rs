use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Webview};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Clone, Copy, Default, serde::Serialize)]
struct UpdateProgress {
    downloaded: u64,
    total: Option<u64>,
    percent: u32,
}

impl UpdateProgress {
    fn add_chunk(&mut self, chunk_len: usize, total: Option<u64>) {
        // Tauri reports the length of each chunk, not the running download size.
        self.downloaded = self.downloaded.saturating_add(chunk_len as u64);
        self.total = total.filter(|&size| size > 0);
        self.percent = self.total.map_or(0, |size| {
            (u128::from(self.downloaded) * 100 / u128::from(size)).min(100) as u32
        });
    }
}

#[cfg(test)]
mod update_progress_tests {
    use super::UpdateProgress;

    #[test]
    fn sums_chunks_including_a_short_final_chunk() {
        let mut progress = UpdateProgress::default();
        for (chunk, downloaded, percent) in
            [(16384, 16384, 40), (16384, 32768, 80), (8192, 40960, 100)]
        {
            progress.add_chunk(chunk, Some(40960));
            assert_eq!(
                (progress.downloaded, progress.percent),
                (downloaded, percent)
            );
        }
        progress.add_chunk(1024, Some(40960));
        assert_eq!(progress.percent, 100);
    }

    #[test]
    fn counts_bytes_without_a_content_length_and_resets_per_attempt() {
        let mut progress = UpdateProgress::default();
        progress.add_chunk(16384, None);
        progress.add_chunk(8192, Some(0));
        assert_eq!(progress.downloaded, 24576);
        assert_eq!(progress.total, None);
        assert_eq!(progress.percent, 0);
        let mut retry = UpdateProgress::default();
        retry.add_chunk(1024, Some(1048576));
        assert_eq!(retry.downloaded, 1024);
        assert_eq!(retry.percent, 0);
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    #[default]
    Idle,
    Checking,
    Current,
    Available,
    CheckFailed,
    Downloading,
    Verifying,
    DownloadFailed,
    Ready,
    Installing,
    InstallFailed,
}

#[derive(Clone, Default, serde::Serialize)]
pub(crate) struct Status {
    revision: u64,
    phase: Phase,
    version: Option<String>,
    #[serde(flatten)]
    progress: UpdateProgress,
}

#[derive(Default)]
struct Session {
    status: Status,
    update: Option<Update>,
    // Keep only the bytes returned after the updater has verified the signature.
    verified: Option<Arc<Vec<u8>>>,
}

impl Session {
    fn complete_check(&mut self, update: Option<Update>, manual: bool) {
        self.status.version = update.as_ref().map(|u| u.version.clone());
        self.status.phase = if update.is_some() {
            Phase::Available
        } else if manual {
            Phase::Current
        } else {
            Phase::Idle
        };
        self.update = update;
    }

    fn can_check(&self) -> bool {
        matches!(
            self.status.phase,
            Phase::Idle | Phase::Current | Phase::CheckFailed | Phase::Available
        )
    }

    fn can_download(&self, version: &str) -> bool {
        matches!(self.status.phase, Phase::Available | Phase::DownloadFailed)
            && self.status.version.as_deref() == Some(version)
    }

    fn can_install(&self, version: &str) -> bool {
        matches!(self.status.phase, Phase::Ready | Phase::InstallFailed)
            && self.status.version.as_deref() == Some(version)
            && self.verified.is_some()
    }
}

type Store = Mutex<Session>;

fn main_only(webview: &Webview) -> Result<(), &'static str> {
    if webview.label() == "main" {
        Ok(())
    } else {
        Err("denied")
    }
}

// Make the guard and the transition atomic, but never hold a lock over IPC or I/O.
fn change<T>(app: &AppHandle, edit: impl FnOnce(&mut Session) -> T) -> T {
    let state = app.state::<Store>();
    let (result, status) = {
        let mut session = state.lock().unwrap_or_else(|e| e.into_inner());
        let result = edit(&mut session);
        session.status.revision += 1;
        (result, session.status.clone())
    };
    if let Err(error) = app.emit_to("main", "app-update-status", status) {
        log::warn!("Could not notify the main view of an update: {error}");
    }
    result
}

pub(crate) fn setup(app: &AppHandle) {
    app.manage(Store::default());
    for (delay, recurring) in [(10, false), (24 * 60 * 60, true)] {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(delay)).await;
                check(&handle, false).await;
                if !recurring {
                    break;
                }
            }
        });
    }
}

#[tauri::command]
pub(crate) fn app_update_status(webview: Webview) -> Result<Status, &'static str> {
    main_only(&webview)?;
    let state = webview.state::<Store>();
    let session = state.lock().unwrap_or_else(|e| e.into_inner());
    Ok(session.status.clone())
}

#[tauri::command]
pub(crate) async fn check_app_update(webview: Webview) -> Result<(), &'static str> {
    main_only(&webview)?;
    check(webview.app_handle(), true).await;
    Ok(())
}

pub(crate) async fn check(app: &AppHandle, manual: bool) {
    if !change(app, |s| {
        if !s.can_check() {
            return false;
        }
        s.status.phase = Phase::Checking;
        true
    }) {
        return;
    }
    let result = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(error) => Err(error),
    };
    let available = change(app, |s| {
        match result {
            Ok(update) => s.complete_check(update, manual),
            Err(error) => {
                log::warn!("Update check failed: {error}");
                s.status.phase = if s.update.is_some() {
                    Phase::Available
                } else {
                    Phase::CheckFailed
                };
            }
        }
        s.update.is_some()
    });
    let _ = crate::tray::update_version_menu_item(app, available);
}

#[tauri::command]
pub(crate) async fn download_app_update(
    webview: Webview,
    version: String,
) -> Result<(), &'static str> {
    main_only(&webview)?;
    let app = webview.app_handle();
    let update = change(app, |s| {
        if !s.can_download(&version) {
            return None;
        }
        let update = s.update.clone()?;
        s.status.phase = Phase::Downloading;
        s.status.progress = UpdateProgress::default();
        Some(update)
    })
    .ok_or("update unavailable")?;

    let mut progress = UpdateProgress::default();
    let mut last_sent = None;
    let result = update
        .download(
            |len, total| {
                progress.add_chunk(len, total);
                // Limit WebView work during large downloads without losing any bytes.
                if last_sent
                    .is_none_or(|sent: Instant| sent.elapsed() >= Duration::from_millis(100))
                    || progress.percent == 100
                {
                    change(app, |s| s.status.progress = progress);
                    last_sent = Some(Instant::now());
                }
            },
            || change(app, |s| s.status.phase = Phase::Verifying),
        )
        .await;
    change(app, |s| {
        s.status.progress = progress;
        match result {
            Ok(bytes) => {
                s.verified = Some(Arc::new(bytes));
                s.status.phase = Phase::Ready;
            }
            Err(error) => {
                log::error!("Update download or verification failed: {error}");
                s.status.phase = Phase::DownloadFailed;
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn install_app_update(
    webview: Webview,
    version: String,
) -> Result<(), &'static str> {
    main_only(&webview)?;
    let app = webview.app_handle();
    let (update, bytes) = change(app, |s| {
        if !s.can_install(&version) {
            return None;
        }
        let package = (s.update.clone()?, s.verified.clone()?);
        s.status.phase = Phase::Installing;
        Some(package)
    })
    .ok_or("verified update unavailable")?;

    let result =
        tauri::async_runtime::spawn_blocking(move || update.install(bytes.as_slice())).await;
    match result {
        Ok(Ok(())) => app.restart(),
        error => {
            log::error!("Update installation failed: {error:?}");
            change(app, |s| s.status.phase = Phase::InstallFailed);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_update_is_silent_unless_requested_by_user() {
        let mut s = Session::default();
        s.complete_check(None, true);
        assert_eq!(s.status.phase, Phase::Current);
        assert!(s.can_check());
        s.complete_check(None, false);
        assert_eq!(s.status.phase, Phase::Idle);
        assert!(s.can_check());
    }

    #[test]
    fn status_matches_the_rail_event_contract() {
        let mut status = Status {
            phase: Phase::Downloading,
            revision: 3,
            version: Some("0.8.1".to_owned()),
            ..Default::default()
        };
        status.progress.add_chunk(1024, Some(4096));
        status.progress.add_chunk(1024, Some(4096));
        assert_eq!(
            serde_json::to_value(&status).unwrap(),
            serde_json::json!({
                "phase":"downloading", "revision":3, "version":"0.8.1",
                "downloaded":2048, "total":4096, "percent":50
            })
        );
        status.phase = Phase::DownloadFailed;
        assert_eq!(
            serde_json::to_value(status).unwrap()["phase"],
            "downloadFailed"
        );
    }

    #[test]
    fn only_the_confirmed_version_can_download_or_install() {
        let mut s = Session::default();
        assert!(!s.can_download("1.0"));
        s.status.version = Some("1.0".to_string());
        for phase in [Phase::Available, Phase::DownloadFailed] {
            s.status.phase = phase;
            assert!(s.can_download("1.0"));
            assert!(!s.can_download("2.0"));
            assert!(!s.can_install("1.0"));
        }
        for phase in [Phase::Ready, Phase::InstallFailed] {
            s.status.phase = phase;
            s.verified = None;
            assert!(!s.can_install("1.0"));
            s.verified = Some(Arc::new(vec![1]));
            assert!(s.can_install("1.0"));
            assert!(!s.can_install("2.0"));
            assert!(!s.can_download("1.0"));
            assert!(!s.can_check());
        }
    }

    #[test]
    fn active_operations_cannot_be_started_twice_or_replaced_by_checks() {
        let mut s = Session::default();
        assert!(s.can_check());
        s.status.version = Some("1.0".to_string());
        for phase in [
            Phase::Checking,
            Phase::Downloading,
            Phase::Verifying,
            Phase::Installing,
        ] {
            s.status.phase = phase;
            assert!(!s.can_check());
            assert!(!s.can_download("1.0"));
            assert!(!s.can_install("1.0"));
        }
    }
}
