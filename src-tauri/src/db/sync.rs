pub(crate) mod assets;
pub(crate) mod engine;

use rusqlite::{params, Connection, OptionalExtension, Result};
use serde::{Deserialize, Serialize};
type Res<T> = std::result::Result<T, String>;
fn is_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
pub(super) mod queue;
pub(crate) mod store;
mod vault;

// Generate a v4 UUID in SQLite so inserts made by every write path get an identity.
const UUID: &str = "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) ||
    '-4' || substr(hex(randomblob(2)),2) || '-' ||
    substr('89ab',1+(random() & 3),1) || substr(hex(randomblob(2)),2) ||
    '-' || hex(randomblob(6)))";

pub(super) fn migrate(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS sync_identity (
            entity TEXT NOT NULL, local_id INTEGER NOT NULL, uuid TEXT NOT NULL UNIQUE,
            PRIMARY KEY(entity, local_id)
        );
        CREATE TABLE IF NOT EXISTS sync_cursor (
            repository TEXT NOT NULL, stream TEXT NOT NULL, device TEXT NOT NULL,
            sequence INTEGER NOT NULL CHECK(sequence >= 0),
            PRIMARY KEY(repository, stream, device)
        );
        CREATE TABLE IF NOT EXISTS sync_outbox (
            revision INTEGER PRIMARY KEY AUTOINCREMENT,
            repository TEXT NOT NULL, stream TEXT NOT NULL,
            entity TEXT NOT NULL, uuid TEXT NOT NULL,
            operation TEXT NOT NULL CHECK(operation IN ('upsert','delete')),
            UNIQUE(repository, stream, uuid)
        );",
    )?;
    queue::install(&tx)?;
    for table in queue::TABLES {
        let create = queue::enqueue(table, "NEW", "upsert");
        let remove = queue::enqueue(table, "OLD", "delete");
        let withdraw = queue::enqueue(table, "OLD", "withdraw");
        let promote = if table == "history" {
            "DELETE FROM sync_outbox WHERE stream='history' AND uuid=(SELECT uuid FROM sync_identity WHERE entity='history' AND local_id=NEW.id) AND (NEW.collection_id IS NOT NULL OR NEW.is_snippet=1) AND NOT EXISTS(SELECT 1 FROM sync_muted);"
        } else {
            ""
        };
        tx.execute_batch(&format!(
            "INSERT INTO sync_identity(entity, local_id, uuid)
             SELECT '{table}', id, {UUID} FROM {table} AS src
             WHERE NOT EXISTS (SELECT 1 FROM sync_identity
                               WHERE entity='{table}' AND local_id=src.id);
             CREATE TEMP TRIGGER IF NOT EXISTS sync_{table}_insert AFTER INSERT ON {table}
             BEGIN
                INSERT INTO sync_identity VALUES ('{table}', NEW.id, {UUID});
                {create}
             END;
             CREATE TEMP TRIGGER IF NOT EXISTS sync_{table}_update AFTER UPDATE ON {table}
             BEGIN
                {promote}
                {withdraw}
                {create}
             END;
             CREATE TEMP TRIGGER IF NOT EXISTS sync_{table}_remove AFTER DELETE ON {table}
             BEGIN
                {remove}
                DELETE FROM sync_identity WHERE entity='{table}' AND local_id=OLD.id;
             END;"
        ))?;
    }
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identities(conn: &Connection) -> Vec<(String, i64, String)> {
        conn.prepare("SELECT entity, local_id, uuid FROM sync_identity ORDER BY entity,local_id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<Result<_>>()
            .unwrap()
    }

    #[test]
    fn legacy_ids_links_and_progress_survive_reopening() -> Result<()> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("legacy.db");
        let mut conn = Connection::open(&path)?;
        conn.execute_batch(
            "CREATE TABLE collections(id INTEGER PRIMARY KEY);
             CREATE TABLE history(id INTEGER PRIMARY KEY, collection_id INTEGER, kind TEXT, is_sensitive INTEGER, is_snippet INTEGER);
             CREATE TABLE knowledge_groups(id INTEGER PRIMARY KEY);
             CREATE TABLE knowledge_items(id INTEGER PRIMARY KEY, knowledge_group_id INTEGER);
             CREATE TABLE knowledge_item_links(source_id INTEGER, target_id INTEGER);
             INSERT INTO collections VALUES(7);
             INSERT INTO history VALUES(7,7,'text',0,0);
             INSERT INTO knowledge_groups VALUES(7);
             INSERT INTO knowledge_items VALUES(7,7),(8,7);
             INSERT INTO knowledge_item_links VALUES(7,8);",
        )?;
        migrate(&mut conn)?;
        let before = identities(&conn);
        assert_eq!(before.len(), 5);
        for (_, _, id) in &before {
            assert_eq!(id.len(), 36);
            assert_eq!(&id[14..15], "4");
            assert!("89ab".contains(&id[19..20]));
        }
        conn.execute_batch(
            "INSERT INTO sync_cursor VALUES('a','core','device',4),('b','core','device',2);
             INSERT INTO sync_outbox(repository,stream,entity,uuid,operation)
             SELECT 'a','core',entity,uuid,'upsert' FROM sync_identity WHERE entity='collections';",
        )?;
        drop(conn);
        let mut conn = Connection::open(path)?;
        migrate(&mut conn)?;
        assert_eq!(identities(&conn), before);
        let count = |sql| conn.query_row(sql, [], |r| r.get::<_, i64>(0));
        assert_eq!(
            count(
                "SELECT count(*) FROM knowledge_item_links l
            JOIN knowledge_items a ON a.id=l.source_id
            JOIN knowledge_items b ON b.id=l.target_id
            JOIN knowledge_groups g ON g.id=a.knowledge_group_id AND g.id=b.knowledge_group_id
            WHERE a.id=7 AND b.id=8 AND g.id=7"
            )?,
            1
        );
        assert_eq!(count("SELECT collection_id FROM history WHERE id=7")?, 7);
        assert_eq!(
            count("SELECT sequence FROM sync_cursor WHERE repository='a'")?,
            4
        );
        assert_eq!(count("SELECT count(*) FROM sync_outbox")?, 1);
        Ok(())
    }
}

mod data;
fn sql(_: rusqlite::Error) -> String {
    "Local sync database error".into()
}
mod chat;
pub(crate) mod markdown;
