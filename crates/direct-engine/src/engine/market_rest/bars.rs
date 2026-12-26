use std::collections::HashMap;

use broker_core::limit::Priority;
use broker_core::seats::KeyId;
use domain::{BarSession, Bucket, ConfirmedBar, Feed, KstDate, KstTime, Period, SeriesKey, Symbol, TimeOfDay};
use kiwoom_core::error::Category;
use kiwoom_core::market::MarketRequest;
use kiwoom_core::market::bars::{
    ChartRows, DailyChart, DailyChartResponse, IndexDailyChart, IndexDailyChartResponse, IndexMinuteChart, IndexMinuteChartResponse, IndexMonthlyChart, IndexMonthlyChartResponse, IndexWeeklyChart,
    IndexWeeklyChartResponse, IndexYearlyChart, IndexYearlyChartResponse, KiwoomChartPeriod, MinuteChart, MinuteChartResponse, MonthlyChart, MonthlyChartResponse, PeriodBar, RegularDailyChart,
    RegularDailyChartResponse, RegularMinuteChart, RegularMinuteChartResponse, RegularMonthlyChart, RegularMonthlyChartResponse, RegularWeeklyChart, RegularWeeklyChartResponse,
    RegularYearlyChart, RegularYearlyChartResponse, RollupStalled, RollupState, RollupStep, WeeklyChart, WeeklyChartResponse, YearlyChart, YearlyChartResponse, kiwoom_chart_period, parse_chart,
    uses_regular_chart_tr,
};

use crate::event::MarketQueryError;

use super::{JobStep, MarketAnswer, MarketHttpSpec, encode_json};

const DEFAULT_LIMIT: usize = 500;
const MAX_LIMIT: usize = 1000;
const MAX_BARS_CACHE_SERIES: usize = 64;
const CONT_FRESH_SECS: i64 = 15 * 60;
const MAX_PAGINATION_PAGES: usize = 512;

#[derive(Clone)]
pub(super) struct Cont {
    pub(super) key: String,
    pub(super) key_id: KeyId,
    pub(super) base: KstDate,
    pub(super) received_at: KstTime,
    pub(super) pending_source: Vec<PeriodBar>,
    pub(super) source_before: Option<KstTime>,
}

pub(super) struct CachedSeries {
    pub(super) today: KstDate,
    pub(super) bars: Vec<ConfirmedBar>,
    pub(super) reached_origin: bool,
    pub(super) cont: Option<Cont>,
    pub(super) current: Option<PeriodBar>,
    pub(super) unconfirmed_from: Option<Bucket>,
    pub(super) closing: Option<ConfirmedBar>,
    pub(super) last_access_ms: i64,
}

#[derive(Default)]
pub(super) struct BarsCache {
    epoch_day: Option<KstDate>,
    series: HashMap<SeriesKey, CachedSeries>,
}

impl BarsCache {
    pub(super) fn touch_clock(&mut self, now: KstTime) {
        let day = bars_cache_day(now);
        if self.epoch_day != Some(day) {
            self.series.clear();
            self.epoch_day = Some(day);
        }
    }

    pub(super) fn entry_mut(&mut self, key: SeriesKey, now: KstTime, now_ms: i64) -> &mut CachedSeries {
        self.touch_clock(now);
        if !self.series.contains_key(&key)
            && self.series.len() >= MAX_BARS_CACHE_SERIES
            && let Some(oldest_key) = self.series.iter().min_by_key(|(_, s)| s.last_access_ms).map(|(k, _)| *k)
        {
            self.series.remove(&oldest_key);
        }
        let entry = self.series.entry(key).or_insert_with(|| CachedSeries {
            today: now.kst_date(),
            bars: Vec::new(),
            reached_origin: false,
            cont: None,
            current: None,
            unconfirmed_from: None,
            closing: None,
            last_access_ms: now_ms,
        });
        entry.last_access_ms = now_ms;
        entry
    }
}

fn bars_cache_day(now: KstTime) -> KstDate {
    let reset = TimeOfDay::hms(7, 45, 0).expect("07:45");
    let date = now.kst_date();
    if now.kst_time_of_day() < reset { date.add_days(-1) } else { date }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PageStep {
    Continue,
    Stop,
}

struct PageProgress {
    pages: usize,
    oldest: Option<KstTime>,
    cursor: Option<String>,
}

impl PageProgress {
    fn new() -> Self {
        PageProgress { pages: 0, oldest: None, cursor: None }
    }

    fn record(&mut self, oldest: Option<KstTime>, next: Option<&str>) -> PageStep {
        self.pages += 1;
        let Some(page_oldest) = oldest else {
            return PageStep::Stop;
        };
        let progressed = self.oldest.is_none_or(|prev| page_oldest < prev);
        let repeated = next.is_some() && self.cursor.as_deref() == next;
        if !progressed || repeated {
            return PageStep::Stop;
        }
        self.oldest = Some(page_oldest);
        self.cursor = next.map(str::to_owned);
        if self.pages >= MAX_PAGINATION_PAGES { PageStep::Stop } else { PageStep::Continue }
    }
}

struct ExtendGuard {
    steps: usize,
}

impl ExtendGuard {
    fn new() -> Self {
        ExtendGuard { steps: 0 }
    }

    fn should_stop(&mut self, before_len: usize, before_oldest: Option<KstTime>, after_len: usize, after_oldest: Option<KstTime>) -> bool {
        self.steps += 1;
        let advanced = after_len > before_len && after_oldest.is_some_and(|t| before_oldest.is_none_or(|old| t < old));
        !advanced || self.steps >= MAX_PAGINATION_PAGES
    }
}

struct FetchedPage {
    rows: Vec<PeriodBar>,
    next: Option<Cont>,
}

enum FetchState {
    Direct {
        base: KstDate,
    },
    Rollup {
        base: KstDate,
        state: RollupState,
    },
}

enum BarsPhase {
    RefreshLatest,
    ExtendViaCont {
        before_len: usize,
        before_oldest: Option<KstTime>,
    },
    FollowFrom {
        base: KstDate,
        target: Option<KstTime>,
        progress: PageProgress,
        before_len: usize,
        before_oldest: Option<KstTime>,
    },
}

pub(super) struct BarsJob {
    key: SeriesKey,
    cache_day: KstDate,
    before: Option<KstTime>,
    limit: usize,
    calls_sent: usize,
    continuing: bool,
    extend_guard: ExtendGuard,
    phase: BarsPhase,
    fetch: FetchState,
}

pub(super) struct BarsRequest<'a> {
    pub(super) symbol: &'a str,
    pub(super) venue: Option<browser_contract::Venue>,
    pub(super) period: browser_contract::Period,
    pub(super) before: Option<i64>,
    pub(super) limit: u32,
    pub(super) regular_hours: bool,
}

pub(super) struct ParsedBarsRequest {
    pub(super) key: SeriesKey,
    pub(super) before: Option<KstTime>,
    pub(super) limit: usize,
}

impl ParsedBarsRequest {
    pub(super) fn parse(request: BarsRequest<'_>) -> Result<Self, MarketQueryError> {
        let symbol = Symbol::parse(request.symbol).map_err(|_| MarketQueryError::InvalidRequest)?;
        let feed = Feed::new(symbol, request.venue.map(Into::into)).ok_or(MarketQueryError::InvalidRequest)?;
        let period = Period::from(request.period);
        let limit = if request.limit == 0 { DEFAULT_LIMIT } else { (request.limit as usize).min(MAX_LIMIT) };
        let before = request.before.map(KstTime::from_unix);
        Ok(ParsedBarsRequest { key: SeriesKey::new(feed, period, BarSession::for_feed(feed, request.regular_hours)), before, limit })
    }
}

impl BarsJob {
    pub(super) fn key(&self) -> SeriesKey {
        self.key
    }

    pub(super) fn start(now_ms: i64, request: ParsedBarsRequest, usable_keys: &[KeyId], cache: &mut BarsCache) -> Result<(Self, JobStep), MarketQueryError> {
        let now = KstTime::from_unix(now_ms.div_euclid(1000));
        let cache_day = bars_cache_day(now);
        let (today, needs_refresh) = {
            let series = cache.entry_mut(request.key, now, now_ms);
            let needs_refresh = match request.before {
                None => true,
                Some(before_t) => series.unconfirmed_from.is_some_and(|bucket| bucket.start() < before_t && bucket.is_confirmed_at(now)),
            };
            (series.today, needs_refresh)
        };
        let mut job = BarsJob {
            key: request.key,
            cache_day,
            before: request.before,
            limit: request.limit,
            calls_sent: 0,
            continuing: false,
            extend_guard: ExtendGuard::new(),
            phase: BarsPhase::RefreshLatest,
            fetch: FetchState::Direct { base: today },
        };
        let step = if needs_refresh {
            job.begin_fetch(today, None)?
        } else {
            job.advance(now, now_ms, usable_keys, cache)?
        };
        Ok((job, step))
    }

    pub(super) fn on_answer(&mut self, now_ms: i64, answer: MarketAnswer, usable_keys: &[KeyId], cache: &mut BarsCache) -> JobStep {
        let now = KstTime::from_unix(now_ms.div_euclid(1000));
        if bars_cache_day(now) != self.cache_day {
            return match self.restart_after_rollover(now, cache) {
                Ok(step) => step,
                Err(error) => JobStep::Done(Err(error)),
            };
        }
        let (raw_rows, next_key) = match parse_chart_response(self.key, &answer.body) {
            Ok(ChartRows::Rows(rows)) => (rows, answer.next_key),
            Ok(ChartRows::UnknownSymbol) if self.continuing => (Vec::new(), None),
            Ok(ChartRows::UnknownSymbol) => return JobStep::Done(Err(MarketQueryError::UnknownSymbol)),
            Err(error) => return JobStep::Done(Err(error)),
        };
        let page = match self.finish_or_continue_fetch(now, raw_rows, answer.key, next_key) {
            Ok(FetchAdvance::More(spec)) => return JobStep::Call(spec),
            Ok(FetchAdvance::Ready(page)) => page,
            Err(error) => return JobStep::Done(Err(error)),
        };
        match self.apply_page(now, now_ms, page, usable_keys, cache) {
            Ok(step) => step,
            Err(error) => JobStep::Done(Err(error)),
        }
    }

    pub(super) fn on_kiwoom_error(&mut self, now_ms: i64, category: Category, cache: &mut BarsCache) -> JobStep {
        if category == Category::InvalidRequest
            && let BarsPhase::ExtendViaCont { before_len, before_oldest } = self.phase
        {
            let now = KstTime::from_unix(now_ms.div_euclid(1000));
            let next = if bars_cache_day(now) != self.cache_day {
                self.restart_after_rollover(now, cache)
            } else {
                self.start_follow_from(now, now_ms, before_len, before_oldest, cache)
            };
            return match next {
                Ok(step) => step,
                Err(error) => JobStep::Done(Err(error)),
            };
        }
        JobStep::Done(Err(super::map_category_error(category)))
    }

    fn restart_after_rollover(&mut self, now: KstTime, cache: &mut BarsCache) -> Result<JobStep, MarketQueryError> {
        cache.touch_clock(now);
        self.cache_day = bars_cache_day(now);
        self.extend_guard = ExtendGuard::new();
        self.phase = BarsPhase::RefreshLatest;
        self.begin_fetch(now.kst_date(), None)
    }

    fn next_priority(&mut self) -> Priority {
        let priority = if self.calls_sent == 0 { Priority::Screen } else { Priority::ScreenBulk };
        self.calls_sent += 1;
        priority
    }

    fn begin_fetch(&mut self, base: KstDate, cont: Option<&Cont>) -> Result<JobStep, MarketQueryError> {
        let priority = self.next_priority();
        let continue_key = cont.map(|c| c.key.clone());
        let pin_key = cont.map(|c| c.key_id);
        self.fetch = if self.key.period.rollup_source().is_some() {
            FetchState::Rollup {
                base,
                state: RollupState::new(
                    self.key.period,
                    cont.and_then(|c| c.source_before),
                    cont.map(|c| c.pending_source.clone()).unwrap_or_default(),
                    cont.map(|c| c.key.as_str()),
                ),
            }
        } else {
            FetchState::Direct { base }
        };
        let spec = self.chart_request(base, continue_key, priority, pin_key)?;
        Ok(JobStep::Call(spec))
    }

    fn finish_or_continue_fetch(&mut self, now: KstTime, rows: Vec<PeriodBar>, key_id: KeyId, next_key: Option<String>) -> Result<FetchAdvance, MarketQueryError> {
        let next_rollup = match &mut self.fetch {
            FetchState::Direct { base } => {
                let base = *base;
                let next = next_key.map(|key| Cont { key, key_id, base, received_at: now, pending_source: Vec::new(), source_before: None });
                return Ok(FetchAdvance::Ready(FetchedPage { rows, next }));
            }
            FetchState::Rollup { base, state } => {
                let base = *base;
                match state.push_page(rows, next_key.as_deref(), next_key.is_some()) {
                    Ok(RollupStep::Ready { rows, carry, next_before }) => {
                        let next = next_key.map(|key| Cont {
                            key,
                            key_id,
                            base,
                            received_at: now,
                            pending_source: carry,
                            source_before: next_before,
                        });
                        return Ok(FetchAdvance::Ready(FetchedPage { rows, next }));
                    }
                    Ok(RollupStep::More) => {
                        let cursor = next_key.expect("next_key present");
                        (base, cursor)
                    }
                    Err(RollupStalled) => return Err(MarketQueryError::BrokerUnavailable),
                }
            }
        };
        let (base, cursor) = next_rollup;
        let priority = self.next_priority();
        let spec = self.chart_request(base, Some(cursor), priority, Some(key_id))?;
        Ok(FetchAdvance::More(spec))
    }

    fn chart_request(&mut self, base: KstDate, continue_key: Option<String>, priority: Priority, pin_key: Option<KeyId>) -> Result<MarketHttpSpec, MarketQueryError> {
        self.continuing = continue_key.is_some();
        build_chart_spec(self.key, base, continue_key, priority, pin_key)
    }

    fn apply_page(&mut self, now: KstTime, now_ms: i64, page: FetchedPage, usable_keys: &[KeyId], cache: &mut BarsCache) -> Result<JobStep, MarketQueryError> {
        match &mut self.phase {
            BarsPhase::RefreshLatest => {
                let series = cache.entry_mut(self.key, now, now_ms);
                let (confirmed, current) = split_current(&page.rows, now);
                series.current = current;
                series.closing = closing_bar(&page.rows, now);
                series.unconfirmed_from = page.rows.iter().filter(|row| !row.bucket.is_confirmed_at(now)).map(|row| row.bucket).min_by_key(|bucket| bucket.start());
                let connects = match (confirmed.first(), series.bars.last()) {
                    (Some(oldest_new), Some(newest_old)) => oldest_new.bucket.start() <= newest_old.bucket.start(),
                    _ => false,
                };
                if !connects && !series.bars.is_empty() {
                    series.bars.clear();
                    series.cont = None;
                    series.reached_origin = false;
                }
                let origin_kept = connects && series.reached_origin;
                ingest(series, confirmed, page.next);
                if origin_kept {
                    series.reached_origin = true;
                    series.cont = None;
                }
                self.advance(now, now_ms, usable_keys, cache)
            }
            BarsPhase::ExtendViaCont { before_len, before_oldest } => {
                let (before_len, before_oldest) = (*before_len, *before_oldest);
                let series = cache.entry_mut(self.key, now, now_ms);
                if page.rows.is_empty() {
                    series.reached_origin = true;
                    series.cont = None;
                    return self.after_extend_step(now, now_ms, before_len, before_oldest, usable_keys, cache);
                }
                let below = match (page.rows.last(), series.bars.first()) {
                    (Some(newest_new), Some(oldest_old)) => newest_new.bucket.start() < oldest_old.bucket.start(),
                    _ => true,
                };
                if below {
                    let (confirmed, _) = split_current(&page.rows, now);
                    let oldest_now = series.bars.first().map(|b| b.bucket.start());
                    let progressed = confirmed.first().is_some_and(|b| oldest_now.is_none_or(|old| b.bucket.start() < old));
                    if progressed || page.next.is_none() {
                        ingest(series, confirmed, page.next);
                    } else {
                        ingest(series, confirmed, None);
                    }
                    self.after_extend_step(now, now_ms, before_len, before_oldest, usable_keys, cache)
                } else {
                    self.start_follow_from(now, now_ms, before_len, before_oldest, cache)
                }
            }
            BarsPhase::FollowFrom { base, target, progress, before_len, before_oldest } => {
                let (base, target, before_len, before_oldest) = (*base, *target, *before_len, *before_oldest);
                let page_oldest = page.rows.first().map(|r| r.bucket.start());
                let (confirmed, _) = split_current(&page.rows, now);
                let reached = match (confirmed.first(), target) {
                    (Some(oldest_new), Some(t)) => oldest_new.bucket.start() < t,
                    (Some(_), None) => true,
                    (None, _) => false,
                };
                let step = progress.record(page_oldest, page.next.as_ref().map(|c| c.key.as_str()));
                let series = cache.entry_mut(self.key, now, now_ms);
                if !reached && page.next.is_some() && step != PageStep::Continue {
                    ingest(series, confirmed, None);
                    return self.after_extend_step(now, now_ms, before_len, before_oldest, usable_keys, cache);
                }
                let next_cont = page.next.clone();
                ingest(series, confirmed, page.next);
                if reached || next_cont.is_none() {
                    return self.after_extend_step(now, now_ms, before_len, before_oldest, usable_keys, cache);
                }
                self.begin_fetch(base, next_cont.as_ref())
            }
        }
    }

    fn after_extend_step(
        &mut self,
        now: KstTime,
        now_ms: i64,
        before_len: usize,
        before_oldest: Option<KstTime>,
        usable_keys: &[KeyId],
        cache: &mut BarsCache,
    ) -> Result<JobStep, MarketQueryError> {
        let series = cache.entry_mut(self.key, now, now_ms);
        let after_len = series.bars.len();
        let after_oldest = series.bars.first().map(|b| b.bucket.start());
        if self.extend_guard.should_stop(before_len, before_oldest, after_len, after_oldest) && !series.reached_origin {
            series.reached_origin = true;
            series.cont = None;
        }
        self.advance(now, now_ms, usable_keys, cache)
    }

    fn start_follow_from(
        &mut self,
        now: KstTime,
        now_ms: i64,
        before_len: usize,
        before_oldest: Option<KstTime>,
        cache: &mut BarsCache,
    ) -> Result<JobStep, MarketQueryError> {
        let (start, target) = {
            let series = cache.entry_mut(self.key, now, now_ms);
            series.cont = None;
            let start = match (self.key.feed, series.bars.first()) {
                (Feed::Index(_), Some(oldest)) if self.key.period.is_intraday() => oldest.bucket.start().kst_date(),
                _ => series.today,
            };
            let target = series.bars.first().map(|b| b.bucket.start());
            (start, target)
        };
        self.phase = BarsPhase::FollowFrom { base: start, target, progress: PageProgress::new(), before_len, before_oldest };
        self.begin_fetch(start, None)
    }

    fn advance(&mut self, now: KstTime, now_ms: i64, usable_keys: &[KeyId], cache: &mut BarsCache) -> Result<JobStep, MarketQueryError> {
        let (enough, reached_origin, before_len, before_oldest, fresh_cont) = {
            let series = cache.entry_mut(self.key, now, now_ms);
            let available = match self.before {
                None => series.bars.len(),
                Some(before_t) => series.bars.partition_point(|bar| bar.bucket.start() < before_t),
            };
            let fresh_cont = series
                .cont
                .clone()
                .filter(|c| now.unix() - c.received_at.unix() < CONT_FRESH_SECS && usable_keys.contains(&c.key_id));
            (available >= self.limit, series.reached_origin, series.bars.len(), series.bars.first().map(|b| b.bucket.start()), fresh_cont)
        };
        if enough || reached_origin {
            let series = cache.entry_mut(self.key, now, now_ms);
            return Ok(JobStep::Done(build_bars_json(self.key, series, self.before, self.limit)));
        }
        if let Some(cont) = fresh_cont {
            self.phase = BarsPhase::ExtendViaCont { before_len, before_oldest };
            return self.begin_fetch(cont.base, Some(&cont));
        }
        self.start_follow_from(now, now_ms, before_len, before_oldest, cache)
    }
}

enum FetchAdvance {
    More(MarketHttpSpec),
    Ready(FetchedPage),
}

pub(super) fn build_chart_spec(key: SeriesKey, base: KstDate, continue_key: Option<String>, priority: Priority, pin_key: Option<KeyId>) -> Result<MarketHttpSpec, MarketQueryError> {
    let fetch_period = key.period.rollup_source().unwrap_or(key.period);
    let chart_period = kiwoom_chart_period(fetch_period).ok_or(MarketQueryError::InvalidRequest)?;
    let regular = uses_regular_chart_tr(key.feed, key.session);
    let (api, body) = match (key.feed, chart_period) {
        (Feed::Stock(code, venue), KiwoomChartPeriod::Minute(p)) if regular => {
            let req = RegularMinuteChart::new(code, venue, p, base).ok_or(MarketQueryError::InvalidRequest)?;
            (RegularMinuteChart::API_ID, serde_json::to_string(&req).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Stock(code, venue), KiwoomChartPeriod::Day) if regular => {
            (RegularDailyChart::API_ID, serde_json::to_string(&RegularDailyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Stock(code, venue), KiwoomChartPeriod::Week) if regular => {
            (RegularWeeklyChart::API_ID, serde_json::to_string(&RegularWeeklyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Stock(code, venue), KiwoomChartPeriod::Month) if regular => {
            (RegularMonthlyChart::API_ID, serde_json::to_string(&RegularMonthlyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Stock(code, venue), KiwoomChartPeriod::Year) if regular => {
            (RegularYearlyChart::API_ID, serde_json::to_string(&RegularYearlyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Stock(code, venue), KiwoomChartPeriod::Minute(p)) => {
            let req = MinuteChart::new(code, venue, p, base).ok_or(MarketQueryError::InvalidRequest)?;
            (MinuteChart::API_ID, serde_json::to_string(&req).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Stock(code, venue), KiwoomChartPeriod::Day) => (DailyChart::API_ID, serde_json::to_string(&DailyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Stock(code, venue), KiwoomChartPeriod::Week) => (WeeklyChart::API_ID, serde_json::to_string(&WeeklyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Stock(code, venue), KiwoomChartPeriod::Month) => (MonthlyChart::API_ID, serde_json::to_string(&MonthlyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Stock(code, venue), KiwoomChartPeriod::Year) => (YearlyChart::API_ID, serde_json::to_string(&YearlyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Index(code), KiwoomChartPeriod::Minute(p)) => {
            let req = IndexMinuteChart::new(code, p, base).ok_or(MarketQueryError::InvalidRequest)?;
            (IndexMinuteChart::API_ID, serde_json::to_string(&req).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Index(code), KiwoomChartPeriod::Day) => (IndexDailyChart::API_ID, serde_json::to_string(&IndexDailyChart::new(code, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Index(code), KiwoomChartPeriod::Week) => (IndexWeeklyChart::API_ID, serde_json::to_string(&IndexWeeklyChart::new(code, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Index(code), KiwoomChartPeriod::Month) => (IndexMonthlyChart::API_ID, serde_json::to_string(&IndexMonthlyChart::new(code, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Index(code), KiwoomChartPeriod::Year) => (IndexYearlyChart::API_ID, serde_json::to_string(&IndexYearlyChart::new(code, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
    };
    Ok(MarketHttpSpec { api, body, continue_key, priority, pin_key })
}

pub(super) fn parse_chart_response(key: SeriesKey, body: &str) -> Result<ChartRows, MarketQueryError> {
    let fetch_period = key.period.rollup_source().unwrap_or(key.period);
    let chart_period = kiwoom_chart_period(fetch_period).ok_or(MarketQueryError::InvalidRequest)?;
    let regular = uses_regular_chart_tr(key.feed, key.session);
    let parsed = match (key.feed, chart_period) {
        (Feed::Stock(_, _), KiwoomChartPeriod::Minute(p)) if regular => {
            parse_chart(serde_json::from_str::<RegularMinuteChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, p)
        }
        (Feed::Stock(_, _), KiwoomChartPeriod::Day) if regular => {
            parse_chart(serde_json::from_str::<RegularDailyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Day)
        }
        (Feed::Stock(_, _), KiwoomChartPeriod::Week) if regular => {
            parse_chart(serde_json::from_str::<RegularWeeklyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Week)
        }
        (Feed::Stock(_, _), KiwoomChartPeriod::Month) if regular => {
            parse_chart(serde_json::from_str::<RegularMonthlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Month)
        }
        (Feed::Stock(_, _), KiwoomChartPeriod::Year) if regular => {
            parse_chart(serde_json::from_str::<RegularYearlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Year)
        }
        (Feed::Stock(_, _), KiwoomChartPeriod::Minute(p)) => {
            parse_chart(serde_json::from_str::<MinuteChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, p)
        }
        (Feed::Stock(_, _), KiwoomChartPeriod::Day) => parse_chart(serde_json::from_str::<DailyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Day),
        (Feed::Stock(_, _), KiwoomChartPeriod::Week) => parse_chart(serde_json::from_str::<WeeklyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Week),
        (Feed::Stock(_, _), KiwoomChartPeriod::Month) => parse_chart(serde_json::from_str::<MonthlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Month),
        (Feed::Stock(_, _), KiwoomChartPeriod::Year) => parse_chart(serde_json::from_str::<YearlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Year),
        (Feed::Index(_), KiwoomChartPeriod::Minute(p)) => {
            parse_chart(serde_json::from_str::<IndexMinuteChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, p)
        }
        (Feed::Index(_), KiwoomChartPeriod::Day) => parse_chart(serde_json::from_str::<IndexDailyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Day),
        (Feed::Index(_), KiwoomChartPeriod::Week) => parse_chart(serde_json::from_str::<IndexWeeklyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Week),
        (Feed::Index(_), KiwoomChartPeriod::Month) => parse_chart(serde_json::from_str::<IndexMonthlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Month),
        (Feed::Index(_), KiwoomChartPeriod::Year) => parse_chart(serde_json::from_str::<IndexYearlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Year),
    };
    parsed.map_err(|_| MarketQueryError::BrokerUnavailable)
}

pub(super) fn split_current(rows: &[PeriodBar], now: KstTime) -> (Vec<ConfirmedBar>, Option<PeriodBar>) {
    let mut current = None;
    let mut confirmed = Vec::with_capacity(rows.len());
    for row in rows {
        if row.bucket.is_confirmed_at(now) {
            confirmed.push(ConfirmedBar::from_kiwoom(row.bucket, row.ohlcv));
        } else {
            current = Some(*row);
        }
    }
    (confirmed, current)
}

fn closing_bar(rows: &[PeriodBar], now: KstTime) -> Option<ConfirmedBar> {
    rows.iter().rev().filter(|row| !row.bucket.is_confirmed_at(now)).nth(1).map(|row| ConfirmedBar::from_kiwoom(row.bucket, row.ohlcv))
}

pub(super) fn ingest(series: &mut CachedSeries, confirmed: Vec<ConfirmedBar>, next: Option<Cont>) {
    let reaches_oldest = match (confirmed.first(), series.bars.first()) {
        (Some(new), Some(old)) => new.bucket.start() <= old.bucket.start(),
        (_, None) => true,
        (None, Some(_)) => false,
    };
    series.bars = merge(std::mem::take(&mut series.bars), confirmed);
    if reaches_oldest || next.is_none() {
        series.reached_origin = next.is_none();
        series.cont = next;
    }
}

pub(super) fn merge(old: Vec<ConfirmedBar>, new: Vec<ConfirmedBar>) -> Vec<ConfirmedBar> {
    let mut all = new;
    all.extend(old);
    all.sort_by_key(|bar| bar.bucket.start());
    all.dedup_by_key(|bar| bar.bucket.start());
    all
}

pub(super) fn window(held: &[ConfirmedBar], reached_origin: bool, before: Option<KstTime>, limit: usize) -> (Vec<ConfirmedBar>, Option<KstTime>) {
    let end = before.map_or(held.len(), |b| held.partition_point(|bar| bar.bucket.start() < b));
    let start = end.saturating_sub(limit);
    let bars = held[start..end].to_vec();
    let more = start > 0 || !reached_origin;
    let next_before = bars.first().filter(|_| more).map(|bar| bar.bucket.start());
    (bars, next_before)
}

pub(super) fn build_bars_json(key: SeriesKey, series: &CachedSeries, before: Option<KstTime>, limit: usize) -> Result<String, MarketQueryError> {
    let (mut bars, next_before) = window(&series.bars, series.reached_origin, before, limit);
    if before.is_none() {
        bars.extend(series.closing.filter(|closing| series.bars.last().is_none_or(|newest| newest.bucket.start() < closing.bucket.start())));
    }
    if before.is_some() && key.period.is_intraday() && series.reached_origin && bars.is_empty() {
        return Err(MarketQueryError::BeyondDirectRange);
    }
    let page = browser_contract::BarsPage {
        symbol: browser_contract::SymbolCode(key.feed.symbol().as_wire()),
        venue: key.feed.venue().map(browser_contract::Venue::from),
        period: key.period.into(),
        bars: bars.iter().map(browser_contract::Bar::from).collect(),
        current: if before.is_none() { series.current.map(|c| browser_contract::Bar::new(c.bucket, &c.ohlcv)) } else { None },
        next_before: next_before.map(|t| browser_contract::UnixSeconds(t.unix())),
        seq: None,
        provenance: browser_contract::BarsProvenance::default(),
    };
    encode_json(&page)
}
