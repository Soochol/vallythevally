use std::collections::HashMap;

use broker_core::limit::Priority;
use broker_core::seats::KeyId;
use domain::{Bucket, ConfirmedBar, Feed, KstDate, KstTime, Period, SeriesKey, Symbol, TimeOfDay};
use kiwoom_core::market::MarketRequest;
use kiwoom_core::market::bars::{
    ChartRows, DailyChart, DailyChartResponse, IndexDailyChart, IndexDailyChartResponse, IndexMinuteChart, IndexMinuteChartResponse, IndexMonthlyChart, IndexMonthlyChartResponse, IndexWeeklyChart,
    IndexWeeklyChartResponse, IndexYearlyChart, IndexYearlyChartResponse, MinuteChart, MinuteChartResponse, MonthlyChart, MonthlyChartResponse, PeriodBar, WeeklyChart, WeeklyChartResponse,
    YearlyChart, YearlyChartResponse, parse_chart,
};

use crate::event::MarketQueryError;

use super::{JobStep, MarketAnswer, MarketHttpSpec, encode_json};

const DEFAULT_LIMIT: usize = 500;
const MAX_LIMIT: usize = 1000;
const MAX_BARS_CACHE_SERIES: usize = 64;

#[derive(Clone)]
pub(super) struct Cont;

pub(super) struct CachedSeries {
    pub(super) today: KstDate,
    pub(super) bars: Vec<ConfirmedBar>,
    pub(super) reached_origin: bool,
    pub(super) cont: Option<Cont>,
    pub(super) current: Option<PeriodBar>,
    pub(super) unconfirmed_from: Option<Bucket>,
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
        if !self.series.contains_key(&key) && self.series.len() >= MAX_BARS_CACHE_SERIES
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

pub(super) struct BarsJob {
    key: SeriesKey,
    before: Option<KstTime>,
    limit: usize,
}

impl BarsJob {
    pub(super) fn start(
        now_ms: i64,
        symbol: &str,
        venue: Option<browser_contract::Venue>,
        period: browser_contract::Period,
        before: Option<i64>,
        limit: u32,
        cache: &mut BarsCache,
    ) -> Result<(Self, JobStep), MarketQueryError> {
        let symbol = Symbol::parse(symbol).map_err(|_| MarketQueryError::InvalidRequest)?;
        let feed = Feed::new(symbol, venue.map(Into::into)).ok_or(MarketQueryError::InvalidRequest)?;
        let period = Period::from(period);
        let limit = if limit == 0 { DEFAULT_LIMIT } else { (limit as usize).min(MAX_LIMIT) };
        let before = before.map(KstTime::from_unix);
        let key = SeriesKey { feed, period };
        let now = KstTime::from_unix(now_ms.div_euclid(1000));
        let base = cache.entry_mut(key, now, now_ms).today;
        let spec = build_chart_spec(key, base, None, Priority::Screen, None)?;
        Ok((BarsJob { key, before, limit }, JobStep::Call(spec)))
    }

    pub(super) fn on_answer(&mut self, now_ms: i64, answer: MarketAnswer, cache: &mut BarsCache) -> JobStep {
        let now = KstTime::from_unix(now_ms.div_euclid(1000));
        let rows = match parse_chart_response(self.key, &answer.body) {
            Ok(ChartRows::Rows(rows)) => rows,
            Ok(ChartRows::UnknownSymbol) => return JobStep::Done(Err(MarketQueryError::UnknownSymbol)),
            Err(error) => return JobStep::Done(Err(error)),
        };
        let next = answer.next_key.map(|_| Cont);
        let series = cache.entry_mut(self.key, now, now_ms);
        let (confirmed, current) = split_current(&rows, now);
        series.current = current;
        series.unconfirmed_from = rows.iter().filter(|row| !row.bucket.is_confirmed_at(now)).map(|row| row.bucket).min_by_key(|bucket| bucket.start());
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
        ingest(series, confirmed, next);
        if origin_kept {
            series.reached_origin = true;
            series.cont = None;
        }
        JobStep::Done(build_bars_json(self.key, series, self.before, self.limit))
    }
}

pub(super) fn build_chart_spec(key: SeriesKey, base: KstDate, continue_key: Option<String>, priority: Priority, pin_key: Option<KeyId>) -> Result<MarketHttpSpec, MarketQueryError> {
    let fetch_period = if key.period == Period::Quarter { Period::Month } else { key.period };
    let (api, body) = match (key.feed, fetch_period) {
        (Feed::Stock(code, venue), p @ (Period::M1 | Period::M3 | Period::M5 | Period::M10 | Period::M15 | Period::M30 | Period::M60)) => {
            let req = MinuteChart::new(code, venue, p, base).ok_or(MarketQueryError::InvalidRequest)?;
            (MinuteChart::API_ID, serde_json::to_string(&req).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Stock(code, venue), Period::Day) => (DailyChart::API_ID, serde_json::to_string(&DailyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Stock(code, venue), Period::Week) => (WeeklyChart::API_ID, serde_json::to_string(&WeeklyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Stock(code, venue), Period::Month) => (MonthlyChart::API_ID, serde_json::to_string(&MonthlyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Stock(code, venue), Period::Year) => (YearlyChart::API_ID, serde_json::to_string(&YearlyChart::new(code, venue, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Index(code), p @ (Period::M1 | Period::M3 | Period::M5 | Period::M10 | Period::M15 | Period::M30 | Period::M60)) => {
            let req = IndexMinuteChart::new(code, p, base).ok_or(MarketQueryError::InvalidRequest)?;
            (IndexMinuteChart::API_ID, serde_json::to_string(&req).map_err(|_| MarketQueryError::InvalidRequest)?)
        }
        (Feed::Index(code), Period::Day) => (IndexDailyChart::API_ID, serde_json::to_string(&IndexDailyChart::new(code, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Index(code), Period::Week) => (IndexWeeklyChart::API_ID, serde_json::to_string(&IndexWeeklyChart::new(code, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Index(code), Period::Month) => (IndexMonthlyChart::API_ID, serde_json::to_string(&IndexMonthlyChart::new(code, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (Feed::Index(code), Period::Year) => (IndexYearlyChart::API_ID, serde_json::to_string(&IndexYearlyChart::new(code, base)).map_err(|_| MarketQueryError::InvalidRequest)?),
        (_, Period::Quarter) => return Err(MarketQueryError::InvalidRequest),
    };
    Ok(MarketHttpSpec { api, body, continue_key, priority, pin_key })
}

pub(super) fn parse_chart_response(key: SeriesKey, body: &str) -> Result<ChartRows, MarketQueryError> {
    let fetch_period = if key.period == Period::Quarter { Period::Month } else { key.period };
    let parsed = match (key.feed, fetch_period) {
        (Feed::Stock(_, _), p @ (Period::M1 | Period::M3 | Period::M5 | Period::M10 | Period::M15 | Period::M30 | Period::M60)) => {
            parse_chart(serde_json::from_str::<MinuteChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, p)
        }
        (Feed::Stock(_, _), Period::Day) => parse_chart(serde_json::from_str::<DailyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Day),
        (Feed::Stock(_, _), Period::Week) => parse_chart(serde_json::from_str::<WeeklyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Week),
        (Feed::Stock(_, _), Period::Month) => parse_chart(serde_json::from_str::<MonthlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Month),
        (Feed::Stock(_, _), Period::Year) => parse_chart(serde_json::from_str::<YearlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Year),
        (Feed::Index(_), p @ (Period::M1 | Period::M3 | Period::M5 | Period::M10 | Period::M15 | Period::M30 | Period::M60)) => {
            parse_chart(serde_json::from_str::<IndexMinuteChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, p)
        }
        (Feed::Index(_), Period::Day) => parse_chart(serde_json::from_str::<IndexDailyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Day),
        (Feed::Index(_), Period::Week) => parse_chart(serde_json::from_str::<IndexWeeklyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Week),
        (Feed::Index(_), Period::Month) => parse_chart(serde_json::from_str::<IndexMonthlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Month),
        (Feed::Index(_), Period::Year) => parse_chart(serde_json::from_str::<IndexYearlyChartResponse>(body).map_err(|_| MarketQueryError::BrokerUnavailable)?, Period::Year),
        (_, Period::Quarter) => return Err(MarketQueryError::InvalidRequest),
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
    let (bars, next_before) = window(&series.bars, series.reached_origin, before, limit);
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
