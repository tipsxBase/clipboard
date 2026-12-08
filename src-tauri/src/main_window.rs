use std::ffi::OsStr;
#[cfg(target_os = "macos")]
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Manager;

// Preserve the arguments already registered by existing login items.
pub const AUTOSTART_ARGS: [&str; 2] = ["--flag1", "--flag2"];

pub fn is_login_launch(args: impl IntoIterator<Item = impl AsRef<OsStr>>) -> bool {
    let mut args = args.into_iter();
    AUTOSTART_ARGS.into_iter().all(|expected| {
        args.next()
            .is_some_and(|arg| arg.as_ref() == OsStr::new(expected))
    }) && args.next().is_none()
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn prepare_native_title_bar(
    config: &mut tauri::utils::config::Config,
    style: tauri::TitleBarStyle,
) {
    if let Some(main) = config
        .app
        .windows
        .iter_mut()
        .find(|window| window.label == "main")
    {
        // Set the native frame before WebView creation. macOS can overlay the
        // controls; Windows retains the system caption and its Snap behavior.
        main.decorations = true;
        main.title_bar_style = style;
        main.hidden_title = style == tauri::TitleBarStyle::Overlay;
        if main.hidden_title {
            // With the native buttons' title-bar geometry, a 21 pt Tao inset puts
            // their center at 23 pt, matching the 46 px macOS control row in CSS.
            main.traffic_light_position =
                Some(tauri::utils::config::LogicalPosition { x: 16.0, y: 21.0 });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::is_login_launch;

    #[test]
    fn only_the_existing_autostart_arguments_hide_the_startup_window() {
        assert!(is_login_launch(["--flag1", "--flag2"]));
        assert!(!is_login_launch(std::iter::empty::<&str>()));
        assert!(!is_login_launch(["--flag1"]));
        assert!(!is_login_launch(["--flag2", "--flag1"]));
        assert!(!is_login_launch(["--flag1", "--flag2", "document.md"]));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn dock_reopen_does_not_raise_main_over_a_quick_popup() {
        use super::should_reopen_main_window;
        assert!(should_reopen_main_window(false, false));
        assert!(!should_reopen_main_window(true, false));
        assert!(!should_reopen_main_window(true, true));
        assert!(!should_reopen_main_window(false, true));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn popup_dismissal_consumes_only_the_immediate_reopen() {
        use super::PopupReopenGuard;
        use std::time::{Duration, Instant};

        let guard = PopupReopenGuard::default();
        let start = Instant::now();
        guard.note_dismissal(start);
        assert!(guard.consume_recent_dismissal(start + Duration::from_millis(75)));
        assert!(!guard.consume_recent_dismissal(start + Duration::from_millis(150)));

        guard.note_dismissal(start);
        assert!(!guard.consume_recent_dismissal(start + Duration::from_secs(2)));
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn native_title_bar_is_only_enabled_for_the_main_window() {
        use super::prepare_native_title_bar;
        use tauri::utils::config::{Config, WindowConfig};
        use tauri::TitleBarStyle;

        let mut config = Config::default();
        config.app.windows = ["main", "popup", "screenshot_0"]
            .map(|label| WindowConfig {
                label: label.into(),
                decorations: false,
                ..Default::default()
            })
            .to_vec();

        let mut windows_config = config.clone();
        prepare_native_title_bar(&mut config, TitleBarStyle::Overlay);

        let main = &config.app.windows[0];
        assert!(main.decorations);
        assert!(main.hidden_title);
        assert_eq!(main.title_bar_style, TitleBarStyle::Overlay);
        let inset = main
            .traffic_light_position
            .as_ref()
            .expect("aligned caption inset");
        assert_eq!((inset.x, inset.y), (16.0, 21.0));
        assert!(config.app.windows[1..]
            .iter()
            .all(|window| !window.decorations && !window.hidden_title));

        prepare_native_title_bar(&mut windows_config, TitleBarStyle::Visible);
        let main = &windows_config.app.windows[0];
        assert!(main.decorations);
        assert!(!main.hidden_title);
        assert_eq!(main.title_bar_style, TitleBarStyle::Visible);
        assert!(main.traffic_light_position.is_none());
        assert!(windows_config.app.windows[1..]
            .iter()
            .all(|window| !window.decorations && !window.hidden_title));
    }
}
#[cfg(target_os = "macos")]
pub(super) fn should_reopen_main_window(has_visible_windows: bool, popup_visible: bool) -> bool {
    !has_visible_windows && !popup_visible
}

/// AppKit can send a reopen after the last visible window (the quick popup)
/// has already been hidden. Suppress only the first reopen caused by that dismissal.
#[cfg(target_os = "macos")]
#[derive(Default)]
pub(super) struct PopupReopenGuard(Mutex<Option<Instant>>);

#[cfg(target_os = "macos")]
impl PopupReopenGuard {
    pub(super) fn note_dismissal(&self, now: Instant) {
        if let Ok(mut dismissal) = self.0.lock() {
            *dismissal = Some(now);
        }
    }

    pub(super) fn consume_recent_dismissal(&self, now: Instant) -> bool {
        self.0.lock().is_ok_and(|mut dismissal| {
            dismissal
                .take()
                .is_some_and(|dismissed| now.duration_since(dismissed) < Duration::from_secs(1))
        })
    }
}

pub fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        log::debug!(target: "clipo_window", "show main requested");
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn dismiss_main_window(window: &tauri::Window) {
    #[cfg(target_os = "macos")]
    let _ = window.hide();

    #[cfg(not(target_os = "macos"))]
    if window.minimize().is_err() {
        let _ = window.hide();
    }
}
