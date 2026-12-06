use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use domain::{Feed, KstDate, KstTime, StockCode, Venue};
use futures::stream::{self, StreamExt};
use server::history::{
    CreditDay, DailyBar, DataKind, FillBound, ForeignHoldingDay, HistoryWriter, InvestorDay, MinuteBar, MinuteDay, MinuteOfDay, ProgramDay, Series,
};
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::adjust::{RebuildFailure, detect_daily_mismatch, process_pending_adjustments, record_detected_adjustment};
use crate::history::client::FetchError;
use crate::history::run::{FetchContext, UniverseStock, kind_name};
use crate::history::schedule::{in_working_window, observation_days_between, retry_delay_for_attempt};
use crate::history::status::{KindProgress, NightlyStatus};
use crate::history::wire::{
    HistoryCursor, HistoryFetchRequest, HistoryPayload, HistoryRequestKind, WireInvestorSide, WireInvestorUnit, WireMarket, WireVenue,
};
use crate::history::{INDEX_CODES, ROWS_PER_PAGE_KA20005};

const MAX_LANE_LOST_RESTARTS: usize = 3;
const MINUTE_PAGE_ROWS: usize = 900;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct InvestorScanKey {
    pub market: u8,
    pub venue: u8,
    pub side: u8,
    pub unit: u8,
}

impl InvestorScanKey {
    fn all() -> Vec<Self> {
        let mut keys = Vec::with_capacity(16);
        for market in 0..2u8 {
            for venue in 0..2u8 {
                for side in 0..2u8 {
                    for unit in 0..2u8 {
                        keys.push(Self { market, venue, side, unit });
                    }
                }
            }
        }
        keys
    }

    fn wire_market(self) -> WireMarket {
        if self.market == 0 { WireMarket::Kospi } else { WireMarket::Kosdaq }
    }

    fn wire_venue(self) -> WireVenue {
        if self.venue == 0 { WireVenue::Krx } else { WireVenue::Combined }
    }

    fn venue(self) -> Venue {
        if self.venue == 0 { Venue::Krx } else { Venue::Combined }
    }

    fn wire_side(self) -> WireInvestorSide {
        if self.side == 0 { WireInvestorSide::Buy } else { WireInvestorSide::Sell }
    }

    fn wire_unit(self) -> WireInvestorUnit {
        if self.unit == 0 { WireInvestorUnit::Amount } else { WireInvestorUnit::Quantity }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct ProgramScanKey {
    pub market: u8,
    pub venue: u8,
}

impl ProgramScanKey {
    fn all() -> Vec<Self> {
        let mut keys = Vec::with_capacity(4);
        for market in 0..2u8 {
            for venue in 0..2u8 {
                keys.push(Self { market, venue });
            }
        }
        keys
    }

    fn wire_market(self) -> WireMarket {
        if self.market == 0 { WireMarket::Kospi } else { WireMarket::Kosdaq }
    }

    fn wire_venue(self) -> WireVenue {
        if self.venue == 0 { WireVenue::Krx } else { WireVenue::Combined }
    }

    fn venue(self) -> Venue {
        if self.venue == 0 { Venue::Krx } else { Venue::Combined }
    }
}

#[derive(Debug, Clone)]
pub enum FailedTargets {
    Feeds(BTreeSet<Feed>),
    InvestorScans(BTreeSet<InvestorScanKey>),
    StockVenues(BTreeSet<(StockCode, Venue)>),
    ProgramScans(BTreeSet<ProgramScanKey>),
    Stocks(BTreeSet<StockCode>),
}

#[derive(Debug, Clone)]
pub struct KindRetry {
    pub failed: FailedTargets,
    pub attempt: u32,
    pub next_retry_at: KstTime,
}

#[derive(Debug, Default, Clone)]
pub struct NightlyRetryState {
    entries: BTreeMap<(KstDate, DataKind), KindRetry>,
}

impl NightlyRetryState {
    pub fn earliest_retry_at(&self) -> Option<KstTime> {
        self.entries.values().map(|entry| entry.next_retry_at).min()
    }

    fn get(&self, day: KstDate, kind: DataKind) -> Option<&KindRetry> {
        self.entries.get(&(day, kind))
    }

    fn clear(&mut self, day: KstDate, kind: DataKind) {
        self.entries.remove(&(day, kind));
    }

    fn record_failure(&mut self, day: KstDate, kind: DataKind, failed: FailedTargets, now: KstTime) -> KstTime {
        let prev_attempt = self.entries.get(&(day, kind)).map(|entry| entry.attempt);
        let delay_attempt = prev_attempt.unwrap_or(0);
        let delay = retry_delay_for_attempt(delay_attempt);
        let next_retry_at = now.plus_secs(delay.as_secs() as i64);
        self.entries.insert(
            (day, kind),
            KindRetry {
                failed,
                attempt: delay_attempt.saturating_add(1),
                next_retry_at,
            },
        );
        next_retry_at
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NightlyOutcome {
    Done {
        nightly: NightlyStatus,
        next_retry_at: Option<KstTime>,
        last_error: Option<String>,
    },
    DailyLimitReached(String),
    WindowClosed,
    Shutdown,
}

#[derive(Debug)]
enum TargetError {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
    Failed(String),
}

pub fn unsealed_days(seals: &BTreeMap<DataKind, KstDate>, calendar: &Calendar, latest: KstDate) -> Vec<KstDate> {
    if seals.is_empty() {
        return vec![latest];
    }
    let min_sealed = seals.values().copied().min().unwrap();
    let all_sealed = DataKind::ALL.iter().all(|kind| seals.contains_key(kind));
    if all_sealed {
        observation_days_between(calendar, min_sealed, latest)
    } else {
        let mut days = Vec::new();
        if min_sealed <= latest {
            days.push(min_sealed);
        }
        days.extend(observation_days_between(calendar, min_sealed, latest));
        days
    }
}

fn all_ohlcv_feeds(universe: &[UniverseStock]) -> Vec<Feed> {
    let mut feeds = Vec::with_capacity(universe.len() * 2 + INDEX_CODES.len());
    for stock in universe {
        feeds.push(Feed::Stock(stock.code, Venue::Krx));
        if stock.nxt_enabled {
            feeds.push(Feed::Stock(stock.code, Venue::Combined));
            feeds.push(Feed::Stock(stock.code, Venue::Nxt));
        }
    }
    for index in INDEX_CODES {
        feeds.push(Feed::Index(index));
    }
    feeds
}

fn all_investor_or_program_series(universe: &[UniverseStock]) -> Vec<(StockCode, Venue)> {
    let mut out = Vec::with_capacity(universe.len() * 2);
    for stock in universe {
        out.push((stock.code, Venue::Krx));
        if stock.nxt_enabled {
            out.push((stock.code, Venue::Combined));
        }
    }
    out
}

fn check_can_continue(calendar: &Calendar, ctx: &FetchContext<'_>, shutdown: &watch::Receiver<bool>, aborted: &AtomicBool) -> Result<(), TargetError> {
    if aborted.load(Ordering::Relaxed) {
        return Err(TargetError::WindowClosed);
    }
    if *shutdown.borrow() {
        return Err(TargetError::Shutdown);
    }
    if !in_working_window(calendar, ctx.clock.now()) {
        return Err(TargetError::WindowClosed);
    }
    Ok(())
}

async fn fetch_daily_for_feed(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    feed: Feed,
    target_day: KstDate,
    latest_closed_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<DailyBar>, TargetError> {
    let kind = match feed {
        Feed::Stock(code, venue) => HistoryRequestKind::Daily {
            code: code.as_str().to_owned(),
            venue: venue.into(),
            base: latest_closed_day.yyyymmdd(),
        },
        Feed::Index(code) => HistoryRequestKind::IndexDaily {
            code: code.as_str().to_owned(),
            base: target_day.yyyymmdd(),
        },
    };
    let single_page = matches!(feed, Feed::Index(_)) || target_day == latest_closed_day;
    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut by_day: BTreeMap<KstDate, DailyBar> = BTreeMap::new();
        loop {
            check_can_continue(calendar, ctx, &shutdown, aborted)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, &mut shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
                        other => return Err(TargetError::Failed(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
                    };
                    let mut oldest_in_page: Option<KstDate> = None;
                    for wire_row in rows {
                        let bar = DailyBar::try_from(wire_row).map_err(TargetError::Failed)?;
                        oldest_in_page = Some(oldest_in_page.map_or(bar.day, |prev| prev.min(bar.day)));
                        by_day.entry(bar.day).or_insert(bar);
                    }
                    if single_page
                        || empty_response
                        || response.next.is_none()
                        || oldest_in_page.is_some_and(|oldest| oldest <= target_day)
                    {
                        return Ok(by_day.into_values().collect());
                    }
                    cursor = response.next;
                }
                Err(FetchError::UnknownSymbol) => return Ok(Vec::new()),
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(TargetError::DailyLimit(msg)),
                Err(err) => return Err(TargetError::Failed(err.to_string())),
            }
        }
    }
    Err(TargetError::Failed("일봉 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn fetch_minute_for_feed(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    feed: Feed,
    target_day: KstDate,
    latest_closed_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Option<MinuteDay>, TargetError> {
    let (kind, page_limit) = match feed {
        Feed::Stock(code, venue) => (
            HistoryRequestKind::Minute {
                code: code.as_str().to_owned(),
                venue: venue.into(),
                base: latest_closed_day.yyyymmdd(),
            },
            MINUTE_PAGE_ROWS,
        ),
        Feed::Index(code) => (
            HistoryRequestKind::IndexMinute {
                code: code.as_str().to_owned(),
                base: target_day.yyyymmdd(),
            },
            ROWS_PER_PAGE_KA20005,
        ),
    };
    let same_day_base = matches!(feed, Feed::Index(_)) || target_day == latest_closed_day;
    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut bars_for_day: BTreeMap<MinuteOfDay, MinuteBar> = BTreeMap::new();
        loop {
            check_can_continue(calendar, ctx, &shutdown, aborted)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, &mut shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::Minute { rows, empty_response } => (rows, empty_response),
                        other => return Err(TargetError::Failed(format!("예상치 못한 분봉 응답 형식: {other:?}"))),
                    };
                    let mut oldest_in_page: Option<KstDate> = None;
                    for wire_row in rows {
                        let (day, bar) = <(KstDate, MinuteBar)>::try_from(wire_row).map_err(TargetError::Failed)?;
                        oldest_in_page = Some(oldest_in_page.map_or(day, |prev| prev.min(day)));
                        if day == target_day {
                            bars_for_day.entry(bar.minute()).or_insert(bar);
                        }
                    }
                    let done = empty_response
                        || response.next.is_none()
                        || oldest_in_page.is_some_and(|oldest| oldest < target_day)
                        || (same_day_base && response.raw_row_count < page_limit);
                    if done {
                        if bars_for_day.is_empty() {
                            return Ok(None);
                        }
                        let bars: Vec<MinuteBar> = bars_for_day.into_values().collect();
                        let minute_day = MinuteDay::new(target_day, bars).map_err(|err| TargetError::Failed(err.to_string()))?;
                        return Ok(Some(minute_day));
                    }
                    cursor = response.next;
                }
                Err(FetchError::UnknownSymbol) => return Ok(None),
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(TargetError::DailyLimit(msg)),
                Err(err) => return Err(TargetError::Failed(err.to_string())),
            }
        }
    }
    Err(TargetError::Failed("분봉 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn fetch_investor_scan(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    scan: InvestorScanKey,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<(StockCode, InvestorDay)>, TargetError> {
    let kind = HistoryRequestKind::InvestorAfterClose {
        market: scan.wire_market(),
        venue: scan.wire_venue(),
        day: target_day.yyyymmdd(),
        side: scan.wire_side(),
        unit: scan.wire_unit(),
    };
    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut out = Vec::new();
        loop {
            check_can_continue(calendar, ctx, &shutdown, aborted)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, &mut shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::InvestorAfterClose { rows, empty_response } => (rows, empty_response),
                        other => return Err(TargetError::Failed(format!("예상치 못한 장마감 투자자 응답 형식: {other:?}"))),
                    };
                    for wire_row in rows {
                        let parsed = <(StockCode, InvestorDay)>::try_from(wire_row).map_err(TargetError::Failed)?;
                        out.push(parsed);
                    }
                    if empty_response || response.next.is_none() {
                        return Ok(out);
                    }
                    cursor = response.next;
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(TargetError::DailyLimit(msg)),
                Err(err) => return Err(TargetError::Failed(err.to_string())),
            }
        }
    }
    Err(TargetError::Failed("장마감 투자자 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn fetch_past_investor_for_stock(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    code: StockCode,
    venue: Venue,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<InvestorDay>, TargetError> {
    let combos = [
        (WireInvestorSide::Buy, WireInvestorUnit::Amount),
        (WireInvestorSide::Buy, WireInvestorUnit::Quantity),
        (WireInvestorSide::Sell, WireInvestorUnit::Amount),
        (WireInvestorSide::Sell, WireInvestorUnit::Quantity),
    ];
    let mut collected = Vec::new();
    for (side, unit) in combos {
        let kind = HistoryRequestKind::InvestorHistory {
            code: code.as_str().to_owned(),
            venue: venue.into(),
            dt: target_day.yyyymmdd(),
            side,
            unit,
        };
        let mut found_for_combo = false;
        for attempt in 0..=MAX_LANE_LOST_RESTARTS {
            let mut cursor: Option<HistoryCursor> = None;
            let mut combo_rows = Vec::new();
            let mut restart = false;
            loop {
                check_can_continue(calendar, ctx, &shutdown, aborted)?;
                let req = HistoryFetchRequest { kind: kind.clone(), cursor };
                match ctx.fetch(&req, &mut shutdown).await {
                    Ok(response) => {
                        let (rows, empty_response) = match response.payload {
                            HistoryPayload::InvestorHistory { rows, empty_response } => (rows, empty_response),
                            other => return Err(TargetError::Failed(format!("예상치 못한 투자자 이력 응답 형식: {other:?}"))),
                        };
                        let mut oldest_in_page: Option<KstDate> = None;
                        for wire_row in rows {
                            let row = InvestorDay::try_from(wire_row).map_err(TargetError::Failed)?;
                            oldest_in_page = Some(oldest_in_page.map_or(row.day, |prev| prev.min(row.day)));
                            if row.day == target_day {
                                combo_rows.push(row);
                            }
                        }
                        if empty_response
                            || response.next.is_none()
                            || oldest_in_page.is_some_and(|oldest| oldest <= target_day)
                        {
                            collected.extend(combo_rows);
                            found_for_combo = true;
                            break;
                        }
                        cursor = response.next;
                    }
                    Err(FetchError::UnknownSymbol) => {
                        found_for_combo = true;
                        break;
                    }
                    Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => {
                        restart = true;
                        break;
                    }
                    Err(FetchError::DailyLimit(msg)) => return Err(TargetError::DailyLimit(msg)),
                    Err(err) => return Err(TargetError::Failed(err.to_string())),
                }
            }
            if !restart {
                break;
            }
        }
        if !found_for_combo {
            return Err(TargetError::Failed("투자자 이력 연속조회 재시도 한도를 넘었습니다".to_owned()));
        }
    }
    Ok(collected)
}

async fn fetch_program_scan(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    scan: ProgramScanKey,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<(StockCode, ProgramDay)>, TargetError> {
    let kind = HistoryRequestKind::ProgramDaily {
        market: scan.wire_market(),
        venue: scan.wire_venue(),
        dt: target_day.yyyymmdd(),
    };
    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut out = Vec::new();
        loop {
            check_can_continue(calendar, ctx, &shutdown, aborted)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, &mut shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::ProgramDaily { rows, empty_response } => (rows, empty_response),
                        other => return Err(TargetError::Failed(format!("예상치 못한 프로그램 응답 형식: {other:?}"))),
                    };
                    for wire_row in rows {
                        let parsed = <(StockCode, ProgramDay)>::try_from(wire_row).map_err(TargetError::Failed)?;
                        out.push(parsed);
                    }
                    if empty_response || response.next.is_none() {
                        return Ok(out);
                    }
                    cursor = response.next;
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(TargetError::DailyLimit(msg)),
                Err(err) => return Err(TargetError::Failed(err.to_string())),
            }
        }
    }
    Err(TargetError::Failed("프로그램 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn fetch_foreign_for_stock(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    code: StockCode,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Option<ForeignHoldingDay>, TargetError> {
    let kind = HistoryRequestKind::ForeignHolding { code: code.as_str().to_owned() };
    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut matched: Option<ForeignHoldingDay> = None;
        loop {
            check_can_continue(calendar, ctx, &shutdown, aborted)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, &mut shutdown).await {
                Ok(response) => {
                    ctx.record_ka10008_page_rows(response.raw_row_count);
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::ForeignHolding { rows, empty_response } => (rows, empty_response),
                        other => return Err(TargetError::Failed(format!("예상치 못한 외국인보유 응답 형식: {other:?}"))),
                    };
                    let mut oldest_in_page: Option<KstDate> = None;
                    for wire_row in rows {
                        let row = ForeignHoldingDay::try_from(wire_row).map_err(TargetError::Failed)?;
                        oldest_in_page = Some(oldest_in_page.map_or(row.day, |prev| prev.min(row.day)));
                        if row.day == target_day && matched.is_none() {
                            matched = Some(row);
                        }
                    }
                    if empty_response
                        || response.next.is_none()
                        || oldest_in_page.is_some_and(|oldest| oldest <= target_day)
                    {
                        return Ok(matched);
                    }
                    cursor = response.next;
                }
                Err(FetchError::UnknownSymbol) => return Ok(None),
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(TargetError::DailyLimit(msg)),
                Err(err) => return Err(TargetError::Failed(err.to_string())),
            }
        }
    }
    Err(TargetError::Failed("외국인보유 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn fetch_credit_for_stock(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    code: StockCode,
    target_day: KstDate,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Option<CreditDay>, TargetError> {
    let kind = HistoryRequestKind::CreditBalance {
        code: code.as_str().to_owned(),
        qry_dt: target_day.yyyymmdd(),
    };
    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut matched: Option<CreditDay> = None;
        loop {
            check_can_continue(calendar, ctx, &shutdown, aborted)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, &mut shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::CreditBalance { rows, empty_response } => (rows, empty_response),
                        other => return Err(TargetError::Failed(format!("예상치 못한 신용잔고 응답 형식: {other:?}"))),
                    };
                    let mut oldest_in_page: Option<KstDate> = None;
                    for wire_row in rows {
                        let row = CreditDay::try_from(wire_row).map_err(TargetError::Failed)?;
                        oldest_in_page = Some(oldest_in_page.map_or(row.day, |prev| prev.min(row.day)));
                        if row.day == target_day && matched.is_none() {
                            matched = Some(row);
                        }
                    }
                    if empty_response
                        || response.next.is_none()
                        || oldest_in_page.is_some_and(|oldest| oldest <= target_day)
                    {
                        return Ok(matched);
                    }
                    cursor = response.next;
                }
                Err(FetchError::UnknownSymbol) => return Ok(None),
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(TargetError::DailyLimit(msg)),
                Err(err) => return Err(TargetError::Failed(err.to_string())),
            }
        }
    }
    Err(TargetError::Failed("신용잔고 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

enum StepStop {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
}

#[allow(clippy::too_many_arguments)]
pub async fn run_nightly_pass(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    universe: &[UniverseStock],
    latest_closed_day: KstDate,
    retry_state: &mut NightlyRetryState,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<NightlyOutcome, String> {
    let mut seals = writer.reader().seals().await.map_err(|err| err.to_string())?;
    let days = unsealed_days(&seals, calendar, latest_closed_day);
    let mut status = NightlyStatus::default();
    if days.is_empty() {
        return Ok(NightlyOutcome::Done {
            nightly: status,
            next_retry_at: retry_state.earliest_retry_at(),
            last_error: None,
        });
    }

    let universe_nxt_map: HashMap<StockCode, bool> = universe.iter().map(|stock| (stock.code, stock.nxt_enabled)).collect();
    let mut blocked_kinds: BTreeSet<DataKind> = BTreeSet::new();
    let mut last_error: Option<String> = None;

    for target_day in days {
        if *shutdown.borrow() {
            return Ok(NightlyOutcome::Shutdown);
        }
        if !in_working_window(calendar, ctx.clock.now()) {
            return Ok(NightlyOutcome::WindowClosed);
        }

        status.target_day = Some(target_day.yyyymmdd());
        status.kinds.clear();
        let mut completed_kinds: Vec<DataKind> = Vec::new();
        let bound = FillBound { filled_from: target_day, earliest: None };

        let kind_eligible = |kind: DataKind, seals: &BTreeMap<DataKind, KstDate>, blocked: &BTreeSet<DataKind>, retry: &NightlyRetryState| -> bool {
            if blocked.contains(&kind) {
                return false;
            }
            if seals.get(&kind).is_some_and(|&sealed| sealed >= target_day) {
                return false;
            }
            if let Some(entry) = retry.get(target_day, kind)
                && ctx.clock.now() < entry.next_retry_at
            {
                return false;
            }
            true
        };

        for kind in DataKind::ALL {
            if let Some(entry) = retry_state.get(target_day, kind)
                && ctx.clock.now() < entry.next_retry_at
            {
                blocked_kinds.insert(kind);
            }
        }

        if kind_eligible(DataKind::Daily, &seals, &blocked_kinds, retry_state) {
            let targets: Vec<Feed> = match retry_state.get(target_day, DataKind::Daily) {
                Some(KindRetry { failed: FailedTargets::Feeds(failed), .. }) => failed.iter().copied().collect(),
                _ => all_ohlcv_feeds(universe),
            };
            let mut progress = KindProgress { total: targets.len(), ..KindProgress::default() };
            let mut failed_feeds = BTreeSet::new();
            let aborted = Arc::new(AtomicBool::new(false));
            let mut stop: Option<StepStop> = None;

            let mut results = stream::iter(targets)
                .map(|feed| {
                    let rx = shutdown.clone();
                    let aborted = Arc::clone(&aborted);
                    async move {
                        let res = fetch_daily_for_feed(ctx, calendar, feed, target_day, latest_closed_day, rx, &aborted).await;
                        (feed, res)
                    }
                })
                .buffer_unordered(ctx.max_in_flight);

            while let Some((feed, result)) = results.next().await {
                match result {
                    Ok(bars) => {
                        if let Feed::Stock(code, _) = feed
                            && let Some(oldest) = bars.iter().map(|bar| bar.day).min()
                            && oldest < target_day
                        {
                            let stored = writer
                                .stored_daily_bars(feed, oldest, target_day.add_days(-1))
                                .await
                                .map_err(|err| err.to_string())?;
                            if let Some((adjustment_day, ratio)) = detect_daily_mismatch(&stored, &bars, target_day) {
                                let _ = record_detected_adjustment(writer, code, adjustment_day, ratio, target_day)
                                    .await
                                    .map_err(|err| err.to_string())?;
                            }
                        }
                        if let Some(bar) = bars.into_iter().find(|bar| bar.day == target_day) {
                            writer.put_daily_bars_and_extend(feed, &[bar], bound).await.map_err(|err| err.to_string())?;
                        } else {
                            writer.extend_fill(Series::Daily(feed), bound).await.map_err(|err| err.to_string())?;
                            progress.missing_day += 1;
                        }
                        progress.done += 1;
                    }
                    Err(TargetError::DailyLimit(msg)) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::DailyLimit(msg));
                    }
                    Err(TargetError::Shutdown) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::Shutdown);
                    }
                    Err(TargetError::WindowClosed) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::WindowClosed);
                    }
                    Err(TargetError::Failed(msg)) => {
                        last_error = Some(msg);
                        progress.failed += 1;
                        failed_feeds.insert(feed);
                    }
                }
            }
            status.kinds.insert(kind_name(DataKind::Daily).to_owned(), progress);
            if let Some(stop) = stop {
                return Ok(match stop {
                    StepStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
                    StepStop::WindowClosed => NightlyOutcome::WindowClosed,
                    StepStop::Shutdown => NightlyOutcome::Shutdown,
                });
            }
            if failed_feeds.is_empty() {
                completed_kinds.push(DataKind::Daily);
            } else {
                retry_state.record_failure(target_day, DataKind::Daily, FailedTargets::Feeds(failed_feeds), ctx.clock.now());
                blocked_kinds.insert(DataKind::Daily);
            }
        }

        if kind_eligible(DataKind::Minute, &seals, &blocked_kinds, retry_state) {
            let targets: Vec<Feed> = match retry_state.get(target_day, DataKind::Minute) {
                Some(KindRetry { failed: FailedTargets::Feeds(failed), .. }) => failed.iter().copied().collect(),
                _ => all_ohlcv_feeds(universe),
            };
            let mut progress = KindProgress { total: targets.len(), ..KindProgress::default() };
            let mut failed_feeds = BTreeSet::new();
            let aborted = Arc::new(AtomicBool::new(false));
            let mut stop: Option<StepStop> = None;

            let mut results = stream::iter(targets)
                .map(|feed| {
                    let rx = shutdown.clone();
                    let aborted = Arc::clone(&aborted);
                    async move {
                        let res = fetch_minute_for_feed(ctx, calendar, feed, target_day, latest_closed_day, rx, &aborted).await;
                        (feed, res)
                    }
                })
                .buffer_unordered(ctx.max_in_flight);

            while let Some((feed, result)) = results.next().await {
                match result {
                    Ok(Some(minute_day)) => {
                        writer
                            .put_minute_days_and_extend(feed, &[minute_day], bound)
                            .await
                            .map_err(|err| err.to_string())?;
                        progress.done += 1;
                    }
                    Ok(None) => {
                        writer.extend_fill(Series::Minute(feed), bound).await.map_err(|err| err.to_string())?;
                        progress.missing_day += 1;
                        progress.done += 1;
                    }
                    Err(TargetError::DailyLimit(msg)) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::DailyLimit(msg));
                    }
                    Err(TargetError::Shutdown) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::Shutdown);
                    }
                    Err(TargetError::WindowClosed) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::WindowClosed);
                    }
                    Err(TargetError::Failed(msg)) => {
                        last_error = Some(msg);
                        progress.failed += 1;
                        failed_feeds.insert(feed);
                    }
                }
            }
            status.kinds.insert(kind_name(DataKind::Minute).to_owned(), progress);
            if let Some(stop) = stop {
                return Ok(match stop {
                    StepStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
                    StepStop::WindowClosed => NightlyOutcome::WindowClosed,
                    StepStop::Shutdown => NightlyOutcome::Shutdown,
                });
            }
            if failed_feeds.is_empty() {
                completed_kinds.push(DataKind::Minute);
            } else {
                retry_state.record_failure(target_day, DataKind::Minute, FailedTargets::Feeds(failed_feeds), ctx.clock.now());
                blocked_kinds.insert(DataKind::Minute);
            }
        }

        if kind_eligible(DataKind::Investor, &seals, &blocked_kinds, retry_state) {
            if target_day == latest_closed_day {
                let scans: Vec<InvestorScanKey> = match retry_state.get(target_day, DataKind::Investor) {
                    Some(KindRetry { failed: FailedTargets::InvestorScans(failed), .. }) => failed.iter().copied().collect(),
                    _ => InvestorScanKey::all(),
                };
                let mut progress = KindProgress { total: scans.len(), ..KindProgress::default() };
                let mut failed_scans = BTreeSet::new();
                let aborted = Arc::new(AtomicBool::new(false));
                let mut stop: Option<StepStop> = None;

                let mut results = stream::iter(scans)
                    .map(|scan| {
                        let rx = shutdown.clone();
                        let aborted = Arc::clone(&aborted);
                        async move {
                            let res = fetch_investor_scan(ctx, calendar, scan, target_day, rx, &aborted).await;
                            (scan, res)
                        }
                    })
                    .buffer_unordered(ctx.max_in_flight);

                while let Some((scan, result)) = results.next().await {
                    match result {
                        Ok(rows) => {
                            let venue = scan.venue();
                            let filtered: Vec<(StockCode, Venue, InvestorDay)> = rows
                                .into_iter()
                                .filter(|(code, _)| match universe_nxt_map.get(code) {
                                    Some(&nxt) => venue == Venue::Krx || nxt,
                                    None => false,
                                })
                                .map(|(code, row)| (code, venue, row))
                                .collect();
                            if !filtered.is_empty() {
                                writer.put_investor_days_batch(&filtered).await.map_err(|err| err.to_string())?;
                            }
                            progress.done += 1;
                        }
                        Err(TargetError::DailyLimit(msg)) => {
                            aborted.store(true, Ordering::Relaxed);
                            stop = Some(StepStop::DailyLimit(msg));
                        }
                        Err(TargetError::Shutdown) => {
                            aborted.store(true, Ordering::Relaxed);
                            stop = Some(StepStop::Shutdown);
                        }
                        Err(TargetError::WindowClosed) => {
                            aborted.store(true, Ordering::Relaxed);
                            stop = Some(StepStop::WindowClosed);
                        }
                        Err(TargetError::Failed(msg)) => {
                            last_error = Some(msg);
                            progress.failed += 1;
                            failed_scans.insert(scan);
                        }
                    }
                }
                status.kinds.insert(kind_name(DataKind::Investor).to_owned(), progress);
                if let Some(stop) = stop {
                    return Ok(match stop {
                        StepStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
                        StepStop::WindowClosed => NightlyOutcome::WindowClosed,
                        StepStop::Shutdown => NightlyOutcome::Shutdown,
                    });
                }
                if failed_scans.is_empty() {
                    let fills: Vec<(Series, FillBound)> = all_investor_or_program_series(universe)
                        .into_iter()
                        .map(|(code, venue)| (Series::Investor(code, venue), bound))
                        .collect();
                    writer.extend_fill_batch(&fills).await.map_err(|err| err.to_string())?;
                    completed_kinds.push(DataKind::Investor);
                } else {
                    retry_state.record_failure(target_day, DataKind::Investor, FailedTargets::InvestorScans(failed_scans), ctx.clock.now());
                    blocked_kinds.insert(DataKind::Investor);
                }
            } else {
                let targets: Vec<(StockCode, Venue)> = match retry_state.get(target_day, DataKind::Investor) {
                    Some(KindRetry { failed: FailedTargets::StockVenues(failed), .. }) => failed.iter().copied().collect(),
                    _ => all_investor_or_program_series(universe),
                };
                let mut progress = KindProgress { total: targets.len(), ..KindProgress::default() };
                let mut failed_targets = BTreeSet::new();
                let aborted = Arc::new(AtomicBool::new(false));
                let mut stop: Option<StepStop> = None;

                let mut results = stream::iter(targets)
                    .map(|(code, venue)| {
                        let rx = shutdown.clone();
                        let aborted = Arc::clone(&aborted);
                        async move {
                            let res = fetch_past_investor_for_stock(ctx, calendar, code, venue, target_day, rx, &aborted).await;
                            ((code, venue), res)
                        }
                    })
                    .buffer_unordered(ctx.max_in_flight);

                while let Some(((code, venue), result)) = results.next().await {
                    match result {
                        Ok(rows) => {
                            if rows.is_empty() {
                                writer.extend_fill(Series::Investor(code, venue), bound).await.map_err(|err| err.to_string())?;
                                progress.missing_day += 1;
                            } else {
                                writer
                                    .put_investor_days_and_extend(code, venue, &rows, bound)
                                    .await
                                    .map_err(|err| err.to_string())?;
                            }
                            progress.done += 1;
                        }
                        Err(TargetError::DailyLimit(msg)) => {
                            aborted.store(true, Ordering::Relaxed);
                            stop = Some(StepStop::DailyLimit(msg));
                        }
                        Err(TargetError::Shutdown) => {
                            aborted.store(true, Ordering::Relaxed);
                            stop = Some(StepStop::Shutdown);
                        }
                        Err(TargetError::WindowClosed) => {
                            aborted.store(true, Ordering::Relaxed);
                            stop = Some(StepStop::WindowClosed);
                        }
                        Err(TargetError::Failed(msg)) => {
                            last_error = Some(msg);
                            progress.failed += 1;
                            failed_targets.insert((code, venue));
                        }
                    }
                }
                status.kinds.insert(kind_name(DataKind::Investor).to_owned(), progress);
                if let Some(stop) = stop {
                    return Ok(match stop {
                        StepStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
                        StepStop::WindowClosed => NightlyOutcome::WindowClosed,
                        StepStop::Shutdown => NightlyOutcome::Shutdown,
                    });
                }
                if failed_targets.is_empty() {
                    completed_kinds.push(DataKind::Investor);
                } else {
                    retry_state.record_failure(target_day, DataKind::Investor, FailedTargets::StockVenues(failed_targets), ctx.clock.now());
                    blocked_kinds.insert(DataKind::Investor);
                }
            }
        }

        if kind_eligible(DataKind::Program, &seals, &blocked_kinds, retry_state) {
            let scans: Vec<ProgramScanKey> = match retry_state.get(target_day, DataKind::Program) {
                Some(KindRetry { failed: FailedTargets::ProgramScans(failed), .. }) => failed.iter().copied().collect(),
                _ => ProgramScanKey::all(),
            };
            let mut progress = KindProgress { total: scans.len(), ..KindProgress::default() };
            let mut failed_scans = BTreeSet::new();
            let aborted = Arc::new(AtomicBool::new(false));
            let mut stop: Option<StepStop> = None;

            let mut results = stream::iter(scans)
                .map(|scan| {
                    let rx = shutdown.clone();
                    let aborted = Arc::clone(&aborted);
                    async move {
                        let res = fetch_program_scan(ctx, calendar, scan, target_day, rx, &aborted).await;
                        (scan, res)
                    }
                })
                .buffer_unordered(ctx.max_in_flight);

            while let Some((scan, result)) = results.next().await {
                match result {
                    Ok(rows) => {
                        let venue = scan.venue();
                        let filtered: Vec<(StockCode, Venue, ProgramDay)> = rows
                            .into_iter()
                            .filter(|(code, _)| match universe_nxt_map.get(code) {
                                Some(&nxt) => venue == Venue::Krx || nxt,
                                None => false,
                            })
                            .map(|(code, row)| (code, venue, row))
                            .collect();
                        if !filtered.is_empty() {
                            writer.put_program_days_batch(&filtered).await.map_err(|err| err.to_string())?;
                        }
                        progress.done += 1;
                    }
                    Err(TargetError::DailyLimit(msg)) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::DailyLimit(msg));
                    }
                    Err(TargetError::Shutdown) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::Shutdown);
                    }
                    Err(TargetError::WindowClosed) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::WindowClosed);
                    }
                    Err(TargetError::Failed(msg)) => {
                        last_error = Some(msg);
                        progress.failed += 1;
                        failed_scans.insert(scan);
                    }
                }
            }
            status.kinds.insert(kind_name(DataKind::Program).to_owned(), progress);
            if let Some(stop) = stop {
                return Ok(match stop {
                    StepStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
                    StepStop::WindowClosed => NightlyOutcome::WindowClosed,
                    StepStop::Shutdown => NightlyOutcome::Shutdown,
                });
            }
            if failed_scans.is_empty() {
                let fills: Vec<(Series, FillBound)> = all_investor_or_program_series(universe)
                    .into_iter()
                    .map(|(code, venue)| (Series::Program(code, venue), bound))
                    .collect();
                writer.extend_fill_batch(&fills).await.map_err(|err| err.to_string())?;
                completed_kinds.push(DataKind::Program);
            } else {
                retry_state.record_failure(target_day, DataKind::Program, FailedTargets::ProgramScans(failed_scans), ctx.clock.now());
                blocked_kinds.insert(DataKind::Program);
            }
        }

        if kind_eligible(DataKind::ForeignHolding, &seals, &blocked_kinds, retry_state) {
            let targets: Vec<StockCode> = match retry_state.get(target_day, DataKind::ForeignHolding) {
                Some(KindRetry { failed: FailedTargets::Stocks(failed), .. }) => failed.iter().copied().collect(),
                _ => universe.iter().map(|stock| stock.code).collect(),
            };
            let mut progress = KindProgress { total: targets.len(), ..KindProgress::default() };
            let mut failed_stocks = BTreeSet::new();
            let aborted = Arc::new(AtomicBool::new(false));
            let mut stop: Option<StepStop> = None;

            let mut results = stream::iter(targets)
                .map(|code| {
                    let rx = shutdown.clone();
                    let aborted = Arc::clone(&aborted);
                    async move {
                        let res = fetch_foreign_for_stock(ctx, calendar, code, target_day, rx, &aborted).await;
                        (code, res)
                    }
                })
                .buffer_unordered(ctx.max_in_flight);

            while let Some((code, result)) = results.next().await {
                match result {
                    Ok(Some(row)) => {
                        writer.put_foreign_days_and_extend(code, &[row], bound).await.map_err(|err| err.to_string())?;
                        progress.done += 1;
                    }
                    Ok(None) => {
                        writer.extend_fill(Series::ForeignHolding(code), bound).await.map_err(|err| err.to_string())?;
                        progress.missing_day += 1;
                        progress.done += 1;
                    }
                    Err(TargetError::DailyLimit(msg)) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::DailyLimit(msg));
                    }
                    Err(TargetError::Shutdown) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::Shutdown);
                    }
                    Err(TargetError::WindowClosed) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::WindowClosed);
                    }
                    Err(TargetError::Failed(msg)) => {
                        last_error = Some(msg);
                        progress.failed += 1;
                        failed_stocks.insert(code);
                    }
                }
            }
            status.kinds.insert(kind_name(DataKind::ForeignHolding).to_owned(), progress);
            if let Some(stop) = stop {
                return Ok(match stop {
                    StepStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
                    StepStop::WindowClosed => NightlyOutcome::WindowClosed,
                    StepStop::Shutdown => NightlyOutcome::Shutdown,
                });
            }
            if failed_stocks.is_empty() {
                completed_kinds.push(DataKind::ForeignHolding);
            } else {
                retry_state.record_failure(target_day, DataKind::ForeignHolding, FailedTargets::Stocks(failed_stocks), ctx.clock.now());
                blocked_kinds.insert(DataKind::ForeignHolding);
            }
        }

        if kind_eligible(DataKind::Credit, &seals, &blocked_kinds, retry_state) {
            let targets: Vec<StockCode> = match retry_state.get(target_day, DataKind::Credit) {
                Some(KindRetry { failed: FailedTargets::Stocks(failed), .. }) => failed.iter().copied().collect(),
                _ => universe.iter().map(|stock| stock.code).collect(),
            };
            let mut progress = KindProgress { total: targets.len(), ..KindProgress::default() };
            let mut failed_stocks = BTreeSet::new();
            let aborted = Arc::new(AtomicBool::new(false));
            let mut stop: Option<StepStop> = None;

            let mut results = stream::iter(targets)
                .map(|code| {
                    let rx = shutdown.clone();
                    let aborted = Arc::clone(&aborted);
                    async move {
                        let res = fetch_credit_for_stock(ctx, calendar, code, target_day, rx, &aborted).await;
                        (code, res)
                    }
                })
                .buffer_unordered(ctx.max_in_flight);

            while let Some((code, result)) = results.next().await {
                match result {
                    Ok(Some(row)) => {
                        writer.put_credit_days_and_extend(code, &[row], bound).await.map_err(|err| err.to_string())?;
                        progress.done += 1;
                    }
                    Ok(None) => {
                        writer.extend_fill(Series::Credit(code), bound).await.map_err(|err| err.to_string())?;
                        progress.missing_day += 1;
                        progress.done += 1;
                    }
                    Err(TargetError::DailyLimit(msg)) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::DailyLimit(msg));
                    }
                    Err(TargetError::Shutdown) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::Shutdown);
                    }
                    Err(TargetError::WindowClosed) => {
                        aborted.store(true, Ordering::Relaxed);
                        stop = Some(StepStop::WindowClosed);
                    }
                    Err(TargetError::Failed(msg)) => {
                        last_error = Some(msg);
                        progress.failed += 1;
                        failed_stocks.insert(code);
                    }
                }
            }
            status.kinds.insert(kind_name(DataKind::Credit).to_owned(), progress);
            if let Some(stop) = stop {
                return Ok(match stop {
                    StepStop::DailyLimit(msg) => NightlyOutcome::DailyLimitReached(msg),
                    StepStop::WindowClosed => NightlyOutcome::WindowClosed,
                    StepStop::Shutdown => NightlyOutcome::Shutdown,
                });
            }
            if failed_stocks.is_empty() {
                completed_kinds.push(DataKind::Credit);
            } else {
                retry_state.record_failure(target_day, DataKind::Credit, FailedTargets::Stocks(failed_stocks), ctx.clock.now());
                blocked_kinds.insert(DataKind::Credit);
            }
        }

        match process_pending_adjustments(writer, ctx, calendar, &universe_nxt_map, latest_closed_day, shutdown).await {
            Ok(_) => {}
            Err(RebuildFailure::DailyLimit(msg)) => return Ok(NightlyOutcome::DailyLimitReached(msg)),
            Err(RebuildFailure::Shutdown) => return Ok(NightlyOutcome::Shutdown),
            Err(err) => {
                last_error = Some(err.to_string());
            }
        }

        for kind in completed_kinds {
            let sealed = writer.advance_seal(kind, target_day).await.map_err(|err| err.to_string())?;
            seals.insert(kind, sealed);
            retry_state.clear(target_day, kind);
        }
    }

    Ok(NightlyOutcome::Done {
        nightly: status,
        next_retry_at: retry_state.earliest_retry_at(),
        last_error,
    })
}
