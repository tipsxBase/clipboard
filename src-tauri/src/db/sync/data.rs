use super::super::Database;
use super::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;
pub type Clock = BTreeMap<String, u64>;

#[derive(Serialize, Deserialize, Clone)]
pub struct Event {
    pub table: String,
    pub uuid: String,
    pub body: Value,
    pub clock: Clock,
    pub writer: String,
}
fn columns(table: &str) -> Res<&'static str> {
    Ok(match table {
        "knowledge_items"=>"title summary content source_kind status created_at updated_at word_count tags trash_expires_at",
        "knowledge_groups"|"collections"=>"name created_at updated_at icon color sort_order",
        "history"=>"content kind timestamp is_pinned source_app data_type note is_snippet",
        _=>return Err("Unknown entity".into())
    })
}
fn parent(table: &str) -> Option<(&'static str, &'static str)> {
    match table {
        "knowledge_items" => Some(("knowledge_groups", "knowledge_group_id")),
        "history" => Some(("collections", "collection_id")),
        _ => None,
    }
}
fn body(c: &Connection, table: &str, uuid: &str) -> Res<Value> {
    let s = if table == "chat" {
        c.query_row("SELECT body FROM sync_chat WHERE uuid=?", [uuid], |r| {
            r.get::<_, String>(0)
        })
        .map_err(sql)?
    } else {
        let mut fields = columns(table)?
            .split_whitespace()
            .map(|f| format!("'{f}',t.{f}"))
            .collect::<Vec<_>>();
        if let Some((p, key)) = parent(table) {
            fields.push(format!(
                "'parent',(SELECT uuid FROM sync_identity WHERE entity='{p}' AND local_id=t.{key})"
            ));
        }
        if table == "knowledge_items" {
            fields.push("'links',(SELECT json_group_array(uuid) FROM knowledge_item_links JOIN sync_identity ON entity='knowledge_items' AND local_id=target_id WHERE source_id=t.id)".into());
        }
        let safe = if table == "history" {
            "AND is_sensitive=0 AND kind IN ('image','text')"
        } else {
            ""
        };
        c.query_row(&format!("SELECT json_object({}) FROM {table} t JOIN sync_identity ON entity='{table}' AND local_id=t.id WHERE uuid=? {safe}",fields.join(",")),[uuid],|r|r.get::<_,String>(0)).map_err(sql)?
    };
    serde_json::from_str(&s).map_err(|_| "Invalid local data".into())
}
fn head(c: &Connection, repo: &str, id: &str) -> Res<(Clock, String, bool)> {
    let s = c
        .query_row(
            "SELECT version FROM sync_head WHERE repository=? AND uuid=?",
            params![repo, id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(sql)?;
    match s {
        Some(raw) => serde_json::from_str(&raw).map_err(|_| "Invalid version".into()),
        None => Ok(Default::default()),
    }
}
pub fn save_head(c: &Connection, repo: &str, e: &Event) -> Res<()> {
    c.execute(
        "INSERT OR REPLACE INTO sync_head VALUES(?,?,?)",
        params![
            repo,
            e.uuid,
            json!([e.clock, e.writer, e.body.is_null()]).to_string()
        ],
    )
    .map_err(sql)?;
    Ok(())
}
pub fn drafts(
    c: &Connection,
    repo: &str,
    stream: &str,
    device: &str,
    seq: u64,
) -> Res<Vec<(i64, Event)>> {
    let mut stmt=c.prepare("SELECT revision,entity,uuid,operation FROM sync_outbox WHERE repository=? AND stream=? ORDER BY revision LIMIT 64").map_err(sql)?;
    let mut rows = stmt.query(params![repo, stream]).map_err(sql)?;
    let mut items = vec![];
    while let Some(row) = rows.next().map_err(sql)? {
        let table: String = row.get(1).map_err(sql)?;
        let uuid: String = row.get(2).map_err(sql)?;
        let op: String = row.get(3).map_err(sql)?;
        let mut clock = head(c, repo, &uuid)?.0;
        clock.insert(format!("{device}-{stream}"), seq);
        let value = if op == "delete" {
            Value::Null
        } else {
            body(c, &table, &uuid)?
        };
        items.push((
            row.get(0).map_err(sql)?,
            Event {
                table,
                uuid,
                body: value,
                clock,
                writer: format!("{device}-{stream}-{seq}"),
            },
        ));
    }
    Ok(items)
}
fn local(c: &Connection, table: &str, id: &str) -> Res<Option<i64>> {
    c.query_row(
        "SELECT local_id FROM sync_identity WHERE entity=? AND uuid=?",
        params![table, id],
        |r| r.get(0),
    )
    .optional()
    .map_err(sql)
}
fn write(c: &Connection, table: &str, id: &str, b: &Value) -> Res<()> {
    if table == "chat" {
        if b.is_null() {
            c.execute("DELETE FROM sync_chat WHERE uuid=?", [id])
                .map_err(sql)?;
        } else {
            c.execute("INSERT INTO sync_chat(uuid,body) VALUES(?,?) ON CONFLICT(uuid) DO UPDATE SET body=excluded.body",params![id,b.to_string()]).map_err(sql)?;
        }
        return Ok(());
    }
    let cols = columns(table)?;
    let existing = local(c, table, id)?;
    if table == "knowledge_items" {
        if let Some(row) = existing {
            c.execute("DELETE FROM knowledge_fts WHERE rowid=?", [row])
                .map_err(sql)?;
        }
    }
    if b.is_null() {
        if let Some(row) = existing {
            if table == "knowledge_groups"
                && c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM knowledge_items WHERE knowledge_group_id=?)",
                    [row],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(sql)?
            {
                return Ok(());
            }
            c.execute(&format!("DELETE FROM {table} WHERE id=?"), [row])
                .map_err(sql)?;
        }
        return Ok(());
    }
    let mut names = cols.split_whitespace().collect::<Vec<_>>();
    let mut values = names
        .iter()
        .map(|f| format!("json_extract(?1,'$.{f}')"))
        .collect::<Vec<_>>();
    if let Some((p, key)) = parent(table) {
        let parent_id = if let Some(pid) = b["parent"].as_str() {
            local(c, p, pid)?.ok_or("Waiting for parent")?.to_string()
        } else if table == "history" {
            "NULL".into()
        } else {
            return Err("Missing knowledge group".into());
        };
        names.push(key);
        values.push(parent_id);
    }
    let raw = b.to_string();
    if let Some(row) = existing {
        let pairs = names
            .iter()
            .zip(values)
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join(",");
        c.execute(
            &format!("UPDATE {table} SET {pairs} WHERE id=?2"),
            params![raw, row],
        )
        .map_err(sql)?;
    } else {
        c.execute(
            &format!(
                "INSERT INTO {table}({}) VALUES({})",
                names.join(","),
                values.join(",")
            ),
            [raw],
        )
        .map_err(sql)?;
        c.execute(
            "UPDATE sync_identity SET uuid=? WHERE entity=? AND local_id=?",
            params![id, table, c.last_insert_rowid()],
        )
        .map_err(sql)?;
    }
    if table == "knowledge_items" {
        c.execute("INSERT INTO knowledge_fts(rowid,title,content,tags) SELECT id,title,content,tags FROM knowledge_items WHERE id=?",[local(c,table,id)?]).map_err(sql)?;
    }
    Ok(())
}
pub fn apply(c: &Connection, repo: &str, e: &Event) -> Res<bool> {
    let (mut clock, writer, deleted) = head(c, repo, &e.uuid)?;
    let covers = |a: &Clock, b: &Clock| b.iter().all(|(k, v)| a.get(k).copied().unwrap_or(0) >= *v);
    if covers(&clock, &e.clock) {
        return Ok(false);
    }
    let concurrent = !covers(&e.clock, &clock);
    let wins = !concurrent || (e.body.is_null(), &e.writer) > (deleted, &writer);
    if concurrent && e.table == "knowledge_items" && !(deleted && e.body.is_null()) {
        let (mut copy, loser) = if wins {
            (body(c, &e.table, &e.uuid)?, &writer)
        } else {
            (e.body.clone(), &e.writer)
        };
        let id = format!("{}-conflict-{loser}", e.uuid);
        c.execute(
            "INSERT OR IGNORE INTO sync_head VALUES(?,?,?)",
            params![repo, id, json!([{}, loser, false]).to_string()],
        )
        .map_err(sql)?;
        copy["title"] = json!(format!(
            "{} (conflict)",
            copy["title"].as_str().unwrap_or("")
        ));
        write(c, &e.table, &id, &copy)?;
        if let Some(row) = local(c, &e.table, &id)? {
            Database::update_item_links(
                c,
                row,
                &Database::extract_wikilinks(copy["content"].as_str().unwrap_or("")),
            )
            .map_err(sql)?;
        }
    }
    for (k, v) in &e.clock {
        let value = clock.entry(k.clone()).or_default();
        *value = (*value).max(*v)
    }
    if wins {
        write(c, &e.table, &e.uuid, &e.body)?;
    }
    c.execute(
        "INSERT OR REPLACE INTO sync_head VALUES(?,?,?)",
        params![
            repo,
            e.uuid,
            json!([
                clock,
                if wins { &e.writer } else { &writer },
                if wins { e.body.is_null() } else { deleted }
            ])
            .to_string()
        ],
    )
    .map_err(sql)?;
    Ok(wins)
}
pub fn links(c: &Connection, e: &Event) -> Res<()> {
    if e.table != "knowledge_items" {
        return Ok(());
    }
    c.execute("DELETE FROM sync_deferred_links WHERE source=?", [&e.uuid])
        .map_err(sql)?;
    if let Some(id) = local(c, &e.table, &e.uuid)? {
        c.execute("DELETE FROM knowledge_item_links WHERE source_id=?", [id])
            .map_err(sql)?;
        if let Some(links) = e.body["links"].as_array() {
            for target in links.iter().filter_map(Value::as_str) {
                c.execute(
                    "INSERT OR IGNORE INTO sync_deferred_links VALUES(?,?)",
                    params![e.uuid, target],
                )
                .map_err(sql)?;
            }
        }
    }
    Ok(())
}
pub fn resolve_links(c: &Connection) -> Res<()> {
    c.execute_batch(
        "INSERT OR IGNORE INTO knowledge_item_links(source_id,target_id)
        SELECT s.local_id,t.local_id FROM sync_deferred_links d
        JOIN sync_identity s ON s.uuid=d.source AND s.entity='knowledge_items'
        JOIN sync_identity t ON t.uuid=d.target AND t.entity='knowledge_items';
        DELETE FROM sync_deferred_links WHERE target IN
        (SELECT uuid FROM sync_identity WHERE entity='knowledge_items');",
    )
    .map_err(sql)
}
