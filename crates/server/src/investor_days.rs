use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};

use domain::{KstDate, KstTime, StockCode, TimeOfDay, Weekday};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api;
use crate::market_source::{DayRange, GenerationScoped, GenerationTicket, SourceGeneration};

pub const INVESTOR_TODAY_INTRADAY_TTL_SECS: i64 = 60;
pub const INVESTOR_TODAY_POST_CLOSE_TTL_SECS: i64 = 300;
pub const INVESTOR_CACHE_CAPACITY: usize = 512;

const YESTERDAY_RECHECK_AT: TimeOfDay = match TimeOfDay::hms(8, 0, 0) {
    Some(t) => t,
    None => unreachable!(),
};
const SESSION_OPEN_AT: TimeOfDay = match TimeOfDay::hms(9, 0, 0) {
    Some(t) => t,
    None => unreachable!(),
};
const SESSION_CLOSE_AT: TimeOfDay = match TimeOfDay::hms(15, 30, 0) {
    Some(t) => t,
    None => unreachable!(),
};
const SETTLED_AT: TimeOfDay = match TimeOfDay::hms(18, 30, 0) {
    Some(t) => t,
    None => unreachable!(),
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum InvestorUnit {
    Amount,
    Shares,
}

impl InvestorUnit {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "amount" => Some(Self::Amount),
            "shares" => Some(Self::Shares),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorDay {
    pub day: api::KstDate,
    #[ts(type = "number")]
    pub close_won: u64,
    pub change_rate_bp: i32,
    #[ts(type = "number")]
    pub volume: u64,
    #[ts(type = "number")]
    pub turnover_million_won: u64,
    #[ts(type = "number")]
    pub individual: i64,
    #[ts(type = "number")]
    pub foreign: i64,
    #[ts(type = "number")]
    pub institution: i64,
    #[ts(type = "number")]
    pub financial_investment: i64,
    #[ts(type = "number")]
    pub insurance: i64,
    #[ts(type = "number")]
    pub investment_trust: i64,
    #[ts(type = "number")]
    pub other_financial: i64,
    #[ts(type = "number")]
    pub bank: i64,
    #[ts(type = "number")]
    pub pension_fund: i64,
    #[ts(type = "number")]
    pub private_fund: i64,
    #[ts(type = "number")]
    pub government: i64,
    #[ts(type = "number")]
    pub other_corporation: i64,
    #[ts(type = "number")]
    pub domestic_foreign: i64,
}

impl InvestorDay {
    pub fn into_net_shares(self) -> api::InvestorNetSharesDay {
        api::InvestorNetSharesDay {
            day: self.day,
            individual: self.individual,
            foreign: self.foreign,
            institution: self.institution,
            financial_investment: self.financial_investment,
            insurance: self.insurance,
            investment_trust: self.investment_trust,
            other_financial: self.other_financial,
            bank: self.bank,
            pension_fund: self.pension_fund,
            private_fund: self.private_fund,
            government: self.government,
            other_corporation: self.other_corporation,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorDayHistory {
    #[serde(flatten)]
    pub history: api::DayHistory<InvestorDay>,
    pub unit: InvestorUnit,
}

pub fn into_net_shares_history(history: api::DayHistory<InvestorDay>) -> api::DayHistory<api::InvestorNetSharesDay> {
    api::DayHistory {
        symbol: history.symbol,
        from: history.from,
        to: history.to,
        coverage: history.coverage,
        days: history.days.into_iter().map(InvestorDay::into_net_shares).collect(),
        source: history.source,
        skipped_days: history.skipped_days,
        undated_rows: history.undated_rows,
        estimated_days: history.estimated_days,
    }
}

pub fn is_intraday_session(now: KstTime) -> bool {
    let time = now.kst_time_of_day();
    !matches!(now.kst_date().weekday(), Weekday::Sat | Weekday::Sun) && (SESSION_OPEN_AT..SESSION_CLOSE_AT).contains(&time)
}

#[derive(Clone, Copy)]
pub struct InvestorCacheTicket {
    generation: GenerationTicket,
    epoch: u64,
}

pub struct InvestorCacheSnapshot {
    pub ticket: InvestorCacheTicket,
    pub missing: Vec<DayRange>,
    pub rows: Vec<InvestorDay>,
    pub exhausted_before: Option<KstDate>,
    pub today_source_estimated: bool,
}

#[derive(Clone, Copy)]
struct TodaySnapshot {
    date: KstDate,
    fetched_at: KstTime,
    row: Option<InvestorDay>,
    source_estimated: bool,
}

impl TodaySnapshot {
    fn is_fresh(self, today: KstDate, now: KstTime) -> bool {
        if self.date != today || now.unix() < self.fetched_at.unix() {
            return false;
        }
        let elapsed = now.unix() - self.fetched_at.unix();
        let now_tod = now.kst_time_of_day();
        let fetched_tod = self.fetched_at.kst_time_of_day();
        if now_tod >= SETTLED_AT {
            fetched_tod >= SETTLED_AT
        } else if now_tod >= SESSION_CLOSE_AT {
            fetched_tod >= SESSION_CLOSE_AT && elapsed < INVESTOR_TODAY_POST_CLOSE_TTL_SECS
        } else {
            elapsed < INVESTOR_TODAY_INTRADAY_TTL_SECS
        }
    }
}

#[derive(Clone, Default)]
struct CachedInvestorDays {
    confirmed_days: BTreeMap<KstDate, InvestorDay>,
    confirmed_ranges: Vec<DayRange>,
    exhausted_before: Option<KstDate>,
    rechecked_yesterday: Option<KstDate>,
    today: Option<TodaySnapshot>,
}

impl CachedInvestorDays {
    fn add_confirmed_range(&mut self, range: DayRange) {
        self.confirmed_ranges.push(range);
        merge_ranges(&mut self.confirmed_ranges);
    }

    fn rows_in_range(&self, range: DayRange, today: KstDate, now: KstTime) -> (Vec<InvestorDay>, bool) {
        let yesterday = today.add_days(-1);
        let mut rows: Vec<InvestorDay> = if range.from() <= yesterday {
            let hist_to = range.to().min(yesterday);
            self.confirmed_days.range(range.from()..=hist_to).map(|(_, day)| *day).collect()
        } else {
            Vec::new()
        };
        let mut today_source_estimated = false;
        if range.contains(today)
            && let Some(snap) = self.today
            && snap.is_fresh(today, now)
        {
            if let Some(row) = snap.row {
                rows.push(row);
            }
            today_source_estimated = snap.source_estimated;
        }
        (rows, today_source_estimated)
    }
}

fn merge_ranges(ranges: &mut Vec<DayRange>) {
    ranges.sort_by_key(|r| (r.from(), r.to()));
    let mut merged: Vec<DayRange> = Vec::with_capacity(ranges.len());
    for next in ranges.drain(..) {
        if let Some(last) = merged.last_mut()
            && last.to().add_days(1) >= next.from()
        {
            let combined_to = last.to().max(next.to());
            if let Some(combined) = DayRange::new(last.from(), combined_to) {
                *last = combined;
            }
        } else {
            merged.push(next);
        }
    }
    *ranges = merged;
}

type CacheKey = (StockCode, InvestorUnit);

#[derive(Default)]
struct InvestorDayStore {
    entries: HashMap<CacheKey, CachedInvestorDays>,
    order: VecDeque<CacheKey>,
}

impl InvestorDayStore {
    fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
    }

    fn touch(&mut self, key: CacheKey) {
        if self.entries.contains_key(&key) {
            self.order.retain(|existing| *existing != key);
        } else if self.order.len() >= INVESTOR_CACHE_CAPACITY
            && let Some(evicted) = self.order.pop_front()
        {
            self.entries.remove(&evicted);
        }
        self.order.push_back(key);
    }
}

fn subtract_ranges(req: DayRange, covered: &[DayRange], exhausted_before: Option<KstDate>) -> Vec<DayRange> {
    let mut cursor = match exhausted_before {
        Some(floor) if req.to() < floor => return Vec::new(),
        Some(floor) => req.from().max(floor),
        None => req.from(),
    };
    let mut missing = Vec::new();
    for cov in covered {
        if cov.to() < cursor {
            continue;
        }
        if cov.from() > req.to() {
            break;
        }
        if cov.from() > cursor
            && let Some(gap) = DayRange::new(cursor, cov.from().add_days(-1))
        {
            missing.push(gap);
        }
        cursor = cov.to().add_days(1);
        if cursor > req.to() {
            break;
        }
    }
    if cursor <= req.to()
        && let Some(tail) = DayRange::new(cursor, req.to())
    {
        missing.push(tail);
    }
    missing
}

fn missing_fetch_ranges(entry: Option<&CachedInvestorDays>, req: DayRange, today: KstDate, now: KstTime) -> Vec<DayRange> {
    let fetch_to = req.to().min(today);
    if req.from() > fetch_to {
        return Vec::new();
    }
    let Some(cached) = entry else {
        return DayRange::new(req.from(), fetch_to).into_iter().collect();
    };
    let yesterday = today.add_days(-1);
    let mut ranges = match DayRange::new(req.from(), fetch_to.min(yesterday)) {
        Some(hist_req) => subtract_ranges(hist_req, &cached.confirmed_ranges, cached.exhausted_before),
        None => Vec::new(),
    };
    let needs_yesterday_recheck = req.contains(yesterday)
        && now.kst_time_of_day() >= YESTERDAY_RECHECK_AT
        && cached.rechecked_yesterday != Some(yesterday)
        && cached.exhausted_before.is_none_or(|floor| yesterday >= floor);
    if needs_yesterday_recheck
        && !ranges.iter().any(|r| r.contains(yesterday))
        && let Some(one_day) = DayRange::new(yesterday, yesterday)
    {
        ranges.push(one_day);
        merge_ranges(&mut ranges);
    }
    let needs_today = fetch_to == today && !cached.today.is_some_and(|snap| snap.is_fresh(today, now));
    if needs_today
        && let Some(today_only) = DayRange::new(today, today)
    {
        ranges.push(today_only);
        merge_ranges(&mut ranges);
    }
    ranges
}

pub struct InvestorDayCache {
    store: GenerationScoped<InvestorDayStore>,
    epoch: AtomicU64,
}

struct FetchRecord {
    started: InvestorCacheTicket,
    stock: StockCode,
    unit: InvestorUnit,
    fetch_range: DayRange,
    days: Vec<InvestorDay>,
    starts_later: Option<KstDate>,
    today_source_estimated: bool,
    today: KstDate,
    now: KstTime,
}

impl InvestorDayCache {
    pub fn with_generation(generation: SourceGeneration) -> Self {
        Self {
            store: GenerationScoped::new(generation),
            epoch: AtomicU64::new(0),
        }
    }

    pub fn clear(&self) {
        self.epoch.fetch_add(1, Ordering::SeqCst);
        self.store.read(InvestorDayStore::clear);
    }

    pub fn ticket(&self) -> InvestorCacheTicket {
        InvestorCacheTicket {
            generation: self.store.ticket(),
            epoch: self.epoch.load(Ordering::SeqCst),
        }
    }

    pub fn snapshot(&self, stock: StockCode, unit: InvestorUnit, range: DayRange, now: KstTime) -> InvestorCacheSnapshot {
        let today = now.kst_date();
        let ticket = self.ticket();
        let key = (stock, unit);
        let (missing, rows, exhausted_before, today_source_estimated) = self.store.read(|store| {
            let has_entry = store.entries.contains_key(&key);
            if has_entry {
                store.touch(key);
            }
            let entry = store.entries.get(&key);
            let missing = missing_fetch_ranges(entry, range, today, now);
            let (rows, today_source_estimated) = entry.map(|cached| cached.rows_in_range(range, today, now)).unwrap_or_default();
            let exhausted_before = entry.and_then(|cached| cached.exhausted_before);
            (missing, rows, exhausted_before, today_source_estimated)
        });
        InvestorCacheSnapshot { ticket, missing, rows, exhausted_before, today_source_estimated }
    }

    pub fn insert_history(
        &self,
        started: InvestorCacheTicket,
        stock: StockCode,
        unit: InvestorUnit,
        fetch_range: DayRange,
        history: api::DayHistory<InvestorDay>,
        now: KstTime,
    ) {
        let today = now.kst_date();
        let starts_later = match history.coverage {
            api::RangeCoverage::KiwoomStartsLater { first_day } => Some(first_day.0),
            _ => None,
        };
        let today_source_estimated = history.estimated_days.as_ref().is_some_and(|days| days.iter().any(|d| d.0 == today));
        self.record_fetch(FetchRecord {
            started,
            stock,
            unit,
            fetch_range,
            days: history.days,
            starts_later,
            today_source_estimated,
            today,
            now,
        });
    }

    fn record_fetch(&self, record: FetchRecord) {
        let FetchRecord { started, stock, unit, fetch_range, days, starts_later, today_source_estimated, today, now } = record;
        let yesterday = today.add_days(-1);
        let confirmed_span = DayRange::new(fetch_range.from(), fetch_range.to().min(yesterday));
        let includes_today = fetch_range.contains(today);
        let exhausted_floor = confirmed_span.and(starts_later);
        let key = (stock, unit);
        self.store.keep(started.generation, |store| {
            if self.epoch.load(Ordering::SeqCst) != started.epoch {
                return;
            }
            store.touch(key);
            let entry = store.entries.entry(key).or_default();
            let has_earlier_known = exhausted_floor.is_some_and(|_| {
                entry.confirmed_days.keys().next().is_some_and(|&day| day < fetch_range.from())
                    || entry.confirmed_ranges.first().is_some_and(|range| range.from() < fetch_range.from())
            });
            let mut today_row = None;
            for day in days {
                if day.day.0 < today {
                    entry.confirmed_days.insert(day.day.0, day);
                } else if day.day.0 == today {
                    today_row = Some(day);
                }
            }
            if let Some(span) = confirmed_span {
                entry.add_confirmed_range(span);
                if span.contains(yesterday) && now.kst_time_of_day() >= YESTERDAY_RECHECK_AT {
                    entry.rechecked_yesterday = Some(yesterday);
                }
            }
            if let Some(floor) = exhausted_floor
                && !has_earlier_known
            {
                entry.exhausted_before = Some(entry.exhausted_before.map_or(floor, |prev| prev.min(floor)));
            }
            if includes_today {
                entry.today = Some(TodaySnapshot {
                    date: today,
                    fetched_at: now,
                    row: today_row,
                    source_estimated: today_source_estimated,
                });
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::kst;

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn range(from: KstDate, to: KstDate) -> DayRange {
        DayRange::new(from, to).unwrap()
    }

    fn stock(code: &str) -> StockCode {
        StockCode::parse(code).unwrap()
    }

    fn sample_day(date: KstDate, foreign: i64) -> InvestorDay {
        InvestorDay {
            day: api::KstDate(date),
            close_won: 70_000,
            change_rate_bp: 120,
            volume: 1_000_000,
            turnover_million_won: 70_000,
            individual: -foreign,
            foreign,
            institution: 0,
            financial_investment: 0,
            insurance: 0,
            investment_trust: 0,
            other_financial: 0,
            bank: 0,
            pension_fund: 0,
            private_fund: 0,
            government: 0,
            other_corporation: 0,
            domestic_foreign: 0,
        }
    }

    fn history(code: StockCode, req: DayRange, coverage: api::RangeCoverage, days: Vec<InvestorDay>) -> api::DayHistory<InvestorDay> {
        api::DayHistory {
            symbol: api::SymbolCode(code.as_str().to_owned()),
            from: api::KstDate(req.from()),
            to: api::KstDate(req.to()),
            coverage,
            days,
            source: api::Broker::Kiwoom,
            skipped_days: Vec::new(),
            undated_rows: Vec::new(),
            estimated_days: None,
        }
    }

    #[test]
    fn missing_ranges_cover_empty_front_back_middle_and_future_clamping() {
        let cache = InvestorDayCache::with_generation(SourceGeneration::default());
        let code = stock("005930");
        let today = day(2026, 11, 24);
        let t0 = kst(today, 10, 0, 0);

        let future = range(day(2026, 11, 25), day(2026, 11, 30));
        assert!(cache.snapshot(code, InvestorUnit::Amount, future, t0).missing.is_empty());

        let initial = range(day(2026, 11, 10), day(2026, 11, 15));
        let snap = cache.snapshot(code, InvestorUnit::Amount, initial, t0);
        assert_eq!(snap.missing, vec![initial]);
        cache.insert_history(
            snap.ticket,
            code,
            InvestorUnit::Amount,
            initial,
            history(code, initial, api::RangeCoverage::WholeRange, vec![sample_day(day(2026, 11, 10), 100), sample_day(day(2026, 11, 15), 200)]),
            t0,
        );

        let wider = range(day(2026, 11, 1), day(2026, 11, 20));
        assert_eq!(
            cache.snapshot(code, InvestorUnit::Amount, wider, t0).missing,
            vec![range(day(2026, 11, 1), day(2026, 11, 9)), range(day(2026, 11, 16), day(2026, 11, 20))]
        );

        let right = range(day(2026, 11, 20), day(2026, 11, 23));
        cache.insert_history(
            cache.ticket(),
            code,
            InvestorUnit::Amount,
            right,
            history(code, right, api::RangeCoverage::WholeRange, vec![sample_day(day(2026, 11, 20), 300)]),
            t0,
        );
        let middle = range(day(2026, 11, 10), day(2026, 11, 23));
        assert_eq!(cache.snapshot(code, InvestorUnit::Amount, middle, t0).missing, vec![range(day(2026, 11, 16), day(2026, 11, 19))]);
    }

    #[test]
    fn today_ttl_transitions_from_intraday_60s_to_post_close_5m_to_settled() {
        let cache = InvestorDayCache::with_generation(SourceGeneration::default());
        let code = stock("005930");
        let today = day(2026, 11, 24);
        let req = range(day(2026, 11, 20), today);

        let t_intra = kst(today, 10, 0, 0);
        let snap = cache.snapshot(code, InvestorUnit::Amount, req, t_intra);
        cache.insert_history(
            snap.ticket,
            code,
            InvestorUnit::Amount,
            req,
            history(code, req, api::RangeCoverage::WholeRange, vec![sample_day(day(2026, 11, 20), 10), sample_day(today, 50)]),
            t_intra,
        );

        assert!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 10, 0, 59)).missing.is_empty());
        assert_eq!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 10, 1, 0)).missing, vec![range(today, today)]);
        assert_eq!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 10, 1, 1)).missing, vec![range(today, today)]);

        let t_close = kst(today, 15, 35, 0);
        cache.insert_history(
            cache.ticket(),
            code,
            InvestorUnit::Amount,
            range(today, today),
            history(code, range(today, today), api::RangeCoverage::WholeRange, vec![sample_day(today, 80)]),
            t_close,
        );
        assert!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 15, 39, 59)).missing.is_empty());
        assert_eq!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 15, 40, 0)).missing, vec![range(today, today)]);

        let t_before_settled = kst(today, 18, 29, 0);
        cache.insert_history(
            cache.ticket(),
            code,
            InvestorUnit::Amount,
            range(today, today),
            history(code, range(today, today), api::RangeCoverage::WholeRange, vec![sample_day(today, 90)]),
            t_before_settled,
        );
        assert_eq!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 18, 30, 0)).missing, vec![range(today, today)]);

        let t_settled = kst(today, 18, 30, 0);
        cache.insert_history(
            cache.ticket(),
            code,
            InvestorUnit::Amount,
            range(today, today),
            history(code, range(today, today), api::RangeCoverage::WholeRange, vec![sample_day(today, 100)]),
            t_settled,
        );
        assert!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 23, 59, 0)).missing.is_empty());
    }

    #[test]
    fn yesterday_fetched_before_0800_is_rechecked_once_after_0800() {
        let cache = InvestorDayCache::with_generation(SourceGeneration::default());
        let code = stock("005930");
        let yesterday = day(2026, 11, 23);
        let today = day(2026, 11, 24);
        let req = range(day(2026, 11, 20), yesterday);

        let t_early = kst(today, 7, 30, 0);
        let snap = cache.snapshot(code, InvestorUnit::Shares, req, t_early);
        cache.insert_history(
            snap.ticket,
            code,
            InvestorUnit::Shares,
            req,
            history(code, req, api::RangeCoverage::WholeRange, vec![sample_day(day(2026, 11, 20), 1), sample_day(yesterday, 2)]),
            t_early,
        );

        assert!(cache.snapshot(code, InvestorUnit::Shares, req, kst(today, 7, 59, 59)).missing.is_empty());

        let t_after = kst(today, 8, 0, 0);
        let recheck = cache.snapshot(code, InvestorUnit::Shares, req, t_after);
        assert_eq!(recheck.missing, vec![range(yesterday, yesterday)]);
        cache.insert_history(
            recheck.ticket,
            code,
            InvestorUnit::Shares,
            range(yesterday, yesterday),
            history(code, range(yesterday, yesterday), api::RangeCoverage::WholeRange, vec![sample_day(yesterday, 22)]),
            t_after,
        );

        let after_recheck = cache.snapshot(code, InvestorUnit::Shares, req, kst(today, 8, 5, 0));
        assert!(after_recheck.missing.is_empty());
        assert_eq!(after_recheck.rows.last().unwrap().foreign, 22);
    }

    #[test]
    fn remembers_kiwoom_starts_later_separates_units_and_invalidates_on_clear_and_generation() {
        let generation = SourceGeneration::default();
        let cache = InvestorDayCache::with_generation(generation.clone());
        let code = stock("005930");
        let today = day(2026, 11, 24);
        let t0 = kst(today, 10, 0, 0);

        let req = range(day(2020, 1, 1), today);
        let first_day = day(2026, 11, 10);
        let snap = cache.snapshot(code, InvestorUnit::Amount, req, t0);
        cache.insert_history(
            snap.ticket,
            code,
            InvestorUnit::Amount,
            req,
            history(code, req, api::RangeCoverage::KiwoomStartsLater { first_day: api::KstDate(first_day) }, vec![sample_day(first_day, 500)]),
            t0,
        );

        let before = cache.snapshot(code, InvestorUnit::Amount, range(day(2019, 1, 1), day(2019, 12, 31)), kst(today, 10, 0, 10));
        assert!(before.missing.is_empty());
        assert_eq!(before.exhausted_before, Some(first_day));

        let shares = cache.snapshot(code, InvestorUnit::Shares, req, kst(today, 10, 0, 10));
        assert_eq!(shares.missing, vec![req]);
        assert!(shares.rows.is_empty());

        let stale = cache.ticket();
        cache.clear();
        assert_eq!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 10, 0, 11)).missing, vec![req]);
        cache.insert_history(
            stale,
            code,
            InvestorUnit::Amount,
            req,
            history(code, req, api::RangeCoverage::WholeRange, vec![sample_day(first_day, 500)]),
            kst(today, 10, 0, 12),
        );
        assert!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 10, 0, 12)).rows.is_empty());

        let before_gen = cache.ticket();
        cache.insert_history(
            before_gen,
            code,
            InvestorUnit::Amount,
            req,
            history(code, req, api::RangeCoverage::WholeRange, vec![sample_day(first_day, 500)]),
            kst(today, 10, 0, 13),
        );
        assert_eq!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 10, 0, 13)).rows.len(), 1);
        generation.advance();
        assert!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 10, 0, 13)).rows.is_empty());
        cache.insert_history(
            before_gen,
            code,
            InvestorUnit::Amount,
            req,
            history(code, req, api::RangeCoverage::WholeRange, vec![sample_day(first_day, 500)]),
            kst(today, 10, 0, 14),
        );
        assert!(cache.snapshot(code, InvestorUnit::Amount, req, kst(today, 10, 0, 14)).rows.is_empty());
    }

    #[test]
    fn evicts_least_recently_used_entry_when_capacity_is_exceeded() {
        let cache = InvestorDayCache::with_generation(SourceGeneration::default());
        let today = day(2026, 11, 24);
        let t0 = kst(today, 10, 0, 0);
        let req = range(day(2026, 11, 20), day(2026, 11, 23));

        for i in 0..INVESTOR_CACHE_CAPACITY {
            let code = stock(&format!("{i:06}"));
            let ticket = cache.ticket();
            cache.insert_history(
                ticket,
                code,
                InvestorUnit::Amount,
                req,
                history(code, req, api::RangeCoverage::WholeRange, vec![sample_day(day(2026, 11, 20), i as i64)]),
                t0,
            );
        }

        let first = stock("000000");
        let second = stock("000001");
        assert!(cache.snapshot(first, InvestorUnit::Amount, req, t0).missing.is_empty());

        let overflow = stock(&format!("{:06}", INVESTOR_CACHE_CAPACITY));
        cache.insert_history(
            cache.ticket(),
            overflow,
            InvestorUnit::Amount,
            req,
            history(overflow, req, api::RangeCoverage::WholeRange, vec![sample_day(day(2026, 11, 20), 999)]),
            t0,
        );

        assert!(cache.snapshot(first, InvestorUnit::Amount, req, t0).missing.is_empty());
        assert_eq!(cache.snapshot(second, InvestorUnit::Amount, req, t0).missing, vec![req]);
        assert!(cache.snapshot(overflow, InvestorUnit::Amount, req, t0).missing.is_empty());
    }
}
