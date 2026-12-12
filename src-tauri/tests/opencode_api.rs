#[path = "../src/opencode_api.rs"]
mod api;

use api::{decode_event, model_reference, ChatEvent};
use serde_json::json;

#[tokio::test]
async fn recovering_a_temporary_edit_keeps_an_explicit_history_revert() {
    use std::time::Duration;
    use tiny_http::{Header, Response, Server};

    let server = Server::http("127.0.0.1:0").unwrap();
    let client =
        api::SessionApi::new(server.server_addr().to_ip().unwrap().port(), "test-secret").unwrap();
    let thread = std::thread::spawn(move || {
        let request = server
            .recv_timeout(Duration::from_secs(4))
            .unwrap()
            .unwrap();
        assert_eq!(request.url(), "/api/session/ses_a");
        request.respond(Response::from_string(r#"{"data":{"metadata":{"clipoHistoryRevert":true},"revert":{"messageID":"msg_a","files":[]}}}"#)
            .with_header(Header::from_bytes("Content-Type", "application/json").unwrap())).unwrap();
        if let Some(unexpected) = server.recv_timeout(Duration::from_millis(250)).unwrap() {
            unexpected.respond(Response::empty(204)).unwrap();
            panic!("Explicit history revert was cleared during recovery");
        }
    });
    client.clear_staged_edit("ses_a").await.unwrap();
    thread.join().unwrap();
}

#[test]
fn rejects_disk_file_uris_and_payloads_that_disagree_with_their_image_mime() {
    let mut file = api::ChatAttachment {
        name: "sample.png".into(),
        mime: "image/png".into(),
        uri: "file:///tmp/sample.png".into(),
    };
    assert!(api::validate_attachments(std::slice::from_ref(&file)).is_err());
    file.uri = "data:image/png;base64,JVBERi0=".into();
    assert!(api::validate_attachments(&[file]).is_err());
}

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

fn question_form(session: &str) -> serde_json::Value {
    json!({"id":"frm_test","sessionID":session,"title":"Questions",
    "metadata":{"kind":"question","tool":{"messageID":"msg_test","id":"call_test"}},
    "fields":[
        {"key":"q0","type":"string","title":"Plan","description":"Which plan?","options":[{"label":"Small","value":"Small","description":"One room"}],"custom":true},
        {"key":"q1","type":"multiselect","title":"Rooms","description":"Which rooms?","options":[],"custom":true}
    ]})
}

#[test]
fn only_projects_builtin_question_forms_for_the_active_session() {
    let mut event = json!({"type":"form.created","data":{"form":question_form("ses_a")}});
    let Some(ChatEvent::QuestionAsked(question)) = decode_event(&event, "ses_a") else {
        panic!("expected question event");
    };
    let projected = serde_json::to_value(question).unwrap();
    assert_eq!(projected["id"], "frm_test");
    assert_eq!(projected["session_id"], "ses_a");
    assert_eq!(projected["fields"][0]["id"], "q0");
    assert_eq!(projected["fields"][0]["type"], "string");
    assert_eq!(decode_event(&event, "ses_b"), None);
    event["data"]["form"]["metadata"]["kind"] = json!("other");
    assert_eq!(decode_event(&event, "ses_a"), None);
    event["data"]["form"] = question_form("ses_a");
    event["data"]["form"]["fields"][0]["type"] = json!("external");
    assert_eq!(decode_event(&event, "ses_a"), None);
    let resolved = json!({"type":"form.cancelled","data":{"id":"frm_test","sessionID":"ses_a"}});
    assert_eq!(
        decode_event(&resolved, "ses_a"),
        Some(ChatEvent::QuestionResolved("frm_test".into()))
    );
    assert_eq!(decode_event(&resolved, "ses_b"), None);
}

#[tokio::test]
async fn session_question_routes_check_ownership_and_encode_each_field_type() {
    use std::time::Duration;
    use tiny_http::{Header, Method, Response, Server};

    let server = Server::http("127.0.0.1:0").unwrap();
    let client =
        api::SessionApi::new(server.server_addr().to_ip().unwrap().port(), "test-secret").unwrap();
    let thread = std::thread::spawn(move || {
        let mut pending = question_form("ses_a");
        pending["state"] = json!({"status":"pending"});
        let mut foreign = question_form("ses_b");
        foreign["state"] = json!({"status":"pending"});
        for (method, url, response) in [
            (
                Method::Get,
                "/api/session/ses_a/form",
                Some(json!({"data":[pending, foreign]})),
            ),
            (
                Method::Get,
                "/api/session/ses_a/form/frm_test",
                Some(json!({"data":foreign})),
            ),
            (
                Method::Get,
                "/api/session/ses_a/form/frm_test",
                Some(json!({"data":pending})),
            ),
            (
                Method::Get,
                "/api/session/ses_a/form/frm_test",
                Some(json!({"data":pending})),
            ),
            (Method::Post, "/api/session/ses_a/form/frm_test/reply", None),
            (
                Method::Get,
                "/api/session/ses_a/form/frm_test",
                Some(json!({"data":pending})),
            ),
            (Method::Delete, "/api/session/ses_a/form/frm_test", None),
        ] {
            let mut request = server
                .recv_timeout(Duration::from_secs(4))
                .unwrap()
                .unwrap();
            assert_eq!(request.url(), url);
            assert_eq!(request.method(), &method);
            if let Some(response) = response {
                request
                    .respond(Response::from_string(response.to_string()).with_header(
                        Header::from_bytes("Content-Type", "application/json").unwrap(),
                    ))
                    .unwrap();
            } else {
                if method == Method::Post {
                    let body: serde_json::Value =
                        serde_json::from_reader(request.as_reader()).unwrap();
                    assert_eq!(
                        body,
                        json!({"answer":{"q0":"Small","q1":["Library","Office"]}})
                    );
                }
                request.respond(Response::empty(204)).unwrap();
            }
        }
    });
    let forms = client.list_questions("ses_a").await.unwrap();
    assert_eq!(forms.len(), 1);
    assert_eq!(forms[0].id, "frm_test");
    assert!(client
        .reply_question("ses_a", "frm_/../", None)
        .await
        .is_err());
    assert!(client
        .reply_question("ses_a", "frm_test", None)
        .await
        .is_err());
    assert!(client
        .reply_question(
            "ses_a",
            "frm_test",
            Some([("q0".into(), vec!["one".into(), "two".into()])].into())
        )
        .await
        .is_err());
    client
        .reply_question(
            "ses_a",
            "frm_test",
            Some(
                [
                    ("q0".into(), vec!["Small".into()]),
                    ("q1".into(), vec!["Library".into(), "Office".into()]),
                ]
                .into(),
            ),
        )
        .await
        .unwrap();
    client
        .reply_question("ses_a", "frm_test", None)
        .await
        .unwrap();
    thread.join().unwrap();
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

#[test]
fn parses_an_inbox_event_with_an_attachment_above_the_ordinary_frame_limit() {
    let base64 = "A".repeat(1024 * 1024 + 4);
    let payload = json!({"type": "session.inbox.enqueued", "data": {
        "sessionID": "ses_a", "inboxID": "msg_a", "item": {
            "type": "user", "delivery": "queue", "payload": { "text": "", "files": [
                { "name": "sample.pdf", "mime": "application/pdf", "source": {"type": "inline"}, "data": base64 }
            ] }
        }
    }});
    let message = format!("data: {payload}\n\n");
    let mut decoder = api::SseFrames::default();
    let events = decoder.push(message.as_bytes()).unwrap();
    let Some(ChatEvent::InboxQueued(input)) = decode_event(&events[0], "ses_a") else {
        panic!("expected the queued attachment event");
    };
    let projected = serde_json::to_value(input).unwrap();
    assert_eq!(projected["files"][0]["name"], "sample.pdf");
    assert_eq!(
        projected["files"][0]["data"],
        payload["data"]["item"]["payload"]["files"][0]["data"]
    );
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
    run_stream_fixture(StreamFixture::Connected).await;
}

#[tokio::test]
async fn restores_pending_questions_after_an_event_stream_disconnect() {
    run_stream_fixture(StreamFixture::PendingQuestion).await;
}

#[tokio::test]
async fn finishes_after_reconnecting_to_a_turn_that_ended_during_the_gap() {
    run_stream_fixture(StreamFixture::Ended).await;
}

#[derive(Clone, Copy, PartialEq)]
enum StreamFixture {
    Connected,
    PendingQuestion,
    Ended,
}

async fn run_stream_fixture(scenario: StreamFixture) {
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
        assert!(instructions.contains("Answer general questions directly"));
        assert!(instructions.contains("ask which source to use before searching"));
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
        if scenario != StreamFixture::Connected {
            drop(event);
            let (mut reopened, _) = listener.accept().unwrap();
            assert!(read_request(&reopened).0.starts_with("GET /api/event "));
            reopened.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"type\":\"server.connected\"}\n\n").unwrap();
            let (mut list, _) = listener.accept().unwrap();
            assert!(read_request(&list)
                .0
                .starts_with("GET /api/session/ses_a/form "));
            if scenario == StreamFixture::Ended {
                respond_json(&mut list, r#"{"data":[]}"#);
                let (mut active, _) = listener.accept().unwrap();
                assert!(read_request(&active)
                    .0
                    .starts_with("GET /api/session/active "));
                respond_json(&mut active, r#"{"data":{}}"#);
                return;
            }
            respond_json(
                &mut list,
                &json!({"data":[question_form("ses_a")]}).to_string(),
            );
            reopened.write_all(b"data: {\"type\":\"form.replied\",\"data\":{\"id\":\"frm_test\",\"sessionID\":\"ses_a\"}}\n\n").unwrap();
            event = reopened;
        }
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
    if scenario == StreamFixture::Ended {
        assert_eq!(
            emitted,
            [
                ChatEvent::Ready("msg_a".into()),
                ChatEvent::QuestionSnapshot(Vec::new()),
                ChatEvent::Done
            ]
        );
        return;
    }
    if scenario == StreamFixture::PendingQuestion {
        let ChatEvent::QuestionSnapshot(found) = &emitted[1] else {
            panic!("expected a recovered question, got {emitted:?}");
        };
        assert_eq!(
            found
                .iter()
                .map(|form| form.id.as_str())
                .collect::<Vec<_>>(),
            ["frm_test"]
        );
        assert_eq!(emitted[2], ChatEvent::QuestionResolved("frm_test".into()));
        emitted.drain(1..3);
    }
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
