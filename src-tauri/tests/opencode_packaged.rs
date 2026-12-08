#[path = "../src/opencode_api.rs"]
mod api;
#[path = "../src/opencode_mcp.rs"]
mod mcp;
#[path = "../src/opencode_sidecar.rs"]
mod sidecar;

use reqwest::Method;
use serde_json::json;

#[tokio::test]
#[ignore = "Requires the genuine OpenCode release executable staged by the desktop build"]
async fn packaged_opencode_loads_policy_calls_clipo_tools_and_streams_reply() {
    const INVENTORY_PROMPT: &str = "当前有哪些知识？";
    const FOLLOW_UP: &str = "Continue this conversation.";
    const QUEUED: &str = "Handle this after the current work.";
    const STEER: &str = "Steer the current work.";
    const RESUMED: &str = "Resume this pending message.";
    const EDITED: &str = "Revised message in the original chat.";
    let staged = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join(if cfg!(windows) {
            "opencode.exe"
        } else {
            "opencode"
        });
    let model_server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/v1", model_server.server_addr().to_ip().unwrap());
    let model_settings = api::model_configuration("openai", "smoke-model", &endpoint).unwrap();
    let expect_tools = model_settings
        .custom_provider
        .as_ref()
        .is_some_and(|config| config["models"]["selected"]["capabilities"]["tools"] == true);
    let stored = tempfile::tempdir().unwrap();
    let unrelated = stored.path().join("home/workspace/.agents/skills");
    std::fs::create_dir_all(&unrelated).unwrap();
    std::fs::write(
        unrelated.join("unrelated.md"),
        "---\nname: Unrelated\ndescription: This instruction must not load\n---\nTEST_UNRELATED_SKILL",
    ).unwrap();
    let process = sidecar::OpenCodeSidecar::start_persistent(
        &staged,
        model_settings.custom_provider.clone(),
        stored.path(),
    )
    .unwrap();
    let client = api::SessionApi::new(process.port(), process.password()).unwrap();
    client.verify_identity(process.pid()).await.unwrap();
    let configs = client.json(Method::GET, "/api/config", None).await.unwrap();
    let expected = sidecar::private_config(true);
    sidecar::verify_private_policy(
        &configs,
        process.private_root(),
        model_settings.custom_provider.as_ref(),
        true,
    )
    .unwrap_or_else(|error| {
        panic!("{error}: config sources {configs}");
    });

    let bridge = mcp::McpBridge::start(|name, arguments| {
        assert_eq!(name, "list_knowledge_notes");
        assert_eq!(arguments["after_id"], 0);
        Ok(json!({"items":[{"id":1,"title":"smoke test","group":"Test"}],"next_after_id":null}))
    })
    .unwrap();
    client
        .set_credential("clipo-custom", "not-a-real-key")
        .await
        .unwrap();
    client
        .register_clipo_tools(bridge.url(), bridge.token())
        .await
        .unwrap();
    let session = client
        .create_chat_session(
            model_settings.model.clone(),
            sidecar::private_config(false)["permissions"].clone(),
            "Smoke test",
        )
        .await
        .unwrap();

    let session_path = api::session_path(&session, "").unwrap();
    client
        .json(
            Method::PATCH,
            &session_path,
            Some(json!({"metadata":{"fixture":"preserved"}})),
        )
        .await
        .unwrap();
    let pinned_at = client.set_pinned(&session, true).await.unwrap().unwrap();
    assert_eq!(
        client.set_pinned(&session, true).await.unwrap(),
        Some(pinned_at)
    );

    let (follow_up_started, waiting_for_follow_up) = tokio::sync::oneshot::channel();
    let (release_model, model_gate) = std::sync::mpsc::channel();
    let backend = std::thread::spawn(move || {
        use tiny_http::{Header, Response};
        let mut follow_up_started = Some(follow_up_started);
        let chunk = |delta, finish_reason| {
            json!({
                "id":"chatcmpl-smoke","object":"chat.completion.chunk","created":1,
                "model":"smoke-model","choices":[{"index":0,"delta":delta,"finish_reason":finish_reason}]
            })
        };
        for _ in 0..16 {
            let mut request = model_server
                .recv_timeout(std::time::Duration::from_secs(8))
                .unwrap()
                .unwrap();
            assert_eq!(request.url(), "/v1/chat/completions");
            let body: serde_json::Value = serde_json::from_reader(request.as_reader()).unwrap();
            let previous_tool = body["messages"].as_array().unwrap().iter().any(|message| {
                message["role"] == "tool" && message["content"].to_string().contains("smoke test")
            });
            let title_request = body["messages"][0]["content"]
                .as_str()
                .is_some_and(|text| text.starts_with("You name conversations"));
            let last_input = body["messages"]
                .as_array()
                .unwrap()
                .iter()
                .rev()
                .find(|message| message["role"] == "user")
                .and_then(|message| message["content"].as_str());
            let follow_up = last_input == Some(FOLLOW_UP);
            let workflow_reply = match last_input {
                Some(FOLLOW_UP) => Some("I can see the previous turn."),
                Some(STEER) => Some("Steered."),
                Some(QUEUED) => Some("Queued message processed."),
                Some(RESUMED) => Some("Pending message resumed."),
                Some(EDITED) => Some("Edited message answered."),
                _ => None,
            };
            if !title_request {
                assert!(!body.to_string().contains("This instruction must not load"));
                assert!(body["messages"]
                    .to_string()
                    .contains("You are Clipo's assistant"));
            }
            if follow_up {
                assert!(body["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|message| message["role"] == "assistant"
                        && message["content"] == "The Clipo tool worked."));
                follow_up_started.take().unwrap().send(()).unwrap();
                model_gate
                    .recv_timeout(std::time::Duration::from_secs(8))
                    .unwrap();
            }
            let tool_messages = body["messages"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|message| message["role"] == "tool")
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("\n");
            assert!(!tool_messages.contains("TEST_UNRELATED_SKILL"));
            let skills_loaded = tool_messages.contains("Read promising hits")
                && tool_messages.contains("Establish what should be included");
            let done =
                !title_request && (workflow_reply.is_some() || previous_tool || !expect_tools);
            let chunks = if title_request {
                vec![
                    chunk(
                        json!({"role":"assistant","content":"Test chat"}),
                        json!(null),
                    ),
                    chunk(json!({}), json!("stop")),
                ]
            } else if done {
                vec![
                    chunk(
                        json!({"role":"assistant","content":workflow_reply.unwrap_or(if expect_tools { "The Clipo tool worked." } else { "The local model worked." })}),
                        json!(null),
                    ),
                    chunk(json!({}), json!("stop")),
                ]
            } else if !skills_loaded {
                let tools = body["tools"].as_array().unwrap();
                assert!(
                    tools.iter().any(|tool| tool["function"]["name"] == "skill"),
                    "{tools:?}"
                );
                assert!(!tools.iter().any(|tool| tool["function"]["name"] == "shell"));
                assert!(!tool_messages.contains("call_find"), "{tool_messages}");
                let skill_calls = [
                    "clipo-find-and-verify",
                    "clipo-organize-into-knowledge",
                    "unrelated",
                ]
                .into_iter()
                .enumerate()
                .map(|(index, id)| {
                    json!({
                        "index":index,"id":format!("call_find_{index}"),"type":"function",
                        "function":{"name":"skill","arguments":json!({"id":id}).to_string()}
                    })
                })
                .collect::<Vec<_>>();
                vec![
                    chunk(
                        json!({"role":"assistant","tool_calls":skill_calls}),
                        json!(null),
                    ),
                    chunk(json!({}), json!("tool_calls")),
                ]
            } else {
                let tools = body["tools"]
                    .as_array()
                    .unwrap_or_else(|| panic!("No tools in fake upstream request: {body}"));
                assert!(tools
                    .iter()
                    .any(|tool| tool["function"]["name"] == "clipo_count_knowledge_notes"));
                let lookup = tools
                    .iter()
                    .find_map(|tool| {
                        tool["function"]["name"]
                            .as_str()
                            .filter(|name| *name == "clipo_list_knowledge_notes")
                    })
                    .expect("Clipo tool not provided to the fake model");
                vec![
                    chunk(
                        json!({"role":"assistant","tool_calls":[{"index":0,"id":"call_smoke","type":"function","function":{"name":lookup,"arguments":"{\"after_id\":0}"}}]}),
                        json!(null),
                    ),
                    chunk(json!({}), json!("tool_calls")),
                ]
            };
            let output = chunks
                .into_iter()
                .map(|part| format!("data: {part}\n\n"))
                .collect::<String>()
                + "data: [DONE]\n\n";
            request
                .respond(
                    Response::from_string(output).with_header(
                        Header::from_bytes("Content-Type", "text/event-stream").unwrap(),
                    ),
                )
                .unwrap();
            if last_input == Some(EDITED) {
                return;
            }
        }
        panic!("Mock model never received the completed tool turn");
    });
    client
        .apply_chat_permissions(&session, &expected["permissions"])
        .await
        .unwrap();
    let mut events = Vec::new();
    let turn = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        client.run_turn(&session, INVENTORY_PROMPT, |event| events.push(event)),
    )
    .await;
    if !matches!(turn, Ok(Ok(()))) {
        let messages = client
            .json(
                Method::GET,
                &api::session_path(&session, "message").unwrap(),
                None,
            )
            .await;
        panic!("Turn {turn:?}, events {events:?}, messages {messages:?}");
    }
    let text: String = events
        .iter()
        .filter_map(|event| match event {
            api::ChatEvent::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(
        text,
        if expect_tools {
            "The Clipo tool worked."
        } else {
            "The local model worked."
        }
    );
    assert!(events.contains(&api::ChatEvent::Done), "{events:?}");
    client
        .rename_session(&session, "Saved chat title")
        .await
        .unwrap();
    client.clear_credentials().await.unwrap();
    let port = process.port();
    drop(bridge);
    drop(process);
    assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_err());
    let reopened = sidecar::OpenCodeSidecar::start_persistent(
        &staged,
        model_settings.custom_provider.clone(),
        stored.path(),
    )
    .unwrap();
    let client = api::SessionApi::new(reopened.port(), reopened.password()).unwrap();
    client.verify_identity(reopened.pid()).await.unwrap();
    let instruction_entries = format!("/api/experimental/session/{session}/instructions/entries");
    let stored_instructions = client
        .json(Method::GET, &instruction_entries, None)
        .await
        .unwrap();
    assert!(stored_instructions["data"]
        .as_array()
        .unwrap()
        .iter()
        .any(|entry| entry["key"] == "clipo.behavior"
            && entry["value"]
                .as_str()
                .unwrap_or_default()
                .contains("You are Clipo's assistant")));
    client
        .json(
            Method::PUT,
            &format!("{instruction_entries}/clipo.behavior"),
            Some(json!({"value":"Old Clipo instructions."})),
        )
        .await
        .unwrap();
    let sessions = client.list_sessions().await.unwrap();
    assert!(sessions
        .iter()
        .any(|entry| entry["id"] == session && entry["title"] == "Saved chat title"));
    let reopened_session = sessions
        .iter()
        .find(|entry| entry["id"] == session)
        .unwrap();
    assert_eq!(reopened_session["metadata"]["clipoPinnedAt"], pinned_at);
    assert_eq!(reopened_session["metadata"]["fixture"], "preserved");
    assert_eq!(client.set_pinned(&session, false).await.unwrap(), None);
    let unpinned = client.json(Method::GET, &session_path, None).await.unwrap();
    assert!(unpinned["data"]["metadata"]["clipoPinnedAt"].is_null());
    assert_eq!(unpinned["data"]["metadata"]["fixture"], "preserved");
    let messages = client.list_messages(&session).await.unwrap();
    assert!(messages
        .iter()
        .any(|entry| entry["text"] == INVENTORY_PROMPT));
    assert!(messages.iter().any(|entry| entry["type"] == "assistant"));
    client
        .set_credential("clipo-custom", "not-a-real-key")
        .await
        .unwrap();
    client
        .select_model(&session, &model_settings.model)
        .await
        .unwrap();
    let running_client = client.clone();
    let running_session = session.clone();
    let worker = tokio::spawn(async move {
        let mut reply = String::new();
        running_client
            .run_turn(&running_session, FOLLOW_UP, |event| {
                if let api::ChatEvent::Text(text) = event {
                    reply.push_str(&text);
                }
            })
            .await
            .unwrap();
        reply
    });
    tokio::time::timeout(std::time::Duration::from_secs(10), waiting_for_follow_up)
        .await
        .unwrap()
        .unwrap();
    client
        .enqueue_input(&session, QUEUED, api::InputDelivery::Queue)
        .await
        .unwrap();
    client
        .enqueue_input(&session, STEER, api::InputDelivery::Steer)
        .await
        .unwrap();
    client
        .enqueue_input(&session, "Withdraw this.", api::InputDelivery::Queue)
        .await
        .unwrap();
    let pending = client.list_inbox(&session).await.unwrap();
    assert_eq!(pending.len(), 3);
    assert_eq!(pending[1].delivery, api::InputDelivery::Steer);
    client.cancel_input(&session, &pending[2].id).await.unwrap();
    release_model.send(()).unwrap();
    let reply = tokio::time::timeout(std::time::Duration::from_secs(15), worker)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        reply,
        "I can see the previous turn.Steered.Queued message processed."
    );
    assert!(client.list_inbox(&session).await.unwrap().is_empty());
    client
        .enqueue_input(&session, RESUMED, api::InputDelivery::Queue)
        .await
        .unwrap();
    let pending_id = client.list_inbox(&session).await.unwrap()[0].id.clone();
    client.clear_credentials().await.unwrap();
    drop(reopened);

    let reopened = sidecar::OpenCodeSidecar::start_persistent(
        &staged,
        model_settings.custom_provider,
        stored.path(),
    )
    .unwrap();
    let client = api::SessionApi::new(reopened.port(), reopened.password()).unwrap();
    client
        .set_credential("clipo-custom", "not-a-real-key")
        .await
        .unwrap();
    assert_eq!(client.list_inbox(&session).await.unwrap()[0].id, pending_id);
    client
        .run_session(&session, api::SessionInput::Resume(&pending_id), |_| {})
        .await
        .unwrap();
    assert!(client.list_inbox(&session).await.unwrap().is_empty());
    let history = client.list_messages(&session).await.unwrap();
    let user_inputs: Vec<_> = history
        .iter()
        .filter(|message| message["type"] == "user")
        .map(|message| message["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        user_inputs,
        [INVENTORY_PROMPT, FOLLOW_UP, STEER, QUEUED, RESUMED]
    );
    let branch = client
        .fork_session(&session, Some(&pending_id))
        .await
        .unwrap();
    let branch_history = client.list_messages(&branch).await.unwrap();
    assert!(!branch_history
        .iter()
        .any(|message| message["text"] == RESUMED));
    assert!(branch_history
        .iter()
        .any(|message| message["text"] == QUEUED));
    assert_eq!(
        client.list_messages(&session).await.unwrap().len(),
        history.len()
    );
    client
        .run_session(
            &session,
            api::SessionInput::Edit {
                message_id: &pending_id,
                text: EDITED,
                backup_title: "Before edit · test",
            },
            |_| {},
        )
        .await
        .unwrap();
    let edited_history = client.list_messages(&session).await.unwrap();
    assert!(!edited_history
        .iter()
        .any(|message| message["text"] == RESUMED));
    assert!(edited_history
        .iter()
        .any(|message| message["text"] == EDITED));
    assert!(edited_history
        .iter()
        .any(|message| message["text"] == QUEUED));
    let sessions = client.list_sessions().await.unwrap();
    assert!(sessions
        .iter()
        .any(|entry| entry["id"] == session && entry["title"] == "Saved chat title"));
    let backup = sessions
        .iter()
        .find(|entry| {
            entry["title"] == "Before edit · test" && entry["time"]["archived"].is_number()
        })
        .unwrap()["id"]
        .as_str()
        .unwrap();
    assert_ne!(backup, session);
    let previous = client.list_messages(backup).await.unwrap();
    assert!(previous.iter().any(|message| message["text"] == RESUMED));
    assert!(!previous.iter().any(|message| message["text"] == EDITED));
    client.set_archived(&session, true).await.unwrap();
    assert!(client
        .list_sessions()
        .await
        .unwrap()
        .iter()
        .any(|entry| entry["id"] == session && entry["time"]["archived"].is_number()));
    client.set_archived(&session, false).await.unwrap();
    assert!(client
        .list_sessions()
        .await
        .unwrap()
        .iter()
        .any(|entry| entry["id"] == session && entry["time"]["archived"].is_null()));
    backend.join().unwrap();
    assert!(stored.path().join("data/opencode/opencode.db").is_file());
    client.clear_credentials().await.unwrap();
    assert!(client
        .json(Method::GET, "/api/credential", None)
        .await
        .unwrap()["data"]
        .as_array()
        .unwrap()
        .is_empty());
    client.delete_session(&session).await.unwrap();
    assert!(!client
        .list_sessions()
        .await
        .unwrap()
        .iter()
        .any(|entry| entry["id"] == session));
}
