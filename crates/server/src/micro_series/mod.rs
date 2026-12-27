mod aggregate;
mod daily_cache;
mod daily_watch;
mod handlers;
mod summary_store;
mod types;
#[cfg(test)]
mod tests;

pub use aggregate::{
    aggregate_foreign_broker_day, aggregate_program_day, aggregate_tick_cvd_day, bucket_brokers_by_minute, bucket_program_by_minute,
    bucket_ticks_by_minute, build_volume_profile, period_seconds, rollup_foreign_broker_day,
    rollup_program_daily_bars, rollup_program_day, rollup_tape_velocity_day, rollup_tick_cvd_day, top5_foreign_net_qty,
};
use crate::shared_data::micro_minutes::{BrokerMinuteBucket, ProgramMinuteBucket, TickMinuteBucket};
#[cfg(test)]
use crate::shared_data::micro_minutes::{TickTier, classify_tick_tier, is_foreign_broker_name};
pub use daily_cache::DailyProgramCache;
pub use types::{
    DailyProgramInput, ForeignBrokerSeriesPage, ForeignBrokerSeriesPoint, MicroSeriesState, ProgramSeriesPage, ProgramSeriesPoint,
    TapeVelocityPage, TapeVelocityPoint, TickCvdPage, TickCvdPoint, VolumeProfileBin, VolumeProfilePage, WatchMicroPage, WatchMicroRow,
};

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::future::Future;
#[cfg(test)]
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::http::HeaderName;
use axum::routing::get;
use axum::{Extension, Router};
use domain::{KstDate, KstTime, Period, StockCode};

use crate::api::BrokerDaySource;
use crate::collected::{Collected, DaySlice};
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState};
use crate::shared_data::CollectorPaths;

use aggregate::{merge_broker_minutes, merge_program_minutes, merge_tick_minutes};
use daily_watch::watch_micro;
use handlers::{foreign_broker_series, internal_error, program_series, tape_velocity, tick_cvd, volume_profile};
use summary_store::{ClosedSummaryRequest, DaySummary, SummaryColumns, SummaryLoadError, WatchSummaryEntry, WatchSummaryStamp};

pub const MAX_RANGE_DAYS: i64 = 31;
pub const MAX_WATCH_MICRO_SYMBOLS: usize = 200;
pub const MAX_UNIX_SECS: i64 = 253_402_300_799;
pub const ANSWERED_BY_KIWOOM: HeaderName = HeaderName::from_static("x-tikk-answered-by-kiwoom");

const WON_PER_MILLION: f64 = 1_000_000.0;
const TRADING_DAY_MINUTES: i64 = 720;
const CACHE_CAPACITY: usize = 256;
const WATCH_SUMMARY_CACHE_CAPACITY: usize = 4_096;

type CacheKey = (String, String);

struct CachedDay<V> {
    cursor: String,
    buckets: Arc<Vec<V>>,
}

struct DayLru<V> {
    entries: HashMap<CacheKey, CachedDay<V>>,
    order: VecDeque<CacheKey>,
}

impl<V> DayLru<V> {
    fn new() -> Self {
        Self { entries: HashMap::new(), order: VecDeque::new() }
    }

    fn get(&mut self, key: &CacheKey) -> Option<(String, Arc<Vec<V>>)> {
        let entry = self.entries.get(key)?;
        let value = (entry.cursor.clone(), Arc::clone(&entry.buckets));
        self.order.retain(|existing| existing != key);
        self.order.push_back(key.clone());
        Some(value)
    }

    fn insert(&mut self, key: CacheKey, cursor: String, buckets: Arc<Vec<V>>) {
        if self.entries.contains_key(&key) {
            self.order.retain(|existing| existing != &key);
        } else if self.order.len() >= CACHE_CAPACITY
            && let Some(evicted) = self.order.pop_front()
        {
            self.entries.remove(&evicted);
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, CachedDay { cursor, buckets });
    }
}

#[derive(Default)]
struct WatchSummaryCache {
    stamp: Option<WatchSummaryStamp>,
    entries: HashMap<StockCode, Option<WatchSummaryEntry>>,
}

impl WatchSummaryCache {
    fn sync_stamp(&mut self, stamp: &WatchSummaryStamp) {
        if self.stamp.as_ref() != Some(stamp) {
            self.stamp = Some(stamp.clone());
            self.entries.clear();
        }
    }

    fn insert_batch(&mut self, stamp: &WatchSummaryStamp, batch: &HashMap<StockCode, Option<WatchSummaryEntry>>) {
        self.sync_stamp(stamp);
        if self.entries.len() + batch.len() > WATCH_SUMMARY_CACHE_CAPACITY {
            self.entries.clear();
        }
        for (&stock, &entry) in batch {
            self.entries.insert(stock, entry);
        }
    }
}

pub struct MicroSeriesCache {
    ticks: Mutex<DayLru<TickMinuteBucket>>,
    program: Mutex<DayLru<ProgramMinuteBucket>>,
    brokers: Mutex<DayLru<BrokerMinuteBucket>>,
    watch_summaries: Mutex<WatchSummaryCache>,
    #[cfg(test)]
    summary_queries: AtomicU64,
}

impl Default for MicroSeriesCache {
    fn default() -> Self {
        Self::new()
    }
}

struct DayLookup<'a> {
    collected: &'a Collected,
    paths: &'a CollectorPaths,
    stock: StockCode,
    date: KstDate,
    date_str: &'a str,
}

impl MicroSeriesCache {
    pub fn new() -> Self {
        Self {
            ticks: Mutex::new(DayLru::new()),
            program: Mutex::new(DayLru::new()),
            brokers: Mutex::new(DayLru::new()),
            watch_summaries: Mutex::new(WatchSummaryCache::default()),
            #[cfg(test)]
            summary_queries: AtomicU64::new(0),
        }
    }

    #[cfg(test)]
    pub(super) fn summary_query_count(&self) -> u64 {
        self.summary_queries.load(Ordering::Relaxed)
    }

    async fn load_watch_summaries(
        &self,
        st: &impl CollectedHost,
        paths: &CollectorPaths,
        stocks: &[StockCode],
        today: KstDate,
    ) -> Result<HashMap<StockCode, Option<WatchSummaryEntry>>, ApiFailure> {
        if stocks.is_empty() || paths.shared_dir().is_none() {
            return Ok(HashMap::new());
        }
        let Some((stamp, desc_dates)) = summary_store::read_watch_summary_stamp(paths, today)
            .await
            .map_err(|e| internal_error("분 요약 디렉터리를 읽지 못했습니다", e))?
        else {
            return Ok(HashMap::new());
        };

        let mut resolved = HashMap::with_capacity(stocks.len());
        let mut missing = Vec::new();
        {
            let mut guard = self.watch_summaries.lock().expect("micro watch summary cache");
            guard.sync_stamp(&stamp);
            for &stock in stocks {
                if let Some(&cached) = guard.entries.get(&stock) {
                    resolved.insert(stock, cached);
                } else {
                    missing.push(stock);
                }
            }
        }
        if missing.is_empty() {
            return Ok(resolved);
        }

        let fetched = summary_store::load_watch_summaries_batch(st.services().collected.store(), paths, &missing, desc_dates)
            .await
            .map_err(|e| internal_error("관심종목 분 요약을 읽지 못했습니다", e))?;
        #[cfg(test)]
        self.summary_queries.fetch_add(1, Ordering::Relaxed);
        {
            let mut guard = self.watch_summaries.lock().expect("micro watch summary cache");
            guard.insert_batch(&stamp, &fetched);
        }
        resolved.extend(fetched);
        Ok(resolved)
    }

    async fn load_closed_summaries(
        &self,
        st: &impl CollectedHost,
        paths: &CollectorPaths,
        stock: StockCode,
        dates: &[KstDate],
        today: KstDate,
        columns: SummaryColumns,
    ) -> Result<(BTreeMap<KstDate, DaySummary>, usize), ApiFailure> {
        let max_raw_days = st.source_budget().collected_days(MAX_RANGE_DAYS);
        let closed_dates: Vec<KstDate> = dates.iter().copied().filter(|&date| date < today).collect();
        let non_closed_days = dates.len() - closed_dates.len();
        let loaded = summary_store::load_closed_summaries(ClosedSummaryRequest {
            store: st.services().collected.store(),
            paths,
            stock,
            closed_dates: &closed_dates,
            non_closed_days,
            columns,
            max_raw_days,
        })
        .await
        .map_err(|err| match err {
            SummaryLoadError::RawLimitExceeded => {
                ApiFailure::bad_request(format!("요약이 없는 날 조회는 {max_raw_days}일까지입니다"))
            }
            SummaryLoadError::Io(detail) => internal_error("분 요약 자료를 읽지 못했습니다", detail),
        })?;
        #[cfg(test)]
        if loaded.ran_duckdb_query {
            self.summary_queries.fetch_add(1, Ordering::Relaxed);
        }
        Ok((loaded.days, loaded.raw_days))
    }

    async fn load_cached_day_minutes<V, S, FetchFut>(
        cache: &Mutex<DayLru<V>>,
        label: &'static str,
        lookup: DayLookup<'_>,
        fetch: impl FnOnce(Option<String>) -> FetchFut,
        merge: fn(KstDate, &[V], &[S]) -> Vec<V>,
        build: fn(KstDate, &[S]) -> Vec<V>,
    ) -> Result<(bool, Arc<Vec<V>>), String>
    where
        FetchFut: Future<Output = Result<DaySlice<S>, String>>,
    {
        let key = (lookup.stock.as_str().to_owned(), lookup.date_str.to_owned());
        let cached = cache.lock().expect(label).get(&key);
        if let Some((cursor, buckets)) = &cached
            && lookup.collected.is_same_closed_day(lookup.paths, lookup.date_str, cursor).await?
        {
            return Ok((true, Arc::clone(buckets)));
        }
        let after = cached.as_ref().map(|(cursor, _)| cursor.clone());
        let slice = fetch(after).await?;
        if slice.source == BrokerDaySource::None {
            return Ok((false, Arc::new(Vec::new())));
        }
        if !slice.reset
            && let Some((_, prev_buckets)) = cached
        {
            if slice.snapshots.is_empty() {
                return Ok((true, prev_buckets));
            }
            let merged = Arc::new(merge(lookup.date, &prev_buckets, &slice.snapshots));
            cache.lock().expect(label).insert(key, slice.cursor, Arc::clone(&merged));
            return Ok((true, merged));
        }
        let built = Arc::new(build(lookup.date, &slice.snapshots));
        cache.lock().expect(label).insert(key, slice.cursor, Arc::clone(&built));
        Ok((true, built))
    }

    async fn load_tick_minutes(
        &self,
        st: &impl CollectedHost,
        paths: CollectorPaths,
        stock: StockCode,
        date: KstDate,
        date_str: &str,
        now: KstTime,
    ) -> Result<(bool, Arc<Vec<TickMinuteBucket>>), String> {
        let paths = &paths;
        Self::load_cached_day_minutes(
            &self.ticks,
            "micro ticks cache",
            DayLookup { collected: st.services().collected, paths, stock, date, date_str },
            |after| async move {
                st.services().collected.ticks_day(paths.clone(), stock, date, date_str, after.as_deref(), now).await
            },
            merge_tick_minutes,
            bucket_ticks_by_minute,
        )
        .await
    }

    async fn load_program_minutes(
        &self,
        st: &impl CollectedHost,
        paths: CollectorPaths,
        stock: StockCode,
        date: KstDate,
        date_str: &str,
        now: KstTime,
    ) -> Result<(bool, Arc<Vec<ProgramMinuteBucket>>), String> {
        let paths = &paths;
        Self::load_cached_day_minutes(
            &self.program,
            "micro program cache",
            DayLookup { collected: st.services().collected, paths, stock, date, date_str },
            |after| async move {
                st.services().collected.program_day(paths.clone(), stock, date, date_str, after.as_deref(), now).await
            },
            merge_program_minutes,
            bucket_program_by_minute,
        )
        .await
    }

    async fn load_broker_minutes(
        &self,
        st: &impl CollectedHost,
        paths: CollectorPaths,
        stock: StockCode,
        date: KstDate,
        date_str: &str,
        now: KstTime,
    ) -> Result<(bool, Arc<Vec<BrokerMinuteBucket>>), String> {
        let paths = &paths;
        Self::load_cached_day_minutes(
            &self.brokers,
            "micro brokers cache",
            DayLookup { collected: st.services().collected, paths, stock, date, date_str },
            |after| async move {
                st.services().collected.broker_day(paths.clone(), stock, date, date_str, after.as_deref(), now).await
            },
            merge_broker_minutes,
            bucket_brokers_by_minute,
        )
        .await
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    routes_except_program_series::<H>()
        .route("/api/symbols/{code}/program-series", get(program_series::<H>))
        .layer(Extension(Arc::new(MicroSeriesCache::new())))
}

#[cfg(test)]
pub(super) fn routes_with_cache<H: CollectedHost>(cache: Arc<MicroSeriesCache>) -> Router<Arc<H>> {
    routes_except_program_series::<H>()
        .route("/api/symbols/{code}/program-series", get(program_series::<H>))
        .layer(Extension(cache))
}

pub struct SplitRoutes<H> {
    pub others: Router<Arc<H>>,
    pub program_series: Router<Arc<H>>,
}

pub fn routes_split_for<H: CollectedHost>() -> SplitRoutes<H> {
    let cache = Arc::new(MicroSeriesCache::new());
    SplitRoutes {
        others: routes_except_program_series::<H>().layer(Extension(cache.clone())),
        program_series: Router::new()
            .route("/api/symbols/{code}/program-series", get(program_series::<H>))
            .layer(Extension(cache)),
    }
}

pub fn asks_for_daily_program(q: &HashMap<String, String>) -> bool {
    q.get("period").and_then(|raw| Period::parse(raw).ok()).is_some_and(|period| period_seconds(period).is_none())
}

fn routes_except_program_series<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/symbols/{code}/tick-cvd", get(tick_cvd::<H>))
        .route("/api/symbols/{code}/volume-profile", get(volume_profile::<H>))
        .route("/api/symbols/{code}/tape-velocity", get(tape_velocity::<H>))
        .route("/api/symbols/{code}/foreign-broker-series", get(foreign_broker_series::<H>))
        .route("/api/watch/micro", get(watch_micro::<H>))
}
