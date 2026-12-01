use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use contract::envelope::BrokerKeyFingerprint;
use contract::ticket::CellId;
use ring::digest::{SHA256, digest};

const LEASE_KEY_CONTEXT: &[u8] = b"tikk-key-lease-v1\0";

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct LeaseKey([u8; 32]);

impl LeaseKey {
    pub fn of(fingerprint: &BrokerKeyFingerprint) -> LeaseKey {
        let input = [LEASE_KEY_CONTEXT, fingerprint.as_bytes()].concat();
        let mut out = [0u8; 32];
        out.copy_from_slice(digest(&SHA256, &input).as_ref());
        LeaseKey(out)
    }

    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

impl std::fmt::Debug for LeaseKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "LeaseKey({:02x}{:02x}…)", self.0[0], self.0[1])
    }
}

pub trait LeaseTable: Send + Sync {
    fn acquire(&self, key: LeaseKey, cell: CellId) -> bool;
    fn release(&self, key: LeaseKey, cell: CellId);
}

#[derive(Debug, Default, Clone)]
pub struct MemoryLeases(Arc<Mutex<HashMap<LeaseKey, CellId>>>);

impl MemoryLeases {
    pub fn holder(&self, key: LeaseKey) -> Option<CellId> {
        self.0.lock().expect("임대 표 잠금").get(&key).copied()
    }

    pub fn len(&self) -> usize {
        self.0.lock().expect("임대 표 잠금").len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl LeaseTable for MemoryLeases {
    fn acquire(&self, key: LeaseKey, cell: CellId) -> bool {
        let mut table = self.0.lock().expect("임대 표 잠금");
        *table.entry(key).or_insert(cell) == cell
    }

    fn release(&self, key: LeaseKey, cell: CellId) {
        let mut table = self.0.lock().expect("임대 표 잠금");
        if table.get(&key) == Some(&cell) {
            table.remove(&key);
        }
    }
}
