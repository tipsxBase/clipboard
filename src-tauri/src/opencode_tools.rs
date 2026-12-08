//! Clipo business reads for the OpenCode MCP bridge.
use crate::db::{ClipboardTextScope, Database};
use serde_json::{json, Value};

fn preview(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let mut value: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        value.push('…');
    }
    value
}

const PAGE_SIZE: u32 = 12;

fn text_chunk(text: &str, offset: u32, limit: u32) -> (String, Option<u32>) {
    let mut chars = text.chars().skip(offset as usize);
    let content = chars.by_ref().take(limit as usize).collect();
    let next_offset = chars.next().and_then(|_| offset.checked_add(limit));
    (content, next_offset)
}

pub fn read_tool(db: &Database, name: &str, args: &Value) -> Result<Value, String> {
    let id = || {
        args["id"]
            .as_i64()
            .filter(|id| *id > 0)
            .ok_or("Invalid item ID")
    };
    let query = || args["query"].as_str().ok_or("Missing search query");
    let filter = |key: &str| args[key].as_str().map(str::trim).filter(|s| !s.is_empty());
    let offset = args["offset"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0);
    let next_page = |has_more: bool| has_more.then(|| offset.checked_add(PAGE_SIZE)).flatten();
    match name {
        "search_clipboard" => {
            let scope = ClipboardTextScope {
                collection: filter("collection"),
                source_app: filter("source_app"),
                data_type: filter("data_type"),
                from: filter("from_date"),
                before: filter("before_date"),
            };
            let items = db
                .search_agent_clipboard_text(query()?.trim(), scope, offset, PAGE_SIZE + 1)
                .map_err(|_| "Clipo could not search clipboard history")?;
            let next_offset = next_page(items.len() > PAGE_SIZE as usize);
            let items: Vec<_> = items
                .into_iter()
                .take(PAGE_SIZE as usize)
                .map(|item| {
                    json!({
                        "id": item.id,
                        "title": item.title.as_deref().map(|title| preview(title, 180)),
                        "collection": item.collection.as_deref().map(|name| preview(name, 180)),
                        "preview": preview(&item.content, 320),
                        "timestamp": item.timestamp,
                        "source_app": item.source_app,
                        "data_type": item.data_type,
                        "source_url": format!("/?clipboard={}", item.id),
                    })
                })
                .collect();
            Ok(json!({"items":items,"next_offset":next_offset}))
        }
        "get_clipboard_text" => {
            let item = db
                .get_agent_clipboard_text(id()?)
                .map_err(|_| "Clipo could not read the clipboard entry")?
                .ok_or("Clipboard text is unavailable")?;
            let (text, next_offset) = text_chunk(&item.content, offset, 8000);
            Ok(json!({
                "id": item.id,
                "title": item.title.as_deref().map(|title| preview(title, 180)),
                "collection": item.collection.as_deref().map(|name| preview(name, 180)),
                "timestamp": item.timestamp,
                "source_app": item.source_app,
                "data_type": item.data_type,
                "text": text,
                "next_offset": next_offset,
                "source_url": format!("/?clipboard={}", item.id),
            }))
        }
        "search_knowledge" => {
            let query = query()?.trim();
            let group = filter("group");
            let tag = filter("tag");
            if query.is_empty() && group.is_none() && tag.is_none() {
                return Err("Enter a search phrase, group or tag to find notes".into());
            }
            let page = db
                .search_knowledge_sources(query, group, tag, offset, PAGE_SIZE)
                .map_err(|_| "Clipo could not search the knowledge base")?;
            let items: Vec<_> = page
                .items
                .into_iter()
                .map(|hit| {
                    json!({
                        "id": hit.entry.id,
                        "title": preview(&hit.entry.title, 180),
                        "group": hit.group.name,
                        "snippet": hit.excerpt,
                        "source_url": format!("/knowledge?source={}", hit.entry.id),
                    })
                })
                .collect();
            Ok(json!({"items":items,"next_offset":next_page(page.has_more)}))
        }
        "count_knowledge_notes" => {
            let count = db
                .count_active_knowledge_items()
                .map_err(|_| "Clipo could not count active notes")?;
            Ok(json!({"count":count}))
        }
        "list_knowledge_notes" => {
            let after_id = args["after_id"]
                .as_i64()
                .filter(|id| *id >= 0)
                .ok_or("Invalid note list cursor")?;
            let page = db
                .list_knowledge_overview_page(after_id, 20)
                .map_err(|_| "Clipo could not list active notes")?;
            let next_after_id = if page.has_more {
                page.items.last().map(|note| note.id)
            } else {
                None
            };
            let items = page
                .items
                .into_iter()
                .map(|note| {
                    json!({
                        "id":note.id,
                        "title":preview(&note.title, 180),
                        "group":note.group.as_deref().map(|name| preview(name, 180)),
                        "source_url":format!("/knowledge?source={}", note.id)
                    })
                })
                .collect::<Vec<_>>();
            Ok(json!({"items":items,"next_after_id":next_after_id}))
        }
        "list_knowledge_groups" => {
            let groups = db
                .get_knowledge_groups()
                .map_err(|_| "Clipo could not read knowledge groups")?;
            Ok(json!({"items":groups.into_iter().take(50).map(|group| {
                json!({"id":group.id,"name":preview(&group.name, 180)})
            }).collect::<Vec<_>>()}))
        }
        "get_knowledge" => {
            let item = db
                .get_knowledge_item(id()?)
                .map_err(|_| "Clipo could not read the note")?
                .filter(|note| note.status == "active")
                .ok_or("Note not found")?;
            let (content, next_offset) = text_chunk(&item.content, offset, 12_000);
            Ok(json!({
                "id":item.id,
                "title":preview(&item.title, 180),
                "content":content,
                "next_offset":next_offset,
                "updated_at":item.updated_at,
                "source_url":format!("/knowledge?source={}", item.id),
            }))
        }
        _ => Err("Not a Clipo read tool".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{crypto::Crypto, models::ClipboardItem};
    use std::sync::Arc;

    fn database() -> (tempfile::TempDir, Database) {
        let dir = tempfile::tempdir().unwrap();
        let crypto = Arc::new(Crypto::new(dir.path().join("key")));
        let db = Database::new(dir.path().join("test.sqlite"), crypto).unwrap();
        (dir, db)
    }

    fn call_tool(db: &Database, name: &str, args: Value) -> Value {
        crate::opencode_mcp::rpc(
            json!({
                "jsonrpc":"2.0",
                "id":1,
                "method":"tools/call",
                "params":{"name":name,"arguments":args}
            }),
            |name, args| read_tool(db, name, args),
        )
        .unwrap()["result"]
            .clone()
    }

    #[test]
    fn knowledge_count_tool_counts_active_notes_across_groups_instead_of_search_matches() {
        let (_dir, db) = database();
        let count = || {
            call_tool(&db, "count_knowledge_notes", json!({}))["structuredContent"]["count"].clone()
        };
        assert_eq!(count(), 0);
        let projects = db
            .create_knowledge_group("Projects".into(), None, None)
            .unwrap();
        let references = db
            .create_knowledge_group("References".into(), None, None)
            .unwrap();
        let groups = [projects.id, references.id];
        for index in 0..15 {
            db.create_knowledge_item(
                format!("Note {index}"),
                String::new(),
                if index < 2 { "meeting" } else { "reference" }.into(),
                Some(groups[index % groups.len()]),
                "manual".into(),
                (index == 14).then(|| "archived".into()),
                vec![],
                None,
            )
            .unwrap();
        }

        let matches = read_tool(&db, "search_knowledge", &json!({"query":"meeting"})).unwrap();
        assert_eq!(matches["items"].as_array().unwrap().len(), 2);
        assert_eq!(count(), 14);
    }

    #[test]
    fn knowledge_overview_lists_all_active_note_titles_across_pages_and_groups() {
        let (_dir, db) = database();
        let list = |after_id| {
            call_tool(&db, "list_knowledge_notes", json!({"after_id":after_id}))
                ["structuredContent"]
                .clone()
        };
        assert_eq!(list(0), json!({"items":[],"next_after_id":null}));
        let projects = db
            .create_knowledge_group("Projects".into(), None, None)
            .unwrap();
        let references = db
            .create_knowledge_group("References".into(), None, None)
            .unwrap();
        let groups = [projects, references];
        let mut expected = Vec::new();
        for index in 0..23 {
            let group = &groups[index % groups.len()];
            let item = db
                .create_knowledge_item(
                    format!("Note {index}"),
                    String::new(),
                    "Body that should not be listed".into(),
                    Some(group.id),
                    "manual".into(),
                    (index == 4).then(|| "archived".into()),
                    vec![],
                    None,
                )
                .unwrap();
            if index != 4 {
                expected.push(json!({"id":item.id,"title":item.title,"group":group.name,"source_url":format!("/knowledge?source={}", item.id)}));
            }
        }
        let first = list(0);
        assert_eq!(first["items"].as_array().unwrap(), &expected[..20]);
        assert_eq!(first["next_after_id"], expected[19]["id"]);
        let last = list(first["next_after_id"].as_i64().unwrap());
        assert_eq!(last, json!({"items":&expected[20..],"next_after_id":null}));
        let invalid = call_tool(&db, "list_knowledge_notes", json!({"after_id":-1}));
        assert_eq!(invalid["isError"], true);
    }

    #[test]
    fn clipboard_search_finds_addresses_by_display_title_and_collection() {
        let (_dir, db) = database();
        let collection = db.create_collection("公司内部地址".into()).unwrap();
        let insert = |content: &str, note: Option<&str>, collected, sensitive| {
            db.insert_item(
                &ClipboardItem {
                    id: None,
                    content: content.into(),
                    kind: "text".into(),
                    timestamp: "2026-12-04 10:00:00".into(),
                    is_sensitive: sensitive,
                    is_pinned: false,
                    source_app: None,
                    data_type: "text".into(),
                    collection_id: collected,
                    note: note.map(str::to_owned),
                    html_content: None,
                    is_snippet: false,
                    screenshot_id: None,
                },
                40,
            )
            .unwrap()
            .0
            .unwrap()
            .id
            .unwrap()
        };
        let address = insert(
            "示例路 100 号",
            Some("小夏的荷塘"),
            Some(collection.id),
            false,
        );
        let plain = insert("小夏的荷塘", None, None, false);
        insert("密文", Some("小夏的荷塘"), Some(collection.id), true);

        let search = |query| {
            call_tool(&db, "search_clipboard", json!({"query":query}))["structuredContent"]["items"]
                .clone()
        };
        let matches = search("小夏的荷塘");
        assert_eq!(matches.as_array().unwrap().len(), 2);
        assert_eq!(matches[0]["id"], address);
        assert_eq!(matches[0]["source_url"], format!("/?clipboard={address}"));
        assert_eq!(matches[0]["title"], "小夏的荷塘");
        assert_eq!(matches[0]["collection"], "公司内部地址");
        assert_eq!(matches[1]["id"], plain);
        assert_eq!(search("公司内部地址").as_array().unwrap().len(), 1);
        assert_eq!(search("公司内部地址")[0]["id"], address);

        let scoped = call_tool(
            &db,
            "search_clipboard",
            json!({
                "query": "小夏的荷塘",
                "collection": "公司内部地址"
            }),
        );
        assert_eq!(
            scoped["structuredContent"]["items"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(scoped["structuredContent"]["items"][0]["id"], address);

        let item = call_tool(&db, "get_clipboard_text", json!({"id":address}));
        assert_eq!(item["structuredContent"]["text"], "示例路 100 号");
        assert_eq!(item["structuredContent"]["collection"], "公司内部地址");
    }

    #[test]
    fn source_search_continues_with_the_same_filters_and_excludes_out_of_scope_records() {
        let (_dir, db) = database();
        let collection = db.create_collection("Projects".into()).unwrap();
        for index in 0..15 {
            db.insert_item(
                &ClipboardItem {
                    id: None,
                    content: format!("https://example.test/{index}"),
                    kind: "text".into(),
                    timestamp: if index == 14 {
                        "2026-12-05 10:00:00"
                    } else {
                        "2026-12-04 10:00:00"
                    }
                    .into(),
                    is_sensitive: false,
                    is_pinned: false,
                    source_app: Some(if index == 13 { "Notes" } else { "Browser" }.into()),
                    data_type: "url".into(),
                    collection_id: Some(collection.id),
                    note: None,
                    html_content: None,
                    is_snippet: false,
                    screenshot_id: None,
                },
                30,
            )
            .unwrap();
        }
        let search = |offset| {
            call_tool(
                &db,
                "search_clipboard",
                json!({
                    "query":"","collection":"Projects","source_app":"Browser","data_type":"url",
                    "from_date":"2026-12-04","before_date":"2026-12-05","offset":offset
                }),
            )["structuredContent"]
                .clone()
        };
        let first = search(0);
        assert_eq!(first["items"].as_array().unwrap().len(), 12);
        assert_eq!(first["next_offset"], 12);
        let last = search(12);
        assert_eq!(last["items"].as_array().unwrap().len(), 1);
        assert_eq!(last["items"][0]["preview"], "https://example.test/0");
        assert!(last["next_offset"].is_null());

        let projects = db
            .create_knowledge_group("Projects".into(), None, None)
            .unwrap();
        let archive = db
            .create_knowledge_group("Archive".into(), None, None)
            .unwrap();
        for index in 0..15 {
            db.create_knowledge_item(
                format!("会议记录 {index}"),
                String::new(),
                "正文".into(),
                Some(if index == 14 { archive.id } else { projects.id }),
                "manual".into(),
                None,
                if index == 13 {
                    vec![]
                } else {
                    vec!["会议".into()]
                },
                None,
            )
            .unwrap();
        }
        let search = |offset| {
            call_tool(
                &db,
                "search_knowledge",
                json!({
                    "query":"会议记录","group":"Projects","tag":"会议","offset":offset
                }),
            )["structuredContent"]
                .clone()
        };
        let first = search(0);
        assert_eq!(first["items"].as_array().unwrap().len(), 12);
        assert_eq!(first["next_offset"], 12);
        let last = search(12);
        assert_eq!(last["items"].as_array().unwrap().len(), 1);
        assert_eq!(last["items"][0]["title"], "会议记录 0");
        assert!(last["next_offset"].is_null());
    }

    #[test]
    fn clips_retrieved_text_at_a_unicode_boundary_and_blocks_sensitive_entries() {
        let (_dir, db) = database();
        let long = "剪".repeat(12_000);
        let insert = |content: String, sensitive| {
            db.insert_item(
                &ClipboardItem {
                    id: None,
                    content,
                    kind: "text".into(),
                    timestamp: "2026-12-04 10:00:00".into(),
                    is_sensitive: sensitive,
                    is_pinned: false,
                    source_app: None,
                    data_type: "text".into(),
                    collection_id: None,
                    note: None,
                    html_content: None,
                    is_snippet: false,
                    screenshot_id: None,
                },
                20,
            )
            .unwrap()
            .0
            .unwrap()
            .id
            .unwrap()
        };
        let ordinary = insert(long, false);
        let sensitive = insert("private clipboard item".into(), true);
        let found = read_tool(&db, "get_clipboard_text", &json!({"id":ordinary})).unwrap();
        assert_eq!(found["text"], "剪".repeat(8000));
        assert_eq!(found["next_offset"], 8000);
        let tail = call_tool(
            &db,
            "get_clipboard_text",
            json!({"id":ordinary,"offset":8000}),
        );
        assert_eq!(tail["structuredContent"]["text"], "剪".repeat(4000));
        assert!(tail["structuredContent"]["next_offset"].is_null());
        assert!(read_tool(&db, "get_clipboard_text", &json!({"id":sensitive})).is_err());
    }

    #[test]
    fn approving_an_old_group_name_does_not_create_a_note() {
        let (_dir, db) = database();
        let group = db
            .create_knowledge_group("Current group".into(), None, None)
            .unwrap();
        assert!(db
            .create_approved_knowledge_item(group.id, "Old label", "Title".into(), "Body".into())
            .unwrap()
            .is_none());
        assert!(db
            .list_knowledge_items(None, Some(group.id), false)
            .unwrap()
            .is_empty());
        let note = db
            .create_approved_knowledge_item(group.id, &group.name, "Title".into(), "Body".into())
            .unwrap()
            .unwrap();
        assert_eq!(note.knowledge_group_id, Some(group.id));
        assert_eq!(
            db.search_knowledge("Title", Some(group.id), 3).unwrap()[0].id,
            note.id
        );
    }

    #[test]
    fn knowledge_writes_do_not_overwrite_a_note_changed_after_preview() {
        let (_dir, db) = database();
        let group = db
            .create_knowledge_group("Test group".into(), None, None)
            .unwrap();
        let note = db
            .create_knowledge_item(
                "test".into(),
                "summary".into(),
                "latest".into(),
                Some(group.id),
                "manual".into(),
                None,
                vec!["keep".into()],
                None,
            )
            .unwrap();
        assert!(db
            .replace_knowledge_content_if_unchanged(note.id, "test", "stale", "replacement")
            .unwrap()
            .is_none());
        let updated = db
            .replace_knowledge_content_if_unchanged(note.id, "test", "latest", "replacement")
            .unwrap()
            .unwrap();
        assert_eq!(updated.content, "replacement");
        assert_eq!(updated.tags, ["keep"]);
        assert_eq!(updated.summary, "summary");
    }
}
