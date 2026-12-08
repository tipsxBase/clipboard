#[cfg(target_os = "macos")]
use std::sync::Mutex;
use tauri::{Manager, WebviewWindow};

#[cfg(target_os = "macos")]
#[cfg(test)]
mod focus_tests {
    use super::{PopupDismissal, PopupFocusSession};

    #[test]
    fn returning_to_another_app_does_not_hide_the_key_popup_early() {
        let mut session = PopupFocusSession::default();
        session.opened(Some(42), 7);

        let PopupDismissal::ReturnFocus { pid, generation } = session.dismiss(true) else {
            panic!("the app that owned focus must get it back before the popup hides");
        };
        assert_eq!(pid, 42);
        assert_eq!(session.dismiss(true), PopupDismissal::AlreadyDismissing);
        assert!(session.awaiting_focus_return(generation));
        session.closed();
        assert!(!session.awaiting_focus_return(generation));
    }

    #[test]
    fn native_clipo_workflow_and_a_reopened_popup_are_not_interrupted() {
        let mut session = PopupFocusSession::default();
        session.opened(Some(42), 7);
        let PopupDismissal::ReturnFocus { generation, .. } = session.dismiss(true) else {
            panic!("expected a focus handoff");
        };
        session.opened(Some(7), 7);
        assert!(!session.awaiting_focus_return(generation));
        assert_eq!(session.dismiss(true), PopupDismissal::Hide);
    }

    #[test]
    fn honors_the_users_focus_choice_and_ignores_a_stale_blur() {
        let mut session = PopupFocusSession::default();
        session.opened(Some(42), 7);
        assert_eq!(session.dismiss(false), PopupDismissal::Hide);

        session.opened(Some(19), 7);
        assert!(!session.blur(true));
        assert!(matches!(
            session.dismiss(true),
            PopupDismissal::ReturnFocus { pid: 19, .. }
        ));
        assert!(session.blur(false));
    }
}

const POPUP_WIDTH: i32 = 420;
const POPUP_HEIGHT: i32 = 460;
const POPUP_OFFSET: i32 = 12;

#[cfg(target_os = "macos")]
#[derive(Debug, PartialEq, Eq)]
enum PopupDismissal {
    Hide,
    ReturnFocus { pid: i32, generation: u64 },
    AlreadyDismissing,
}

#[cfg(target_os = "macos")]
#[derive(Default)]
struct PopupFocusSession {
    generation: u64,
    previous_pid: Option<i32>,
    returning_focus: bool,
}

#[cfg(target_os = "macos")]
impl PopupFocusSession {
    fn opened(&mut self, frontmost_pid: Option<i32>, clipo_pid: i32) {
        self.generation = self.generation.wrapping_add(1);
        self.previous_pid = frontmost_pid.filter(|&pid| pid > 0 && pid != clipo_pid);
        self.returning_focus = false;
    }

    fn dismiss(&mut self, popup_is_key: bool) -> PopupDismissal {
        if !popup_is_key {
            self.closed();
            return PopupDismissal::Hide;
        }
        if self.returning_focus {
            return PopupDismissal::AlreadyDismissing;
        }
        if let Some(pid) = self.previous_pid.take() {
            self.returning_focus = true;
            return PopupDismissal::ReturnFocus {
                pid,
                generation: self.generation,
            };
        }
        PopupDismissal::Hide
    }

    fn closed(&mut self) {
        self.previous_pid = None;
        self.returning_focus = false;
    }

    fn blur(&mut self, popup_is_key: bool) -> bool {
        if popup_is_key {
            return false; // A delayed blur arrived after the popup reopened.
        }
        self.closed();
        true
    }

    fn awaiting_focus_return(&self, generation: u64) -> bool {
        self.returning_focus && self.generation == generation
    }
}

#[cfg(target_os = "macos")]
pub(super) fn install_focus_tracking(app: &tauri::AppHandle) {
    app.manage(Mutex::new(PopupFocusSession::default()));
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
struct PopupPlacement {
    position: tauri::PhysicalPosition<i32>,
    monitor_origin: tauri::PhysicalPosition<i32>,
    monitor_scale: f64,
}

pub fn prepare_popup_window(window: &WebviewWindow) {
    let _ = window.set_size(tauri::LogicalSize::new(
        POPUP_WIDTH as f64,
        POPUP_HEIGHT as f64,
    ));
}

#[cfg(target_os = "macos")]
pub(super) fn request_focus_handoff(pid: i32) -> bool {
    use objc2::{runtime::NSObjectProtocol, sel, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSApplicationActivationOptions, NSRunningApplication};

    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let app = NSApplication::sharedApplication(mtm);
    if !app.isActive() {
        return false; // The user already switched away; don't steal focus back.
    }
    let Some(previous) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else {
        return false;
    };
    if app.respondsToSelector(sel!(yieldActivationToApplication:))
        && previous.respondsToSelector(sel!(activateFromApplication:options:))
    {
        app.yieldActivationToApplication(&previous);
        return previous.activateFromApplication_options(
            &NSRunningApplication::currentApplication(),
            NSApplicationActivationOptions::empty(),
        );
    }
    #[allow(deprecated)]
    previous.activateWithOptions(NSApplicationActivationOptions::ActivateIgnoringOtherApps)
}

#[cfg(target_os = "macos")]
fn dismiss_popup_on_main_thread(window: WebviewWindow) {
    let popup_is_key = window.is_focused().unwrap_or(false);
    let transition = window
        .state::<Mutex<PopupFocusSession>>()
        .lock()
        .map(|mut session| session.dismiss(popup_is_key))
        .unwrap_or(PopupDismissal::Hide);
    if transition == PopupDismissal::AlreadyDismissing {
        return;
    }
    window
        .state::<crate::main_window::PopupReopenGuard>()
        .note_dismissal(std::time::Instant::now());
    log::debug!(target: "clipo_window", "popup dismiss requested");

    if let PopupDismissal::ReturnFocus { pid, generation } = transition {
        if request_focus_handoff(pid) {
            log::debug!(target: "clipo_window", "popup returning focus before hiding");
            // The popup's focus-loss event normally hides it. An app can accept
            // activation but quit before becoming active, so bound the wait.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                let _ = window.clone().run_on_main_thread(move || {
                    let pending = window.state::<Mutex<PopupFocusSession>>().lock().is_ok_and(
                        |mut session| {
                            if !session.awaiting_focus_return(generation) {
                                return false;
                            }
                            session.closed();
                            true
                        },
                    );
                    if pending {
                        log::debug!(target: "clipo_window", "popup focus handoff timed out");
                        let _ = window.hide();
                    }
                });
            });
            return;
        }
    }
    if let Ok(mut session) = window.state::<Mutex<PopupFocusSession>>().lock() {
        session.closed();
    }
    let _ = window.hide();
}

#[cfg(target_os = "macos")]
fn dismiss_popup(window: &WebviewWindow) -> tauri::Result<()> {
    let popup = window.clone();
    window.run_on_main_thread(move || dismiss_popup_on_main_thread(popup))
}

#[cfg(not(target_os = "macos"))]
fn dismiss_popup(window: &WebviewWindow) -> tauri::Result<()> {
    log::debug!(target: "clipo_window", "popup dismiss requested");
    window.hide()
}

pub(super) fn popup_lost_focus(window: &tauri::Window) {
    #[cfg(target_os = "macos")]
    {
        let popup_is_key = window.is_focused().unwrap_or(false);
        let stale = window
            .state::<Mutex<PopupFocusSession>>()
            .lock()
            .is_ok_and(|mut session| !session.blur(popup_is_key));
        if stale {
            return;
        }
    }
    let _ = window.hide();
}

#[tauri::command]
pub fn dismiss_clipboard_popup(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "popup" {
        return Err("Only the clipboard popup can dismiss itself".into());
    }
    dismiss_popup(&window).map_err(|error| error.to_string())
}

pub fn toggle_popup(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("popup") {
        #[cfg(target_os = "macos")]
        {
            let popup = window.clone();
            let _ = window.run_on_main_thread(move || toggle_popup_window(&popup));
        }
        #[cfg(not(target_os = "macos"))]
        toggle_popup_window(&window);
    }
}

fn toggle_popup_window(window: &WebviewWindow) {
    let is_visible = window.is_visible().unwrap_or(false);
    log::debug!(
        target: "clipo_window",
        "popup shortcut: popup_visible={is_visible}, main_visible={}",
        window.get_webview_window("main")
            .is_some_and(|main| main.is_visible().unwrap_or(false))
    );
    if is_visible {
        let _ = dismiss_popup(window);
        return;
    }

    #[cfg(target_os = "macos")]
    if let Ok(mut session) = window.state::<Mutex<PopupFocusSession>>().lock() {
        let previous_pid = objc2_app_kit::NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .map(|app| app.processIdentifier());
        session.opened(previous_pid, std::process::id() as i32);
    }
    show_popup(window);
}

fn show_popup(window: &WebviewWindow) {
    if let Some((mouse_x, mouse_y)) = current_mouse_position() {
        let placement = apply_popup_position(window, mouse_x, mouse_y);
        platform_show_popup(window, mouse_x, mouse_y, placement);
    } else {
        let _ = window.center();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn current_mouse_position() -> Option<(i32, i32)> {
    use mouse_position::mouse_position::Mouse;

    match Mouse::get_mouse_position() {
        Mouse::Position { x, y } => Some((x, y)),
        _ => None,
    }
}

fn apply_popup_position(
    window: &WebviewWindow,
    mouse_x: i32,
    mouse_y: i32,
) -> Option<PopupPlacement> {
    prepare_popup_window(window);

    if let Some(placement) = popup_placement_for_mouse(window, mouse_x, mouse_y) {
        let _ = window.set_position(tauri::Position::Physical(placement.position));
        Some(placement)
    } else {
        let _ = window.center();
        None
    }
}

#[cfg(target_os = "macos")]
fn platform_show_popup(
    window: &WebviewWindow,
    mouse_x: i32,
    mouse_y: i32,
    _placement: Option<PopupPlacement>,
) {
    let _ = window.show();
    let _ = window.set_focus();

    let delayed_window = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(35)).await;
        apply_popup_position(&delayed_window, mouse_x, mouse_y);
    });
}

#[cfg(target_os = "windows")]
fn platform_show_popup(
    window: &WebviewWindow,
    mouse_x: i32,
    mouse_y: i32,
    placement: Option<PopupPlacement>,
) {
    let _ = window.show();
    let _ = window.set_focus();

    if should_reposition_on_windows(window, placement.as_ref()) {
        let delayed_window = window.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(35)).await;
            let _ = apply_popup_position(&delayed_window, mouse_x, mouse_y);
        });
    }
}

#[cfg(target_os = "linux")]
fn platform_show_popup(
    window: &WebviewWindow,
    _mouse_x: i32,
    _mouse_y: i32,
    _placement: Option<PopupPlacement>,
) {
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_show_popup(
    window: &WebviewWindow,
    _mouse_x: i32,
    _mouse_y: i32,
    _placement: Option<PopupPlacement>,
) {
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(target_os = "macos")]
fn popup_placement_for_mouse(
    window: &WebviewWindow,
    mouse_x: i32,
    mouse_y: i32,
) -> Option<PopupPlacement> {
    for monitor in window.available_monitors().ok()? {
        let position = monitor.position();
        let size = monitor.size();
        let scale = monitor.scale_factor();

        let logical_x = position.x as f64 / scale;
        let logical_y = position.y as f64 / scale;
        let logical_w = size.width as f64 / scale;
        let logical_h = size.height as f64 / scale;

        let mouse_x = mouse_x as f64;
        let mouse_y = mouse_y as f64;

        if mouse_x < logical_x
            || mouse_x > logical_x + logical_w
            || mouse_y < logical_y
            || mouse_y > logical_y + logical_h
        {
            continue;
        }

        let popup_w = POPUP_WIDTH as f64;
        let popup_h = POPUP_HEIGHT as f64;
        let offset = POPUP_OFFSET as f64;

        let mut final_x = mouse_x + offset;
        let mut final_y = mouse_y + offset;

        if final_x + popup_w > logical_x + logical_w {
            final_x = mouse_x - popup_w - offset;
        }
        if final_y + popup_h > logical_y + logical_h {
            final_y = mouse_y - popup_h - offset;
        }

        final_x = final_x.max(logical_x).min(logical_x + logical_w - popup_w);
        final_y = final_y.max(logical_y).min(logical_y + logical_h - popup_h);

        return Some(PopupPlacement {
            position: tauri::PhysicalPosition {
                x: (final_x * scale).round() as i32,
                y: (final_y * scale).round() as i32,
            },
            monitor_origin: *position,
            monitor_scale: scale,
        });
    }

    None
}

#[cfg(not(target_os = "macos"))]
fn popup_placement_for_mouse(
    window: &WebviewWindow,
    mouse_x: i32,
    mouse_y: i32,
) -> Option<PopupPlacement> {
    for monitor in window.available_monitors().ok()? {
        let position = monitor.position();
        let size = monitor.size();
        let scale = monitor.scale_factor();
        let popup_w = (POPUP_WIDTH as f64 * scale).round() as i32;
        let popup_h = (POPUP_HEIGHT as f64 * scale).round() as i32;

        if mouse_x < position.x
            || mouse_x > position.x + size.width as i32
            || mouse_y < position.y
            || mouse_y > position.y + size.height as i32
        {
            continue;
        }

        let mut final_x = mouse_x + POPUP_OFFSET;
        let mut final_y = mouse_y + POPUP_OFFSET;

        if final_x + popup_w > position.x + size.width as i32 {
            final_x = mouse_x - popup_w - POPUP_OFFSET;
        }
        if final_y + popup_h > position.y + size.height as i32 {
            final_y = mouse_y - popup_h - POPUP_OFFSET;
        }

        final_x = final_x
            .max(position.x)
            .min(position.x + size.width as i32 - popup_w);
        final_y = final_y
            .max(position.y)
            .min(position.y + size.height as i32 - popup_h);

        return Some(PopupPlacement {
            position: tauri::PhysicalPosition {
                x: final_x,
                y: final_y,
            },
            monitor_origin: *position,
            monitor_scale: scale,
        });
    }

    None
}

#[cfg(target_os = "windows")]
fn should_reposition_on_windows(
    window: &WebviewWindow,
    placement: Option<&PopupPlacement>,
) -> bool {
    let Some(placement) = placement else {
        return false;
    };

    let Ok(current_monitor) = window.current_monitor() else {
        return false;
    };
    let Some(current_monitor) = current_monitor else {
        return false;
    };

    let current_origin = current_monitor.position();
    let current_scale = current_monitor.scale_factor();

    let scale_changed = (current_scale - placement.monitor_scale).abs() > f64::EPSILON;
    let monitor_changed = *current_origin != placement.monitor_origin;

    monitor_changed && scale_changed
}
