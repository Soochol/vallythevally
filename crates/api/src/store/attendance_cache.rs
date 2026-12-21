use contract::ticket::AccountId;
use domain::KstDate;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

const ATTENDANCE_CACHE_ENTRIES: usize = 8192;

#[derive(Clone, Default)]
pub(super) struct AttendanceCache(Arc<Mutex<HashMap<AccountId, KstDate>>>);

impl AttendanceCache {
    fn lock(&self) -> MutexGuard<'_, HashMap<AccountId, KstDate>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn contains(&self, account: AccountId, day: KstDate) -> bool {
        self.lock().get(&account) == Some(&day)
    }

    pub(super) fn remember(&self, account: AccountId, day: KstDate) {
        let mut entries = self.lock();
        if let Some(recorded) = entries.get_mut(&account) {
            if day > *recorded {
                *recorded = day;
            }
            return;
        }
        if entries.len() >= ATTENDANCE_CACHE_ENTRIES {
            entries.retain(|_, recorded| *recorded >= day);
            if entries.len() >= ATTENDANCE_CACHE_ENTRIES {
                return;
            }
        }
        entries.insert(account, day);
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.lock().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(id: usize) -> AccountId {
        let mut bytes = [0u8; 16];
        bytes[..8].copy_from_slice(&(id as u64).to_le_bytes());
        AccountId::from_bytes(bytes)
    }

    #[test]
    fn remembers_same_day_misses_on_rollover_and_never_downgrades_newer_day() {
        let cache = AttendanceCache::default();
        let alice = account(1);
        let day1 = KstDate::new(2026, 12, 28).unwrap();
        let day2 = day1.add_days(1);

        assert!(!cache.contains(alice, day1));
        cache.remember(alice, day1);
        assert!(cache.contains(alice, day1));
        assert!(!cache.contains(alice, day2));

        cache.remember(alice, day2);
        assert!(cache.contains(alice, day2));
        assert!(!cache.contains(alice, day1));

        cache.remember(alice, day1);
        assert!(cache.contains(alice, day2));
        assert!(!cache.contains(alice, day1));
    }

    #[test]
    fn evicts_only_older_days_at_capacity_and_bounds_entries() {
        let cache = AttendanceCache::default();
        let day1 = KstDate::new(2026, 12, 28).unwrap();
        let day2 = day1.add_days(1);

        for index in 0..ATTENDANCE_CACHE_ENTRIES {
            cache.remember(account(index), day1);
        }
        assert_eq!(cache.len(), ATTENDANCE_CACHE_ENTRIES);

        let overflow = account(ATTENDANCE_CACHE_ENTRIES + 1);
        cache.remember(overflow, day1);
        assert_eq!(cache.len(), ATTENDANCE_CACHE_ENTRIES);
        assert!(!cache.contains(overflow, day1));

        cache.remember(account(0), day2);
        cache.remember(overflow, day1);
        assert!(cache.contains(account(0), day2));

        cache.remember(overflow, day2);
        assert_eq!(cache.len(), 2);
        assert!(cache.contains(account(0), day2));
        assert!(cache.contains(overflow, day2));
        assert!(!cache.contains(account(1), day1));
    }
}
