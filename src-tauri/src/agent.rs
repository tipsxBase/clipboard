use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

use crate::db::Database;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_MODEL: &str = "claude-opus-4-5";
const MAX_TOOL_LOOPS: usize = 10;
const ANTHROPIC_API_URL: &str = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION: &str = "2023-06-01";
const MAX_TOKENS: u32 = 4096;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/// Events emitted to the frontend during a streaming agent session.
#[derive(Debug, Serialize, Clone)]
#[serde(tag = "kind")]
pub enum AgentStreamEvent {
    /// Incremental text token.
    TextDelta { text: String },
    /// Incremental thinking/reasoning token.
    ThinkingDelta { text: String },
    /// Agent is about to execute a tool.
    ToolUseStart { tool_name: String, input: String },
    /// Tool execution completed.
    ToolUseDone { tool_name: String, result_summary: String },
    /// An error occurred.
    Error { message: String },
    /// Stream finished successfully.
    Done,
}

/// A single message in the multi-turn conversation history.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    /// Content can be a plain string or an array of content blocks.
    pub content: Value,
}

/// Parameters for `run_agent_stream`.
#[derive(Debug, Deserialize)]
pub struct AgentStreamRequest {
    /// Full conversation history (excluding the current user message which is
    /// appended from the `message` field below, but the frontend may also
    /// pass all messages including the last user message in `messages`).
    pub messages: Vec<ChatMessage>,
    pub api_key: String,
    pub model: Option<String>,
}

// ---------------------------------------------------------------------------
// Tool schemas
// ---------------------------------------------------------------------------

fn knowledge_tools() -> Value {
    json!([
        {
            "name": "search_knowledge_base",
            "description": "Search the user's personal knowledge base for relevant notes and articles using full-text search. Use this when the user asks about topics that might be in their notes.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "The search query to find relevant knowledge items"
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum number of results to return (1-20, default: 8)",
                        "default": 8
                    }
                },
                "required": ["query"]
            }
        },
        {
            "name": "get_knowledge_item",
            "description": "Get the full content of a specific knowledge item by its ID. Use this after search to read the complete note.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "id": {
                        "type": "integer",
                        "description": "The ID of the knowledge item"
                    }
                },
                "required": ["id"]
            }
        },
        {
            "name": "list_knowledge_groups",
            "description": "List all knowledge base groups/categories. Use this to understand how the user's knowledge is organized.",
            "input_schema": {
                "type": "object",
                "properties": {}
            }
        }
    ])
}

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

fn execute_tool(tool_name: &str, input: &Value, db: &Arc<Database>) -> Value {
    match tool_name {
        "search_knowledge_base" => {
            let query = input["query"].as_str().unwrap_or("");
            let limit = input["limit"].as_u64().unwrap_or(8).min(20) as usize;
            match db.search_knowledge(query, None, limit) {
                Ok(results) => json!(results),
                Err(e) => json!({"error": e.to_string()}),
            }
        }
        "get_knowledge_item" => {
            let id = input["id"].as_i64().unwrap_or(0);
            match db.get_knowledge_item(id) {
                Ok(Some(item)) => json!(item),
                Ok(None) => json!({"error": "item not found"}),
                Err(e) => json!({"error": e.to_string()}),
            }
        }
        "list_knowledge_groups" => match db.get_knowledge_groups() {
            Ok(groups) => json!(groups),
            Err(e) => json!({"error": e.to_string()}),
        },
        _ => json!({"error": format!("unknown tool: {}", tool_name)}),
    }
}

// ---------------------------------------------------------------------------
// SSE parsing helpers
// ---------------------------------------------------------------------------

#[derive(Default)]
struct SseEvent {
    event_type: String,
    data: String,
}

/// Collected result from one streaming turn.
struct TurnResult {
    /// stop_reason returned by the API ("end_turn" | "tool_use" | "max_tokens" etc.)
    stop_reason: String,
    /// The assistant content blocks for this turn, to be appended to the message history.
    content_blocks: Vec<Value>,
}

// ---------------------------------------------------------------------------
// Core streaming implementation
// ---------------------------------------------------------------------------

async fn stream_one_turn<F>(
    client: &reqwest::Client,
    api_key: &str,
    model: &str,
    messages: &[ChatMessage],
    callback: &F,
) -> Result<TurnResult, String>
where
    F: Fn(AgentStreamEvent) + Send + Sync,
{
    let body = json!({
        "model": model,
        "max_tokens": MAX_TOKENS,
        "stream": true,
        "tools": knowledge_tools(),
        "messages": messages,
    });

    let response = client
        .post(ANTHROPIC_API_URL)
        .header("x-api-key", api_key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    let status = response.status();
    if !status.is_success() {
        let err_body = response.text().await.unwrap_or_default();
        return Err(format!("API error {status}: {err_body}"));
    }

    let mut byte_stream = response.bytes_stream();
    let mut line_buf = String::new();
    let mut sse_buf = SseEvent::default();

    // Per-turn state
    let mut stop_reason = String::from("end_turn");
    let mut content_blocks: Vec<Value> = Vec::new();

    // Current streaming state per block index
    let mut current_block_index: i64 = -1;
    let mut current_block_type = String::new();
    let mut current_text = String::new();
    let mut current_tool_id = String::new();
    let mut current_tool_name = String::new();
    let mut current_tool_input_json = String::new();

    macro_rules! flush_text_block {
        () => {
            if !current_text.is_empty() && current_block_type == "text" {
                content_blocks.push(json!({
                    "type": "text",
                    "text": current_text
                }));
                current_text.clear();
            }
        };
    }

    macro_rules! flush_tool_block {
        () => {
            if current_block_type == "tool_use" && !current_tool_name.is_empty() {
                let input: Value = serde_json::from_str(&current_tool_input_json)
                    .unwrap_or_else(|_| json!({}));
                content_blocks.push(json!({
                    "type": "tool_use",
                    "id": current_tool_id,
                    "name": current_tool_name,
                    "input": input
                }));
                current_tool_id.clear();
                current_tool_name.clear();
                current_tool_input_json.clear();
            }
        };
    }

    while let Some(chunk) = byte_stream.next().await {
        let bytes = chunk.map_err(|e| format!("Stream read error: {e}"))?;
        let text = String::from_utf8_lossy(&bytes);
        line_buf.push_str(&text);

        // Process all complete lines from the buffer
        loop {
            if let Some(newline_pos) = line_buf.find('\n') {
                let raw_line = line_buf[..newline_pos].to_string();
                line_buf = line_buf[newline_pos + 1..].to_string();
                let line = raw_line.trim_end_matches('\r');

                if line.is_empty() {
                    // Empty line = end of SSE event
                    if !sse_buf.data.is_empty() {
                        if let Ok(data) = serde_json::from_str::<Value>(&sse_buf.data) {
                            process_sse_data(
                                &sse_buf.event_type,
                                &data,
                                callback,
                                &mut stop_reason,
                                &mut current_block_index,
                                &mut current_block_type,
                                &mut current_text,
                                &mut current_tool_id,
                                &mut current_tool_name,
                                &mut current_tool_input_json,
                            );
                        }
                    }
                    sse_buf = SseEvent::default();
                } else if let Some(data) = line.strip_prefix("data: ") {
                    if data == "[DONE]" {
                        // Flush any remaining block
                        flush_text_block!();
                        flush_tool_block!();
                        return Ok(TurnResult { stop_reason, content_blocks });
                    }
                    sse_buf.data = data.to_string();
                } else if let Some(event) = line.strip_prefix("event: ") {
                    sse_buf.event_type = event.to_string();
                }
            } else {
                break;
            }
        }
    }

    // Flush remaining blocks at stream end
    flush_text_block!();
    flush_tool_block!();

    Ok(TurnResult { stop_reason, content_blocks })
}

#[allow(clippy::too_many_arguments)]
fn process_sse_data<F>(
    event_type: &str,
    data: &Value,
    callback: &F,
    stop_reason: &mut String,
    current_block_index: &mut i64,
    current_block_type: &mut String,
    current_text: &mut String,
    current_tool_id: &mut String,
    current_tool_name: &mut String,
    current_tool_input_json: &mut String,
) where
    F: Fn(AgentStreamEvent),
{
    let data_type = data["type"].as_str().unwrap_or("");

    match data_type {
        "content_block_start" => {
            let index = data["index"].as_i64().unwrap_or(0);
            *current_block_index = index;
            let block = &data["content_block"];
            let block_type = block["type"].as_str().unwrap_or("");
            *current_block_type = block_type.to_string();

            if block_type == "tool_use" {
                *current_tool_id = block["id"].as_str().unwrap_or("").to_string();
                *current_tool_name = block["name"].as_str().unwrap_or("").to_string();
                current_tool_input_json.clear();
            } else if block_type == "text" {
                // text block starting
            }
        }
        "content_block_delta" => {
            let delta = &data["delta"];
            let delta_type = delta["type"].as_str().unwrap_or("");

            match delta_type {
                "text_delta" => {
                    if let Some(text) = delta["text"].as_str() {
                        current_text.push_str(text);
                        callback(AgentStreamEvent::TextDelta {
                            text: text.to_string(),
                        });
                    }
                }
                "thinking_delta" => {
                    if let Some(thinking) = delta["thinking"].as_str() {
                        callback(AgentStreamEvent::ThinkingDelta {
                            text: thinking.to_string(),
                        });
                    }
                }
                "input_json_delta" => {
                    if let Some(partial) = delta["partial_json"].as_str() {
                        current_tool_input_json.push_str(partial);
                    }
                }
                _ => {}
            }
        }
        "content_block_stop" => {
            // Block finished; flush will happen when we need the value
            let _ = current_block_index;
        }
        "message_delta" => {
            if let Some(reason) = data["delta"]["stop_reason"].as_str() {
                *stop_reason = reason.to_string();
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

pub async fn run_agent_stream<F>(
    request: AgentStreamRequest,
    db: Arc<Database>,
    callback: F,
) -> Result<(), String>
where
    F: Fn(AgentStreamEvent) + Send + Sync,
{
    if request.api_key.trim().is_empty() {
        callback(AgentStreamEvent::Error {
            message: "Anthropic API key is not configured. Please add it in Settings.".to_string(),
        });
        return Ok(());
    }

    let model = request
        .model
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_MODEL);

    let client = reqwest::Client::new();
    let mut messages = request.messages.clone();

    for _loop_count in 0..MAX_TOOL_LOOPS {
        let turn = match stream_one_turn(&client, &request.api_key, model, &messages, &callback).await {
            Ok(t) => t,
            Err(e) => {
                callback(AgentStreamEvent::Error { message: e });
                return Ok(());
            }
        };

        // Add the assistant's response to the history
        messages.push(ChatMessage {
            role: "assistant".to_string(),
            content: json!(turn.content_blocks),
        });

        if turn.stop_reason != "tool_use" {
            // End turn — we're done
            callback(AgentStreamEvent::Done);
            return Ok(());
        }

        // Collect all tool_use blocks and execute them
        let tool_use_blocks: Vec<&Value> = turn
            .content_blocks
            .iter()
            .filter(|b| b["type"] == "tool_use")
            .collect();

        let mut tool_results = Vec::new();
        for tool_block in tool_use_blocks {
            let tool_id = tool_block["id"].as_str().unwrap_or("").to_string();
            let tool_name = tool_block["name"].as_str().unwrap_or("").to_string();
            let tool_input = &tool_block["input"];

            callback(AgentStreamEvent::ToolUseStart {
                tool_name: tool_name.clone(),
                input: tool_input.to_string(),
            });

            let result = execute_tool(&tool_name, tool_input, &db);
            let result_summary = summarize_tool_result(&tool_name, &result);

            callback(AgentStreamEvent::ToolUseDone {
                tool_name: tool_name.clone(),
                result_summary: result_summary.clone(),
            });

            tool_results.push(json!({
                "type": "tool_result",
                "tool_use_id": tool_id,
                "content": result.to_string(),
            }));
        }

        // Append tool results as the next user message
        messages.push(ChatMessage {
            role: "user".to_string(),
            content: json!(tool_results),
        });
    }

    // Exceeded max loops
    callback(AgentStreamEvent::Error {
        message: "Agent loop exceeded maximum iterations.".to_string(),
    });
    Ok(())
}

fn summarize_tool_result(tool_name: &str, result: &Value) -> String {
    if let Some(err) = result["error"].as_str() {
        return format!("Error: {err}");
    }
    match tool_name {
        "search_knowledge_base" => {
            let count = result.as_array().map(|a| a.len()).unwrap_or(0);
            format!("Found {count} results")
        }
        "get_knowledge_item" => {
            let title = result["title"].as_str().unwrap_or("item");
            format!("Retrieved: {title}")
        }
        "list_knowledge_groups" => {
            let count = result.as_array().map(|a| a.len()).unwrap_or(0);
            format!("{count} groups")
        }
        _ => "Done".to_string(),
    }
}
