use crate::crypto::Crypto;
use crate::models::{
    ClipboardItem, Collection, KnowledgeBacklink, KnowledgeEntry, KnowledgeGroup, KnowledgeItem,
    KnowledgeOverviewEntry, KnowledgePageResult, KnowledgeSearchResult, KnowledgeSidebarSearchHit,
    KnowledgeTitle, KnowledgeTrashEntry,
};
use crate::rules::{Rule, RuleAction, RuleCondition};
use chrono::Local;
use regex::Regex;
use rusqlite::{functions::FunctionFlags, params, Connection, OptionalExtension, Result};
use std::path::Path;
use std::sync::{Arc, Mutex};

pub(crate) mod sync;
mod plugin_notes;
pub(crate) mod plugin_private;
pub(crate) mod plugin_collection;

pub struct Database {
    conn: Mutex<Connection>,
    crypto: Arc<Crypto>,
}

#[derive(Default)]
pub(crate) struct ClipboardTextScope<'a> {
    pub collection: Option<&'a str>,
    pub source_app: Option<&'a str>,
    pub data_type: Option<&'a str>,
    pub from: Option<&'a str>,
    pub before: Option<&'a str>,
}

pub(crate) struct ClipboardTextEntry {
    pub id: i64,
    pub content: String,
    pub timestamp: String,
    pub title: Option<String>,
    pub collection: Option<String>,
    pub source_app: Option<String>,
    pub data_type: String,
}

impl ClipboardTextEntry {
    fn from_row(row: &rusqlite::Row<'_>) -> Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            content: row.get(1)?,
            timestamp: row.get(2)?,
            title: row.get(3)?,
            collection: row.get(4)?,
            source_app: row.get(5)?,
            data_type: row.get(6)?,
        })
    }
}

#[cfg(test)]
#[test]
fn creating_a_snippet_preserves_an_existing_capture_with_the_same_text() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::new(
        dir.path().join("db"),
        Arc::new(Crypto::new(dir.path().join("key"))),
    )
    .unwrap();
    let capture = ClipboardItem {
        id: None,
        content: "Reusable text".into(),
        kind: "text".into(),
        timestamp: "2026-12-01 09:00:00".into(),
        is_sensitive: false,
        is_pinned: false,
        source_app: Some("Browser".into()),
        data_type: "text".into(),
        collection_id: None,
        note: Some("Original note".into()),
        html_content: Some("<strong>Reusable text</strong>".into()),
        is_snippet: false,
        screenshot_id: None,
    };
    let (original, _) = db.insert_item(&capture, 100).unwrap();
    let snippet = ClipboardItem {
        note: None,
        html_content: None,
        source_app: None,
        is_snippet: true,
        ..capture.clone()
    };
    let (saved, _) = db.insert_item(&snippet, 100).unwrap();
    let saved = saved.unwrap();
    assert_eq!(saved.id, original.unwrap().id);
    assert!(saved.is_snippet);
    assert_eq!(saved.note, capture.note);
    assert_eq!(saved.html_content, capture.html_content);
    assert_eq!(saved.source_app, capture.source_app);

    let new_snippet = ClipboardItem {
        content: "A new snippet".into(),
        note: Some("New title".into()),
        ..snippet
    };
    let (saved, _) = db.insert_item(&new_snippet, 100).unwrap();
    let saved = db.get_item_by_id(saved.unwrap().id.unwrap()).unwrap().unwrap();
    assert!(saved.is_snippet);
    assert_eq!(saved.note, new_snippet.note);
}

#[cfg(test)]
mod knowledge_group_tests {
    use super::*;

    #[test]
    fn workspace_pages_articles_and_searches_unloaded_groups_in_sqlite() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::new(
            dir.path().join("db"),
            Arc::new(Crypto::new(dir.path().join("key"))),
        ).unwrap();
        let groups: Vec<_> = (1..=6).map(|index| {
            db.create_knowledge_group(format!("Group {index}"), None, None).unwrap()
        }).collect();
        // New groups are placed first, so the oldest group is outside page one.
        let visible_group = groups[5].id;
        let hidden_group = groups[0].id;
        for index in 1..=6 {
            db.create_knowledge_item(
                format!("Article {index}"), "".into(), "".into(), Some(visible_group),
                "manual".into(), None, vec![], None,
            ).unwrap();
        }
        let unseen = db.create_knowledge_item(
            "Hidden".into(), "".into(), "预览：项目管理[附录]".into(), Some(hidden_group),
            "manual".into(), None, vec!["专题标签".into()], None,
        ).unwrap();
        db.create_knowledge_item(
            "Trash".into(), "".into(), "项目管理[附录]".into(), Some(visible_group),
            "manual".into(), Some("archived".into()), vec![], None,
        ).unwrap();

        let first_groups = db.list_knowledge_groups_page(0, 5).unwrap();
        assert_eq!(first_groups.items.len(), 5);
        assert!(first_groups.has_more);
        assert_eq!(db.list_knowledge_groups_page(5, 5).unwrap().items[0].id, hidden_group);
        let first_entries = db.list_knowledge_entries_page(visible_group, 0, 5).unwrap();
        let remaining_entries = db.list_knowledge_entries_page(visible_group, 5, 5).unwrap();
        assert_eq!(first_entries.items.len(), 5);
        assert!(first_entries.has_more);
        assert_eq!(remaining_entries.items.len(), 1);
        assert!(!remaining_entries.has_more);
        assert!(!first_entries.items.iter().any(|entry| entry.id == remaining_entries.items[0].id));
        let results = db.search_knowledge_sidebar("管理[", 0, 5).unwrap();
        assert_eq!(results.items.len(), 1);
        assert_eq!(results.items[0].entry.id, unseen.id);
        assert_eq!(results.items[0].group.id, hidden_group);
        assert_eq!(db.search_knowledge_sidebar("专题", 0, 5).unwrap().items[0].entry.id, unseen.id);
    }

    #[test]
    fn migrates_unassigned_notes_without_changing_content_and_requires_existing_groups() {
        let conn = Connection::open_in_memory().unwrap();
        Database::ensure_knowledge_schema(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO knowledge_items (title, content, status, created_at, updated_at)
             VALUES ('Existing note', '#  Markdown', 'archived', 'created', 'updated');",
        )
        .unwrap();

        Database::enforce_knowledge_groups(&conn).unwrap();
        Database::enforce_knowledge_groups(&conn).unwrap();

        let row: (String, String, String, String, String) = conn
            .query_row(
                "SELECT g.name, i.title, i.content, i.status, i.updated_at FROM knowledge_items i
                 JOIN knowledge_groups g ON g.id = i.knowledge_group_id",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(row, ("默认分组".into(), "Existing note".into(), "#  Markdown".into(), "archived".into(), "updated".into()));
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM knowledge_groups", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 1);
        assert!(conn.execute_batch("INSERT INTO knowledge_items (title, created_at, updated_at) VALUES ('Invalid', '', '');").is_err());
        assert!(conn.execute_batch("UPDATE knowledge_items SET knowledge_group_id = 999;").is_err());
        assert!(conn.execute_batch("DELETE FROM knowledge_groups;").is_err());
    }

    #[test]
    fn does_not_create_a_default_group_for_an_empty_library() {
        let conn = Connection::open_in_memory().unwrap();
        Database::ensure_knowledge_schema(&conn).unwrap();
        Database::enforce_knowledge_groups(&conn).unwrap();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM knowledge_groups", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn sidebar_metadata_actions_preserve_article_body_and_keep_search_in_sync() {
        let dir = tempfile::tempdir().unwrap();
        let crypto = Arc::new(Crypto::new(dir.path().join("key")));
        let db = Database::new(dir.path().join("db"), crypto).unwrap();
        let group = db.create_knowledge_group("Group".into(), None, None).unwrap();
        let article = db.create_knowledge_item(
            "oldtitle".into(), "Summary".into(), "# Markdown\n\nBody text".into(),
            Some(group.id), "clipboard".into(), None, vec!["tag".into()], Some(123),
        ).unwrap();

        assert!(db.delete_knowledge_item(article.id).is_err());
        assert!(db.set_knowledge_item_trashed(article.id, Some(1_900_000_000)).unwrap());
        let title = db.rename_knowledge_item(article.id, "  newtitle  ".into()).unwrap().unwrap();
        assert_eq!(title.title, "newtitle");
        assert!(db.search_knowledge("newtitle", None, 5).unwrap().is_empty());
        assert_eq!(db.get_knowledge_item(article.id).unwrap().unwrap().status, "archived");

        assert!(db.set_knowledge_item_trashed(article.id, None).unwrap());
        let found = db.search_knowledge("newtitle", Some(group.id), 5).unwrap();
        assert_eq!(found[0].id, article.id);
        assert!(db.search_knowledge("oldtitle", None, 5).unwrap().is_empty());
        let updated = db.get_knowledge_item(article.id).unwrap().unwrap();
        assert_eq!(updated.status, "active");
        assert_eq!(updated.content, article.content);
        assert_eq!(updated.summary, article.summary);
        assert_eq!(updated.tags, article.tags);
        assert_eq!(updated.source_kind, article.source_kind);
        assert_eq!(updated.source_clipboard_id, article.source_clipboard_id);
        assert_eq!(updated.knowledge_group_id, article.knowledge_group_id);
        assert!(db.set_knowledge_item_trashed(article.id, Some(1_900_000_000)).unwrap());
        db.delete_knowledge_item(article.id).unwrap();
        assert!(db.get_knowledge_item(article.id).unwrap().is_none());
    }

    #[test]
    fn purges_only_expired_trash_without_expiring_restored_or_legacy_articles() {
        let dir = tempfile::tempdir().unwrap();
        let crypto = Arc::new(Crypto::new(dir.path().join("key")));
        let db = Database::new(dir.path().join("db"), crypto).unwrap();
        let group = db.create_knowledge_group("Group".into(), None, None).unwrap();
        let create = |title: &str, status| {
            db.create_knowledge_item(
                title.into(), String::new(), "Body".into(), Some(group.id),
                "manual".into(), status, vec![], None,
            ).unwrap().id
        };
        let now = 1_900_000_000;
        let expired = create("expired", None);
        let future = create("future", None);
        let restored = create("restored", None);
        let old = create("legacy", Some("archived".into()));
        db.set_knowledge_item_trashed(expired, Some(now)).unwrap();
        db.set_knowledge_item_trashed(future, Some(now + 1)).unwrap();
        db.set_knowledge_item_trashed(restored, Some(now - 1)).unwrap();
        db.set_knowledge_item_trashed(restored, None).unwrap();
        assert_eq!(db.purge_expired_knowledge_trash(now).unwrap(), vec![expired]);
        assert!(db.get_knowledge_item(expired).unwrap().is_none());
        for id in [future, restored, old] {
            assert!(db.get_knowledge_item(id).unwrap().is_some());
        }
    }

    #[test]
    fn trash_retention_setting_round_trips_and_preserves_existing_deadlines() {
        use crate::models::AppConfig;
        use chrono::{Duration, Utc};

        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("key");
        let path = dir.path().join("db");
        let db = Arc::new(Database::new(&path, Arc::new(Crypto::new(&key))).unwrap());
        let group = db.create_knowledge_group("Group".into(), None, None).unwrap();
        let make_note = |title: &str| {
            db.create_knowledge_item(
                title.into(), String::new(), "Markdown".into(), Some(group.id),
                "manual".into(), None, vec![], None,
            ).unwrap().id
        };
        let original = make_note("original");
        let later = make_note("later");
        let now = Utc::now();
        let defaults = AppConfig::from_db(&db);
        assert_eq!(defaults.knowledge_trash_retention_days, 30);
        db.set_knowledge_item_trashed(original, Some(defaults.knowledge_trash_deadline(now))).unwrap();
        AppConfig { knowledge_trash_retention_days: 7, ..defaults }.save_to_db(&db).unwrap();
        drop(db);

        let db = Arc::new(Database::new(path, Arc::new(Crypto::new(key))).unwrap());
        let saved = AppConfig::from_db(&db);
        assert_eq!(saved.knowledge_trash_retention_days, 7);
        db.set_knowledge_item_trashed(later, Some(saved.knowledge_trash_deadline(now))).unwrap();
        assert!(db.purge_expired_knowledge_trash((now + Duration::days(7)).timestamp() - 1).unwrap().is_empty());
        assert_eq!(db.purge_expired_knowledge_trash((now + Duration::days(7)).timestamp()).unwrap(), vec![later]);
        assert_eq!(db.purge_expired_knowledge_trash((now + Duration::days(30)).timestamp()).unwrap(), vec![original]);

        for invalid in ["0", "366", "7.5", "not a number"] {
            db.set_config_value("knowledge_trash_retention_days", invalid).unwrap();
            assert_eq!(AppConfig::from_db(&db).knowledge_trash_retention_days, 30);
        }
    }

    #[test]
    fn global_trash_lists_all_groups_and_clear_only_deletes_confirmed_still_trashed_notes() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::new(dir.path().join("db"), Arc::new(Crypto::new(dir.path().join("key"))))
            .unwrap();
        let first = db.create_knowledge_group("First".into(), None, None).unwrap();
        let second = db.create_knowledge_group("Second".into(), None, None).unwrap();
        let note = |title: &str, group, status| {
            db.create_knowledge_item(
                title.into(), String::new(), "Body".into(), Some(group), "manual".into(), status, vec![], None,
            ).unwrap().id
        };
        let legacy = note("legacy", first.id, Some("archived".into()));
        let expires = note("expires", second.id, None);
        let active = note("active", first.id, None);
        db.set_knowledge_item_trashed(expires, Some(1_900_000_000)).unwrap();

        let listed = db.list_knowledge_trash().unwrap();
        let legacy_entry = listed.iter().find(|entry| entry.id == legacy).unwrap();
        let expires_entry = listed.iter().find(|entry| entry.id == expires).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(legacy_entry.group_name.as_deref(), Some("First"));
        assert_eq!(legacy_entry.expires_at, None);
        assert_eq!(expires_entry.group_name.as_deref(), Some("Second"));
        assert_eq!(expires_entry.expires_at, Some(1_900_000_000));
        assert_eq!(db.list_knowledge_entries().unwrap().iter().map(|entry| entry.id).collect::<Vec<_>>(), vec![active]);

        let newly_trashed = note("new", first.id, Some("archived".into()));
        db.set_knowledge_item_trashed(expires, None).unwrap();
        assert_eq!(db.clear_knowledge_trash(&[legacy, expires, active, legacy]).unwrap(), vec![legacy]);
        assert!(db.get_knowledge_item(legacy).unwrap().is_none());
        assert!(db.get_knowledge_item(active).unwrap().is_some());
        assert_eq!(db.get_knowledge_item(expires).unwrap().unwrap().knowledge_group_id, Some(second.id));
        assert_eq!(db.list_knowledge_trash().unwrap()[0].id, newly_trashed);
    }
}

#[cfg(test)]
#[test]
fn removes_only_the_legacy_knowledge_chat_tables() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("fixture.sqlite");
    let legacy_text = "old_chat_message_marker";
    let retained_text = "saved_knowledge_note_marker";
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         CREATE TABLE ai_conversations (id INTEGER PRIMARY KEY);
         CREATE TABLE ai_messages (conversation_id INTEGER REFERENCES ai_conversations(id), content TEXT);
         CREATE TABLE knowledge_items (title TEXT);
         INSERT INTO ai_conversations VALUES (1);",
    ).unwrap();
    conn.execute("INSERT INTO ai_messages VALUES (1, ?)", [legacy_text]).unwrap();
    conn.execute("INSERT INTO knowledge_items VALUES (?)", [retained_text]).unwrap();
    assert!(std::fs::read(&path).unwrap().windows(legacy_text.len()).any(|part| part == legacy_text.as_bytes()));
    Database::remove_legacy_knowledge_chat(&conn).unwrap();
    Database::remove_legacy_knowledge_chat(&conn).unwrap();
    let tables: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('ai_conversations', 'ai_messages')",
        [],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(tables, 0);
    let note: String = conn.query_row("SELECT title FROM knowledge_items", [], |row| row.get(0)).unwrap();
    assert_eq!(note, retained_text);
    drop(conn);
    let bytes = std::fs::read(&path).unwrap();
    assert!(!bytes.windows(legacy_text.len()).any(|part| part == legacy_text.as_bytes()));
}

impl Database {
    fn now_string() -> String {
        Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
    }

    fn ensure_collection_schema(conn: &Connection) -> Result<()> {
        let mut has_sort_order = false;
        let mut has_updated_at = false;

        {
            let mut stmt = conn.prepare("PRAGMA table_info(collections)")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;

            for row in rows {
                match row?.as_str() {
                    "sort_order" => has_sort_order = true,
                    "updated_at" => has_updated_at = true,
                    _ => {}
                }
            }
        }

        if !has_sort_order {
            conn.execute(
                "ALTER TABLE collections ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0",
                [],
            )?;

            let mut stmt =
                conn.prepare("SELECT id FROM collections ORDER BY created_at DESC, id DESC")?;
            let ids = stmt.query_map([], |row| row.get::<_, i64>(0))?;

            for (index, id) in ids.enumerate() {
                conn.execute(
                    "UPDATE collections SET sort_order = ? WHERE id = ?",
                    params![index as i64, id?],
                )?;
            }
        }

        if !has_updated_at {
            conn.execute(
                "ALTER TABLE collections ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''",
                [],
            )?;
        }

        conn.execute(
            "UPDATE collections SET updated_at = created_at WHERE updated_at = '' OR updated_at IS NULL",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_collections_sort_order ON collections (sort_order ASC, updated_at DESC)",
            [],
        )?;

        Ok(())
    }

    fn touch_collection_updated_at(conn: &Connection, collection_id: Option<i64>) -> Result<()> {
        if let Some(id) = collection_id {
            conn.execute(
                "UPDATE collections SET updated_at = ? WHERE id = ?",
                params![Self::now_string(), id],
            )?;
        }

        Ok(())
    }

    fn ensure_knowledge_schema(conn: &Connection) -> Result<()> {
        conn.execute(
            "CREATE TABLE IF NOT EXISTS knowledge_groups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT 'box',
                color TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0
            )",
            [],
        )?;

        conn.execute(
            "CREATE TABLE IF NOT EXISTS knowledge_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL DEFAULT '',
                knowledge_group_id INTEGER,
                source_kind TEXT NOT NULL DEFAULT 'manual',
                status TEXT NOT NULL DEFAULT 'active',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            [],
        )?;

        // Migration: add new columns if they don't exist yet
        {
            let existing_cols: Vec<String> = {
                let mut stmt = conn.prepare("PRAGMA table_info(knowledge_items)")?;
                let x: Vec<String> = stmt
                    .query_map([], |row| row.get::<_, String>(1))?
                    .filter_map(|r| r.ok())
                    .collect();
                x
            };
            if !existing_cols.iter().any(|c| c == "word_count") {
                conn.execute(
                    "ALTER TABLE knowledge_items ADD COLUMN word_count INTEGER NOT NULL DEFAULT 0",
                    [],
                )?;
            }
            if !existing_cols.iter().any(|c| c == "tags") {
                conn.execute(
                    "ALTER TABLE knowledge_items ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'",
                    [],
                )?;
            }
            if !existing_cols.iter().any(|c| c == "source_clipboard_id") {
                conn.execute(
                    "ALTER TABLE knowledge_items ADD COLUMN source_clipboard_id INTEGER",
                    [],
                )?;
            }
            if !existing_cols.iter().any(|c| c == "trash_expires_at") {
                conn.execute(
                    "ALTER TABLE knowledge_items ADD COLUMN trash_expires_at INTEGER",
                    [],
                )?;
            }
        }

        // knowledge_item_links: bidirectional link index
        conn.execute(
            "CREATE TABLE IF NOT EXISTS knowledge_item_links (
                source_id INTEGER NOT NULL,
                target_id INTEGER NOT NULL,
                PRIMARY KEY (source_id, target_id),
                FOREIGN KEY (source_id) REFERENCES knowledge_items(id) ON DELETE CASCADE,
                FOREIGN KEY (target_id) REFERENCES knowledge_items(id) ON DELETE CASCADE
            )",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_kil_source ON knowledge_item_links (source_id)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_kil_target ON knowledge_item_links (target_id)",
            [],
        )?;

        // FTS5 full-text search virtual table
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts
             USING fts5(title, content, tags, content='knowledge_items', content_rowid='id', tokenize='unicode61')",
            [],
        )?;

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_knowledge_groups_sort_order
             ON knowledge_groups (sort_order ASC, updated_at DESC, created_at DESC, id DESC)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_knowledge_items_updated_at
             ON knowledge_items (updated_at DESC, created_at DESC, id DESC)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_knowledge_items_group
             ON knowledge_items (knowledge_group_id, updated_at DESC)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_knowledge_trash_expiry ON knowledge_items (trash_expires_at)
             WHERE status = 'archived' AND trash_expires_at IS NOT NULL",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_knowledge_active_group_page
             ON knowledge_items (knowledge_group_id, updated_at DESC, created_at DESC, id DESC)
             WHERE status = 'active'",
            [],
        )?;

        Ok(())
    }

    fn enforce_knowledge_groups(conn: &Connection) -> Result<()> {
        let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("knowledge_groups.sql"))?;
        tx.commit()
    }

    fn normalize_knowledge_title(title: String) -> String {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            "未命名知识".to_string()
        } else {
            trimmed.to_string()
        }
    }

    /// Count words in markdown content (strips frontmatter and markdown markers).
    fn count_words(content: &str) -> u32 {
        // Strip YAML frontmatter
        let body = if content.starts_with("---") {
            if let Some(end) = content[3..].find("\n---") {
                &content[3 + end + 4..]
            } else {
                content
            }
        } else {
            content
        };
        // Strip common markdown markers and count unicode scalar values
        let stripped: String = body
            .chars()
            .filter(|c| !matches!(c, '#' | '*' | '_' | '`' | '~' | '[' | ']' | '(' | ')'))
            .collect();
        stripped.split_whitespace().count() as u32
    }

    /// Extract [[title]] wikilink targets from content.
    fn extract_wikilinks(content: &str) -> Vec<String> {
        let re = Regex::new(r"\[\[([^\]]+)\]\]").unwrap();
        re.captures_iter(content)
            .map(|cap| cap[1].to_string())
            .collect()
    }

    /// Delete old links for source_id and insert new ones by looking up target titles.
    fn update_item_links(conn: &Connection, source_id: i64, titles: &[String]) -> Result<()> {
        conn.execute(
            "DELETE FROM knowledge_item_links WHERE source_id = ?",
            params![source_id],
        )?;
        for title in titles {
            let target_id: Option<i64> = conn
                .query_row(
                    "SELECT id FROM knowledge_items WHERE title = ? LIMIT 1",
                    params![title],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(tid) = target_id {
                conn.execute(
                    "INSERT OR IGNORE INTO knowledge_item_links (source_id, target_id) VALUES (?, ?)",
                    params![source_id, tid],
                )?;
            }
        }
        Ok(())
    }

    /// Open or migrate the local database.
    pub fn new<P: AsRef<Path>>(path: P, crypto: Arc<Crypto>) -> Result<Self> {
        let mut conn = Connection::open(path)?;

        // Create all tables in one transaction
        let tx = conn.transaction()?;

        plugin_private::initialize(&tx)?;

        // History table
        tx.execute(
            "CREATE TABLE IF NOT EXISTS history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                content TEXT NOT NULL,
                kind TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                is_sensitive BOOLEAN NOT NULL DEFAULT 0,
                is_pinned BOOLEAN NOT NULL DEFAULT 0,
                source_app TEXT,
                data_type TEXT NOT NULL DEFAULT 'text',
                collection_id INTEGER,
                note TEXT,
                html_content TEXT,
                is_snippet BOOLEAN NOT NULL DEFAULT 0,
                screenshot_id INTEGER
            )",
            [],
        )?;

        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_history_timestamp ON history (timestamp DESC)",
            [],
        )?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_history_pinned ON history (is_pinned DESC)",
            [],
        )?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_history_content_kind ON history (content, kind)",
            [],
        )?;

        // Collections table
        tx.execute(
            "CREATE TABLE IF NOT EXISTS collections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                icon TEXT DEFAULT 'folder',
                color TEXT DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0
            )",
            [],
        )?;

        // Rules table
        tx.execute(
            "CREATE TABLE IF NOT EXISTS rules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                enabled BOOLEAN NOT NULL DEFAULT 1,
                conditions TEXT NOT NULL,
                action_type TEXT NOT NULL,
                collection_id INTEGER
            )",
            [],
        )?;

        // Config table (key-value store)
        tx.execute(
            "CREATE TABLE IF NOT EXISTS config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )",
            [],
        )?;

        tx.commit()?;
        Self::ensure_collection_schema(&conn)?;
        Self::ensure_knowledge_schema(&conn)?;
        Self::enforce_knowledge_groups(&conn)?;
        Self::remove_legacy_knowledge_chat(&conn)?;
        sync::migrate(&mut conn)?;

        // Add REGEXP function for search
        conn.create_scalar_function(
            "REGEXP",
            2,
            FunctionFlags::SQLITE_DETERMINISTIC,
            move |ctx| {
                let regex_s = ctx.get::<String>(0)?;
                let text = ctx.get::<Option<String>>(1)?.unwrap_or_default();
                let regex = Regex::new(&regex_s).map_err(|e| {
                    log::error!("Invalid regex '{}': {}", regex_s, e);
                    rusqlite::Error::UserFunctionError(Box::new(e))
                })?;
                Ok(regex.is_match(&text))
            },
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
            crypto,
        })
    }

    // ==================== History Operations ====================

    pub(crate) fn search_agent_clipboard_text(
        &self,
        query: &str,
        scope: ClipboardTextScope<'_>,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<ClipboardTextEntry>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "WITH matches AS (
                SELECT h.id, h.content, h.timestamp, h.note, h.is_pinned, c.name AS collection, h.source_app, h.data_type,
                       CASE
                         WHEN ?1 = '' OR lower(trim(h.note)) = lower(?1) THEN 0
                         WHEN instr(lower(h.note), lower(?1)) > 0 THEN 1
                         WHEN instr(lower(h.content), lower(?1)) > 0 THEN 2
                         WHEN instr(lower(c.name), lower(?1)) > 0 THEN 3
                         ELSE 4
                       END AS match_rank
                FROM history h
                LEFT JOIN collections c ON h.collection_id = c.id
                WHERE h.is_sensitive = 0 AND h.kind = 'text'
                  AND (?2 IS NULL OR lower(c.name) = lower(?2))
                  AND (?3 IS NULL OR instr(lower(h.source_app), lower(?3)) > 0)
                  AND (?4 IS NULL OR lower(h.data_type) = lower(?4))
                  AND (?5 IS NULL OR h.timestamp >= ?5)
                  AND (?6 IS NULL OR h.timestamp < ?6)
            )
            SELECT id, content, timestamp, note, collection, source_app, data_type
            FROM matches
            WHERE match_rank < 4
            ORDER BY match_rank, CASE WHEN ?1 <> '' THEN collection IS NULL ELSE 0 END,
                     is_pinned DESC, timestamp DESC, id DESC
            LIMIT ?7 OFFSET ?8",
        )?;
        let entries = stmt.query_map(
            params![query, scope.collection, scope.source_app, scope.data_type, scope.from, scope.before, limit, offset],
            ClipboardTextEntry::from_row,
        )?;
        entries.collect()
    }

    pub(crate) fn get_agent_clipboard_text(&self, id: i64) -> Result<Option<ClipboardTextEntry>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT h.id, h.content, h.timestamp, h.note, c.name, h.source_app, h.data_type
             FROM history h LEFT JOIN collections c ON h.collection_id = c.id
             WHERE h.id = ?1 AND h.is_sensitive = 0 AND h.kind = 'text'",
            params![id],
            ClipboardTextEntry::from_row,
        )
        .optional()
    }

    fn build_history_filter(
        &self,
        query: &Option<String>,
        search_regex: bool,
        search_case_sensitive: bool,
        collection_scope: &Option<String>,
        collection_id: Option<i64>,
        active_filter: &Option<String>,
        source_app: &Option<String>,
        time_range: &Option<String>,
    ) -> (String, Vec<Box<dyn rusqlite::ToSql>>) {
        let mut sql = String::from(" WHERE 1=1");
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

        if let Some(q) = query {
            if !q.is_empty() {
                if search_regex {
                    sql.push_str(" AND content REGEXP ?");
                } else if search_case_sensitive {
                    sql.push_str(" AND content LIKE ?");
                } else {
                    sql.push_str(" AND LOWER(content) LIKE LOWER(?)");
                }
                let pattern = if search_regex {
                    q.clone()
                } else {
                    format!("%{}%", q)
                };
                params.push(Box::new(pattern));
            }
        }

        match collection_scope.as_deref() {
            Some("all_collections") => {
                sql.push_str(" AND collection_id IS NOT NULL");
            }
            Some("collection_detail") => {
                if let Some(cid) = collection_id {
                    sql.push_str(" AND collection_id = ?");
                    params.push(Box::new(cid));
                } else {
                    sql.push_str(" AND 1 = 0");
                }
            }
            _ => {}
        }

        if let Some(filter) = active_filter {
            match filter.as_str() {
                "text" => sql.push_str(" AND data_type = 'text'"),
                "image" => sql.push_str(" AND kind = 'image'"),
                "file" => sql.push_str(" AND kind = 'file'"),
                "sensitive" => sql.push_str(" AND is_sensitive = 1"),
                "snippet" => sql.push_str(" AND is_snippet = 1"),
                "url" => sql.push_str(" AND data_type = 'url'"),
                "email" => sql.push_str(" AND data_type = 'email'"),
                "code" => sql.push_str(" AND data_type = 'code'"),
                "phone" => sql.push_str(" AND data_type = 'phone'"),
                _ => {}
            }
        }

        if let Some(app) = source_app {
            if !app.is_empty() {
                sql.push_str(" AND source_app = ?");
                params.push(Box::new(app.clone()));
            }
        }

        if let Some(range) = time_range {
            let now = chrono::Local::now();
            let cutoff = match range.as_str() {
                "today" => Some(now.date_naive().and_hms_opt(0, 0, 0).unwrap()),
                "yesterday" => Some(
                    (now.date_naive() - chrono::Duration::days(1))
                        .and_hms_opt(0, 0, 0)
                        .unwrap(),
                ),
                "week" => Some(
                    (now.date_naive() - chrono::Duration::days(7))
                        .and_hms_opt(0, 0, 0)
                        .unwrap(),
                ),
                "month" => Some(
                    (now.date_naive() - chrono::Duration::days(30))
                        .and_hms_opt(0, 0, 0)
                        .unwrap(),
                ),
                _ => None,
            };
            if let Some(cutoff_time) = cutoff {
                sql.push_str(" AND timestamp >= ?");
                params.push(Box::new(
                    cutoff_time.format("%Y-%m-%d %H:%M:%S").to_string(),
                ));
            }
        }

        (sql, params)
    }

    pub fn get_history(
        &self,
        page: usize,
        page_size: usize,
        query: Option<String>,
        search_regex: bool,
        search_case_sensitive: bool,
        collection_scope: Option<String>,
        collection_id: Option<i64>,
        active_filter: Option<String>,
        source_app: Option<String>,
        time_range: Option<String>,
        sort_mode: Option<String>,
    ) -> Result<Vec<ClipboardItem>> {
        let conn = self.conn.lock().unwrap();
        let offset = (page - 1) * page_size;

        let (where_clause, mut params) = self.build_history_filter(
            &query,
            search_regex,
            search_case_sensitive,
            &collection_scope,
            collection_id,
            &active_filter,
            &source_app,
            &time_range,
        );

        let mut sql = format!(
            "SELECT id, content, kind, timestamp, is_sensitive, is_pinned, source_app, data_type, collection_id, note, html_content, is_snippet, screenshot_id FROM history{}",
            where_clause
        );

        let order_clause = match sort_mode.as_deref() {
            Some("oldest") => " ORDER BY is_pinned DESC, timestamp ASC",
            Some("source_app") => " ORDER BY is_pinned DESC, source_app ASC, timestamp DESC",
            _ => " ORDER BY is_pinned DESC, timestamp DESC",
        };
        sql.push_str(order_clause);
        sql.push_str(" LIMIT ? OFFSET ?");
        params.push(Box::new(page_size));
        params.push(Box::new(offset));

        let mut stmt = conn.prepare(&sql)?;
        let params_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();

        let rows = stmt.query_map(params_refs.as_slice(), |row| {
            let id: i64 = row.get(0)?;
            let content: String = row.get(1)?;
            let kind: String = row.get(2)?;
            let timestamp: String = row.get(3)?;
            let is_sensitive: bool = row.get(4)?;
            let is_pinned: bool = row.get(5)?;
            let source_app: Option<String> = row.get(6)?;
            let data_type: String = row.get(7)?;
            let collection_id: Option<i64> = row.get(8)?;
            let note: Option<String> = row.get(9)?;
            let html_content: Option<String> = row.get(10)?;
            let is_snippet: bool = row.get(11)?;
            let screenshot_id: Option<i64> = row.get(12)?;

            let final_content = if is_sensitive && kind == "text" {
                self.crypto.decrypt(&content).unwrap_or(content)
            } else {
                content
            };

            let final_html = if let Some(html) = html_content {
                if is_sensitive {
                    Some(self.crypto.decrypt(&html).unwrap_or(html))
                } else {
                    Some(html)
                }
            } else {
                None
            };

            Ok(ClipboardItem {
                id: Some(id),
                content: final_content,
                kind,
                timestamp,
                is_sensitive,
                is_pinned,
                source_app,
                data_type,
                collection_id,
                note,
                html_content: final_html,
                is_snippet,
                screenshot_id,
            })
        })?;

        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn insert_item(
        &self,
        item: &ClipboardItem,
        max_size: usize,
    ) -> Result<(Option<ClipboardItem>, Vec<ClipboardItem>)> {
        let conn = self.conn.lock().unwrap();

        let content_to_store = if item.is_sensitive && item.kind == "text" {
            self.crypto
                .encrypt(&item.content)
                .unwrap_or(item.content.clone())
        } else {
            item.content.clone()
        };

        let html_to_store = if let Some(html) = &item.html_content {
            if item.is_sensitive {
                Some(self.crypto.encrypt(html).unwrap_or(html.clone()))
            } else {
                Some(html.clone())
            }
        } else {
            None
        };

        // Creating a snippet with matching text preserves the captured format
        // and source while saving it for reuse.
        let updated_count = if item.is_snippet {
            conn.execute(
                "UPDATE history SET is_snippet = 1, note = COALESCE(?1, note)
                 WHERE id = (
                    SELECT id FROM history WHERE content = ?2 AND kind = ?3 AND is_sensitive = 0
                    ORDER BY is_snippet DESC, timestamp DESC, id DESC LIMIT 1
                 )",
                params![item.note, content_to_store, item.kind],
            )?
        } else {
            conn.execute(
                "UPDATE history SET timestamp = ?1, source_app = ?2, html_content = ?3 WHERE content = ?4 AND kind = ?5",
                params![item.timestamp, item.source_app, html_to_store, content_to_store, item.kind],
            )?
        };

        let inserted_or_updated_item: Option<ClipboardItem> = if updated_count == 0 {
            // Insert new item
            conn.execute(
                "INSERT INTO history (content, kind, timestamp, is_sensitive, is_pinned, source_app, data_type, collection_id, note, html_content, is_snippet, screenshot_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    content_to_store,
                    item.kind,
                    item.timestamp,
                    item.is_sensitive,
                    item.is_pinned,
                    item.source_app,
                    item.data_type,
                    item.collection_id,
                    item.note,
                    html_to_store,
                    item.is_snippet,
                    item.screenshot_id
                ],
            )?;

            // Return the newly inserted item with its ID
            let id = conn.last_insert_rowid();
            Some(ClipboardItem {
                id: Some(id),
                content: item.content.clone(),
                kind: item.kind.clone(),
                timestamp: item.timestamp.clone(),
                is_sensitive: item.is_sensitive,
                is_pinned: item.is_pinned,
                source_app: item.source_app.clone(),
                data_type: item.data_type.clone(),
                collection_id: item.collection_id,
                note: item.note.clone(),
                html_content: item.html_content.clone(),
                is_snippet: item.is_snippet,
                screenshot_id: item.screenshot_id,
            })
        } else {
            // Return the updated item - query it to get the ID
            let existing = conn.query_row(
                "SELECT id, content, kind, timestamp, is_sensitive, is_pinned, source_app, data_type, collection_id, note, html_content, is_snippet, screenshot_id FROM history WHERE content = ?1 AND kind = ?2
                 AND (NOT ?3 OR (is_snippet = 1 AND is_sensitive = 0))
                 ORDER BY CASE WHEN ?3 THEN timestamp END DESC, CASE WHEN ?3 THEN id END DESC LIMIT 1",
                params![content_to_store, item.kind, item.is_snippet],
                |row| {
                    let id: i64 = row.get(0)?;
                    let content: String = row.get(1)?;
                    let kind: String = row.get(2)?;
                    let timestamp: String = row.get(3)?;
                    let is_sensitive: bool = row.get(4)?;
                    let is_pinned: bool = row.get(5)?;
                    let source_app: Option<String> = row.get(6)?;
                    let data_type: String = row.get(7)?;
                    let collection_id: Option<i64> = row.get(8)?;
                    let note: Option<String> = row.get(9)?;
                    let html_content: Option<String> = row.get(10)?;
                    let is_snippet: bool = row.get(11)?;
                    let screenshot_id: Option<i64> = row.get(12)?;

                    let final_content = if is_sensitive && kind == "text" {
                        self.crypto.decrypt(&content).unwrap_or(content)
                    } else {
                        content
                    };

                    let final_html = if let Some(html) = html_content {
                        if is_sensitive {
                            Some(self.crypto.decrypt(&html).unwrap_or(html))
                        } else {
                            Some(html)
                        }
                    } else {
                        None
                    };

                    Ok(ClipboardItem {
                        id: Some(id),
                        content: final_content,
                        kind,
                        timestamp,
                        is_sensitive,
                        is_pinned,
                        source_app,
                        data_type,
                        collection_id,
                        note,
                        html_content: final_html,
                        is_snippet,
                        screenshot_id,
                    })
                },
            ).optional()?;

            existing
        };

        // Touch collection updated_at
        let effective_collection_id = inserted_or_updated_item
            .as_ref()
            .and_then(|i| i.collection_id);
        Self::touch_collection_updated_at(&conn, effective_collection_id)?;

        // Prune if exceeding max_size
        let count: usize = conn.query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))?;
        if count > max_size {
            let delete_count = count - max_size;
            let mut stmt = conn.prepare(&format!(
                "SELECT id, content, kind, timestamp, is_sensitive, is_pinned, source_app, data_type, collection_id, note, html_content, is_snippet, screenshot_id FROM history WHERE is_pinned = 0 AND collection_id IS NULL AND is_snippet = 0 ORDER BY timestamp ASC LIMIT {}",
                delete_count
            ))?;

            let rows = stmt.query_map([], |row| {
                Ok(ClipboardItem {
                    id: Some(row.get::<_, i64>(0)?),
                    content: row.get::<_, String>(1)?,
                    kind: row.get::<_, String>(2)?,
                    timestamp: row.get::<_, String>(3)?,
                    is_sensitive: row.get::<_, bool>(4)?,
                    is_pinned: row.get::<_, bool>(5)?,
                    source_app: row.get::<_, Option<String>>(6)?,
                    data_type: row.get::<_, String>(7)?,
                    collection_id: row.get::<_, Option<i64>>(8)?,
                    note: row.get::<_, Option<String>>(9)?,
                    html_content: row.get::<_, Option<String>>(10)?,
                    is_snippet: row.get::<_, bool>(11)?,
                    screenshot_id: row.get::<_, Option<i64>>(12)?,
                })
            })?;

            let mut pruned_items = Vec::new();
            for row in rows {
                pruned_items.push(row?);
            }

            // Delete pruned items
            for pruned in &pruned_items {
                if let Some(id) = pruned.id {
                    sync::queue::evict(&conn, id)?;
                }
            }

            return Ok((inserted_or_updated_item, pruned_items));
        }

        Ok((inserted_or_updated_item, Vec::new()))
    }

    pub fn delete_item(&self, id: i64) -> Result<Option<ClipboardItem>> {
        let conn = self.conn.lock().unwrap();

        let item = conn.query_row(
            "SELECT id, content, kind, timestamp, is_sensitive, is_pinned, source_app, data_type, collection_id, note, html_content, is_snippet, screenshot_id FROM history WHERE id = ?",
            params![id],
            |row| {
                Ok(ClipboardItem {
                    id: Some(row.get::<_, i64>(0)?),
                    content: row.get::<_, String>(1)?,
                    kind: row.get::<_, String>(2)?,
                    timestamp: row.get::<_, String>(3)?,
                    is_sensitive: row.get::<_, bool>(4)?,
                    is_pinned: row.get::<_, bool>(5)?,
                    source_app: row.get::<_, Option<String>>(6)?,
                    data_type: row.get::<_, String>(7)?,
                    collection_id: row.get::<_, Option<i64>>(8)?,
                    note: row.get::<_, Option<String>>(9)?,
                    html_content: row.get::<_, Option<String>>(10)?,
                    is_snippet: row.get::<_, bool>(11)?,
                    screenshot_id: row.get::<_, Option<i64>>(12)?,
                })
            },
        ).optional()?;

        if let Some(_) = &item {
            conn.execute("DELETE FROM history WHERE id = ?", params![id])?;
        }

        Ok(item)
    }

    pub fn toggle_sensitive(&self, id: i64) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let current: bool = conn.query_row(
            "SELECT is_sensitive FROM history WHERE id = ?",
            params![id],
            |row| row.get(0),
        )?;
        let new_state = !current;
        conn.execute(
            "UPDATE history SET is_sensitive = ? WHERE id = ?",
            params![new_state, id],
        )?;
        Ok(new_state)
    }

    pub fn toggle_pin(&self, id: i64) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let current: bool = conn.query_row(
            "SELECT is_pinned FROM history WHERE id = ?",
            params![id],
            |row| row.get(0),
        )?;
        let new_state = !current;
        conn.execute(
            "UPDATE history SET is_pinned = ? WHERE id = ?",
            params![new_state, id],
        )?;
        Ok(new_state)
    }

    pub fn toggle_snippet(&self, id: i64) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let current: bool = conn.query_row(
            "SELECT is_snippet FROM history WHERE id = ?",
            params![id],
            |row| row.get(0),
        )?;
        let new_state = !current;
        conn.execute(
            "UPDATE history SET is_snippet = ? WHERE id = ?",
            params![new_state, id],
        )?;
        Ok(new_state)
    }

    pub fn update_content(
        &self,
        id: i64,
        content: String,
        data_type: String,
        note: Option<String>,
        html_content: Option<String>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE history SET content = ?, data_type = ?, note = ?, html_content = ? WHERE id = ?",
            params![content, data_type, note, html_content, id],
        )?;
        Ok(())
    }

    pub fn clear_history(
        &self,
        clear_pinned: bool,
        clear_collected: bool,
    ) -> Result<Vec<ClipboardItem>> {
        let conn = self.conn.lock().unwrap();

        // Build delete condition
        let where_clause = if clear_pinned && clear_collected {
            "1=1"
        } else if clear_pinned {
            "collection_id IS NULL"
        } else if clear_collected {
            "is_pinned = 0"
        } else {
            "is_pinned = 0 AND collection_id IS NULL"
        };

        // Get items to be deleted
        let mut stmt = conn.prepare(&format!(
            "SELECT id, content, kind, timestamp, is_sensitive, is_pinned, source_app, data_type, collection_id, note, html_content, is_snippet, screenshot_id FROM history WHERE {}",
            where_clause
        ))?;

        let rows = stmt.query_map([], |row| {
            Ok(ClipboardItem {
                id: Some(row.get::<_, i64>(0)?),
                content: row.get::<_, String>(1)?,
                kind: row.get::<_, String>(2)?,
                timestamp: row.get::<_, String>(3)?,
                is_sensitive: row.get::<_, bool>(4)?,
                is_pinned: row.get::<_, bool>(5)?,
                source_app: row.get::<_, Option<String>>(6)?,
                data_type: row.get::<_, String>(7)?,
                collection_id: row.get::<_, Option<i64>>(8)?,
                note: row.get::<_, Option<String>>(9)?,
                html_content: row.get::<_, Option<String>>(10)?,
                is_snippet: row.get::<_, bool>(11)?,
                screenshot_id: row.get::<_, Option<i64>>(12)?,
            })
        })?;

        let mut deleted_items = Vec::new();
        for row in rows {
            deleted_items.push(row?);
        }

        // Delete
        conn.execute(&format!("DELETE FROM history WHERE {}", where_clause), [])?;

        Ok(deleted_items)
    }

    pub fn get_item_content(&self, id: i64) -> Result<String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT content, is_sensitive FROM history WHERE id = ?",
            params![id],
            |row| {
                let content: String = row.get(0)?;
                let is_sensitive: bool = row.get(1)?;
                if is_sensitive {
                    Ok(self.crypto.decrypt(&content).unwrap_or(content))
                } else {
                    Ok(content)
                }
            },
        )
    }

    pub fn get_item_by_id(&self, id: i64) -> Result<Option<ClipboardItem>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, content, kind, timestamp, is_sensitive, is_pinned, source_app, data_type, collection_id, note, html_content, is_snippet, screenshot_id FROM history WHERE id = ?",
            params![id],
            |row| {
                let content: String = row.get(1)?;
                let is_sensitive: bool = row.get(4)?;
                let html_content: Option<String> = row.get(10)?;

                let final_content = if is_sensitive {
                    self.crypto.decrypt(&content).unwrap_or(content)
                } else {
                    content
                };

                let final_html = if let Some(html) = html_content {
                    if is_sensitive {
                        Some(self.crypto.decrypt(&html).unwrap_or(html))
                    } else {
                        Some(html)
                    }
                } else {
                    None
                };

                Ok(ClipboardItem {
                    id: Some(row.get::<_, i64>(0)?),
                    content: final_content,
                    kind: row.get::<_, String>(2)?,
                    timestamp: row.get::<_, String>(3)?,
                    is_sensitive,
                    is_pinned: row.get::<_, bool>(5)?,
                    source_app: row.get::<_, Option<String>>(6)?,
                    data_type: row.get::<_, String>(7)?,
                    collection_id: row.get::<_, Option<i64>>(8)?,
                    note: row.get::<_, Option<String>>(9)?,
                    html_content: final_html,
                    is_snippet: row.get::<_, bool>(11)?,
                    screenshot_id: row.get::<_, Option<i64>>(12)?,
                })
            },
        ).optional()
    }

    pub fn count_history_filtered(
        &self,
        query: Option<String>,
        search_regex: bool,
        search_case_sensitive: bool,
        collection_scope: Option<String>,
        collection_id: Option<i64>,
        active_filter: Option<String>,
        source_app: Option<String>,
        time_range: Option<String>,
    ) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        let (where_clause, params) = self.build_history_filter(
            &query,
            search_regex,
            search_case_sensitive,
            &collection_scope,
            collection_id,
            &active_filter,
            &source_app,
            &time_range,
        );

        let sql = format!("SELECT COUNT(*) FROM history{}", where_clause);
        let params_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();

        conn.query_row(&sql, params_refs.as_slice(), |row| row.get(0))
    }

    pub fn update_timestamp(&self, id: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let timestamp = Self::now_string();
        conn.execute(
            "UPDATE history SET timestamp = ? WHERE id = ?",
            params![timestamp, id],
        )?;
        Ok(())
    }

    // ==================== Collection Operations ====================

    pub fn create_collection(&self, name: String) -> Result<Collection> {
        let conn = self.conn.lock().unwrap();
        let created_at = Self::now_string();
        let sort_order: i64 = conn.query_row(
            "SELECT COALESCE(MIN(sort_order) - 1, 0) FROM collections",
            [],
            |row| row.get(0),
        )?;
        conn.execute(
            "INSERT INTO collections (name, created_at, updated_at, sort_order) VALUES (?, ?, ?, ?)",
            params![name, created_at, created_at, sort_order],
        )?;
        let id = conn.last_insert_rowid();
        Ok(Collection {
            id,
            name,
            created_at: created_at.clone(),
            updated_at: created_at,
            icon: "folder".to_string(),
            color: "".to_string(),
            sort_order,
            item_count: 0,
        })
    }

    pub fn get_collections(&self) -> Result<Vec<Collection>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT c.id, c.name, c.created_at, c.updated_at, c.icon, c.color, c.sort_order, COUNT(h.id) as item_count
             FROM collections c
             LEFT JOIN history h ON h.collection_id = c.id
             GROUP BY c.id, c.name, c.created_at, c.updated_at, c.icon, c.color, c.sort_order
             ORDER BY c.sort_order ASC, c.updated_at DESC, c.created_at DESC, c.id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Collection {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
                updated_at: row.get(3)?,
                icon: row
                    .get::<_, Option<String>>(4)?
                    .unwrap_or_else(|| "folder".to_string()),
                color: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                sort_order: row.get(6)?,
                item_count: row.get(7)?,
            })
        })?;
        let mut collections = Vec::new();
        for row in rows {
            collections.push(row?);
        }
        Ok(collections)
    }

    pub fn update_collection(
        &self,
        id: i64,
        name: String,
        icon: Option<String>,
        color: Option<String>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET name = ?, icon = ?, color = ?, updated_at = ? WHERE id = ?",
            params![name, icon, color, Self::now_string(), id],
        )?;
        Ok(())
    }

    pub fn delete_collection(&self, id: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        // Unlink items from this collection
        conn.execute(
            "UPDATE history SET collection_id = NULL WHERE collection_id = ?",
            params![id],
        )?;
        conn.execute("DELETE FROM collections WHERE id = ?", params![id])?;
        Ok(())
    }

    pub fn set_item_collection(&self, item_id: i64, collection_id: Option<i64>) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let previous_collection_id = conn
            .query_row(
                "SELECT collection_id FROM history WHERE id = ?",
                params![item_id],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()?
            .flatten();

        conn.execute(
            "UPDATE history SET collection_id = ? WHERE id = ?",
            params![collection_id, item_id],
        )?;
        Self::touch_collection_updated_at(&conn, previous_collection_id)?;
        Self::touch_collection_updated_at(&conn, collection_id)?;
        Ok(())
    }

    // ==================== Knowledge Group Operations ====================

    pub fn create_knowledge_group(
        &self,
        name: String,
        icon: Option<String>,
        color: Option<String>,
    ) -> Result<KnowledgeGroup> {
        let conn = self.conn.lock().unwrap();
        let created_at = Self::now_string();
        let sort_order: i64 = conn.query_row(
            "SELECT COALESCE(MIN(sort_order) - 1, 0) FROM knowledge_groups",
            [],
            |row| row.get(0),
        )?;
        let icon = icon.unwrap_or_else(|| "box".to_string());
        let color = color.unwrap_or_default();
        conn.execute(
            "INSERT INTO knowledge_groups (name, created_at, updated_at, icon, color, sort_order)
             VALUES (?, ?, ?, ?, ?, ?)",
            params![name, created_at, created_at, icon, color, sort_order],
        )?;
        let id = conn.last_insert_rowid();
        Ok(KnowledgeGroup {
            id,
            name,
            created_at: created_at.clone(),
            updated_at: created_at,
            icon,
            color,
            sort_order,
        })
    }

    pub fn get_knowledge_groups(&self) -> Result<Vec<KnowledgeGroup>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, created_at, updated_at, icon, color, sort_order
             FROM knowledge_groups
             ORDER BY sort_order ASC, updated_at DESC, created_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([], |row| Self::knowledge_group_from_row(row, 0))?;

        let mut groups = Vec::new();
        for row in rows {
            groups.push(row?);
        }
        Ok(groups)
    }

    fn knowledge_group_from_row(row: &rusqlite::Row, start: usize) -> Result<KnowledgeGroup> {
        Ok(KnowledgeGroup {
            id: row.get(start)?,
            name: row.get(start + 1)?,
            created_at: row.get(start + 2)?,
            updated_at: row.get(start + 3)?,
            icon: row.get(start + 4)?,
            color: row.get(start + 5)?,
            sort_order: row.get(start + 6)?,
        })
    }

    pub fn list_knowledge_groups_page(&self, offset: u32, limit: u32) -> Result<KnowledgePageResult<KnowledgeGroup>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, created_at, updated_at, icon, color, sort_order
             FROM knowledge_groups
             ORDER BY sort_order ASC, updated_at DESC, created_at DESC, id DESC
             LIMIT ? OFFSET ?",
        )?;
        let rows = stmt.query_map(params![i64::from(limit) + 1, offset], |row| Self::knowledge_group_from_row(row, 0))?;
        Ok(KnowledgePageResult::from_rows(rows.collect::<Result<Vec<_>>>()?, limit))
    }

    pub fn count_active_knowledge_items(&self) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT COUNT(*) FROM knowledge_items WHERE status = 'active'",
            [],
            |row| row.get(0),
        )
    }

    /// Returns a map of group_id → item count (ungrouped items stored under key None).
    pub fn count_knowledge_items_per_group(
        &self,
    ) -> Result<std::collections::HashMap<Option<i64>, i64>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT knowledge_group_id, COUNT(*) FROM knowledge_items GROUP BY knowledge_group_id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, i64>(1)?))
        })?;
        let mut map = std::collections::HashMap::new();
        for row in rows {
            let (gid, count) = row?;
            map.insert(gid, count);
        }
        Ok(map)
    }

    pub fn update_knowledge_group(
        &self,
        id: i64,
        name: String,
        icon: Option<String>,
        color: Option<String>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE knowledge_groups
             SET name = ?, icon = ?, color = ?, updated_at = ?
             WHERE id = ?",
            params![
                name,
                icon.unwrap_or_else(|| "box".to_string()),
                color.unwrap_or_default(),
                Self::now_string(),
                id
            ],
        )?;
        Ok(())
    }

    pub fn delete_knowledge_group(&self, id: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM knowledge_groups WHERE id = ?", params![id])?;
        Ok(())
    }

    // ==================== Knowledge Item Operations ====================

    pub fn create_knowledge_item(
        &self,
        title: String,
        summary: String,
        content: String,
        knowledge_group_id: Option<i64>,
        source_kind: String,
        status: Option<String>,
        tags: Vec<String>,
        source_clipboard_id: Option<i64>,
    ) -> Result<KnowledgeItem> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let item = Self::insert_knowledge_item(
            &tx, title, summary, content, knowledge_group_id, source_kind, status, tags, source_clipboard_id,
        )?;
        tx.commit()?;
        Ok(item)
    }

    /// Verify the group shown in an AI approval and create the note atomically.
    pub fn create_approved_knowledge_item(
        &self,
        group_id: i64,
        expected_group_name: &str,
        title: String,
        content: String,
    ) -> Result<Option<KnowledgeItem>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let valid: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM knowledge_groups WHERE id = ? AND name = ?)",
            params![group_id, expected_group_name],
            |row| row.get(0),
        )?;
        if !valid {
            return Ok(None);
        }
        let item = Self::insert_knowledge_item(
            &tx, title, String::new(), content, Some(group_id), "manual".into(), None, vec![], None,
        )?;
        tx.commit()?;
        Ok(Some(item))
    }

    fn insert_knowledge_item(
        conn: &Connection,
        title: String,
        summary: String,
        content: String,
        knowledge_group_id: Option<i64>,
        source_kind: String,
        status: Option<String>,
        tags: Vec<String>,
        source_clipboard_id: Option<i64>,
    ) -> Result<KnowledgeItem> {
        let created_at = Self::now_string();
        let title = Self::normalize_knowledge_title(title);
        let status = status.unwrap_or_else(|| "active".to_string());
        let word_count = Self::count_words(&content);
        let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());

        conn.execute(
            "INSERT INTO knowledge_items
             (title, summary, content, knowledge_group_id, source_kind, status,
              created_at, updated_at, word_count, tags, source_clipboard_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                title,
                summary,
                content,
                knowledge_group_id,
                source_kind,
                status,
                created_at,
                created_at,
                word_count,
                tags_json,
                source_clipboard_id
            ],
        )?;

        let id = conn.last_insert_rowid();

        // Update FTS5
        conn.execute(
            "INSERT OR REPLACE INTO knowledge_fts(rowid, title, content, tags) VALUES (?, ?, ?, ?)",
            params![id, &title, &content, &tags_json],
        )?;

        // Update wikilinks
        let wikilink_titles = Self::extract_wikilinks(&content);
        Self::update_item_links(conn, id, &wikilink_titles)?;

        Ok(KnowledgeItem {
            id,
            title,
            summary,
            content,
            knowledge_group_id,
            source_kind,
            status,
            created_at: created_at.clone(),
            updated_at: created_at,
            word_count,
            tags,
            source_clipboard_id,
        })
    }

    fn row_to_knowledge_item(row: &rusqlite::Row) -> rusqlite::Result<KnowledgeItem> {
        let tags_json: String = row
            .get::<_, Option<String>>(9)?
            .unwrap_or_else(|| "[]".to_string());
        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        Ok(KnowledgeItem {
            id: row.get(0)?,
            title: row.get(1)?,
            summary: row.get(2)?,
            content: row.get(3)?,
            knowledge_group_id: row.get(4)?,
            source_kind: row.get(5)?,
            status: row.get(6)?,
            created_at: row.get(7)?,
            updated_at: row.get(8)?,
            tags,
            word_count: row.get::<_, Option<u32>>(10)?.unwrap_or(0),
            source_clipboard_id: row.get(11)?,
        })
    }

    pub fn get_knowledge_item(&self, id: i64) -> Result<Option<KnowledgeItem>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, title, summary, content, knowledge_group_id, source_kind, status,
             created_at, updated_at, tags, word_count, source_clipboard_id
             FROM knowledge_items WHERE id = ?",
            params![id],
            Self::row_to_knowledge_item,
        )
        .optional()
    }

    pub fn list_knowledge_entries(&self) -> Result<Vec<KnowledgeEntry>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, title, knowledge_group_id, status, tags FROM knowledge_items
             WHERE knowledge_group_id IS NOT NULL AND status = 'active'
             ORDER BY updated_at DESC, created_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([], Self::knowledge_entry_from_row)?;
        rows.collect()
    }

    pub fn list_knowledge_overview_page(
        &self,
        after_id: i64,
        limit: u32,
    ) -> Result<KnowledgePageResult<KnowledgeOverviewEntry>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT i.id, i.title, g.name
             FROM knowledge_items i LEFT JOIN knowledge_groups g ON g.id = i.knowledge_group_id
             WHERE i.id > ? AND i.status = 'active'
             ORDER BY i.id ASC
             LIMIT ?",
        )?;
        let rows = stmt.query_map(params![after_id, i64::from(limit) + 1], |row| {
            Ok(KnowledgeOverviewEntry {
                id: row.get(0)?,
                title: row.get(1)?,
                group: row.get(2)?,
            })
        })?;
        Ok(KnowledgePageResult::from_rows(
            rows.collect::<Result<Vec<_>>>()?,
            limit,
        ))
    }

    fn knowledge_entry_from_row(row: &rusqlite::Row) -> Result<KnowledgeEntry> {
        let tags: Option<String> = row.get(4)?;
        Ok(KnowledgeEntry {
            id: row.get(0)?,
            title: row.get(1)?,
            knowledge_group_id: row.get(2)?,
            status: row.get(3)?,
            tags: tags.and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default(),
        })
    }

    pub fn list_knowledge_entries_page(
        &self, group_id: i64, offset: u32, limit: u32,
    ) -> Result<KnowledgePageResult<KnowledgeEntry>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, title, knowledge_group_id, status, tags FROM knowledge_items
             WHERE knowledge_group_id = ? AND status = 'active'
             ORDER BY updated_at DESC, created_at DESC, id DESC
             LIMIT ? OFFSET ?",
        )?;
        let rows = stmt.query_map(params![group_id, i64::from(limit) + 1, offset], Self::knowledge_entry_from_row)?;
        Ok(KnowledgePageResult::from_rows(rows.collect::<Result<Vec<_>>>()?, limit))
    }

    pub fn search_knowledge_sidebar(
        &self, query: &str, offset: u32, limit: u32,
    ) -> Result<KnowledgePageResult<KnowledgeSidebarSearchHit>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(KnowledgePageResult::from_rows(Vec::new(), limit));
        }
        self.search_knowledge_sources(query, None, None, offset, limit)
    }

    pub(crate) fn search_knowledge_sources(
        &self, query: &str, group: Option<&str>, tag: Option<&str>, offset: u32, limit: u32,
    ) -> Result<KnowledgePageResult<KnowledgeSidebarSearchHit>> {
        let conn = self.conn.lock().unwrap();
        // Literal substring matching also handles CJK text and Markdown punctuation,
        // which do not always match the token boundaries of the general FTS command.
        let mut stmt = conn.prepare(
            "SELECT i.id, i.title, i.knowledge_group_id, i.status, i.tags,
                    g.id, g.name, g.created_at, g.updated_at, g.icon, g.color, g.sort_order,
                    CASE WHEN ?1 <> '' AND instr(lower(i.content), lower(?1)) > 0
                         THEN substr(i.content, max(1, instr(lower(i.content), lower(?1)) - 100), 360)
                         ELSE substr(coalesce(nullif(i.summary, ''), i.content), 1, 360) END
             FROM knowledge_items i JOIN knowledge_groups g ON g.id = i.knowledge_group_id
             WHERE i.status = 'active'
               AND (?4 IS NULL OR lower(g.name) = lower(?4))
               AND (?5 IS NULL OR EXISTS (
                    SELECT 1 FROM json_each(CASE WHEN json_valid(i.tags) THEN i.tags ELSE '[]' END) t
                    WHERE t.type = 'text' AND lower(t.value) = lower(?5)
               ))
               AND (?1 = '' OR instr(lower(i.title), lower(?1)) > 0
                    OR instr(lower(i.summary), lower(?1)) > 0
                    OR instr(lower(i.content), lower(?1)) > 0
                    OR EXISTS (
                        SELECT 1 FROM json_each(CASE WHEN json_valid(i.tags) THEN i.tags ELSE '[]' END) t
                        WHERE t.type = 'text' AND instr(lower(t.value), lower(?1)) > 0
                    ))
             ORDER BY i.updated_at DESC, i.created_at DESC, i.id DESC
             LIMIT ?2 OFFSET ?3",
        )?;
        let rows = stmt.query_map(params![query, i64::from(limit) + 1, offset, group, tag], |row| {
            Ok(KnowledgeSidebarSearchHit {
                entry: Self::knowledge_entry_from_row(row)?,
                group: Self::knowledge_group_from_row(row, 5)?,
                excerpt: row.get(12)?,
            })
        })?;
        Ok(KnowledgePageResult::from_rows(rows.collect::<Result<Vec<_>>>()?, limit))
    }

    pub fn list_knowledge_tags(&self) -> Result<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT t.value FROM knowledge_items i,
             json_each(CASE WHEN json_valid(i.tags) THEN i.tags ELSE '[]' END) t
             WHERE i.status = 'active' AND t.type = 'text' ORDER BY t.value",
        )?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        rows.collect()
    }

    pub fn list_knowledge_trash(&self) -> Result<Vec<KnowledgeTrashEntry>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT i.id, i.title, g.name, i.trash_expires_at
             FROM knowledge_items i LEFT JOIN knowledge_groups g ON g.id = i.knowledge_group_id
             WHERE i.status = 'archived'
             ORDER BY i.trash_expires_at IS NULL, i.trash_expires_at, i.updated_at DESC, i.id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(KnowledgeTrashEntry {
                id: row.get(0)?,
                title: row.get(1)?,
                group_name: row.get(2)?,
                expires_at: row.get(3)?,
            })
        })?;
        rows.collect()
    }

    pub fn list_knowledge_items(
        &self,
        query: Option<String>,
        knowledge_group_id: Option<i64>,
        include_ungrouped: bool,
    ) -> Result<Vec<KnowledgeItem>> {
        let conn = self.conn.lock().unwrap();
        let mut sql = String::from(
            "SELECT id, title, summary, content, knowledge_group_id, source_kind, status,
             created_at, updated_at, tags, word_count, source_clipboard_id
             FROM knowledge_items WHERE 1=1",
        );
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

        if let Some(q) = query {
            let trimmed = q.trim();
            if !trimmed.is_empty() {
                sql.push_str(" AND (LOWER(title) LIKE LOWER(?) OR LOWER(summary) LIKE LOWER(?) OR LOWER(content) LIKE LOWER(?))");
                let pattern = format!("%{}%", trimmed);
                params.push(Box::new(pattern.clone()));
                params.push(Box::new(pattern.clone()));
                params.push(Box::new(pattern));
            }
        }

        if let Some(group_id) = knowledge_group_id {
            sql.push_str(" AND knowledge_group_id = ?");
            params.push(Box::new(group_id));
        } else if include_ungrouped {
            sql.push_str(" AND knowledge_group_id IS NULL");
        }

        sql.push_str(" ORDER BY updated_at DESC, created_at DESC, id DESC");

        let params_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_refs.as_slice(), Self::row_to_knowledge_item)?;

        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn update_knowledge_item(
        &self,
        id: i64,
        title: String,
        summary: String,
        content: String,
        knowledge_group_id: Option<i64>,
        source_kind: String,
        status: String,
        tags: Vec<String>,
    ) -> Result<Option<KnowledgeItem>> {
        let conn = self.conn.lock().unwrap();
        let title = Self::normalize_knowledge_title(title);
        let updated_at = Self::now_string();
        let word_count = Self::count_words(&content);
        let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());

        let changed = conn.execute(
            "UPDATE knowledge_items
             SET title = ?, summary = ?, content = ?, knowledge_group_id = ?,
                 source_kind = ?, status = ?, updated_at = ?,
                 word_count = ?, tags = ?
             WHERE id = ? AND status = 'active'",
            params![
                title,
                summary,
                content,
                knowledge_group_id,
                source_kind,
                status,
                updated_at,
                word_count,
                tags_json,
                id
            ],
        )?;
        if changed == 0 {
            return Ok(None);
        }

        // Update FTS5
        conn.execute(
            "INSERT OR REPLACE INTO knowledge_fts(rowid, title, content, tags) VALUES (?, ?, ?, ?)",
            params![id, &title, &content, &tags_json],
        )?;

        // Update wikilinks
        let wikilink_titles = Self::extract_wikilinks(&content);
        Self::update_item_links(&conn, id, &wikilink_titles)?;

        conn.query_row(
            "SELECT id, title, summary, content, knowledge_group_id, source_kind, status,
             created_at, updated_at, tags, word_count, source_clipboard_id
             FROM knowledge_items WHERE id = ?",
            params![id],
            Self::row_to_knowledge_item,
        )
        .optional()
    }

    /// Compare against the exact note shown in the approval UI, then update
    /// its body and derived indexes in one transaction.
    pub fn replace_knowledge_content_if_unchanged(
        &self,
        id: i64,
        expected_title: &str,
        expected_content: &str,
        content: &str,
    ) -> Result<Option<KnowledgeItem>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let updated = tx.execute(
            "UPDATE knowledge_items SET content = ?, word_count = ?, updated_at = ?
             WHERE id = ? AND title = ? AND content = ? AND status = 'active'",
            params![content, Self::count_words(content), Self::now_string(), id, expected_title, expected_content],
        )?;
        if updated == 0 {
            return Ok(None);
        }
        let item = tx.query_row(
            "SELECT id, title, summary, content, knowledge_group_id, source_kind, status,
             created_at, updated_at, tags, word_count, source_clipboard_id
             FROM knowledge_items WHERE id = ?",
            params![id],
            Self::row_to_knowledge_item,
        )?;
        let tags = serde_json::to_string(&item.tags).unwrap_or_else(|_| "[]".into());
        tx.execute(
            "INSERT OR REPLACE INTO knowledge_fts(rowid, title, content, tags) VALUES (?, ?, ?, ?)",
            params![id, &item.title, &item.content, tags],
        )?;
        Self::update_item_links(&tx, id, &Self::extract_wikilinks(&item.content))?;
        tx.commit()?;
        Ok(Some(item))
    }

    pub fn rename_knowledge_item(&self, id: i64, title: String) -> Result<Option<KnowledgeTitle>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let old: Option<String> = tx
            .query_row("SELECT title FROM knowledge_items WHERE id = ?", [id], |row| row.get(0))
            .optional()?;
        let Some(old) = old else { return Ok(None) };
        let title = Self::normalize_knowledge_title(title);
        if title != old {
            // FTS uses the article table as external content; remove the old index
            // entry before its text changes.
            tx.execute("DELETE FROM knowledge_fts WHERE rowid = ?", [id])?;
            tx.execute(
                "UPDATE knowledge_items SET title = ?, updated_at = ? WHERE id = ?",
                params![title, Self::now_string(), id],
            )?;
            tx.execute(
                "INSERT INTO knowledge_fts(rowid, title, content, tags)
                 SELECT id, title, content, tags FROM knowledge_items WHERE id = ?",
                [id],
            )?;
        }
        let result = tx.query_row(
            "SELECT title, updated_at FROM knowledge_items WHERE id = ?",
            [id],
            |row| Ok(KnowledgeTitle { title: row.get(0)?, updated_at: row.get(1)? }),
        )?;
        tx.commit()?;
        Ok(Some(result))
    }

    pub fn set_knowledge_item_trashed(&self, id: i64, expires_at: Option<i64>) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let status = if expires_at.is_some() { "archived" } else { "active" };
        // Do not move the deadline if a duplicate trash request arrives.
        conn.execute(
            "UPDATE knowledge_items SET status = ?1, updated_at = ?2, trash_expires_at = ?3
             WHERE id = ?4 AND status <> ?1",
            params![status, Self::now_string(), expires_at, id],
        ).map(|changed| changed > 0)
    }

    pub fn purge_expired_knowledge_trash(&self, now: i64) -> Result<Vec<i64>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let ids = {
            let mut stmt = tx.prepare(
                "SELECT id FROM knowledge_items
                 WHERE status = 'archived' AND trash_expires_at IS NOT NULL
                 AND trash_expires_at <= ?",
            )?;
            let rows = stmt.query_map([now], |row| row.get(0))?;
            rows.collect::<Result<Vec<i64>>>()?
        };
        for id in &ids {
            Self::remove_trashed_article(&tx, *id)?;
        }
        tx.commit()?;
        Ok(ids)
    }

    fn remove_trashed_article(conn: &Connection, id: i64) -> Result<()> {
        conn.execute("DELETE FROM knowledge_fts WHERE rowid = ?", [id])?;
        conn.execute("DELETE FROM knowledge_item_links WHERE source_id = ?1 OR target_id = ?1", [id])?;
        conn.execute("DELETE FROM knowledge_items WHERE id = ?", [id])?;
        Ok(())
    }

    pub fn delete_knowledge_item(&self, id: i64) -> Result<()> {
        if self.clear_knowledge_trash(&[id])?.is_empty() {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(())
    }

    // Keep the scope tied to the entries the user confirmed. A restored note
    // or one added to Trash after the confirmation opened must not be removed.
    pub fn clear_knowledge_trash(&self, ids: &[i64]) -> Result<Vec<i64>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let mut removed = Vec::new();
        {
            let mut stmt = tx.prepare(
                "SELECT EXISTS (SELECT 1 FROM knowledge_items WHERE id = ? AND status = 'archived')",
            )?;
            for &id in ids {
                if stmt.query_row([id], |row| row.get::<_, bool>(0))? {
                    Self::remove_trashed_article(&tx, id)?;
                    removed.push(id);
                }
            }
        }
        tx.commit()?;
        Ok(removed)
    }

    pub fn search_knowledge(
        &self,
        query: &str,
        knowledge_group_id: Option<i64>,
        limit: usize,
    ) -> Result<Vec<KnowledgeSearchResult>> {
        let conn = self.conn.lock().unwrap();
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(vec![]);
        }
        let mut sql = String::from(
            "SELECT ki.id, ki.title, snippet(knowledge_fts, 1, '<mark>', '</mark>', '...', 15), ki.knowledge_group_id
             FROM knowledge_fts
             JOIN knowledge_items ki ON ki.id = knowledge_fts.rowid
             WHERE knowledge_fts MATCH ? AND ki.status = 'active'",
        );
        let mut params_vec: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(trimmed.to_string())];
        if let Some(gid) = knowledge_group_id {
            sql.push_str(" AND ki.knowledge_group_id = ?");
            params_vec.push(Box::new(gid));
        }
        sql.push_str(" ORDER BY rank LIMIT ?");
        params_vec.push(Box::new(limit as i64));

        let params_refs: Vec<&dyn rusqlite::ToSql> =
            params_vec.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_refs.as_slice(), |row| {
            Ok(KnowledgeSearchResult {
                id: row.get(0)?,
                title: row.get(1)?,
                snippet: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                knowledge_group_id: row.get(3)?,
            })
        })?;
        let mut results = Vec::new();
        for row in rows {
            results.push(row?);
        }
        Ok(results)
    }

    /// Find knowledge items that have a specific tag.
    /// Tags are stored as a JSON array string, e.g. `["rust","programming"]`.
    pub fn find_knowledge_items_by_tag(
        &self,
        tag: &str,
        limit: usize,
    ) -> Result<Vec<KnowledgeItem>> {
        let conn = self.conn.lock().unwrap();
        let pattern = format!("%\"{}\"%", tag.replace('"', ""));
        let mut stmt = conn.prepare(
            "SELECT id, title, summary, content, knowledge_group_id, source_kind, status,
             created_at, updated_at, tags, word_count, source_clipboard_id
             FROM knowledge_items WHERE tags LIKE ?
             ORDER BY updated_at DESC, id DESC LIMIT ?",
        )?;
        let rows = stmt.query_map(params![pattern, limit as i64], Self::row_to_knowledge_item)?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn get_knowledge_backlinks(&self, item_id: i64) -> Result<Vec<KnowledgeBacklink>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT ki.id, ki.title, ki.knowledge_group_id
             FROM knowledge_item_links kl
             JOIN knowledge_items ki ON ki.id = kl.source_id
             WHERE kl.target_id = ? AND ki.status = 'active'
             ORDER BY ki.updated_at DESC",
        )?;
        let rows = stmt.query_map(params![item_id], |row| {
            Ok(KnowledgeBacklink {
                id: row.get(0)?,
                title: row.get(1)?,
                knowledge_group_id: row.get(2)?,
            })
        })?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    // ==================== Rules Operations ====================

    pub fn get_rules(&self) -> Result<Vec<Rule>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, enabled, conditions, action_type, collection_id FROM rules ORDER BY name",
        )?;
        let rows = stmt.query_map([], |row| {
            let conditions_json: String = row.get(3)?;
            let conditions: Vec<RuleCondition> =
                serde_json::from_str(&conditions_json).unwrap_or_default();
            Ok(Rule {
                id: row.get(0)?,
                name: row.get(1)?,
                enabled: row.get::<_, i32>(2)? != 0,
                conditions,
                action: RuleAction {
                    action_type: row.get(4)?,
                    collection_id: row.get(5)?,
                },
            })
        })?;
        let mut rules = Vec::new();
        for row in rows {
            rules.push(row?);
        }
        Ok(rules)
    }

    pub fn add_rule(&self, rule: &Rule) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let conditions_json = serde_json::to_string(&rule.conditions).unwrap_or_default();
        conn.execute(
            "INSERT INTO rules (id, name, enabled, conditions, action_type, collection_id) VALUES (?, ?, ?, ?, ?, ?)",
            params![
                rule.id,
                rule.name,
                rule.enabled as i32,
                conditions_json,
                rule.action.action_type,
                rule.action.collection_id
            ],
        )?;
        Ok(())
    }

    pub fn update_rule(&self, rule: &Rule) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let conditions_json = serde_json::to_string(&rule.conditions).unwrap_or_default();
        conn.execute(
            "UPDATE rules SET name = ?, enabled = ?, conditions = ?, action_type = ?, collection_id = ? WHERE id = ?",
            params![
                rule.name,
                rule.enabled as i32,
                conditions_json,
                rule.action.action_type,
                rule.action.collection_id,
                rule.id
            ],
        )?;
        Ok(())
    }

    pub fn delete_rule(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM rules WHERE id = ?", params![id])?;
        Ok(())
    }

    // ==================== Config Operations ====================

    fn remove_legacy_knowledge_chat(conn: &Connection) -> Result<()> {
        let legacy_exists: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table'
             AND name IN ('ai_messages', 'ai_conversations'))",
            [],
            |row| row.get(0),
        )?;
        if !legacy_exists {
            return Ok(());
        }

        let secure_delete: i64 = conn.query_row("PRAGMA secure_delete", [], |row| row.get(0))?;
        conn.pragma_update(None, "secure_delete", "ON")?;
        let migration = (|| {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "DROP TABLE IF EXISTS ai_messages;
                 DROP TABLE IF EXISTS ai_conversations;",
            )?;
            tx.commit()
        })();
        let restore = conn.pragma_update(None, "secure_delete", secure_delete);
        migration?;
        restore?;

        let journal: String = conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
        if journal.eq_ignore_ascii_case("wal") {
            let busy: i64 = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
            if busy != 0 {
                log::warn!("The knowledge chat cleanup could not truncate an active SQLite WAL");
            }
        }
        Ok(())
    }

    // ==================== Config Operations ====================

    pub fn get_config_value(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT value FROM config WHERE key = ?",
            params![key],
            |row| row.get(0),
        )
        .optional()
    }

    pub fn set_config_value(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn get_all_config(&self) -> Result<std::collections::HashMap<String, String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT key, value FROM config")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut config = std::collections::HashMap::new();
        for row in rows {
            let (key, value) = row?;
            config.insert(key, value);
        }
        Ok(config)
    }
}
