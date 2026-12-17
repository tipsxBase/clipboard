#![cfg(target_os = "macos")]
#[path = "../src/plugins/isolation.rs"]
mod isolation;

use std::{fs::File, net::TcpListener, process::Command};

#[test]
fn restricted_process() {
    // Only run the probe in the dedicated subprocess started below.
    if !std::env::args().any(|arg| arg == "--exact") {
        return;
    }
    isolation::enter().unwrap();
    for error in [
        File::open("/etc/hosts").unwrap_err(),
        TcpListener::bind("127.0.0.1:0").unwrap_err(),
        Command::new("/usr/bin/true").status().unwrap_err(),
    ] {
        assert_eq!(
            error.kind(),
            std::io::ErrorKind::PermissionDenied,
            "{error}"
        );
    }
}

#[test]
fn denies_native_io() {
    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "restricted_process", "--nocapture"])
        .status()
        .unwrap();
    assert!(status.success());
}
