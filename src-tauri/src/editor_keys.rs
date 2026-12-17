//! Allow the focused Markdown editor to handle its own history and selection.
//! The native Edit menu otherwise gets the first chance at these key equivalents.
#[cfg(target_os = "macos")]
pub(crate) fn route_to_editor(active: bool) {
    use objc2::{rc::Retained, sel, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSMenuItem};
    use objc2_foundation::NSString;
    use std::cell::RefCell;

    type Binding = (Retained<NSMenuItem>, Retained<NSString>);
    thread_local! {
        static SAVED: RefCell<Vec<Binding>> = const { RefCell::new(Vec::new()) };
    }
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    SAVED.with_borrow_mut(|bindings| {
        if !active {
            for (item, original) in bindings.drain(..) {
                if item.keyEquivalent().is_empty() {
                    item.setKeyEquivalent(&original);
                }
            }
            return;
        }
        if !bindings.is_empty() {
            return;
        }
        let Some(menu) = NSApplication::sharedApplication(mtm).mainMenu() else {
            return;
        };
        for top in menu.itemArray().iter() {
            let Some(submenu) = top.submenu() else {
                continue;
            };
            for item in submenu.itemArray().iter() {
                let Some(action) = item.action() else {
                    continue;
                };
                if ![sel!(undo:), sel!(redo:), sel!(selectAll:)].contains(&action) {
                    continue;
                }
                let original = item.keyEquivalent();
                if !original.is_empty() {
                    item.setKeyEquivalent(&NSString::new());
                    bindings.push((item, original));
                }
            }
        }
    });
}

#[tauri::command]
pub(crate) fn markdown_editor_focus(webview: tauri::Webview, active: bool) {
    if webview.label() != "main" {
        return;
    }
    #[cfg(target_os = "macos")]
    let _ = webview.run_on_main_thread(move || route_to_editor(active));
    #[cfg(not(target_os = "macos"))]
    let _ = active;
}
