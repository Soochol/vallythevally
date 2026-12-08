use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::AtomicBool;

use domain::{Feed, IndexCode, KstDate};
use server::history::{DailyBar, DataKind, FillBound, HistoryWriter, Series};
use tokio::sync::watch;

use crate::calendar::Calendar;
use crate::history::adjust::{detect_daily_mismatch, record_detected_adjustment};
use crate::history::fetch::{FetchStop, RunnerStop, fetch_paged};
use crate::history::nightly::{
    FailedTargets, KindRetry, NightlyProgress, NightlyScope, PassState, all_ohlcv_feeds, record_unsealed_floor,
    run_step,
};
use crate::history::run::{FetchContext, kind_name};
use crate::history::schedule::observation_days_back;
use crate::history::status::{KindProgress, SectorDailyStatus};
use crate::history::wire::{HistoryPayload, HistoryRequestKind};
use crate::history::{SECTOR_DAILY_MIN_DAYS, sector_index_codes};

#[derive(Clone, Copy)]
struct DailyFetchPlan {
    feed: Feed,
    target_day: KstDate,
    latest_closed_day: KstDate,
    stop_at_day: Option<KstDate>,
}

async fn fetch_daily_for_feed(
    ctx: &FetchContext<'_>,
    calendar: &Calendar,
    plan: DailyFetchPlan,
    mut shutdown: watch::Receiver<bool>,
    aborted: &AtomicBool,
) -> Result<Vec<DailyBar>, FetchStop> {
    let DailyFetchPlan { feed, target_day, latest_closed_day, stop_at_day } = plan;
    let kind = match feed {
        Feed::Stock(code, venue) => HistoryRequestKind::Daily {
            code: code.as_str().to_owned(),
            venue,
            base: latest_closed_day.yyyymmdd(),
        },
        Feed::Index(code) => HistoryRequestKind::IndexDaily {
            code: code.as_str().to_owned(),
            base: target_day.yyyymmdd(),
        },
    };
    let single_page = stop_at_day.is_none() && (matches!(feed, Feed::Index(_)) || target_day == latest_closed_day);
    let stop_day = stop_at_day.unwrap_or(target_day);
    let by_day: BTreeMap<KstDate, DailyBar> = fetch_paged(ctx, Some(calendar), kind, true, &mut shutdown, aborted, |by_day: &mut BTreeMap<KstDate, DailyBar>, response| {
        let (rows, empty_response) = match response.payload {
            HistoryPayload::Daily { rows, empty_response } => (rows, empty_response),
            other => return Err(FetchStop::Failed(format!("예상치 못한 일봉 응답 형식: {other:?}"))),
        };
        let mut oldest_in_page: Option<KstDate> = None;
        for bar in rows {
            oldest_in_page = Some(oldest_in_page.map_or(bar.day, |prev| prev.min(bar.day)));
            if !matches!(feed, Feed::Index(_)) || bar.day <= target_day {
                by_day.entry(bar.day).or_insert(bar);
            }
        }
        Ok(single_page || empty_response || oldest_in_page.is_some_and(|oldest| oldest <= stop_day))
    })
    .await?;
    Ok(by_day.into_values().collect())
}

#[derive(Clone, Copy)]
struct DailyContext<'a> {
    writer: &'a HistoryWriter,
    ctx: &'a FetchContext<'a>,
    scope: NightlyScope<'a>,
    target_day: KstDate,
}

async fn run_core_daily_step<F>(
    daily: DailyContext<'_>,
    core_targets: Vec<Feed>,
    pass: &mut PassState<'_>,
    shutdown: &mut watch::Receiver<bool>,
    on_status: &mut F,
) -> Result<Result<BTreeSet<Feed>, RunnerStop>, String>
where
    F: FnMut(NightlyProgress<'_>),
{
    let DailyContext { writer, ctx, scope, target_day } = daily;
    let calendar = scope.calendar;
    let latest_closed_day = scope.latest_closed_day;
    if core_targets.is_empty() {
        pass.status.kinds.insert(kind_name(DataKind::Daily).to_owned(), KindProgress::default());
        return Ok(Ok(BTreeSet::new()));
    }
    let bound = FillBound { filled_from: target_day, earliest: None };
    let progress_ref = pass.progress();
    let step = run_step(
        core_targets,
        ctx,
        shutdown,
        |_| on_status(progress_ref),
        |feed, rx, aborted| async move {
            let plan = DailyFetchPlan { feed, target_day, latest_closed_day, stop_at_day: None };
            fetch_daily_for_feed(ctx, calendar, plan, rx, &aborted).await
        },
        |feed, bars| async move {
            if let Feed::Stock(code, _) = feed
                && let Some(oldest) = bars.iter().map(|bar| bar.day).min()
                && oldest < target_day
            {
                let stored = writer.reader().stored_daily_bars(feed, oldest, target_day.add_days(-1)).await.map_err(|err| err.to_string())?;
                if let Some((adjustment_day, ratio)) = detect_daily_mismatch(&stored, &bars, target_day) {
                    let _ = record_detected_adjustment(writer, code, adjustment_day, ratio, target_day).await.map_err(|err| err.to_string())?;
                }
            }
            if let Some(bar) = bars.into_iter().find(|bar| bar.day == target_day) {
                writer.put_daily_bars_and_extend(feed, &[bar], bound).await.map_err(|err| err.to_string())?;
                Ok(false)
            } else {
                writer.extend_fill(Series::Daily(feed), bound).await.map_err(|err| err.to_string())?;
                Ok(true)
            }
        },
    )
    .await?;
    let (progress, failed) = match pass.finish_step(target_day, step) {
        Ok(res) => res,
        Err(stop) => return Ok(Err(stop)),
    };
    pass.status.kinds.insert(kind_name(DataKind::Daily).to_owned(), progress);
    on_status(pass.progress());
    Ok(Ok(failed))
}

async fn run_sector_daily_step<F>(
    daily: DailyContext<'_>,
    sector_targets: Vec<IndexCode>,
    pass: &mut PassState<'_>,
    shutdown: &mut watch::Receiver<bool>,
    on_status: &mut F,
) -> Result<Result<BTreeSet<IndexCode>, RunnerStop>, String>
where
    F: FnMut(NightlyProgress<'_>),
{
    let DailyContext { writer, ctx, scope, target_day } = daily;
    let calendar = scope.calendar;
    let latest_closed_day = scope.latest_closed_day;
    if sector_targets.is_empty() {
        return Ok(Ok(BTreeSet::new()));
    }
    let d20 = observation_days_back(calendar, target_day, SECTOR_DAILY_MIN_DAYS);
    let initial_progress = writer.reader().index_daily_fill_progress().await.map_err(|err| err.to_string())?;
    let covered_codes: BTreeSet<IndexCode> = initial_progress
        .iter()
        .filter(|(_, bound)| bound.earliest.is_some() || bound.filled_from <= d20)
        .map(|(&code, _)| code)
        .collect();
    let attempted: BTreeSet<IndexCode> = sector_targets.iter().copied().collect();
    let progress_ref = pass.progress();
    let step = run_step(
        sector_targets,
        ctx,
        shutdown,
        |_| on_status(progress_ref),
        |code, rx, aborted| {
            let plan = DailyFetchPlan {
                feed: Feed::Index(code),
                target_day,
                latest_closed_day,
                stop_at_day: (!covered_codes.contains(&code)).then_some(d20),
            };
            async move { fetch_daily_for_feed(ctx, calendar, plan, rx, &aborted).await }
        },
        |code, bars| {
            let feed = Feed::Index(code);
            let (sector_bound, is_empty) = if bars.is_empty() {
                (FillBound { filled_from: target_day, earliest: None }, true)
            } else {
                let oldest = bars.first().map(|bar| bar.day).unwrap_or(target_day).min(target_day);
                (FillBound { filled_from: oldest, earliest: None }, false)
            };
            let has_target = bars.iter().any(|bar| bar.day == target_day);
            async move {
                if is_empty {
                    writer.extend_fill(Series::Daily(feed), sector_bound).await.map_err(|err| err.to_string())?;
                } else {
                    writer.put_daily_bars_and_extend(feed, &bars, sector_bound).await.map_err(|err| err.to_string())?;
                }
                Ok(is_empty || !has_target)
            }
        },
    )
    .await?;
    let (progress, failed) = match pass.finish_step(target_day, step) {
        Ok(res) => res,
        Err(stop) => return Ok(Err(stop)),
    };
    let filled_series = sector_index_codes()
        .into_iter()
        .filter(|code| initial_progress.contains_key(code) || (attempted.contains(code) && !failed.contains(code)))
        .count();
    pass.sector_daily = Some(SectorDailyStatus {
        target_day: Some(target_day.yyyymmdd()),
        done: progress.done,
        failed: progress.failed,
        total: progress.total,
        filled_series,
    });
    on_status(pass.progress());
    Ok(Ok(failed))
}

pub(super) async fn run_daily_kind<F>(
    writer: &HistoryWriter,
    ctx: &FetchContext<'_>,
    scope: NightlyScope<'_>,
    target_day: KstDate,
    pass: &mut PassState<'_>,
    shutdown: &mut watch::Receiver<bool>,
    on_status: &mut F,
) -> Result<Result<bool, RunnerStop>, String>
where
    F: FnMut(NightlyProgress<'_>),
{
    let daily = DailyContext { writer, ctx, scope, target_day };
    let (core_targets, sector_targets) = match pass.retry_state.get(target_day, DataKind::Daily) {
        Some(KindRetry { failed: FailedTargets::Daily { feeds, sectors }, .. }) => {
            (feeds.iter().copied().collect(), sectors.iter().copied().collect())
        }
        _ => (all_ohlcv_feeds(scope.universe), sector_index_codes()),
    };
    let failed_core = match run_core_daily_step(daily, core_targets, pass, shutdown, on_status).await? {
        Ok(failed) => failed,
        Err(stop) => return Ok(Err(stop)),
    };
    let failed_sectors = match run_sector_daily_step(daily, sector_targets, pass, shutdown, on_status).await? {
        Ok(failed) => failed,
        Err(stop) => return Ok(Err(stop)),
    };
    if failed_core.is_empty() && failed_sectors.is_empty() {
        return Ok(Ok(true));
    }
    record_unsealed_floor(&mut pass.persistent_floors, &pass.seals, DataKind::Daily, target_day);
    pass.retry_state.record_failure(
        target_day,
        DataKind::Daily,
        FailedTargets::Daily { feeds: failed_core, sectors: failed_sectors },
        ctx.clock.now(),
    );
    pass.blocked_kinds.insert(DataKind::Daily);
    Ok(Ok(false))
}
