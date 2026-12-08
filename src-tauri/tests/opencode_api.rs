#[path = "../src/opencode_api.rs"]
mod api;

use api::{decode_event, model_reference, ChatEvent};
use serde_json::json;

#[test]
fn refuses_to_silently_use_a_different_provider_or_endpoint() {
    assert_eq!(
        model_reference("openai", "gpt-4o", "https://api.openai.com/v1/").unwrap(),
        json!({"providerID":"openai","id":"gpt-4o"})
    );
    assert!(model_reference("openai", "my-model", "http://localhost:11434").is_err());
    assert!(model_reference("unrecognized", "model", "").is_err());
    assert!(model_reference("anthropic", "openai/gpt-4o", "").is_err());
}

#[test]
fn only_projects_stream_events_owned_by_the_expected_session() {
    let event = json!({"type":"session.text.delta", "data":{"sessionID":"ses1","delta":"你好"}});
    assert_eq!(
        decode_event(&event, "ses1"),
        Some(ChatEvent::Text("你好".into()))
    );
    assert_eq!(decode_event(&event, "ses2"), None);
    let success = json!({"type":"session.execution.succeeded","data":{"sessionID":"ses1"}});
    assert_eq!(decode_event(&success, "ses1"), Some(ChatEvent::Done));
    let error = json!({"type":"session.execution.failed","data":{"sessionID":"ses1","error":{"message":"token=secret"}}});
    assert_eq!(decode_event(&error, "ses1"), Some(ChatEvent::Failed));
    let interrupted = json!({"type":"session.execution.interrupted","data":{"sessionID":"ses1"}});
    assert_eq!(
        decode_event(&interrupted, "ses1"),
        Some(ChatEvent::Cancelled)
    );
}

#[test]
fn parses_actual_sse_data_across_arbitrary_byte_chunks() {
    let mut stream = api::SseFrames::default();
    let bytes = "event: session.text.delta\r\ndata: {\"text\":\"你好\"}\r\n\r\n".as_bytes();
    let mut events = vec![];
    for chunk in bytes.chunks(2) {
        events.extend(stream.push(chunk).unwrap());
    }
    assert_eq!(events, [json!({"text":"你好"})]);
}

#[tokio::test]
async fn requires_open_code_to_reject_unauthenticated_requests_and_match_its_child_pid() {
    use tiny_http::{Header, Response, Server};
    let server = Server::http("127.0.0.1:0").unwrap();
    let port = server.server_addr().to_ip().unwrap().port();
    let server_thread = std::thread::spawn(move || {
        for _ in 0..2 {
            let request = server
                .recv_timeout(std::time::Duration::from_secs(3))
                .unwrap()
                .unwrap();
            assert_eq!(request.url(), "/api/info");
            if request
                .headers()
                .iter()
                .any(|h| h.field.equiv("Authorization"))
            {
                request
                    .respond(
                        Response::from_string(r#"{"version":"2.4.4","pid":4321}"#).with_header(
                            Header::from_bytes("Content-Type", "application/json").unwrap(),
                        ),
                    )
                    .unwrap();
            } else {
                request.respond(Response::empty(401)).unwrap();
            }
        }
    });
    let session = api::SessionApi::new(port, "test-secret").unwrap();
    assert!(session.verify_identity(4321).await.is_ok());
    server_thread.join().unwrap();
    assert!(api::SessionApi::new(0, "test-secret").is_err());
}

#[test]
fn only_accepts_safe_session_ids_in_url_paths() {
    assert!(api::session_path("ses_529aA", "prompt").is_ok());
    assert!(api::session_path("ses/../api/config", "prompt").is_err());
    assert!(api::session_path("ses%2Fredirect", "prompt").is_err());
    assert!(api::session_path("legacy-session", "prompt").is_err());
}

#[tokio::test]
async fn subscribes_before_sending_prompt_and_finishes_on_its_own_event() {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::time::Duration;

    fn read_request(socket: &TcpStream) -> (String, Vec<u8>) {
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(socket);
        let mut first = String::new();
        reader.read_line(&mut first).unwrap();
        let mut length = 0;
        loop {
            let mut header = String::new();
            assert!(reader.read_line(&mut header).unwrap() > 0);
            if header == "\r\n" {
                break;
            }
            if let Some(value) = header.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        (first, body)
    }

    fn respond_json(socket: &mut TcpStream, body: &str) {
        write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body,
        )
        .unwrap();
    }

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let thread = std::thread::spawn(move || {
        let (mut session, _) = listener.accept().unwrap();
        assert!(read_request(&session)
            .0
            .starts_with("GET /api/session/ses_a "));
        respond_json(&mut session, r#"{"data":{}}"#);
        let (mut instructions, _) = listener.accept().unwrap();
        assert!(read_request(&instructions)
            .0
            .starts_with("GET /api/experimental/session/ses_a/instructions/entries "));
        respond_json(
            &mut instructions,
            r#"{"data":[{"key":"clipo.behavior","value":"previous instructions"}]}"#,
        );
        let (mut update, _) = listener.accept().unwrap();
        let (line, payload) = read_request(&update);
        assert!(line.starts_with(
            "PUT /api/experimental/session/ses_a/instructions/entries/clipo.behavior "
        ));
        let data: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        let instructions = data["value"].as_str().unwrap();
        assert!(instructions.contains("same-name results"));
        assert!(instructions.contains("get_clipboard_text"));
        respond_json(&mut update, "{}");
        let (mut event, _) = listener.accept().unwrap();
        assert!(read_request(&event).0.starts_with("GET /api/event "));
        event.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"type\":\"server.connected\"}\n\n").unwrap();
        let (mut prompt, _) = listener.accept().unwrap();
        let (line, payload) = read_request(&prompt);
        assert!(line.starts_with("POST /api/session/ses_a/prompt "));
        let data: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(data["text"], "test message");
        respond_json(&mut prompt, r#"{"data":{"id":"msg_a"}}"#);
        event.write_all(b"data: {\"type\":\"session.text.delta\",\"data\":{\"sessionID\":\"ses_a\",\"delta\":\"hello\"}}\n\ndata: {\"type\":\"session.execution.succeeded\",\"data\":{\"sessionID\":\"ses_a\"}}\n\n").unwrap();
    });
    let api = api::SessionApi::new(port, "secret").unwrap();
    let mut emitted = Vec::new();
    tokio::time::timeout(
        Duration::from_secs(8),
        api.run_turn("ses_a", "test message", |event| emitted.push(event)),
    )
    .await
    .unwrap()
    .unwrap();
    thread.join().unwrap();
    assert_eq!(
        emitted,
        [
            ChatEvent::Ready("msg_a".into()),
            ChatEvent::Text("hello".into()),
            ChatEvent::Done
        ],
    );
}

#[test]
fn translates_existing_compatible_endpoint_to_a_private_provider() {
    let settings =
        api::model_configuration("ollama", "team/model", "http://127.0.0.1:11434/v1/").unwrap();
    assert_eq!(
        settings.model,
        json!({"providerID":"clipo-custom","id":"selected"})
    );
    let custom = settings.custom_provider.unwrap();
    assert_eq!(custom["settings"]["baseURL"], "http://127.0.0.1:11434/v1");
    assert_eq!(
        custom["package"],
        "@opencode/ai/providers/openai-compatible"
    );
    assert_eq!(custom["models"]["selected"]["modelID"], "team/model");
    assert_eq!(custom["models"]["selected"]["capabilities"]["tools"], true);
    assert!(api::model_configuration("ollama", "model", "file:///private/file").is_err());
    assert!(
        api::model_configuration("ollama", "model", "https://user:pass@example.com/v1").is_err()
    );
    assert!(api::model_configuration("ollama", "model", "").is_err());
}

#[test]
fn preserves_the_legacy_anthropic_proxy_route() {
    let settings =
        api::model_configuration("anthropic", "test", "https://proxy.example/anthropic").unwrap();
    assert_eq!(
        settings.custom_provider.unwrap()["settings"]["baseURL"],
        "https://proxy.example/anthropic/v1"
    );
}
