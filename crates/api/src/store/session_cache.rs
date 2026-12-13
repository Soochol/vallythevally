use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SessionCacheStats {
    pub hits: u64,
    pub misses: u64,
}

#[derive(Clone, Default)]
pub(super) struct SessionCache {
    misses: Arc<AtomicU64>,
}

impl SessionCache {
    pub(super) fn record_miss(&self) {
        self.misses.fetch_add(1, Ordering::Relaxed);
    }

    pub(super) fn stats(&self) -> SessionCacheStats {
        SessionCacheStats { hits: 0, misses: self.misses.load(Ordering::Relaxed) }
    }
}
