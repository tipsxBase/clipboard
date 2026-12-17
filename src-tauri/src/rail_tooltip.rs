//! One non-interactive tooltip for the main window, above sibling WebViews.
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Hint {
    text: String,
    update_phase: Option<crate::updates::Phase>,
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

// Native views are owned and dismissed on the UI thread, including on blur.
thread_local! {
    static UPDATE_HINT: std::cell::Cell<Option<crate::updates::Phase>> = const { std::cell::Cell::new(None) };
}

fn hide() {
    clear_hint(false);
}

fn clear_hint(refresh: bool) {
    let was_update = UPDATE_HINT.take().is_some() && !refresh;
    if was_update {
        crate::updates::record(format_args!("hint.hide.begin"));
    }
    #[cfg(target_os = "macos")]
    macos::hide();
    #[cfg(target_os = "windows")]
    windows::hide();
    if was_update {
        crate::updates::record(format_args!("hint.hide.end"));
    }
}

pub(crate) fn dismiss(window: &tauri::Window) {
    if window.label() == "main" {
        let _ = window.run_on_main_thread(hide);
    }
}

fn render(window: &tauri::Window, hint: Option<Hint>) -> Option<()> {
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
    let phase = hint.as_ref().and_then(|h| h.update_phase);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let window = webview.window();
    if webview
        .run_on_main_thread(move || {
            // Download progress updates the label several times per second.
            let refresh = phase.is_some() && UPDATE_HINT.get() == phase;
            clear_hint(refresh);
            if let Some(phase) = phase.filter(|_| !refresh) {
                crate::updates::record(format_args!("hint.show.begin phase={phase:?}"));
            }
            let shown = render(&window, hint).is_some();
            UPDATE_HINT.set(phase.filter(|_| shown));
            if let Some(phase) = phase.filter(|_| !refresh || !shown) {
                crate::updates::record(format_args!("hint.show.end phase={phase:?} ok={shown}"));
            }
            let _ = tx.send(shown);
        })
        .is_err()
    {
        if phase.is_some() {
            crate::updates::record(format_args!("hint.dispatch.failed"));
        }
        return false;
    }
    rx.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_hint_accepts_only_known_phases_and_allows_ordinary_hints() {
        let mut data = serde_json::json!({
            "text": "Download", "right": 42, "center": 574,
            "viewportWidth": 900, "viewportHeight": 600, "dark": false
        });
        assert!(serde_json::from_value::<Hint>(data.clone())
            .unwrap()
            .update_phase
            .is_none());
        data["updatePhase"] = "downloadFailed".into();
        assert_eq!(
            serde_json::from_value::<Hint>(data.clone())
                .unwrap()
                .update_phase,
            Some(crate::updates::Phase::DownloadFailed)
        );
        data["updatePhase"] = "untrusted".into();
        assert!(serde_json::from_value::<Hint>(data).is_err());
    }

    #[test]
    fn tooltip_anchor_is_right_aligned_at_different_scales() {
        let mut hint = Hint {
            text: "检查更新".into(),
            update_phase: None,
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
