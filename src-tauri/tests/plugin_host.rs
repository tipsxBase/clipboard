#[allow(dead_code)]
#[path = "../src/plugins/runtime.rs"]
mod runtime;

use std::{
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
const BIN: &str = env!("CARGO_BIN_EXE_clipo");

fn execute(source: &str, text: &str) -> Result<String, String> {
    runtime::supervise(
        Command::new(BIN),
        source.into(),
        text.into(),
        Arc::default(),
    )
}

#[test]
fn json_round_trip_is_lossless() {
    let plugin = include_str!("../src/plugins/json-format.js");
    assert_eq!(
        execute(plugin, r#"{"a":9007199254740993,"a":["中, \"x\"",{}]}"#).unwrap(),
        "{\n  \"a\": 9007199254740993,\n  \"a\": [\n    \"中, \\\"x\\\"\",\n    {}\n  ]\n}"
    );
    assert!(execute(plugin, "invalid").is_err());
}

#[test]
fn no_native_bindings_or_shared_globals() {
    assert_eq!(execute("s => {globalThis.saved = s; return [typeof process, typeof require, typeof fetch, typeof __TAURI__, typeof std, typeof os].join(',')}", "private").unwrap(), ["undefined";6].join(","));
    assert_eq!(execute("() => typeof saved", "").unwrap(), "undefined");
    assert!(execute("() => ({})", "").is_err());
}

#[test]
fn limits_and_recovery() {
    let start = Instant::now();
    assert!(execute("() => {while(true){}}", "").is_err());
    assert!(start.elapsed() < Duration::from_secs(6));
    assert!(execute("() => 'a'.repeat(32000000)", "").is_err());
    assert!(execute("() => 'a'.repeat(600000)", "").is_err());
    assert!(execute("s=>s", &"a".repeat(runtime::MAX_INPUT + 1)).is_err());
    assert_eq!(
        execute("s=>s", &"z".repeat(runtime::MAX_INPUT))
            .unwrap()
            .len(),
        runtime::MAX_INPUT
    );
}

#[test]
fn cancelled_during_execution() {
    let flag = Arc::new(AtomicBool::new(false));
    let stop = flag.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(50));
        stop.store(true, Ordering::Release);
    });
    assert_eq!(
        runtime::supervise(
            Command::new(BIN),
            "()=>{while(true){}}".into(),
            "".into(),
            flag
        )
        .unwrap_err(),
        "cancelled"
    );
    assert_eq!(
        execute("s=>s", "after cancellation").unwrap(),
        "after cancellation"
    );
}

#[test]
fn oversized_frame_terminates_worker_and_next_request_succeeds() {
    use std::{io::Write, process::Stdio};
    let mut child = Command::new(BIN)
        .arg("--clipo-plugin-host")
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&u32::MAX.to_be_bytes())
        .unwrap();
    assert!(!child.wait().unwrap().success());
    assert_eq!(execute("s=>s", "ok").unwrap(), "ok");
}

// Re-enter this test executable as a stand-in for a worker that fails before reading stdin.
// The harness accepts the supervisor's final argument as a filter after "--".
#[test]
fn simulated_worker_exit() {
    if std::env::args().any(|arg| arg == "--clipo-plugin-host") {
        std::process::exit(42);
    }
}

#[test]
fn simulated_worker_hang() {
    if std::env::args().any(|arg| arg == "--clipo-plugin-host") {
        std::thread::sleep(Duration::from_secs(12));
    }
}

#[test]
fn supervisor_reaps_a_broken_or_unresponsive_worker() {
    for (case, expected) in [
        ("simulated_worker_exit", "process_failed"),
        ("simulated_worker_hang", "timeout"),
    ] {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", case, "--"]);
        let start = Instant::now();
        assert_eq!(
            runtime::supervise(
                command,
                "s => s".into(),
                "x".repeat(runtime::MAX_INPUT),
                Arc::default()
            )
            .unwrap_err(),
            expected
        );
        assert!(start.elapsed() < Duration::from_secs(8));
        assert_eq!(execute("s=>s", "ok").unwrap(), "ok");
    }
}

#[test]
fn workspace_packages_accept_only_their_projected_input() {
    let daily = include_str!("../src/plugins/daily.js");
    let selection = include_str!("../src/plugins/selection.js");
    assert_eq!(execute(daily, "2026-12-14").unwrap(), "# 2026-12-14\n\n");
    assert_eq!(execute(selection, "aBc 中文").unwrap(), "ABC 中文");
    assert_eq!(execute(selection, "ABC").unwrap(), "abc");
}

#[test]
fn independent_line_count_example() {
    let example = include_str!("../../website/static/plugins/line-count.js");
    assert_eq!(execute(example, "一\r\n二\n三").unwrap(), "3");
    assert_eq!(execute(example, "").unwrap(), "0");
}

#[cfg(target_os = "macos")]
#[test]
fn standalone_clpx_round_trip_in_real_sandbox() {
    use serde_json::{json, Value};
    use std::io::{Cursor, Read};
    let mut zip = zip::ZipArchive::new(Cursor::new(
        include_bytes!("../../plugin-sdk/example.checklist.clpx").as_slice(),
    ))
    .unwrap();
    let mut source = String::new();
    zip.by_name("main.js")
        .unwrap()
        .read_to_string(&mut source)
        .unwrap();
    let mut manifest = String::new();
    zip.by_name("manifest.json")
        .unwrap()
        .read_to_string(&mut manifest)
        .unwrap();
    let script = format!("// {manifest}\n{source}");
    let mut state = Value::Null;
    let mut send = |action: Value, title: &str| {
        let event = json!({"action":action,"state":state,"values":{"title":title}});
        let raw = execute(&script, &event.to_string()).unwrap();
        let reply: Value = serde_json::from_str(&raw).unwrap();
        state = reply["state"].clone();
        reply
    };
    assert_eq!(send(Value::Null, "")["state"], json!([]));
    assert_eq!(
        send(json!("add"), "检查文档")["state"][0]["title"],
        "检查文档"
    );
    let toggled = send(json!("toggle-0"), "未提交");
    assert_eq!(toggled["state"][0]["done"], true);
    assert_eq!(toggled["blocks"][2]["value"], "未提交");
    assert_eq!(send(json!("clear"), "")["state"], json!([]));
}
