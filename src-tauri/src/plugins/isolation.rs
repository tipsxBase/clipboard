//! Called only in a fresh macOS worker. The parent never enters this sandbox.
use std::{ffi::c_char, io};

#[link(name = "sandbox")]
extern "C" {
    fn sandbox_init(profile: *const c_char, flags: u64, error: *mut *mut c_char) -> i32;
    fn sandbox_free_error(error: *mut c_char);
}

pub fn enter() -> io::Result<()> {
    let mut error = std::ptr::null_mut();
    // The worker uses inherited anonymous pipes. No filesystem, network,
    // subprocess or Mach service exceptions, even for bundled transformations.
    let profile = c"(version 1)(deny default)";
    // SAFETY: the profile is NUL-terminated and error points to writable storage.
    let result = unsafe { sandbox_init(profile.as_ptr(), 0, &mut error) };
    if !error.is_null() {
        // SAFETY: this pointer was allocated by sandbox_init and is freed once.
        unsafe { sandbox_free_error(error) };
    }
    if result != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}
