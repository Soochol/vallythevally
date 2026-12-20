use crate::secrets::random_string;
use contract::ticket::AccountId;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use tokio::sync::broadcast;

const LIVE_HUB_CAPACITY: usize = 512;

#[derive(Debug, Clone)]
pub(crate) struct LiveRecord {
    pub(crate) id: i64,
    pub(crate) kind: String,
    pub(crate) target_account: Option<String>,
    pub(crate) symbol: Option<String>,
    pub(crate) payload: String,
}

type ConnectionMap = Arc<RwLock<HashMap<String, (AccountId, Option<String>)>>>;

#[derive(Clone)]
pub(crate) struct LiveHub {
    tx: broadcast::Sender<LiveRecord>,
    connections: ConnectionMap,
    online: Arc<AtomicUsize>,
}

impl Default for LiveHub {
    fn default() -> Self {
        let (tx, _) = broadcast::channel(LIVE_HUB_CAPACITY);
        Self { tx, connections: Arc::default(), online: Arc::default() }
    }
}

pub(crate) struct ConnectionGuard {
    id: String,
    connections: ConnectionMap,
    online: Arc<AtomicUsize>,
}

impl ConnectionGuard {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }
}

impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.connections.write()
            && guard.remove(&self.id).is_some()
        {
            self.online.fetch_sub(1, Ordering::Relaxed);
        }
    }
}

impl LiveHub {
    pub(crate) fn subscribe(&self) -> broadcast::Receiver<LiveRecord> {
        self.tx.subscribe()
    }

    pub(crate) fn publish(&self, record: LiveRecord) {
        let _ = self.tx.send(record);
    }

    pub(crate) fn online_count(&self) -> usize {
        self.online.load(Ordering::Relaxed)
    }

    pub(crate) fn register_connection(&self, account: AccountId, initial_symbol: Option<String>) -> ConnectionGuard {
        let id = random_string(24);
        if let Ok(mut guard) = self.connections.write() {
            guard.insert(id.clone(), (account, initial_symbol));
            self.online.fetch_add(1, Ordering::Relaxed);
        }
        ConnectionGuard { id, connections: self.connections.clone(), online: self.online.clone() }
    }

    pub(crate) fn set_focus(&self, account: AccountId, connection_id: &str, symbol: Option<String>) -> bool {
        let Ok(mut guard) = self.connections.write() else { return false };
        let Some((owner, current)) = guard.get_mut(connection_id) else { return false };
        if *owner != account {
            return false;
        }
        *current = symbol;
        true
    }

    pub(crate) fn focus_symbol(&self, connection_id: &str) -> Option<String> {
        let guard = self.connections.read().ok()?;
        guard.get(connection_id).and_then(|(_, symbol)| symbol.clone())
    }
}
