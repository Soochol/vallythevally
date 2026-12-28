use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, Venue, Volume};
use tokio::sync::OnceCell;

use super::Observation;
use super::clause::Shortfall;
use super::engine;
use super::live::{DataVersion, rows_fingerprint};
use super::memory::Edition;
use super::store::RefetchRequest;
use super::summary::{CollectionBasis, CollectionId, MissingSummary, StockSummary, SummaryBatch};
use crate::api::{ApiErrorReason, Broker, Condition, ScreenRankBy, Screen, ScreenerResult, ScreenerRow};
use crate::http::ApiFailure;
use crate::kiwoom::wire::{KrxDayQuote, KrxSummary, KrxSummaryValues, MillionWon, WireError};
use crate::shared_data::{Loaded, MinuteBook, QuoteCellBook, SharedData, SnapshotBody, SnapshotRow};

pub(super) const MAX_RESULT_CACHE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReuseCounts {
    pub hits: u64,
    pub misses: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct SnapshotId {
    observation_day: KstDate,
    as_of: i64,
    written_at: i64,
}

impl SnapshotId {
    pub(super) fn observation_day(self) -> KstDate {
        self.observation_day
    }

    pub(super) fn as_of(self) -> i64 {
        self.as_of
    }

    pub(super) fn written_at(self) -> i64 {
        self.written_at
    }

    #[cfg(test)]
    pub(super) fn for_test(observation_day: KstDate, as_of: i64, written_at: i64) -> Self {
        SnapshotId { observation_day, as_of, written_at }
    }
}

pub(super) struct Snapshot {
    id: SnapshotId,
    loaded: Arc<Loaded<SnapshotBody>>,
}

impl Snapshot {
    pub(super) fn id(&self) -> SnapshotId {
        self.id
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ResultKey {
    screen: String,
    version: DataVersion,
}

impl ResultKey {
    pub(super) fn new(screen: String, version: DataVersion) -> Self {
        ResultKey { screen, version }
    }
}

pub(super) struct SharedResult {
    pub result: Arc<ScreenerResult>,
    pub group_unjudged: Arc<[(StockCode, Shortfall)]>,
    pub rows_hash: u64,
    pub bytes: usize,
}

impl SharedResult {
    pub(super) fn new(judged: engine::Judged) -> Arc<Self> {
        let engine::Judged { result, group_unjudged } = judged;
        let rows_hash = rows_fingerprint(&result);
        let bytes = estimate_result_bytes(&result) + std::mem::size_of_val(group_unjudged.as_slice());
        Arc::new(SharedResult { result: Arc::new(result), group_unjudged: group_unjudged.into(), rows_hash, bytes })
    }
}

pub(super) fn estimate_result_bytes(result: &ScreenerResult) -> usize {
    let fixed = std::mem::size_of::<ScreenerResult>()
        + result.rows.len().saturating_mul(std::mem::size_of::<ScreenerRow>());
    let strings: usize = result
        .rows
        .iter()
        .map(|row| {
            let signals: usize = row.signals.iter().map(|signal| std::mem::size_of_val(signal) + signal.name.len()).sum();
            row.symbol.0.len() + row.name.len() + row.ranks.len() * std::mem::size_of::<(ScreenRankBy, u32)>() + signals + std::mem::size_of_val(row.matched_conditions.as_slice())
        })
        .sum();
    fixed.saturating_add(strings)
}

pub(super) type Slot = Arc<OnceCell<Arc<SharedResult>>>;

struct CacheEntry {
    key: ResultKey,
    slot: Slot,
    bytes: usize,
}

struct ByteLru {
    entries: VecDeque<CacheEntry>,
    total_bytes: usize,
    max_bytes: usize,
}

impl ByteLru {
    fn new(max_bytes: usize) -> Self {
        ByteLru { entries: VecDeque::new(), total_bytes: 0, max_bytes }
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }

    fn slot(&mut self, key: ResultKey) -> Slot {
        if let Some(pos) = self.entries.iter().position(|entry| entry.key == key) {
            let entry = self.entries.remove(pos).expect("찾은 캐시 항목");
            let slot = entry.slot.clone();
            self.entries.push_back(entry);
            return slot;
        }
        if let Some(pos) = self.entries.iter().position(|entry| entry.key.screen == key.screen) {
            let replaced = self.entries.remove(pos).expect("같은 조건식의 이전 판");
            self.total_bytes = self.total_bytes.saturating_sub(replaced.bytes);
        }
        let slot = Slot::default();
        self.entries.push_back(CacheEntry { key, slot: slot.clone(), bytes: 0 });
        slot
    }

    fn record_bytes(&mut self, key: &ResultKey, bytes: usize) {
        let Some(pos) = self.entries.iter().position(|entry| entry.key == *key) else {
            return;
        };
        let mut entry = self.entries.remove(pos).expect("크기를 기록할 캐시 항목");
        self.total_bytes = self.total_bytes.saturating_sub(entry.bytes).saturating_add(bytes);
        entry.bytes = bytes;
        self.entries.push_back(entry);
        self.evict_excess();
    }

    fn evict_excess(&mut self) {
        while self.total_bytes > self.max_bytes && self.entries.len() > 1 {
            let Some(oldest) = self.entries.pop_front() else {
                break;
            };
            self.total_bytes = self.total_bytes.saturating_sub(oldest.bytes);
        }
    }
}

struct State {
    snapshot: Option<SnapshotId>,
    results: ByteLru,
    bar_results: ByteLru,
    batch: Option<(SnapshotId, CollectionBasis, KstDate, Arc<SummaryBatch>)>,
}

impl State {
    fn new(max_bytes: usize) -> Self {
        State {
            snapshot: None,
            results: ByteLru::new(max_bytes),
            bar_results: ByteLru::new(max_bytes),
            batch: None,
        }
    }
}

pub(super) struct SharedQuotes {
    data: Arc<SharedData>,
    stale_limit: Duration,
    state: Mutex<State>,
    hits: AtomicU64,
    misses: AtomicU64,
    bar_hits: AtomicU64,
    bar_misses: AtomicU64,
}

pub(super) struct ScreenKeys {
    pub(super) full: String,
    pub(super) bar: String,
}

impl ScreenKeys {
    pub(super) fn with_code(self, code: Option<&str>) -> ScreenKeys {
        match code {
            Some(code) => ScreenKeys { full: format!("{}|{code}", self.full), bar: format!("{}|{code}", self.bar) },
            None => self,
        }
    }
}

pub(super) fn judged(condition: &Condition) -> Cow<'_, Condition> {
    match condition {
        Condition::CustomIndicator { copied_from: Some(_), .. } => {
            let mut without_original = condition.clone();
            if let Condition::CustomIndicator { copied_from, .. } = &mut without_original {
                *copied_from = None;
            }
            Cow::Owned(without_original)
        }
        _ => Cow::Borrowed(condition),
    }
}

fn format_screen_key(conditions: &[&Condition], screen: &Screen) -> String {
    fn json<T: serde::Serialize>(value: &T) -> String {
        serde_json::to_string(value).expect("조건식 값은 JSON이 된다")
    }
    fn unordered<T: serde::Serialize>(values: &[T]) -> String {
        let mut texts: Vec<String> = values.iter().map(json).collect();
        texts.sort_unstable();
        texts.dedup();
        texts.join(",")
    }
    let conditions: Vec<Cow<'_, Condition>> = conditions.iter().map(|&condition| judged(condition)).collect();
    format!("{}|{}|{}|{}", json(&conditions), unordered(&screen.markets), unordered(&screen.exclude), json(&screen.minute_bars))
}

fn is_micro_condition(condition: &Condition) -> bool {
    matches!(condition, Condition::ProgramNetBuy { .. } | Condition::WhaleNetBuy { .. } | Condition::ViTriggered { .. })
}

pub(super) fn screen_keys(screen: &Screen) -> ScreenKeys {
    let all: Vec<&Condition> = screen.conditions.iter().collect();
    let bar_only: Vec<&Condition> = screen.conditions.iter().filter(|c| !is_micro_condition(c)).collect();
    let mut full = format_screen_key(&all, screen);
    let mut bar = if bar_only.len() == all.len() { full.clone() } else { format_screen_key(&bar_only, screen) };
    if !screen.or_with_previous.is_empty() {
        let joined = format!("|or{:?}", screen.or_with_previous);
        let micro_at: Vec<usize> = all.iter().enumerate().filter(|(_, condition)| is_micro_condition(condition)).map(|(at, _)| at).collect();
        full.push_str(&joined);
        bar.push_str(&format!("{joined}|micro{micro_at:?}"));
    }
    ScreenKeys { full, bar }
}

impl SharedQuotes {
    pub(super) fn new(data: Arc<SharedData>, stale_limit: Duration) -> Self {
        SharedQuotes {
            data,
            stale_limit,
            state: Mutex::new(State::new(MAX_RESULT_CACHE_BYTES)),
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
            bar_hits: AtomicU64::new(0),
            bar_misses: AtomicU64::new(0),
        }
    }

    pub(super) fn minutes(&self) -> &MinuteBook {
        &self.data.minutes
    }

    pub(super) fn quote_cells(&self) -> &QuoteCellBook {
        &self.data.quote_cells
    }

    pub(super) fn counts(&self) -> ReuseCounts {
        ReuseCounts { hits: self.hits.load(Ordering::Relaxed), misses: self.misses.load(Ordering::Relaxed) }
    }

    pub(super) fn count(&self, judged_here: bool) {
        let counter = if judged_here { &self.misses } else { &self.hits };
        counter.fetch_add(1, Ordering::Relaxed);
    }

    pub(super) fn bar_stage_counts(&self) -> ReuseCounts {
        ReuseCounts { hits: self.bar_hits.load(Ordering::Relaxed), misses: self.bar_misses.load(Ordering::Relaxed) }
    }

    pub(super) fn count_bar_stage(&self, judged_here: bool) {
        let counter = if judged_here { &self.bar_misses } else { &self.bar_hits };
        counter.fetch_add(1, Ordering::Relaxed);
    }

    pub(super) fn observation_day(&self) -> Option<KstDate> {
        let loaded = self.data.snapshot(Venue::Krx).current()?;
        KstDate::parse_yyyymmdd(&loaded.header.observation_date)
    }

    pub(super) fn daily_micro_stamp(&self) -> u64 {
        self.data.daily_micro_stamp.current()
    }

    pub(super) fn snapshot(&self, observation: Observation, today: KstDate, previous_day: Option<KstDate>) -> Option<Snapshot> {
        let loaded = self.data.snapshot(Venue::Krx).current()?;
        let observation_day = KstDate::parse_yyyymmdd(&loaded.header.observation_date)?;
        let current = match observation {
            Observation::Current => observation_day == today,
            Observation::PreviousOnly(previous) => observation_day == previous,
            Observation::Unresolved => previous_day.is_none_or(|previous| observation_day >= previous),
        };
        current.then(|| Snapshot { id: SnapshotId { observation_day, as_of: loaded.header.as_of, written_at: loaded.header.written_at }, loaded })
    }

    pub(super) fn refuse_if_stale(&self, snapshot: &Snapshot, now: KstTime) -> Result<(), ApiFailure> {
        let age = now.unix() - snapshot.id.as_of;
        if age <= self.stale_limit.as_secs() as i64 {
            return Ok(());
        }
        Err(ApiFailure::screener_not_ready(ApiErrorReason::StaleData, format!("공용 시세 스냅샷이 {age}초 전 자료라 한도 {}초를 넘었습니다. 서버 상태를 확인하세요", self.stale_limit.as_secs())))
    }

    pub(super) fn slot(&self, key: ResultKey) -> Slot {
        let mut state = self.state.lock().expect("공용 스냅샷 결과 잠금");
        let snapshot = key.version.shared_snapshot();
        if snapshot.is_some() && state.snapshot != snapshot {
            state.snapshot = snapshot;
            state.results.clear();
            state.bar_results.clear();
        }
        state.results.slot(key)
    }

    pub(super) fn record_result_bytes(&self, key: &ResultKey, bytes: usize) {
        let mut state = self.state.lock().expect("공용 스냅샷 결과 잠금");
        state.results.record_bytes(key, bytes);
    }

    pub(super) fn bar_slot(&self, key: ResultKey) -> Slot {
        let mut state = self.state.lock().expect("공용 스냅샷 결과 잠금");
        let snapshot = key.version.shared_snapshot();
        if snapshot.is_some() && state.snapshot != snapshot {
            state.snapshot = snapshot;
            state.results.clear();
            state.bar_results.clear();
        }
        state.bar_results.slot(key)
    }

    pub(super) fn record_bar_bytes(&self, key: &ResultKey, bytes: usize) {
        let mut state = self.state.lock().expect("공용 스냅샷 결과 잠금");
        state.bar_results.record_bytes(key, bytes);
    }

    pub(super) fn batch(&self, snapshot: &Snapshot, codes: impl Iterator<Item = StockCode>, basis: CollectionBasis, target: KstDate) -> Arc<SummaryBatch> {
        let mut state = self.state.lock().expect("공용 스냅샷 결과 잠금");
        if let Some((id, kept_basis, day, batch)) = &state.batch
            && *id == snapshot.id
            && *kept_basis == basis
            && *day == target
        {
            return batch.clone();
        }
        let batch = Arc::new(batch_of(snapshot, codes, basis, target));
        state.batch = Some((snapshot.id, basis, target, batch.clone()));
        batch
    }
}

fn batch_of_loaded(loaded: &Loaded<SnapshotBody>, codes: impl Iterator<Item = StockCode>, basis: CollectionBasis, target: KstDate) -> SummaryBatch {
    let received_at = KstTime::from_unix(loaded.header.as_of);
    let mut rows: HashMap<&str, Option<&SnapshotRow>> = HashMap::with_capacity(loaded.body.stocks.len());
    for row in &loaded.body.stocks {
        rows.entry(row.code.as_str()).and_modify(|only| *only = None).or_insert(Some(row));
    }
    let stocks = codes
        .map(|code| {
            let result = match rows.get(code.as_str()) {
                None => Err(MissingSummary::MissingRow),
                Some(None) => Err(MissingSummary::DuplicateRow),
                Some(Some(row)) => summary_of(row).map_err(MissingSummary::Unreadable).and_then(|quote| if quote.day == target { Ok(quote) } else { Err(MissingSummary::OtherDate(quote.day)) }),
            };
            (code, StockSummary { received_at, result })
        })
        .collect();
    SummaryBatch { id: CollectionId::next(), basis, target, broker: Broker::Kiwoom, venue: Venue::Krx, started_at: received_at, completed_at: received_at, stocks }
}

fn batch_of(snapshot: &Snapshot, codes: impl Iterator<Item = StockCode>, basis: CollectionBasis, target: KstDate) -> SummaryBatch {
    batch_of_loaded(&snapshot.loaded, codes, basis, target)
}

pub fn detect_snapshot_adjustments(edition: &Edition, loaded: &Loaded<SnapshotBody>, target: KstDate) -> Vec<RefetchRequest> {
    let basis = CollectionBasis { generation: edition.generation(), update_epoch: 0 };
    let codes = edition.stocks.iter().filter(|stock| stock.delisted_on.is_none()).map(|stock| stock.code);
    let batch = batch_of_loaded(loaded, codes, basis, target);
    engine::adjustments(edition, &batch)
}

pub fn detect_snapshot_resolved_mismatches(edition: &Edition, loaded: &Loaded<SnapshotBody>, target: KstDate) -> Vec<StockCode> {
    let basis = CollectionBasis { generation: edition.generation(), update_epoch: 0 };
    let codes = edition.stocks.iter().filter(|stock| stock.delisted_on.is_none()).map(|stock| stock.code);
    let batch = batch_of_loaded(loaded, codes, basis, target);
    engine::resolved_mismatches(edition, &batch)
}

pub fn snapshot_row_to_day_quote(row: &SnapshotRow) -> Option<KrxDayQuote> {
    let code = StockCode::parse(&row.code).ok()?;
    let day = KstDate::parse_yyyymmdd(&row.day)?;
    let price = |won: u64| won.checked_mul(100).and_then(Price::from_centi);
    let close = price(row.current_won)?;
    let base = price(row.base_won)?;
    let volume = Volume(row.volume);
    let ohlcv = if volume.0 == 0 {
        Ohlcv::try_new(close, close, close, close, volume).ok()?
    } else {
        let open = price(row.open_won)?;
        let high = price(row.high_won)?;
        let low = price(row.low_won)?;
        match Ohlcv::try_new(open, high, low, close, volume) {
            Ok(ohlcv) => ohlcv,
            Err(error) => {
                tracing::warn!(code = %row.code, day = %row.day, %error, "스냅샷 행의 시고저종이 맞지 않아 고가·저가를 넓혔습니다");
                Ohlcv::try_new(open, high.max(open).max(close), low.min(open).min(close), close, volume).ok()?
            }
        }
    };
    Some(KrxDayQuote { code, day, ohlcv, traded: MillionWon(row.traded_million_won), base })
}

fn summary_of(row: &SnapshotRow) -> Result<KrxSummary, WireError> {
    let day = KstDate::parse_yyyymmdd(&row.day).ok_or_else(|| WireError(format!("day가 날짜가 아닙니다: {:?}", row.day)))?;
    let trade_time = row.traded_at.map(|at| KstTime::from_unix(at).kst_time_of_day());
    let price = |won: u64| won.checked_mul(100).and_then(Price::from_centi).ok_or_else(|| WireError(format!("가격이 0이거나 너무 큽니다: {won}")));
    let base = price(row.base_won)?;
    let values = if row.volume == 0 {
        if row.traded_million_won != 0 || row.open_won != 0 || row.high_won != 0 || row.low_won != 0 {
            return Err(WireError("무거래 행의 시고저·거래대금이 0이 아닙니다".into()));
        }
        let current_centi = row.current_won.checked_mul(100).ok_or_else(|| WireError("현재가가 너무 큽니다".into()))?;
        KrxSummaryValues::NoTrades { current_centi }
    } else {
        if trade_time.is_none() {
            return Err(WireError("거래 행에 체결시각이 없습니다".into()));
        }
        let ohlcv = Ohlcv::try_new(price(row.open_won)?, price(row.high_won)?, price(row.low_won)?, price(row.current_won)?, Volume(row.volume)).map_err(|e| WireError(e.to_string()))?;
        KrxSummaryValues::Traded { ohlcv, traded: MillionWon(row.traded_million_won) }
    };
    Ok(KrxSummary { day, trade_time, base, values })
}

#[cfg(test)]
mod tests {
    use domain::KstDate;

    use super::*;
    use crate::api::{BarField, Bound, IndicatorOutput, IndicatorOutputKind, IndicatorTest, MinuteBarMode, RecentBars, ScreenPeriod};
    use crate::shared_data::MicroLiveVersion;

    fn sample_version(snap_as_of: i64, micro_ms: Option<i64>) -> DataVersion {
        let day = KstDate::new(2026, 11, 9).unwrap();
        let snap = SnapshotId::for_test(day, snap_as_of, snap_as_of);
        let micro = micro_ms.map(|ms| MicroLiveVersion { date: 20261109, updated_at_ms: ms, fingerprint: ms as u64 });
        DataVersion::for_shared(CollectionBasis { generation: 1, update_epoch: 1 }, day, Observation::Current, snap, None, micro, 0)
    }

    #[test]
    fn byte_lru_keeps_latest_edition_per_screen_and_evicts_oldest_over_cap() {
        let mut lru = ByteLru::new(1_000);
        let k_a1 = ResultKey::new("a".into(), sample_version(100, Some(100_000)));
        let s_a1 = lru.slot(k_a1.clone());
        lru.record_bytes(&k_a1, 400);

        let k_a2 = ResultKey::new("a".into(), sample_version(100, Some(105_000)));
        let s_a2 = lru.slot(k_a2.clone());
        assert!(!Arc::ptr_eq(&s_a1, &s_a2));
        lru.record_bytes(&k_a2, 400);
        assert_eq!(lru.entries.len(), 1);
        assert_eq!(lru.total_bytes, 400);

        let k_b = ResultKey::new("b".into(), sample_version(100, None));
        let _s_b = lru.slot(k_b.clone());
        lru.record_bytes(&k_b, 400);
        assert_eq!(lru.total_bytes, 800);

        let s_a2_again = lru.slot(k_a2.clone());
        assert!(Arc::ptr_eq(&s_a2, &s_a2_again));

        let k_c = ResultKey::new("c".into(), sample_version(100, None));
        let _s_c = lru.slot(k_c.clone());
        lru.record_bytes(&k_c, 400);

        assert_eq!(lru.total_bytes, 800);
        assert_eq!(lru.entries.len(), 2);
        assert!(lru.entries.iter().any(|e| e.key == k_a2));
        assert!(lru.entries.iter().any(|e| e.key == k_c));
        assert!(!lru.entries.iter().any(|e| e.key == k_b));
    }

    #[test]
    fn a_copy_shares_the_result_of_the_same_screen_without_its_original() {
        let original = Condition::NewHigh { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(1).unwrap(), field: BarField::Close, n: 20 };
        let custom = |copied_from: Option<Box<Condition>>| Screen {
            id: "a".into(),
            name: "a".into(),
            markets: vec![],
            exclude: vec![],
            minute_bars: MinuteBarMode::Confirmed,
            or_with_previous: vec![],
            conditions: vec![Condition::CustomIndicator {
                period: ScreenPeriod::Day,
                recent_bars: RecentBars::try_from(1).unwrap(),
                indicator_id: "copy".into(),
                output: IndicatorOutput { from: IndicatorOutputKind::Variable, name: "신고가".into() },
                test: IndicatorTest::Holds,
                params: Default::default(),
                copied_from,
            }],
        };
        let (with_original, without) = (screen_keys(&custom(Some(Box::new(original)))), screen_keys(&custom(None)));
        assert_eq!(with_original.full, without.full);
        assert_eq!(with_original.bar, without.bar);
    }

    #[test]
    fn screen_keys_strips_only_micro_conditions_for_bar_stage() {
        let screen_a = Screen {
            id: "a".into(),
            name: "a".into(),
            markets: vec![],
            exclude: vec![],
            minute_bars: MinuteBarMode::Confirmed,
            or_with_previous: vec![],
            conditions: vec![
                Condition::NewHigh { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(5).unwrap(), field: BarField::Close, n: 20 },
                Condition::ProgramNetBuy { days: 1, min_million_won: Bound(Some(100.0)), max_million_won: Bound(None) },
            ],
        };
        let screen_b = Screen {
            id: "b".into(),
            name: "b".into(),
            markets: vec![],
            exclude: vec![],
            minute_bars: MinuteBarMode::Confirmed,
            or_with_previous: vec![],
            conditions: vec![
                Condition::NewHigh { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(5).unwrap(), field: BarField::Close, n: 20 },
                Condition::ProgramNetBuy { days: 1, min_million_won: Bound(Some(500.0)), max_million_won: Bound(None) },
            ],
        };
        let keys_a = screen_keys(&screen_a);
        let keys_b = screen_keys(&screen_b);
        assert_ne!(keys_a.full, keys_b.full);
        assert_eq!(keys_a.bar, keys_b.bar);
        assert_ne!(keys_a.full, keys_a.bar);
    }
}
