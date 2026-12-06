use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use domain::{Feed, KstDate, Ohlcv, StockCode, Venue};
use server::history::{
    AdjustmentRatio, AdjustmentState, DailyBar, FillBound, HistoryError, HistoryWriter, MinuteDay, MinuteOfDay, RebuildPlan, Series, VenueRebuild,
};
use server::shared_data::{Board, DataKind as SharedDataKind, SnapshotBody};
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::client::FetchError;
use crate::history::fetch::{FetchStop, MinuteFetchPlan, fetch_minute_pages, fetch_paged};
use crate::history::run::FetchContext;
use crate::history::schedule::{observation_days_back, previous_observation_day};
use crate::history::wire::{HistoryFetchRequest, HistoryPayload, HistoryRequestKind};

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

impl From<FetchStop> for RebuildFailure {
    fn from(stop: FetchStop) -> Self {
        match stop {
            FetchStop::DailyLimit(msg) => RebuildFailure::DailyLimit(msg),
            FetchStop::Shutdown | FetchStop::WindowClosed | FetchStop::Aborted => RebuildFailure::Shutdown,
            FetchStop::Failed(msg) => RebuildFailure::Fetch(FetchError::Failed(msg)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MorningCheckOutcome {
    NoSnapshot,
    Checked {
        candidates: usize,
        rebuilt: usize,
        daily_limit_reached: bool,
    },
}

fn ohlc_prices_differ(left: &Ohlcv, right: &Ohlcv) -> bool {
    left.open() != right.open()
        || left.high() != right.high()
        || left.low() != right.low()
        || left.close() != right.close()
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
        if ohlc_prices_differ(&stored_bar.ohlcv, &bar.ohlcv) && stored_bar.ohlcv.close() != bar.ohlcv.close() {
            let replace = latest_mismatch.is_none_or(|(prev_day, _, _)| bar.day > prev_day);
            if replace {
                latest_mismatch = Some((bar.day, stored_bar, bar));
            }
        }
    }

    let (mismatch_day, stored_bar, fetched_bar) = latest_mismatch?;
    let num = fetched_bar.ohlcv.close().centi();
    let den = stored_bar.ohlcv.close().centi();
    if num == den {
        return None;
    }
    let ratio = AdjustmentRatio::new(num, den).ok()?;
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

async fn fetch_full_daily(
    ctx: &FetchContext<'_>,
    code: StockCode,
    venue: Venue,
    cutoff_day: KstDate,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<Vec<DailyBar>, RebuildFailure> {
    let kind = HistoryRequestKind::Daily {
        code: code.as_str().to_owned(),
        venue,
        base: cutoff_day.yyyymmdd(),
    };
    let aborted = AtomicBool::new(false);
    let by_day: BTreeMap<KstDate, DailyBar> = fetch_paged(ctx, None, kind, true, shutdown, &aborted, |by_day: &mut BTreeMap<KstDate, DailyBar>, response| {
        let (rows, empty_response) = match response.payload {
            HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
            other => return Err(FetchStop::Failed(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
        };
        for bar in rows {
            if bar.day <= cutoff_day {
                by_day.entry(bar.day).or_insert(bar);
            }
        }
        Ok(empty_response)
    })
    .await?;
    Ok(by_day.into_values().collect())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RebuildTarget {
    pub code: StockCode,
    pub nxt_enabled: bool,
    pub adjustment_day: KstDate,
    pub cutoff_day: KstDate,
    pub rebuilt_on: KstDate,
}

pub async fn rebuild_stock(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    target: RebuildTarget,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<(), RebuildFailure> {
    let RebuildTarget { code, nxt_enabled, adjustment_day, cutoff_day, rebuilt_on } = target;
    let mut venues = BTreeSet::new();
    venues.insert(Venue::Krx);
    if nxt_enabled {
        venues.insert(Venue::Combined);
        venues.insert(Venue::Nxt);
    }
    for stored in writer.reader().stored_venues(code).await.map_err(RebuildFailure::Store)? {
        venues.insert(stored);
    }

    let minute_cutoff = observation_days_back(calendar, cutoff_day, REBUILD_MINUTE_DAYS);
    let mut venue_rebuilds = Vec::with_capacity(venues.len());
    let aborted = AtomicBool::new(false);

    for venue in venues {
        let daily_bars = fetch_full_daily(ctx, code, venue, cutoff_day, shutdown).await?;
        let minute_plan = MinuteFetchPlan {
            feed: Feed::Stock(code, venue),
            base_day: cutoff_day,
            stop_before_day: Some(minute_cutoff),
            max_day_inclusive: cutoff_day,
        };
        let minute_res = fetch_minute_pages(ctx, None, minute_plan, shutdown, &aborted).await?;
        let preserved_post_adj = writer
            .reader()
            .stored_minute_days_from(Feed::Stock(code, venue), adjustment_day)
            .await
            .map_err(RebuildFailure::Store)?;
        let mut merged_minutes: BTreeMap<KstDate, MinuteDay> = BTreeMap::new();
        for day in preserved_post_adj {
            merged_minutes.insert(day.day(), day);
        }
        for day in minute_res.days {
            merged_minutes.insert(day.day(), day);
        }
        let minute_days: Vec<MinuteDay> = merged_minutes.into_values().collect();

        let existing_minute = writer
            .reader()
            .fill_bound(Series::Minute(Feed::Stock(code, venue)))
            .await
            .map_err(RebuildFailure::Store)?;
        let new_oldest_minute = minute_res.oldest_complete_day;
        let combined_minute_from = match (existing_minute.map(|b| b.filled_from), new_oldest_minute) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let minute_fill = combined_minute_from.map(|filled_from| {
            let earliest = if minute_res.reached_earliest {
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
        rebuilt_on,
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
    cutoff_day: KstDate,
    rebuilt_on: KstDate,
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
            cutoff_day,
            rebuilt_on,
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

pub fn has_morning_snapshot(shared_dir: &Path, today: KstDate) -> bool {
    let board = Board::<SnapshotBody>::new(SharedDataKind::SnapshotKrx);
    board.poll(shared_dir);
    board
        .current()
        .is_some_and(|loaded| loaded.header.observation_date == today.yyyymmdd())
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
                venue: Venue::Krx,
                base: prev_day.yyyymmdd(),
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
        let fetched: Vec<DailyBar> = match response.payload {
            HistoryPayload::Daily { rows, .. } => rows.into_iter().filter(|bar| bar.day <= prev_day).collect(),
            _ => continue,
        };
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
                    cutoff_day: prev_day,
                    rebuilt_on: today,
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

    #[test]
    fn detect_daily_mismatch_ignores_volume_only_and_same_close_diffs() {
        let stored = vec![bar(d(5), 10_200, 120)];
        let volume_only = vec![bar(d(6), 10_500, 150), bar(d(5), 10_200, 999)];
        assert_eq!(detect_daily_mismatch(&stored, &volume_only, d(6)), None);

        let same_close_diff_open = DailyBar {
            day: d(5),
            ohlcv: Ohlcv::try_new(
                Price::from_centi(10_100 * 100).unwrap(),
                Price::from_centi(10_300 * 100).unwrap(),
                Price::from_centi(10_000 * 100).unwrap(),
                Price::from_centi(10_200 * 100).unwrap(),
                Volume(120),
            )
            .unwrap(),
            traded_won: None,
        };
        assert_eq!(detect_daily_mismatch(&stored, &[bar(d(6), 10_500, 150), same_close_diff_open], d(6)), None);
    }
}
