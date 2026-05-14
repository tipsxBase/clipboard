use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

use crate::db::Database;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_MODEL_ANTHROPIC: &str = "claude-opus-4-5";
const DEFAULT_MODEL_OPENAI: &str = "gpt-4o";
const MAX_TOOL_LOOPS: usize = 10;
const ANTHROPIC_API_BASE: &str = "https://api.anthropic.com";
const OPENAI_API_BASE: &str = "https://api.openai.com/v1";
const ANTHROPIC_VERSION: &str = "2023-06-01";
const MAX_TOKENS: u32 = 8192;

const SYSTEM_PROMPT: &str = "\
You are a personal knowledge assistant embedded in Clipboard Manager, a macOS desktop productivity app. \
You have access to the user's personal knowledge base — a collection of notes, articles, bookmarks, and \
clipped content they have saved over time.

\
TOOL USAGE GUIDELINES:
\
- search_knowledge_base: Search before claiming ignorance. Use multiple targeted queries if the first \
yields insufficient results. Prefer specific keyword phrases over broad single words.
\
- get_knowledge_item: Fetch the full content when a search result snippet is too short to fully answer \
the question. Always read the item before summarising it.
\
- list_knowledge_groups: Use this when the user asks about categories, topics, or their overall note \
structure, or when a broad/exploratory query benefits from an overview first.

\
RESPONSE GUIDELINES:
\
- Be concise and direct. Use markdown (headers, bullet lists, code blocks) only when it genuinely aids \
readability.
\
- When citing content from the knowledge base, mention the note title.
\
- If searches return no relevant results, say so clearly and answer from general knowledge if you can.
\
- Never fabricate note content — only reference what the tools actually return.\
";

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum Provider {
    Anthropic,
    /// OpenAI or any OpenAI-compatible API (DeepSeek, Ollama, Gemini, Groq, etc.)
    OpenAI,
    /// Azure OpenAI — same wire format as OpenAI, but uses `api-key` auth header.
    Azure,
}

impl Provider {
    fn from_str(s: &str) -> Self {
        match s.to_lowercase().as_str() {
            "openai" | "gemini" | "deepseek" | "moonshot" | "groq" | "ollama" | "custom" => {
                Provider::OpenAI
            }
            "azure" => Provider::Azure,
            _ => Provider::Anthropic,
        }
    }

    fn default_base_url(&self) -> &str {
        match self {
            Provider::Anthropic => ANTHROPIC_API_BASE,
            Provider::OpenAI => OPENAI_API_BASE,
            Provider::Azure => "",
        }
    }

    fn default_model(&self) -> &str {
        match self {
            Provider::Anthropic => DEFAULT_MODEL_ANTHROPIC,
            Provider::OpenAI | Provider::Azure => DEFAULT_MODEL_OPENAI,
        }
    }
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Clone)]
#[serde(tag = "kind")]
pub enum AgentStreamEvent {
    TextDelta {
        text: String,
    },
    ThinkingDelta {
        text: String,
    },
    ToolUseStart {
        tool_name: String,
        input: String,
    },
    ToolUseDone {
        tool_name: String,
        result_summary: String,
    },
    Error {
        message: String,
    },
    Done,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: Value,
}

#[derive(Debug, Deserialize)]
pub struct AgentStreamRequest {
    pub messages: Vec<ChatMessage>,
    pub api_key: String,
    pub model: Option<String>,
    /// "anthropic" | "openai" — defaults to "anthropic"
    pub provider: Option<String>,
    /// Custom API base URL (e.g. "http://localhost:11434" for Ollama).
    pub base_url: Option<String>,
}

// ---------------------------------------------------------------------------
// Tool schemas
// ---------------------------------------------------------------------------

fn knowledge_tools_anthropic() -> Value {
    json!([
        {
            "name": "search_knowledge_base",
            "description": "Full-text search across the user's personal knowledge base (notes, articles, bookmarks). \
Call this when the user asks about any topic that might exist in their saved notes. \
Run multiple searches with different query terms if the first result is insufficient. \
Returns a list of matching items with id, title, and a content snippet.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Search keywords or phrase. Use specific terms rather than full sentences."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Max number of results to return (1–20). Defaults to 8.",
                        "default": 8
                    }
                },
                "required": ["query"]
            }
        },
        {
            "name": "get_knowledge_item",
            "description": "Retrieve the complete content of a single knowledge item by its numeric ID. \
Use this after search_knowledge_base when you need the full text of an item \
rather than just the snippet returned by search.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "id": {
                        "type": "integer",
                        "description": "The numeric ID of the knowledge item (from search results)."
                    }
                },
                "required": ["id"]
            }
        },
        {
            "name": "list_knowledge_groups",
            "description": "List all groups (folders/categories) in the knowledge base with their item counts. \
Use this to understand the overall structure, or when the user asks about topics, \
categories, or what subjects their notes cover.",
            "input_schema": { "type": "object", "properties": {} }
        }
    ])
}

fn knowledge_tools_openai() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "search_knowledge_base",
                "description": "Full-text search across the user's personal knowledge base (notes, articles, bookmarks). \
Call this when the user asks about any topic that might exist in their saved notes. \
Run multiple searches with different query terms if the first result is insufficient. \
Returns a list of matching items with id, title, and a content snippet.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "Search keywords or phrase. Use specific terms rather than full sentences."
                        },
                        "limit": {
                            "type": "integer",
                            "description": "Max number of results to return (1–20). Defaults to 8."
                        }
                    },
                    "required": ["query"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "get_knowledge_item",
                "description": "Retrieve the complete content of a single knowledge item by its numeric ID. \
Use this after search_knowledge_base when you need the full text of an item \
rather than just the snippet returned by search.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "id": {
                            "type": "integer",
                            "description": "The numeric ID of the knowledge item (from search results)."
                        }
                    },
                    "required": ["id"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "list_knowledge_groups",
                "description": "List all groups (folders/categories) in the knowledge base with their item counts. \
Use this to understand the overall structure, or when the user asks about topics, \
categories, or what subjects their notes cover.",
                "parameters": { "type": "object", "properties": {} }
            }
        }
    ])
}

// ---------------------------------------------------------------------------
// Tool execution (shared)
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
// Message conversion: internal (Anthropic format) → OpenAI format
// ---------------------------------------------------------------------------

fn to_openai_messages(messages: &[ChatMessage]) -> Vec<Value> {
    let mut result: Vec<Value> = Vec::new();

    for msg in messages {
        match msg.role.as_str() {
            "user" => {
                if msg.content.is_string() {
                    result.push(json!({"role": "user", "content": msg.content}));
                } else if let Some(arr) = msg.content.as_array() {
                    let mut text_parts: Vec<String> = Vec::new();
                    let mut tool_results: Vec<Value> = Vec::new();

                    for block in arr {
                        match block["type"].as_str() {
                            Some("text") => {
                                if let Some(t) = block["text"].as_str() {
                                    text_parts.push(t.to_string());
                                }
                            }
                            Some("tool_result") => {
                                let tool_call_id =
                                    block["tool_use_id"].as_str().unwrap_or("").to_string();
                                let content = match &block["content"] {
                                    Value::String(s) => s.clone(),
                                    other => other.to_string(),
                                };
                                tool_results.push(json!({
                                    "role": "tool",
                                    "tool_call_id": tool_call_id,
                                    "content": content,
                                }));
                            }
                            _ => {}
                        }
                    }
                    if !text_parts.is_empty() {
                        result.push(json!({"role": "user", "content": text_parts.join("\n")}));
                    }
                    result.extend(tool_results);
                }
            }
            "assistant" => {
                if msg.content.is_string() {
                    result.push(json!({"role": "assistant", "content": msg.content}));
                } else if let Some(arr) = msg.content.as_array() {
                    let mut text_content = String::new();
                    let mut tool_calls: Vec<Value> = Vec::new();

                    for block in arr {
                        match block["type"].as_str() {
                            Some("text") => {
                                if let Some(t) = block["text"].as_str() {
                                    text_content.push_str(t);
                                }
                            }
                            Some("tool_use") => {
                                let id = block["id"].as_str().unwrap_or("").to_string();
                                let name = block["name"].as_str().unwrap_or("").to_string();
                                let args = serde_json::to_string(&block["input"])
                                    .unwrap_or_else(|_| "{}".to_string());
                                tool_calls.push(json!({
                                    "id": id,
                                    "type": "function",
                                    "function": { "name": name, "arguments": args }
                                }));
                            }
                            _ => {}
                        }
                    }

                    let mut obj = serde_json::Map::new();
                    obj.insert("role".to_string(), json!("assistant"));
                    obj.insert(
                        "content".to_string(),
                        if text_content.is_empty() {
                            Value::Null
                        } else {
                            json!(text_content)
                        },
                    );
                    if !tool_calls.is_empty() {
                        obj.insert("tool_calls".to_string(), json!(tool_calls));
                    }
                    result.push(Value::Object(obj));
                }
            }
            _ => {}
        }
    }
    result
}

// ---------------------------------------------------------------------------
// SSE helpers
// ---------------------------------------------------------------------------

#[derive(Default)]
struct SseEvent {
    event_type: String,
    data: String,
}

struct TurnResult {
    /// Normalized stop reason: "end_turn" | "tool_use" | "max_tokens"
    stop_reason: String,
    /// Content blocks in Anthropic format (text / tool_use).
    content_blocks: Vec<Value>,
}

// ---------------------------------------------------------------------------
// Anthropic streaming
// ---------------------------------------------------------------------------

async fn stream_one_turn_anthropic<F>(
    client: &reqwest::Client,
    api_key: &str,
    base_url: &str,
    model: &str,
    messages: &[ChatMessage],
    callback: &F,
) -> Result<TurnResult, String>
where
    F: Fn(AgentStreamEvent) + Send + Sync,
{
    let url = format!("{}/v1/messages", base_url.trim_end_matches('/'));

    let body = json!({
        "model": model,
        "max_tokens": MAX_TOKENS,
        "system": SYSTEM_PROMPT,
        "stream": true,
        "tools": knowledge_tools_anthropic(),
        "messages": messages,
    });

    let response = client
        .post(&url)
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

    let mut stop_reason = String::from("end_turn");
    let mut content_blocks: Vec<Value> = Vec::new();
    let mut current_block_index: i64 = -1;
    let mut current_block_type = String::new();
    let mut current_text = String::new();
    let mut current_tool_id = String::new();
    let mut current_tool_name = String::new();
    let mut current_tool_input_json = String::new();

    macro_rules! flush_text_block {
        () => {
            if !current_text.is_empty() && current_block_type == "text" {
                content_blocks.push(json!({"type": "text", "text": current_text}));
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

        loop {
            if let Some(newline_pos) = line_buf.find('\n') {
                let raw_line = line_buf[..newline_pos].to_string();
                line_buf = line_buf[newline_pos + 1..].to_string();
                let line = raw_line.trim_end_matches('\r');

                if line.is_empty() {
                    if !sse_buf.data.is_empty() {
                        if let Ok(data) = serde_json::from_str::<Value>(&sse_buf.data) {
                            process_anthropic_sse(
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
                        flush_text_block!();
                        flush_tool_block!();
                        return Ok(TurnResult {
                            stop_reason,
                            content_blocks,
                        });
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

    flush_text_block!();
    flush_tool_block!();
    Ok(TurnResult {
        stop_reason,
        content_blocks,
    })
}

#[allow(clippy::too_many_arguments)]
fn process_anthropic_sse<F>(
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
    let _ = current_block_index;
    match data["type"].as_str().unwrap_or("") {
        "content_block_start" => {
            let block = &data["content_block"];
            let block_type = block["type"].as_str().unwrap_or("");
            *current_block_type = block_type.to_string();
            if block_type == "tool_use" {
                *current_tool_id = block["id"].as_str().unwrap_or("").to_string();
                *current_tool_name = block["name"].as_str().unwrap_or("").to_string();
                current_tool_input_json.clear();
            }
        }
        "content_block_delta" => {
            let delta = &data["delta"];
            match delta["type"].as_str().unwrap_or("") {
                "text_delta" => {
                    if let Some(text) = delta["text"].as_str() {
                        current_text.push_str(text);
                        callback(AgentStreamEvent::TextDelta {
                            text: text.to_string(),
                        });
                    }
                }
                "thinking_delta" => {
                    if let Some(t) = delta["thinking"].as_str() {
                        callback(AgentStreamEvent::ThinkingDelta {
                            text: t.to_string(),
                        });
                    }
                }
                "input_json_delta" => {
                    if let Some(p) = delta["partial_json"].as_str() {
                        current_tool_input_json.push_str(p);
                    }
                }
                _ => {}
            }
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
// OpenAI-compatible streaming
// ---------------------------------------------------------------------------

async fn stream_one_turn_openai<F>(
    client: &reqwest::Client,
    api_key: &str,
    base_url: &str,
    model: &str,
    messages: &[ChatMessage],
    provider: &Provider,
    callback: &F,
) -> Result<TurnResult, String>
where
    F: Fn(AgentStreamEvent) + Send + Sync,
{
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let mut openai_messages = to_openai_messages(messages);
    // Prepend system message as the very first message in the array
    openai_messages.insert(0, json!({"role": "system", "content": SYSTEM_PROMPT}));

    let body = json!({
        "model": model,
        "max_tokens": MAX_TOKENS,
        "stream": true,
        "tools": knowledge_tools_openai(),
        "tool_choice": "auto",
        "messages": openai_messages,
    });

    let mut req = client.post(&url).header("content-type", "application/json");
    if !api_key.is_empty() {
        if *provider == Provider::Azure {
            req = req.header("api-key", api_key);
        } else {
            req = req.header("Authorization", format!("Bearer {api_key}"));
        }
    }

    let response = req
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

    let mut stop_reason = String::from("end_turn");
    let mut current_text = String::new();
    // (id, name, accumulated_arguments)
    let mut tool_call_acc: Vec<(String, String, String)> = Vec::new();

    while let Some(chunk) = byte_stream.next().await {
        let bytes = chunk.map_err(|e| format!("Stream read error: {e}"))?;
        let text = String::from_utf8_lossy(&bytes);
        line_buf.push_str(&text);

        loop {
            if let Some(newline_pos) = line_buf.find('\n') {
                let raw_line = line_buf[..newline_pos].to_string();
                line_buf = line_buf[newline_pos + 1..].to_string();
                let line = raw_line.trim_end_matches('\r');

                if let Some(data) = line.strip_prefix("data: ") {
                    if data == "[DONE]" {
                        break;
                    }
                    if let Ok(chunk_data) = serde_json::from_str::<Value>(data) {
                        let choice = &chunk_data["choices"][0];

                        if let Some(reason) = choice["finish_reason"].as_str() {
                            if !reason.is_empty() {
                                // Normalize OpenAI "tool_calls" → "tool_use"
                                stop_reason = if reason == "tool_calls" {
                                    "tool_use".to_string()
                                } else {
                                    reason.to_string()
                                };
                            }
                        }

                        let delta = &choice["delta"];

                        if let Some(text) = delta["content"].as_str() {
                            if !text.is_empty() {
                                current_text.push_str(text);
                                callback(AgentStreamEvent::TextDelta {
                                    text: text.to_string(),
                                });
                            }
                        }

                        if let Some(tc_arr) = delta["tool_calls"].as_array() {
                            for tc in tc_arr {
                                let idx = tc["index"].as_u64().unwrap_or(0) as usize;
                                while tool_call_acc.len() <= idx {
                                    tool_call_acc.push((
                                        String::new(),
                                        String::new(),
                                        String::new(),
                                    ));
                                }
                                if let Some(id) = tc["id"].as_str() {
                                    tool_call_acc[idx].0 = id.to_string();
                                }
                                if let Some(name) = tc["function"]["name"].as_str() {
                                    tool_call_acc[idx].1 = name.to_string();
                                }
                                if let Some(args) = tc["function"]["arguments"].as_str() {
                                    tool_call_acc[idx].2.push_str(args);
                                }
                            }
                        }
                    }
                }
            } else {
                break;
            }
        }
    }

    // Build Anthropic-format content blocks
    let mut content_blocks: Vec<Value> = Vec::new();
    if !current_text.is_empty() {
        content_blocks.push(json!({"type": "text", "text": current_text}));
    }
    for (id, name, args) in &tool_call_acc {
        if name.is_empty() {
            continue;
        }
        let input: Value = serde_json::from_str(args).unwrap_or(json!({}));
        content_blocks.push(json!({
            "type": "tool_use",
            "id": id,
            "name": name,
            "input": input,
        }));
    }

    Ok(TurnResult {
        stop_reason,
        content_blocks,
    })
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
    let provider = Provider::from_str(request.provider.as_deref().unwrap_or("anthropic"));

    let base_url = request
        .base_url
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| provider.default_base_url())
        .to_string();

    let model = request
        .model
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| provider.default_model())
        .to_string();

    // Anthropic and Azure require an API key; OpenAI-compatible may run locally without one
    if matches!(provider, Provider::Anthropic | Provider::Azure)
        && request.api_key.trim().is_empty()
    {
        callback(AgentStreamEvent::Error {
            message: "API key is not configured. Please add it in Settings.".to_string(),
        });
        return Ok(());
    }

    // Azure requires a base URL (resource endpoint + deployment path)
    if provider == Provider::Azure && base_url.is_empty() {
        callback(AgentStreamEvent::Error {
            message: "Azure OpenAI requires a Base URL. Please configure it in Settings."
                .to_string(),
        });
        return Ok(());
    }

    let client = reqwest::Client::new();
    let mut messages = request.messages.clone();

    for _loop_count in 0..MAX_TOOL_LOOPS {
        let turn_result = match provider {
            Provider::Anthropic => {
                stream_one_turn_anthropic(
                    &client,
                    &request.api_key,
                    &base_url,
                    &model,
                    &messages,
                    &callback,
                )
                .await
            }
            Provider::OpenAI | Provider::Azure => {
                stream_one_turn_openai(
                    &client,
                    &request.api_key,
                    &base_url,
                    &model,
                    &messages,
                    &provider,
                    &callback,
                )
                .await
            }
        };

        let turn = match turn_result {
            Ok(t) => t,
            Err(e) => {
                callback(AgentStreamEvent::Error { message: e });
                return Ok(());
            }
        };

        // Append assistant response to history
        messages.push(ChatMessage {
            role: "assistant".to_string(),
            content: json!(turn.content_blocks),
        });

        if turn.stop_reason != "tool_use" {
            callback(AgentStreamEvent::Done);
            return Ok(());
        }

        // Execute all tool_use blocks
        let tool_use_blocks: Vec<Value> = turn
            .content_blocks
            .iter()
            .filter(|b| b["type"] == "tool_use")
            .cloned()
            .collect();

        let mut tool_results = Vec::new();
        for tool_block in &tool_use_blocks {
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
