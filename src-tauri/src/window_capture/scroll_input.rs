use crate::scroll_controls::Bounds;

#[derive(Clone, Copy)]
pub struct ScrollWheelRegion {
    pub screen: Bounds,
    pub controls: [Option<Bounds>; 2],
}

impl ScrollWheelRegion {
    fn blocks(self, position: (f64, f64)) -> bool {
        self.screen.contains(position)
            && !self
                .controls
                .into_iter()
                .flatten()
                .any(|control| control.contains(position))
    }
}

#[cfg(target_os = "macos")]
pub(super) const AUTOMATIC_SCROLL_TAG: i64 = 0x434C_4950_4F57;

#[cfg(any(target_os = "macos", target_os = "windows"))]
thread_local! {
    static ACTIVE_REGION: std::cell::Cell<Option<ScrollWheelRegion>> = const { std::cell::Cell::new(None) };
    static FILTER: std::cell::RefCell<Option<platform::Filter>> = const { std::cell::RefCell::new(None) };
}

pub struct ScrollWheelGuard {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    app: tauri::AppHandle,
}

impl ScrollWheelGuard {
    pub async fn install(
        app: &tauri::AppHandle,
        region: ScrollWheelRegion,
    ) -> Result<Self, String> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let (send, receive) = tokio::sync::oneshot::channel();
            let app_handle = app.clone();
            app.run_on_main_thread(move || {
                let installed = FILTER.with_borrow_mut(|filter| {
                    if filter.is_some() {
                        return Err(
                            "A scrolling capture already owns the mouse wheel filter.".to_string()
                        );
                    }
                    *filter = Some(platform::Filter::install()?);
                    ACTIVE_REGION.set(Some(region));
                    Ok(())
                });
                let _ = send.send(installed.map(|()| Self { app: app_handle }));
            })
            .map_err(|error| error.to_string())?;
            receive.await.map_err(|error| error.to_string())?
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = (app, region);
            Err("Mouse wheel filtering is unavailable on this platform.".to_string())
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl Drop for ScrollWheelGuard {
    fn drop(&mut self) {
        let _ = self.app.run_on_main_thread(|| {
            ACTIVE_REGION.set(None);
            FILTER.set(None);
        });
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn blocks_wheel_at(position: (f64, f64)) -> bool {
    ACTIVE_REGION
        .try_with(|region| region.get().is_some_and(|region| region.blocks(position)))
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{blocks_wheel_at, AUTOMATIC_SCROLL_TAG};
    use core_foundation::{
        base::TCFType,
        mach_port::{CFMachPort, CFMachPortInvalidate, CFMachPortRef},
        runloop::{kCFRunLoopCommonModes, CFRunLoop, CFRunLoopSource},
    };
    use core_graphics::{
        event::{
            CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType, EventField,
        },
        geometry::CGPoint,
        sys::CGEventRef,
    };
    use std::ffi::c_void;

    thread_local! {
        static PORT: std::cell::Cell<CFMachPortRef> = const { std::cell::Cell::new(std::ptr::null_mut()) };
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventTapCreate(
            location: CGEventTapLocation,
            placement: CGEventTapPlacement,
            options: CGEventTapOptions,
            events: u64,
            callback: unsafe extern "C" fn(
                *const c_void,
                u32,
                CGEventRef,
                *mut c_void,
            ) -> CGEventRef,
            user_data: *mut c_void,
        ) -> CFMachPortRef;
        fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
        fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    }

    unsafe extern "C" fn filter_event(
        _proxy: *const c_void,
        event_type: u32,
        event: CGEventRef,
        _data: *mut c_void,
    ) -> CGEventRef {
        if event_type == CGEventType::TapDisabledByTimeout as u32 {
            let _ = PORT.try_with(|port| {
                let port = port.get();
                if !port.is_null() {
                    unsafe { CGEventTapEnable(port, true) };
                }
            });
            return event;
        }
        if event_type != CGEventType::ScrollWheel as u32 || event.is_null() {
            return event;
        }
        if unsafe { CGEventGetIntegerValueField(event, EventField::EVENT_SOURCE_USER_DATA) }
            == AUTOMATIC_SCROLL_TAG
        {
            return event;
        }
        let point = unsafe { CGEventGetLocation(event) };
        if blocks_wheel_at((point.x, point.y)) {
            std::ptr::null_mut()
        } else {
            event
        }
    }

    pub(super) struct Filter {
        port: CFMachPort,
        source: CFRunLoopSource,
    }

    impl Filter {
        pub(super) fn install() -> Result<Self, String> {
            let port = unsafe {
                CGEventTapCreate(
                    CGEventTapLocation::Session,
                    CGEventTapPlacement::HeadInsertEventTap,
                    CGEventTapOptions::Default,
                    1 << CGEventType::ScrollWheel as u32,
                    filter_event,
                    std::ptr::null_mut(),
                )
            };
            if port.is_null() {
                return Err("macOS did not allow a scrolling event filter.".to_string());
            }
            let port = unsafe { CFMachPort::wrap_under_create_rule(port) };
            let source = port.create_runloop_source(0).map_err(|_| {
                unsafe { CFMachPortInvalidate(port.as_concrete_TypeRef()) };
                "Unable to attach the scrolling event filter.".to_string()
            })?;
            CFRunLoop::get_current().add_source(&source, unsafe { kCFRunLoopCommonModes });
            PORT.set(port.as_concrete_TypeRef());
            unsafe { CGEventTapEnable(port.as_concrete_TypeRef(), true) };
            Ok(Self { port, source })
        }
    }

    impl Drop for Filter {
        fn drop(&mut self) {
            let _ = PORT.try_with(|port| port.set(std::ptr::null_mut()));
            unsafe { CFMachPortInvalidate(self.port.as_concrete_TypeRef()) };
            CFRunLoop::get_current().remove_source(&self.source, unsafe { kCFRunLoopCommonModes });
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::blocks_wheel_at;
    use std::ffi::c_void;

    type Hook = *mut c_void;

    #[repr(C)]
    struct MouseEvent {
        x: i32,
        y: i32,
        mouse_data: u32,
        flags: u32,
        time: u32,
        extra_info: usize,
    }

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowsHookExW(
            hook_type: i32,
            callback: unsafe extern "system" fn(i32, usize, isize) -> isize,
            module: *mut c_void,
            thread: u32,
        ) -> Hook;
        fn CallNextHookEx(hook: Hook, code: i32, message: usize, data: isize) -> isize;
        fn UnhookWindowsHookEx(hook: Hook) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
    }

    unsafe extern "system" fn filter_event(code: i32, message: usize, data: isize) -> isize {
        const WM_MOUSEWHEEL: usize = 0x020A;
        const WM_MOUSEHWHEEL: usize = 0x020E;
        if code == 0 && data != 0 && matches!(message, WM_MOUSEWHEEL | WM_MOUSEHWHEEL) {
            let event = unsafe { &*(data as *const MouseEvent) };
            if blocks_wheel_at((f64::from(event.x), f64::from(event.y))) {
                return 1;
            }
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, message, data) }
    }

    pub(super) struct Filter(Hook);

    impl Filter {
        pub(super) fn install() -> Result<Self, String> {
            const WH_MOUSE_LL: i32 = 14;
            // The selected window receives automatic scrolling via SendMessageTimeoutW,
            // which does not go through this low-level mouse hook.
            let hook = unsafe {
                SetWindowsHookExW(
                    WH_MOUSE_LL,
                    filter_event,
                    GetModuleHandleW(std::ptr::null()),
                    0,
                )
            };
            if hook.is_null() {
                Err(std::io::Error::last_os_error().to_string())
            } else {
                Ok(Self(hook))
            }
        }
    }

    impl Drop for Filter {
        fn drop(&mut self) {
            unsafe { UnhookWindowsHookEx(self.0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_wheel_is_blocked_only_on_the_capture_display_outside_its_controls() {
        let region = ScrollWheelRegion {
            screen: Bounds {
                left: -1000,
                top: -50,
                right: 0,
                bottom: 750,
            },
            controls: [
                Some(Bounds {
                    left: -360,
                    top: 500,
                    right: -140,
                    bottom: 572,
                }),
                Some(Bounds {
                    left: -140,
                    top: 0,
                    right: -4,
                    bottom: 360,
                }),
            ],
        };
        assert!(region.blocks((-800.0, 100.0)));
        assert!(region.blocks((-999.0, 700.0)));
        assert!(!region.blocks((-200.0, 530.0)));
        assert!(!region.blocks((-90.0, 120.0)));
        assert!(!region.blocks((0.0, 120.0)));
    }
}
