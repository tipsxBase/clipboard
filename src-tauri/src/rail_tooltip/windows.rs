use super::Hint;
use ::windows::{
    core::PWSTR,
    Win32::{
        Foundation::{HWND, LPARAM, POINT, RECT, WPARAM},
        Graphics::Gdi::ClientToScreen,
        UI::{Controls::*, WindowsAndMessaging::*},
    },
};
use std::cell::RefCell;

// The tracking control can retain a pointer to the UTF-16 text until it is destroyed.
struct Bubble {
    handle: HWND,
    text: Vec<u16>,
}

impl Drop for Bubble {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.handle);
        }
    }
}

thread_local! {
    static ACTIVE: RefCell<Option<Bubble>> = const { RefCell::new(None) };
}

pub(super) fn hide() {
    drop(ACTIVE.take());
}

pub(super) fn show(raw: isize, scale: f64, hint: &Hint) -> Option<()> {
    let owner = HWND(raw);
    let mut rect = RECT::default();
    let mut origin = POINT::default();
    // All control creation, messages and destruction run on the owning GUI thread.
    unsafe {
        GetClientRect(owner, &mut rect).ok()?;
        ClientToScreen(owner, &mut origin).ok().ok()?;
        let (x, center) = hint.anchor(rect.right as f64, rect.bottom as f64)?;
        InitCommonControlsEx(&INITCOMMONCONTROLSEX {
            dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32,
            dwICC: ICC_BAR_CLASSES,
        })
        .ok()
        .ok()?;
        let style = TTS_ALWAYSTIP | TTS_NOPREFIX | TTS_NOANIMATE | TTS_NOFADE;
        let handle = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT,
            TOOLTIPS_CLASSW,
            ::windows::core::PCWSTR::null(),
            WS_POPUP | WINDOW_STYLE(style),
            0,
            0,
            0,
            0,
            owner,
            None,
            None,
            None,
        );
        if handle.0 == 0 {
            return None;
        }
        let mut bubble = Bubble {
            handle,
            text: hint.text.encode_utf16().chain([0]).collect(),
        };
        let mut tool = TTTOOLINFOW {
            cbSize: std::mem::size_of::<TTTOOLINFOW>() as u32,
            uFlags: TTF_TRACK | TTF_ABSOLUTE | TTF_TRANSPARENT,
            hwnd: owner,
            uId: 1,
            lpszText: PWSTR(bubble.text.as_mut_ptr()),
            ..Default::default()
        };
        let info = LPARAM(std::ptr::addr_of_mut!(tool) as isize);
        if SendMessageW(handle, TTM_ADDTOOLW, WPARAM(0), info).0 == 0 {
            return None;
        }
        let width = (rect.right - x as i32 - (16.0 * scale) as i32).max(1);
        SendMessageW(
            handle,
            TTM_SETMAXTIPWIDTH,
            WPARAM(0),
            LPARAM(width as isize),
        );
        let left = origin.x + x as i32;
        let y = origin.y + center as i32;
        let pos = (left as u16 as u32) | ((y as u16 as u32) << 16);
        SendMessageW(handle, TTM_TRACKPOSITION, WPARAM(0), LPARAM(pos as isize));
        SendMessageW(handle, TTM_TRACKACTIVATE, WPARAM(1), info);
        let mut size = RECT::default();
        GetWindowRect(handle, &mut size).ok()?;
        let height = size.bottom - size.top;
        let top = (center as i32 - height / 2).clamp(0, (rect.bottom - height).max(0));
        SetWindowPos(
            handle,
            HWND_TOP,
            left,
            origin.y + top,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOSIZE,
        )
        .ok()?;
        ACTIVE.set(Some(bubble));
    }
    Some(())
}
