use super::Database;
use rusqlite::{params, OptionalExtension, Result};

impl Database {
    pub(crate) fn plugin_group_name(&self, id: i64) -> Result<Option<String>> {
        self.conn
            .lock()
            .unwrap()
            .query_row("SELECT name FROM knowledge_groups WHERE id=?", [id], |r| {
                r.get(0)
            })
            .optional()
    }

    // Only the host supplies the random proposal ID and immutable preview.
    pub(crate) fn commit_plugin_note(
        &self,
        proposal: &str,
        group: i64,
        name: &str,
        title: &str,
        markdown: &str,
    ) -> Result<Option<i64>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS plugin_note_receipts (
            proposal TEXT PRIMARY KEY, item_id INTEGER NOT NULL, created INTEGER NOT NULL
        );",
        )?;
        if let Some(id) = tx
            .query_row(
                "SELECT item_id FROM plugin_note_receipts WHERE proposal=?",
                [proposal],
                |r| r.get(0),
            )
            .optional()?
        {
            return Ok(Some(id));
        }
        let valid: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM knowledge_groups WHERE id=? AND name=?)",
            params![group, name],
            |r| r.get(0),
        )?;
        if !valid {
            return Ok(None);
        }
        let item = Self::insert_knowledge_item(
            &tx,
            title.to_owned(),
            String::new(),
            markdown.to_owned(),
            Some(group),
            "manual".into(),
            None,
            vec![],
            None,
        )?;
        tx.execute(
            "DELETE FROM plugin_note_receipts WHERE created < unixepoch()-86400",
            [],
        )?;
        tx.execute(
            "INSERT INTO plugin_note_receipts(proposal,item_id,created) VALUES(?,?,unixepoch())",
            params![proposal, item.id],
        )?;
        tx.commit()?;
        Ok(Some(item.id))
    }
}
