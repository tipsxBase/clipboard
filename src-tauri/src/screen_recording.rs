#[cfg(test)]
mod tests {
    use super::*;

    fn display() -> CaptureResult {
        CaptureResult {
            id: 7,
            x: -1024,
            y: 40,
            width: 2048,
            height: 1536,
            scale_factor: 2.0,
            desktop_width: 1024,
            desktop_height: 768,
            path: String::new(),
            top_safe_inset: 0,
            suggested_selection: None,
            windows: Vec::new(),
        }
    }

    #[test]
    fn pixel_crop_aligns_inward_on_a_scaled_display() {
        let crop = CaptureRegion::new(&display(), 26.25, 50.5, 100.5, 101.0).unwrap();
        assert_eq!(
            (crop.display_id, crop.display_x, crop.display_y),
            (7, -1024, 40)
        );
        assert_eq!(
            (crop.x, crop.y, crop.width, crop.height),
            (53, 101, 200, 202)
        );
    }

    #[test]
    fn control_bar_prefers_the_aligned_bottom_edge_and_falls_back_above() {
        let screen = Bounds {
            left: -800,
            top: 30,
            right: 400,
            bottom: 830,
        };
        let crop = Bounds {
            left: -620,
            top: 220,
            right: 100,
            bottom: 690,
        };
        let bar = recording_controls_bounds(screen, crop, 1.0).unwrap();
        assert_eq!((bar.right, bar.top), (crop.right, crop.bottom + 3));
        let crop = Bounds {
            bottom: 810,
            ..crop
        };
        let bar = recording_controls_bounds(screen, crop, 1.0).unwrap();
        assert_eq!((bar.right, bar.bottom), (crop.right, crop.top - 3));
    }

    #[test]
    fn paused_clock_keeps_active_time_and_late_callbacks_do_not_revive_a_stop() {
        let elapsed = Duration::from_secs(7);
        let mut phase = Phase::Pausing(elapsed);
        apply_recording_update(&mut phase, RecordingUpdate::Paused);
        assert!(matches!(phase, Phase::Paused(value) if value == elapsed));
        phase = Phase::Resuming(elapsed);
        apply_recording_update(&mut phase, RecordingUpdate::Resumed);
        assert!(matches!(phase, Phase::Recording(ref clock) if clock.accumulated == elapsed));
        phase = Phase::Finishing;
        apply_recording_update(&mut phase, RecordingUpdate::Resumed);
        assert!(matches!(phase, Phase::Finishing));
    }

    #[test]
    fn recording_clock_starts_only_after_the_committed_recorder_reports_started() {
        let mut phase = Phase::Preparing(Preparation::Building);
        apply_recording_update(&mut phase, RecordingUpdate::Started);
        assert!(matches!(phase, Phase::Preparing(_)));
        phase = Phase::Starting;
        assert!(matches!(phase, Phase::Starting));
        apply_recording_update(&mut phase, RecordingUpdate::Started);
        assert!(matches!(
            phase,
            Phase::Recording(clock) if clock.accumulated == Duration::ZERO
        ));
    }

    #[test]
    fn failed_save_keeps_an_existing_destination_and_can_be_retried() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("recording.mp4");
        let destination = directory.path().join("destination.mp4");
        std::fs::write(&destination, b"previous recording").unwrap();
        assert!(save_video(&source, &destination).is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"previous recording");
        std::fs::write(&source, b"new recording").unwrap();
        save_video(&source, &destination).unwrap();
        assert_eq!(std::fs::read(&destination).unwrap(), b"new recording");
        assert!(source.is_file());
    }

    #[test]
    fn rejects_cross_display_nonfinite_and_tiny_regions() {
        let display = display();
        for (x, y, width, height) in [
            (-0.5, 0.0, 100.0, 100.0),
            (1000.0, 0.0, 30.0, 100.0),
            (0.0, f64::NAN, 100.0, 100.0),
            (0.0, 0.0, 2.0, 100.0),
        ] {
            assert!(CaptureRegion::new(&display, x, y, width, height).is_err());
        }
    }
}

use crate::{
    models::CaptureResult,
    scroll_controls::{self, Bounds, SelectionDecorations},
    state::AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, State, WebviewWindow, WebviewWindowBuilder};

#[cfg(any(test, target_os = "windows"))]
#[path = "screen_recording/audio_timeline.rs"]
mod audio_timeline;
#[cfg(target_os = "macos")]
#[path = "screen_recording/macos.rs"]
mod platform;
#[cfg(target_os = "windows")]
#[path = "screen_recording/windows.rs"]
mod platform;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    use super::*;

    pub(super) fn available() -> bool {
        false
    }

    pub(super) fn record(
        _: CaptureRegion,
        _: RecordingAudio,
        _: &Path,
        _: mpsc::Receiver<RecordingAction>,
        _: impl FnMut() -> Option<CaptureRegion>,
        _: impl Fn(RecordingUpdate),
    ) -> Result<(), String> {
        Err("Screen recording is unavailable on this platform".into())
    }
}

const CONTROLS_LABEL: &str = "screenshot-recording-controls";
const PREVIEW_LABEL: &str = "screenshot-recording-preview";
const CONTROLS_WIDTH: f64 = 282.0;
const CONTROLS_HEIGHT: f64 = 64.0;

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct RecordingAudio {
    microphone: bool,
    system: bool,
}

#[derive(Clone, Copy)]
struct CaptureRegion {
    display_id: u32,
    display_x: i32,
    display_y: i32,
    scale: f64,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    #[cfg(target_os = "macos")]
    control_window_id: Option<u32>,
}

impl CaptureRegion {
    fn new(display: &CaptureResult, x: f64, y: f64, w: f64, h: f64) -> Result<Self, String> {
        let right = x + w;
        let bottom = y + h;
        if ![x, y, w, h, right, bottom, display.scale_factor]
            .into_iter()
            .all(f64::is_finite)
            || x < 0.0
            || y < 0.0
            || w <= 0.0
            || h <= 0.0
            || display.scale_factor <= 0.0
            || right > f64::from(display.desktop_width) + 0.01
            || bottom > f64::from(display.desktop_height) + 0.01
        {
            return Err("Select a recording region on one display".into());
        }

        // The desktop and frozen raster can differ by a pixel at fractional DPI.
        let raster_x = f64::from(display.width) / f64::from(display.desktop_width);
        let raster_y = f64::from(display.height) / f64::from(display.desktop_height);
        let left = (x * raster_x).ceil() as u32;
        let top = (y * raster_y).ceil() as u32;
        let right = ((right * raster_x).floor() as u32).min(display.width);
        let bottom = ((bottom * raster_y).floor() as u32).min(display.height);
        let width = right.saturating_sub(left) & !1;
        let height = bottom.saturating_sub(top) & !1;
        if width < 32 || height < 32 {
            return Err("Select a recording region at least 32 × 32 pixels".into());
        }
        Ok(Self {
            display_id: display.id,
            display_x: display.x,
            display_y: display.y,
            scale: display.scale_factor,
            x: left,
            y: top,
            width,
            height,
            #[cfg(target_os = "macos")]
            control_window_id: None,
        })
    }
}

#[derive(Default)]
pub(crate) struct RecordingControl(Mutex<Option<Arc<Session>>>);

struct Session {
    preparation_id: String,
    owner: String,
    directory: tempfile::TempDir,
    actions: mpsc::Sender<RecordingAction>,
    phase: Mutex<Phase>,
}

impl Session {
    fn path(&self) -> PathBuf {
        self.directory.path().join("recording.mp4")
    }
}

#[derive(Clone, Copy)]
enum RecordingAction {
    Pause,
    Resume,
    Stop,
}

#[derive(Clone, Copy)]
enum RecordingUpdate {
    Started,
    Paused,
    Resumed,
}

struct RecordingClock {
    accumulated: Duration,
    started_at: Instant,
}

impl RecordingClock {
    fn elapsed(&self) -> Duration {
        self.accumulated + self.started_at.elapsed()
    }
}

enum Phase {
    Preparing(Preparation),
    Starting,
    Recording(RecordingClock),
    Pausing(Duration),
    Paused(Duration),
    Resuming(Duration),
    Finishing,
    Ready,
    Saving,
    Failed(String),
}

enum Preparation {
    Building,
    Ready(PreparedRecording),
    Cancelled,
}

struct PreparedRecording {
    start: mpsc::Sender<ActivatedRecording>,
    started: tokio::sync::oneshot::Receiver<Result<(), String>>,
    crop: CaptureRegion,
    decorations: SelectionDecorations,
}

struct ActivatedRecording {
    crop: CaptureRegion,
    decorations: SelectionDecorations,
}

#[derive(Serialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub(crate) enum RecordingStatus {
    Starting,
    Recording { elapsed_ms: u64 },
    Pausing { elapsed_ms: u64 },
    Paused { elapsed_ms: u64 },
    Resuming { elapsed_ms: u64 },
    Finishing,
    Ready { path: String },
    Saving,
    Failed { message: String },
}

fn recording_session(window: &WebviewWindow) -> Result<Arc<Session>, String> {
    if !matches!(window.label(), CONTROLS_LABEL | PREVIEW_LABEL) {
        return Err("Screen recording controls are unavailable in this window".into());
    }
    window
        .state::<RecordingControl>()
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .ok_or_else(|| "No screen recording session".into())
}

pub(crate) fn show_controls(app: &tauri::AppHandle) -> bool {
    let session = app
        .state::<RecordingControl>()
        .0
        .lock()
        .ok()
        .and_then(|slot| slot.clone());
    let active = session.is_some_and(|session| {
        session
            .phase
            .lock()
            .is_ok_and(|phase| !matches!(*phase, Phase::Preparing(_)))
    });
    if active {
        if let Some(window) = app
            .get_webview_window(PREVIEW_LABEL)
            .or_else(|| app.get_webview_window(CONTROLS_LABEL))
        {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
    active
}

#[tauri::command]
pub(crate) fn screen_recording_available(window: WebviewWindow) -> bool {
    window.label().starts_with("screenshot_") && platform::available()
}

#[tauri::command]
pub(crate) async fn prepare_screen_recording(
    window: WebviewWindow,
    state: State<'_, AppState>,
    screen_id: u32,
    region: RecordingSelection,
    audio: Option<RecordingAudio>,
) -> Result<String, String> {
    if !window.label().starts_with("screenshot_") || !platform::available() {
        return Err("Screen recording is unavailable".into());
    }
    let app = window.app_handle().clone();
    let controls = app.state::<RecordingControl>();
    let (actions, action_rx) = mpsc::channel();
    let (start, start_rx) = mpsc::channel();
    let (started_tx, started_rx) = tokio::sync::oneshot::channel();
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let directory = tempfile::Builder::new()
        .prefix("clipo-recording-")
        .tempdir_in(cache)
        .map_err(|e| e.to_string())?;
    let session = Arc::new(Session {
        preparation_id: directory
            .path()
            .file_name()
            .ok_or("Invalid recording directory")?
            .to_string_lossy()
            .into_owned(),
        owner: window.label().to_owned(),
        directory,
        actions,
        phase: Mutex::new(Phase::Preparing(Preparation::Building)),
    });
    let (display, crop) = {
        let captures = state.current_captures.lock().map_err(|e| e.to_string())?;
        let display = captures
            .as_ref()
            .and_then(|captures| captures.iter().find(|capture| capture.id == screen_id))
            .filter(|capture| window.label() == format!("screenshot_{}", capture.id))
            .cloned()
            .ok_or("The selected display is no longer available")?;
        let crop = CaptureRegion::new(&display, region.x, region.y, region.width, region.height)?;
        let mut slot = controls.0.lock().map_err(|e| e.to_string())?;
        if slot.is_some() {
            return Err("A screen recording is already active".into());
        }
        *slot = Some(session.clone());
        (display, crop)
    };

    let audio = audio.unwrap_or_default();
    let prepared = async {
        #[cfg(target_os = "macos")]
        if audio.microphone {
            platform::authorize_microphone().await?;
        }
        let prepared = prepare_recording(&app, &display, crop, start, started_rx, |crop| {
            spawn_recording_worker(
                app.clone(),
                session.clone(),
                crop,
                audio,
                action_rx,
                start_rx,
                started_tx,
            );
        })
        .await?;
        let mut phase = session.phase.lock().map_err(|e| e.to_string())?;
        if !matches!(*phase, Phase::Preparing(Preparation::Building)) {
            return Err("The recording selection was closed".into());
        }
        *phase = Phase::Preparing(Preparation::Ready(prepared));
        Ok::<_, String>(())
    }
    .await;
    match prepared {
        Ok(()) => Ok(session.preparation_id.clone()),
        Err(error) => {
            release_recording_startup(&app);
            Err(error)
        }
    }
}

fn release_recording_startup(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(CONTROLS_LABEL) {
        let _ = window.destroy();
    }
    if let Ok(mut slot) = app.state::<RecordingControl>().0.lock() {
        *slot = None;
    }
}

fn spawn_recording_worker(
    app: tauri::AppHandle,
    session: Arc<Session>,
    crop: CaptureRegion,
    audio: RecordingAudio,
    action_rx: mpsc::Receiver<RecordingAction>,
    start_rx: mpsc::Receiver<ActivatedRecording>,
    started: tokio::sync::oneshot::Sender<Result<(), String>>,
) {
    tauri::async_runtime::spawn_blocking(move || {
        let started = std::cell::Cell::new(Some(started));
        let mut gate = Some(start_rx);
        let mut activated = None;
        let mut wait_to_start = || {
            if let Some(receiver) = gate.take() {
                activated = receiver.recv().ok();
                if activated.is_some() {
                    // Let the compositor remove the frozen picker before recording any frames.
                    std::thread::sleep(Duration::from_millis(120));
                }
            }
            activated.as_ref().map(|recording| recording.crop)
        };
        let path = session.path();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            platform::record(
                crop,
                audio,
                &path,
                action_rx,
                &mut wait_to_start,
                |update| {
                    if let Ok(mut phase) = session.phase.lock() {
                        apply_recording_update(&mut phase, update);
                    }
                    if matches!(update, RecordingUpdate::Started) {
                        if let Some(started) = started.take() {
                            let _ = started.send(Ok(()));
                        }
                    }
                },
            )
        }))
        .unwrap_or_else(|_| Err("The native recorder stopped unexpectedly".into()));
        // Wait for the user's start request before reporting preflight failures.
        if wait_to_start().is_none() {
            return;
        }
        drop(activated.map(|recording| recording.decorations));
        if let Some(started) = started.take() {
            let error = result
                .err()
                .unwrap_or_else(|| "The native recorder stopped before recording began".into());
            let _ = started.send(Err(error));
            return;
        }
        let ready = {
            let Ok(mut phase) = session.phase.lock() else {
                return;
            };
            *phase = match result {
                Ok(()) if path.metadata().is_ok_and(|meta| meta.len() > 0) => Phase::Ready,
                Ok(()) => Phase::Failed("The recorder produced an empty video".into()),
                Err(error) => Phase::Failed(error),
            };
            matches!(*phase, Phase::Ready)
        };
        if ready {
            if let Err(error) = show_recording_preview(&app) {
                log::warn!("Could not open the recording preview: {error}");
            }
        }
    });
}

#[tauri::command]
pub(crate) fn cancel_screen_recording_preparation(window: WebviewWindow, preparation_id: String) {
    cancel_recording_preparation(window.app_handle(), Some((window.label(), &preparation_id)));
}

pub(crate) fn cancel_recording_preparation(app: &tauri::AppHandle, owner: Option<(&str, &str)>) {
    let Some(session) = startup_session(app, owner) else {
        return;
    };
    let ready = {
        let Ok(mut phase) = session.phase.lock() else {
            return;
        };
        let Phase::Preparing(preparation) = &mut *phase else {
            return;
        };
        matches!(
            std::mem::replace(preparation, Preparation::Cancelled),
            Preparation::Ready(_)
        )
    };
    if ready {
        release_recording_startup(app);
    }
}

fn startup_session(app: &tauri::AppHandle, owner: Option<(&str, &str)>) -> Option<Arc<Session>> {
    app.state::<RecordingControl>()
        .0
        .lock()
        .ok()?
        .as_ref()
        .filter(|session| {
            owner.is_none_or(|(label, id)| session.owner == label && session.preparation_id == id)
        })
        .cloned()
}

#[tauri::command]
pub(crate) async fn start_screen_recording(
    window: WebviewWindow,
    state: State<'_, AppState>,
    preparation_id: String,
) -> Result<(), String> {
    let app = window.app_handle();
    let session = startup_session(app, Some((window.label(), &preparation_id)))
        .ok_or("The recording selection is no longer available")?;
    let prepared = {
        let mut phase = session.phase.lock().map_err(|e| e.to_string())?;
        let Phase::Preparing(preparation @ Preparation::Ready(_)) = &mut *phase else {
            return Err("There is no prepared recording to start".into());
        };
        let Preparation::Ready(prepared) = std::mem::replace(preparation, Preparation::Cancelled)
        else {
            unreachable!();
        };
        *phase = Phase::Starting;
        prepared
    };
    let overlays = crate::commands::visible_capture_windows(app);
    let starting = async {
        let PreparedRecording {
            start,
            started,
            crop,
            decorations,
        } = prepared;
        let activated = activate_recording(app, crop, decorations, &overlays).await?;
        start
            .send(activated)
            .map_err(|_| "The native recorder stopped before recording began".to_string())?;
        started
            .await
            .map_err(|_| "The native recorder stopped before recording began".to_string())?
    }
    .await;
    if let Err(error) = starting {
        release_recording_startup(app);
        if let Err(restore_error) =
            crate::commands::show_capture_overlays(app, overlays, Some(window.clone())).await
        {
            log::warn!("Could not restore the recording selection: {restore_error}");
        }
        return Err(error);
    }
    if let Err(error) = crate::commands::close_capture(app.clone(), state).await {
        log::warn!("Unable to clean up screenshot state after recording started: {error}");
    }
    Ok(())
}

#[derive(serde::Deserialize)]
pub(crate) struct RecordingSelection {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

async fn prepare_recording(
    app: &tauri::AppHandle,
    display: &CaptureResult,
    crop: CaptureRegion,
    start: mpsc::Sender<ActivatedRecording>,
    started: tokio::sync::oneshot::Receiver<Result<(), String>>,
    warm_recorder: impl FnOnce(CaptureRegion),
) -> Result<PreparedRecording, String> {
    let controls = WebviewWindowBuilder::new(app, CONTROLS_LABEL, tauri::WebviewUrl::default())
        .title("Clipo Recording")
        .inner_size(CONTROLS_WIDTH, CONTROLS_HEIGHT)
        .decorations(false)
        .shadow(false)
        .accept_first_mouse(true)
        .resizable(false)
        .always_on_top(true)
        .content_protected(cfg!(target_os = "windows"))
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    let control_for_close = controls.clone();
    controls.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            if let Ok(session) = recording_session(&control_for_close) {
                let _ = stop_session(&session);
            }
        }
    });
    let screen = Bounds::for_display(display);
    let selection = recording_crop_bounds(display, crop);
    let work_area = scroll_controls::monitor_work_areas(app)
        .await
        .for_display(display);
    let scale = if cfg!(target_os = "windows") {
        crop.scale
    } else {
        1.0
    };
    let position = recording_controls_bounds(work_area, selection, scale)
        .ok_or("There is not enough room for the recording controls")?;
    position_controls(&controls, position).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    let crop = CaptureRegion {
        control_window_id: native_window_number(&controls).await.ok(),
        ..crop
    };
    // Native initialization can run in parallel with creating the hidden selection windows.
    warm_recorder(crop);
    let mask_area = if cfg!(target_os = "macos") {
        work_area
    } else {
        screen
    };
    let decorations = scroll_controls::prepare_recording_selection(
        app,
        screen,
        mask_area,
        selection,
        (2.0 * scale).round() as i32,
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(PreparedRecording {
        start,
        started,
        crop,
        decorations,
    })
}

async fn activate_recording(
    app: &tauri::AppHandle,
    crop: CaptureRegion,
    decorations: SelectionDecorations,
    overlays: &[WebviewWindow],
) -> Result<ActivatedRecording, String> {
    let controls = app
        .get_webview_window(CONTROLS_LABEL)
        .ok_or("The recording controls are unavailable")?;
    decorations.show().await.map_err(|e| e.to_string())?;
    controls.show().map_err(|e| e.to_string())?;
    crate::commands::hide_capture_overlays(app, overlays).await?;
    #[cfg(target_os = "windows")]
    verify_window_excluded(&controls)?;
    #[cfg(target_os = "macos")]
    let crop = CaptureRegion {
        control_window_id: Some(native_window_number(&controls).await?),
        ..crop
    };
    Ok(ActivatedRecording { crop, decorations })
}

fn show_recording_preview(app: &tauri::AppHandle) -> tauri::Result<()> {
    let preview = WebviewWindowBuilder::new(app, PREVIEW_LABEL, tauri::WebviewUrl::default())
        .title("Clipo")
        .inner_size(720.0, 540.0)
        .min_inner_size(360.0, 300.0)
        .visible(false)
        .center()
        .build()?;
    let for_close = preview.clone();
    preview.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = for_close.emit("screen-recording-preview-close", ());
        }
    });
    if let Err(error) = preview.show() {
        let _ = preview.destroy();
        return Err(error);
    }
    let _ = preview.set_focus();
    if let Some(controls) = app.get_webview_window(CONTROLS_LABEL) {
        let _ = controls.destroy();
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn verify_window_excluded(window: &WebviewWindow) -> Result<(), String> {
    #[link(name = "user32")]
    extern "system" {
        fn GetWindowDisplayAffinity(window: isize, affinity: *mut u32) -> i32;
    }
    const EXCLUDE_FROM_CAPTURE: u32 = 0x11;
    let window = window.hwnd().map_err(|e| e.to_string())?;
    let mut affinity = 0;
    // Tauri requests WDA_EXCLUDEFROMCAPTURE but does not surface a native failure.
    if unsafe { GetWindowDisplayAffinity(window.0 as isize, &mut affinity) } == 0
        || affinity != EXCLUDE_FROM_CAPTURE
    {
        return Err("Windows could not exclude the recording controls from capture".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
async fn native_window_number(window: &WebviewWindow) -> Result<u32, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let controls = window.clone();
    window
        .run_on_main_thread(move || {
            let result = controls
                .ns_window()
                .map_err(|e| e.to_string())
                .and_then(|pointer| {
                    let window = unsafe { (pointer as *const objc2_app_kit::NSWindow).as_ref() }
                        .ok_or_else(|| {
                            "The recording controls window is unavailable".to_string()
                        })?;
                    use objc2_app_kit::NSWindowCollectionBehavior;
                    window.setCollectionBehavior(
                        window.collectionBehavior()
                            | NSWindowCollectionBehavior::CanJoinAllSpaces
                            | NSWindowCollectionBehavior::FullScreenAuxiliary,
                    );
                    u32::try_from(window.windowNumber())
                        .ok()
                        .filter(|id| *id != 0)
                        .ok_or_else(|| "The recording controls have no macOS window number".into())
                });
            let _ = sender.send(result);
        })
        .map_err(|e| e.to_string())?;
    receiver.await.map_err(|e| e.to_string())?
}

// Expand the clear opening to desktop coordinate boundaries so a native mask
// or border window never touches the physical pixels inside the video crop.
fn recording_crop_bounds(display: &CaptureResult, crop: CaptureRegion) -> Bounds {
    let x_ratio = f64::from(display.desktop_width) / f64::from(display.width);
    let y_ratio = f64::from(display.desktop_height) / f64::from(display.height);
    Bounds {
        left: crop.display_x + (f64::from(crop.x) * x_ratio).floor() as i32,
        top: crop.display_y + (f64::from(crop.y) * y_ratio).floor() as i32,
        right: crop.display_x + (f64::from(crop.x + crop.width) * x_ratio).ceil() as i32,
        bottom: crop.display_y + (f64::from(crop.y + crop.height) * y_ratio).ceil() as i32,
    }
}

fn recording_controls_bounds(screen: Bounds, crop: Bounds, scale: f64) -> Option<Bounds> {
    let width = (CONTROLS_WIDTH * scale).round() as i32;
    let height = (CONTROLS_HEIGHT * scale).round() as i32;
    let gap = (3.0 * scale).round().max(1.0) as i32;
    let right_aligned = crop.right - width;
    let spaces = [
        (
            Bounds {
                top: screen.top.max(crop.bottom + gap),
                ..screen
            },
            (right_aligned, crop.bottom + gap),
        ),
        (
            Bounds {
                bottom: screen.bottom.min(crop.top - gap),
                ..screen
            },
            (right_aligned, crop.top - gap - height),
        ),
        (
            Bounds {
                left: screen.left.max(crop.right + gap),
                ..screen
            },
            (crop.right + gap, crop.bottom - height),
        ),
        (
            Bounds {
                right: screen.right.min(crop.left - gap),
                ..screen
            },
            (crop.left - gap - width, crop.bottom - height),
        ),
    ];
    spaces
        .into_iter()
        .find_map(|(space, desired)| space.fit(width, height, desired, 0))
        .or_else(|| {
            screen.fit(
                width,
                height,
                (right_aligned, crop.bottom - gap - height),
                gap,
            )
        })
}

fn position_controls(controls: &WebviewWindow, bounds: Bounds) -> tauri::Result<()> {
    let width = (bounds.right - bounds.left) as u32;
    let height = (bounds.bottom - bounds.top) as u32;
    if cfg!(target_os = "windows") {
        controls.set_position(tauri::PhysicalPosition::new(bounds.left, bounds.top))?;
        controls.set_size(tauri::PhysicalSize::new(width, height))
    } else {
        controls.set_position(tauri::LogicalPosition::new(bounds.left, bounds.top))?;
        controls.set_size(tauri::LogicalSize::new(width, height))
    }
}

fn apply_recording_update(phase: &mut Phase, update: RecordingUpdate) {
    let accumulated = match (&*phase, update) {
        (Phase::Starting, RecordingUpdate::Started) => Duration::ZERO,
        (Phase::Pausing(elapsed), RecordingUpdate::Paused) => {
            *phase = Phase::Paused(*elapsed);
            return;
        }
        (Phase::Resuming(elapsed), RecordingUpdate::Resumed) => *elapsed,
        // A stop can be queued before the platform acknowledges pause or resume.
        _ => return,
    };
    *phase = Phase::Recording(RecordingClock {
        accumulated,
        started_at: Instant::now(),
    });
}

#[tauri::command]
pub(crate) fn get_screen_recording_status(
    window: WebviewWindow,
) -> Result<RecordingStatus, String> {
    let session = recording_session(&window)?;
    let phase = session.phase.lock().map_err(|e| e.to_string())?;
    Ok(match &*phase {
        Phase::Preparing(_) | Phase::Starting => RecordingStatus::Starting,
        Phase::Recording(clock) => RecordingStatus::Recording {
            elapsed_ms: clock.elapsed().as_millis() as u64,
        },
        Phase::Pausing(elapsed) => RecordingStatus::Pausing {
            elapsed_ms: elapsed.as_millis() as u64,
        },
        Phase::Paused(elapsed) => RecordingStatus::Paused {
            elapsed_ms: elapsed.as_millis() as u64,
        },
        Phase::Resuming(elapsed) => RecordingStatus::Resuming {
            elapsed_ms: elapsed.as_millis() as u64,
        },
        Phase::Finishing => RecordingStatus::Finishing,
        Phase::Ready => RecordingStatus::Ready {
            path: session.path().to_string_lossy().into_owned(),
        },
        Phase::Saving => RecordingStatus::Saving,
        Phase::Failed(message) => RecordingStatus::Failed {
            message: message.clone(),
        },
    })
}

fn stop_session(session: &Session) -> Result<(), String> {
    let mut phase = session.phase.lock().map_err(|e| e.to_string())?;
    if matches!(
        *phase,
        Phase::Recording(_) | Phase::Pausing(_) | Phase::Paused(_) | Phase::Resuming(_)
    ) {
        let _ = session.actions.send(RecordingAction::Stop);
        *phase = Phase::Finishing;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn stop_screen_recording(window: WebviewWindow) -> Result<(), String> {
    let session = recording_session(&window)?;
    stop_session(&session)
}

#[tauri::command]
pub(crate) fn set_screen_recording_paused(
    window: WebviewWindow,
    paused: bool,
) -> Result<(), String> {
    let session = recording_session(&window)?;
    let mut phase = session.phase.lock().map_err(|e| e.to_string())?;
    let (action, next) = match (&*phase, paused) {
        (Phase::Recording(clock), true) => {
            (RecordingAction::Pause, Phase::Pausing(clock.elapsed()))
        }
        (Phase::Paused(elapsed), false) => (RecordingAction::Resume, Phase::Resuming(*elapsed)),
        _ => return Ok(()),
    };
    session.actions.send(action).map_err(|e| e.to_string())?;
    *phase = next;
    Ok(())
}

#[tauri::command]
pub(crate) async fn save_screen_recording(window: WebviewWindow) -> Result<bool, String> {
    let session = recording_session(&window)?;
    {
        let mut phase = session.phase.lock().map_err(|e| e.to_string())?;
        if !matches!(*phase, Phase::Ready) {
            return Err("The recording is not ready to save".into());
        }
        *phase = Phase::Saving;
    }

    let result = select_and_save(&window, session.path()).await;
    let result = match result {
        Ok(true) if window.label() == CONTROLS_LABEL => close_controls(&window).map(|()| true),
        result => result,
    };
    if let Ok(mut phase) = session.phase.lock() {
        *phase = Phase::Ready;
    }
    result
}

#[tauri::command]
pub(crate) async fn copy_screen_recording(window: WebviewWindow) -> Result<(), String> {
    use clipboard_rs::{Clipboard, ClipboardContext};

    let session = recording_session(&window)?;
    {
        let mut phase = session.phase.lock().map_err(|e| e.to_string())?;
        if !matches!(*phase, Phase::Ready) {
            return Err("The recording is not ready to copy".into());
        }
        *phase = Phase::Saving;
    }
    let directory = window
        .app_handle()
        .state::<AppState>()
        .storage_paths
        .captures_dir();
    let worker_session = session.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let source = worker_session.path();
        let name = worker_session
            .directory
            .path()
            .file_name()
            .ok_or("Invalid recording file name")?;
        let destination = directory.join(name).with_extension("mp4");
        if !destination.is_file() {
            save_video(&source, &destination)?;
        }
        let path = destination.to_string_lossy().into_owned();
        ClipboardContext::new()
            .and_then(|clipboard| clipboard.set_files(vec![path]))
            .map_err(|e| e.to_string())
    })
    .await;
    if let Ok(mut phase) = session.phase.lock() {
        *phase = Phase::Ready;
    }
    result.map_err(|e| e.to_string())?
}

async fn select_and_save(window: &WebviewWindow, source: PathBuf) -> Result<bool, String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let name = format!(
            "recording-{}.mp4",
            chrono::Local::now().format("%Y%m%d-%H%M%S")
        );
        let suggested = rfd::AsyncFileDialog::new()
            .set_parent(window)
            .set_file_name(name)
            .add_filter("MP4", &["mp4"])
            .save_file()
            .await;
        let Some(destination) = suggested else {
            return Ok(false);
        };
        tauri::async_runtime::spawn_blocking(move || save_video(&source, destination.path()))
            .await
            .map_err(|e| e.to_string())??;
        Ok(true)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, source);
        Err("Screen recording is unavailable".into())
    }
}

fn save_video(source: &Path, destination: &Path) -> Result<(), String> {
    let directory = destination
        .parent()
        .ok_or("Invalid recording destination")?;
    let mut output = tempfile::NamedTempFile::new_in(directory).map_err(|e| e.to_string())?;
    let mut video = std::fs::File::open(source).map_err(|e| e.to_string())?;
    std::io::copy(&mut video, &mut output).map_err(|e| e.to_string())?;
    output.as_file().sync_all().map_err(|e| e.to_string())?;
    output
        .persist(destination)
        .map_err(|e| e.error.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn dismiss_screen_recording(window: WebviewWindow) -> Result<(), String> {
    let session = recording_session(&window)?;
    let phase = session.phase.lock().map_err(|e| e.to_string())?;
    if !matches!(*phase, Phase::Ready | Phase::Failed(_)) {
        return Err("The recording is still active".into());
    }
    close_controls(&window)
}

fn close_controls(window: &WebviewWindow) -> Result<(), String> {
    let state = window.state::<RecordingControl>();
    window.destroy().map_err(|e| e.to_string())?;
    *state.0.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}
