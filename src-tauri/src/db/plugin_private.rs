//! The namespace is supplied by the host, never by the serialized request.
use super::Database;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};

const ITEM_LIMIT: usize = 2 * 1024 * 1024;
const STORE_LIMIT: usize = 20 * 1024 * 1024;

pub(super) fn initialize(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS plugin_private (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT,
            plugin TEXT NOT NULL, key TEXT NOT NULL, revision TEXT NOT NULL,
            summary TEXT NOT NULL, value TEXT NOT NULL, size INTEGER NOT NULL,
            UNIQUE(plugin,key)
        );",
    )
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List,
    Latest,
    Get {
        key: String,
    },
    Put {
        key: String,
        revision: Option<String>,
        summary: String,
        value: String,
    },
    Delete {
        key: String,
        revision: String,
    },
}

fn db_error(_: rusqlite::Error) -> &'static str {
    "storage"
}

impl Database {
    // Authenticate field, version and namespace when sharing the application's cipher.
    fn open_private(
        &self,
        plugin: &str,
        key: &str,
        revision: &str,
        field: &str,
        ciphertext: &str,
    ) -> Result<String, &'static str> {
        let plain = self.crypto.decrypt(ciphertext).map_err(|_| "corrupt")?;
        plain
            .strip_prefix(&format!("private:{plugin}:{key}:{revision}:{field}:"))
            .map(str::to_owned)
            .ok_or("corrupt")
    }

    pub(super) fn private_summaries(
        &self,
        plugin: &str,
        oldest: bool,
        offset: i64,
        limit: i64,
    ) -> Result<(Vec<Value>, usize), &'static str> {
        let mut conn = self.conn.lock().map_err(|_| "storage")?;
        let tx = conn.transaction().map_err(db_error)?;
        let total = tx
            .query_row(
                "SELECT count(*) FROM plugin_private WHERE plugin=?",
                [plugin],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        let order = if oldest { "ASC" } else { "DESC" };
        let mut stmt=tx.prepare(&format!("SELECT key,revision,summary FROM plugin_private WHERE plugin=? ORDER BY sequence {order} LIMIT ? OFFSET ?")).map_err(db_error)?;
        let mut rows = stmt
            .query(params![plugin, limit, offset])
            .map_err(db_error)?;
        let mut result = Vec::new();
        while let Some(row) = rows.next().map_err(db_error)? {
            let key: String = row.get(0).map_err(db_error)?;
            let revision: String = row.get(1).map_err(db_error)?;
            let summary = self.open_private(
                plugin,
                &key,
                &revision,
                "summary",
                &row.get::<_, String>(2).map_err(db_error)?,
            )?;
            result.push(json!({"key":key,"revision":revision,"summary":summary}));
        }
        Ok((result, total))
    }

    pub(crate) fn private_record(
        &self,
        plugin: &str,
        request: Request,
    ) -> Result<Value, &'static str> {
        let open = |key: &str, revision: &str, field: &str, ciphertext: String| {
            self.open_private(plugin, key, revision, field, &ciphertext)
        };
        let mut conn = self.conn.lock().map_err(|_| "storage")?;
        let key = match &request {
            Request::Latest => {
                let key:Option<String>=conn.query_row("SELECT key FROM plugin_private WHERE plugin=? ORDER BY sequence DESC LIMIT 1",[plugin],|row|row.get(0)).optional().map_err(db_error)?;
                return Ok(json!(key));
            }
            Request::List => {
                drop(conn);
                return Ok(Value::Array(
                    self.private_summaries(plugin, false, 0, i64::MAX)?.0,
                ));
            }
            Request::Get { key } | Request::Put { key, .. } | Request::Delete { key, .. } => key,
        };
        if key.is_empty()
            || key.len() > 128
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err("key");
        }
        if matches!(request, Request::Get { .. }) {
            let (revision, summary, value): (String, String, String) = conn
                .query_row(
                    "SELECT revision,summary,value FROM plugin_private WHERE plugin=? AND key=?",
                    [plugin, key],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(db_error)?
                .ok_or("missing")?;
            let summary = open(key, &revision, "summary", summary)?;
            let value = open(key, &revision, "value", value)?;
            return Ok(json!({"key":key,"revision":revision,"summary":summary,"value":value}));
        }

        // Reserve the writer before comparing revisions, even across processes.
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let result = match &request {
            Request::Put {
                revision: expected,
                summary,
                value,
                ..
            } => {
                let size = summary.len() + value.len();
                if size > ITEM_LIMIT || summary.len() > 256 {
                    return Err("quota");
                }
                let current: Option<String> = tx
                    .query_row(
                        "SELECT revision FROM plugin_private WHERE plugin=? AND key=?",
                        [plugin, key],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(db_error)?;
                if current != *expected {
                    return Err("conflict");
                }
                let used: usize = tx.query_row("SELECT coalesce(sum(size),0) FROM plugin_private WHERE plugin=? AND key<>?",
                    [plugin,key], |r|r.get(0)).map_err(db_error)?;
                if used.saturating_add(size) > STORE_LIMIT {
                    return Err("quota");
                }
                let revision = format!("{:032x}", rand::random::<u128>());
                let seal = |field: &str, data: &str| {
                    self.crypto
                        .encrypt(&format!("private:{plugin}:{key}:{revision}:{field}:{data}"))
                        .map_err(|_| "storage")
                };
                tx.execute("INSERT OR REPLACE INTO plugin_private(plugin,key,revision,summary,value,size) VALUES(?,?,?,?,?,?)",
                    params![plugin,key,revision,seal("summary",summary)?,seal("value",value)?,size]).map_err(db_error)?;
                json!({"key":key,"revision":revision,"summary":summary})
            }
            Request::Delete { revision, .. } => {
                if tx
                    .execute(
                        "DELETE FROM plugin_private WHERE plugin=? AND key=? AND revision=?",
                        [plugin, key, revision],
                    )
                    .map_err(db_error)?
                    != 1
                {
                    return Err("conflict");
                }
                Value::Null
            }
            _ => unreachable!(),
        };
        tx.commit().map_err(db_error)?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::Crypto;
    use std::sync::Arc;

    fn database(dir: &tempfile::TempDir) -> Database {
        Database::new(
            dir.path().join("test.db"),
            Arc::new(Crypto::new(dir.path().join("test.key"))),
        )
        .unwrap()
    }
    fn put(key: &str, revision: Option<&str>, value: &str) -> Request {
        Request::Put {
            key: key.into(),
            revision: revision.map(str::to_owned),
            summary: "secret title".into(),
            value: value.into(),
        }
    }
    fn get() -> Request {
        Request::Get { key: "one".into() }
    }

    #[test]
    fn encrypted_and_namespace_bound_after_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let db = database(&dir);
        db.private_record("a", put("one", None, "private drawing"))
            .unwrap();
        let (summary, body): (String, String) = db
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT summary,value FROM plugin_private WHERE plugin='a'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(!summary.contains("secret title") && !body.contains("private drawing"));
        drop(db);
        let db = database(&dir);
        assert_eq!(db.private_record("b", get()), Err("missing"));
        assert_eq!(
            db.private_record("a", get()).unwrap()["value"],
            "private drawing"
        );
        assert_eq!(
            db.private_record("a", Request::List).unwrap()[0]["summary"],
            "secret title"
        );
        assert!(db.private_record("a", Request::List).unwrap()[0]
            .get("value")
            .is_none());
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE plugin_private SET plugin='b'", [])
            .unwrap();
        assert_eq!(db.private_record("b", get()), Err("corrupt"));
    }

    #[test]
    fn stale_writes_and_deletes_cannot_clobber_another_connection() {
        let dir = tempfile::tempdir().unwrap();
        let first = database(&dir);
        let second = database(&dir);
        let created = first
            .private_record("a", put("one", None, "first"))
            .unwrap();
        let old = created["revision"].as_str().unwrap();
        let next = second
            .private_record("a", put("one", Some(old), "second"))
            .unwrap();
        assert_eq!(
            first.private_record("a", put("one", Some(old), "stale")),
            Err("conflict")
        );
        let delete = |token: &str| Request::Delete {
            key: "one".into(),
            revision: token.into(),
        };
        assert_eq!(first.private_record("a", delete(old)), Err("conflict"));
        assert_eq!(first.private_record("a", get()).unwrap()["value"], "second");
        second
            .private_record("a", delete(next["revision"].as_str().unwrap()))
            .unwrap();
        assert_eq!(first.private_record("a", get()), Err("missing"));
        assert_eq!(
            first.private_record("a", put("one", Some(old), "replay")),
            Err("conflict")
        );
    }

    #[test]
    fn quota_rejects_overflow_without_losing_last_version() {
        let dir = tempfile::tempdir().unwrap();
        let db = database(&dir);
        let size = ITEM_LIMIT - "secret title".len();
        let body = "x".repeat(size);
        assert_eq!(
            db.private_record("a", put("one", None, &"x".repeat(size + 1))),
            Err("quota")
        );
        let created = db.private_record("a", put("one", None, &body)).unwrap();
        let rev = created["revision"].as_str();
        // Model the rest of the quota without encrypting another 18 MiB.
        db.conn.lock().unwrap().execute(
            "INSERT INTO plugin_private (plugin,key,revision,summary,value,size) VALUES('a','other','other','','',?)",
            [STORE_LIMIT-ITEM_LIMIT]).unwrap();
        assert_eq!(
            db.private_record("a", put("third", None, "overflow")),
            Err("quota")
        );
        assert_eq!(db.private_record("a", get()).unwrap()["value"], body);
        db.private_record("a", put("one", rev, "smaller")).unwrap();
        db.private_record("a", put("third", None, "fits")).unwrap();
        assert_eq!(
            db.private_record("a", put("../outside", None, "x")),
            Err("key")
        );
        assert!(
            serde_json::from_value::<Request>(json!({"op":"get","key":"one","plugin":"b"}))
                .is_err()
        );
    }
}
