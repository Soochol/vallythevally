pub(in crate::screener) mod fold;

use std::collections::{BTreeMap, HashMap};
use std::ops::Range;
use std::sync::{Arc, Mutex, RwLock};

use domain::{KstDate, KstTime, StockCode, TimeOfDay, Weekday};

use super::Observation;
use super::period::MinutePeriod;
use crate::api::{ApiErrorReason, BarField, MinuteBarMode, MinutePeriodBasis, MinuteSession, ScreenPeriod, ScreenerMinuteBasis, UnixSeconds};
use crate::http::ApiFailure;
use crate::shared_data::minute_closed::{
    self, ClosedDayStamp, ClosedMinutePeriod, ClosedPeriodDays, KRX_REGULAR_CLOSE_MINUTE, KRX_REGULAR_CONTINUOUS_END_MINUTE, KRX_REGULAR_OPEN_MINUTE, is_krx_regular_minute,
};
use crate::shared_data::quote_cell::{self, ClosedDayQuotes, ClosedQuotePeriodDays, QuoteColumnGroup};
use crate::shared_data::{KrxQuoteCellSnapshot, MinuteBar, SharedData};

pub(crate) const CONFIRM_MARGIN_SECS: i64 = 10;
pub(crate) const MINUTE_STALE_LIMIT_SECS: i64 = 60;
pub(crate) const QUOTE_CELL_STALE_LIMIT_SECS: i64 = 120;
pub(crate) const CURRENT_CACHE_BUCKET_SECS: i64 = 5;
pub(crate) const CLOSED_IDLE_EVICT_SECS: i64 = 30 * 60;

pub const KRX_MINUTE_STEPS: [u16; 7] = [1, 3, 5, 10, 15, 30, 60];
pub(super) const KRX_OPEN_MINUTE: u16 = KRX_REGULAR_OPEN_MINUTE;
pub(super) const KRX_CONTINUOUS_END_MINUTE: u16 = KRX_REGULAR_CONTINUOUS_END_MINUTE;
pub(super) const KRX_CLOSE_MINUTE: u16 = KRX_REGULAR_CLOSE_MINUTE;
pub(super) const KRX_SESSION_END_MINUTE: u16 = 15 * 60 + 31;
const STALE_CHECK_START_SECS: u32 = 9 * 3600 + 60;
const QUOTE_STALE_CHECK_START_SECS: u32 = 9 * 3600 + 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CompactMinuteBar {
    pub minute: u16,
    pub open_won: u32,
    pub high_won: u32,
    pub low_won: u32,
    pub close_won: u32,
    pub volume: u64,
    pub value_won: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KrxStockMinutes {
    pub last_sec: u32,
    periods: [Vec<CompactMinuteBar>; 7],
}

impl KrxStockMinutes {
    pub fn of_minutes(minutes: &BTreeMap<u16, MinuteBar>) -> Option<KrxStockMinutes> {
        let mut bars_1m = Vec::new();
        let mut last_sec = 0_u32;
        for (&minute, bar) in minutes {
            if !is_krx_regular_minute(minute) {
                continue;
            }
            let volume = u64::try_from(bar.volume).unwrap_or(0);
            if volume == 0 {
                continue;
            }
            let value_won = u64::try_from(bar.value).unwrap_or(0);
            let open_won = won_u32(bar.open);
            let high_won = won_u32(bar.high);
            let low_won = won_u32(bar.low);
            let close_won = won_u32(bar.close);
            if open_won == 0 || high_won == 0 || low_won == 0 || close_won == 0 {
                continue;
            }
            last_sec = last_sec.max(bar.last_sec);
            bars_1m.push(CompactMinuteBar { minute, open_won, high_won, low_won, close_won, volume, value_won });
        }
        if bars_1m.is_empty() {
            return None;
        }
        let periods = std::array::from_fn(|idx| {
            if idx == 0 {
                bars_1m.clone()
            } else {
                aggregate_compact_minutes(&bars_1m, KRX_MINUTE_STEPS[idx])
            }
        });
        Some(KrxStockMinutes { last_sec, periods })
    }

    pub fn bars(&self, period_index: usize) -> &[CompactMinuteBar] {
        &self.periods[period_index]
    }
}

#[derive(Debug, Clone)]
pub struct KrxMinuteSnapshot {
    pub day: Option<KstDate>,
    pub generation: u64,
    pub latest_sec: Option<u32>,
    pub stocks: Arc<HashMap<StockCode, Arc<KrxStockMinutes>>>,
}

impl KrxMinuteSnapshot {
    pub fn bars(&self, code: &StockCode, period_index: usize) -> &[CompactMinuteBar] {
        self.stocks.get(code).map_or(&[], |stock| stock.bars(period_index))
    }

    pub fn has_stock(&self, code: &StockCode) -> bool {
        self.stocks.contains_key(code)
    }
}

fn won_u32(price: f64) -> u32 {
    if !price.is_finite() || price <= 0.0 {
        return 0;
    }
    price.round().clamp(1.0, u32::MAX as f64) as u32
}

pub fn aggregate_compact_minutes(bars_1m: &[CompactMinuteBar], step: u16) -> Vec<CompactMinuteBar> {
    let mut out: Vec<CompactMinuteBar> = Vec::with_capacity(bars_1m.len().div_ceil(usize::from(step)));
    for &bar in bars_1m {
        let bucket = bar.minute - bar.minute % step;
        match out.last_mut() {
            Some(last) if last.minute == bucket => {
                last.high_won = last.high_won.max(bar.high_won);
                last.low_won = last.low_won.min(bar.low_won);
                last.close_won = bar.close_won;
                last.volume = last.volume.saturating_add(bar.volume);
                last.value_won = last.value_won.saturating_add(bar.value_won);
            }
            _ => out.push(CompactMinuteBar { minute: bucket, ..bar }),
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct ClosedStockBars {
    pub code: StockCode,
    pub bar_starts: Vec<i64>,
    pub open_won: Vec<u32>,
    pub high_won: Vec<u32>,
    pub low_won: Vec<u32>,
    pub close_won: Vec<u32>,
    pub volume: Vec<u64>,
    pub value_won: Vec<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Default)]
pub struct ClosedEditionVersion {
    pub days: Vec<ClosedDayStamp>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct QuoteColumnNeeds {
    pub peaks: bool,
    pub totals: bool,
}

impl QuoteColumnNeeds {
    pub const fn any(self) -> bool {
        self.peaks || self.totals
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClosedPeakColumns {
    pub ask_price_won: Box<[u32]>,
    pub ask_qty: Box<[u32]>,
    pub bid_price_won: Box<[u32]>,
    pub bid_qty: Box<[u32]>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClosedTotalColumns {
    pub tot_ask: Box<[u32]>,
    pub tot_bid: Box<[u32]>,
}

#[derive(Debug, Clone, Default)]
pub struct ClosedQuoteBundle {
    pub version: ClosedEditionVersion,
    pub peaks: Option<Arc<ClosedPeakColumns>>,
    pub totals: Option<Arc<ClosedTotalColumns>>,
}

#[derive(Debug, Clone)]
struct QuoteColumnSlot<T> {
    version: ClosedEditionVersion,
    columns: Arc<T>,
}

#[derive(Debug)]
pub struct ClosedPeriodEdition {
    pub period: MinutePeriod,
    pub last_day: Option<KstDate>,
    pub version: ClosedEditionVersion,
    index: HashMap<StockCode, Range<usize>>,
    bar_starts: Vec<i64>,
    open_won: Vec<u32>,
    high_won: Vec<u32>,
    low_won: Vec<u32>,
    close_won: Vec<u32>,
    volume: Vec<u64>,
    value_won: Vec<u64>,
    peaks_slot: RwLock<Option<QuoteColumnSlot<ClosedPeakColumns>>>,
    totals_slot: RwLock<Option<QuoteColumnSlot<ClosedTotalColumns>>>,
    fold_cache: fold::MinuteFoldCache,
}

impl ClosedPeriodEdition {
    pub fn empty(period: MinutePeriod) -> ClosedPeriodEdition {
        ClosedPeriodEdition {
            period,
            last_day: None,
            version: ClosedEditionVersion::default(),
            index: HashMap::new(),
            bar_starts: Vec::new(),
            open_won: Vec::new(),
            high_won: Vec::new(),
            low_won: Vec::new(),
            close_won: Vec::new(),
            volume: Vec::new(),
            value_won: Vec::new(),
            peaks_slot: RwLock::new(None),
            totals_slot: RwLock::new(None),
            fold_cache: fold::MinuteFoldCache::default(),
        }
    }

    pub fn from_stocks(period: MinutePeriod, last_day: Option<KstDate>, stocks: impl IntoIterator<Item = ClosedStockBars>) -> ClosedPeriodEdition {
        let mut edition = ClosedPeriodEdition::empty(period);
        edition.last_day = last_day;
        for stock in stocks {
            let start = edition.bar_starts.len();
            let count = stock.bar_starts.len();
            if count == 0 {
                continue;
            }
            edition.bar_starts.extend_from_slice(&stock.bar_starts);
            edition.open_won.extend_from_slice(&stock.open_won);
            edition.high_won.extend_from_slice(&stock.high_won);
            edition.low_won.extend_from_slice(&stock.low_won);
            edition.close_won.extend_from_slice(&stock.close_won);
            edition.volume.extend_from_slice(&stock.volume);
            edition.value_won.extend_from_slice(&stock.value_won);
            edition.index.insert(stock.code, start..start + count);
        }
        if let Some(date) = last_day {
            edition.version = ClosedEditionVersion {
                days: vec![ClosedDayStamp {
                    date,
                    written_at: 0,
                    stock_count: u32::try_from(edition.index.len()).unwrap_or(u32::MAX),
                    bar_count: u32::try_from(edition.bar_starts.len()).unwrap_or(u32::MAX),
                }],
            };
        }
        edition
    }

    pub fn range(&self, code: &StockCode) -> Option<Range<usize>> {
        self.index.get(code).cloned()
    }

    pub fn has_stock(&self, code: &StockCode) -> bool {
        self.index.contains_key(code)
    }

    pub fn bar_starts(&self, range: Range<usize>) -> &[i64] {
        &self.bar_starts[range]
    }

    pub(crate) fn bar_start_at(&self, idx: usize) -> i64 {
        self.bar_starts[idx]
    }

    pub(crate) fn open_won_at(&self, idx: usize) -> u32 {
        self.open_won[idx]
    }

    pub(crate) fn high_won_at(&self, idx: usize) -> u32 {
        self.high_won[idx]
    }

    pub(crate) fn low_won_at(&self, idx: usize) -> u32 {
        self.low_won[idx]
    }

    pub(crate) fn close_won_at(&self, idx: usize) -> u32 {
        self.close_won[idx]
    }

    pub fn has_loaded_peaks(&self) -> bool {
        self.peaks_slot.read().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    pub fn has_loaded_totals(&self) -> bool {
        self.totals_slot.read().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    pub(crate) fn load_quote_columns(
        &self,
        provider: &dyn ClosedMinuteProvider,
        before_day: KstDate,
        needs: QuoteColumnNeeds,
    ) -> Result<ClosedQuoteBundle, String> {
        if !needs.any() {
            return Ok(ClosedQuoteBundle::default());
        }
        let observed = provider.closed_quote_version(self.period, before_day);
        let mut peaks = if needs.peaks {
            self.peaks_slot
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .filter(|slot| slot.version == observed)
                .map(|slot| slot.columns.clone())
        } else {
            None
        };
        let mut totals = if needs.totals {
            self.totals_slot
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .filter(|slot| slot.version == observed)
                .map(|slot| slot.columns.clone())
        } else {
            None
        };
        let fetch_peaks = needs.peaks && peaks.is_none();
        let fetch_totals = needs.totals && totals.is_none();
        if fetch_peaks || fetch_totals {
            let group = match (fetch_peaks, fetch_totals) {
                (true, true) => QuoteColumnGroup::All,
                (true, false) => QuoteColumnGroup::Peaks,
                (false, true) => QuoteColumnGroup::Totals,
                (false, false) => unreachable!(),
            };
            let loaded = provider.load_quote_columns(self.period, before_day, group)?;
            let (aligned_peaks, aligned_totals) = self.align_quote_days(&loaded.days, fetch_peaks, fetch_totals);
            if let Some(built) = aligned_peaks {
                let arc = Arc::new(built);
                *self.peaks_slot.write().unwrap_or_else(|e| e.into_inner()) = Some(QuoteColumnSlot {
                    version: observed.clone(),
                    columns: arc.clone(),
                });
                peaks = Some(arc);
            }
            if let Some(built) = aligned_totals {
                let arc = Arc::new(built);
                *self.totals_slot.write().unwrap_or_else(|e| e.into_inner()) = Some(QuoteColumnSlot {
                    version: observed.clone(),
                    columns: arc.clone(),
                });
                totals = Some(arc);
            }
        }
        Ok(ClosedQuoteBundle { version: observed, peaks, totals })
    }

    fn align_quote_days(
        &self,
        days: &[ClosedDayQuotes],
        want_peaks: bool,
        want_totals: bool,
    ) -> (Option<ClosedPeakColumns>, Option<ClosedTotalColumns>) {
        let len = self.bar_starts.len();
        let mut ask_price_won = want_peaks.then(|| vec![0u32; len]);
        let mut ask_qty = want_peaks.then(|| vec![0u32; len]);
        let mut bid_price_won = want_peaks.then(|| vec![0u32; len]);
        let mut bid_qty = want_peaks.then(|| vec![0u32; len]);
        let mut tot_ask = want_totals.then(|| vec![0u32; len]);
        let mut tot_bid = want_totals.then(|| vec![0u32; len]);

        for day in days {
            let midnight = today_midnight_unix(day.date);
            let next_midnight = midnight + 86_400;
            for (stock_idx, symbol) in day.symbols.iter().enumerate() {
                let Ok(code) = StockCode::parse(symbol) else {
                    continue;
                };
                let Some(ed_range) = self.index.get(&code) else {
                    continue;
                };
                let starts = &self.bar_starts[ed_range.clone()];
                let mut bi = starts.partition_point(|&s| s < midnight);
                let q_range = day.range(stock_idx);
                let mut qi = q_range.start;
                while bi < starts.len() && starts[bi] < next_midnight && qi < q_range.end {
                    let bar_ts = starts[bi];
                    let quote_ts = midnight + i64::from(day.minutes[qi]) * 60;
                    if bar_ts == quote_ts {
                        let abs = ed_range.start + bi;
                        if let Some(src) = &day.peaks
                            && let (Some(ap), Some(aq), Some(bp), Some(bq)) = (&mut ask_price_won, &mut ask_qty, &mut bid_price_won, &mut bid_qty)
                        {
                            ap[abs] = src.ask_price_won[qi];
                            aq[abs] = src.ask_qty[qi];
                            bp[abs] = src.bid_price_won[qi];
                            bq[abs] = src.bid_qty[qi];
                        }
                        if let Some(src) = &day.totals
                            && let (Some(ta), Some(tb)) = (&mut tot_ask, &mut tot_bid)
                        {
                            ta[abs] = src.tot_ask[qi];
                            tb[abs] = src.tot_bid[qi];
                        }
                        bi += 1;
                        qi += 1;
                    } else if bar_ts < quote_ts {
                        bi += 1;
                    } else {
                        qi += 1;
                    }
                }
            }
        }

        let peaks = match (ask_price_won, ask_qty, bid_price_won, bid_qty) {
            (Some(ap), Some(aq), Some(bp), Some(bq)) => Some(ClosedPeakColumns {
                ask_price_won: ap.into_boxed_slice(),
                ask_qty: aq.into_boxed_slice(),
                bid_price_won: bp.into_boxed_slice(),
                bid_qty: bq.into_boxed_slice(),
            }),
            _ => None,
        };
        let totals = match (tot_ask, tot_bid) {
            (Some(ta), Some(tb)) => Some(ClosedTotalColumns {
                tot_ask: ta.into_boxed_slice(),
                tot_bid: tb.into_boxed_slice(),
            }),
            _ => None,
        };
        (peaks, totals)
    }

    pub(crate) fn field_at(&self, idx: usize, field: BarField) -> u128 {
        match field {
            BarField::Open => u128::from(self.open_won[idx]) * 100,
            BarField::High => u128::from(self.high_won[idx]) * 100,
            BarField::Low => u128::from(self.low_won[idx]) * 100,
            BarField::Close => u128::from(self.close_won[idx]) * 100,
            BarField::Volume => u128::from(self.volume[idx]),
            BarField::TradedValue => u128::from(self.value_won[idx]),
        }
    }

    pub(in crate::screener) fn fold_cache(&self) -> &fold::MinuteFoldCache {
        &self.fold_cache
    }

    pub fn append_column(&self, field: BarField, range: Range<usize>, out: &mut Vec<u128>) {
        match field {
            BarField::Open => out.extend(self.open_won[range].iter().map(|&w| u128::from(w) * 100)),
            BarField::High => out.extend(self.high_won[range].iter().map(|&w| u128::from(w) * 100)),
            BarField::Low => out.extend(self.low_won[range].iter().map(|&w| u128::from(w) * 100)),
            BarField::Close => out.extend(self.close_won[range].iter().map(|&w| u128::from(w) * 100)),
            BarField::Volume => out.extend(self.volume[range].iter().map(|&v| u128::from(v))),
            BarField::TradedValue => out.extend(self.value_won[range].iter().map(|&v| u128::from(v))),
        }
    }

    pub fn latest_bar_start(&self) -> Option<i64> {
        self.index.values().filter_map(|r| self.bar_starts.get(r.end.saturating_sub(1)).copied()).max()
    }
}

pub trait ClosedMinuteProvider: Send + Sync {
    fn closed_version(&self, period: MinutePeriod, before_day: KstDate) -> ClosedEditionVersion;
    fn load_period(&self, period: MinutePeriod, before_day: KstDate) -> Result<ClosedPeriodEdition, String>;
    fn closed_quote_version(&self, _period: MinutePeriod, _before_day: KstDate) -> ClosedEditionVersion {
        ClosedEditionVersion::default()
    }
    fn load_quote_columns(
        &self,
        period: MinutePeriod,
        _before_day: KstDate,
        _group: QuoteColumnGroup,
    ) -> Result<ClosedQuotePeriodDays, String> {
        Ok(ClosedQuotePeriodDays {
            period: to_closed_period(period),
            days: Vec::new(),
            skipped_corrupt: 0,
        })
    }
}

fn to_closed_period(period: MinutePeriod) -> ClosedMinutePeriod {
    match period {
        MinutePeriod::M1 => ClosedMinutePeriod::M1,
        MinutePeriod::M3 => ClosedMinutePeriod::M3,
        MinutePeriod::M5 => ClosedMinutePeriod::M5,
        MinutePeriod::M10 => ClosedMinutePeriod::M10,
        MinutePeriod::M15 => ClosedMinutePeriod::M15,
        MinutePeriod::M30 => ClosedMinutePeriod::M30,
        MinutePeriod::M60 => ClosedMinutePeriod::M60,
    }
}

pub struct DiskClosedMinuteProvider {
    shared: Arc<SharedData>,
}

impl DiskClosedMinuteProvider {
    pub fn new(shared: Arc<SharedData>) -> Self {
        DiskClosedMinuteProvider { shared }
    }
}

fn edition_from_closed_days(period: MinutePeriod, loaded: ClosedPeriodDays) -> ClosedPeriodEdition {
    let last_day = loaded.days.last().map(|day| day.date);
    let version = ClosedEditionVersion {
        days: loaded
            .days
            .iter()
            .map(|day| ClosedDayStamp {
                date: day.date,
                written_at: day.written_at,
                stock_count: u32::try_from(day.symbols.len()).unwrap_or(u32::MAX),
                bar_count: u32::try_from(day.bar_count()).unwrap_or(u32::MAX),
            })
            .collect(),
    };
    let mut by_stock: HashMap<StockCode, ClosedStockBars> = HashMap::new();
    for day in loaded.days {
        let midnight_unix = KstTime::from_kst_civil(day.date, TimeOfDay::MIDNIGHT).unix();
        for (stock_idx, symbol) in day.symbols.iter().enumerate() {
            let Ok(code) = StockCode::parse(symbol) else {
                continue;
            };
            let range = day.range(stock_idx);
            let entry = by_stock.entry(code).or_insert_with(|| ClosedStockBars {
                code,
                bar_starts: Vec::with_capacity(range.len()),
                open_won: Vec::with_capacity(range.len()),
                high_won: Vec::with_capacity(range.len()),
                low_won: Vec::with_capacity(range.len()),
                close_won: Vec::with_capacity(range.len()),
                volume: Vec::with_capacity(range.len()),
                value_won: Vec::with_capacity(range.len()),
            });
            for idx in range {
                let minute = day.minutes[idx];
                if !is_krx_regular_minute(minute) {
                    continue;
                }
                entry.bar_starts.push(midnight_unix + i64::from(minute) * 60);
                entry.open_won.push(day.open[idx]);
                entry.high_won.push(day.high[idx]);
                entry.low_won.push(day.low[idx]);
                entry.close_won.push(day.close[idx]);
                entry.volume.push(day.volume.at(idx));
                entry.value_won.push(day.value[idx]);
            }
        }
    }
    let mut edition = ClosedPeriodEdition::from_stocks(period, last_day, by_stock.into_values());
    edition.version = version;
    edition
}

impl ClosedMinuteProvider for DiskClosedMinuteProvider {
    fn closed_version(&self, period: MinutePeriod, before_day: KstDate) -> ClosedEditionVersion {
        let Some(dir) = self.shared.dir() else {
            return ClosedEditionVersion::default();
        };
        let days = minute_closed::period_stamps_before(dir, to_closed_period(period), before_day).unwrap_or_default();
        ClosedEditionVersion { days }
    }

    fn load_period(&self, period: MinutePeriod, before_day: KstDate) -> Result<ClosedPeriodEdition, String> {
        let Some(dir) = self.shared.dir() else {
            return Ok(ClosedPeriodEdition::empty(period));
        };
        let loaded = minute_closed::read_period_before(dir, to_closed_period(period), before_day)
            .map_err(|e| format!("닫힌 날 분봉 판을 읽지 못했습니다: {e}"))?;
        Ok(edition_from_closed_days(period, loaded))
    }

    fn closed_quote_version(&self, period: MinutePeriod, before_day: KstDate) -> ClosedEditionVersion {
        let Some(dir) = self.shared.dir() else {
            return ClosedEditionVersion::default();
        };
        let days = quote_cell::quote_period_stamps_before(dir, to_closed_period(period), before_day).unwrap_or_default();
        ClosedEditionVersion { days }
    }

    fn load_quote_columns(
        &self,
        period: MinutePeriod,
        before_day: KstDate,
        group: QuoteColumnGroup,
    ) -> Result<ClosedQuotePeriodDays, String> {
        let closed_period = to_closed_period(period);
        let Some(dir) = self.shared.dir() else {
            return Ok(ClosedQuotePeriodDays { period: closed_period, days: Vec::new(), skipped_corrupt: 0 });
        };
        quote_cell::read_closed_quote_period_before(dir, closed_period, before_day, group)
            .map_err(|e| format!("닫힌 날 호가 셀 판을 읽지 못했습니다: {e}"))
    }
}

pub struct EmptyClosedProvider;

impl ClosedMinuteProvider for EmptyClosedProvider {
    fn closed_version(&self, _period: MinutePeriod, _before_day: KstDate) -> ClosedEditionVersion {
        ClosedEditionVersion::default()
    }

    fn load_period(&self, period: MinutePeriod, _before_day: KstDate) -> Result<ClosedPeriodEdition, String> {
        Ok(ClosedPeriodEdition::empty(period))
    }
}

#[derive(Default)]
pub struct MemoryClosedProvider {
    editions: HashMap<MinutePeriod, Arc<ClosedPeriodEdition>>,
    quotes: HashMap<MinutePeriod, Vec<ClosedDayQuotes>>,
}

impl MemoryClosedProvider {
    pub fn with_edition(mut self, edition: ClosedPeriodEdition) -> Self {
        self.editions.insert(edition.period, Arc::new(edition));
        self
    }

    pub fn with_quote_days(mut self, period: MinutePeriod, days: Vec<ClosedDayQuotes>) -> Self {
        self.quotes.insert(period, days);
        self
    }
}

impl ClosedMinuteProvider for MemoryClosedProvider {
    fn closed_version(&self, period: MinutePeriod, _before_day: KstDate) -> ClosedEditionVersion {
        self.editions.get(&period).map(|e| e.version.clone()).unwrap_or_default()
    }

    fn load_period(&self, period: MinutePeriod, _before_day: KstDate) -> Result<ClosedPeriodEdition, String> {
        let Some(existing) = self.editions.get(&period) else {
            return Ok(ClosedPeriodEdition::empty(period));
        };
        Ok(ClosedPeriodEdition {
            period: existing.period,
            last_day: existing.last_day,
            version: existing.version.clone(),
            index: existing.index.clone(),
            bar_starts: existing.bar_starts.clone(),
            open_won: existing.open_won.clone(),
            high_won: existing.high_won.clone(),
            low_won: existing.low_won.clone(),
            close_won: existing.close_won.clone(),
            volume: existing.volume.clone(),
            value_won: existing.value_won.clone(),
            peaks_slot: RwLock::new(None),
            totals_slot: RwLock::new(None),
            fold_cache: fold::MinuteFoldCache::default(),
        })
    }

    fn closed_quote_version(&self, period: MinutePeriod, before_day: KstDate) -> ClosedEditionVersion {
        let Some(days) = self.quotes.get(&period) else {
            return ClosedEditionVersion::default();
        };
        ClosedEditionVersion {
            days: days
                .iter()
                .filter(|day| day.date < before_day)
                .map(|day| ClosedDayStamp {
                    date: day.date,
                    written_at: day.written_at,
                    stock_count: u32::try_from(day.symbols.len()).unwrap_or(u32::MAX),
                    bar_count: u32::try_from(day.bar_count()).unwrap_or(u32::MAX),
                })
                .collect(),
        }
    }

    fn load_quote_columns(
        &self,
        period: MinutePeriod,
        before_day: KstDate,
        group: QuoteColumnGroup,
    ) -> Result<ClosedQuotePeriodDays, String> {
        let closed_period = to_closed_period(period);
        let days = self
            .quotes
            .get(&period)
            .map(|all| {
                all.iter()
                    .filter(|day| day.date < before_day)
                    .map(|day| ClosedDayQuotes {
                        date: day.date,
                        period: day.period,
                        column_mask: day.column_mask,
                        written_at: day.written_at,
                        symbols: day.symbols.clone(),
                        offsets: day.offsets.clone(),
                        minutes: day.minutes.clone(),
                        peaks: if matches!(group, QuoteColumnGroup::Peaks | QuoteColumnGroup::All) {
                            day.peaks.clone()
                        } else {
                            None
                        },
                        totals: if matches!(group, QuoteColumnGroup::Totals | QuoteColumnGroup::All) {
                            day.totals.clone()
                        } else {
                            None
                        },
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(ClosedQuotePeriodDays { period: closed_period, days, skipped_corrupt: 0 })
    }
}

struct CachedPeriod {
    before_day: KstDate,
    observed_version: ClosedEditionVersion,
    last_used_unix: i64,
    edition: Arc<ClosedPeriodEdition>,
}

struct CacheInner {
    provider: Arc<dyn ClosedMinuteProvider>,
    provider_generation: u64,
    slots: [Option<CachedPeriod>; 7],
}

pub(crate) struct MinuteEditionCache {
    inner: Mutex<CacheInner>,
}

impl Default for MinuteEditionCache {
    fn default() -> Self {
        MinuteEditionCache::new(Arc::new(EmptyClosedProvider))
    }
}

impl MinuteEditionCache {
    pub(crate) fn new(provider: Arc<dyn ClosedMinuteProvider>) -> Self {
        MinuteEditionCache {
            inner: Mutex::new(CacheInner {
                provider,
                provider_generation: 0,
                slots: std::array::from_fn(|_| None),
            }),
        }
    }

    pub(crate) fn set_provider(&self, provider: Arc<dyn ClosedMinuteProvider>) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.provider = provider;
        inner.provider_generation = inner.provider_generation.wrapping_add(1);
        inner.slots = std::array::from_fn(|_| None);
    }

    #[cfg(test)]
    pub(crate) fn get_or_load(&self, period: MinutePeriod, before_day: KstDate, now: KstTime) -> Result<Arc<ClosedPeriodEdition>, String> {
        self.get_or_load_with_quotes(period, before_day, now, QuoteColumnNeeds::default()).map(|(ed, _)| ed)
    }

    pub(crate) fn get_or_load_with_quotes(
        &self,
        period: MinutePeriod,
        before_day: KstDate,
        now: KstTime,
        quote_needs: QuoteColumnNeeds,
    ) -> Result<(Arc<ClosedPeriodEdition>, ClosedQuoteBundle), String> {
        let now_unix = now.unix();
        let idx = period.index();
        let (provider, generation) = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            for slot in &mut inner.slots {
                if let Some(entry) = slot
                    && now_unix - entry.last_used_unix >= CLOSED_IDLE_EVICT_SECS
                {
                    *slot = None;
                }
            }
            (inner.provider.clone(), inner.provider_generation)
        };
        let observed_version = provider.closed_version(period, before_day);
        let cached = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner.provider_generation == generation
                && let Some(entry) = &mut inner.slots[idx]
                && entry.before_day == before_day
                && entry.observed_version == observed_version
            {
                entry.last_used_unix = now_unix;
                Some(entry.edition.clone())
            } else {
                None
            }
        };
        let edition = match cached {
            Some(ed) => ed,
            None => {
                let loaded = Arc::new(provider.load_period(period, before_day)?);
                let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                if inner.provider_generation == generation {
                    inner.slots[idx] = Some(CachedPeriod {
                        before_day,
                        observed_version: loaded.version.clone(),
                        last_used_unix: now_unix,
                        edition: loaded.clone(),
                    });
                }
                loaded
            }
        };
        let quotes = edition.load_quote_columns(provider.as_ref(), before_day, quote_needs)?;
        Ok((edition, quotes))
    }

    #[cfg(test)]
    fn loaded_count(&self) -> usize {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).slots.iter().filter(|s| s.is_some()).count()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct ConfirmedPeriodKey {
    pub(crate) period: ScreenPeriod,
    pub(crate) bar_start: i64,
    pub(crate) confirmed: bool,
    pub(crate) closed_version: ClosedEditionVersion,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct QuoteCacheVersion {
    pub(crate) watermark_minute: Option<u16>,
    pub(crate) live_generation: Option<u64>,
    pub(crate) closed_versions: Vec<(ScreenPeriod, ClosedEditionVersion)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) enum MinuteCacheKey {
    Confirmed {
        periods: Vec<ConfirmedPeriodKey>,
        live_day: Option<KstDate>,
        live_generation: Option<u64>,
        quote_version: Option<QuoteCacheVersion>,
    },
    Current {
        time_bucket: i64,
        book_day: Option<KstDate>,
        live_generation: Option<u64>,
        closed_versions: Vec<(ScreenPeriod, ClosedEditionVersion)>,
        quote_version: Option<QuoteCacheVersion>,
    },
}

pub(crate) struct MinuteContext {
    pub(crate) session: MinuteSession,
    pub(crate) mode: MinuteBarMode,
    pub(crate) now: KstTime,
    pub(crate) today: KstDate,
    pub(crate) live: KrxMinuteSnapshot,
    pub(crate) closed: Vec<(MinutePeriod, Arc<ClosedPeriodEdition>)>,
    pub(crate) requires_quotes: bool,
    pub(crate) quote_live: Option<KrxQuoteCellSnapshot>,
    pub(crate) closed_quotes: Vec<(MinutePeriod, ClosedQuoteBundle)>,
    pub(crate) basis: ScreenerMinuteBasis,
}

impl MinuteContext {
    pub(crate) fn closed_for(&self, period: MinutePeriod) -> Option<&ClosedPeriodEdition> {
        self.closed.iter().find(|(p, _)| *p == period).map(|(_, e)| e.as_ref())
    }

    pub(crate) fn closed_quotes_for(&self, period: MinutePeriod) -> Option<&ClosedQuoteBundle> {
        self.closed_quotes.iter().find(|(p, _)| *p == period).map(|(_, q)| q)
    }

    pub(crate) fn quote_watermark_minute(&self) -> Option<u16> {
        let quote = self.quote_live.as_ref()?;
        (quote.day == Some(self.today)).then_some(quote.watermark_minute).flatten()
    }

    pub(crate) fn include_today_bars(&self) -> bool {
        !matches!(self.session, MinuteSession::PreOpen | MinuteSession::Holiday) && self.live.day == Some(self.today)
    }

    pub(crate) fn has_any_bars_for(&self, code: &StockCode) -> bool {
        (self.include_today_bars() && self.live.has_stock(code)) || self.closed.iter().any(|(_, e)| e.has_stock(code))
    }
}

pub(super) fn minute_session(now: KstTime, observation: Observation) -> MinuteSession {
    let today = now.kst_date();
    let tod = now.kst_time_of_day();
    let open = TimeOfDay::hms(9, 0, 0).expect("정규장 시작");
    let auction = TimeOfDay::hms(15, 20, 0).expect("종가 단일가 시작");
    let close = TimeOfDay::hms(15, 30, 0).expect("정규장 마감");
    if matches!(today.weekday(), Weekday::Sat | Weekday::Sun) {
        return MinuteSession::Holiday;
    }
    if matches!(observation, Observation::PreviousOnly(_) | Observation::Unresolved) {
        return if tod < open { MinuteSession::PreOpen } else { MinuteSession::Holiday };
    }
    if tod < open {
        MinuteSession::PreOpen
    } else if tod < auction {
        MinuteSession::Open
    } else if tod < close {
        MinuteSession::ClosingAuction
    } else {
        MinuteSession::Closed
    }
}

pub(crate) fn today_midnight_unix(day: KstDate) -> i64 {
    KstTime::from_kst_civil(day, TimeOfDay::MIDNIGHT).unix()
}

pub(crate) fn bucket_end_minute(start_minute: u16, period: MinutePeriod) -> u16 {
    (start_minute + period.step()).min(KRX_SESSION_END_MINUTE)
}

pub(crate) fn is_today_bar_confirmed(today: KstDate, start_minute: u16, period: MinutePeriod, now: KstTime) -> bool {
    let end_unix = today_midnight_unix(today) + i64::from(bucket_end_minute(start_minute, period)) * 60;
    end_unix + CONFIRM_MARGIN_SECS <= now.unix()
}

pub(crate) fn is_today_bar_confirmed_with_quotes(
    today: KstDate,
    start_minute: u16,
    period: MinutePeriod,
    now: KstTime,
    quote_watermark_minute: Option<u16>,
    requires_quotes: bool,
) -> bool {
    if !is_today_bar_confirmed(today, start_minute, period, now) {
        return false;
    }
    if !requires_quotes {
        return true;
    }
    quote_watermark_minute.is_some_and(|wm| wm >= bucket_end_minute(start_minute, period))
}

pub(crate) fn check_quote_cell_freshness(
    session: MinuteSession,
    today: KstDate,
    live: &KrxQuoteCellSnapshot,
    now: KstTime,
) -> Result<(), ApiFailure> {
    if session != MinuteSession::Open {
        return Ok(());
    }
    let now_sec = now.kst_time_of_day().secs();
    if now_sec < QUOTE_STALE_CHECK_START_SECS {
        return Ok(());
    }
    let watermark = (live.day == Some(today)).then_some(live.watermark_minute).flatten();
    let Some(wm) = watermark else {
        return Err(ApiFailure::screener_not_ready(
            ApiErrorReason::StaleData,
            "호가 요약 수집 자료가 아직 들어오지 않았습니다. 수집 데몬이 실행 중인지 확인하세요",
        ));
    };
    let watermark_sec = u32::from(wm) * 60;
    let age = i64::from(now_sec) - i64::from(watermark_sec);
    if age > QUOTE_CELL_STALE_LIMIT_SECS {
        return Err(ApiFailure::screener_not_ready(
            ApiErrorReason::StaleData,
            format!("호가 요약 수집이 멈춘 것 같습니다. 마지막 호가 요약이 {age}초 전이라 한도 {QUOTE_CELL_STALE_LIMIT_SECS}초를 넘었습니다. 수집 데몬을 확인하세요"),
        ));
    }
    Ok(())
}

pub(crate) fn check_minute_freshness(session: MinuteSession, today: KstDate, live: &KrxMinuteSnapshot, now: KstTime) -> Result<(), ApiFailure> {
    if session != MinuteSession::Open {
        return Ok(());
    }
    let now_sec = now.kst_time_of_day().secs();
    if now_sec < STALE_CHECK_START_SECS {
        return Ok(());
    }
    let latest_sec = (live.day == Some(today)).then_some(live.latest_sec).flatten();
    let Some(last_sec) = latest_sec else {
        return Err(ApiFailure::screener_not_ready(
            ApiErrorReason::StaleData,
            "분봉 수집 자료가 아직 들어오지 않았습니다. 수집 데몬이 실행 중인지 확인하세요",
        ));
    };
    let age = i64::from(now_sec) - i64::from(last_sec);
    if age > MINUTE_STALE_LIMIT_SECS {
        return Err(ApiFailure::screener_not_ready(
            ApiErrorReason::StaleData,
            format!("분봉 수집이 멈춘 것 같습니다. 마지막 체결이 {age}초 전이라 한도 {MINUTE_STALE_LIMIT_SECS}초를 넘었습니다. 수집 데몬을 확인하세요"),
        ));
    }
    Ok(())
}

fn closing_bucket_minute(period: MinutePeriod) -> u16 {
    KRX_CLOSE_MINUTE - KRX_CLOSE_MINUTE % period.step()
}

fn theoretical_prev_bar_start(previous_day: KstDate, period: MinutePeriod) -> i64 {
    today_midnight_unix(previous_day) + i64::from(closing_bucket_minute(period)) * 60
}

fn latest_confirmed_today_minute(
    today: KstDate,
    period: MinutePeriod,
    now: KstTime,
    quote_watermark_minute: Option<u16>,
    requires_quotes: bool,
) -> Option<u16> {
    let step = period.step();
    let closing = closing_bucket_minute(period);
    if is_today_bar_confirmed_with_quotes(today, closing, period, now, quote_watermark_minute, requires_quotes) {
        return Some(closing);
    }
    let mut candidate = KRX_CONTINUOUS_END_MINUTE - KRX_CONTINUOUS_END_MINUTE % step;
    loop {
        if is_today_bar_confirmed_with_quotes(today, candidate, period, now, quote_watermark_minute, requires_quotes) {
            return Some(candidate);
        }
        if candidate < KRX_OPEN_MINUTE + step {
            return None;
        }
        candidate -= step;
    }
}

pub(super) fn has_bar_waiting_for_quote_watermark(ctx: &MinuteContext) -> bool {
    if !ctx.requires_quotes || ctx.mode != MinuteBarMode::Confirmed {
        return false;
    }
    if matches!(ctx.session, MinuteSession::PreOpen | MinuteSession::Holiday) {
        return false;
    }
    let wm = ctx.quote_watermark_minute();
    for item in &ctx.basis.periods {
        let Some(period) = MinutePeriod::of(item.period) else {
            continue;
        };
        let Some(time_confirmed) = latest_confirmed_today_minute(ctx.today, period, ctx.now, None, false) else {
            continue;
        };
        let end = bucket_end_minute(time_confirmed, period);
        if wm.is_none_or(|w| w < end) {
            return true;
        }
    }
    false
}

fn latest_regular_minute_at_or_before(now_min: u16, period: MinutePeriod) -> u16 {
    let step = period.step();
    let closing = closing_bucket_minute(period);
    if now_min >= closing {
        return closing;
    }
    let clamped = now_min.clamp(KRX_OPEN_MINUTE, KRX_CONTINUOUS_END_MINUTE);
    clamped - clamped % step
}

#[derive(Debug, Clone, Copy)]
pub(super) struct MinuteBasisInput {
    pub(super) mode: MinuteBarMode,
    pub(super) session: MinuteSession,
    pub(super) today: KstDate,
    pub(super) previous_day: Option<KstDate>,
    pub(super) now: KstTime,
}

fn period_basis(
    period: MinutePeriod,
    input: MinuteBasisInput,
    closed: &ClosedPeriodEdition,
    live: &KrxMinuteSnapshot,
    quote_watermark_minute: Option<u16>,
    requires_quotes: bool,
) -> MinutePeriodBasis {
    let MinuteBasisInput { mode, session, today, previous_day, now } = input;
    let include_today = !matches!(session, MinuteSession::PreOpen | MinuteSession::Holiday) && live.day == Some(today);
    if include_today {
        let midnight = today_midnight_unix(today);
        let mut best: Option<(u16, bool)> = None;
        let step_idx = period.index();
        for stock in live.stocks.values() {
            for bar in stock.bars(step_idx).iter().rev() {
                let confirmed = is_today_bar_confirmed_with_quotes(today, bar.minute, period, now, quote_watermark_minute, requires_quotes);
                if mode == MinuteBarMode::Confirmed && !confirmed {
                    continue;
                }
                if best.is_none_or(|(prev_min, _)| bar.minute > prev_min) {
                    best = Some((bar.minute, confirmed));
                }
                break;
            }
        }
        if let Some((minute, confirmed)) = best {
            return MinutePeriodBasis {
                period: period.screen_period(),
                bar_start: UnixSeconds(midnight + i64::from(minute) * 60),
                confirmed,
            };
        }
    }
    if let Some(last_closed) = closed.latest_bar_start() {
        return MinutePeriodBasis {
            period: period.screen_period(),
            bar_start: UnixSeconds(last_closed),
            confirmed: true,
        };
    }
    if matches!(session, MinuteSession::PreOpen | MinuteSession::Holiday) {
        return MinutePeriodBasis {
            period: period.screen_period(),
            bar_start: UnixSeconds(theoretical_prev_bar_start(previous_day.unwrap_or(today), period)),
            confirmed: true,
        };
    }
    if mode == MinuteBarMode::Confirmed {
        if let Some(confirmed_min) = latest_confirmed_today_minute(today, period, now, quote_watermark_minute, requires_quotes) {
            return MinutePeriodBasis {
                period: period.screen_period(),
                bar_start: UnixSeconds(today_midnight_unix(today) + i64::from(confirmed_min) * 60),
                confirmed: true,
            };
        }
        if let Some(prev) = previous_day {
            return MinutePeriodBasis {
                period: period.screen_period(),
                bar_start: UnixSeconds(theoretical_prev_bar_start(prev, period)),
                confirmed: true,
            };
        }
        return MinutePeriodBasis {
            period: period.screen_period(),
            bar_start: UnixSeconds(today_midnight_unix(today) + i64::from(KRX_OPEN_MINUTE) * 60),
            confirmed: false,
        };
    }
    let now_min = (now.kst_time_of_day().secs() / 60) as u16;
    let start_min = latest_regular_minute_at_or_before(now_min, period);
    let confirmed = is_today_bar_confirmed_with_quotes(today, start_min, period, now, quote_watermark_minute, requires_quotes);
    MinutePeriodBasis {
        period: period.screen_period(),
        bar_start: UnixSeconds(today_midnight_unix(today) + i64::from(start_min) * 60),
        confirmed,
    }
}

pub(super) fn build_minute_context(
    periods: &[MinutePeriod],
    input: MinuteBasisInput,
    live: KrxMinuteSnapshot,
    closed: Vec<(MinutePeriod, Arc<ClosedPeriodEdition>)>,
    quote_live: Option<KrxQuoteCellSnapshot>,
    closed_quotes: Vec<(MinutePeriod, ClosedQuoteBundle)>,
) -> (MinuteContext, MinuteCacheKey) {
    let requires_quotes = quote_live.is_some();
    let include_today = !matches!(input.session, MinuteSession::PreOpen | MinuteSession::Holiday) && live.day == Some(input.today);
    let quote_watermark_minute = quote_live
        .as_ref()
        .filter(|q| q.day == Some(input.today))
        .and_then(|q| q.watermark_minute);
    let mut period_bases = Vec::with_capacity(periods.len());
    let mut closed_versions = Vec::with_capacity(periods.len());
    let mut quote_closed_versions = Vec::new();
    for &period in periods {
        let closed_ed = closed.iter().find(|(p, _)| *p == period).map(|(_, e)| e.as_ref());
        let empty;
        let ed = match closed_ed {
            Some(e) => e,
            None => {
                empty = ClosedPeriodEdition::empty(period);
                &empty
            }
        };
        period_bases.push(period_basis(period, input, ed, &live, quote_watermark_minute, requires_quotes));
        closed_versions.push((period.screen_period(), ed.version.clone()));
        if requires_quotes {
            let qv = closed_quotes
                .iter()
                .find(|(p, _)| *p == period)
                .map(|(_, q)| q.version.clone())
                .unwrap_or_default();
            quote_closed_versions.push((period.screen_period(), qv));
        }
    }
    let live_generation = include_today.then_some(live.generation);
    let quote_version = if requires_quotes {
        let live_quote_gen = match input.mode {
            MinuteBarMode::Confirmed => include_today
                .then(|| quote_live.as_ref().filter(|q| q.day == Some(input.today)).map(|q| q.finished_generation))
                .flatten(),
            MinuteBarMode::Current => quote_live.as_ref().filter(|q| q.day == Some(input.today)).map(|q| q.generation),
        };
        Some(QuoteCacheVersion {
            watermark_minute: include_today.then_some(quote_watermark_minute).flatten(),
            live_generation: live_quote_gen,
            closed_versions: quote_closed_versions,
        })
    } else {
        None
    };
    let cache_key = match input.mode {
        MinuteBarMode::Confirmed => MinuteCacheKey::Confirmed {
            periods: period_bases
                .iter()
                .zip(closed_versions)
                .map(|(basis, (_, closed_version))| ConfirmedPeriodKey {
                    period: basis.period,
                    bar_start: basis.bar_start.0,
                    confirmed: basis.confirmed,
                    closed_version,
                })
                .collect(),
            live_day: include_today.then_some(input.today),
            live_generation,
            quote_version,
        },
        MinuteBarMode::Current => MinuteCacheKey::Current {
            time_bucket: input.now.unix() / CURRENT_CACHE_BUCKET_SECS,
            book_day: live.day,
            live_generation,
            closed_versions,
            quote_version,
        },
    };
    let quote_watermark = if requires_quotes && include_today {
        quote_watermark_minute
            .filter(|&wm| wm > KRX_OPEN_MINUTE)
            .map(|wm| UnixSeconds(today_midnight_unix(input.today) + i64::from(wm.saturating_sub(1)) * 60))
    } else {
        None
    };
    let ctx = MinuteContext {
        session: input.session,
        mode: input.mode,
        now: input.now,
        today: input.today,
        live,
        closed,
        requires_quotes,
        quote_live,
        closed_quotes,
        basis: ScreenerMinuteBasis { session: input.session, periods: period_bases, quote_watermark },
    };
    (ctx, cache_key)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::shared_data::{MinuteBar, MinuteBook, MinuteInstrument, MinuteVenue};

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn time(d: KstDate, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(d, TimeOfDay::hms(h, m, s).unwrap())
    }

    fn sample_bar(symbol: &str, minute: u16, close: f64, volume: i64, last_sec: u32) -> MinuteBar {
        MinuteBar {
            symbol: symbol.to_owned(),
            instrument: MinuteInstrument::Stock,
            venue: Some(MinuteVenue::Krx),
            minute,
            open: close,
            high: close,
            low: close,
            close,
            volume,
            value: (close as i64) * volume,
            trades: 1,
            first_sec: u32::from(minute) * 60,
            last_sec,
        }
    }

    #[test]
    fn session_classification_covers_every_krx_window() {
        let wed = day(2026, 12, 2);
        let thu = day(2026, 12, 3);
        let sat = day(2026, 12, 5);
        assert_eq!(minute_session(time(thu, 8, 40, 0), Observation::Current), MinuteSession::PreOpen);
        assert_eq!(minute_session(time(thu, 8, 40, 0), Observation::PreviousOnly(wed)), MinuteSession::PreOpen);
        assert_eq!(minute_session(time(thu, 9, 0, 0), Observation::Current), MinuteSession::Open);
        assert_eq!(minute_session(time(thu, 15, 19, 59), Observation::Current), MinuteSession::Open);
        assert_eq!(minute_session(time(thu, 15, 20, 0), Observation::Current), MinuteSession::ClosingAuction);
        assert_eq!(minute_session(time(thu, 15, 29, 59), Observation::Current), MinuteSession::ClosingAuction);
        assert_eq!(minute_session(time(thu, 15, 30, 0), Observation::Current), MinuteSession::Closed);
        assert_eq!(minute_session(time(sat, 11, 0, 0), Observation::PreviousOnly(day(2026, 12, 4))), MinuteSession::Holiday);
        assert_eq!(minute_session(time(thu, 11, 0, 0), Observation::PreviousOnly(wed)), MinuteSession::Holiday);
        assert_eq!(minute_session(time(thu, 8, 40, 0), Observation::Unresolved), MinuteSession::PreOpen);
        assert_eq!(minute_session(time(thu, 11, 0, 0), Observation::Unresolved), MinuteSession::Holiday);
        assert_eq!(minute_session(time(thu, 15, 35, 0), Observation::Unresolved), MinuteSession::Holiday);
    }

    #[test]
    fn confirm_boundary_uses_ten_second_margin_and_caps_at_1531() {
        let today = day(2026, 12, 3);
        assert!(!is_today_bar_confirmed(today, 10 * 60, MinutePeriod::M5, time(today, 10, 5, 9)));
        assert!(is_today_bar_confirmed(today, 10 * 60, MinutePeriod::M5, time(today, 10, 5, 10)));
        assert!(!is_today_bar_confirmed(today, 15 * 60, MinutePeriod::M60, time(today, 15, 31, 9)));
        assert!(is_today_bar_confirmed(today, 15 * 60, MinutePeriod::M60, time(today, 15, 31, 10)));
    }

    #[test]
    fn freshness_rejects_stale_in_open_session_but_allows_closing_auction() {
        let today = day(2026, 12, 3);
        let book = MinuteBook::new();
        let code = StockCode::parse("005930").unwrap();
        let mut mins = BTreeMap::new();
        mins.insert(10 * 60, sample_bar("005930", 10 * 60, 70_000.0, 100, 10 * 3600 + 20));
        book.publish_krx_bars(today, [(code, mins)]);
        let snap = book.krx_snapshot();

        assert!(check_minute_freshness(MinuteSession::Open, today, &snap, time(today, 10, 1, 20)).is_ok());
        let stale = check_minute_freshness(MinuteSession::Open, today, &snap, time(today, 10, 1, 21)).unwrap_err();
        assert_eq!(stale.into_body().reason, Some(ApiErrorReason::StaleData));
        assert!(check_minute_freshness(MinuteSession::ClosingAuction, today, &snap, time(today, 15, 25, 0)).is_ok());
        assert!(check_minute_freshness(MinuteSession::Closed, today, &snap, time(today, 16, 0, 0)).is_ok());
    }

    #[test]
    fn idle_closed_editions_are_evicted_after_thirty_minutes() {
        let today = day(2026, 12, 3);
        let cache = MinuteEditionCache::new(Arc::new(EmptyClosedProvider));
        cache.get_or_load(MinutePeriod::M5, today, time(today, 10, 0, 0)).unwrap();
        assert_eq!(cache.loaded_count(), 1);
        cache.get_or_load(MinutePeriod::M15, today, time(today, 10, 31, 0)).unwrap();
        assert_eq!(cache.loaded_count(), 1);
    }

    #[test]
    fn disk_closed_provider_reads_and_stitches_closed_day_files_before_today() {
        let tmp = tempfile::tempdir().unwrap();
        let d1 = day(2026, 12, 1);
        let d2 = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        for (date, close) in [(d1, 60_000.0), (d2, 62_000.0), (today, 99_000.0)] {
            let mut per_stock = BTreeMap::new();
            let mut bars = BTreeMap::new();
            bars.insert(9 * 60, sample_bar("005930", 9 * 60, close, 100, 9 * 3600 + 30));
            bars.insert(9 * 60 + 4, sample_bar("005930", 9 * 60 + 4, close + 500.0, 200, 9 * 3600 + 270));
            per_stock.insert("005930".to_owned(), bars);
            let aggregated = minute_closed::aggregate_day(date, ClosedMinutePeriod::M5, &per_stock, 1_700_000_000);
            let path = minute_closed::closed_period_path(tmp.path(), &date.yyyymmdd(), ClosedMinutePeriod::M5);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, minute_closed::encode_day(&aggregated)).unwrap();
        }
        let corrupt = minute_closed::closed_period_path(tmp.path(), "20261130", ClosedMinutePeriod::M5);
        std::fs::create_dir_all(corrupt.parent().unwrap()).unwrap();
        std::fs::write(corrupt, b"corrupt-bytes").unwrap();

        let shared = SharedData::new();
        shared.enable(tmp.path().to_path_buf());
        let provider = DiskClosedMinuteProvider::new(shared);
        assert_eq!(provider.closed_version(MinutePeriod::M5, today).days.last().map(|d| d.date), Some(d2));
        let edition = provider.load_period(MinutePeriod::M5, today).unwrap();
        assert_eq!(edition.last_day, Some(d2));
        let range = edition.range(&code).unwrap();
        assert_eq!(range.len(), 2);
        let starts = edition.bar_starts(range.clone());
        assert_eq!(starts[0], KstTime::from_kst_civil(d1, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
        assert_eq!(starts[1], KstTime::from_kst_civil(d2, TimeOfDay::hms(9, 0, 0).unwrap()).unix());
        let mut closes = Vec::new();
        edition.append_column(BarField::Close, range, &mut closes);
        assert_eq!(closes, vec![60_500 * 100, 62_500 * 100]);
    }

    #[test]
    fn first_bar_confirm_margin_does_not_mark_unconfirmed_bar_confirmed_or_collide_cache_keys() {
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let book = MinuteBook::new();
        let mut mins = BTreeMap::new();
        mins.insert(9 * 60, sample_bar("005930", 9 * 60, 70_000.0, 100, 9 * 3600 + 290));
        book.publish_krx_bars(today, [(code, mins)]);
        let live = book.krx_snapshot();

        for (period, before_confirm, after_confirm) in [
            (MinutePeriod::M5, time(today, 9, 5, 5), time(today, 9, 5, 12)),
            (MinutePeriod::M60, time(today, 10, 0, 5), time(today, 10, 0, 12)),
        ] {
            let empty_closed = vec![(period, Arc::new(ClosedPeriodEdition::empty(period)))];
            let (before_ctx, before_key) = build_minute_context(
                &[period],
                MinuteBasisInput { mode: MinuteBarMode::Confirmed, session: MinuteSession::Open, today, previous_day: Some(prev), now: before_confirm },
                live.clone(),
                empty_closed.clone(),
                None,
                Vec::new(),
            );
            let (after_ctx, after_key) = build_minute_context(
                &[period],
                MinuteBasisInput { mode: MinuteBarMode::Confirmed, session: MinuteSession::Open, today, previous_day: Some(prev), now: after_confirm },
                live.clone(),
                empty_closed,
                None,
                Vec::new(),
            );
            assert_eq!(before_ctx.basis.periods[0].bar_start.0, theoretical_prev_bar_start(prev, period));
            assert_eq!(after_ctx.basis.periods[0].bar_start.0, today_midnight_unix(today) + i64::from(KRX_OPEN_MINUTE) * 60);
            assert!(after_ctx.basis.periods[0].confirmed);
            assert_ne!(before_key, after_key);
        }
    }

    #[test]
    fn minute_edition_cache_reloads_when_same_date_file_is_resealed() {
        let tmp = tempfile::tempdir().unwrap();
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();
        let write_closed = |close: f64, written_at: i64| {
            let mut per_stock = BTreeMap::new();
            let mut bars = BTreeMap::new();
            bars.insert(15 * 60 + 30, sample_bar("005930", 15 * 60 + 30, close, 100, 15 * 3600 + 30 * 60 + 5));
            per_stock.insert("005930".to_owned(), bars);
            let agg = minute_closed::aggregate_day(prev, ClosedMinutePeriod::M5, &per_stock, written_at);
            let path = minute_closed::closed_period_path(tmp.path(), &prev.yyyymmdd(), ClosedMinutePeriod::M5);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, minute_closed::encode_day(&agg)).unwrap();
        };

        write_closed(60_000.0, 1_700_000_001);
        let shared = SharedData::new();
        shared.enable(tmp.path().to_path_buf());
        let cache = MinuteEditionCache::new(Arc::new(DiskClosedMinuteProvider::new(shared)));

        let first = cache.get_or_load(MinutePeriod::M5, today, time(today, 9, 10, 0)).unwrap();
        let mut first_close = Vec::new();
        first.append_column(BarField::Close, first.range(&code).unwrap(), &mut first_close);
        assert_eq!(first_close, vec![60_000 * 100]);

        write_closed(65_000.0, 1_700_000_099);
        let second = cache.get_or_load(MinutePeriod::M5, today, time(today, 9, 11, 0)).unwrap();
        let mut second_close = Vec::new();
        second.append_column(BarField::Close, second.range(&code).unwrap(), &mut second_close);
        assert_eq!(second_close, vec![65_000 * 100]);
        assert_ne!(first.version, second.version);
    }

    #[test]
    fn lazy_quote_column_loading_only_reads_requested_column_groups() {
        let tmp = tempfile::tempdir().unwrap();
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let code = StockCode::parse("005930").unwrap();

        let mut per_stock = BTreeMap::new();
        let mut bars = BTreeMap::new();
        bars.insert(9 * 60, sample_bar("005930", 9 * 60, 70_000.0, 100, 9 * 3600 + 30));
        bars.insert(9 * 60 + 5, sample_bar("005930", 9 * 60 + 5, 71_000.0, 200, 9 * 3600 + 330));
        per_stock.insert("005930".to_owned(), bars);
        let agg = minute_closed::aggregate_day(prev, ClosedMinutePeriod::M5, &per_stock, 1_700_000_010);
        let bar_path = minute_closed::closed_period_path(tmp.path(), &prev.yyyymmdd(), ClosedMinutePeriod::M5);
        std::fs::create_dir_all(bar_path.parent().unwrap()).unwrap();
        std::fs::write(bar_path, minute_closed::encode_day(&agg)).unwrap();

        let mut quote_per_stock = BTreeMap::new();
        let mut qcells = BTreeMap::new();
        qcells.insert(
            9 * 60,
            crate::shared_data::QuoteCell {
                ask_price_won: 70_500,
                ask_qty: 2_000,
                bid_price_won: 69_900,
                bid_qty: 1_500,
                tot_ask: 10_000,
                tot_bid: 25_000,
            },
        );
        qcells.insert(
            9 * 60 + 5,
            crate::shared_data::QuoteCell {
                ask_price_won: 71_200,
                ask_qty: 3_000,
                bid_price_won: 70_800,
                bid_qty: 1_800,
                tot_ask: 30_000,
                tot_bid: 12_000,
            },
        );
        quote_per_stock.insert("005930".to_owned(), qcells);
        let qagg = crate::shared_data::aggregate_quote_day(prev, ClosedMinutePeriod::M5, &quote_per_stock, 1_700_000_010);
        let qpath = crate::shared_data::closed_quote_path(tmp.path(), &prev.yyyymmdd(), ClosedMinutePeriod::M5);
        std::fs::create_dir_all(qpath.parent().unwrap()).unwrap();
        std::fs::write(qpath, crate::shared_data::encode_quote_day(&qagg)).unwrap();

        let shared = SharedData::new();
        shared.enable(tmp.path().to_path_buf());
        let cache = MinuteEditionCache::new(Arc::new(DiskClosedMinuteProvider::new(shared)));

        let (ed, empty_bundle) = cache.get_or_load_with_quotes(MinutePeriod::M5, today, time(today, 9, 10, 0), QuoteColumnNeeds::default()).unwrap();
        assert!(!ed.has_loaded_peaks());
        assert!(!ed.has_loaded_totals());
        assert!(empty_bundle.peaks.is_none());
        assert!(empty_bundle.totals.is_none());

        let (ed_peaks, peaks_bundle) = cache
            .get_or_load_with_quotes(MinutePeriod::M5, today, time(today, 9, 10, 1), QuoteColumnNeeds { peaks: true, totals: false })
            .unwrap();
        assert!(Arc::ptr_eq(&ed, &ed_peaks));
        assert!(ed_peaks.has_loaded_peaks());
        assert!(!ed_peaks.has_loaded_totals());
        let range = ed_peaks.range(&code).unwrap();
        let peaks = peaks_bundle.peaks.as_ref().unwrap();
        assert_eq!((peaks.ask_price_won[range.start], peaks.ask_qty[range.start]), (70_500, 2_000));
        assert_eq!((peaks.bid_price_won[range.start + 1], peaks.bid_qty[range.start + 1]), (70_800, 1_800));
        assert!(peaks_bundle.totals.is_none());

        let (ed_totals, totals_bundle) = cache
            .get_or_load_with_quotes(MinutePeriod::M5, today, time(today, 9, 10, 2), QuoteColumnNeeds { peaks: false, totals: true })
            .unwrap();
        assert!(ed_totals.has_loaded_peaks());
        assert!(ed_totals.has_loaded_totals());
        assert!(totals_bundle.peaks.is_none());
        let totals = totals_bundle.totals.as_ref().unwrap();
        assert_eq!((totals.tot_ask[range.start], totals.tot_bid[range.start]), (10_000, 25_000));
        assert_eq!((totals.tot_ask[range.start + 1], totals.tot_bid[range.start + 1]), (30_000, 12_000));
    }

    #[test]
    fn quote_cell_freshness_enforces_120s_limit_only_during_open_session() {
        let today = day(2026, 12, 3);
        let fresh_snap = KrxQuoteCellSnapshot {
            day: Some(today),
            generation: 1,
            finished_generation: 1,
            watermark_minute: Some(10 * 60),
            latest_sec: Some(10 * 3600 + 20),
            stocks: Arc::new(HashMap::new()),
        };
        assert!(check_quote_cell_freshness(MinuteSession::Open, today, &fresh_snap, time(today, 10, 2, 0)).is_ok());
        let stale = check_quote_cell_freshness(MinuteSession::Open, today, &fresh_snap, time(today, 10, 2, 1)).unwrap_err();
        assert_eq!(stale.into_body().reason, Some(ApiErrorReason::StaleData));
        assert!(check_quote_cell_freshness(MinuteSession::ClosingAuction, today, &fresh_snap, time(today, 15, 25, 0)).is_ok());
        assert!(check_quote_cell_freshness(MinuteSession::Closed, today, &fresh_snap, time(today, 16, 0, 0)).is_ok());

        let empty_snap = KrxQuoteCellSnapshot {
            day: Some(today),
            generation: 1,
            finished_generation: 0,
            watermark_minute: None,
            latest_sec: None,
            stocks: Arc::new(HashMap::new()),
        };
        let missing = check_quote_cell_freshness(MinuteSession::Open, today, &empty_snap, time(today, 10, 2, 20)).unwrap_err();
        assert_eq!(missing.into_body().reason, Some(ApiErrorReason::StaleData));
    }

    #[test]
    fn quote_watermark_gates_confirmed_bars_and_leaves_non_quote_cache_keys_untouched() {
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let now = time(today, 10, 5, 15);
        assert!(is_today_bar_confirmed_with_quotes(today, 10 * 60, MinutePeriod::M5, now, Some(10 * 60 + 4), false));
        assert!(!is_today_bar_confirmed_with_quotes(today, 10 * 60, MinutePeriod::M5, now, Some(10 * 60 + 4), true));
        assert!(is_today_bar_confirmed_with_quotes(today, 10 * 60, MinutePeriod::M5, now, Some(10 * 60 + 5), true));

        let book = MinuteBook::new();
        let code = StockCode::parse("005930").unwrap();
        let mut mins = BTreeMap::new();
        mins.insert(10 * 60, sample_bar("005930", 10 * 60, 70_000.0, 100, 10 * 3600 + 290));
        book.publish_krx_bars(today, [(code, mins)]);
        let live = book.krx_snapshot();
        let empty_closed = vec![(MinutePeriod::M5, Arc::new(ClosedPeriodEdition::empty(MinutePeriod::M5)))];

        let (no_quote_ctx, no_quote_key) = build_minute_context(
            &[MinutePeriod::M5],
            MinuteBasisInput { mode: MinuteBarMode::Confirmed, session: MinuteSession::Open, today, previous_day: Some(prev), now },
            live.clone(),
            empty_closed.clone(),
            None,
            Vec::new(),
        );
        assert_eq!(no_quote_ctx.basis.quote_watermark, None);
        assert_eq!(no_quote_ctx.basis.periods[0].bar_start.0, today_midnight_unix(today) + 10 * 3600);
        assert!(!has_bar_waiting_for_quote_watermark(&no_quote_ctx));
        match no_quote_key {
            MinuteCacheKey::Confirmed { quote_version, .. } => assert!(quote_version.is_none()),
            MinuteCacheKey::Current { .. } => panic!("expected confirmed key"),
        }

        let lagging_quote = KrxQuoteCellSnapshot {
            day: Some(today),
            generation: 1,
            finished_generation: 1,
            watermark_minute: Some(10 * 60 + 4),
            latest_sec: Some(10 * 3600 + 240),
            stocks: Arc::new(HashMap::new()),
        };
        let (lag_ctx, lag_key) = build_minute_context(
            &[MinutePeriod::M5],
            MinuteBasisInput { mode: MinuteBarMode::Confirmed, session: MinuteSession::Open, today, previous_day: Some(prev), now },
            live.clone(),
            empty_closed.clone(),
            Some(lagging_quote),
            Vec::new(),
        );
        assert_eq!(lag_ctx.basis.quote_watermark, Some(UnixSeconds(today_midnight_unix(today) + (10 * 60 + 3) * 60)));
        assert_eq!(lag_ctx.basis.periods[0].bar_start.0, today_midnight_unix(today) + (9 * 60 + 55) * 60);
        assert!(has_bar_waiting_for_quote_watermark(&lag_ctx));

        let ready_quote = KrxQuoteCellSnapshot {
            day: Some(today),
            generation: 2,
            finished_generation: 2,
            watermark_minute: Some(10 * 60 + 5),
            latest_sec: Some(10 * 3600 + 300),
            stocks: Arc::new(HashMap::new()),
        };
        let (ready_ctx, ready_key) = build_minute_context(
            &[MinutePeriod::M5],
            MinuteBasisInput { mode: MinuteBarMode::Confirmed, session: MinuteSession::Open, today, previous_day: Some(prev), now },
            live,
            empty_closed,
            Some(ready_quote),
            Vec::new(),
        );
        assert_eq!(ready_ctx.basis.quote_watermark, Some(UnixSeconds(today_midnight_unix(today) + (10 * 60 + 4) * 60)));
        assert_eq!(ready_ctx.basis.periods[0].bar_start.0, today_midnight_unix(today) + 10 * 3600);
        assert!(!has_bar_waiting_for_quote_watermark(&ready_ctx));
        assert_ne!(lag_key, ready_key);
    }

    #[test]
    fn confirmed_cache_key_invalidates_when_late_finished_cell_arrives_at_same_watermark_but_not_on_current_only_tick() {
        let prev = day(2026, 12, 2);
        let today = day(2026, 12, 3);
        let now = time(today, 10, 1, 15);
        let code_a = StockCode::parse("005930").unwrap();
        let code_b = StockCode::parse("000660").unwrap();

        let book = MinuteBook::new();
        let mut bars_a = BTreeMap::new();
        bars_a.insert(600, sample_bar("005930", 600, 70_000.0, 100, 600 * 60 + 50));
        let mut bars_b = BTreeMap::new();
        bars_b.insert(600, sample_bar("000660", 600, 200_000.0, 100, 600 * 60 + 50));
        book.publish_krx_bars(today, [(code_a, bars_a), (code_b, bars_b)]);
        let live = book.krx_snapshot();
        let empty_closed = vec![(MinutePeriod::M1, Arc::new(ClosedPeriodEdition::empty(MinutePeriod::M1)))];

        let tmp = tempfile::tempdir().unwrap();
        let date = today.yyyymmdd();
        let mut writer = quote_cell::LiveQuoteCellWriter::open(tmp.path(), &date, "k1", 100).unwrap();
        writer
            .append_cell(
                "005930",
                600,
                600 * 60 + 50,
                quote_cell::QuoteCell { ask_price_won: 70_100, ask_qty: 2_000, bid_price_won: 70_000, bid_qty: 1_500, tot_ask: 10_000, tot_bid: 8_000 },
            )
            .unwrap();
        let qbook = crate::shared_data::QuoteCellBook::new();
        qbook.poll(tmp.path());
        let snap_after_a = qbook.snapshot();
        assert_eq!(snap_after_a.watermark_minute, Some(601));

        let (_, key_after_a) = build_minute_context(
            &[MinutePeriod::M1],
            MinuteBasisInput { mode: MinuteBarMode::Confirmed, session: MinuteSession::Open, today, previous_day: Some(prev), now },
            live.clone(),
            empty_closed.clone(),
            Some(snap_after_a),
            Vec::new(),
        );

        let mut cur = quote_cell::CurrentQuoteCells::default();
        cur.cells.insert(
            "005930".into(),
            quote_cell::CurrentQuoteCellEntry::new(
                601,
                601 * 60 + 10,
                quote_cell::QuoteCell { ask_price_won: 70_200, ask_qty: 1_000, bid_price_won: 70_100, bid_qty: 1_000, tot_ask: 5_000, tot_bid: 5_000 },
            ),
        );
        writer.write_current(&cur, 200).unwrap();
        qbook.poll(tmp.path());
        let (_, key_after_current_only) = build_minute_context(
            &[MinutePeriod::M1],
            MinuteBasisInput { mode: MinuteBarMode::Confirmed, session: MinuteSession::Open, today, previous_day: Some(prev), now },
            live.clone(),
            empty_closed.clone(),
            Some(qbook.snapshot()),
            Vec::new(),
        );
        assert_eq!(key_after_a, key_after_current_only);

        writer
            .append_cell(
                "000660",
                600,
                600 * 60 + 55,
                quote_cell::QuoteCell { ask_price_won: 200_500, ask_qty: 3_000, bid_price_won: 200_000, bid_qty: 2_500, tot_ask: 15_000, tot_bid: 12_000 },
            )
            .unwrap();
        qbook.poll(tmp.path());
        let snap_after_b = qbook.snapshot();
        assert_eq!(snap_after_b.watermark_minute, Some(601));
        let (_, key_after_b) = build_minute_context(
            &[MinutePeriod::M1],
            MinuteBasisInput { mode: MinuteBarMode::Confirmed, session: MinuteSession::Open, today, previous_day: Some(prev), now },
            live,
            empty_closed,
            Some(snap_after_b),
            Vec::new(),
        );
        assert_ne!(key_after_a, key_after_b);
        assert_eq!(KRX_SESSION_END_MINUTE, quote_cell::SCREENER_QUOTE_MAX_MINUTE);
    }
}
