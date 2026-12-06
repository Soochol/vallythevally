use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;
use std::path::Path;

use domain::{Feed, KstDate, StockCode, Venue};
use server::history::{
    AdjustmentRatio, AdjustmentState, DailyBar, FillBound, HistoryError, HistoryWriter, MinuteBar, MinuteDay, MinuteOfDay, RebuildPlan, Series, VenueRebuild,
};
use server::shared_data::{Board, DataKind as SharedDataKind, SnapshotBody};
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::client::FetchError;
use crate::history::run::FetchContext;
use crate::history::schedule::{observation_days_back, previous_observation_day};
use crate::history::wire::{HistoryCursor, HistoryFetchRequest, HistoryPayload, HistoryRequestKind, WireDailyBar, WireMinuteBar, WireVenue};

const MAX_LANE_LOST_RESTARTS: usize = 3;
const REBUILD_MINUTE_DAYS: usize = 250;
const REGULAR_CLOSE_MINUTE: u16 = 15 * 60 + 30;

#[derive(Debug)]
pub enum RebuildFailure {
    DailyLimit(String),
    Shutdown,
    Fetch(FetchError),
    Store(HistoryError),
    InvalidData(String),
}

impl fmt::Display for RebuildFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RebuildFailure::DailyLimit(msg) => write!(f, "일일 한도 초과: {msg}"),
            RebuildFailure::Shutdown => f.write_str("종료 요청으로 재구축을 중단했습니다"),
            RebuildFailure::Fetch(err) => err.fmt(f),
            RebuildFailure::Store(err) => err.fmt(f),
            RebuildFailure::InvalidData(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for RebuildFailure {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MorningCheckOutcome {
    NoSnapshot,
    Checked {
        candidates: usize,
        rebuilt: usize,
        daily_limit_reached: bool,
    },
}

pub fn detect_daily_mismatch(stored: &[DailyBar], fetched: &[DailyBar], target_day: KstDate) -> Option<(KstDate, AdjustmentRatio)> {
    let stored_by_day: HashMap<KstDate, DailyBar> = stored
        .iter()
        .copied()
        .filter(|bar| bar.day < target_day)
        .map(|bar| (bar.day, bar))
        .collect();

    let mut latest_mismatch: Option<(KstDate, DailyBar, DailyBar)> = None;
    for &bar in fetched {
        if bar.day >= target_day {
            continue;
        }
        let Some(&stored_bar) = stored_by_day.get(&bar.day) else {
            continue;
        };
        if stored_bar.ohlcv != bar.ohlcv {
            let replace = latest_mismatch.is_none_or(|(prev_day, _, _)| bar.day > prev_day);
            if replace {
                latest_mismatch = Some((bar.day, stored_bar, bar));
            }
        }
    }

    let (mismatch_day, stored_bar, fetched_bar) = latest_mismatch?;
    let ratio = AdjustmentRatio::new(fetched_bar.ohlcv.close().centi(), stored_bar.ohlcv.close().centi()).ok()?;
    let adjustment_day = fetched
        .iter()
        .map(|bar| bar.day)
        .filter(|&day| day > mismatch_day)
        .min()
        .unwrap_or(target_day);
    Some((adjustment_day, ratio))
}

pub async fn record_detected_adjustment(
    writer: &HistoryWriter,
    code: StockCode,
    adjustment_day: KstDate,
    ratio: AdjustmentRatio,
    found_on: KstDate,
) -> Result<AdjustmentState, HistoryError> {
    writer.record_adjustment(code, adjustment_day, ratio, found_on).await
}

fn decode_daily_rows(rows: Vec<WireDailyBar>) -> Result<Vec<DailyBar>, RebuildFailure> {
    rows.into_iter()
        .map(|row| DailyBar::try_from(row).map_err(RebuildFailure::InvalidData))
        .collect()
}

fn decode_minute_rows(rows: Vec<WireMinuteBar>) -> Result<Vec<(KstDate, MinuteBar)>, RebuildFailure> {
    rows.into_iter()
        .map(|row| <(KstDate, MinuteBar)>::try_from(row).map_err(RebuildFailure::InvalidData))
        .collect()
}

async fn fetch_full_daily(
    ctx: &FetchContext<'_>,
    code: StockCode,
    venue: Venue,
    today: KstDate,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<Vec<DailyBar>, RebuildFailure> {
    let kind = HistoryRequestKind::Daily {
        code: code.as_str().to_owned(),
        venue: venue.into(),
        base: today.yyyymmdd(),
    };
    'attempt: for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut by_day: BTreeMap<KstDate, DailyBar> = BTreeMap::new();
        let mut cursor: Option<HistoryCursor> = None;
        loop {
            if *shutdown.borrow() {
                return Err(RebuildFailure::Shutdown);
            }
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
                        other => return Err(RebuildFailure::InvalidData(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
                    };
                    for bar in decode_daily_rows(rows)? {
                        by_day.entry(bar.day).or_insert(bar);
                    }
                    if empty_response || response.next.is_none() {
                        return Ok(by_day.into_values().collect());
                    }
                    cursor = response.next;
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => {
                    continue 'attempt;
                }
                Err(FetchError::UnknownSymbol) => return Ok(Vec::new()),
                Err(FetchError::DailyLimit(msg)) => return Err(RebuildFailure::DailyLimit(msg)),
                Err(err) => return Err(RebuildFailure::Fetch(err)),
            }
        }
    }
    Err(RebuildFailure::Fetch(FetchError::LaneLost("일봉 재구축 연속조회 재시도 한도를 넘었습니다".to_owned())))
}

async fn fetch_recent_minutes(
    ctx: &FetchContext<'_>,
    code: StockCode,
    venue: Venue,
    today: KstDate,
    minute_cutoff: KstDate,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(Vec<MinuteDay>, bool), RebuildFailure> {
    let kind = HistoryRequestKind::Minute {
        code: code.as_str().to_owned(),
        venue: venue.into(),
        base: today.yyyymmdd(),
    };
    for attempt in 0..=MAX_LANE_LOST_RESTARTS {
        let mut by_day: BTreeMap<KstDate, BTreeMap<MinuteOfDay, MinuteBar>> = BTreeMap::new();
        let mut cursor: Option<HistoryCursor> = None;
        let mut reached_earliest = false;
        let mut restart = false;
        loop {
            if *shutdown.borrow() {
                return Err(RebuildFailure::Shutdown);
            }
            let req = HistoryFetchRequest { kind: kind.clone(), cursor };
            match ctx.fetch(&req, shutdown).await {
                Ok(response) => {
                    let (rows, empty_response) = match response.payload {
                        HistoryPayload::Minute { rows, empty_response } => (rows, empty_response),
                        other => return Err(RebuildFailure::InvalidData(format!("예상치 못한 분봉 응답 형식: {other:?}"))),
                    };
                    let parsed = decode_minute_rows(rows)?;
                    let oldest_in_page = parsed.iter().map(|(day, _)| *day).min();
                    for (day, bar) in parsed {
                        by_day.entry(day).or_default().entry(bar.minute()).or_insert(bar);
                    }
                    if empty_response || response.next.is_none() {
                        reached_earliest = true;
                        break;
                    }
                    if oldest_in_page.is_some_and(|oldest| oldest < minute_cutoff) {
                        break;
                    }
                    cursor = response.next;
                }
                Err(FetchError::LaneLost(_)) if attempt < MAX_LANE_LOST_RESTARTS => {
                    restart = true;
                    break;
                }
                Err(FetchError::UnknownSymbol) => {
                    reached_earliest = true;
                    by_day.clear();
                    break;
                }
                Err(FetchError::DailyLimit(msg)) => return Err(RebuildFailure::DailyLimit(msg)),
                Err(err) => return Err(RebuildFailure::Fetch(err)),
            }
        }
        if restart {
            continue;
        }
        let mut minute_days = Vec::with_capacity(by_day.len());
        for (day, bars_map) in by_day {
            let bars: Vec<MinuteBar> = bars_map.into_values().collect();
            if !bars.is_empty() {
                minute_days.push(MinuteDay::new(day, bars).map_err(RebuildFailure::Store)?);
            }
        }
        return Ok((minute_days, reached_earliest));
    }
    Err(RebuildFailure::Fetch(FetchError::LaneLost("분봉 재구축 연속조회 재시도 한도를 넘었습니다".to_owned())))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RebuildTarget {
    pub code: StockCode,
    pub nxt_enabled: bool,
    pub adjustment_day: KstDate,
    pub today: KstDate,
}

pub async fn rebuild_stock(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    target: RebuildTarget,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(), RebuildFailure> {
    let RebuildTarget { code, nxt_enabled, adjustment_day, today } = target;
    let mut venues = BTreeSet::new();
    venues.insert(Venue::Krx);
    if nxt_enabled {
        venues.insert(Venue::Combined);
        venues.insert(Venue::Nxt);
    }
    for stored in writer.reader().stored_venues(code).await.map_err(RebuildFailure::Store)? {
        venues.insert(stored);
    }

    let minute_cutoff = observation_days_back(calendar, today, REBUILD_MINUTE_DAYS);
    let mut venue_rebuilds = Vec::with_capacity(venues.len());

    for venue in venues {
        let daily_bars = fetch_full_daily(ctx, code, venue, today, shutdown).await?;
        let (minute_days, reached_earliest) = fetch_recent_minutes(ctx, code, venue, today, minute_cutoff, shutdown).await?;

        let existing_minute = writer
            .reader()
            .fill_bound(Series::Minute(Feed::Stock(code, venue)))
            .await
            .map_err(RebuildFailure::Store)?;
        let new_oldest_minute = minute_days.first().map(MinuteDay::day);
        let combined_minute_from = match (existing_minute.map(|b| b.filled_from), new_oldest_minute) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let minute_fill = combined_minute_from.map(|filled_from| {
            let earliest = if reached_earliest {
                match existing_minute.and_then(|b| b.earliest) {
                    Some(prev) => Some(prev.min(filled_from)),
                    None => Some(filled_from),
                }
            } else {
                existing_minute.and_then(|b| b.earliest)
            };
            FillBound { filled_from, earliest }
        });
        let daily_fill = daily_bars.first().map(|first| FillBound {
            filled_from: first.day,
            earliest: Some(first.day),
        });

        venue_rebuilds.push(VenueRebuild {
            venue,
            minute_days,
            minute_fill,
            daily_bars,
            daily_fill,
        });
    }

    let plan = RebuildPlan {
        code,
        adjustment_day,
        rebuilt_on: today,
        scale_minutes_before: Some(adjustment_day),
        venues: venue_rebuilds,
    };

    match writer.rebuild_series(plan).await {
        Ok(()) | Err(HistoryError::AlreadyRebuilt { .. }) => Ok(()),
        Err(err) => Err(RebuildFailure::Store(err)),
    }
}

pub async fn process_pending_adjustments(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    universe_nxt_map: &HashMap<StockCode, bool>,
    today: KstDate,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<usize, RebuildFailure> {
    let pending = writer.reader().pending_adjustments().await.map_err(RebuildFailure::Store)?;
    let mut rebuilt = 0usize;
    for event in pending {
        if *shutdown.borrow() {
            return Err(RebuildFailure::Shutdown);
        }
        let nxt_enabled = universe_nxt_map.get(&event.code).copied().unwrap_or(false);
        let target = RebuildTarget {
            code: event.code,
            nxt_enabled,
            adjustment_day: event.day,
            today,
        };
        match rebuild_stock(writer, ctx, calendar, target, shutdown).await {
            Ok(()) => {
                rebuilt += 1;
                tracing::info!(code = event.code.as_str(), adjustment_day = %event.day, "수정주가 재구축을 마쳤습니다");
            }
            Err(RebuildFailure::DailyLimit(msg)) => return Err(RebuildFailure::DailyLimit(msg)),
            Err(RebuildFailure::Shutdown) => return Err(RebuildFailure::Shutdown),
            Err(err) => {
                tracing::warn!(code = event.code.as_str(), adjustment_day = %event.day, %err, "수정주가 재구축에 실패해 다음 기회에 다시 시도합니다");
            }
        }
    }
    Ok(rebuilt)
}

pub async fn run_morning_check(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    shared_dir: &Path,
    universe_nxt_map: &HashMap<StockCode, bool>,
    today: KstDate,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<MorningCheckOutcome, String> {
    let board = Board::<SnapshotBody>::new(SharedDataKind::SnapshotKrx);
    board.poll(shared_dir);
    let Some(loaded) = board.current() else {
        return Ok(MorningCheckOutcome::NoSnapshot);
    };
    if loaded.header.observation_date != today.yyyymmdd() {
        return Ok(MorningCheckOutcome::NoSnapshot);
    }

    let prev_day = previous_observation_day(calendar, today);
    let regular_close = MinuteOfDay::new(REGULAR_CLOSE_MINUTE).expect("15:30은 유효한 분이다");
    let mut candidates = 0usize;
    let mut rebuilt = 0usize;
    let mut daily_limit_reached = false;

    for row in &loaded.body.stocks {
        if *shutdown.borrow() {
            break;
        }
        if row.base_won == 0 {
            continue;
        }
        let Ok(code) = StockCode::parse(&row.code) else {
            continue;
        };
        let feed = Feed::Stock(code, Venue::Krx);
        let Some(minute_day) = writer.reader().stored_minute_day(feed, prev_day).await.map_err(|err| err.to_string())? else {
            continue;
        };
        let Some(close_bar) = minute_day.bars().iter().rev().find(|bar| bar.minute() <= regular_close) else {
            continue;
        };
        let expected_centi = row.base_won.saturating_mul(100);
        if close_bar.ohlcv().close().centi() == expected_centi {
            continue;
        }

        candidates += 1;
        let req = HistoryFetchRequest {
            kind: HistoryRequestKind::Daily {
                code: code.as_str().to_owned(),
                venue: WireVenue::Krx,
                base: today.yyyymmdd(),
            },
            cursor: None,
        };
        let response = match ctx.fetch(&req, shutdown).await {
            Ok(resp) => resp,
            Err(FetchError::DailyLimit(_)) => {
                daily_limit_reached = true;
                break;
            }
            Err(FetchError::UnknownSymbol) => continue,
            Err(err) => {
                tracing::warn!(code = code.as_str(), %err, "아침 수정주가 후보 확인 조회에 실패했습니다");
                continue;
            }
        };
        let rows = match response.payload {
            HistoryPayload::Daily { rows, .. } => rows,
            _ => continue,
        };
        let fetched: Vec<DailyBar> = rows.into_iter().filter_map(|r| DailyBar::try_from(r).ok()).collect();
        let Some(oldest) = fetched.iter().map(|bar| bar.day).min() else {
            continue;
        };
        let stored = writer
            .reader()
            .stored_daily_bars(feed, oldest, prev_day)
            .await
            .map_err(|err| err.to_string())?;
        if let Some((adjustment_day, ratio)) = detect_daily_mismatch(&stored, &fetched, today) {
            let state = record_detected_adjustment(writer, code, adjustment_day, ratio, today)
                .await
                .map_err(|err| err.to_string())?;
            if matches!(state, AdjustmentState::Pending { .. }) {
                let nxt_enabled = universe_nxt_map.get(&code).copied().unwrap_or(false);
                let target = RebuildTarget {
                    code,
                    nxt_enabled,
                    adjustment_day,
                    today,
                };
                match rebuild_stock(writer, ctx, calendar, target, shutdown).await {
                    Ok(()) => rebuilt += 1,
                    Err(RebuildFailure::DailyLimit(_)) => {
                        daily_limit_reached = true;
                        break;
                    }
                    Err(RebuildFailure::Shutdown) => break,
                    Err(err) => {
                        tracing::warn!(code = code.as_str(), %err, "아침 수정주가 재구축에 실패했습니다");
                    }
                }
            }
        }
    }

    Ok(MorningCheckOutcome::Checked {
        candidates,
        rebuilt,
        daily_limit_reached,
    })
}

#[cfg(test)]
mod tests {
    use domain::{Ohlcv, Price, Volume};

    use super::*;

    fn bar(day: KstDate, close_won: u64, volume: u64) -> DailyBar {
        let p = Price::from_centi(close_won * 100).unwrap();
        let ohlcv = Ohlcv::try_new(p, p, p, p, Volume(volume)).unwrap();
        DailyBar { day, ohlcv, traded_won: None }
    }

    fn d(day: u8) -> KstDate {
        KstDate::new(2026, 11, day).unwrap()
    }

    #[test]
    fn detect_daily_mismatch_finds_latest_overlap_and_ratio() {
        let stored = vec![bar(d(4), 10_000, 100), bar(d(5), 10_200, 120)];
        let fetched_same = vec![bar(d(6), 10_500, 150), bar(d(5), 10_200, 120), bar(d(4), 10_000, 100)];
        assert_eq!(detect_daily_mismatch(&stored, &fetched_same, d(6)), None);

        let fetched_split = vec![bar(d(6), 5_150, 300), bar(d(5), 5_100, 240), bar(d(4), 5_000, 200)];
        let (adj_day, ratio) = detect_daily_mismatch(&stored, &fetched_split, d(6)).unwrap();
        assert_eq!(adj_day, d(6));
        assert_eq!(ratio.num(), 5_100 * 100);
        assert_eq!(ratio.den(), 10_200 * 100);
    }

    #[test]
    fn detect_daily_mismatch_uses_earliest_fetched_day_after_mismatch() {
        let stored = vec![bar(d(4), 10_000, 100)];
        let fetched = vec![bar(d(9), 5_200, 200), bar(d(6), 5_100, 200), bar(d(4), 5_000, 200)];
        let (adj_day, ratio) = detect_daily_mismatch(&stored, &fetched, d(9)).unwrap();
        assert_eq!(adj_day, d(6));
        assert_eq!(ratio.num(), 5_000 * 100);
        assert_eq!(ratio.den(), 10_000 * 100);
    }
}
