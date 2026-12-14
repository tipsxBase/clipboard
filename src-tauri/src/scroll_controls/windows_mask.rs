use super::Bounds;
use std::ffi::c_void;

type Hwnd = *mut c_void;
const SW_SHOWNOACTIVATE: i32 = 4;

#[link(name = "user32")]
extern "system" {
    fn CreateWindowExW(
        ex_style: u32,
        class_name: *const u16,
        name: *const u16,
        style: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        parent: Hwnd,
        menu: *mut c_void,
        instance: *mut c_void,
        params: *mut c_void,
    ) -> Hwnd;
    fn SetLayeredWindowAttributes(hwnd: Hwnd, key: u32, alpha: u8, flags: u32) -> i32;
    fn ShowWindow(hwnd: Hwnd, command: i32) -> i32;
    fn DestroyWindow(hwnd: Hwnd) -> i32;
}

pub(super) struct ScreenMask {
    app: tauri::AppHandle,
    windows: Vec<usize>,
}

impl ScreenMask {
    pub(super) async fn show(app: &tauri::AppHandle, bounds: Vec<Bounds>) -> tauri::Result<Self> {
        Self::create(app, bounds, true).await
    }

    pub(super) async fn prepare(app: &tauri::AppHandle, bounds: Vec<Bounds>) -> tauri::Result<Self> {
        Self::create(app, bounds, false).await
    }

    async fn create(app: &tauri::AppHandle, bounds: Vec<Bounds>, visible: bool) -> tauri::Result<Self> {
        let (reply, ready) = tokio::sync::oneshot::channel();
        let app_handle = app.clone();
        app.run_on_main_thread(move || {
            let mut mask = Self {
                app: app_handle,
                windows: Vec::with_capacity(bounds.len()),
            };
            let result = bounds.into_iter().try_for_each(|bounds| mask.add(bounds));
            if visible && result.is_ok() {
                show_windows(&mask.windows);
            }
            let _ = reply.send(result.map(|()| mask));
        })?;
        ready
            .await
            .map_err(|error| tauri::Error::Io(std::io::Error::other(error)))?
    }

    fn add(&mut self, bounds: Bounds) -> tauri::Result<()> {
        const WS_POPUP: u32 = 0x8000_0000;
        const SS_BLACKRECT: u32 = 4;
        const WS_EX_TOPMOST: u32 = 8;
        const WS_EX_TRANSPARENT: u32 = 0x20;
        const WS_EX_TOOLWINDOW: u32 = 0x80;
        const WS_EX_LAYERED: u32 = 0x0008_0000;
        const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
        const LWA_ALPHA: u32 = 2;
        let class: Vec<_> = "STATIC\0".encode_utf16().collect();
        let window = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST
                    | WS_EX_TRANSPARENT
                    | WS_EX_TOOLWINDOW
                    | WS_EX_LAYERED
                    | WS_EX_NOACTIVATE,
                class.as_ptr(),
                std::ptr::null(),
                WS_POPUP | SS_BLACKRECT,
                bounds.left,
                bounds.top,
                bounds.right - bounds.left,
                bounds.bottom - bounds.top,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if window.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        self.windows.push(window as usize);
        if unsafe { SetLayeredWindowAttributes(window, 0, 128, LWA_ALPHA) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    pub(super) async fn reveal(&self) -> tauri::Result<()> {
        let windows = self.windows.clone();
        let (reply, shown) = tokio::sync::oneshot::channel();
        self.app.run_on_main_thread(move || {
            show_windows(&windows);
            let _ = reply.send(());
        })?;
        shown
            .await
            .map_err(|error| tauri::Error::Io(std::io::Error::other(error)))
    }
}

fn show_windows(windows: &[usize]) {
    for &window in windows {
        unsafe { ShowWindow(window as Hwnd, SW_SHOWNOACTIVATE) };
    }
}

impl Drop for ScreenMask {
    fn drop(&mut self) {
        let windows = std::mem::take(&mut self.windows);
        let _ = self.app.run_on_main_thread(move || {
            for window in windows {
                unsafe { DestroyWindow(window as Hwnd) };
            }
        });
    }
}
