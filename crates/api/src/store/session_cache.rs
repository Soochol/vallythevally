use super::{SessionRecord, session_expired};
use contract::ticket::AccountId;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

pub const SESSION_CACHE_SECONDS: i64 = 10;
const SESSION_CACHE_ENTRIES: usize = 8192;

pub(crate) type TokenHash = [u8; 32];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Forget {
    Session(TokenHash),
    Account(AccountId),
}

#[derive(Clone, Copy)]
pub(super) struct FillTicket(u64);

struct Cached {
    record: SessionRecord,
    last_used_at: i64,
    read_at: i64,
}

#[derive(Clone, Default)]
pub(super) struct SessionCache(Arc<Mutex<Table>>);

#[derive(Default)]
struct Table {
    epoch: u64,
    entries: HashMap<TokenHash, Cached>,
    hits: u64,
    misses: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SessionCacheStats {
    pub hits: u64,
    pub misses: u64,
}

fn fresh_entry(cached: &Cached, now: i64) -> bool {
    now.checked_sub(cached.read_at).is_some_and(|age| (0..SESSION_CACHE_SECONDS).contains(&age))
        && !session_expired(now, cached.record.created_at, cached.last_used_at)
}

impl SessionCache {
    fn lock(&self) -> MutexGuard<'_, Table> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn get(&self, hash: &TokenHash, now: i64) -> Option<SessionRecord> {
        let mut table = self.lock();
        if let Some(cached) = table.entries.get(hash) {
            if fresh_entry(cached, now) {
                let record = cached.record.clone();
                table.hits += 1;
                return Some(record);
            }
            table.entries.remove(hash);
        }
        table.misses += 1;
        None
    }

    pub(super) fn begin_fill(&self) -> FillTicket {
        FillTicket(self.lock().epoch)
    }

    pub(super) fn fill(&self, ticket: FillTicket, hash: TokenHash, record: &SessionRecord, last_used_at: i64, now: i64) {
        let mut table = self.lock();
        if table.epoch != ticket.0 {
            return;
        }
        if table.entries.len() >= SESSION_CACHE_ENTRIES && !table.entries.contains_key(&hash) {
            table.entries.retain(|_, cached| fresh_entry(cached, now));
            if table.entries.len() >= SESSION_CACHE_ENTRIES {
                return;
            }
        }
        table.entries.insert(hash, Cached { record: record.clone(), last_used_at, read_at: now });
    }

    pub(super) fn forget(&self, what: Forget) {
        let mut table = self.lock();
        table.epoch = table.epoch.wrapping_add(1);
        match what {
            Forget::Session(hash) => {
                table.entries.remove(&hash);
            }
            Forget::Account(account) => {
                table.entries.retain(|_, cached| cached.record.account != account);
            }
        }
    }

    pub(super) fn stats(&self) -> SessionCacheStats {
        let table = self.lock();
        SessionCacheStats { hits: table.hits, misses: table.misses }
    }

    pub(super) fn len(&self) -> usize {
        self.lock().entries.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{AccountProfile, SESSION_IDLE_SECONDS};
    use contract::session::LoginProvider;

    fn sample_record(account: u8, created_at: i64) -> SessionRecord {
        SessionRecord {
            account: AccountId::from_bytes([account; 16]),
            provider: LoginProvider::Google,
            linked_providers: vec![LoginProvider::Google],
            created_at,
            device_key: None,
            profile: AccountProfile::default(),
            chosen_nickname: None,
        }
    }

    #[test]
    fn fill_respects_forget_generation_and_account_invalidation_keeps_other_accounts() {
        let cache = SessionCache::default();
        let alice_a = [1; 32];
        let alice_b = [2; 32];
        let bob = [3; 32];

        let ticket = cache.begin_fill();
        cache.forget(Forget::Session(alice_a));
        cache.fill(ticket, alice_a, &sample_record(1, 100), 100, 100);
        assert_eq!(cache.get(&alice_a, 100), None);

        let ticket_a = cache.begin_fill();
        cache.fill(ticket_a, alice_a, &sample_record(1, 100), 100, 100);
        let ticket_b = cache.begin_fill();
        cache.fill(ticket_b, alice_b, &sample_record(1, 100), 100, 100);
        let ticket_bob = cache.begin_fill();
        cache.fill(ticket_bob, bob, &sample_record(2, 100), 100, 100);

        cache.forget(Forget::Account(AccountId::from_bytes([1; 16])));
        assert_eq!(cache.get(&alice_a, 100), None);
        assert_eq!(cache.get(&alice_b, 100), None);
        assert_eq!(cache.get(&bob, 100), Some(sample_record(2, 100)));
    }

    #[test]
    fn ttl_expiry_and_backward_clock_miss_and_evict() {
        let cache = SessionCache::default();
        let hash = [9; 32];
        let record = sample_record(1, 1_000);
        let ticket = cache.begin_fill();
        cache.fill(ticket, hash, &record, 1_000, 1_000);

        assert_eq!(cache.get(&hash, 1_009), Some(record.clone()));
        assert_eq!(cache.get(&hash, 999), None);
        assert_eq!(cache.len(), 0);

        let ticket = cache.begin_fill();
        cache.fill(ticket, hash, &record, 1_000, 1_000);
        assert_eq!(cache.get(&hash, 1_010), None);
        assert_eq!(cache.len(), 0);

        let ticket = cache.begin_fill();
        cache.fill(ticket, hash, &record, 1_000, 1_000 + SESSION_IDLE_SECONDS);
        assert_eq!(cache.get(&hash, 1_000 + SESSION_IDLE_SECONDS), None);
    }

    #[test]
    fn cache_bounds_entries_at_capacity() {
        let cache = SessionCache::default();
        let record = sample_record(1, 100);
        for index in 0..(SESSION_CACHE_ENTRIES + 10) {
            let mut hash = [0u8; 32];
            hash[..8].copy_from_slice(&(index as u64).to_le_bytes());
            let ticket = cache.begin_fill();
            cache.fill(ticket, hash, &record, 100, 100);
        }
        assert_eq!(cache.len(), SESSION_CACHE_ENTRIES);
    }
}
