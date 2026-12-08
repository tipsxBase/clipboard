mod scroll_input;
pub use scroll_input::{ScrollWheelGuard, ScrollWheelRegion};

use crate::models::CaptureWindow;

#[derive(Clone, Copy)]
pub struct ScrollTarget {
    pub process_id: u64,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub window_id: Option<usize>,
    pub pointer: (f64, f64),
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl ScrollTarget {
    fn matches_window(&self, process_id: u64, window_id: usize) -> bool {
        self.process_id == process_id && self.window_id.is_none_or(|expected| expected == window_id)
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn scrolling_foreground_allowed(foreground: Option<u64>, source: u64, clipo: u64) -> bool {
    foreground.is_some_and(|pid| pid == source || pid == clipo)
}

#[cfg(any(target_os = "windows", test))]
fn windows_wheel_coordinates(x: i32, y: i32) -> Option<isize> {
    let x = u32::from(i16::try_from(x).ok()? as u16);
    let y = u32::from(i16::try_from(y).ok()? as u16);
    Some((x | y << 16) as i32 as isize)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{CaptureWindow, ScrollTarget};
    use core_foundation::{
        base::{CFGetTypeID, CFTypeID, TCFType, ToVoid},
        boolean::CFBoolean,
        dictionary::{
            CFDictionary, CFDictionaryGetTypeID, CFDictionaryGetValueIfPresent, CFDictionaryRef,
        },
        number::{CFNumberGetType, CFNumberGetTypeID, CFNumberGetValue, CFNumberRef, CFNumberType},
        string::{CFString, CFStringGetTypeID, CFStringRef},
    };
    use core_graphics::{
        base::boolean_t,
        event::{CGEvent, CGEventTapLocation, ScrollEventUnit},
        event_source::{CGEventSource, CGEventSourceStateID},
        geometry::{CGPoint, CGRect},
        window::{
            copy_window_info, kCGNullWindowID, kCGWindowListExcludeDesktopElements,
            kCGWindowListOptionOnScreenOnly,
        },
    };
    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
    use std::ffi::c_void;

    const CF_NUMBER_SINT32_TYPE: CFNumberType = 3;
    const CF_NUMBER_SINT64_TYPE: CFNumberType = 4;

    enum EntryValue {
        Number(i64),
        String(String),
        Rect(CGRect),
        Unknown,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGRectMakeWithDictionaryRepresentation(
            dictionary: CFDictionaryRef,
            rect: *mut CGRect,
        ) -> boolean_t;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
    }

    fn dictionary_value(dictionary: CFDictionaryRef, key: &str) -> EntryValue {
        let cf_key: CFString = key.into();
        let mut value: *const c_void = std::ptr::null();
        if unsafe { CFDictionaryGetValueIfPresent(dictionary, cf_key.to_void(), &mut value) } == 0
            || value.is_null()
        {
            return EntryValue::Unknown;
        }

        let type_id: CFTypeID = unsafe { CFGetTypeID(value) };
        if type_id == unsafe { CFNumberGetTypeID() } {
            let number = value as CFNumberRef;
            return match unsafe { CFNumberGetType(number) } {
                CF_NUMBER_SINT64_TYPE => {
                    let mut result = 0_i64;
                    let converted = unsafe {
                        CFNumberGetValue(
                            number,
                            CF_NUMBER_SINT64_TYPE,
                            (&mut result as *mut i64).cast(),
                        )
                    };
                    if converted {
                        EntryValue::Number(result)
                    } else {
                        EntryValue::Unknown
                    }
                }
                CF_NUMBER_SINT32_TYPE => {
                    let mut result = 0_i32;
                    let converted = unsafe {
                        CFNumberGetValue(
                            number,
                            CF_NUMBER_SINT32_TYPE,
                            (&mut result as *mut i32).cast(),
                        )
                    };
                    if converted {
                        EntryValue::Number(result as i64)
                    } else {
                        EntryValue::Unknown
                    }
                }
                _ => EntryValue::Unknown,
            };
        }

        if type_id == unsafe { CFStringGetTypeID() } {
            let string = unsafe { CFString::wrap_under_get_rule(value as CFStringRef) }.to_string();
            return EntryValue::String(string);
        }

        if type_id == unsafe { CFDictionaryGetTypeID() } && key == "kCGWindowBounds" {
            let mut rect = CGRect::new(
                &core_graphics::geometry::CGPoint::new(0.0, 0.0),
                &core_graphics::geometry::CGSize::new(0.0, 0.0),
            );
            if unsafe {
                CGRectMakeWithDictionaryRepresentation(value.cast(), &mut rect as *mut CGRect)
            } != 0
            {
                return EntryValue::Rect(rect);
            }
        }

        EntryValue::Unknown
    }

    struct WindowGeometry {
        layer: i64,
        owner_pid: u64,
        id: usize,
        bounds: CGRect,
    }

    impl WindowGeometry {
        fn from_dictionary(dictionary: CFDictionaryRef) -> Option<Self> {
            let EntryValue::Number(layer) = dictionary_value(dictionary, "kCGWindowLayer") else {
                return None;
            };
            let EntryValue::Number(owner_pid) = dictionary_value(dictionary, "kCGWindowOwnerPID")
            else {
                return None;
            };
            let EntryValue::Number(id) = dictionary_value(dictionary, "kCGWindowNumber") else {
                return None;
            };
            let EntryValue::Rect(bounds) = dictionary_value(dictionary, "kCGWindowBounds") else {
                return None;
            };
            Some(Self {
                layer,
                owner_pid: u64::try_from(owner_pid).ok().filter(|&pid| pid > 0)?,
                id: usize::try_from(id).ok()?,
                bounds,
            })
        }

        fn is_regular_window(&self) -> bool {
            self.layer == 0 && self.bounds.size.width >= 40.0 && self.bounds.size.height >= 40.0
        }
    }

    pub fn visible_windows() -> Vec<CaptureWindow> {
        let Some(window_info) = copy_window_info(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
            kCGNullWindowID,
        ) else {
            return Vec::new();
        };
        let current_pid = u64::from(std::process::id());
        let mut windows = Vec::new();

        for raw_dictionary in window_info.get_all_values() {
            let dictionary = raw_dictionary as CFDictionaryRef;
            let Some(window) = WindowGeometry::from_dictionary(dictionary) else {
                continue;
            };
            if !window.is_regular_window() || window.owner_pid == current_pid {
                continue;
            }
            let app_name = match dictionary_value(dictionary, "kCGWindowOwnerName") {
                EntryValue::String(value) => value,
                _ => String::new(),
            };
            let title = match dictionary_value(dictionary, "kCGWindowName") {
                EntryValue::String(value) => value,
                _ => String::new(),
            };

            windows.push(CaptureWindow {
                id: window.id.to_string(),
                owner_pid: window.owner_pid,
                app_name,
                title,
                x: window.bounds.origin.x,
                y: window.bounds.origin.y,
                w: window.bounds.size.width,
                h: window.bounds.size.height,
            });
        }

        windows
    }

    pub fn prepare_scroll_target(target: &ScrollTarget) -> Result<(), String> {
        let Some(application) = NSRunningApplication::runningApplicationWithProcessIdentifier(
            target.process_id as libc::pid_t,
        ) else {
            return Err("The source application is no longer running.".to_string());
        };
        if application.isActive()
            || application.activateWithOptions(NSApplicationActivationOptions::empty())
        {
            Ok(())
        } else {
            Err("Unable to reactivate the source application.".to_string())
        }
    }

    pub async fn wait_for_scroll_target_activation(target: &ScrollTarget) {
        use std::time::{Duration, Instant};
        let deadline = Instant::now() + Duration::from_millis(240);
        loop {
            let active = NSWorkspace::sharedWorkspace()
                .frontmostApplication()
                .and_then(|app| u64::try_from(app.processIdentifier()).ok());
            if active == Some(target.process_id) || Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
    }

    fn window_at_scroll_point((x, y): (f64, f64)) -> Option<(u64, usize)> {
        let windows = copy_window_info(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
            kCGNullWindowID,
        )?;
        front_window_at_point(
            windows
                .get_all_values()
                .into_iter()
                .filter_map(|value| WindowGeometry::from_dictionary(value as CFDictionaryRef)),
            CGPoint::new(x, y),
        )
    }

    fn front_window_at_point(
        mut windows: impl Iterator<Item = WindowGeometry>,
        point: CGPoint,
    ) -> Option<(u64, usize)> {
        windows
            .find(|window| window.is_regular_window() && window.bounds.contains(&point))
            .map(|window| (window.owner_pid, window.id))
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use core_graphics::geometry::CGSize;

        fn window(
            layer: i64,
            owner_pid: u64,
            id: usize,
            width: f64,
            height: f64,
        ) -> WindowGeometry {
            WindowGeometry {
                layer,
                owner_pid,
                id,
                bounds: CGRect::new(&CGPoint::new(-300.0, 100.0), &CGSize::new(width, height)),
            }
        }

        #[test]
        fn floating_and_tiny_surfaces_do_not_replace_the_selected_window() {
            let windows = [
                window(3, 7, 200, 500.0, 500.0),
                window(0, 42, 201, 35.0, 100.0),
                window(0, 42, 101, 500.0, 500.0),
            ];
            let hit = front_window_at_point(windows.into_iter(), CGPoint::new(-285.0, 115.0));
            assert_eq!(hit, Some((42, 101)));
        }

        #[test]
        fn a_regular_window_covering_the_scroll_point_remains_the_hit() {
            let windows = [
                window(0, 7, 200, 500.0, 500.0),
                window(0, 42, 101, 500.0, 500.0),
            ];
            let hit = front_window_at_point(windows.into_iter(), CGPoint::new(-285.0, 115.0));
            assert_eq!(hit, Some((7, 200)));
        }
    }

    pub fn scroll_vertical(delta: i32, target: &ScrollTarget) -> Result<(), String> {
        let foreground = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .and_then(|application| u64::try_from(application.processIdentifier()).ok());
        if !super::scrolling_foreground_allowed(
            foreground,
            target.process_id,
            u64::from(std::process::id()),
        ) {
            return Err("The source application is no longer in the foreground.".to_string());
        }
        let hit = window_at_scroll_point(target.pointer);
        if !hit.is_some_and(|(pid, id)| target.matches_window(pid, id)) {
            log::warn!(
                "Scrolling screenshot lost its window at {:?}: expected pid {} and window {:?}, found {:?}",
                target.pointer,
                target.process_id,
                target.window_id,
                hit
            );
            return Err("The selected window is no longer under the capture area.".to_string());
        }
        let (x, y) = target.pointer;
        let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
            .map_err(|_| "Unable to create a system scroll event source.".to_string())?;
        let event = CGEvent::new_scroll_event(source, ScrollEventUnit::PIXEL, 1, delta, 0, 0)
            .map_err(|_| "Unable to create a system scroll event.".to_string())?;
        event.set_location(CGPoint::new(x, y));
        event.set_integer_value_field(
            core_graphics::event::EventField::EVENT_SOURCE_USER_DATA,
            super::scroll_input::AUTOMATIC_SCROLL_TAG,
        );
        event.post(CGEventTapLocation::HID);
        Ok(())
    }

    pub fn pointer_position() -> Option<(f64, f64)> {
        match mouse_position::mouse_position::Mouse::get_mouse_position() {
            mouse_position::mouse_position::Mouse::Position { x, y } => Some((x as f64, y as f64)),
            mouse_position::mouse_position::Mouse::Error => None,
        }
    }

    pub fn ensure_scroll_permission() -> Result<(), String> {
        let prompt_key = unsafe { CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt) };
        let options: CFDictionary<CFString, CFBoolean> =
            CFDictionary::from_CFType_pairs(&[(prompt_key, CFBoolean::true_value())]);
        if unsafe { AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef()) } {
            Ok(())
        } else {
            Err(
                "Accessibility permission is required for scrolling capture. Grant access in System Settings > Privacy & Security > Accessibility, then try again."
                    .to_string(),
            )
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{CaptureWindow, ScrollTarget};
    use std::ffi::c_void;
    use std::mem::size_of;

    type Hwnd = *mut c_void;
    type Bool = i32;

    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ScrollInfo {
        size: u32,
        mask: u32,
        minimum: i32,
        maximum: i32,
        page: u32,
        position: i32,
        track_position: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(
            callback: unsafe extern "system" fn(Hwnd, isize) -> Bool,
            data: isize,
        ) -> Bool;
        fn IsWindowVisible(window: Hwnd) -> Bool;
        fn IsIconic(window: Hwnd) -> Bool;
        fn GetShellWindow() -> Hwnd;
        fn GetWindowRect(window: Hwnd, rect: *mut Rect) -> Bool;
        fn GetWindowTextW(window: Hwnd, buffer: *mut u16, len: i32) -> i32;
        fn GetWindowThreadProcessId(window: Hwnd, pid: *mut u32) -> u32;
        fn WindowFromPoint(point: Point) -> Hwnd;
        fn GetAncestor(window: Hwnd, flags: u32) -> Hwnd;
        fn GetForegroundWindow() -> Hwnd;
        fn SetForegroundWindow(window: Hwnd) -> Bool;
        fn GetCursorPos(point: *mut Point) -> Bool;
        fn SendMessageTimeoutW(
            window: Hwnd,
            message: u32,
            wparam: usize,
            lparam: isize,
            flags: u32,
            timeout: u32,
            result: *mut usize,
        ) -> isize;
        fn GetWindowLongW(window: Hwnd, index: i32) -> i32;
        fn GetScrollInfo(window: Hwnd, bar: i32, info: *mut ScrollInfo) -> Bool;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            window: Hwnd,
            attribute: u32,
            value: *mut c_void,
            size: u32,
        ) -> i32;
    }

    const EXTENDED_FRAME_BOUNDS: u32 = 9;
    const CLOAKED: u32 = 14;
    const ROOT_WINDOW: u32 = 2;
    const WM_MOUSEWHEEL: u32 = 0x020A;
    const ABORT_IF_HUNG_OR_CLOSED: u32 = 0x0002 | 0x0020;
    const WHEEL_NOTCH: i32 = 120;

    fn target_point(target: &ScrollTarget) -> Point {
        Point {
            x: target.pointer.0.round() as i32,
            y: target.pointer.1.round() as i32,
        }
    }

    fn windows_at_target(target: &ScrollTarget) -> Result<(Hwnd, Hwnd), String> {
        let control = unsafe { WindowFromPoint(target_point(target)) };
        let window = unsafe { GetAncestor(control, ROOT_WINDOW) };
        let mut pid = 0;
        if window.is_null()
            || unsafe { GetWindowThreadProcessId(window, &mut pid) } == 0
            || !target.matches_window(u64::from(pid), window as usize)
        {
            return Err("The selected window is no longer under the capture area.".to_string());
        }
        Ok((window, control))
    }

    pub fn scroll_at_bottom(target: &ScrollTarget) -> bool {
        const STYLE: i32 = -16;
        const VERTICAL_SCROLLBAR_STYLE: i32 = 0x0020_0000;
        const VERTICAL_SCROLLBAR: i32 = 1;
        const RANGE_PAGE_AND_POSITION: u32 = 0x0007;
        let Ok((_, control)) = windows_at_target(target) else {
            return false;
        };
        if unsafe { GetWindowLongW(control, STYLE) } & VERTICAL_SCROLLBAR_STYLE == 0 {
            return false;
        }
        let mut info = ScrollInfo {
            size: size_of::<ScrollInfo>() as u32,
            mask: RANGE_PAGE_AND_POSITION,
            ..Default::default()
        };
        if unsafe { GetScrollInfo(control, VERTICAL_SCROLLBAR, &mut info) } == 0 {
            return false;
        }
        let bottom = i64::from(info.maximum) - i64::from(info.page.saturating_sub(1));
        info.page > 0 && bottom > i64::from(info.minimum) && i64::from(info.position) >= bottom
    }

    pub fn prepare_scroll_target(target: &ScrollTarget) -> Result<(), String> {
        let (window, _) = windows_at_target(target)?;
        if unsafe { GetForegroundWindow() } != window && unsafe { SetForegroundWindow(window) } == 0
        {
            return Err("Unable to bring the selected window to the foreground.".to_string());
        }
        Ok(())
    }

    pub fn scroll_vertical(delta: i32, target: &ScrollTarget) -> Result<(), String> {
        let (_, control) = windows_at_target(target)?;
        let mut foreground_pid = 0;
        let foreground =
            (unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut foreground_pid) } != 0)
                .then_some(u64::from(foreground_pid));
        if !super::scrolling_foreground_allowed(
            foreground,
            target.process_id,
            u64::from(std::process::id()),
        ) {
            return Err("The selected window is no longer in the foreground.".to_string());
        }
        let point = target_point(target);
        let coordinates = super::windows_wheel_coordinates(point.x, point.y)
            .ok_or("The selected point is outside the Windows wheel coordinate range.")?;
        let wheel = ((delta.signum() * WHEEL_NOTCH) as i16 as u16 as usize) << 16;
        // Address the original scroll control without moving the real pointer.
        let sent = unsafe {
            SendMessageTimeoutW(
                control,
                WM_MOUSEWHEEL,
                wheel,
                coordinates,
                ABORT_IF_HUNG_OR_CLOSED,
                200,
                std::ptr::null_mut(),
            )
        };
        if sent == 0 {
            return Err(
                "Windows refused to send scrolling input to the selected window.".to_string(),
            );
        }
        Ok(())
    }

    pub fn pointer_position() -> Option<(f64, f64)> {
        let mut point = Point::default();
        (unsafe { GetCursorPos(&mut point) } != 0).then(|| (f64::from(point.x), f64::from(point.y)))
    }

    pub fn ensure_scroll_permission() -> Result<(), String> {
        Ok(())
    }

    pub fn visible_windows() -> Vec<CaptureWindow> {
        let mut windows = Vec::new();
        // EnumWindows invokes the callback synchronously in desktop stacking order.
        unsafe {
            EnumWindows(
                collect_window,
                (&mut windows as *mut Vec<CaptureWindow>) as isize,
            )
        };
        windows
    }

    unsafe extern "system" fn collect_window(window: Hwnd, data: isize) -> Bool {
        if window == GetShellWindow() || IsWindowVisible(window) == 0 || IsIconic(window) != 0 {
            return 1;
        }
        let mut cloaked = 0_u32;
        if DwmGetWindowAttribute(
            window,
            CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            size_of::<u32>() as u32,
        ) >= 0
            && cloaked != 0
        {
            return 1;
        }

        let mut rect = Rect::default();
        if DwmGetWindowAttribute(
            window,
            EXTENDED_FRAME_BOUNDS,
            (&mut rect as *mut Rect).cast(),
            size_of::<Rect>() as u32,
        ) < 0
            && GetWindowRect(window, &mut rect) == 0
        {
            return 1;
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width < 40 || height < 40 {
            return 1;
        }
        let mut title = [0_u16; 512];
        let len = GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32);
        if len <= 0 {
            return 1;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        let windows = &mut *(data as *mut Vec<CaptureWindow>);
        windows.push(CaptureWindow {
            id: (window as usize).to_string(),
            owner_pid: u64::from(pid),
            app_name: String::new(),
            title: String::from_utf16_lossy(&title[..len as usize]),
            x: f64::from(rect.left),
            y: f64::from(rect.top),
            w: f64::from(width),
            h: f64::from(height),
        });
        1
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    use super::{CaptureWindow, ScrollTarget};

    pub fn visible_windows() -> Vec<CaptureWindow> {
        active_win_pos_rs::get_active_window()
            .ok()
            .map(|window| {
                vec![CaptureWindow {
                    id: window.window_id,
                    owner_pid: window.process_id,
                    app_name: window.app_name,
                    title: window.title,
                    x: window.position.x,
                    y: window.position.y,
                    w: window.position.width,
                    h: window.position.height,
                }]
            })
            .unwrap_or_default()
    }

    pub fn prepare_scroll_target(_target: &ScrollTarget) -> Result<(), String> {
        Err("Automatic scrolling is not supported on this platform yet.".to_string())
    }

    pub fn scroll_vertical(_delta: i32, _target: &ScrollTarget) -> Result<(), String> {
        Err("Automatic scrolling is not supported on this platform yet.".to_string())
    }

    pub fn pointer_position() -> Option<(f64, f64)> {
        match mouse_position::mouse_position::Mouse::get_mouse_position() {
            mouse_position::mouse_position::Mouse::Position { x, y } => Some((x as f64, y as f64)),
            mouse_position::mouse_position::Mouse::Error => None,
        }
    }

    pub fn ensure_scroll_permission() -> Result<(), String> {
        Err("Automatic scrolling is not supported on this platform yet.".to_string())
    }
}

#[cfg(target_os = "macos")]
pub use platform::wait_for_scroll_target_activation;

pub use platform::{
    ensure_scroll_permission, pointer_position, prepare_scroll_target,
    scroll_vertical, visible_windows,
};

pub fn scroll_at_bottom(_target: &ScrollTarget) -> bool {
    #[cfg(target_os = "windows")]
    return platform::scroll_at_bottom(_target);
    #[cfg(not(target_os = "windows"))]
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_the_clipo_preview_to_take_focus_without_treating_other_apps_as_the_source() {
        assert!(scrolling_foreground_allowed(Some(42), 42, 7));
        assert!(scrolling_foreground_allowed(Some(7), 42, 7));
        assert!(!scrolling_foreground_allowed(Some(12), 42, 7));
        assert!(!scrolling_foreground_allowed(None, 42, 7));
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn scrolling_remains_tied_to_the_original_window_even_if_clipo_is_active() {
        let target = ScrollTarget {
            process_id: 42,
            window_id: Some(101),
            pointer: (500.0, 400.0),
        };
        assert!(target.matches_window(42, 101));
        assert!(!target.matches_window(42, 102));
        assert!(!target.matches_window(7, 101));
    }

    #[test]
    fn windows_wheel_coordinates_keep_negative_monitor_positions() {
        let packed = windows_wheel_coordinates(-1540, -260).unwrap();
        assert_eq!(packed as i16, -1540);
        assert_eq!((packed >> 16) as i16, -260);
        assert_eq!(windows_wheel_coordinates(32768, 0), None);
    }

    #[test]
    fn visible_window_metadata_is_well_formed() {
        for window in visible_windows() {
            assert!(!window.id.is_empty());
            assert!(window.owner_pid > 0);
            assert!(window.x.is_finite());
            assert!(window.y.is_finite());
            assert!(window.w.is_finite() && window.w >= 40.0);
            assert!(window.h.is_finite() && window.h >= 40.0);
        }
    }
}
