fn main() {
    #[cfg(target_os = "macos")]
    println!("cargo:rustc-link-lib=framework=Vision");
    // Stage the official sidecar before Tauri copies it next to the application.
    // This honors Cargo's target rather than the build machine's architecture.
    println!("cargo:rerun-if-changed=../scripts/prepare-opencode.mjs");
    println!("cargo:rerun-if-changed=../scripts/opencode-assets.mjs");
    let staged = std::process::Command::new("node")
        .arg("../scripts/prepare-opencode.mjs")
        .status()
        .expect("Node.js is required to prepare the bundled OpenCode executable");
    assert!(
        staged.success(),
        "Unable to prepare the bundled OpenCode executable"
    );
    tauri_build::build()
}
