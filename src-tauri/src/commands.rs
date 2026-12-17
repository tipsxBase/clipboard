use base64::{engine::general_purpose, Engine as _};
use chrono::Local;
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tempfile::NamedTempFile;

use crate::models::{
    AppConfig, CaptureResult, CaptureSelection, ClipboardItem, Collection, KnowledgeBacklink,
    KnowledgeGroup, KnowledgeItem, KnowledgeItemSeed, KnowledgeSearchResult,
};
use crate::ocr::recognize_text;
use crate::rules::Rule;
use crate::state::AppState;
use crate::storage_paths::StoragePaths;
use crate::tray::{update_pause_menu_item, update_tray_menu};
use crate::utils::{classify_content, write_to_clipboard};

fn image_path_to_data_url(path: &str) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("Failed to read image: {}", e))?;
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_else(|| "png".to_string());
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        _ => "image/png",
    };
    Ok(format!(
        "data:{};base64,{}",
        mime,
        general_purpose::STANDARD.encode(bytes)
    ))
}

fn markdown_image_block(data_url: &str) -> String {
    format!("![knowledge-image]({})", data_url)
}

fn decode_data_url_to_temp_file(data_url: &str) -> Result<NamedTempFile, String> {
    let (_, payload) = data_url
        .split_once(',')
        .ok_or_else(|| "Invalid data URL".to_string())?;
    let bytes = general_purpose::STANDARD
        .decode(payload)
        .map_err(|e| format!("Failed to decode data URL: {}", e))?;
    let mut temp =
        NamedTempFile::new().map_err(|e| format!("Failed to create temp file: {}", e))?;
    temp.write_all(&bytes)
        .map_err(|e| format!("Failed to write temp image: {}", e))?;
    Ok(temp)
}

fn build_knowledge_ai_prompt(
    action: &str,
    prompt: Option<String>,
    title: String,
    summary: Option<String>,
    content: String,
) -> String {
    let summary = summary.unwrap_or_default();
    let context = format!(
        "当前知识项信息：\n标题：{}\n摘要：{}\n正文：\n{}\n",
        title, summary, content
    );

    match action {
        "summary" => format!(
            "{}\n请基于上面的知识项内容生成一段简洁中文摘要，直接输出摘要正文，不要加标题。",
            context
        ),
        _ => format!(
            "{}\n用户问题：{}\n请只基于当前知识项内容回答；如果内容不足，请明确说明信息不足。",
            context,
            prompt.unwrap_or_default()
        ),
    }
}

pub fn register_screenshot_shortcut(app: &tauri::AppHandle, shortcut: &str) -> Result<(), String> {
    if shortcut.is_empty() {
        return Ok(());
    }

    app.global_shortcut()
        .on_shortcut(shortcut, move |app, _shortcut, event| {
            if event.state != tauri_plugin_global_shortcut::ShortcutState::Pressed {
                return;
            }

            let state = app.state::<AppState>();
            if state
                .is_recording_screenshot_shortcut
                .lock()
                .map(|is_recording| *is_recording)
                .unwrap_or(false)
            {
                log::info!("Screenshot shortcut ignored during recording");
                return;
            }

            request_screenshot(app);
        })
        .map_err(|error| format!("Failed to register screenshot shortcut: {}", error))
}

pub fn request_screenshot(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = start_capture(app.clone(), app.state()).await {
            log::error!("Screenshot failed: {}", error);
            if let Some(main_window) = app.get_window("main") {
                let _ = main_window.show();
                let _ = main_window.set_focus();
            }
            let _ = app.emit("screenshot-error", error);
        }
    });
}

struct CaptureInProgressGuard(Arc<std::sync::atomic::AtomicBool>);

impl Drop for CaptureInProgressGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

struct ScrollingCaptureGuard<'a>(&'a AppState);

impl Drop for ScrollingCaptureGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.scrolling_capture_session.lock() {
            *active = None;
        }
        if let Ok(item) = self.0.screenshot_item.lock() {
            if let Some(item) = item.as_ref() {
                let _ = item.set_text("Screenshot…");
            }
        }
    }
}

fn suggested_selection_for_capture(
    window_x: f64,
    window_y: f64,
    window_width: f64,
    window_height: f64,
    capture: &CaptureResult,
) -> Option<CaptureSelection> {
    let capture_x = capture.x as f64;
    let capture_y = capture.y as f64;
    let capture_width = f64::from(capture.desktop_width);
    let capture_height = f64::from(capture.desktop_height);

    let left = window_x.max(capture_x);
    let top = window_y.max(capture_y);
    let right = (window_x + window_width).min(capture_x + capture_width);
    let bottom = (window_y + window_height).min(capture_y + capture_height);
    let width = right - left;
    let height = bottom - top;

    (width >= 20.0 && height >= 20.0).then_some(CaptureSelection {
        x: left - capture_x,
        y: top - capture_y,
        w: width,
        h: height,
    })
}

fn scrolling_target(
    capture: &CaptureResult,
    x: f64,
    y: f64,
) -> Option<&crate::models::CaptureWindow> {
    let desktop_x = f64::from(capture.x) + x;
    let desktop_y = f64::from(capture.y) + y;
    capture
        .windows
        .iter()
        .find(|window| {
            desktop_x >= window.x
                && desktop_x < window.x + window.w
                && desktop_y >= window.y
                && desktop_y < window.y + window.h
        })
}

#[cfg(test)]
mod screenshot_selection_tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn closing_the_key_capture_overlay_returns_focus_to_its_source_app() {
        assert_eq!(capture_focus_target(Some(42), true, 7), Some(42));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn closing_an_overlay_without_key_focus_keeps_the_current_focus() {
        assert_eq!(capture_focus_target(Some(42), false, 7), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn capture_focus_handoff_requires_an_external_source_app() {
        assert_eq!(capture_focus_target(Some(7), true, 7), None);
        assert_eq!(capture_focus_target(None, true, 7), None);
        assert_eq!(capture_focus_target(Some(0), true, 7), None);
    }

    fn capture(x: i32, y: i32, width: u32, height: u32, scale_factor: f64) -> CaptureResult {
        CaptureResult {
            id: 1,
            path: String::new(),
            x,
            y,
            width,
            height,
            scale_factor,
            desktop_width: (f64::from(width) / scale_factor) as u32,
            desktop_height: (f64::from(height) / scale_factor) as u32,
            top_safe_inset: 0,
            suggested_selection: None,
            windows: Vec::new(),
        }
    }

    #[test]
    fn scrolling_uses_the_window_under_an_external_display_selection() {
        let mut display = capture(-1440, 0, 2880, 1800, 2.0);
        display.windows = vec![
            crate::models::CaptureWindow {
                id: "top".into(), owner_pid: 101, app_name: String::new(), title: String::new(),
                x: -1300.0, y: 60.0, w: 920.0, h: 740.0,
            },
            crate::models::CaptureWindow {
                id: "background".into(), owner_pid: 202, app_name: String::new(), title: String::new(),
                x: -1440.0, y: 0.0, w: 1440.0, h: 900.0,
            },
        ];
        assert_eq!(scrolling_target(&display, 320.0, 220.0).unwrap().id, "top");
        assert_eq!(scrolling_target(&display, 1300.0, 850.0).unwrap().id, "background");
    }

    #[test]
    fn frame_access_is_limited_to_overlay_windows_and_current_displays() {
        let first = capture(0, 0, 1920, 1080, 1.0);
        let mut second = capture(1920, 0, 1920, 1080, 1.0);
        second.id = 2;
        second.path = String::from("second.png");
        let captures = [first, second];

        assert_eq!(
            capture_frame_path(&captures, "screenshot_1", 2).unwrap(),
            "second.png"
        );
        assert!(capture_frame_path(&captures, "main", 2).is_err());
        assert!(capture_frame_path(&captures, "screenshot_3", 2).is_err());
        assert!(capture_frame_path(&captures, "screenshot_1", 3).is_err());
        assert!(capture_frame_path(&[], "screenshot_1", 1).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn reading_a_frame_handles_temp_directory_aliases_and_blocks_external_paths() {
        let cache = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_frame = outside.path().join("image.png");
        fs::write(&outside_frame, b"outside").unwrap();

        let frame = cache.path().join("image.png");
        fs::write(&frame, b"frozen frame").unwrap();
        let alias = outside.path().join("cache-alias");
        std::os::unix::fs::symlink(cache.path(), &alias).unwrap();
        assert_eq!(
            read_frozen_frame(cache.path(), &alias.join("image.png")).unwrap(),
            b"frozen frame"
        );
        let redirect = cache.path().join("redirect.png");
        std::os::unix::fs::symlink(&outside_frame, &redirect).unwrap();
        assert!(read_frozen_frame(cache.path(), &redirect).is_err());
        assert!(read_frozen_frame(cache.path(), &outside_frame).is_err());
    }

    #[test]
    fn screenshot_waits_for_each_captured_display_to_paint() {
        use crate::state::CaptureOverlayReadiness;
        use tokio::sync::oneshot::error::TryRecvError;

        let first = capture(0, 0, 1920, 1080, 1.0);
        let mut second = capture(1920, 0, 1920, 1080, 1.0);
        second.id = 2;
        let (pending, mut rendered) = CaptureOverlayReadiness::new(&[first, second]);
        let mut pending = Some(pending);
        for screen_id in [1, 1, 3] {
            CaptureOverlayReadiness::mark_ready(&mut pending, screen_id, None);
            assert_eq!(rendered.try_recv(), Err(TryRecvError::Empty));
        }
        assert!(pending.as_mut().unwrap().expect_retry(2, "retry-2".to_string()));
        CaptureOverlayReadiness::mark_ready(&mut pending, 2, None);
        assert_eq!(rendered.try_recv(), Err(TryRecvError::Empty));
        CaptureOverlayReadiness::mark_ready(&mut pending, 2, Some("retry-2"));
        assert_eq!(rendered.try_recv(), Ok(()));
        assert!(pending.is_none());
    }

    #[tokio::test]
    async fn screenshot_retries_when_a_reused_overlay_misses_readiness() {
        use std::time::Duration;

        let (send, mut rendered) = tokio::sync::oneshot::channel();
        let completed = wait_for_overlay_readiness(&mut rendered, Duration::ZERO)
            .await
            .unwrap();
        assert!(!completed);

        // A reload can acknowledge the original frozen frames.
        send.send(()).unwrap();
        assert!(wait_for_overlay_readiness(&mut rendered, Duration::ZERO)
            .await
            .unwrap());
    }

    #[test]
    fn maps_active_window_into_retina_capture_coordinates() {
        let result = suggested_selection_for_capture(
            100.0,
            50.0,
            800.0,
            600.0,
            &capture(0, 0, 3000, 2000, 2.0),
        )
        .unwrap();

        assert_eq!(result.x, 100.0);
        assert_eq!(result.y, 50.0);
        assert_eq!(result.w, 800.0);
        assert_eq!(result.h, 600.0);
    }

    #[test]
    fn clips_window_that_spans_two_displays() {
        let result = suggested_selection_for_capture(
            1300.0,
            100.0,
            500.0,
            400.0,
            &capture(1440, 0, 3840, 2160, 2.0),
        )
        .unwrap();

        assert_eq!(result.x, 0.0);
        assert_eq!(result.w, 360.0);
        assert_eq!(result.y, 100.0);
        assert_eq!(result.h, 400.0);
    }

    #[test]
    fn ignores_windows_outside_capture() {
        assert!(suggested_selection_for_capture(
            -1000.0,
            0.0,
            500.0,
            500.0,
            &capture(0, 0, 1920, 1080, 1.0),
        )
        .is_none());
    }
}

fn request_scrolling_finish(state: &AppState) -> Result<bool, String> {
    if let Some(session) = state
        .scrolling_capture_session
        .lock()
        .map_err(|error| error.to_string())?
        .as_ref()
    {
        session.act(crate::scroll_controls::CaptureAction::Stop);
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub fn finish_scrolling_capture(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    action: Option<crate::scroll_controls::CaptureAction>,
) -> Result<(), String> {
    use crate::scroll_controls::{CaptureAction, ACTION_LABEL, WINDOW_LABEL};
    if !matches!(window.label(), WINDOW_LABEL | ACTION_LABEL) {
        return Err("Only the scrolling capture controls can finish this capture.".to_string());
    }
    if let Some(session) = state.scrolling_capture_session.lock().map_err(|error| error.to_string())?.as_ref() {
        if !session.act(action.unwrap_or(CaptureAction::Stop)) {
            return Err("This action is unavailable in the current scrolling capture state.".to_string());
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_scrolling_capture_ui(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    use crate::scroll_controls::{ACTION_LABEL, WINDOW_LABEL};
    if !matches!(window.label(), WINDOW_LABEL | ACTION_LABEL) {
        return Err("Only the scrolling capture controls can read capture state.".to_string());
    }
    let active = state.scrolling_capture_session.lock().map_err(|error| error.to_string())?;
    let session = active.as_ref().ok_or("No scrolling capture is active.")?;
    Ok(serde_json::json!({
        "separateActions": session.separate_actions,
        "actionsAbove": session.actions_above,
        "stage": session.stage(),
    }))
}

#[tauri::command]
pub fn get_scrolling_capture_preview(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::scroll_controls::PreviewStore>,
) -> Result<Option<crate::scroll_controls::PreviewFrame>, String> {
    if window.label() != crate::scroll_controls::WINDOW_LABEL {
        return Err("Only the scrolling capture controls can read the preview.".to_string());
    }
    Ok(state.latest())
}

fn build_capture_overlay(
    app: &tauri::AppHandle,
    screen_id: u32,
    width: f64,
    height: f64,
) -> Result<tauri::WebviewWindow, String> {
    let label = format!("screenshot_{screen_id}");
    let url = format!("index.html?screen_id={screen_id}");
    let builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(url.into()))
        .title("Screenshot")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .inner_size(width, height)
        .resizable(false)
        .accept_first_mouse(true)
        .focused(false)
        .visible(false);
    #[cfg(debug_assertions)]
    let builder = builder.devtools(true);
    builder
        .build()
        .map_err(|error| format!("Failed to create screenshot overlay for display {screen_id}: {error}"))
}

#[cfg(target_os = "macos")]
async fn build_missing_capture_overlay(
    app: &tauri::AppHandle,
    cap: &CaptureResult,
    source_pid: Option<u64>,
) -> Result<tauri::WebviewWindow, String> {
    let (send, created) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    let id = cap.id;
    let width = f64::from(cap.desktop_width);
    let height = f64::from(cap.desktop_height);
    app.run_on_main_thread(move || {
        let result = build_capture_overlay(&handle, id, width, height);
        // A freshly connected display may not have a prepared WebView yet.
        // Hand focus back immediately if Wry activated Clipo during creation.
        let own_pid = u64::from(std::process::id());
        if let Some(pid) =
            capture_focus_target(source_pid, frontmost_process_id() == Some(own_pid), own_pid)
        {
            crate::popup::request_focus_handoff(pid);
        }
        let _ = send.send(result);
    })
    .map_err(|error| error.to_string())?;
    created.await.map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
pub(crate) fn prepare_capture_overlays(app: &tauri::AppHandle) {
    // Wry activates Clipo when it creates a WebView, even for a hidden window.
    // Allocate overlays during app startup or while Clipo already has focus.
    let state = app.state::<AppState>();
    if state.is_capturing.load(Ordering::Acquire)
        || state.is_closing_capture.load(Ordering::Acquire)
        || state.current_captures.lock().is_ok_and(|active| active.is_some())
    {
        return;
    }
    let Ok(screens) = screenshots::Screen::all() else {
        return;
    };
    let screen_ids: HashSet<_> = screens.iter().map(|screen| screen.display_info.id).collect();
    for (label, window) in app.webview_windows() {
        let screen_id = label.strip_prefix("screenshot_").and_then(|id| id.parse::<u32>().ok());
        if screen_id.is_some_and(|id| !screen_ids.contains(&id))
            && window.is_visible().is_ok_and(|visible| !visible)
        {
            let _ = window.destroy();
        }
    }
    for screen in screens {
        let display = screen.display_info;
        if app.get_webview_window(&format!("screenshot_{}", display.id)).is_none() {
            if let Err(error) = build_capture_overlay(
                app,
                display.id,
                f64::from(display.width),
                f64::from(display.height),
            ) {
                log::warn!("{error}");
            }
        }
    }
}

fn active_capture_windows(
    app: &tauri::AppHandle,
    captures: &[CaptureResult],
) -> Vec<tauri::WebviewWindow> {
    captures
        .iter()
        .filter_map(|capture| app.get_webview_window(&format!("screenshot_{}", capture.id)))
        .collect()
}

pub(crate) fn visible_capture_windows(app: &tauri::AppHandle) -> Vec<tauri::WebviewWindow> {
    app.webview_windows()
        .into_iter()
        .filter_map(|(label, window)| {
            (label.starts_with("screenshot_") && window.is_visible().unwrap_or(false))
                .then_some(window)
        })
        .collect()
}

#[tauri::command]
pub async fn start_capture(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    if crate::screen_recording::show_controls(&app) || request_scrolling_finish(&state)? {
        return Ok(());
    }
    if state.is_capturing.swap(true, Ordering::AcqRel) {
        log::info!("Ignoring overlapping screenshot request");
        return Ok(());
    }
    let _capture_guard = CaptureInProgressGuard(state.is_capturing.clone());
    log::info!("Starting screen capture...");

    if state.is_closing_capture.load(Ordering::Acquire) {
        return Ok(());
    }
    let existing = state
        .current_captures
        .lock()
        .map_err(|error| error.to_string())?
        .as_ref()
        .map(|captures| active_capture_windows(&app, captures));
    if let Some(overlays) = existing {
        if let Some(window) = overlays.first() {
            if !window.is_visible().unwrap_or(false) {
                for overlay in &overlays {
                    let _ = overlay.show();
                }
            }
            let _ = window.set_focus();
            return Ok(());
        }
    }

    // 在 macOS 上检查屏幕录制权限
    #[cfg(target_os = "macos")]
    {
        if !crate::screenshot::check_screen_recording_permission() {
            log::warn!("Screen recording permission denied");
            // 请求权限（触发系统弹窗）
            extern "C" {
                fn CGRequestScreenCaptureAccess() -> bool;
            }
            unsafe {
                CGRequestScreenCaptureAccess();
            }
            return Err("Screen recording permission is required. Please grant access in System Settings > Privacy & Security > Screen Recording.".to_string());
        }
    }

    // Use the shared temp screenshot directory
    let cache_dir = state.storage_paths.temp_screenshot_dir().clone();
    if !cache_dir.exists() {
        fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;
    }

    // 1. Capture screens FIRST (before showing window to avoid capturing our own UI)
    let file_manager = state.file_manager.clone();
    let active_window = active_win_pos_rs::get_active_window().ok();
    let cursor = crate::window_capture::pointer_position();
    let capture_source_pid = active_window.as_ref().map(|window| window.process_id);
    #[cfg(target_os = "macos")]
    let capture_source_pid = frontmost_process_id().or(capture_source_pid);
    if let Ok(mut source_pid) = state.screenshot_source_pid.lock() {
        *source_pid = capture_source_pid;
    }
    let capture_started = std::time::Instant::now();
    let (mut captures, visible_windows) = tauri::async_runtime::spawn_blocking(move || {
        std::thread::scope(|scope| {
            let windows = scope.spawn(crate::window_capture::visible_windows);
            let captures = crate::screenshot::capture_all_screens(cache_dir, Some(file_manager))?;
            Ok::<_, String>((captures, windows.join().unwrap_or_default()))
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e)?;

    #[cfg(target_os = "macos")]
    {
        let screens = crate::scroll_controls::monitor_work_areas(&app).await;
        for capture in &mut captures {
            capture.top_safe_inset = screens.top_safe_inset(capture.id);
        }
    }

    if let Some(active_window) = active_window {
        let position = active_window.position;
        for capture in &mut captures {
            capture.suggested_selection = suggested_selection_for_capture(
                position.x,
                position.y,
                position.width,
                position.height,
                capture,
            );
            capture.windows = visible_windows.clone();
        }
    } else {
        for capture in &mut captures {
            capture.windows = visible_windows.clone();
        }
    }

    log::info!("Capture complete: {} screens", captures.len());

    let window_result = async {
        // 2. Multi-window: Create a window for EACH screen.
        if captures.is_empty() {
            return Err("No screens captured".to_string());
        }
        let (pending, mut rendered) = crate::state::CaptureOverlayReadiness::new(&captures);
        *state
            .pending_capture_overlays
            .lock()
            .map_err(|error| error.to_string())? = Some(pending);
        // Keep the frames available for cleanup even if creating a window fails.
        if let Ok(mut active) = state.current_captures.lock() {
            *active = Some(captures.clone());
        }

        let mut overlays = Vec::with_capacity(captures.len());
        let preferred = cursor.and_then(|(x, y)| {
            captures
                .iter()
                .find(|cap| {
                    let left = f64::from(cap.x);
                    let top = f64::from(cap.y);
                    x >= left
                        && x < left + f64::from(cap.desktop_width)
                        && y >= top
                        && y < top + f64::from(cap.desktop_height)
                })
                .map(|cap| cap.id)
        });

        for cap in &captures {
            let label = format!("screenshot_{}", cap.id);
            let window = if let Some(window) = app.get_webview_window(&label) {
                window
            } else {
                log::debug!(target: "clipo_window", "Creating screenshot overlay for display {}", cap.id);
                #[cfg(target_os = "macos")]
                let window = build_missing_capture_overlay(&app, cap, capture_source_pid).await?;
                #[cfg(not(target_os = "macos"))]
                let window = build_capture_overlay(
                    &app,
                    cap.id,
                    f64::from(cap.width) / cap.scale_factor,
                    f64::from(cap.height) / cap.scale_factor,
                )?;
                window
            };

            #[cfg(target_os = "macos")]
            {
                let window_clone = window.clone();
                app.run_on_main_thread(move || {
                    crate::screenshot::set_window_level_above_menubar(&window_clone);
                    crate::screenshot::make_window_transparent(&window_clone);
                })
                .map_err(|e| e.to_string())?;
            }

            #[cfg(target_os = "windows")]
            {
                window
                    .set_position(tauri::PhysicalPosition::new(cap.x, cap.y))
                    .map_err(|e| e.to_string())?;
                window
                    .set_size(tauri::PhysicalSize::new(
                        cap.desktop_width,
                        cap.desktop_height,
                    ))
                    .map_err(|e| e.to_string())?;
            }
            #[cfg(not(target_os = "windows"))]
            {
                window
                    .set_position(tauri::LogicalPosition::new(cap.x, cap.y))
                    .map_err(|e| e.to_string())?;
                window
                    .set_size(tauri::LogicalSize::new(
                        cap.desktop_width,
                        cap.desktop_height,
                    ))
                    .map_err(|e| e.to_string())?;
            }
            overlays.push((cap.id, window));
        }

        // The renderer draws the frozen frame while hidden, then acknowledges it.
        // Wait for every display before showing or focusing any of the overlays.
        if let Some(pending) = state
            .pending_capture_overlays
            .lock()
            .map_err(|error| error.to_string())?
            .as_mut()
        {
            pending.layout_ready = true;
        }
        app.emit("screenshot-captured", &captures)
            .map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        prepare_capture_previews(&app, &captures).await;
        use std::time::Duration;
        if !wait_for_overlay_readiness(&mut rendered, Duration::from_millis(1500)).await? {
            let pending_overlays = pending_capture_windows(&state, &overlays);
            reload_capture_overlays(&app, pending_overlays).await?;
            if !wait_for_overlay_readiness(&mut rendered, Duration::from_secs(5)).await? {
                for (_, window) in pending_capture_windows(&state, &overlays) {
                    // A broken prewarmed window should not poison the next capture.
                    let _ = window.destroy();
                }
                return Err("The screenshot overlays did not finish loading after a retry.".to_string());
            }
        }
        let focus = overlays
            .iter()
            .find(|(id, _)| Some(*id) == preferred)
            .or_else(|| overlays.first())
            .map(|(_, window)| window.clone());
        show_capture_overlays(
            &app,
            overlays.into_iter().map(|(_, window)| window).collect(),
            focus,
        )
        .await?;
        #[cfg(target_os = "macos")]
        reveal_capture_webviews(&app, &captures);
        log::info!(
            "Screenshot overlays shown in {:?}",
            capture_started.elapsed()
        );

        Ok(())
    }
    .await;

    if let Err(error) = window_result {
        if let Err(cleanup_error) = close_capture(app.clone(), state).await {
            log::error!(
                "Failed to clean up after screenshot overlay error: {}",
                cleanup_error
            );
        }
        return Err(error);
    }

    if captures.len() > 1 {
        track_capture_pointer(app, state.current_captures.clone(), captures[0].path.clone());
    }
    Ok(())
}

async fn wait_for_overlay_readiness(
    rendered: &mut tokio::sync::oneshot::Receiver<()>,
    deadline: std::time::Duration,
) -> Result<bool, String> {
    match tokio::time::timeout(deadline, rendered).await {
        Ok(Ok(())) => Ok(true),
        Ok(Err(_)) => Err("The screenshot session ended before the overlays were ready.".to_string()),
        Err(_) => Ok(false),
    }
}

fn pending_capture_windows(
    state: &AppState,
    overlays: &[(u32, tauri::WebviewWindow)],
) -> Vec<(u32, tauri::WebviewWindow)> {
    let Ok(pending) = state.pending_capture_overlays.lock() else {
        return Vec::new();
    };
    let Some(pending) = pending.as_ref() else {
        return Vec::new();
    };
    overlays
        .iter()
        .filter(|(id, _)| pending.is_waiting(*id))
        .cloned()
        .collect()
}

async fn reload_capture_overlays(
    app: &tauri::AppHandle,
    overlays: Vec<(u32, tauri::WebviewWindow)>,
) -> Result<(), String> {
    let (send, reloaded) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        for (id, window) in overlays {
            let retry = Local::now().timestamp_nanos_opt().unwrap_or_default().to_string();
            let state = window.state::<AppState>();
            let still_waiting = state.pending_capture_overlays.lock().is_ok_and(|mut pending| {
                pending.as_mut().is_some_and(|pending| pending.expect_retry(id, retry.clone()))
            });
            if !still_waiting {
                continue;
            }
            log::warn!("Screenshot overlay for display {id} missed its readiness deadline; reloading");
            #[cfg(target_os = "macos")]
            let _ = with_capture_ns_window(&window, |native| {
                // WebKit can defer hidden work. Only order the overlay front if
                // a native frozen image covers it, leaving focus and input alone.
                if crate::screenshot::frozen_preview(native).is_some() {
                    native.setIgnoresMouseEvents(true);
                    native.orderFrontRegardless();
                }
            });
            let retry_navigation = window.url().and_then(|mut url| {
                url.set_query(None);
                url.query_pairs_mut()
                    .append_pair("screen_id", &id.to_string())
                    .append_pair("capture_retry", &retry);
                window.navigate(url)
            });
            if let Err(error) = retry_navigation {
                log::warn!("Could not reload screenshot overlay for display {id}: {error}");
            }
        }
        let _ = send.send(());
    })
    .map_err(|error| error.to_string())?;
    reloaded.await.map_err(|error| error.to_string())
}

// The focused WebView is not a reliable source of hover events on other displays.
fn track_capture_pointer(
    app: tauri::AppHandle,
    captures: std::sync::Arc<std::sync::Mutex<Option<Vec<CaptureResult>>>>,
    first_path: String,
) {
    tauri::async_runtime::spawn(async move {
        let mut last = None;
        let mut last_sent = std::time::Instant::now();
        loop {
            let live = captures.lock().ok().is_some_and(|active| {
                active
                    .as_ref()
                    .and_then(|items| items.first())
                    .is_some_and(|first| first.path == first_path)
            });
            if !live {
                break;
            }
            if let Some((x, y)) = crate::window_capture::pointer_position() {
                let point = Some((x, y));
                // Re-send occasionally for an overlay whose WebView was still loading.
                if last != point || last_sent.elapsed() >= std::time::Duration::from_millis(150) {
                    let _ = app.emit_filter(
                        "screenshot-pointer-moved",
                        serde_json::json!({ "x": x, "y": y }),
                        |target| {
                            matches!(target, tauri::EventTarget::WebviewWindow { label } if label.starts_with("screenshot_"))
                        },
                    );
                    last = point;
                    last_sent = std::time::Instant::now();
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(16)).await;
        }
    });
}

#[tauri::command]
pub fn get_capture_data(state: tauri::State<AppState>) -> Result<Vec<CaptureResult>, String> {
    if state
        .pending_capture_overlays
        .lock()
        .map_err(|error| error.to_string())?
        .as_ref()
        .is_some_and(|pending| !pending.layout_ready)
    {
        return Err("The screenshot overlays are still being positioned".to_string());
    }
    if let Ok(captures) = state.current_captures.lock() {
        if let Some(c) = &*captures {
            return Ok(c.clone());
        }
    }
    Err("No capture data available".to_string())
}

#[tauri::command]
pub fn capture_overlay_ready(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    frame_path: &str,
    retry: Option<&str>,
) -> Result<(), String> {
    let screen_id = window
        .label()
        .strip_prefix("screenshot_")
        .and_then(|id| id.parse::<u32>().ok())
        .ok_or("No active screenshot overlay")?;
    let captures = state.current_captures.lock().map_err(|error| error.to_string())?;
    if !captures.as_ref().is_some_and(|captures| {
        captures.iter().any(|capture| capture.id == screen_id && capture.path == frame_path)
    }) {
        return Err("No active screenshot frame".to_string());
    }
    let mut pending = state
        .pending_capture_overlays
        .lock()
        .map_err(|error| error.to_string())?;
    crate::state::CaptureOverlayReadiness::mark_ready(&mut pending, screen_id, retry);
    Ok(())
}

#[tauri::command]
pub fn capture_overlay_painted(window: tauri::WebviewWindow, frame_path: String) {
    #[cfg(target_os = "macos")]
    release_capture_preview(window, frame_path);
    #[cfg(not(target_os = "macos"))]
    let _ = (window, frame_path);
}

fn capture_frame_path<'a>(
    captures: &'a [CaptureResult],
    window_label: &str,
    requested_screen: u32,
) -> Result<&'a str, String> {
    let overlay = window_label
        .strip_prefix("screenshot_")
        .and_then(|id| id.parse::<u32>().ok());
    if !captures.iter().any(|capture| Some(capture.id) == overlay) {
        return Err("No active screenshot overlay".to_string());
    }
    captures
        .iter()
        .find(|capture| capture.id == requested_screen)
        .map(|capture| capture.path.as_str())
        .ok_or_else(|| "No captured frame for this screen".to_string())
}

fn read_frozen_frame(
    directory: &std::path::Path,
    path: &std::path::Path,
) -> Result<Vec<u8>, String> {
    let root = directory
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    if path.parent() != Some(root.as_path()) || !path.is_file() {
        return Err("Captured frame is outside the screenshot cache".to_string());
    }
    fs::read(path).map_err(|error| format!("Could not read captured frame: {error}"))
}

#[tauri::command]
pub async fn read_capture_frame(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    screen_id: u32,
) -> Result<tauri::ipc::Response, String> {
    // Only an overlay for the current session can read frames, including other monitors
    // in that session. The renderer never supplies a filesystem path.
    let path = {
        let captures = state
            .current_captures
            .lock()
            .map_err(|error| error.to_string())?;
        capture_frame_path(
            captures.as_deref().unwrap_or_default(),
            window.label(),
            screen_id,
        )?
        .to_owned()
    };
    let cache = state.storage_paths.temp_screenshot_dir().clone();
    tauri::async_runtime::spawn_blocking(move || {
        read_frozen_frame(&cache, std::path::Path::new(&path)).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn capture_scrolling_screenshot(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    screen_id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    labels: crate::scroll_controls::ScrollControlLabels,
) -> Result<crate::screenshot::ScrollingCapture, String> {
    crate::window_capture::ensure_scroll_permission()?;
    let source_pid = *state
        .screenshot_source_pid
        .lock()
        .map_err(|error| error.to_string())?;
    use crate::scroll_controls::{self, CaptureSession};
    use crate::screenshot::ScrollingCapture;
    let work_areas = scroll_controls::monitor_work_areas(&app).await;
    let (target, scroll_bounds, layout) = {
        let captures = state
            .current_captures
            .lock()
            .map_err(|error| error.to_string())?;
        let capture = captures
            .as_ref()
            .and_then(|captures| captures.iter().find(|capture| capture.id == screen_id))
            .ok_or("The selected display is no longer available.")?;
        if ![x, y, width, height].into_iter().all(f64::is_finite)
            || x.round() < 0.0
            || y.round() < 0.0
            || (x + width).round() > f64::from(capture.desktop_width)
            || (y + height).round() > f64::from(capture.desktop_height)
            || width.round() < 40.0
            || height.round() < 80.0
        {
            return Err("The scrolling capture selection is invalid or too small.".to_string());
        }
        let center_x = x + width / 2.0;
        let center_y = y + height / 2.0;
        let window = scrolling_target(capture, center_x, center_y);
        let target = window
            .map(|window| window.owner_pid)
            .or(source_pid)
            .map(|process_id| crate::window_capture::ScrollTarget {
                process_id,
                #[cfg(any(target_os = "macos", target_os = "windows"))]
                window_id: window.and_then(|window| window.id.parse().ok()),
                pointer: (
                    f64::from(capture.x) + center_x,
                    f64::from(capture.y) + center_y,
                ),
            });
        let selection = CaptureSelection { x, y, w: width, h: height };
        let displays = captures.as_deref().unwrap_or_default();
        (
            target,
            scroll_controls::selection_bounds(capture, &selection),
            scroll_controls::guided_layout(displays, capture, selection, &work_areas),
        )
    };
    let Some(layout) = layout else {
        return Ok(ScrollingCapture::NoControlsSpace);
    };
    let target = target.ok_or("The source application is no longer available.")?;
    let session = Arc::new(CaptureSession::new(
        layout.has_separate_actions(),
        layout.actions_above(),
    ));
    let _scroll_guard = {
        {
            let mut active = state
                .scrolling_capture_session
                .lock()
                .map_err(|error| error.to_string())?;
            if active.is_some() {
                return Err("A scrolling capture is already active.".to_string());
            }
            *active = Some(session.clone());
        }
        if let Ok(item) = state.screenshot_item.lock() {
            if let Some(item) = item.as_ref() {
                let _ = item.set_text(labels.stop.as_str());
            }
        }
        ScrollingCaptureGuard(&state)
    };

    let screenshot_windows = visible_capture_windows(&app);
    let wheel_region = layout.wheel_region();
    // Put the live border and controls behind the frozen overlay before removing it.
    let controls = scroll_controls::GuidedControls::show(&app, layout, &session, labels)
        .await
        .map_err(|error| error.to_string())?;
    let wheel_filter = match crate::window_capture::ScrollWheelGuard::install(&app, wheel_region).await {
        Ok(filter) => filter,
        Err(error) => {
            log::warn!("Unable to filter the scrolling capture wheel: {error}");
            return Ok(ScrollingCapture::WheelFilterUnavailable);
        }
    };
    if let Err(error) = hide_capture_overlays(&app, &screenshot_windows).await {
        drop(wheel_filter);
        drop(controls);
        for window in &screenshot_windows {
            let _ = window.show();
        }
        return Err(error);
    }

    if let Err(error) = crate::window_capture::prepare_scroll_target(&target) {
        drop(wheel_filter);
        drop(controls);
        for window in &screenshot_windows {
            let _ = window.show();
        }
        return Err(error);
    }

    #[cfg(target_os = "macos")]
    crate::window_capture::wait_for_scroll_target_activation(&target).await;
    // Give the compositor a refresh after the frozen overlay has been ordered out.
    tokio::time::sleep(std::time::Duration::from_millis(17)).await;

    let capture_x = x.round().max(0.0) as i32;
    let capture_y = y.round().max(0.0) as i32;
    let capture_width = ((x + width).round() - f64::from(capture_x)) as u32;
    let capture_height = ((y + height).round() - f64::from(capture_y)) as u32;
    let captures_dir = state.storage_paths.captures_dir().clone();
    let preview = controls.preview_publisher();
    let capture = crate::screenshot::AutomaticScrollCapture {
        target,
        session: session.clone(),
        bounds: scroll_bounds,
    };
    let review_app = app.clone();
    let result = match tauri::async_runtime::spawn_blocking(move || {
        crate::screenshot::capture_scrolling_region(
            screen_id,
            capture_x,
            capture_y,
            capture_width,
            capture_height,
            capture,
            captures_dir,
            preview,
            |stage| scroll_controls::publish_stage(&review_app, stage),
        )
    })
    .await
    {
        Ok(result) => result,
        Err(error) => Err(error.to_string()),
    };

    let result = if session.is_cancelled() {
        Ok(ScrollingCapture::Cancelled)
    } else {
        result
    };

    drop(wheel_filter);
    drop(controls);
    let close_after_review = matches!(
        result,
        Ok(ScrollingCapture::Cancelled)
            | Ok(ScrollingCapture::Complete { .. } | ScrollingCapture::Partial { .. })
    );
    if !close_after_review {
        for window in &screenshot_windows {
            let _ = window.show();
        }
        if let Some(window) = app.get_webview_window(&format!("screenshot_{}", screen_id)) {
            let _ = window.set_focus();
        }
    }
    result
}

pub(crate) async fn hide_capture_overlays(
    app: &tauri::AppHandle,
    overlays: &[tauri::WebviewWindow],
) -> Result<(), String> {
    let overlays = overlays.to_vec();
    let (done, hidden) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let result = overlays.iter().try_for_each(|window| window.hide());
        let _ = done.send(result);
    })
    .map_err(|error| error.to_string())?;
    hidden
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

pub(crate) async fn show_capture_overlays(
    app: &tauri::AppHandle,
    overlays: Vec<tauri::WebviewWindow>,
    focus: Option<tauri::WebviewWindow>,
) -> Result<(), String> {
    let (send, shown) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let result = (|| -> tauri::Result<()> {
            for window in &overlays {
                #[cfg(target_os = "macos")]
                {
                    // Order every display before taking keyboard focus on one.
                    // Tao's show() makes each window key as it comes onscreen.
                    with_capture_ns_window(window, |native| {
                        native.setIgnoresMouseEvents(false);
                        native.orderFrontRegardless();
                    })?;
                }
                #[cfg(not(target_os = "macos"))]
                window.show()?;
            }
            if let Some(window) = focus {
                window.set_focus()?;
            }
            Ok(())
        })();
        let _ = send.send(result);
    })
    .map_err(|error| error.to_string())?;
    shown
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn with_capture_ns_window<T>(
    window: &tauri::WebviewWindow,
    action: impl FnOnce(&objc2_app_kit::NSWindow) -> T,
) -> tauri::Result<T> {
    with_native_window(window.ns_window(), action)
}

#[cfg(target_os = "macos")]
fn with_native_window<T>(
    native: tauri::Result<*mut std::ffi::c_void>,
    action: impl FnOnce(&objc2_app_kit::NSWindow) -> T,
) -> tauri::Result<T> {
    let native = native?;
    // All callers run on the main thread and keep the owning window alive.
    Ok(action(unsafe { &*native.cast::<objc2_app_kit::NSWindow>() }))
}

#[cfg(target_os = "macos")]
async fn prepare_capture_previews(app: &tauri::AppHandle, captures: &[CaptureResult]) {
    let captures = captures.to_vec();
    let Ok(frames) = tauri::async_runtime::spawn_blocking(move || {
        captures
            .into_iter()
            .filter_map(|capture| {
                match fs::read(&capture.path) {
                    Ok(rgba) => Some((capture, rgba)),
                    Err(error) => {
                        log::warn!("Could not read the native screenshot preview for display {}: {error}", capture.id);
                        None
                    }
                }
            })
            .collect::<Vec<_>>()
    })
    .await else {
        return;
    };
    let (send, prepared) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    if app
        .run_on_main_thread(move || {
            for (capture, rgba) in frames {
                if let Some(window) = handle.get_webview_window(&format!("screenshot_{}", capture.id)) {
                    let preview = with_capture_ns_window(&window, |native| {
                        crate::screenshot::install_frozen_preview(
                            native,
                            capture.width,
                            capture.height,
                            &rgba,
                        )
                    });
                    if !matches!(preview, Ok(Some(()))) {
                        log::warn!("Could not install the native screenshot preview for display {}", capture.id);
                    }
                }
            }
            let _ = send.send(());
        })
        .is_ok()
    {
        let _ = prepared.await;
    }
}

#[cfg(target_os = "macos")]
fn reveal_capture_webviews(app: &tauri::AppHandle, captures: &[CaptureResult]) {
    let mut windows = Vec::with_capacity(captures.len());
    for capture in captures {
        if let Some(window) = app.get_webview_window(&format!("screenshot_{}", capture.id)) {
            let _ = window.emit_to(
                tauri::EventTarget::webview_window(window.label()),
                "screenshot-overlay-presented",
                &capture.path,
            );
            windows.push((window, capture.path.clone()));
        }
    }
    // Keep the prepared overlay usable if a visible-frame acknowledgment is lost.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        for (window, frame_path) in windows {
            release_capture_preview(window, frame_path);
        }
    });
}

#[cfg(target_os = "macos")]
fn release_capture_preview(window: tauri::WebviewWindow, frame_path: String) {
    let callback_window = window.clone();
    let _ = window.run_on_main_thread(move || {
        let state = callback_window.state::<AppState>();
        let live_frame = state.current_captures.lock().is_ok_and(|active| {
            active.as_deref().is_some_and(|captures| {
                captures.iter().any(|capture| {
                    capture.path == frame_path
                        && callback_window.label() == format!("screenshot_{}", capture.id)
                })
            })
        });
        if live_frame {
            let _ = with_capture_ns_window(&callback_window, crate::screenshot::remove_frozen_preview);
        }
    });
}

#[cfg(target_os = "macos")]
fn frontmost_process_id() -> Option<u64> {
    let app = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication()?;
    u64::try_from(app.processIdentifier()).ok()
}

#[cfg(target_os = "macos")]
fn capture_focus_target(source_pid: Option<u64>, overlay_is_key: bool, own_pid: u64) -> Option<i32> {
    let pid = source_pid.filter(|&pid| overlay_is_key && pid != own_pid && pid > 0)?;
    i32::try_from(pid).ok()
}

#[cfg(target_os = "macos")]
async fn dismiss_macos_capture_windows(
    app: &tauri::AppHandle,
    overlays: Vec<tauri::WebviewWindow>,
    source_pid: Option<u64>,
) -> Result<(), String> {
    use objc2_app_kit::NSRunningApplication;
    use std::time::{Duration, Instant};

    let own_pid = u64::from(std::process::id());
    let visible_overlays = overlays.clone();
    let main = app.get_window("main");
    let (send, handoff) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let overlay_is_key = visible_overlays.iter().any(|window| {
            window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
        });
        let source = capture_focus_target(source_pid, overlay_is_key, own_pid)
            .filter(|_| NSRunningApplication::currentApplication().isActive());
        // Prevent AppKit from promoting our main window while the key overlay
        // is being removed and the previous app is still gaining activation.
        let stashed = source.and_then(|_| {
            let main = main?;
            with_native_window(main.ns_window(), |window| {
                if window.isVisible() {
                    window.orderOut(None);
                    true
                } else {
                    false
                }
            })
            .ok()
            .and_then(|hidden| hidden.then_some(main))
        });
        if let Some(pid) = source {
            crate::popup::request_focus_handoff(pid);
        }
        let _ = send.send((source.is_some(), stashed));
    })
    .map_err(|error| error.to_string())?;
    let (yielded, stashed) = handoff.await.map_err(|error| error.to_string())?;

    if yielded {
        let deadline = Instant::now() + Duration::from_millis(250);
        while NSRunningApplication::currentApplication().isActive() && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
    }

    let (send, closed) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        for window in overlays {
            if with_capture_ns_window(&window, |native| {
                native.orderOut(None);
                crate::screenshot::remove_frozen_preview(native);
            }).is_ok()
                && window
                    .emit_to(
                        tauri::EventTarget::webview_window(window.label()),
                        "screenshot-capture-ended",
                        (),
                    )
                    .is_ok()
            {
                continue;
            }
            let _ = window.close();
        }
        if let Some(main) = stashed {
            let _ = with_native_window(main.ns_window(), |window| {
                if !window.isVisible() {
                    if NSRunningApplication::currentApplication().isActive() {
                        // If macOS did not accept the handoff, keep this window
                        // behind the user's work without making it key.
                        window.orderBack(None);
                    } else {
                        window.orderFront(None);
                    }
                }
            });
        }
        let _ = send.send(());
    })
    .map_err(|error| error.to_string())?;
    closed.await.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn close_capture(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    if state.is_closing_capture.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    let _close_guard = CaptureInProgressGuard(state.is_closing_capture.clone());
    if let Ok(mut pending) = state.pending_capture_overlays.lock() {
        pending.take();
    }
    let Some(captures) = state
        .current_captures
        .lock()
        .map_err(|error| error.to_string())?
        .take()
    else {
        return Ok(());
    };
    crate::screen_recording::cancel_recording_preparation(&app, None);
    let source_pid = state
        .screenshot_source_pid
        .lock()
        .ok()
        .and_then(|mut pid| pid.take());

    if let Ok(active) = state.scrolling_capture_session.lock() {
        if let Some(session) = active.as_ref() {
            session.act(crate::scroll_controls::CaptureAction::Cancel);
        }
    }
    log::info!("Closing screenshot session");
    let overlays = active_capture_windows(&app, &captures);
    #[cfg(target_os = "macos")]
    let dismissed = dismiss_macos_capture_windows(&app, overlays, source_pid).await;
    #[cfg(not(target_os = "macos"))]
    let dismissed = {
        let _ = source_pid;
        for window in overlays {
            let _ = window.close();
        }
        Ok(())
    };

    // 清理临时文件
    let file_manager = state.file_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = file_manager.delete_all_temp_files() {
            log::error!("Failed to cleanup temp files: {}", e);
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    dismissed
}

#[tauri::command]
pub async fn save_captured_image(
    state: tauri::State<'_, AppState>,
    base64_data: String,
    format: Option<String>,
    quality: Option<u8>,
) -> Result<String, String> {
    // Read preferences from config if not provided
    let (fmt, qual) = {
        let config = state.config.lock().unwrap();
        (
            format.unwrap_or_else(|| config.screenshot_format.clone()),
            quality.unwrap_or(config.screenshot_quality),
        )
    };

    // 1. Decode base64
    // remove data:image/...;base64, prefix if present
    let base64_clean = base64_data
        .split(",")
        .last()
        .ok_or("Invalid base64 format")?;

    use base64::{engine::general_purpose, Engine as _};
    let data = general_purpose::STANDARD
        .decode(base64_clean)
        .map_err(|e| e.to_string())?;

    // 2. Generate path with correct extension
    let captures_dir = state.storage_paths.captures_dir();
    if !captures_dir.exists() {
        fs::create_dir_all(&captures_dir).map_err(|e| e.to_string())?;
    }

    let ext = match fmt.as_str() {
        "jpeg" | "jpg" => "jpg",
        "webp" => "webp",
        _ => "png",
    };
    let filename = format!(
        "capture_{}.{}",
        Local::now().format("%Y%m%d_%H%M%S_%f"),
        ext
    );
    let path = captures_dir.join(filename);

    // 3. Canvas already encoded the requested format and quality. Preserve those bytes to avoid
    // double JPEG compression and turning a lossy WebP export back into lossless WebP. Keep the
    // conversion fallback for older callers that still send PNG bytes with a different format.
    let input_matches_format = image::guess_format(&data)
        .map(|detected| match fmt.as_str() {
            "jpeg" | "jpg" => detected == image::ImageFormat::Jpeg,
            "webp" => detected == image::ImageFormat::WebP,
            _ => detected == image::ImageFormat::Png,
        })
        .unwrap_or(false);

    if input_matches_format {
        state.file_manager.save_screenshot(&data, &path)?;
    } else {
        state
            .file_manager
            .save_screenshot_with_format(&data, &path, &fmt, qual)?;
    }

    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn save_captured_image_as(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    base64_data: String,
    format: String,
    quality: u8,
) -> Result<Option<String>, String> {
    let normalized_format = match format.as_str() {
        "jpg" | "jpeg" => "jpeg",
        "webp" => "webp",
        "png" => "png",
        _ => return Err("Unsupported screenshot format.".to_string()),
    };
    if !(1..=100).contains(&quality) {
        return Err("Screenshot quality must be between 1 and 100.".to_string());
    }

    let extension = if normalized_format == "jpeg" {
        "jpg"
    } else {
        normalized_format
    };
    let suggested_name = format!(
        "screenshot-{}.{}",
        Local::now().format("%Y%m%d-%H%M%S"),
        extension
    );
    let description = match normalized_format {
        "jpeg" => "JPEG image",
        "webp" => "WebP image",
        _ => "PNG image",
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (&suggested_name, description);
        return Err("Native Save As is not supported on this platform yet.".to_string());
    }

    let screenshot_windows = visible_capture_windows(&app);
    for screenshot_window in &screenshot_windows {
        if let Err(error) = screenshot_window.hide() {
            for hidden_window in &screenshot_windows {
                let _ = hidden_window.show();
            }
            return Err(error.to_string());
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let selected = rfd::AsyncFileDialog::new()
        .set_title("Save Screenshot")
        .set_file_name(&suggested_name)
        .add_filter(description, &[extension])
        .save_file()
        .await;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let selected: Option<std::path::PathBuf> = None;
    for screenshot_window in &screenshot_windows {
        let _ = screenshot_window.show();
    }
    let _ = window.set_focus();
    let Some(selected) = selected else {
        return Ok(None);
    };

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let mut path = selected.path().to_path_buf();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut path = selected;
    if path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| !value.eq_ignore_ascii_case(extension))
        .unwrap_or(true)
    {
        path.set_extension(extension);
    }

    let base64_clean = base64_data
        .split(',')
        .next_back()
        .ok_or("Invalid base64 format")?;
    use base64::{engine::general_purpose, Engine as _};
    let data = general_purpose::STANDARD
        .decode(base64_clean)
        .map_err(|error| error.to_string())?;

    let input_matches_format = image::guess_format(&data)
        .map(|detected| match normalized_format {
            "jpeg" => detected == image::ImageFormat::Jpeg,
            "webp" => detected == image::ImageFormat::WebP,
            _ => detected == image::ImageFormat::Png,
        })
        .unwrap_or(false);

    if input_matches_format {
        state.file_manager.save_screenshot(&data, &path)?;
    } else {
        state
            .file_manager
            .save_screenshot_with_format(&data, &path, normalized_format, quality)?;
    }

    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn get_history(
    state: tauri::State<AppState>,
    page: usize,
    page_size: usize,
    query: Option<String>,
    search_regex: Option<bool>,
    search_case_sensitive: Option<bool>,
    collection_scope: Option<String>,
    collection_id: Option<i64>,
    active_filter: Option<String>,
    source_app: Option<String>,
    time_range: Option<String>,
    sort_mode: Option<String>,
) -> Vec<ClipboardItem> {
    log::info!(
        "get_history query: {:?}, regex: {:?}, case: {:?}, filter: {:?}, source_app: {:?}, time_range: {:?}, sort: {:?}",
        query,
        search_regex,
        search_case_sensitive,
        active_filter,
        source_app,
        time_range,
        sort_mode
    );
    state
        .db
        .get_history(
            page,
            page_size,
            query,
            search_regex.unwrap_or(false),
            search_case_sensitive.unwrap_or(false),
            collection_scope,
            collection_id,
            active_filter,
            source_app,
            time_range,
            sort_mode,
        )
        .unwrap_or_default()
}

#[tauri::command]
pub fn set_clipboard_item(
    app: tauri::AppHandle,
    content: String,
    kind: String,
    id: Option<i64>,
    html_content: Option<String>,
    screenshot_id: Option<i64>,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    // Mark this content as set by the app to avoid duplication in monitor
    // Do this BEFORE writing to clipboard to avoid race condition
    if let Ok(mut last_change) = state.last_app_change.lock() {
        *last_change = Some(content.clone());
    }

    let data_type = classify_content(&content);

    let item = ClipboardItem {
        id,
        content: content.clone(),
        kind: kind.clone(),
        timestamp: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        is_sensitive: false, // Manually added items are assumed not sensitive
        is_pinned: false,
        source_app: None,
        data_type,
        collection_id: None,
        note: None,
        html_content: html_content.clone(),
        is_snippet: false,
        screenshot_id,
    };

    // Write to clipboard
    if let Err(e) = write_to_clipboard(&app, &item) {
        log::error!("Failed to write to clipboard: {}", e);
        return Err(e);
    }

    // Update DB
    let item_to_emit: Option<ClipboardItem> = if let Some(existing_id) = id {
        if let Err(e) = state.db.update_timestamp(existing_id) {
            log::error!("Failed to update timestamp: {}", e);
            return Err(e.to_string());
        }
        // Get the updated item to emit
        state.db.get_item_by_id(existing_id).unwrap_or(None)
    } else {
        let max_size = state.config.lock().unwrap().max_history_size;
        match state.db.insert_item(&item, max_size) {
            Ok((new_item, pruned_items)) => {
                // Delete pruned images
                for pruned in pruned_items {
                    if pruned.kind == "image" {
                        let path = std::path::Path::new(&pruned.content);
                        if path.exists() {
                            if let Err(e) = fs::remove_file(path) {
                                log::error!("Failed to delete pruned image file: {}", e);
                            } else {
                                log::info!("Deleted pruned image file: {:?}", path);
                            }
                        }
                    }
                }
                new_item
            }
            Err(e) => {
                log::error!("Failed to insert item into DB: {}", e);
                return Err(e.to_string());
            }
        }
    };

    // Emit clipboard-update event to notify frontend
    if let Err(e) = app.emit("clipboard-update", item_to_emit) {
        log::error!("Failed to emit clipboard-update event: {}", e);
    }

    // Update Tray
    let history = state
        .db
        .get_history(
            1, 20, None, false, false, None, None, None, None, None, None,
        )
        .unwrap_or_default();
    if let Err(e) = update_tray_menu(&app, &history) {
        log::error!("Failed to update tray menu: {}", e);
    }

    log::info!("Clipboard item set successfully");
    Ok(())
}

/// Add an item to history without writing to clipboard (e.g., file-only screenshot save)
#[tauri::command]
pub fn create_clipboard_snippet(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    content: String,
    note: Option<String>,
) -> Result<i64, String> {
    if content.trim().is_empty() {
        return Err("Snippet content cannot be empty".into());
    }

    let item = ClipboardItem {
        id: None,
        data_type: classify_content(&content),
        content,
        kind: "text".into(),
        timestamp: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        is_sensitive: false,
        is_pinned: false,
        source_app: None,
        collection_id: None,
        note: note
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty()),
        html_content: None,
        is_snippet: true,
        screenshot_id: None,
    };
    let max_size = state.config.lock().unwrap().max_history_size;
    let (saved, pruned) = state
        .db
        .insert_item(&item, max_size)
        .map_err(|error| error.to_string())?;
    for item in pruned {
        if item.kind == "image" {
            let _ = fs::remove_file(item.content);
        }
    }
    let saved = saved.ok_or("Snippet could not be saved")?;
    let id = saved.id.ok_or("Snippet has no ID")?;
    if let Err(error) = app.emit("clipboard-update", Some(saved)) {
        log::error!("Failed to emit clipboard update after creating a snippet: {error}");
    }
    Ok(id)
}

#[tauri::command]
pub fn add_to_history(
    app: tauri::AppHandle,
    content: String,
    kind: String,
    state: tauri::State<AppState>,
) -> Result<i64, String> {
    let data_type = classify_content(&content);
    let item = ClipboardItem {
        id: None,
        content,
        kind,
        timestamp: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        is_sensitive: false,
        is_pinned: false,
        source_app: None,
        data_type,
        collection_id: None,
        note: None,
        html_content: None,
        is_snippet: false,
        screenshot_id: None,
    };

    let max_size = state.config.lock().unwrap().max_history_size;
    match state.db.insert_item(&item, max_size) {
        Ok((_new_item, _pruned)) => {
            // Update Tray
            let history = state
                .db
                .get_history(
                    1, 20, None, false, false, None, None, None, None, None, None,
                )
                .unwrap_or_default();
            if let Err(e) = update_tray_menu(&app, &history) {
                log::error!("Failed to update tray menu: {}", e);
            }
            // Return the ID of the inserted item
            let items = state
                .db
                .get_history(1, 1, None, false, false, None, None, None, None, None, None)
                .unwrap_or_default();
            Ok(items.first().and_then(|i| i.id).unwrap_or(0))
        }
        Err(e) => {
            log::error!("Failed to insert item into DB: {}", e);
            Err(e.to_string())
        }
    }
}

#[tauri::command]
pub fn delete_item(
    app: tauri::AppHandle,
    id: i64,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    match state.db.delete_item(id) {
        Ok(Some(item)) => {
            if item.kind == "image" {
                let path = std::path::Path::new(&item.content);
                if path.exists() {
                    if let Err(e) = fs::remove_file(path) {
                        log::error!("Failed to delete image file: {}", e);
                    } else {
                        log::info!("Deleted image file: {:?}", path);
                    }
                }
            }
        }
        Ok(None) => {
            log::warn!("Item with id {} not found", id);
        }
        Err(e) => {
            log::error!("Failed to delete item from DB: {}", e);
            return Err(e.to_string());
        }
    }

    // Update Tray
    let history = state
        .db
        .get_history(
            1, 20, None, false, false, None, None, None, None, None, None,
        )
        .unwrap_or_default();
    if let Err(e) = update_tray_menu(&app, &history) {
        log::error!("Failed to update tray menu after delete: {}", e);
    }
    log::info!("Deleted item with id {}", id);
    Ok(())
}

#[tauri::command]
pub fn toggle_sensitive(state: tauri::State<AppState>, id: i64) -> Result<bool, String> {
    match state.db.toggle_sensitive(id) {
        Ok(new_state) => {
            log::info!("Toggled sensitive state for item {} to {}", id, new_state);
            Ok(new_state)
        }
        Err(e) => {
            log::error!("Failed to toggle sensitive state: {}", e);
            Err(e.to_string())
        }
    }
}

#[tauri::command]
pub fn toggle_pin(state: tauri::State<AppState>, id: i64) -> Result<bool, String> {
    match state.db.toggle_pin(id) {
        Ok(new_state) => {
            log::info!("Toggled pin state for item {} to {}", id, new_state);
            Ok(new_state)
        }
        Err(e) => {
            log::error!("Failed to toggle pin state: {}", e);
            Err(e.to_string())
        }
    }
}

#[tauri::command]
pub fn toggle_snippet(state: tauri::State<AppState>, id: i64) -> Result<bool, String> {
    match state.db.toggle_snippet(id) {
        Ok(new_state) => {
            log::info!("Toggled snippet state for item {} to {}", id, new_state);
            Ok(new_state)
        }
        Err(e) => {
            log::error!("Failed to toggle snippet state: {}", e);
            Err(e.to_string())
        }
    }
}

#[tauri::command]
pub fn update_clipboard_item_content(
    state: tauri::State<AppState>,
    id: i64,
    content: String,
    data_type: String,
    note: Option<String>,
    html_content: Option<String>,
) -> Result<(), String> {
    match state
        .db
        .update_content(id, content, data_type, note, html_content)
    {
        Ok(_) => {
            log::info!("Updated item content for id {}", id);
            Ok(())
        }
        Err(e) => {
            log::error!("Failed to update item content: {}", e);
            Err(e.to_string())
        }
    }
}

fn remove_deleted_from_paste_stack(pending: &mut Vec<ClipboardItem>, deleted: &[ClipboardItem]) {
    let deleted_ids = deleted
        .iter()
        .filter_map(|item| item.id)
        .collect::<HashSet<_>>();
    pending.retain(|item| !item.id.is_some_and(|id| deleted_ids.contains(&id)));
}

#[tauri::command]
pub fn clear_history(app: tauri::AppHandle, state: tauri::State<AppState>) -> Result<(), String> {
    let (clear_pinned, clear_collected) = {
        let config = state.config.lock().unwrap();
        (
            config.clear_pinned_on_clear,
            config.clear_collected_on_clear,
        )
    };

    match state.db.clear_history(clear_pinned, clear_collected) {
        Ok(items) => {
            if let Ok(mut pending) = state.paste_stack.lock() {
                remove_deleted_from_paste_stack(&mut pending, &items);
            }
            for item in items {
                if item.kind == "image" {
                    let path = std::path::Path::new(&item.content);
                    if path.exists() {
                        if let Err(e) = fs::remove_file(path) {
                            log::error!("Failed to delete image file: {}", e);
                        }
                    }
                }
            }
        }
        Err(e) => {
            log::error!("Failed to clear history: {}", e);
            return Err(e.to_string());
        }
    }

    if let Err(error) = app.emit("clipboard-history-cleared", ()) {
        log::error!("Failed to notify clipboard windows after clearing history: {error}");
    }
    let _ = update_tray_menu(&app, &[]);
    Ok(())
}

#[cfg(test)]
mod clipboard_clear_tests {
    use super::*;

    #[test]
    fn clear_removes_deleted_records_from_the_pending_paste_stack() {
        let item = |id| -> ClipboardItem {
            serde_json::from_value(serde_json::json!({
                "id": id, "kind": "text", "content": "fixture", "timestamp": ""
            }))
            .unwrap()
        };
        let mut pending = vec![item(1), item(3), item(2)];
        remove_deleted_from_paste_stack(&mut pending, &[item(1), item(2)]);
        assert_eq!(
            pending.iter().map(|item| item.id).collect::<Vec<_>>(),
            [Some(3)]
        );
    }
}

// ---- Rule Engine Commands ----

#[tauri::command]
pub fn get_rules(state: tauri::State<AppState>) -> Vec<Rule> {
    state.rules_engine.get_rules()
}

#[tauri::command]
pub fn add_rule(state: tauri::State<AppState>, rule: Rule) -> Result<(), String> {
    state.rules_engine.add_rule(&rule)
}

#[tauri::command]
pub fn update_rule(state: tauri::State<AppState>, rule: Rule) -> Result<(), String> {
    state.rules_engine.update_rule(&rule)
}

#[tauri::command]
pub fn delete_rule(state: tauri::State<AppState>, id: String) -> Result<(), String> {
    state.rules_engine.delete_rule(&id)
}

#[tauri::command]
pub fn get_config(state: tauri::State<AppState>) -> AppConfig {
    let config = state.config.lock().unwrap();
    config.clone()
}

#[tauri::command]
pub fn save_config(
    app: tauri::AppHandle,
    shortcut: String,
    max_history_size: usize,
    knowledge_trash_retention_days: Option<u16>,
    language: String,
    theme: String,
    compact_mode: bool,
    clear_pinned_on_clear: bool,
    clear_collected_on_clear: bool,
    screenshot_shortcut: String,
    screenshot_format: String,
    screenshot_quality: u8,
    screenshot_save_action: String,
    anthropic_api_key: Option<String>,
    ai_model: Option<String>,
    provider: Option<String>,
    api_base_url: Option<String>,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    let (old_shortcut, old_screenshot_shortcut, old_retention_days) = {
        let config = state.config.lock().unwrap();
        (
            config.shortcut.clone(),
            config.screenshot_shortcut.clone(),
            config.knowledge_trash_retention_days,
        )
    };
    let knowledge_trash_retention_days =
        knowledge_trash_retention_days.unwrap_or(old_retention_days);
    if !AppConfig::valid_knowledge_trash_retention_days(knowledge_trash_retention_days) {
        return Err("Knowledge trash retention must be between 1 and 365 days.".to_string());
    }

    // Conflict check: popup and screenshot shortcuts must not be the same
    if !screenshot_shortcut.is_empty() && shortcut == screenshot_shortcut {
        return Err("Popup shortcut and screenshot shortcut cannot be the same.".to_string());
    }
    if !matches!(screenshot_format.as_str(), "png" | "jpeg" | "webp") {
        return Err("Unsupported screenshot format.".to_string());
    }
    if !(1..=100).contains(&screenshot_quality) {
        return Err("Screenshot quality must be between 1 and 100.".to_string());
    }
    if !matches!(
        screenshot_save_action.as_str(),
        "clipboard" | "file" | "both"
    ) {
        return Err("Unsupported screenshot save action.".to_string());
    }

    let new_config = AppConfig {
        shortcut: shortcut.clone(),
        max_history_size,
        knowledge_trash_retention_days,
        language: language.clone(),
        theme: theme.clone(),
        compact_mode,
        clear_pinned_on_clear,
        clear_collected_on_clear,
        screenshot_shortcut: screenshot_shortcut.clone(),
        screenshot_format: screenshot_format.clone(),
        screenshot_quality,
        screenshot_save_action: screenshot_save_action.clone(),
        anthropic_api_key: anthropic_api_key.unwrap_or_default(),
        ai_model: ai_model.unwrap_or_else(|| "claude-opus-4-5".to_string()),
        provider: provider.unwrap_or_else(|| "anthropic".to_string()),
        api_base_url: api_base_url.unwrap_or_default(),
    };

    // Save to database
    if let Err(e) = new_config.save_to_db(&state.db) {
        log::error!("Failed to save config to database: {}", e);
        return Err(e);
    }

    // Update state
    {
        let mut config = state.config.lock().unwrap();
        *config = new_config;
    }

    // Update shortcut if changed
    if shortcut != old_shortcut {
        let shortcut_manager = app.global_shortcut();
        let _ = shortcut_manager.unregister(old_shortcut.as_str());
        if let Err(e) = shortcut_manager.register(shortcut.as_str()) {
            log::error!("Failed to register new shortcut: {}", e);
        }
    }

    // Update screenshot shortcut if changed
    if screenshot_shortcut != old_screenshot_shortcut {
        let shortcut_manager = app.global_shortcut();
        if !old_screenshot_shortcut.is_empty() {
            let _ = shortcut_manager.unregister(old_screenshot_shortcut.as_str());
        }
        if !screenshot_shortcut.is_empty() {
            if let Err(e) = register_screenshot_shortcut(&app, screenshot_shortcut.as_str()) {
                log::error!("Failed to register screenshot shortcut: {}", e);
            }
        }
    }

    // Emit event
    let _ = app.emit("config-updated", ());

    Ok(())
}

#[tauri::command]
pub fn set_paused(app: tauri::AppHandle, paused: bool, state: tauri::State<AppState>) {
    let mut is_paused = state.is_paused.lock().unwrap();
    *is_paused = paused;
    let _ = app.emit("pause-state-changed", paused);
    let _ = update_pause_menu_item(&app, paused);
}

#[tauri::command]
pub fn get_paused(state: tauri::State<AppState>) -> bool {
    let is_paused = state.is_paused.lock().unwrap();
    *is_paused
}

#[tauri::command]
pub fn get_item_content(state: tauri::State<AppState>, id: i64) -> Result<String, String> {
    state.db.get_item_content(id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_item_by_id(
    state: tauri::State<AppState>,
    id: i64,
) -> Result<Option<ClipboardItem>, String> {
    state.db.get_item_by_id(id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_collection(
    state: tauri::State<AppState>,
    name: String,
) -> Result<Collection, String> {
    state.db.create_collection(name).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_collections(state: tauri::State<AppState>) -> Result<Vec<Collection>, String> {
    state.db.get_collections().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_collection(state: tauri::State<AppState>, id: i64) -> Result<(), String> {
    state.db.delete_collection(id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_collection(
    state: tauri::State<AppState>,
    id: i64,
    name: String,
    icon: Option<String>,
    color: Option<String>,
) -> Result<(), String> {
    state
        .db
        .update_collection(id, name, icon, color)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_item_collection(
    state: tauri::State<AppState>,
    item_id: i64,
    collection_id: Option<i64>,
) -> Result<(), String> {
    state
        .db
        .set_item_collection(item_id, collection_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_knowledge_group(
    state: tauri::State<AppState>,
    name: String,
    icon: Option<String>,
    color: Option<String>,
) -> Result<KnowledgeGroup, String> {
    state
        .db
        .create_knowledge_group(name, icon, color)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_knowledge_groups(state: tauri::State<AppState>) -> Result<Vec<KnowledgeGroup>, String> {
    state.db.get_knowledge_groups().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_knowledge_group(
    state: tauri::State<AppState>,
    id: i64,
    name: String,
    icon: Option<String>,
    color: Option<String>,
) -> Result<(), String> {
    state
        .db
        .update_knowledge_group(id, name, icon, color)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_knowledge_group(state: tauri::State<AppState>, id: i64) -> Result<(), String> {
    state
        .db
        .delete_knowledge_group(id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_knowledge_item(
    state: tauri::State<AppState>,
    title: String,
    summary: Option<String>,
    content: Option<String>,
    knowledge_group_id: Option<i64>,
    source_kind: Option<String>,
    status: Option<String>,
    tags: Option<Vec<String>>,
    source_clipboard_id: Option<i64>,
) -> Result<KnowledgeItem, String> {
    state
        .db
        .create_knowledge_item(
            title,
            summary.unwrap_or_default(),
            content.unwrap_or_default(),
            knowledge_group_id,
            source_kind.unwrap_or_else(|| "manual".to_string()),
            status,
            tags.unwrap_or_default(),
            source_clipboard_id,
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_knowledge_entries(
    state: tauri::State<AppState>,
) -> Result<Vec<crate::models::KnowledgeEntry>, String> {
    state.db.list_knowledge_entries().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_knowledge_groups_page(
    state: tauri::State<AppState>,
    offset: u32,
    limit: u32,
) -> Result<crate::models::KnowledgePageResult<KnowledgeGroup>, String> {
    state
        .db
        .list_knowledge_groups_page(offset, limit)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_knowledge_entries_page(
    state: tauri::State<AppState>,
    group_id: i64,
    offset: u32,
    limit: u32,
) -> Result<crate::models::KnowledgePageResult<crate::models::KnowledgeEntry>, String> {
    state
        .db
        .list_knowledge_entries_page(group_id, offset, limit)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn search_knowledge_sidebar(
    state: tauri::State<'_, AppState>,
    query: String,
    offset: u32,
    limit: u32,
) -> Result<crate::models::KnowledgePageResult<crate::models::KnowledgeSidebarSearchHit>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || db.search_knowledge_sidebar(&query, offset, limit))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_knowledge_tags(state: tauri::State<AppState>) -> Result<Vec<String>, String> {
    state
        .db
        .list_knowledge_tags()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_knowledge_trash(
    state: tauri::State<AppState>,
) -> Result<Vec<crate::models::KnowledgeTrashEntry>, String> {
    state.db.list_knowledge_trash().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_knowledge_trash(
    state: tauri::State<AppState>,
    ids: Vec<i64>,
) -> Result<Vec<i64>, String> {
    state
        .db
        .clear_knowledge_trash(&ids)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_knowledge_items(
    state: tauri::State<AppState>,
    query: Option<String>,
    knowledge_group_id: Option<i64>,
    include_ungrouped: Option<bool>,
) -> Result<Vec<KnowledgeItem>, String> {
    state
        .db
        .list_knowledge_items(
            query,
            knowledge_group_id,
            include_ungrouped.unwrap_or(false),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_knowledge_item(
    state: tauri::State<AppState>,
    id: i64,
) -> Result<Option<KnowledgeItem>, String> {
    state.db.get_knowledge_item(id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_knowledge_item(
    state: tauri::State<AppState>,
    id: i64,
    title: String,
    summary: Option<String>,
    content: Option<String>,
    knowledge_group_id: Option<i64>,
    source_kind: Option<String>,
    status: Option<String>,
    tags: Option<Vec<String>>,
) -> Result<Option<KnowledgeItem>, String> {
    state
        .db
        .update_knowledge_item(
            id,
            title,
            summary.unwrap_or_default(),
            content.unwrap_or_default(),
            knowledge_group_id,
            source_kind.unwrap_or_else(|| "manual".to_string()),
            status.unwrap_or_else(|| "active".to_string()),
            tags.unwrap_or_default(),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rename_knowledge_item(
    state: tauri::State<AppState>,
    id: i64,
    title: String,
) -> Result<Option<crate::models::KnowledgeTitle>, String> {
    state
        .db
        .rename_knowledge_item(id, title)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_knowledge_item_trashed(
    state: tauri::State<AppState>,
    id: i64,
    trashed: bool,
) -> Result<bool, String> {
    // Snapshot the current setting only on deletion, not when purging or restoring.
    let expires_at = trashed.then(|| {
        state
            .config
            .lock()
            .unwrap()
            .knowledge_trash_deadline(chrono::Utc::now())
    });
    state
        .db
        .set_knowledge_item_trashed(id, expires_at)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_knowledge_item(state: tauri::State<AppState>, id: i64) -> Result<(), String> {
    state
        .db
        .delete_knowledge_item(id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn prepare_knowledge_seed_from_history(
    state: tauri::State<AppState>,
    id: i64,
    knowledge_group_id: Option<i64>,
) -> Result<KnowledgeItemSeed, String> {
    let item = state
        .db
        .get_item_by_id(id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "History item not found".to_string())?;

    match item.kind.as_str() {
        "text" => Ok(KnowledgeItemSeed {
            title: "未命名知识".to_string(),
            summary: String::new(),
            content: item.html_content.unwrap_or_else(|| item.content),
            knowledge_group_id,
            source_kind: "history_text".to_string(),
            tags: vec![],
            source_clipboard_id: item.id,
        }),
        "image" => {
            let data_url = image_path_to_data_url(&item.content)?;
            Ok(KnowledgeItemSeed {
                title: "未命名知识".to_string(),
                summary: String::new(),
                content: markdown_image_block(&data_url),
                knowledge_group_id,
                source_kind: "history_screenshot".to_string(),
                tags: vec![],
                source_clipboard_id: item.id,
            })
        }
        "file" => Err("File items are not supported for knowledge conversion".to_string()),
        _ => Err("Unsupported history item type".to_string()),
    }
}

#[tauri::command]
pub fn search_knowledge(
    state: tauri::State<AppState>,
    query: String,
    knowledge_group_id: Option<i64>,
    limit: Option<usize>,
) -> Result<Vec<KnowledgeSearchResult>, String> {
    state
        .db
        .search_knowledge(&query, knowledge_group_id, limit.unwrap_or(20))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_knowledge_backlinks(
    state: tauri::State<AppState>,
    item_id: i64,
) -> Result<Vec<KnowledgeBacklink>, String> {
    state
        .db
        .get_knowledge_backlinks(item_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_history_count(
    state: tauri::State<AppState>,
    query: Option<String>,
    search_regex: Option<bool>,
    search_case_sensitive: Option<bool>,
    collection_scope: Option<String>,
    collection_id: Option<i64>,
    active_filter: Option<String>,
    source_app: Option<String>,
    time_range: Option<String>,
) -> usize {
    state
        .db
        .count_history_filtered(
            query,
            search_regex.unwrap_or(false),
            search_case_sensitive.unwrap_or(false),
            collection_scope,
            collection_id,
            active_filter,
            source_app,
            time_range,
        )
        .unwrap_or(0)
}

#[tauri::command]
pub fn set_paste_stack(
    state: tauri::State<AppState>,
    items: Vec<ClipboardItem>,
) -> Result<(), String> {
    let mut stack = state.paste_stack.lock().map_err(|e| e.to_string())?;
    *stack = items;
    Ok(())
}

#[tauri::command]
pub async fn ocr_image(image_path: String) -> Result<String, String> {
    log::info!("Starting OCR for image: {}", image_path);
    let temp_file = if image_path.starts_with("data:image/") {
        Some(decode_data_url_to_temp_file(&image_path)?)
    } else {
        None
    };
    let resolved_path = temp_file
        .as_ref()
        .map(|temp| temp.path().to_string_lossy().to_string())
        .unwrap_or(image_path);

    match recognize_text(&resolved_path).await {
        Ok(text) => {
            log::info!("OCR successful, text length: {}", text.len());
            Ok(text)
        }
        Err(e) => {
            log::error!("OCR failed: {}", e);
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn run_knowledge_ai(
    provider: String,
    action: String,
    prompt: Option<String>,
    title: String,
    summary: Option<String>,
    content: String,
) -> Result<String, String> {
    let full_prompt = build_knowledge_ai_prompt(&action, prompt, title, summary, content);

    tauri::async_runtime::spawn_blocking(move || {
        let output = match provider.as_str() {
            "claude" => Command::new("claude").args(["-p", &full_prompt]).output(),
            "codex" => Command::new("codex").args(["exec", &full_prompt]).output(),
            _ => return Err(format!("Unsupported AI provider: {}", provider)),
        }
        .map_err(|e| format!("Failed to run {}: {}", provider, e))?;

        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if stdout.is_empty() {
                Err(format!("{} returned empty output", provider))
            } else {
                Ok(stdout)
            }
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(if stderr.is_empty() {
                format!("{} exited with status {}", provider, output.status)
            } else {
                stderr
            })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

// ==================== 文件管理命令 ====================

/// 检查屏幕录制权限（macOS）
#[tauri::command]
pub fn check_screen_recording_permission() -> bool {
    crate::screenshot::check_screen_recording_permission()
}

/// 清理所有临时文件
#[tauri::command]
pub async fn cleanup_temp_files(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let file_manager = state.file_manager.clone();
    tauri::async_runtime::spawn_blocking(move || file_manager.delete_all_temp_files())
        .await
        .map_err(|e| e.to_string())?
}

/// 清理过期的临时文件（超过 24 小时）
#[tauri::command]
pub async fn cleanup_expired_temp_files(
    state: tauri::State<'_, AppState>,
) -> Result<usize, String> {
    let file_manager = state.file_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        file_manager.cleanup_expired_files(std::time::Duration::from_secs(24 * 3600))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 获取临时文件数量
#[tauri::command]
pub fn get_temp_file_count(state: tauri::State<AppState>) -> usize {
    state.file_manager.get_temp_file_count()
}

/// 获取临时目录路径
#[tauri::command]
pub fn get_temp_directory(state: tauri::State<AppState>) -> String {
    state
        .file_manager
        .get_temp_dir()
        .to_string_lossy()
        .to_string()
}

/// 下载并安装更新（用户确认后调用）
#[tauri::command]
pub async fn download_and_install_update(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;

    log::info!("User confirmed to download and install update...");

    let updater = app.updater().map_err(|e| e.to_string())?;

    // 重新检查获取更新信息
    let update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("No update available")?;

    log::info!("Downloading update: {}", update.version);

    // Track last reported percent to avoid excessive logging
    let mut last_percent: u32 = 0;

    // 下载并安装，带进度通知
    update
        .download_and_install(
            |downloaded, total| {
                let percent = total
                    .map(|t| {
                        if t > 0 {
                            (downloaded as f64 / t as f64 * 100.0) as u32
                        } else {
                            // If total is unknown, show downloaded bytes in MB
                            0
                        }
                    })
                    .unwrap_or(0);

                // Only log when percent changes by at least 5%
                if percent >= last_percent + 5 || percent == 100 {
                    log::info!("Download progress: {}%", percent);
                    last_percent = percent;
                }

                let _ = app.emit(
                    "update-progress",
                    serde_json::json!({
                        "percent": percent,
                        "downloaded": downloaded,
                        "total": total
                    }),
                );
            },
            || {
                log::info!("Update downloaded, installing...");
                let _ = app.emit("update-installing", ());
            },
        )
        .await
        .map_err(|e| {
            log::error!("Failed to install update: {}", e);
            let _ = app.emit("update-error", e.to_string());
            e.to_string()
        })?;

    log::info!("Update installed successfully");
    let _ = app.emit("update-installed", ());
    Ok(())
}

#[tauri::command]
pub fn restart_app(app: tauri::AppHandle) {
    log::info!("User requested app restart...");
    app.restart();
}

#[tauri::command]
pub fn set_recording_shortcut(
    state: tauri::State<AppState>,
    is_recording: bool,
) -> Result<(), String> {
    if let Ok(mut recording) = state.is_recording_shortcut.lock() {
        *recording = is_recording;
        log::info!("Recording shortcut mode: {}", is_recording);
    }
    Ok(())
}

#[tauri::command]
pub fn set_recording_screenshot_shortcut(
    state: tauri::State<AppState>,
    is_recording: bool,
) -> Result<(), String> {
    if let Ok(mut recording) = state.is_recording_screenshot_shortcut.lock() {
        *recording = is_recording;
        log::info!("Recording screenshot shortcut mode: {}", is_recording);
    }
    Ok(())
}

#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// ---------------------------------------------------------------------------
/// Stream a conversation from Clipo’s bundled OpenCode process.
#[tauri::command]
pub async fn stream_agent_chat(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    control: tauri::State<'_, crate::opencode_chat::ChatControl>,
    request: crate::opencode_chat::AgentStreamRequest,
) -> Result<(), String> {
    crate::opencode_chat::stream(window, state, control, request).await
}

#[tauri::command]
pub fn cancel_agent_chat(
    window: tauri::Window,
    control: tauri::State<'_, crate::opencode_chat::ChatControl>,
) {
    crate::opencode_chat::cancel(&window, &control);
}

/// Save raw image bytes from the editor (e.g. pasted image) to
/// `~/.clipboard-manager/images/` and return the absolute file path.
/// The caller should use Tauri's `convertFileSrc()` to get a displayable URL.
#[tauri::command]
pub fn upload_editor_image(data: Vec<u8>, extension: String) -> Result<String, String> {
    use rand::Rng;

    let paths = StoragePaths::new();
    let images_dir = paths.images_dir();
    std::fs::create_dir_all(&images_dir)
        .map_err(|e| format!("Failed to create images dir: {e}"))?;

    // Validate / normalise extension
    let ext = {
        let e = extension.trim_start_matches('.').to_lowercase();
        if ["png", "jpg", "jpeg", "gif", "webp", "bmp"].contains(&e.as_str()) {
            e
        } else {
            "png".to_string()
        }
    };

    // Unique filename: timestamp_ms + random u32
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let rng: u32 = rand::rng().random();
    let filename = format!("editor_{ts}_{rng:08x}.{ext}");
    let file_path = images_dir.join(&filename);

    std::fs::write(&file_path, &data).map_err(|e| format!("Failed to write image file: {e}"))?;

    Ok(file_path.to_string_lossy().to_string())
}
