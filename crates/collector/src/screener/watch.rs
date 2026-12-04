use std::sync::Arc;

use domain::{KstDate, KstTime};
use server::screener::memory::Edition;
use server::screener::store::{Store, StoreError};
use server::screener::{detect_snapshot_adjustments, detect_snapshot_resolved_mismatches};
use server::shared_data::{Loaded, SnapshotBody};

pub const AUTO_REFETCH_MAX_SYMBOLS: usize = 20;
pub const AUTO_REFETCH_COOLDOWN_SECS: i64 = 60;
pub const AUTO_REFETCH_BACKOFF_SECS: [i64; 3] = [60, 180, 600];
pub const AUTO_REFETCH_MAX_DAILY_RETRIES: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchOutcome {
    None,
    StartRefetch { count: usize },
    SkippedTooMany { count: usize },
    Deferred,
}

#[derive(Default)]
pub struct AdjustmentWatch {
    seen_snapshot: Option<(i64, i64)>,
    cached_edition: Option<(u64, Arc<Edition>)>,
    last_attempt_at: Option<KstTime>,
    consecutive_failures: u32,
    failure_day: Option<KstDate>,
}

impl AdjustmentWatch {
    pub fn record_success(&mut self) {
        self.consecutive_failures = 0;
        self.failure_day = None;
    }

    pub fn record_failure(&mut self, now: KstTime) {
        if self.failure_day != Some(now.kst_date()) {
            self.consecutive_failures = 0;
            self.failure_day = Some(now.kst_date());
        }
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        self.last_attempt_at = Some(now);
    }

    fn edition_for(&mut self, store: &Store) -> Result<Arc<Edition>, StoreError> {
        let generation = store.generation();
        if let Some((cached_gen, edition)) = &self.cached_edition
            && *cached_gen == generation
        {
            return Ok(edition.clone());
        }
        let fresh = Arc::new(Edition::load(store)?);
        let fresh_gen = fresh.generation();
        self.cached_edition = Some((fresh_gen, fresh.clone()));
        Ok(fresh)
    }

    pub async fn observe(&mut self, store: Arc<Store>, loaded: Arc<Loaded<SnapshotBody>>, now: KstTime) -> Result<WatchOutcome, StoreError> {
        let mut watch = std::mem::take(self);
        let (watch, outcome) = tokio::task::spawn_blocking(move || {
            let outcome = watch.observe_now(&store, &loaded, now);
            (watch, outcome)
        })
        .await
        .map_err(|error| StoreError(error.to_string()))?;
        *self = watch;
        outcome
    }

    pub fn observe_now(&mut self, store: &Store, loaded: &Loaded<SnapshotBody>, now: KstTime) -> Result<WatchOutcome, StoreError> {
        let sig = (loaded.header.as_of, loaded.header.written_at);
        if self.seen_snapshot == Some(sig) {
            return Ok(WatchOutcome::None);
        }
        self.seen_snapshot = Some(sig);

        if self.failure_day.is_some_and(|day| day != now.kst_date()) {
            self.consecutive_failures = 0;
            self.failure_day = None;
        }
        let Some(target) = KstDate::parse_yyyymmdd(&loaded.header.observation_date) else {
            return Ok(WatchOutcome::None);
        };
        let edition = self.edition_for(store)?;
        if edition.full_refetch() {
            return Ok(WatchOutcome::Deferred);
        }
        let generation = edition.generation();
        let resolved = detect_snapshot_resolved_mismatches(&edition, loaded, target);
        if !resolved.is_empty() {
            let _ = store.clear_mismatches(&resolved, Some(generation))?;
        }
        let adjustments = detect_snapshot_adjustments(&edition, loaded, target);
        let existing_pending = edition.pending_refetch_count();
        let total_pending = existing_pending.saturating_add(adjustments.len());
        if total_pending == 0 {
            return Ok(WatchOutcome::None);
        }
        if total_pending > AUTO_REFETCH_MAX_SYMBOLS {
            tracing::warn!(count = total_pending, limit = AUTO_REFETCH_MAX_SYMBOLS, "수정주가 의심 종목이 한도를 넘어 자동 재조회를 건너뜁니다");
            return Ok(WatchOutcome::SkippedTooMany { count: total_pending });
        }
        if !adjustments.is_empty() && !store.require_refetch(&adjustments, Some(generation))? {
            return Ok(WatchOutcome::Deferred);
        }
        if self.consecutive_failures >= AUTO_REFETCH_MAX_DAILY_RETRIES {
            return Ok(WatchOutcome::Deferred);
        }
        let wait_secs = match self.consecutive_failures {
            0 => AUTO_REFETCH_COOLDOWN_SECS,
            1 => AUTO_REFETCH_BACKOFF_SECS[0],
            2 => AUTO_REFETCH_BACKOFF_SECS[1],
            _ => AUTO_REFETCH_BACKOFF_SECS[2],
        };
        if let Some(last) = self.last_attempt_at
            && now.unix() < last.unix() + wait_secs
        {
            return Ok(WatchOutcome::Deferred);
        }
        self.last_attempt_at = Some(now);
        Ok(WatchOutcome::StartRefetch { count: total_pending })
    }
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;

    use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Volume};
    use server::api::Market;
    use server::kiwoom::wire::MillionWon;
    use server::market_source::ScreenerListing;
    use server::screener::store::{DayBar, Store, Write};
    use server::shared_data::{DataKind, Header, Loaded, SnapshotBody, SnapshotRow};

    use super::{AUTO_REFETCH_MAX_DAILY_RETRIES, AUTO_REFETCH_MAX_SYMBOLS, AdjustmentWatch, WatchOutcome};

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn seeded_store(dir: &std::path::Path, count: usize, d1: KstDate) -> Store {
        let store = Store::open(&dir.join("screener.duckdb")).unwrap();
        let mut listing = Vec::new();
        let mut writes = Vec::new();
        let p = Price::from_centi(100_000).unwrap();
        for i in 0..count {
            let code = StockCode::parse(&format!("{:06}", 100_000 + i)).unwrap();
            listing.push(ScreenerListing {
                code,
                name: format!("종목{i}"),
                listed_on: Some(d1),
                excludable_as: vec![],
                market: Market::Kospi,
                listed_shares: NonZeroU64::new(1_000_000),
            });
            writes.push(Write::Replace {
                code,
                bars: vec![DayBar { day: d1, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(), traded: MillionWon(10) }],
            });
        }
        store.replace_listing(&listing).unwrap();
        store.extend_calendar(&[d1]).unwrap();
        store.write(&writes).unwrap();
        store.set_last_day(d1).unwrap();
        store
    }

    fn split_snapshot(d2: KstDate, count: usize, seq: i64) -> Loaded<SnapshotBody> {
        let stocks = (0..count)
            .map(|i| SnapshotRow {
                code: format!("{:06}", 100_000 + i),
                day: d2.yyyymmdd(),
                current_won: 500,
                base_won: 500,
                open_won: 500,
                high_won: 500,
                low_won: 500,
                volume: 1_000,
                traded_million_won: 1,
                traded_at: Some(1_793_950_000 + seq),
            })
            .collect();
        Loaded {
            header: Header::new(DataKind::SnapshotKrx, d2, 1_793_950_000 + seq, 1_793_950_000 + seq, vec![]),
            body: SnapshotBody { closing: false, requested: count as u32, missing: 0, stocks, indices: vec![] },
        }
    }

    #[test]
    fn watcher_detects_30_percent_adjustment_and_enforces_cooldown_and_daily_cap() {
        let dir = tempfile::tempdir().unwrap();
        let d1 = day(2026, 11, 5);
        let d2 = day(2026, 11, 6);
        let store = seeded_store(dir.path(), 1, d1);
        let mut watch = AdjustmentWatch::default();

        let t0 = KstTime::from_kst_civil(d2, TimeOfDay::hms(10, 0, 0).unwrap());
        assert_eq!(watch.observe_now(&store, &split_snapshot(d2, 1, 1), t0).unwrap(), WatchOutcome::StartRefetch { count: 1 });
        assert_eq!(store.refetch_summary().unwrap().pending_codes.len(), 1);

        let t_cool = KstTime::from_kst_civil(d2, TimeOfDay::hms(10, 0, 30).unwrap());
        assert_eq!(watch.observe_now(&store, &split_snapshot(d2, 1, 2), t_cool).unwrap(), WatchOutcome::Deferred);

        for attempt in 0..AUTO_REFETCH_MAX_DAILY_RETRIES {
            watch.record_failure(KstTime::from_kst_civil(d2, TimeOfDay::hms(10, attempt + 1, 0).unwrap()));
        }
        let t_later = KstTime::from_kst_civil(d2, TimeOfDay::hms(14, 0, 0).unwrap());
        assert_eq!(watch.observe_now(&store, &split_snapshot(d2, 1, 3), t_later).unwrap(), WatchOutcome::Deferred);
    }

    #[test]
    fn watcher_skips_when_more_than_twenty_symbols_trigger_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let d1 = day(2026, 11, 5);
        let d2 = day(2026, 11, 6);
        let over = AUTO_REFETCH_MAX_SYMBOLS + 1;
        let store = seeded_store(dir.path(), over, d1);
        let mut watch = AdjustmentWatch::default();
        let now = KstTime::from_kst_civil(d2, TimeOfDay::hms(10, 0, 0).unwrap());
        assert_eq!(watch.observe_now(&store, &split_snapshot(d2, over, 1), now).unwrap(), WatchOutcome::SkippedTooMany { count: over });
        assert!(store.refetch_summary().unwrap().pending_codes.is_empty());
    }
}
