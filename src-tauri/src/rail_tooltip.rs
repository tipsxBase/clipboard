//! One non-interactive tooltip for the main window, above sibling WebViews.
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Hint {
    text: String,
    right: f64,
    center: f64,
    viewport_width: f64,
    viewport_height: f64,
    dark: bool,
}

impl Hint {
    // Convert CSS coordinates into the owning view's coordinates (points on
    // macOS, client pixels on Windows), including WebView zoom and DPI.
    fn anchor(&self, width: f64, height: f64) -> Option<(f64, f64)> {
        if self.text.trim().is_empty()
            || self.text.len() > 1024
            || self.text.chars().any(char::is_control)
            || !(1.0..=65536.0).contains(&self.viewport_width)
            || !(1.0..=65536.0).contains(&self.viewport_height)
            || !(0.0..=128.0).contains(&self.right)
            || !(0.0..=self.viewport_height).contains(&self.center)
            || self.right + 8.0 >= self.viewport_width
        {
            return None;
        }
        Some((
            ((self.right + 8.0) * width / self.viewport_width).round(),
            (self.center * height / self.viewport_height).round(),
        ))
    }
}

fn hide() {
    #[cfg(target_os = "macos")]
    macos::hide();
    #[cfg(target_os = "windows")]
    windows::hide();
}

pub(crate) fn dismiss(window: &tauri::Window) {
    if window.label() == "main" {
        let _ = window.run_on_main_thread(hide);
    }
}

fn render(window: &tauri::Window, hint: Option<Hint>) -> Option<()> {
    hide();
    let Some(hint) = hint else { return Some(()) };
    #[cfg(target_os = "macos")]
    {
        let mtm = objc2::MainThreadMarker::new()?;
        // The main window owns this AppKit object throughout this UI-thread callback.
        let native = unsafe {
            window
                .ns_window()
                .ok()?
                .cast::<objc2_app_kit::NSWindow>()
                .as_ref()?
        };
        macos::show(mtm, native.contentView()?.as_ref(), &hint)
    }
    #[cfg(target_os = "windows")]
    {
        windows::show(
            window.hwnd().ok()?.0 as isize,
            window.scale_factor().ok()?,
            &hint,
        )
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, hint);
        None
    }
}

#[tauri::command]
pub(crate) async fn rail_tooltip(webview: tauri::Webview, hint: Option<Hint>) -> bool {
    if webview.label() != "main" || webview.window().label() != "main" {
        return false;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let window = webview.window();
    if webview
        .run_on_main_thread(move || {
            let _ = tx.send(render(&window, hint).is_some());
        })
        .is_err()
    {
        return false;
    }
    rx.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tooltip_anchor_is_right_aligned_at_different_scales() {
        let mut hint = Hint {
            text: "检查更新".into(),
            right: 42.0,
            center: 574.0,
            viewport_width: 900.0,
            viewport_height: 600.0,
            dark: false,
        };
        assert_eq!(hint.anchor(900.0, 600.0), Some((50.0, 574.0)));
        assert_eq!(hint.anchor(1350.0, 900.0), Some((75.0, 861.0)));
        hint.right = 400.0;
        assert!(hint.anchor(900.0, 600.0).is_none());
        hint.right = 42.0;
        hint.text.push('\0');
        assert!(hint.anchor(900.0, 600.0).is_none());
        hint.text = "x".repeat(1025);
        assert!(hint.anchor(900.0, 600.0).is_none());
    }
}
