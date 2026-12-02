use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use axum::Extension;

use crate::api;
use crate::http::{ApiFailure, PublicRoute};

pub(crate) const OPERATOR_LANE: &str = "operator";
pub(crate) const MAX_IDLE_LANES: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    Cancelled,
    TimeLimit,
}

pub(crate) fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) struct CancelOnDrop(pub(crate) Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

pub(crate) struct LruCache<K, V> {
    entries: Mutex<VecDeque<(K, V)>>,
    capacity: usize,
}

impl<K: PartialEq, V: Clone> LruCache<K, V> {
    pub(crate) fn new(capacity: usize) -> Self {
        Self { entries: Mutex::new(VecDeque::new()), capacity: capacity.max(1) }
    }

    pub(crate) fn get(&self, key: &K) -> Option<V> {
        let mut cache = locked(&self.entries);
        let at = cache.iter().position(|(k, _)| k == key)?;
        let hit = cache.remove(at)?;
        let value = hit.1.clone();
        cache.push_front(hit);
        Some(value)
    }

    pub(crate) fn insert(&self, key: K, value: V) {
        let mut cache = locked(&self.entries);
        cache.retain(|(k, _)| *k != key);
        cache.push_front((key, value));
        cache.truncate(self.capacity);
    }

    pub(crate) fn len(&self) -> usize {
        locked(&self.entries).len()
    }
}

pub(crate) struct Lane {
    pub(crate) gate: tokio::sync::Mutex<()>,
    pub(crate) current: Mutex<Option<Arc<AtomicBool>>>,
}

pub(crate) struct LaneTicket {
    lane: Arc<Lane>,
    cancel: Arc<AtomicBool>,
}

impl LaneTicket {
    pub(crate) fn cancel_flag(&self) -> &Arc<AtomicBool> {
        &self.cancel
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    pub(crate) async fn wait_turn(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.lane.gate.lock().await
    }
}

impl Drop for LaneTicket {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        let mut current = locked(&self.lane.current);
        if current.as_ref().is_some_and(|c| Arc::ptr_eq(c, &self.cancel)) {
            *current = None;
        }
    }
}

pub(crate) struct OwnerLanes {
    lanes: Mutex<HashMap<String, Arc<Lane>>>,
    max_idle: usize,
}

impl OwnerLanes {
    pub(crate) fn new(max_idle: usize) -> Self {
        Self { lanes: Mutex::new(HashMap::new()), max_idle: max_idle.max(1) }
    }

    pub(crate) fn lane(&self, owner: &str) -> Arc<Lane> {
        let mut lanes = locked(&self.lanes);
        if lanes.len() >= self.max_idle {
            lanes.retain(|key, lane| key == owner || Arc::strong_count(lane) > 1);
        }
        lanes
            .entry(owner.to_string())
            .or_insert_with(|| Arc::new(Lane { gate: tokio::sync::Mutex::new(()), current: Mutex::new(None) }))
            .clone()
    }

    pub(crate) fn cancel_if_present(&self, owner: &str) {
        let existing = locked(&self.lanes).get(owner).cloned();
        if let Some(lane) = existing
            && let Some(previous) = locked(&lane.current).take()
        {
            previous.store(true, Ordering::SeqCst);
        }
    }

    pub(crate) fn enter(&self, owner: &str) -> LaneTicket {
        let lane = self.lane(owner);
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(previous) = locked(&lane.current).replace(cancel.clone()) {
            previous.store(true, Ordering::SeqCst);
        }
        LaneTicket { lane, cancel }
    }
}

pub(crate) fn resolve_owner(
    public: Option<Extension<PublicRoute>>,
    principal: Option<Extension<crate::public::Principal>>,
    session: Option<&str>,
    signed_out_message: &'static str,
) -> Result<String, ApiFailure> {
    match (public, principal) {
        (Some(_), Some(Extension(principal))) => Ok(format!("account:{}", principal.key)),
        (Some(_), None) => Err(ApiFailure::new(api::ApiErrorCode::SignedOut, signed_out_message)),
        (None, _) => Ok(session
            .filter(|s| !s.is_empty() && s.len() <= 64)
            .map_or_else(|| OPERATOR_LANE.to_string(), |s| format!("session:{s}"))),
    }
}
