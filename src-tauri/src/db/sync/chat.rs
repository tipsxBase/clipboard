use super::{super::Database, *};
use serde_json::{json, Value};

fn transcript(session: &Value, messages: &[Value]) -> Value {
    let mut seen = std::collections::HashSet::new();
    let mut turns = vec![];
    for message in messages {
        let Some(id) = message["id"].as_str() else {
            continue;
        };
        let role = message["type"].as_str().unwrap_or_default();
        let text = match role {
            "user" => message["text"].as_str().unwrap_or_default().to_string(),
            "assistant"
                if message["time"]["completed"].is_number() && message["error"].is_null() =>
            {
                message["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|p| p["type"] == "text")
                    .filter_map(|p| p["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            }
            _ => continue,
        };
        if !text.is_empty() && seen.insert(id) {
            turns.push(json!({"id":id,"role":role,"text":text}))
        }
    }
    json!({"title":session["title"].as_str().unwrap_or(""),"archived":session["time"]["archived"].is_number(),"messages":turns})
}

// Local source IDs must never be interpreted as a different device's row IDs.
fn references(c: &Connection, chat: &mut Value, send: bool) -> Res<()> {
    let re = regex::Regex::new(if send {
        r"(/knowledge\?source=|/\?clipboard=)([0-9]+)"
    } else {
        r"clipo-ref:(knowledge_items|history):([a-zA-Z0-9-]+)"
    })
    .unwrap();
    for message in chat["messages"]
        .as_array_mut()
        .ok_or("Invalid transcript")?
    {
        let text = message["text"].as_str().ok_or("Invalid message")?;
        let mut out = String::new();
        let mut pos = 0;
        for cap in re.captures_iter(text) {
            let m = cap.get(0).unwrap();
            out.push_str(&text[pos..m.start()]);
            let replacement = if send {
                let table = if &cap[1] == "/knowledge?source=" {
                    "knowledge_items"
                } else {
                    "history"
                };
                c.query_row(
                    "SELECT uuid FROM sync_identity WHERE entity=? AND local_id=?",
                    params![table, &cap[2]],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(sql)?
                .map(|id| format!("clipo-ref:{table}:{id}"))
            } else {
                let prefix = if &cap[1] == "knowledge_items" {
                    "/knowledge?source="
                } else {
                    "/?clipboard="
                };
                c.query_row(
                    "SELECT local_id FROM sync_identity WHERE entity=? AND uuid=?",
                    params![&cap[1], &cap[2]],
                    |r| r.get::<_, i64>(0),
                )
                .optional()
                .map_err(sql)?
                .map(|id| format!("{prefix}{id}"))
            };
            out.push_str(replacement.as_deref().unwrap_or("[source unavailable]"));
            pos = m.end();
        }
        out.push_str(&text[pos..]);
        message["text"] = Value::String(out);
    }
    Ok(())
}
impl Database {
    pub fn stage_chat(&self, session: &Value, messages: &[Value]) -> Res<()> {
        let origin = session["id"].as_str().ok_or("Invalid session")?;
        let mut snapshot = transcript(session, messages);
        let mut c = self.conn.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        references(&tx, &mut snapshot, true)?;
        let content = snapshot.to_string();
        let existing = tx
            .query_row(
                "SELECT uuid,body FROM sync_chat WHERE origin=?",
                [origin],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(sql)?;
        let id = existing
            .as_ref()
            .map(|(id, _)| id.clone())
            .unwrap_or_else(vault::random_id);
        let changed = existing.is_none_or(|(_, body)| body != content);
        tx.execute(
            "INSERT OR REPLACE INTO sync_chat VALUES(?,?,?)",
            params![id, content, origin],
        )
        .map_err(sql)?;
        tx.execute("INSERT INTO sync_outbox(repository,stream,entity,uuid,operation)
            SELECT repository,stream,'chat',?1,'upsert' FROM sync_active a WHERE stream='chat'
            AND (?2 OR NOT EXISTS(SELECT 1 FROM sync_head WHERE repository=a.repository AND uuid=?1))
            ON CONFLICT(repository,stream,uuid) DO UPDATE SET operation='upsert', revision=excluded.revision",params![id,changed]).map_err(sql)?;
        tx.commit().map_err(sql)
    }
    pub fn forget_chat(&self, origin: &str) -> Res<()> {
        let mut c = self.conn.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        tx.execute("INSERT INTO sync_outbox(repository,stream,entity,uuid,operation)
            SELECT repository,'chat','chat',uuid,'delete' FROM sync_state,sync_chat WHERE origin=?
            ON CONFLICT(repository,stream,uuid) DO UPDATE SET operation='delete', revision=excluded.revision",[origin]).map_err(sql)?;
        tx.execute("DELETE FROM sync_chat WHERE origin=?", [origin])
            .map_err(sql)?;
        tx.commit().map_err(sql)
    }
    pub fn received_chats(&self) -> Res<Vec<Value>> {
        let c = self.conn.lock().unwrap();
        let mut stmt = c
            .prepare("SELECT body FROM sync_chat WHERE origin IS NULL ORDER BY rowid DESC")
            .map_err(sql)?;
        let data = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(sql)?;
        data.map(|row| {
            let mut chat =
                serde_json::from_str(&row.map_err(sql)?).map_err(|_| "Invalid transcript")?;
            references(&c, &mut chat, false)?;
            Ok(chat)
        })
        .collect()
    }
}
#[test]
fn completed_text_only() {
    let user = json!({"id":"u","type":"user","text":"[[Note]]","files":["secret"]});
    let result = transcript(
        &json!({"title":"Title","time":{"archived":1},"model":"secret"}),
        &[
            user.clone(),
            user,
            json!({"id":"a","type":"assistant","content":[{"type":"text","text":"secret"}]}),
            json!({"id":"b","type":"assistant","time":{"completed":2},"content":[{"type":"tool","text":"secret"},{"type":"reasoning","text":"secret"},{"type":"text","text":"reply"}]}),
        ],
    );
    assert!(!result.to_string().contains("secret"));
    assert_eq!(result["messages"].as_array().unwrap().len(), 2);
    assert_eq!(result["messages"][0]["text"], "[[Note]]");
    assert_eq!(result["archived"], true);
}
