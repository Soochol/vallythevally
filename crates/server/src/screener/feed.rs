use std::collections::HashMap;
use std::sync::Arc;

use domain::{Feed, IndexCode, KstDate, KstTime, Period, SeriesKey, StockCode, TimeOfDay, Venue};
use futures::future::BoxFuture;

use super::store::DayBar;
use super::{Calendar, CalendarSource, CALENDAR_DAYS, CALENDAR_FRESH_SECS};
use crate::bars::{BarError, BarService};
use crate::clock::Clock;
use crate::kiwoom::api::{DailyChart, IndexDailyChart, StockQuotes};
use crate::kiwoom::error::{Failure, Surface};
use crate::kiwoom::rest::{ContKey, KiwoomError, MergeScope, Priority};
use crate::kiwoom::wire::{KrxDayQuote, index_closes, parse_krx_daily, parse_krx_quotes};
use crate::market_source::{KiwoomHandle, ScreenerListing};
use crate::symbols::SymbolDirectory;

pub const MAX_HISTORY_PAGES: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalendarUse {
    Status,
    Update,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DailyCursor {
    pub key: String,
    pub lane: Option<String>,
}

impl DailyCursor {
    pub fn key(key: impl Into<String>) -> Self {
        Self { key: key.into(), lane: None }
    }

    pub fn with_lane(key: impl Into<String>, lane: impl Into<String>) -> Self {
        Self { key: key.into(), lane: Some(lane.into()) }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DailyPage {
    pub bars: Vec<DayBar>,
    pub next: Option<DailyCursor>,
}

pub fn calendar_last_before(days: &[KstDate], day: KstDate) -> Option<KstDate> {
    days.iter().rev().find(|d| **d < day).copied()
}

pub fn calendar_need_day(days: &[KstDate], now: KstTime) -> Option<KstDate> {
    calendar_last_before(days, now.kst_date())
}

pub fn calendar_target(days: &[KstDate], now: KstTime) -> Option<KstDate> {
    let today = now.kst_date();
    let today_confirmed = days.last() == Some(&today) && Period::Day.bucket(KstTime::from_kst_civil(today, TimeOfDay::MIDNIGHT)).is_confirmed_at(now);
    if today_confirmed { Some(today) } else { calendar_need_day(days, now) }
}

pub trait ScreenerFeed: Send + Sync {
    fn listing(&self) -> BoxFuture<'_, Result<Vec<ScreenerListing>, BarError>>;
    fn calendar(&self, using: CalendarUse) -> BoxFuture<'_, Result<Vec<KstDate>, BarError>>;
    fn index_closes_back_to(&self, code: IndexCode, stored_through: Option<KstDate>) -> BoxFuture<'_, Result<Vec<(KstDate, u64)>, BarError>>;
    fn day_quotes<'a>(&'a self, codes: &'a [StockCode], target: KstDate) -> BoxFuture<'a, Result<HashMap<StockCode, KrxDayQuote>, BarError>>;
    fn daily_page<'a>(&'a self, code: StockCode, base: KstDate, cursor: Option<&'a DailyCursor>) -> BoxFuture<'a, Result<Option<DailyPage>, BarError>>;
}

pub struct KiwoomFeed {
    kiwoom: KiwoomHandle,
    bars: Arc<BarService>,
    symbols: Arc<SymbolDirectory>,
    clock: Clock,
    calendar: Arc<tokio::sync::Mutex<Option<Arc<Calendar>>>>,
}

impl KiwoomFeed {
    pub(super) fn new(
        kiwoom: KiwoomHandle,
        bars: Arc<BarService>,
        symbols: Arc<SymbolDirectory>,
        clock: Clock,
        calendar: Arc<tokio::sync::Mutex<Option<Arc<Calendar>>>>,
    ) -> Self {
        Self { kiwoom, bars, symbols, clock, calendar }
    }

    async fn kiwoom_kospi_days_back_to(&self, stored_through: Option<KstDate>) -> Result<Vec<(KstDate, u64)>, BarError> {
        let req = IndexDailyChart::new(IndexCode::KOSPI, self.clock.now().kst_date());
        let mut pages = Vec::new();
        let mut cont = None;
        for _ in 0..MAX_HISTORY_PAGES {
            let page = self.kiwoom.rest()?.call(&req, cont.as_ref(), Priority::Background, MergeScope::default()).await?;
            let days = index_closes(page.body).map_err(|e| BarError::Internal(format!("코스피 일봉 응답을 읽지 못했습니다: {e}")))?;
            let reaches_stored = stored_through.is_some_and(|last| days.first().is_some_and(|(oldest, _)| *oldest <= last));
            pages.push(days);
            cont = page.next;
            if reaches_stored || cont.is_none() {
                let mut days: Vec<(KstDate, u64)> = pages.into_iter().rev().flatten().collect();
                days.dedup_by_key(|(day, _)| *day);
                return Ok(days);
            }
        }
        Err(BarError::Internal(format!("코스피 일봉이 {MAX_HISTORY_PAGES}페이지를 넘어 관측일 달력 받기를 멈췄습니다")))
    }

    async fn source_index_closes_back_to(&self, code: IndexCode, stored_through: Option<KstDate>) -> Result<Vec<(KstDate, u64)>, BarError> {
        let key = SeriesKey { feed: Feed::Index(code), period: Period::Day };
        let base = self.clock.now().kst_date();
        let mut pages = Vec::new();
        let mut cont = None;
        for _ in 0..MAX_HISTORY_PAGES {
            let page = self.bars.source().chart_page(key, base, cont, Priority::Background, MergeScope::default()).await?;
            let days: Vec<(KstDate, u64)> = page.bars.iter().map(|bar| (bar.bucket.start().kst_date(), bar.ohlcv.close().centi())).collect();
            let reaches_stored = stored_through.is_some_and(|last| days.first().is_some_and(|(oldest, _)| *oldest <= last));
            let exhausted = days.is_empty();
            pages.push(days);
            cont = page.next;
            if reaches_stored || exhausted || cont.is_none() {
                let mut closes: Vec<(KstDate, u64)> = pages.into_iter().rev().flatten().collect();
                closes.sort_by_key(|(day, _)| *day);
                closes.dedup_by_key(|(day, _)| *day);
                return Ok(closes);
            }
        }
        if code == IndexCode::KOSPI {
            return Err(BarError::Internal(format!("코스피 일봉이 {MAX_HISTORY_PAGES}페이지를 넘어 관측일 달력 받기를 멈췄습니다")));
        }
        let mut closes: Vec<(KstDate, u64)> = pages.into_iter().rev().flatten().collect();
        closes.sort_by_key(|(day, _)| *day);
        closes.dedup_by_key(|(day, _)| *day);
        Ok(closes)
    }
}

impl ScreenerFeed for KiwoomFeed {
    fn listing(&self) -> BoxFuture<'_, Result<Vec<ScreenerListing>, BarError>> {
        Box::pin(async move {
            let directory = self.symbols.ready(&self.kiwoom.rest()?).await?;
            Ok(directory.screener_listing().to_vec())
        })
    }

    fn calendar(&self, using: CalendarUse) -> BoxFuture<'_, Result<Vec<KstDate>, BarError>> {
        Box::pin(async move {
            let calendar = fetch_or_cached_calendar(&self.bars, &self.clock, &self.calendar, using).await?;
            Ok(calendar.days.clone())
        })
    }

    fn index_closes_back_to(&self, code: IndexCode, stored_through: Option<KstDate>) -> BoxFuture<'_, Result<Vec<(KstDate, u64)>, BarError>> {
        Box::pin(async move {
            if code == IndexCode::KOSPI && self.kiwoom.kis_receiving_instead().is_none() {
                return self.kiwoom_kospi_days_back_to(stored_through).await;
            }
            self.source_index_closes_back_to(code, stored_through).await
        })
    }

    fn day_quotes<'a>(&'a self, codes: &'a [StockCode], _target: KstDate) -> BoxFuture<'a, Result<HashMap<StockCode, KrxDayQuote>, BarError>> {
        Box::pin(async move {
            if codes.is_empty() {
                return Ok(HashMap::new());
            }
            let req = StockQuotes::new(codes, Venue::Krx).expect("chunks는 1~MAX개다");
            let page = self.kiwoom.rest()?.call(&req, None, Priority::Background, MergeScope::default()).await?;
            Ok(parse_krx_quotes(page.body).into_iter().map(|q| (q.code, q)).collect())
        })
    }

    fn daily_page<'a>(&'a self, code: StockCode, base: KstDate, cursor: Option<&'a DailyCursor>) -> BoxFuture<'a, Result<Option<DailyPage>, BarError>> {
        Box::pin(async move {
            let req = DailyChart::new(code, Venue::Krx, base);
            let cont = cursor.map(|c| ContKey::new(&c.key));
            let page = match self.kiwoom.rest()?.call(&req, cont.as_ref(), Priority::Background, MergeScope::default()).await {
                Ok(page) => page,
                Err(e) if unknown_symbol(&e) => return Ok(None),
                Err(e) => return Err(e.into()),
            };
            let Some(daily) = parse_krx_daily(page.body) else {
                return Ok(None);
            };
            for row in &daily.unreadable {
                tracing::warn!(code = code.as_str(), dt = %row.dt, reason = %row.reason, "키움 일봉 행을 읽지 못해 그 행만 빼고 받습니다");
            }
            let bars = daily.rows.into_iter().map(|r| DayBar { day: r.day, ohlcv: r.ohlcv, traded: r.traded }).collect();
            Ok(Some(DailyPage { bars, next: page.next.map(|c| DailyCursor::key(c.as_str())) }))
        })
    }
}

pub(super) async fn fetch_calendar(bars: &BarService, clock: &Clock, priority: Priority) -> Result<Arc<Calendar>, BarError> {
    let now = clock.now();
    let page = bars.page_with(SeriesKey { feed: Feed::Index(IndexCode::KOSPI), period: Period::Day }, None, CALENDAR_DAYS, priority).await?;
    let days = page.bars.iter().map(|b| b.bucket).chain(page.current.map(|c| c.bucket)).map(|b| b.start().kst_date()).collect();
    Ok(Arc::new(Calendar { fetched_at: now, days, source: CalendarSource::Broker }))
}

pub(super) async fn fetch_or_cached_calendar(
    bars: &BarService,
    clock: &Clock,
    cache: &tokio::sync::Mutex<Option<Arc<Calendar>>>,
    using: CalendarUse,
) -> Result<Arc<Calendar>, BarError> {
    if using == CalendarUse::Update {
        let calendar = fetch_calendar(bars, clock, Priority::Background).await?;
        *cache.lock().await = Some(calendar.clone());
        return Ok(calendar);
    }
    let mut cached = cache.lock().await;
    let now = clock.now();
    if let Some(c) = cached.as_ref().filter(|c| c.source == CalendarSource::Broker && c.fetched_at.kst_date() == now.kst_date() && now.unix() - c.fetched_at.unix() < CALENDAR_FRESH_SECS) {
        return Ok(c.clone());
    }
    let calendar = fetch_calendar(bars, clock, Priority::Screen).await?;
    *cached = Some(calendar.clone());
    Ok(calendar)
}

fn unknown_symbol(e: &KiwoomError) -> bool {
    e.failure().map(Failure::surface) == Some(Surface::UnknownSymbol)
}
