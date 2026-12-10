//! Immutable Clipo write proposals. An MCP request can submit a proposal, but
//! only the chat UI's approval command may resolve it.
use rand::Rng;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WriteOperation {
    CopyText {
        text: String,
    },
    CreateKnowledge {
        group_id: i64,
        group_name: String,
        title: String,
        content: String,
    },
    UpdateKnowledge {
        id: i64,
        title: String,
        original: String,
        content: String,
    },
}

#[derive(Clone, Serialize)]
pub struct WritePreview {
    pub id: String,
    pub turn: u64,
    pub operation: WriteOperation,
}

type Pending = Arc<Mutex<HashMap<String, (WritePreview, mpsc::SyncSender<bool>)>>>;

#[derive(Clone, Default)]
pub struct PendingWrites(Pending);

pub struct Decision {
    pending: Pending,
    id: String,
    operation: WriteOperation,
    receiver: mpsc::Receiver<bool>,
}

impl PendingWrites {
    pub fn request(
        &self,
        turn: u64,
        operation: WriteOperation,
    ) -> Result<(WritePreview, Decision), String> {
        let id = rand::rng()
            .random::<[u8; 16]>()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let (sender, receiver) = mpsc::sync_channel(1);
        let mut pending = self.0.lock().map_err(|_| "Approval state is unavailable")?;
        if pending.values().any(|(active, _)| active.turn == turn) {
            return Err("A write in this turn is already waiting for confirmation".into());
        }
        let preview = WritePreview {
            id: id.clone(),
            turn,
            operation: operation.clone(),
        };
        pending.insert(id.clone(), (preview.clone(), sender));
        let decision = Decision {
            pending: self.0.clone(),
            id,
            operation,
            receiver,
        };
        Ok((preview, decision))
    }

    pub fn preview(&self, turn: u64) -> Option<WritePreview> {
        self.0.lock().ok()?.values().find(|(preview, _)| preview.turn == turn)
            .map(|(preview, _)| preview.clone())
    }

    pub fn reply(&self, turn: u64, id: &str, approved: bool) -> bool {
        let Ok(mut pending) = self.0.lock() else {
            return false;
        };
        if !pending.get(id).is_some_and(|(owner, _)| owner.turn == turn) {
            return false;
        }
        pending
            .remove(id)
            .is_some_and(|(_, reply)| reply.send(approved).is_ok())
    }

    pub fn cancel_turn(&self, turn: u64) {
        if let Ok(mut entries) = self.0.lock() {
            entries.retain(|_, (owner, _)| owner.turn != turn);
        }
    }
}

impl Decision {
    pub fn wait(self, timeout: Duration) -> Result<WriteOperation, String> {
        match self.receiver.recv_timeout(timeout) {
            Ok(true) => Ok(self.operation.clone()),
            Ok(false) => Err("The user declined this write".into()),
            Err(_) => Err("Write confirmation expired or was cancelled".into()),
        }
    }
}

impl Drop for Decision {
    fn drop(&mut self) {
        if let Ok(mut entries) = self.pending.lock() {
            entries.remove(&self.id);
        }
    }
}
