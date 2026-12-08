#[path = "../src/opencode_mcp.rs"]
mod mcp;

use serde_json::json;

#[test]
fn unknown_tools_never_reach_the_dispatcher() {
    let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"shell","arguments":{}}});
    let reply = mcp::rpc(request, |_, _| panic!("unexpected dispatch")).unwrap();
    assert_eq!(reply["result"]["isError"], true);
}

#[test]
fn caller_only_sees_the_registered_clipo_tools() {
    let reply = mcp::rpc(
        json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
        |_, _| panic!("unexpected dispatch"),
    )
    .unwrap();
    let tools = reply["result"]["tools"].as_array().unwrap();
    let names: Vec<_> = tools
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "search_clipboard",
            "get_clipboard_text",
            "search_knowledge",
            "count_knowledge_notes",
            "list_knowledge_notes",
            "get_knowledge",
            "list_knowledge_groups",
            "create_knowledge",
            "update_knowledge",
            "copy_text"
        ]
    );
    let schema = &tools[0]["inputSchema"];
    assert_eq!(schema["required"], json!(["query"]));
    assert_eq!(schema["properties"]["collection"]["type"], "string");
}

#[test]
fn requires_typed_params_and_returns_the_actual_tool_result() {
    let request = |id| json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_knowledge","arguments":{"id":id}}});
    let bad = mcp::rpc(request(json!(-1)), |_, _| panic!("invalid id dispatched")).unwrap();
    assert_eq!(bad["result"]["isError"], true);
    let good = mcp::rpc(request(json!(4)), |tool, args| {
        assert_eq!(tool, "get_knowledge");
        assert_eq!(args["id"], 4);
        Ok(json!({"title":"笔记"}))
    })
    .unwrap();
    assert_eq!(good["id"], 3);
    assert_eq!(good["result"]["structuredContent"]["title"], "笔记");
}

#[tokio::test]
async fn the_loopback_bridge_rejects_requests_without_its_private_token() {
    let bridge = mcp::McpBridge::start(|_, _| Ok(json!({"title":"test"}))).unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let payload = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_knowledge","arguments":{"id":2}}});
    let unauthenticated = client
        .post(bridge.url())
        .json(&payload)
        .send()
        .await
        .unwrap();
    assert_eq!(unauthenticated.status(), reqwest::StatusCode::UNAUTHORIZED);
    let authenticated = client
        .post(bridge.url())
        .bearer_auth(bridge.token())
        .json(&payload)
        .send()
        .await
        .unwrap();
    assert_eq!(authenticated.status(), reqwest::StatusCode::OK);
    assert_eq!(
        authenticated.json::<serde_json::Value>().await.unwrap()["result"]["structuredContent"]
            ["title"],
        "test"
    );
}
