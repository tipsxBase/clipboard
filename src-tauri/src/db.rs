use crate::crypto::Crypto;
use crate::models::{
    ClipboardItem, Collection, KnowledgeBacklink, KnowledgeGroup, KnowledgeItem,
    KnowledgeSearchResult,
};
use crate::rules::{Rule, RuleAction, RuleCondition};
use chrono::Local;
use regex::Regex;
use rusqlite::{functions::FunctionFlags, params, Connection, OptionalExtension, Result};
use std::path::Path;
use std::sync::{Arc, Mutex};

pub struct Database {
    conn: Mutex<Connection>,
    crypto: Arc<Crypto>,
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

        Ok(())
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

    /// Create a new database with all tables.
    /// No migration needed - fresh database design.
    pub fn new<P: AsRef<Path>>(path: P, crypto: Arc<Crypto>) -> Result<Self> {
        let mut conn = Connection::open(path)?;

        // Create all tables in one transaction
        let tx = conn.transaction()?;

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
        Self::ensure_ai_schema(&conn)?;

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

        // Deduplicate: Update timestamp, source_app and html_content if exists
        let updated_count = conn.execute(
            "UPDATE history SET timestamp = ?1, source_app = ?2, html_content = ?3 WHERE content = ?4 AND kind = ?5",
            params![item.timestamp, item.source_app, html_to_store, content_to_store, item.kind],
        )?;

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
                "SELECT id, content, kind, timestamp, is_sensitive, is_pinned, source_app, data_type, collection_id, note, html_content, is_snippet, screenshot_id FROM history WHERE content = ? AND kind = ?",
                params![content_to_store, item.kind],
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
                    conn.execute("DELETE FROM history WHERE id = ?", params![id])?;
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
        let rows = stmt.query_map([], |row| {
            Ok(KnowledgeGroup {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
                updated_at: row.get(3)?,
                icon: row.get(4)?,
                color: row.get(5)?,
                sort_order: row.get(6)?,
            })
        })?;

        let mut groups = Vec::new();
        for row in rows {
            groups.push(row?);
        }
        Ok(groups)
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
        conn.execute(
            "UPDATE knowledge_items SET knowledge_group_id = NULL WHERE knowledge_group_id = ?",
            params![id],
        )?;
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
        let conn = self.conn.lock().unwrap();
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
        Self::update_item_links(&conn, id, &wikilink_titles)?;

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

        conn.execute(
            "UPDATE knowledge_items
             SET title = ?, summary = ?, content = ?, knowledge_group_id = ?,
                 source_kind = ?, status = ?, updated_at = ?,
                 word_count = ?, tags = ?
             WHERE id = ?",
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

    pub fn delete_knowledge_item(&self, id: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        // Remove from FTS5 index
        conn.execute("DELETE FROM knowledge_fts WHERE rowid = ?", params![id])?;
        conn.execute("DELETE FROM knowledge_items WHERE id = ?", params![id])?;
        Ok(())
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
             WHERE knowledge_fts MATCH ?",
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

    pub fn get_knowledge_backlinks(&self, item_id: i64) -> Result<Vec<KnowledgeBacklink>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT ki.id, ki.title, ki.knowledge_group_id
             FROM knowledge_item_links kl
             JOIN knowledge_items ki ON ki.id = kl.source_id
             WHERE kl.target_id = ?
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

    // ==================== AI Schema ====================

    fn ensure_ai_schema(conn: &Connection) -> Result<()> {
        conn.execute(
            "CREATE TABLE IF NOT EXISTS ai_conversations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                session_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS ai_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id INTEGER NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                is_error INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
            )",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_ai_messages_conv ON ai_messages (conversation_id, sort_order)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_ai_conversations_updated ON ai_conversations (updated_at DESC)",
            [],
        )?;
        Ok(())
    }

    // ==================== AI Conversation Operations ====================

    pub fn create_conversation(&self, title: &str) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO ai_conversations (title, session_id, created_at, updated_at) VALUES (?, NULL, ?, ?)",
            params![title, now, now],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn update_conversation_session(&self, id: i64, session_id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE ai_conversations SET session_id = ?, updated_at = ? WHERE id = ?",
            params![session_id, now, id],
        )?;
        Ok(())
    }

    pub fn append_message(
        &self,
        conversation_id: i64,
        role: &str,
        content: &str,
        is_error: bool,
    ) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let max_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM ai_messages WHERE conversation_id = ?",
                params![conversation_id],
                |row| row.get(0),
            )
            .unwrap_or(-1);
        let sort_order = max_order + 1;
        conn.execute(
            "INSERT INTO ai_messages (conversation_id, role, content, is_error, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            params![conversation_id, role, content, is_error as i64, sort_order, now],
        )?;
        let msg_id = conn.last_insert_rowid();
        conn.execute(
            "UPDATE ai_conversations SET updated_at = ? WHERE id = ?",
            params![now, conversation_id],
        )?;
        Ok(msg_id)
    }

    pub fn list_conversations(&self, limit: usize) -> Result<Vec<crate::models::AiConversation>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, title, session_id, created_at, updated_at FROM ai_conversations ORDER BY updated_at DESC LIMIT ?",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok(crate::models::AiConversation {
                id: row.get(0)?,
                title: row.get(1)?,
                session_id: row.get(2)?,
                created_at: row.get(3)?,
                updated_at: row.get(4)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
    }

    pub fn get_messages(&self, conversation_id: i64) -> Result<Vec<crate::models::AiChatMessage>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, conversation_id, role, content, is_error, sort_order, created_at FROM ai_messages WHERE conversation_id = ? ORDER BY sort_order ASC",
        )?;
        let rows = stmt.query_map(params![conversation_id], |row| {
            Ok(crate::models::AiChatMessage {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                is_error: row.get::<_, i64>(4)? != 0,
                sort_order: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
    }

    pub fn delete_conversation(&self, id: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM ai_conversations WHERE id = ?", params![id])?;
        Ok(())
    }

    pub fn clear_session_ids(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE ai_conversations SET session_id = NULL", [])?;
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
