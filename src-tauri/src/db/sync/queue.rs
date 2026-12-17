use super::*;
pub const TABLES: [&str; 4] = [
    "knowledge_groups",
    "knowledge_items",
    "collections",
    "history",
];
pub fn install(tx: &Connection) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS sync_state(
        repository TEXT PRIMARY KEY, device TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_resume(
            slot INTEGER PRIMARY KEY CHECK(slot=1), device TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_head(
        repository TEXT, uuid TEXT, version TEXT, PRIMARY KEY(repository,uuid));
        CREATE TABLE IF NOT EXISTS sync_pending(
        repository TEXT,stream TEXT,seq INTEGER,data BLOB,PRIMARY KEY(repository,stream));
        CREATE TABLE IF NOT EXISTS sync_deferred_links(
        source TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(source,target));
        CREATE TABLE IF NOT EXISTS sync_chat(
        uuid TEXT PRIMARY KEY, body TEXT NOT NULL, origin TEXT);
        CREATE TABLE IF NOT EXISTS sync_active(repository TEXT,stream TEXT PRIMARY KEY);
        CREATE TEMP TABLE IF NOT EXISTS sync_muted(id INTEGER PRIMARY KEY);",
    )?;
    Ok(())
}
fn scope(table: &str, row: &str) -> String {
    if table != "history" {
        return "'core'".into();
    }
    format!("CASE WHEN {row}.is_sensitive=0 AND {row}.kind IN ('text','image')
      THEN CASE WHEN {row}.collection_id IS NOT NULL OR {row}.is_snippet=1 THEN 'core' ELSE 'history' END END")
}
pub fn enqueue(table: &str, row: &str, operation: &str) -> String {
    let stream = scope(table, row);
    let change = if row == "OLD" && operation == "withdraw" {
        format!(
            "AND ({stream}) IS NOT ({0}) AND (({stream}) != 'history' OR ({0}) IS NULL)",
            scope(table, "NEW")
        )
    } else {
        String::new()
    };
    let verb = if operation == "withdraw" {
        "delete"
    } else {
        operation
    };
    format!("INSERT INTO sync_outbox(repository,stream,entity,uuid,operation)
        SELECT repository,stream,entity,uuid,'{verb}' FROM sync_active,sync_identity
        WHERE entity='{table}' AND local_id={row}.id AND stream=({stream}) {change}
        AND NOT EXISTS(SELECT 1 FROM sync_muted)
        ON CONFLICT(repository,stream,uuid) DO UPDATE SET operation=excluded.operation,revision=excluded.revision;")
}
pub fn bind(tx: &Connection, repo: &str, history: bool, chat: bool) -> rusqlite::Result<String> {
    tx.execute(
        "INSERT OR IGNORE INTO sync_state VALUES(?1,?2)",
        params![repo, vault::random_id()],
    )?;
    // Continue tracking changes to previously shared history while transfers are
    // paused. Only Session.streams authorizes a network transfer.
    let track_history = history
        || tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_cursor WHERE repository=? AND stream='history')",
            [repo],
            |r| r.get::<_, bool>(0),
        )?;
    // A new manual binding must not restore an older session if saving fails.
    tx.execute("DELETE FROM sync_resume", [])?;
    tx.execute("DELETE FROM sync_active", [])?;
    for (stream, enabled) in [("core", true), ("history", track_history), ("chat", chat)] {
        if !enabled {
            continue;
        }
        tx.execute(
            "INSERT INTO sync_active VALUES(?1,?2)",
            params![repo, stream],
        )?;
    }
    // A queued draft may have changed scope while another repository was bound.
    // Never send an ordinary clipboard entry through the always-on core stream.
    tx.execute(&format!("UPDATE sync_outbox SET operation='delete' WHERE repository=? AND entity='history' AND operation='upsert'
        AND NOT EXISTS(SELECT 1 FROM history src JOIN sync_identity i ON i.local_id=src.id AND i.entity='history'
        WHERE i.uuid=sync_outbox.uuid AND ({})=sync_outbox.stream)",scope("history","src")),[repo])?;
    for table in TABLES {
        let stream = scope(table, "src");
        tx.execute(&format!("INSERT OR IGNORE INTO sync_outbox(repository,stream,entity,uuid,operation)
            SELECT repository,stream,entity,uuid,'upsert' FROM sync_active,sync_identity JOIN {table} src ON src.id=local_id
            WHERE entity='{table}' AND stream=({stream}) AND (stream!='history' OR ?1) AND NOT EXISTS(
            SELECT 1 FROM sync_head h WHERE h.repository=sync_active.repository AND h.uuid=sync_identity.uuid)"),[history])?;
    }
    tx.query_row(
        "SELECT device FROM sync_state WHERE repository=?",
        [repo],
        |r| r.get(0),
    )
}
// Capacity eviction is local. Remove the unsent draft, never publish a tombstone.
pub fn evict(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("INSERT INTO sync_muted VALUES(1)", [])?;
    tx.execute("DELETE FROM sync_outbox WHERE uuid=(SELECT uuid FROM sync_identity WHERE entity='history' AND local_id=?) AND stream='history' AND operation='upsert'",[id])?;
    tx.execute("DELETE FROM history WHERE id=?", [id])?;
    tx.execute("DELETE FROM sync_muted", [])?;
    tx.commit()
}
#[test]
fn rollback_withdraw_delete_and_eviction() -> rusqlite::Result<()> {
    let db = crate::db::Database::new(
        ":memory:",
        std::sync::Arc::new(crate::crypto::Crypto::new(
            tempfile::tempdir().unwrap().path().join("key"),
        )),
    )?;
    let c = db.conn.lock().unwrap();
    bind(&c, "repo", true, false)?;
    c.execute_batch("BEGIN; INSERT INTO knowledge_groups(name,created_at,updated_at) VALUES('x','',''); ROLLBACK;")?;
    let count = |sql: &str| c.query_row(sql, [], |r| r.get::<_, i64>(0));
    assert_eq!(count("SELECT count(*) FROM sync_outbox")?, 0);
    c.execute_batch(
        "INSERT INTO history(id,content,kind,timestamp,collection_id) VALUES(5,'test','text','',2);
 UPDATE history SET collection_id=NULL WHERE id=5;",
    )?;
    assert_eq!(
        count("SELECT count(*) FROM sync_outbox WHERE stream='core' AND operation='delete'")?,
        1
    );
    evict(&c, 5)?;
    assert_eq!(
        count("SELECT count(*) FROM sync_outbox WHERE stream='history'")?,
        0
    );
    c.execute_batch("INSERT INTO history(content,kind,timestamp,is_snippet) VALUES('snippet','text','',1);DELETE FROM history")?;
    assert_eq!(
        count("SELECT count(*) FROM sync_outbox WHERE stream='core' AND operation='delete'")?,
        2
    );
    Ok(())
}

#[test]
fn repository_switch_does_not_replay_old_queue() -> rusqlite::Result<()> {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::db::Database::new(
        ":memory:",
        std::sync::Arc::new(crate::crypto::Crypto::new(dir.path().join("key"))),
    )?;
    let c = db.conn.lock().unwrap();
    bind(&c, "a", true, false)?;
    c.execute_batch(
        "INSERT INTO history(content,kind,timestamp,is_snippet) VALUES('test','text','',1);
        INSERT INTO sync_pending VALUES('a','core',1,x'00');",
    )?;
    bind(&c, "b", false, false)?;
    c.execute("UPDATE history SET is_snippet=0", [])?;
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM sync_pending WHERE repository='b'",
            [],
            |r| r.get::<_, usize>(0)
        )?,
        0
    );
    bind(&c, "a", false, false)?;
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM sync_outbox WHERE repository='a' AND operation='upsert'",
            [],
            |r| r.get::<_, usize>(0)
        )?,
        0
    );
    Ok(())
}
