use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Arc;

use domain::{Feed, KstDate, StockCode, Venue};
use server::history::{
    CreditDay, DailyBar, FillBound, ForeignHoldingDay, HistoryWriter, InvestorDay, MinuteBar, MinuteDay, MinuteOfDay, ProgramDay, Series,
};
use server::kiwoom::wire::WON_PER_MILLION_U64;
use server::screener::store::Store;
use server::shared_data::{Board, DataKind as SharedDataKind, SnapshotBody};
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::client::FetchError;
use crate::history::run::{FetchContext, UniverseStock, date_to_u32};
use crate::history::schedule::{in_working_window, is_observation_day, observation_days_back};
use crate::history::status::BackfillStatus;
use crate::history::wire::{
    HistoryCursor, HistoryFetchRequest, HistoryPayload, HistoryRequestKind, WireInvestorSide, WireInvestorUnit, WireMarket, WireVenue,
};
use crate::history::{INDEX_CODES, ROWS_PER_PAGE_KA10060, ROWS_PER_PAGE_KA10086, ROWS_PER_PAGE_KA20005, ROWS_PER_PAGE_KA90004};

const MAX_LANE_LOST_RESTARTS: usize = 3;
const DEFAULT_KA10008_ROWS_PER_PAGE: usize = 20;
const STOCK_MINUTE_ROWS_PER_PAGE: usize = 900;
const STOCK_MINUTE_BARS_PER_DAY: usize = 390;
const DAILY_ROWS_PER_PAGE: usize = 600;
const STAGE_SHALLOW_DAYS: usize = 20;
const STAGE_MEDIUM_DAYS: usize = 120;
const STAGE_MINUTE_FINAL_DAYS: usize = 250;
const STAGE_CREDIT_FINAL_DAYS: usize = 250;
const STAGE_FLOW_FINAL_DAYS: usize = 490;
const TURNOVER_LOOKBACK_DAYS: i64 = 30;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackfillOutcome {
    Complete(BackfillStatus),
    DailyLimitReached { status: BackfillStatus, message: String },
    WindowClosed(BackfillStatus),
    Shutdown(BackfillStatus),
}

enum StepError {
    DailyLimit(String),
    WindowClosed,
    Shutdown,
    Failed(String),
}

pub async fn import_screener_copy(
    writer: &HistoryWriter,
    copy_path: &Path,
    universe: &[UniverseStock],
    progress: &mut BTreeMap<Series, FillBound>,
) -> Result<usize, String> {
    if !copy_path.exists() {
        return Ok(0);
    }
    let path_owned = copy_path.to_path_buf();
    let store = tokio::task::spawn_blocking(move || Store::open_read_only(&path_owned))
        .await
        .map_err(|err| format!("스크리너 사본 열기 작업이 중단됐습니다: {err}"))?
        .map_err(|err| format!("스크리너 사본을 열지 못했습니다: {err}"))?;
    let store = Arc::new(store);
    let origin = KstDate::new(1900, 1, 1).expect("1900-01-01은 유효한 날짜다");
    let mut imported = 0usize;

    for stock in universe {
        let feed = Feed::Stock(stock.code, Venue::Krx);
        let series = Series::Daily(feed);
        if progress.get(&series).is_some_and(|bound| bound.earliest.is_some()) {
            continue;
        }
        let store_ref = Arc::clone(&store);
        let code = stock.code;
        let bars = tokio::task::spawn_blocking(move || store_ref.bars_from(code, origin))
            .await
            .map_err(|err| format!("스크리너 일봉 읽기 작업이 중단됐습니다: {err}"))?
            .map_err(|err| format!("스크리너 일봉을 읽지 못했습니다: {err}"))?;
        if bars.is_empty() {
            continue;
        }
        let mut by_day: BTreeMap<KstDate, DailyBar> = BTreeMap::new();
        for bar in bars {
            by_day.insert(
                bar.day,
                DailyBar {
                    day: bar.day,
                    ohlcv: bar.ohlcv,
                    traded_won: Some(bar.traded.0.saturating_mul(WON_PER_MILLION_U64)),
                },
            );
        }
        let daily_bars: Vec<DailyBar> = by_day.into_values().collect();
        let oldest = daily_bars[0].day;
        let bound = FillBound { filled_from: oldest, earliest: Some(oldest) };
        writer
            .put_daily_bars_and_extend(feed, &daily_bars, bound)
            .await
            .map_err(|err| err.to_string())?;
        let merged = merge_fill(progress.get(&series).copied(), bound);
        progress.insert(series, merged);
        imported += 1;
    }

    Ok(imported)
}

pub async fn load_turnover_order(
    data_dir: &Path,
    shared_dir: &Path,
    writer: &HistoryWriter,
    universe: &[UniverseStock],
    today: KstDate,
) -> Vec<UniverseStock> {
    let mut turnover: HashMap<StockCode, u64> = HashMap::new();
    let oldest_u32 = date_to_u32(today.add_days(-TURNOVER_LOOKBACK_DAYS));
    let before_u32 = date_to_u32(today.add_days(1));

    if let Some(file) = crate::turnover::latest_turnover(data_dir, oldest_u32, before_u32) {
        for (raw_code, amount) in file.traded_million_won {
            if let Ok(code) = StockCode::parse(&raw_code) {
                turnover.insert(code, amount);
            }
        }
    }

    if turnover.is_empty() {
        for kind in [SharedDataKind::SnapshotCombined, SharedDataKind::SnapshotKrx] {
            let board = Board::<SnapshotBody>::new(kind);
            board.poll(shared_dir);
            if let Some(loaded) = board.current() {
                for row in &loaded.body.stocks {
                    if let Ok(code) = StockCode::parse(&row.code) {
                        turnover.insert(code, row.traded_million_won);
                    }
                }
                if !turnover.is_empty() {
                    break;
                }
            }
        }
    }

    if turnover.is_empty() {
        let from = today.add_days(-TURNOVER_LOOKBACK_DAYS);
        for stock in universe {
            if let Ok(bars) = writer.stored_daily_bars(Feed::Stock(stock.code, Venue::Krx), from, today).await
                && let Some(last) = bars.last()
                && let Some(won) = last.traded_won
            {
                turnover.insert(stock.code, won);
            }
        }
    }

    let mut ordered = universe.to_vec();
    ordered.sort_by_key(|stock| (Reverse(turnover.get(&stock.code).copied().unwrap_or(0)), stock.code));
    ordered
}

fn merge_fill(existing: Option<FillBound>, incoming: FillBound) -> FillBound {
    match existing {
        None => incoming,
        Some(prev) => FillBound {
            filled_from: prev.filled_from.min(incoming.filled_from),
            earliest: match (prev.earliest, incoming.earliest) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            },
        },
    }
}

fn is_series_covered(progress: &BTreeMap<Series, FillBound>, series: Series, target_day: Option<KstDate>) -> bool {
    let Some(bound) = progress.get(&series) else {
        return false;
    };
    if bound.earliest.is_some() {
        return true;
    }
    target_day.is_some_and(|target| bound.filled_from <= target)
}

fn stock_ohlcv_feeds_ordered(ordered: &[UniverseStock]) -> Vec<Feed> {
    let mut feeds = Vec::with_capacity(ordered.len() * 2);
    for stock in ordered {
        feeds.push(Feed::Stock(stock.code, Venue::Krx));
        if stock.nxt_enabled {
            feeds.push(Feed::Stock(stock.code, Venue::Combined));
            feeds.push(Feed::Stock(stock.code, Venue::Nxt));
        }
    }
    feeds
}

fn index_feeds() -> Vec<Feed> {
    INDEX_CODES.into_iter().map(Feed::Index).collect()
}

fn stock_flow_series_ordered(ordered: &[UniverseStock]) -> Vec<(StockCode, Venue)> {
    let mut out = Vec::with_capacity(ordered.len() * 2);
    for stock in ordered {
        out.push((stock.code, Venue::Krx));
        if stock.nxt_enabled {
            out.push((stock.code, Venue::Combined));
        }
    }
    out
}

struct BackfillEnv<'a> {
    writer: &'a HistoryWriter,
    ctx: &'a FetchContext<'a>,
    calendar: &'a Calendar,
    latest_closed_day: KstDate,
}

fn check_window_and_shutdown(calendar: &Calendar, ctx: &FetchContext<'_>, shutdown: &watch::Receiver<bool>) -> Result<(), StepError> {
    if *shutdown.borrow() {
        return Err(StepError::Shutdown);
    }
    if !in_working_window(calendar, ctx.clock.now()) {
        return Err(StepError::WindowClosed);
    }
    Ok(())
}

async fn backfill_minute_feed(
    env: &BackfillEnv<'_>,
    feed: Feed,
    target_day: Option<KstDate>,
    progress: &mut BTreeMap<Series, FillBound>,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(), StepError> {
    let BackfillEnv { writer, ctx, calendar, latest_closed_day } = *env;
    let series = Series::Minute(feed);
    if is_series_covered(progress, series, target_day) {
        return Ok(());
    }
    let existing = progress.get(&series).copied();
    let base_day = match feed {
        Feed::Stock(_, _) => latest_closed_day,
        Feed::Index(_) => existing.map_or(latest_closed_day, |b| b.filled_from),
    };
    let kind = match feed {
        Feed::Stock(code, venue) => HistoryRequestKind::Minute {
            code: code.as_str().to_owned(),
            venue: venue.into(),
            base: base_day.yyyymmdd(),
        },
        Feed::Index(code) => HistoryRequestKind::IndexMinute {
            code: code.as_str().to_owned(),
            base: base_day.yyyymmdd(),
        },
    };

    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut pending_day: Option<(KstDate, BTreeMap<MinuteOfDay, MinuteBar>)> = None;
        let mut oldest_seen: Option<KstDate> = None;

        loop {
            check_window_and_shutdown(calendar, ctx, shutdown)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::Minute { rows, empty_response } => (rows, empty_response),
                        other => return Err(StepError::Failed(format!("예상치 못한 분봉 응답 형식: {other:?}"))),
                    };
                    let mut page_days: BTreeMap<KstDate, BTreeMap<MinuteOfDay, MinuteBar>> = BTreeMap::new();
                    let mut page_oldest: Option<KstDate> = None;
                    for wire_row in rows {
                        let (day, bar) = <(KstDate, MinuteBar)>::try_from(wire_row).map_err(StepError::Failed)?;
                        page_oldest = Some(page_oldest.map_or(day, |prev| prev.min(day)));
                        oldest_seen = Some(oldest_seen.map_or(day, |prev| prev.min(day)));
                        page_days.entry(day).or_default().entry(bar.minute()).or_insert(bar);
                    }
                    if let Some((pending_date, pending_bars)) = pending_day.take() {
                        let entry = page_days.entry(pending_date).or_default();
                        for (minute, bar) in pending_bars {
                            entry.entry(minute).or_insert(bar);
                        }
                    }

                    let reached_end = empty_response || response.next.is_none();
                    let reached_target = target_day.is_some_and(|target| page_oldest.is_some_and(|oldest| oldest < target));

                    if reached_end || reached_target {
                        let mut minute_days = Vec::with_capacity(page_days.len());
                        for (day, bars_map) in page_days {
                            let bars: Vec<MinuteBar> = bars_map.into_values().collect();
                            if !bars.is_empty() {
                                minute_days.push(MinuteDay::new(day, bars).map_err(|err| StepError::Failed(err.to_string()))?);
                            }
                        }
                        let bound = if reached_end {
                            let earliest_day = match (oldest_seen, existing.map(|b| b.filled_from)) {
                                (Some(a), Some(b)) => a.min(b),
                                (Some(a), None) => a,
                                (None, Some(b)) => b,
                                (None, None) => base_day,
                            };
                            FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }
                        } else {
                            let target = target_day.unwrap();
                            let filled_from = oldest_seen.map_or(target, |oldest| oldest.min(target));
                            FillBound { filled_from, earliest: None }
                        };
                        if minute_days.is_empty() {
                            writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
                        } else {
                            writer
                                .put_minute_days_and_extend(feed, &minute_days, bound)
                                .await
                                .map_err(|err| StepError::Failed(err.to_string()))?;
                        }
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                        return Ok(());
                    }

                    if let Some((oldest_key, oldest_bars)) = page_days.pop_first() {
                        pending_day = Some((oldest_key, oldest_bars));
                    }
                    let mut flush_days = Vec::new();
                    for (day, bars_map) in page_days {
                        if existing.is_none_or(|bound| day <= bound.filled_from) {
                            let bars: Vec<MinuteBar> = bars_map.into_values().collect();
                            if !bars.is_empty() {
                                flush_days.push(MinuteDay::new(day, bars).map_err(|err| StepError::Failed(err.to_string()))?);
                            }
                        }
                    }
                    if let Some(first) = flush_days.first() {
                        let bound = FillBound { filled_from: first.day(), earliest: None };
                        writer
                            .put_minute_days_and_extend(feed, &flush_days, bound)
                            .await
                            .map_err(|err| StepError::Failed(err.to_string()))?;
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                    }
                    cursor = response.next;
                }
                Err(FetchError::UnknownSymbol) => {
                    let earliest_day = existing.map_or(base_day, |b| b.filled_from);
                    let bound = FillBound { filled_from: earliest_day, earliest: Some(earliest_day) };
                    writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
                    let merged = merge_fill(progress.get(&series).copied(), bound);
                    progress.insert(series, merged);
                    return Ok(());
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                Err(err) => return Err(StepError::Failed(err.to_string())),
            }
        }
    }
    Err(StepError::Failed("분봉 백필 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn backfill_daily_feed(
    env: &BackfillEnv<'_>,
    feed: Feed,
    target_day: Option<KstDate>,
    progress: &mut BTreeMap<Series, FillBound>,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(), StepError> {
    let BackfillEnv { writer, ctx, calendar, latest_closed_day } = *env;
    let series = Series::Daily(feed);
    if is_series_covered(progress, series, target_day) {
        return Ok(());
    }
    let existing = progress.get(&series).copied();
    let base_day = match feed {
        Feed::Stock(_, _) => latest_closed_day,
        Feed::Index(_) => existing.map_or(latest_closed_day, |b| b.filled_from),
    };
    let kind = match feed {
        Feed::Stock(code, venue) => HistoryRequestKind::Daily {
            code: code.as_str().to_owned(),
            venue: venue.into(),
            base: base_day.yyyymmdd(),
        },
        Feed::Index(code) => HistoryRequestKind::IndexDaily {
            code: code.as_str().to_owned(),
            base: base_day.yyyymmdd(),
        },
    };

    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut oldest_seen: Option<KstDate> = None;

        loop {
            check_window_and_shutdown(calendar, ctx, shutdown)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
                        other => return Err(StepError::Failed(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
                    };
                    let mut by_day: BTreeMap<KstDate, DailyBar> = BTreeMap::new();
                    let mut page_oldest: Option<KstDate> = None;
                    for wire_row in rows {
                        let bar = DailyBar::try_from(wire_row).map_err(StepError::Failed)?;
                        page_oldest = Some(page_oldest.map_or(bar.day, |prev| prev.min(bar.day)));
                        oldest_seen = Some(oldest_seen.map_or(bar.day, |prev| prev.min(bar.day)));
                        by_day.entry(bar.day).or_insert(bar);
                    }
                    let reached_end = empty_response || response.next.is_none();
                    let reached_target = target_day.is_some_and(|target| page_oldest.is_some_and(|oldest| oldest <= target));
                    let bars: Vec<DailyBar> = by_day
                        .into_values()
                        .filter(|bar| existing.is_none_or(|b| bar.day <= b.filled_from))
                        .collect();

                    if reached_end || reached_target {
                        let bound = if reached_end {
                            let earliest_day = match (oldest_seen, existing.map(|b| b.filled_from)) {
                                (Some(a), Some(b)) => a.min(b),
                                (Some(a), None) => a,
                                (None, Some(b)) => b,
                                (None, None) => base_day,
                            };
                            FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }
                        } else {
                            let target = target_day.unwrap();
                            let filled_from = oldest_seen.map_or(target, |oldest| oldest.min(target));
                            FillBound { filled_from, earliest: None }
                        };
                        if bars.is_empty() {
                            writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
                        } else {
                            writer
                                .put_daily_bars_and_extend(feed, &bars, bound)
                                .await
                                .map_err(|err| StepError::Failed(err.to_string()))?;
                        }
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                        return Ok(());
                    }

                    if let Some(first) = bars.first() {
                        let bound = FillBound { filled_from: first.day, earliest: None };
                        writer
                            .put_daily_bars_and_extend(feed, &bars, bound)
                            .await
                            .map_err(|err| StepError::Failed(err.to_string()))?;
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                    }
                    cursor = response.next;
                }
                Err(FetchError::UnknownSymbol) => {
                    let earliest_day = existing.map_or(base_day, |b| b.filled_from);
                    let bound = FillBound { filled_from: earliest_day, earliest: Some(earliest_day) };
                    writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
                    let merged = merge_fill(progress.get(&series).copied(), bound);
                    progress.insert(series, merged);
                    return Ok(());
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                Err(err) => return Err(StepError::Failed(err.to_string())),
            }
        }
    }
    Err(StepError::Failed("일봉 백필 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn backfill_investor_series(
    env: &BackfillEnv<'_>,
    code: StockCode,
    venue: Venue,
    target_day: KstDate,
    progress: &mut BTreeMap<Series, FillBound>,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(), StepError> {
    let BackfillEnv { writer, ctx, calendar, latest_closed_day } = *env;
    let series = Series::Investor(code, venue);
    if is_series_covered(progress, series, Some(target_day)) {
        return Ok(());
    }
    let existing = progress.get(&series).copied();
    let start_dt = existing.map_or(latest_closed_day, |b| b.filled_from);
    let combos = [
        (WireInvestorSide::Buy, WireInvestorUnit::Amount),
        (WireInvestorSide::Buy, WireInvestorUnit::Quantity),
        (WireInvestorSide::Sell, WireInvestorUnit::Amount),
        (WireInvestorSide::Sell, WireInvestorUnit::Quantity),
    ];

    let mut all_rows: Vec<InvestorDay> = Vec::new();
    let mut oldest_seen: Option<KstDate> = None;
    let mut all_reached_end = true;

    for (side, unit) in combos {
        let kind = HistoryRequestKind::InvestorHistory {
            code: code.as_str().to_owned(),
            venue: venue.into(),
            dt: start_dt.yyyymmdd(),
            side,
            unit,
        };
        let mut combo_finished = false;
        let mut combo_reached_end = false;
        for attempt in 0..=MAX_LANE_LOST_RESTARTS {
            let mut cursor: Option<HistoryCursor> = None;
            let mut combo_rows: Vec<InvestorDay> = Vec::new();
            let mut restart = false;
            loop {
                check_window_and_shutdown(calendar, ctx, shutdown)?;
                let req = HistoryFetchRequest { kind: kind.clone(), cursor };
                match ctx.fetch(&req, shutdown).await {
                    Ok(response) => {
                        let (rows, empty_response) = match response.payload {
                            HistoryPayload::InvestorHistory { rows, empty_response } => (rows, empty_response),
                            other => return Err(StepError::Failed(format!("예상치 못한 투자자 이력 응답 형식: {other:?}"))),
                        };
                        let mut page_oldest: Option<KstDate> = None;
                        for wire_row in rows {
                            let row = InvestorDay::try_from(wire_row).map_err(StepError::Failed)?;
                            page_oldest = Some(page_oldest.map_or(row.day, |prev| prev.min(row.day)));
                            oldest_seen = Some(oldest_seen.map_or(row.day, |prev| prev.min(row.day)));
                            combo_rows.push(row);
                        }
                        let reached_end = empty_response || response.next.is_none();
                        let reached_target = page_oldest.is_some_and(|oldest| oldest <= target_day);
                        if reached_end || reached_target {
                            combo_reached_end = reached_end;
                            all_rows.extend(combo_rows);
                            combo_finished = true;
                            break;
                        }
                        cursor = response.next;
                    }
                    Err(FetchError::UnknownSymbol) => {
                        combo_reached_end = true;
                        combo_finished = true;
                        break;
                    }
                    Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => {
                        restart = true;
                        break;
                    }
                    Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                    Err(err) => return Err(StepError::Failed(err.to_string())),
                }
            }
            if !restart {
                break;
            }
        }
        if !combo_finished {
            return Err(StepError::Failed("투자자 백필 연속조회 재시도 한도를 넘었습니다".to_owned()));
        }
        if !combo_reached_end {
            all_reached_end = false;
        }
    }

    let bound = if all_reached_end {
        let earliest_day = match (oldest_seen, existing.map(|b| b.filled_from)) {
            (Some(a), Some(b)) => a.min(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => start_dt,
        };
        FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }
    } else {
        let filled_from = oldest_seen.map_or(target_day, |oldest| oldest.min(target_day));
        FillBound { filled_from, earliest: None }
    };

    if all_rows.is_empty() {
        writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
    } else {
        writer
            .put_investor_days_and_extend(code, venue, &all_rows, bound)
            .await
            .map_err(|err| StepError::Failed(err.to_string()))?;
    }
    let merged = merge_fill(progress.get(&series).copied(), bound);
    progress.insert(series, merged);
    Ok(())
}

async fn backfill_program_stage(
    env: &BackfillEnv<'_>,
    ordered: &[UniverseStock],
    target_day: KstDate,
    progress: &mut BTreeMap<Series, FillBound>,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(), StepError> {
    let BackfillEnv { writer, ctx, calendar, latest_closed_day } = *env;
    let expected = stock_flow_series_ordered(ordered);
    if expected.is_empty() {
        return Ok(());
    }
    let universe_nxt_map: HashMap<StockCode, bool> = ordered.iter().map(|s| (s.code, s.nxt_enabled)).collect();
    let scans = [
        (WireMarket::Kospi, WireVenue::Krx, Venue::Krx),
        (WireMarket::Kospi, WireVenue::Combined, Venue::Combined),
        (WireMarket::Kosdaq, WireVenue::Krx, Venue::Krx),
        (WireMarket::Kosdaq, WireVenue::Combined, Venue::Combined),
    ];

    let mut day = latest_closed_day;
    let mut consecutive_empty_days = 0usize;
    let mut oldest_non_empty: Option<KstDate> = expected
        .iter()
        .filter_map(|&(code, venue)| progress.get(&Series::Program(code, venue)).map(|b| b.filled_from))
        .min();

    while day >= target_day {
        if is_observation_day(calendar, day) {
            let all_covered = expected.iter().all(|&(code, venue)| {
                progress
                    .get(&Series::Program(code, venue))
                    .is_some_and(|bound| bound.earliest.is_some() || bound.filled_from <= day)
            });
            if !all_covered {
                let mut day_rows: Vec<(StockCode, Venue, ProgramDay)> = Vec::new();
                let mut any_raw_rows = false;
                for (market, wire_venue, venue) in scans {
                    let kind = HistoryRequestKind::ProgramDaily {
                        market,
                        venue: wire_venue,
                        dt: day.yyyymmdd(),
                    };
                    let mut scan_done = false;
                    for attempt in 0..=MAX_LANE_LOST_RESTARTS {
                        let mut cursor: Option<HistoryCursor> = None;
                        let mut scan_rows = Vec::new();
                        let mut restart = false;
                        loop {
                            check_window_and_shutdown(calendar, ctx, shutdown)?;
                            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
                            match ctx.fetch(&req, shutdown).await {
                                Ok(response) => {
                                    let (rows, empty_response) = match response.payload {
                                        HistoryPayload::ProgramDaily { rows, empty_response } => (rows, empty_response),
                                        other => return Err(StepError::Failed(format!("예상치 못한 프로그램 응답 형식: {other:?}"))),
                                    };
                                    if !empty_response && response.raw_row_count > 0 {
                                        any_raw_rows = true;
                                    }
                                    for wire_row in rows {
                                        let (code, row) = <(StockCode, ProgramDay)>::try_from(wire_row).map_err(StepError::Failed)?;
                                        let include = match universe_nxt_map.get(&code) {
                                            Some(&nxt) => venue == Venue::Krx || nxt,
                                            None => false,
                                        };
                                        if include {
                                            scan_rows.push((code, venue, row));
                                        }
                                    }
                                    if empty_response || response.next.is_none() {
                                        day_rows.extend(scan_rows);
                                        scan_done = true;
                                        break;
                                    }
                                    cursor = response.next;
                                }
                                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => {
                                    restart = true;
                                    break;
                                }
                                Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                                Err(err) => return Err(StepError::Failed(err.to_string())),
                            }
                        }
                        if !restart {
                            break;
                        }
                    }
                    if !scan_done {
                        return Err(StepError::Failed("프로그램 백필 연속조회 재시도 한도를 넘었습니다".to_owned()));
                    }
                }
                if any_raw_rows {
                    consecutive_empty_days = 0;
                    oldest_non_empty = Some(oldest_non_empty.map_or(day, |prev| prev.min(day)));
                    if !day_rows.is_empty() {
                        writer.put_program_days_batch(&day_rows).await.map_err(|err| StepError::Failed(err.to_string()))?;
                    }
                    let bound = FillBound { filled_from: day, earliest: None };
                    let fills: Vec<(Series, FillBound)> = expected
                        .iter()
                        .map(|&(code, venue)| (Series::Program(code, venue), bound))
                        .collect();
                    writer.extend_fill_batch(&fills).await.map_err(|err| StepError::Failed(err.to_string()))?;
                    for &(code, venue) in &expected {
                        let series = Series::Program(code, venue);
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                    }
                } else {
                    consecutive_empty_days += 1;
                    if consecutive_empty_days >= 2 {
                        let earliest_day = oldest_non_empty.unwrap_or(day);
                        let bound = FillBound {
                            filled_from: earliest_day,
                            earliest: Some(earliest_day),
                        };
                        let fills: Vec<(Series, FillBound)> = expected
                            .iter()
                            .map(|&(code, venue)| (Series::Program(code, venue), bound))
                            .collect();
                        writer.extend_fill_batch(&fills).await.map_err(|err| StepError::Failed(err.to_string()))?;
                        for &(code, venue) in &expected {
                            let series = Series::Program(code, venue);
                            let merged = merge_fill(progress.get(&series).copied(), bound);
                            progress.insert(series, merged);
                        }
                        break;
                    }
                    let bound = FillBound { filled_from: day, earliest: None };
                    let fills: Vec<(Series, FillBound)> = expected
                        .iter()
                        .map(|&(code, venue)| (Series::Program(code, venue), bound))
                        .collect();
                    writer.extend_fill_batch(&fills).await.map_err(|err| StepError::Failed(err.to_string()))?;
                    for &(code, venue) in &expected {
                        let series = Series::Program(code, venue);
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                    }
                }
            }
        }
        day = day.add_days(-1);
    }

    Ok(())
}

async fn backfill_foreign_stock(
    env: &BackfillEnv<'_>,
    code: StockCode,
    target_day: KstDate,
    progress: &mut BTreeMap<Series, FillBound>,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(), StepError> {
    let BackfillEnv { writer, ctx, calendar, latest_closed_day } = *env;
    let series = Series::ForeignHolding(code);
    if is_series_covered(progress, series, Some(target_day)) {
        return Ok(());
    }
    let existing = progress.get(&series).copied();
    let kind = HistoryRequestKind::ForeignHolding { code: code.as_str().to_owned() };

    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut oldest_seen: Option<KstDate> = None;

        loop {
            check_window_and_shutdown(calendar, ctx, shutdown)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, shutdown).await {
                Ok(response) => {
                    ctx.record_ka10008_page_rows(response.raw_row_count);
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::ForeignHolding { rows, empty_response } => (rows, empty_response),
                        other => return Err(StepError::Failed(format!("예상치 못한 외국인보유 응답 형식: {other:?}"))),
                    };
                    let mut parsed = Vec::with_capacity(rows.len());
                    let mut page_oldest: Option<KstDate> = None;
                    for wire_row in rows {
                        let row = ForeignHoldingDay::try_from(wire_row).map_err(StepError::Failed)?;
                        page_oldest = Some(page_oldest.map_or(row.day, |prev| prev.min(row.day)));
                        oldest_seen = Some(oldest_seen.map_or(row.day, |prev| prev.min(row.day)));
                        if existing.is_none_or(|b| row.day <= b.filled_from) {
                            parsed.push(row);
                        }
                    }
                    let reached_end = empty_response || response.next.is_none();
                    let reached_target = page_oldest.is_some_and(|oldest| oldest <= target_day);

                    if reached_end || reached_target {
                        let bound = if reached_end {
                            let earliest_day = match (oldest_seen, existing.map(|b| b.filled_from)) {
                                (Some(a), Some(b)) => a.min(b),
                                (Some(a), None) => a,
                                (None, Some(b)) => b,
                                (None, None) => latest_closed_day,
                            };
                            FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }
                        } else {
                            let filled_from = oldest_seen.map_or(target_day, |oldest| oldest.min(target_day));
                            FillBound { filled_from, earliest: None }
                        };
                        if parsed.is_empty() {
                            writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
                        } else {
                            writer
                                .put_foreign_days_and_extend(code, &parsed, bound)
                                .await
                                .map_err(|err| StepError::Failed(err.to_string()))?;
                        }
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                        return Ok(());
                    }

                    if let Some(min_day) = parsed.iter().map(|row| row.day).min() {
                        let bound = FillBound { filled_from: min_day, earliest: None };
                        writer
                            .put_foreign_days_and_extend(code, &parsed, bound)
                            .await
                            .map_err(|err| StepError::Failed(err.to_string()))?;
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                    }
                    cursor = response.next;
                }
                Err(FetchError::UnknownSymbol) => {
                    let earliest_day = existing.map_or(latest_closed_day, |b| b.filled_from);
                    let bound = FillBound { filled_from: earliest_day, earliest: Some(earliest_day) };
                    writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
                    let merged = merge_fill(progress.get(&series).copied(), bound);
                    progress.insert(series, merged);
                    return Ok(());
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                Err(err) => return Err(StepError::Failed(err.to_string())),
            }
        }
    }
    Err(StepError::Failed("외국인보유 백필 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

async fn backfill_credit_stock(
    env: &BackfillEnv<'_>,
    code: StockCode,
    target_day: KstDate,
    progress: &mut BTreeMap<Series, FillBound>,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(), StepError> {
    let BackfillEnv { writer, ctx, calendar, latest_closed_day } = *env;
    let series = Series::Credit(code);
    if is_series_covered(progress, series, Some(target_day)) {
        return Ok(());
    }
    let existing = progress.get(&series).copied();
    let start_dt = existing.map_or(latest_closed_day, |b| b.filled_from);
    let kind = HistoryRequestKind::CreditBalance {
        code: code.as_str().to_owned(),
        qry_dt: start_dt.yyyymmdd(),
    };

    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut cursor: Option<HistoryCursor> = None;
        let mut oldest_seen: Option<KstDate> = None;

        loop {
            check_window_and_shutdown(calendar, ctx, shutdown)?;
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::CreditBalance { rows, empty_response } => (rows, empty_response),
                        other => return Err(StepError::Failed(format!("예상치 못한 신용잔고 응답 형식: {other:?}"))),
                    };
                    let mut parsed = Vec::with_capacity(rows.len());
                    let mut page_oldest: Option<KstDate> = None;
                    for wire_row in rows {
                        let row = CreditDay::try_from(wire_row).map_err(StepError::Failed)?;
                        page_oldest = Some(page_oldest.map_or(row.day, |prev| prev.min(row.day)));
                        oldest_seen = Some(oldest_seen.map_or(row.day, |prev| prev.min(row.day)));
                        if existing.is_none_or(|b| row.day <= b.filled_from) {
                            parsed.push(row);
                        }
                    }
                    let reached_end = empty_response || response.next.is_none();
                    let reached_target = page_oldest.is_some_and(|oldest| oldest <= target_day);

                    if reached_end || reached_target {
                        let bound = if reached_end {
                            let earliest_day = match (oldest_seen, existing.map(|b| b.filled_from)) {
                                (Some(a), Some(b)) => a.min(b),
                                (Some(a), None) => a,
                                (None, Some(b)) => b,
                                (None, None) => start_dt,
                            };
                            FillBound { filled_from: earliest_day, earliest: Some(earliest_day) }
                        } else {
                            let filled_from = oldest_seen.map_or(target_day, |oldest| oldest.min(target_day));
                            FillBound { filled_from, earliest: None }
                        };
                        if parsed.is_empty() {
                            writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
                        } else {
                            writer
                                .put_credit_days_and_extend(code, &parsed, bound)
                                .await
                                .map_err(|err| StepError::Failed(err.to_string()))?;
                        }
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                        return Ok(());
                    }

                    if let Some(min_day) = parsed.iter().map(|row| row.day).min() {
                        let bound = FillBound { filled_from: min_day, earliest: None };
                        writer
                            .put_credit_days_and_extend(code, &parsed, bound)
                            .await
                            .map_err(|err| StepError::Failed(err.to_string()))?;
                        let merged = merge_fill(progress.get(&series).copied(), bound);
                        progress.insert(series, merged);
                    }
                    cursor = response.next;
                }
                Err(FetchError::UnknownSymbol) => {
                    let earliest_day = existing.map_or(start_dt, |b| b.filled_from);
                    let bound = FillBound { filled_from: earliest_day, earliest: Some(earliest_day) };
                    writer.extend_fill(series, bound).await.map_err(|err| StepError::Failed(err.to_string()))?;
                    let merged = merge_fill(progress.get(&series).copied(), bound);
                    progress.insert(series, merged);
                    return Ok(());
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => continue 'attempt,
                Err(FetchError::DailyLimit(msg)) => return Err(StepError::DailyLimit(msg)),
                Err(err) => return Err(StepError::Failed(err.to_string())),
            }
        }
    }
    Err(StepError::Failed("신용잔고 백필 연속조회 재시도 한도를 넘었습니다".to_owned()))
}

fn remaining_trading_days(calendar: &Calendar, bound: Option<FillBound>, latest_closed_day: KstDate, target_day: KstDate) -> usize {
    if bound.is_some_and(|b| b.earliest.is_some()) {
        return 0;
    }
    let from = bound.map_or(latest_closed_day, |b| b.filled_from);
    if from <= target_day {
        return 0;
    }
    let mut count = 0usize;
    let mut cursor = from.add_days(-1);
    while cursor >= target_day {
        if is_observation_day(calendar, cursor) {
            count += 1;
        }
        cursor = cursor.add_days(-1);
    }
    count
}

pub fn compute_backfill_status(
    progress: &BTreeMap<Series, FillBound>,
    universe: &[UniverseStock],
    calendar: &Calendar,
    latest_closed_day: KstDate,
    stage: Option<String>,
    daily_limit_reached: bool,
    ka10008_rows_per_page: Option<usize>,
) -> BackfillStatus {
    let stock_minute_target = observation_days_back(calendar, latest_closed_day, STAGE_MINUTE_FINAL_DAYS);
    let flow_target = observation_days_back(calendar, latest_closed_day, STAGE_FLOW_FINAL_DAYS);
    let credit_target = observation_days_back(calendar, latest_closed_day, STAGE_CREDIT_FINAL_DAYS);
    let ka10008_rpp = ka10008_rows_per_page.unwrap_or(DEFAULT_KA10008_ROWS_PER_PAGE).max(1);

    let mut total_series = 0usize;
    let mut completed_series = 0usize;
    let mut remaining_requests = 0u64;

    for feed in stock_ohlcv_feeds_ordered(universe) {
        total_series += 1;
        let min_series = Series::Minute(feed);
        if is_series_covered(progress, min_series, Some(stock_minute_target)) {
            completed_series += 1;
        } else {
            let days = remaining_trading_days(calendar, progress.get(&min_series).copied(), latest_closed_day, stock_minute_target);
            remaining_requests += ((days * STOCK_MINUTE_BARS_PER_DAY).div_ceil(STOCK_MINUTE_ROWS_PER_PAGE)).max(1) as u64;
        }

        total_series += 1;
        let day_series = Series::Daily(feed);
        if is_series_covered(progress, day_series, None) {
            completed_series += 1;
        } else {
            remaining_requests += (STAGE_FLOW_FINAL_DAYS.div_ceil(DAILY_ROWS_PER_PAGE)).max(1) as u64;
        }
    }

    for feed in index_feeds() {
        total_series += 1;
        let min_series = Series::Minute(feed);
        if is_series_covered(progress, min_series, None) {
            completed_series += 1;
        } else {
            remaining_requests += ((STAGE_MINUTE_FINAL_DAYS * STOCK_MINUTE_BARS_PER_DAY).div_ceil(ROWS_PER_PAGE_KA20005)).max(1) as u64;
        }

        total_series += 1;
        let day_series = Series::Daily(feed);
        if is_series_covered(progress, day_series, None) {
            completed_series += 1;
        } else {
            remaining_requests += 1;
        }
    }

    let mut max_program_remaining_days = 0usize;
    for (code, venue) in stock_flow_series_ordered(universe) {
        total_series += 1;
        let inv_series = Series::Investor(code, venue);
        if is_series_covered(progress, inv_series, Some(flow_target)) {
            completed_series += 1;
        } else {
            let days = remaining_trading_days(calendar, progress.get(&inv_series).copied(), latest_closed_day, flow_target);
            remaining_requests += (4 * days.div_ceil(ROWS_PER_PAGE_KA10060).max(1)) as u64;
        }

        total_series += 1;
        let prog_series = Series::Program(code, venue);
        if is_series_covered(progress, prog_series, Some(flow_target)) {
            completed_series += 1;
        } else {
            let days = remaining_trading_days(calendar, progress.get(&prog_series).copied(), latest_closed_day, flow_target);
            max_program_remaining_days = max_program_remaining_days.max(days);
        }
    }
    if max_program_remaining_days > 0 {
        let pages_per_market_scan = universe.len().div_ceil(ROWS_PER_PAGE_KA90004).max(1);
        remaining_requests += (max_program_remaining_days * 4 * pages_per_market_scan) as u64;
    }

    for stock in universe {
        total_series += 1;
        let foreign_series = Series::ForeignHolding(stock.code);
        if is_series_covered(progress, foreign_series, Some(flow_target)) {
            completed_series += 1;
        } else {
            let days = remaining_trading_days(calendar, progress.get(&foreign_series).copied(), latest_closed_day, flow_target);
            remaining_requests += days.div_ceil(ka10008_rpp).max(1) as u64;
        }

        total_series += 1;
        let credit_series = Series::Credit(stock.code);
        if is_series_covered(progress, credit_series, Some(credit_target)) {
            completed_series += 1;
        } else {
            let days = remaining_trading_days(calendar, progress.get(&credit_series).copied(), latest_closed_day, credit_target);
            remaining_requests += days.div_ceil(ROWS_PER_PAGE_KA10086).max(1) as u64;
        }
    }

    BackfillStatus {
        stage,
        completed_series,
        total_series,
        daily_limit_reached,
        ka10008_rows_per_page,
        estimated_remaining_requests: remaining_requests,
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn run_backfill_pass<F>(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    data_dir: &Path,
    shared_dir: &Path,
    universe: &[UniverseStock],
    latest_closed_day: KstDate,
    shutdown: &mut watch::Receiver<bool>,
    mut on_status: F,
) -> Result<BackfillOutcome, String>
where
    F: FnMut(&BackfillStatus),
{
    let mut progress = writer.reader().fill_progress_all().await.map_err(|err| err.to_string())?;
    let ordered = load_turnover_order(data_dir, shared_dir, writer, universe, latest_closed_day).await;
    let stock_feeds = stock_ohlcv_feeds_ordered(&ordered);
    let idx_feeds = index_feeds();
    let flow_series = stock_flow_series_ordered(&ordered);

    let d20 = observation_days_back(calendar, latest_closed_day, STAGE_SHALLOW_DAYS);
    let d120 = observation_days_back(calendar, latest_closed_day, STAGE_MEDIUM_DAYS);
    let d250 = observation_days_back(calendar, latest_closed_day, STAGE_MINUTE_FINAL_DAYS);
    let d490 = observation_days_back(calendar, latest_closed_day, STAGE_FLOW_FINAL_DAYS);

    macro_rules! handle_step {
        ($expr:expr, $stage:expr) => {
            match $expr {
                Ok(()) => {}
                Err(StepError::DailyLimit(message)) => {
                    let st = compute_backfill_status(&progress, universe, calendar, latest_closed_day, Some($stage.to_owned()), true, ctx.ka10008_rows_per_page());
                    on_status(&st);
                    return Ok(BackfillOutcome::DailyLimitReached { status: st, message });
                }
                Err(StepError::WindowClosed) => {
                    let st = compute_backfill_status(&progress, universe, calendar, latest_closed_day, Some($stage.to_owned()), false, ctx.ka10008_rows_per_page());
                    on_status(&st);
                    return Ok(BackfillOutcome::WindowClosed(st));
                }
                Err(StepError::Shutdown) => {
                    let st = compute_backfill_status(&progress, universe, calendar, latest_closed_day, Some($stage.to_owned()), false, ctx.ka10008_rows_per_page());
                    on_status(&st);
                    return Ok(BackfillOutcome::Shutdown(st));
                }
                Err(StepError::Failed(err)) => {
                    tracing::warn!(stage = $stage, %err, "백필 항목에 실패해 다음 항목으로 넘어갑니다");
                }
            }
        };
    }

    let report = |stage: &str, progress: &BTreeMap<Series, FillBound>, on_status: &mut F| {
        let st = compute_backfill_status(progress, universe, calendar, latest_closed_day, Some(stage.to_owned()), false, ctx.ka10008_rows_per_page());
        on_status(&st);
    };

    let env = BackfillEnv { writer, ctx, calendar, latest_closed_day };

    report("stage1_20d_minute", &progress, &mut on_status);
    for &feed in stock_feeds.iter().chain(idx_feeds.iter()) {
        handle_step!(
            backfill_minute_feed(&env, feed, Some(d20), &mut progress, shutdown).await,
            "stage1_20d_minute"
        );
    }

    report("stage1_20d_daily", &progress, &mut on_status);
    for &feed in stock_feeds.iter().chain(idx_feeds.iter()) {
        handle_step!(
            backfill_daily_feed(&env, feed, Some(d20), &mut progress, shutdown).await,
            "stage1_20d_daily"
        );
    }

    report("stage2_120d_minute", &progress, &mut on_status);
    for &feed in stock_feeds.iter().chain(idx_feeds.iter()) {
        handle_step!(
            backfill_minute_feed(&env, feed, Some(d120), &mut progress, shutdown).await,
            "stage2_120d_minute"
        );
    }

    report("stage2_120d_daily", &progress, &mut on_status);
    for &feed in stock_feeds.iter().chain(idx_feeds.iter()) {
        handle_step!(
            backfill_daily_feed(&env, feed, Some(d120), &mut progress, shutdown).await,
            "stage2_120d_daily"
        );
    }

    report("stage2_120d_investor", &progress, &mut on_status);
    for &(code, venue) in &flow_series {
        handle_step!(
            backfill_investor_series(&env, code, venue, d120, &mut progress, shutdown).await,
            "stage2_120d_investor"
        );
    }

    report("stage2_120d_program", &progress, &mut on_status);
    handle_step!(
        backfill_program_stage(&env, &ordered, d120, &mut progress, shutdown).await,
        "stage2_120d_program"
    );

    report("stage2_120d_foreign", &progress, &mut on_status);
    for stock in &ordered {
        handle_step!(
            backfill_foreign_stock(&env, stock.code, d120, &mut progress, shutdown).await,
            "stage2_120d_foreign"
        );
    }

    report("stage3_250d_minute", &progress, &mut on_status);
    for &feed in &stock_feeds {
        handle_step!(
            backfill_minute_feed(&env, feed, Some(d250), &mut progress, shutdown).await,
            "stage3_250d_minute"
        );
    }
    for &feed in &idx_feeds {
        handle_step!(
            backfill_minute_feed(&env, feed, None, &mut progress, shutdown).await,
            "stage3_full_index_minute"
        );
    }

    report("stage3_full_daily", &progress, &mut on_status);
    for &feed in stock_feeds.iter().chain(idx_feeds.iter()) {
        handle_step!(
            backfill_daily_feed(&env, feed, None, &mut progress, shutdown).await,
            "stage3_full_daily"
        );
    }

    report("stage3_490d_investor", &progress, &mut on_status);
    for &(code, venue) in &flow_series {
        handle_step!(
            backfill_investor_series(&env, code, venue, d490, &mut progress, shutdown).await,
            "stage3_490d_investor"
        );
    }

    report("stage3_490d_program", &progress, &mut on_status);
    handle_step!(
        backfill_program_stage(&env, &ordered, d490, &mut progress, shutdown).await,
        "stage3_490d_program"
    );

    report("stage3_490d_foreign", &progress, &mut on_status);
    for stock in &ordered {
        handle_step!(
            backfill_foreign_stock(&env, stock.code, d490, &mut progress, shutdown).await,
            "stage3_490d_foreign"
        );
    }

    report("stage4_120d_credit", &progress, &mut on_status);
    for stock in &ordered {
        handle_step!(
            backfill_credit_stock(&env, stock.code, d120, &mut progress, shutdown).await,
            "stage4_120d_credit"
        );
    }

    report("stage4_250d_credit", &progress, &mut on_status);
    for stock in &ordered {
        handle_step!(
            backfill_credit_stock(&env, stock.code, d250, &mut progress, shutdown).await,
            "stage4_250d_credit"
        );
    }

    let final_status = compute_backfill_status(&progress, universe, calendar, latest_closed_day, None, false, ctx.ka10008_rows_per_page());
    on_status(&final_status);
    Ok(BackfillOutcome::Complete(final_status))
}
