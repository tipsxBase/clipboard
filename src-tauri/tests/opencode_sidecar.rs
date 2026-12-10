#[path = "../src/opencode_sidecar.rs"]
mod sidecar;

#[test]
fn accepts_only_the_exact_ephemeral_loopback_announcement() {
    assert_eq!(
        sidecar::announced_port(r#"{"url":"http://127.0.0.1:40321"}"#),
        Some(40321)
    );
    for line in [
        r#"{"url":"http://0.0.0.0:40321"}"#,
        r#"{"url":"http://localhost:40321"}"#,
        r#"{"url":"http://127.0.0.1:40321/other"}"#,
        r#"{"url":"http://127.0.0.1:0"}"#,
        "redirect to server listening on http://127.0.0.1:40321",
    ] {
        assert_eq!(sidecar::announced_port(line), None, "{line}");
    }
}

#[test]
fn starts_with_a_deny_by_default_agent_policy() {
    let config = sidecar::private_config(false);
    assert_eq!(config["automations"], false);
    assert_eq!(config["update"], "disable");
    let policies = config["policies"].as_array().unwrap();
    assert!(policies
        .iter()
        .any(|p| p["action"] == "plugin.use" && p["resource"] == "*" && p["effect"] == "deny"));
    assert!(policies
        .iter()
        .any(|p| p["action"] == "tool.use" && p["resource"] == "*" && p["effect"] == "deny"));
    assert!(policies.iter().any(|p| p["action"] == "tool.use"
        && p["resource"] == "clipo_*:*"
        && p["effect"] == "allow"));
    assert_eq!(
        policies.iter().filter(|p| p["effect"] == "allow").count(),
        2
    );
}

#[test]
fn allows_only_the_question_tool_in_the_new_chat_rules() {
    let chat = sidecar::private_config(true);
    let isolated = sidecar::private_config(false);
    let permission = serde_json::json!({"action":"question","resource":"*","effect":"allow"});
    let policy = serde_json::json!({"action":"tool.use","resource":"question:*","effect":"allow"});
    assert!(chat["permissions"]
        .as_array()
        .unwrap()
        .contains(&permission));
    assert!(chat["policies"].as_array().unwrap().contains(&policy));
    assert!(!isolated["permissions"]
        .as_array()
        .unwrap()
        .contains(&permission));
    assert!(!isolated["policies"].as_array().unwrap().contains(&policy));
}

#[cfg(unix)]
#[test]
fn runs_only_the_explicit_binary_and_reaps_it_when_dropped() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let executable = directory.path().join("opencode");
    std::fs::write(
        &executable,
        r#"#!/bin/sh
set -eu
[ "$*" = 'serve --stdio --hostname 127.0.0.1 --port 0' ]
[ -f "$XDG_CONFIG_HOME/opencode/opencode.json" ]
[ "$(pwd -P)" = "$(cd "$HOME/workspace" && pwd -P)" ]
[ "${#OPENCODE_PASSWORD}" = 64 ]
printf '%s\n' '{"url":"http://127.0.0.1:40321"}'
/bin/cat >/dev/null
printf '%s' closed > "${0%/*}/stdin-closed"
"#,
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let process = sidecar::OpenCodeSidecar::start(&executable).unwrap();
    assert_eq!(process.port(), 40321);
    assert_eq!(process.password().len(), 64);
    // Dropping the object reaps the child (does not wait for the 30s sleep).
    let started = std::time::Instant::now();
    drop(process);
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
    assert!(directory.path().join("stdin-closed").is_file());
    assert!(sidecar::OpenCodeSidecar::start(std::path::Path::new("opencode")).is_err());
}

#[test]
fn rejects_external_config_even_when_clipos_document_is_also_present() {
    let private = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let owned = private.path().join("opencode.json");
    let unowned = external.path().join("opencode.json");
    std::fs::write(&owned, "{}").unwrap();
    std::fs::write(&unowned, "{}").unwrap();
    let owned =
        serde_json::json!({"type":"document", "path":owned, "info":sidecar::private_config(false)});
    assert!(sidecar::verify_private_policy(
        &serde_json::json!([owned]),
        private.path(),
        None,
        false
    )
    .is_ok());
    assert!(sidecar::verify_private_policy(
        &serde_json::json!([
            {"type":"document", "path":unowned, "info":{"permissions":[]}},
            owned
        ]),
        private.path(),
        None,
        false
    )
    .is_err());
}
