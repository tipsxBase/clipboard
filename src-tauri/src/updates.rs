use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Webview};
use tauri_plugin_updater::{Error as UpdateError, Update, UpdaterExt};

pub(crate) fn record(event: std::fmt::Arguments<'_>) {
    record_at(log::Level::Info, event);
}

fn record_at(level: log::Level, event: std::fmt::Arguments<'_>) {
    static START: OnceLock<Instant> = OnceLock::new();
    let elapsed = START.get_or_init(Instant::now).elapsed().as_millis();
    log::log!(target: "clipo_update", level, "pid={} +{elapsed}ms {event}", std::process::id());
}

// Never format an updater error directly. Several variants carry URLs or signature data.
fn failure_kind(error: &UpdateError) -> &'static str {
    match error {
        UpdateError::Reqwest(e) if e.is_timeout() => "timeout",
        UpdateError::Reqwest(e) if e.is_connect() => "connect",
        UpdateError::Reqwest(e) if e.is_decode() => "decode",
        UpdateError::Reqwest(_) | UpdateError::Network(_) => "network",
        UpdateError::ReleaseNotFound => "release_not_found",
        UpdateError::TargetNotFound(_) => "target_missing",
        UpdateError::Semver(_) | UpdateError::Serialization(_) => "invalid_manifest",
        UpdateError::SignatureUtf8(_) | UpdateError::Minisign(_) | UpdateError::Base64(_) => {
            "signature"
        }
        UpdateError::Io(_) => "io",
        UpdateError::AuthenticationFailed => "authentication",
        UpdateError::InvalidUpdaterFormat | UpdateError::BinaryNotFoundInArchive => "package",
        _ => "other",
    }
}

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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Phase {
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CheckTrigger {
    Startup,
    Daily,
    Manual,
    Tray,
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

    fn can_check(&self, trigger: CheckTrigger) -> bool {
        // A manual check may already have finished during the startup delay.
        if trigger == CheckTrigger::Startup {
            return self.status.phase == Phase::Idle && self.status.revision == 0;
        }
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
    let (result, previous, status) = {
        let mut session = state.lock().unwrap_or_else(|e| e.into_inner());
        let previous = session.status.phase;
        let result = edit(&mut session);
        session.status.revision += 1;
        (result, previous, session.status.clone())
    };
    let revision = status.revision;
    if previous != status.phase {
        record(format_args!(
            "phase rev={revision} {previous:?}->{:?} version={} bytes={} total={:?}",
            status.phase,
            status.version.as_deref().unwrap_or("-"),
            status.progress.downloaded,
            status.progress.total
        ));
    }
    if app.emit_to("main", "app-update-status", status).is_err() {
        record_at(
            log::Level::Warn,
            format_args!("notify.failed rev={revision}"),
        );
    }
    result
}

pub(crate) fn setup(app: &AppHandle) {
    record(format_args!(
        "app.start version={} os={} arch={}",
        app.package_info().version,
        std::env::consts::OS,
        std::env::consts::ARCH
    ));
    app.manage(Store::default());
    for (delay, trigger) in [
        (10, CheckTrigger::Startup),
        (24 * 60 * 60, CheckTrigger::Daily),
    ] {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(delay)).await;
                check(&handle, trigger).await;
                if trigger == CheckTrigger::Startup {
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
    check(webview.app_handle(), CheckTrigger::Manual).await;
    Ok(())
}

pub(crate) async fn check_from_tray(app: &AppHandle) {
    check(app, CheckTrigger::Tray).await;
}

async fn check(app: &AppHandle, trigger: CheckTrigger) {
    let (accepted, phase, revision) = change(app, |s| {
        let accepted = s.can_check(trigger);
        let phase = s.status.phase;
        if accepted {
            s.status.phase = Phase::Checking;
        }
        (accepted, phase, s.status.revision + 1)
    });
    if !accepted {
        record(format_args!(
            "check.skipped trigger={trigger:?} phase={phase:?} rev={revision}"
        ));
        return;
    }
    record(format_args!(
        "check.begin trigger={trigger:?} rev={revision}"
    ));
    let result = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(error) => Err(error),
    };
    if let Err(error) = &result {
        record_at(
            log::Level::Warn,
            format_args!("check.failed rev={revision} kind={}", failure_kind(error)),
        );
    }
    let available = change(app, |s| {
        match result {
            Ok(update) => s.complete_check(
                update,
                matches!(trigger, CheckTrigger::Manual | CheckTrigger::Tray),
            ),
            Err(_) => {
                s.status.phase = if s.update.is_some() {
                    Phase::Available
                } else {
                    Phase::CheckFailed
                };
            }
        }
        s.update.is_some()
    });
    record(format_args!(
        "check.end rev={revision} available={available} tray.begin"
    ));
    let ok = crate::tray::update_version_menu_item(app, available).is_ok();
    record(format_args!("tray.end rev={revision} ok={ok}"));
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
    .ok_or_else(|| {
        record(format_args!("download.rejected"));
        "update unavailable"
    })?;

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
    if let Err(error) = &result {
        record_at(
            log::Level::Error,
            format_args!(
                "download.failed kind={} bytes={}",
                failure_kind(error),
                progress.downloaded
            ),
        );
    }
    change(app, |s| {
        s.status.progress = progress;
        match result {
            Ok(bytes) => {
                s.verified = Some(Arc::new(bytes));
                s.status.phase = Phase::Ready;
            }
            Err(_) => {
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
    .ok_or_else(|| {
        record(format_args!("install.rejected"));
        "verified update unavailable"
    })?;

    let result =
        tauri::async_runtime::spawn_blocking(move || update.install(bytes.as_slice())).await;
    match result {
        Ok(Ok(())) => {
            record(format_args!("install.restart"));
            app.restart()
        }
        error => {
            let kind = match error {
                Ok(Err(ref err)) => failure_kind(err),
                _ => "worker",
            };
            record_at(
                log::Level::Error,
                format_args!("install.failed kind={kind}"),
            );
            change(app, |s| s.status.phase = Phase::InstallFailed);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostic_categories_exclude_remote_values() {
        assert_eq!(
            failure_kind(&UpdateError::SignatureUtf8("secret".into())),
            "signature"
        );
        assert_eq!(
            failure_kind(&UpdateError::Network(
                "https://example.org/?token=secret".into()
            )),
            "network"
        );
        assert_eq!(
            failure_kind(&UpdateError::TargetNotFound("private".into())),
            "target_missing"
        );
    }

    #[test]
    fn no_update_is_silent_unless_requested_by_user() {
        let mut s = Session::default();
        s.complete_check(None, true);
        assert_eq!(s.status.phase, Phase::Current);
        assert!(s.can_check(CheckTrigger::Manual));
        s.complete_check(None, false);
        assert_eq!(s.status.phase, Phase::Idle);
        assert!(s.can_check(CheckTrigger::Manual));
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
            assert!(!s.can_check(CheckTrigger::Manual));
        }
    }

    #[test]
    fn startup_check_does_not_replace_a_manual_result() {
        let mut s = Session::default();
        assert!(s.can_check(CheckTrigger::Startup));
        for phase in [
            Phase::Checking,
            Phase::Current,
            Phase::CheckFailed,
            Phase::Available,
        ] {
            s.status.phase = phase;
            assert!(!s.can_check(CheckTrigger::Startup));
        }
        s.status.version = Some("0.9.0".into());
        assert!(s.can_check(CheckTrigger::Daily));
        assert!(s.can_check(CheckTrigger::Manual));
        assert!(s.can_download("0.9.0"));
    }

    #[test]
    fn active_operations_cannot_be_started_twice_or_replaced_by_checks() {
        let mut s = Session::default();
        assert!(s.can_check(CheckTrigger::Manual));
        s.status.version = Some("1.0".to_string());
        for phase in [
            Phase::Checking,
            Phase::Downloading,
            Phase::Verifying,
            Phase::Installing,
        ] {
            s.status.phase = phase;
            assert!(!s.can_check(CheckTrigger::Manual));
            assert!(!s.can_download("1.0"));
            assert!(!s.can_install("1.0"));
        }
    }
}
