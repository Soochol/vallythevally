use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Arc;

use domain::{Feed, KstDate, StockCode, Venue};
use server::history::{DailyBar, FillBound, HistoryWriter, Series};
use server::kiwoom::wire::WON_PER_MILLION_U64;
use server::screener::store::Store;
use server::shared_data::{Board, DataKind as SharedDataKind, SnapshotBody};

use crate::calendar::Calendar;
use crate::history::run::{UniverseStock, date_to_u32};
use crate::history::schedule::{is_observation_day, observation_days_back};
use crate::history::status::BackfillStatus;
use crate::history::{
    INDEX_CODES, ROWS_PER_PAGE_KA10060, ROWS_PER_PAGE_KA10086, ROWS_PER_PAGE_KA20005, ROWS_PER_PAGE_KA90004,
    SECTOR_DAILY_MIN_DAYS, sector_index_codes,
};

const DEFAULT_KA10008_ROWS_PER_PAGE: usize = 20;
const STOCK_MINUTE_ROWS_PER_PAGE: usize = 900;
const STOCK_MINUTE_BARS_PER_DAY: usize = 390;
const DAILY_ROWS_PER_PAGE: usize = 600;
const TURNOVER_LOOKBACK_DAYS: i64 = 30;

pub(crate) const STAGE_SHALLOW_DAYS: usize = 20;
pub(crate) const STAGE_MEDIUM_DAYS: usize = 120;
pub(crate) const STAGE_MINUTE_FINAL_DAYS: usize = 250;
pub(crate) const STAGE_CREDIT_FINAL_DAYS: usize = 250;
pub(crate) const STAGE_FLOW_FINAL_DAYS: usize = 490;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScreenerImportOutcome {
    NotPresent,
    Imported(usize),
}

fn screener_bars_consistent(daily_bars: &[DailyBar], existing: &[DailyBar], latest_closed_day: KstDate) -> bool {
    let Some(newest) = daily_bars.last().map(|bar| bar.day) else {
        return false;
    };
    if existing.is_empty() {
        return newest >= latest_closed_day;
    }
    let existing_by_day: HashMap<KstDate, DailyBar> = existing.iter().copied().map(|bar| (bar.day, bar)).collect();
    let mut overlap = 0usize;
    for bar in daily_bars {
        if let Some(stored) = existing_by_day.get(&bar.day) {
            overlap += 1;
            if stored.ohlcv.open() != bar.ohlcv.open()
                || stored.ohlcv.high() != bar.ohlcv.high()
                || stored.ohlcv.low() != bar.ohlcv.low()
                || stored.ohlcv.close() != bar.ohlcv.close()
            {
                return false;
            }
        }
    }
    overlap > 0
}

pub async fn import_screener_copy(
    writer: &HistoryWriter,
    copy_path: &Path,
    universe: &[UniverseStock],
    latest_closed_day: KstDate,
    progress: &mut BTreeMap<Series, FillBound>,
) -> Result<ScreenerImportOutcome, String> {
    if !copy_path.exists() {
        return Ok(ScreenerImportOutcome::NotPresent);
    }
    let path_owned = copy_path.to_path_buf();
    let store = tokio::task::spawn_blocking(move || Store::open_read_only(&path_owned))
        .await
        .map_err(|err| format!("스크리너 사본 열기 작업이 중단됐습니다: {err}"))?
        .map_err(|err| format!("스크리너 사본을 열지 못했습니다: {err}"))?;
    let store = Arc::new(store);
    let clean_codes = {
        let store_ref = Arc::clone(&store);
        tokio::task::spawn_blocking(move || store_ref.complete_clean_codes())
            .await
            .map_err(|err| format!("스크리너 종목 상태 조회가 중단됐습니다: {err}"))?
            .map_err(|err| format!("스크리너 종목 상태를 읽지 못했습니다: {err}"))?
    };

    let origin = KstDate::new(1900, 1, 1).expect("1900-01-01은 유효한 날짜다");
    let mut imported = 0usize;

    for stock in universe {
        if !clean_codes.contains(&stock.code) {
            continue;
        }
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
            if bar.day <= latest_closed_day {
                by_day.insert(
                    bar.day,
                    DailyBar {
                        day: bar.day,
                        ohlcv: bar.ohlcv,
                        traded_won: Some(bar.traded.0.saturating_mul(WON_PER_MILLION_U64)),
                    },
                );
            }
        }
        let daily_bars: Vec<DailyBar> = by_day.into_values().collect();
        let Some(oldest) = daily_bars.first().map(|bar| bar.day) else {
            continue;
        };
        let existing = writer
            .reader()
            .stored_daily_bars(feed, oldest, latest_closed_day)
            .await
            .map_err(|err| err.to_string())?;
        if !screener_bars_consistent(&daily_bars, &existing, latest_closed_day) {
            continue;
        }

        let bound = FillBound { filled_from: oldest, earliest: Some(oldest) };
        writer
            .put_daily_bars_and_extend(feed, &daily_bars, bound)
            .await
            .map_err(|err| err.to_string())?;
        let merged = merge_fill(progress.get(&series).copied(), bound);
        progress.insert(series, merged);
        imported += 1;
    }

    Ok(ScreenerImportOutcome::Imported(imported))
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
            if let Ok(bars) = writer.reader().stored_daily_bars(Feed::Stock(stock.code, Venue::Krx), from, today).await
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

pub(crate) fn merge_fill(existing: Option<FillBound>, incoming: FillBound) -> FillBound {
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

pub(crate) fn is_series_covered(progress: &BTreeMap<Series, FillBound>, series: Series, target_day: Option<KstDate>) -> bool {
    let Some(bound) = progress.get(&series) else {
        return false;
    };
    if bound.earliest.is_some() {
        return true;
    }
    target_day.is_some_and(|target| bound.filled_from <= target)
}

pub(crate) fn stock_ohlcv_feeds_ordered(ordered: &[UniverseStock]) -> Vec<Feed> {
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

pub(crate) fn index_feeds() -> Vec<Feed> {
    INDEX_CODES.into_iter().map(Feed::Index).collect()
}

pub(crate) fn sector_daily_feeds() -> Vec<Feed> {
    sector_index_codes().into_iter().map(Feed::Index).collect()
}

pub(crate) fn count_filled_sector_daily(progress: &BTreeMap<Series, FillBound>) -> usize {
    sector_daily_feeds()
        .into_iter()
        .filter(|&feed| progress.contains_key(&Series::Daily(feed)))
        .count()
}

pub(crate) fn stock_flow_series_ordered(ordered: &[UniverseStock]) -> Vec<(StockCode, Venue)> {
    let mut out = Vec::with_capacity(ordered.len() * 2);
    for stock in ordered {
        out.push((stock.code, Venue::Krx));
        if stock.nxt_enabled {
            out.push((stock.code, Venue::Combined));
        }
    }
    out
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

    let sector_daily_target = observation_days_back(calendar, latest_closed_day, SECTOR_DAILY_MIN_DAYS);
    for feed in sector_daily_feeds() {
        total_series += 1;
        let day_series = Series::Daily(feed);
        if is_series_covered(progress, day_series, Some(sector_daily_target)) {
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
