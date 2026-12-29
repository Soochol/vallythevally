use std::sync::Arc;

use axum::Json;
use axum::extract::Query;
use axum::extract::rejection::QueryRejection;
use contract::ops::{OpsTraffic, OpsTrafficRange};
use domain::{KstTime, TimeOfDay};
use serde::Deserialize;
use tokio::time::MissedTickBehavior;

use super::status;
use crate::app::{AppState, Shared, wait_for_shutdown};
use crate::error::ApiError;
use crate::store::{MinuteSpan, TrafficMinute};

pub(super) const MINUTE_SECS: i64 = 60;

#[derive(Debug, Clone, Copy)]
struct Sample {
    minute: i64,
    refused_connections: Option<u64>,
    refused_reads: u64,
}

#[derive(Debug, Clone, Copy)]
struct Open {
    connections: Option<u32>,
    visitor_connections: Option<u32>,
}

fn minute_between(previous: Sample, current: Sample, open: Open) -> TrafficMinute {
    let consecutive = current.minute == previous.minute + 1;
    let since = |before: u64, now: u64| now.checked_sub(before).unwrap_or(now);
    let refused_connections = previous.refused_connections.zip(current.refused_connections).map(|(before, now)| since(before, now));
    TrafficMinute {
        minute: current.minute - 1,
        connections: open.connections,
        visitor_connections: open.visitor_connections,
        refused_connections: refused_connections.filter(|_| consecutive),
        refused_reads: consecutive.then(|| since(previous.refused_reads, current.refused_reads)),
    }
}

async fn sample(state: &AppState, minute: i64) -> (Sample, Open) {
    let health = status::hub_health(state).await;
    let connections = health.and_then(status::connections);
    let visitors = health.and_then(status::visitors);
    let refused_reads = status::read_rejections(state).iter().map(|rejections| rejections.count).sum();
    (
        Sample { minute, refused_connections: connections.map(|shown| shown.rejected), refused_reads },
        Open { connections: connections.map(|shown| shown.connections), visitor_connections: visitors.map(|shown| shown.connections) },
    )
}

pub(crate) fn spawn_traffic(state: &Arc<AppState>) {
    let weak = Arc::downgrade(state);
    let mut shutdown = state.shutdown.clone();
    let every = state.operator_config().traffic_poll_interval;
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
        ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut last: Option<Sample> = None;
        loop {
            tokio::select! {
                biased;
                _ = wait_for_shutdown(&mut shutdown) => return,
                _ = ticker.tick() => {}
            }
            let Some(state) = weak.upgrade() else { return };
            let minute = state.clock.now_secs().div_euclid(MINUTE_SECS);
            if last.is_some_and(|sample| sample.minute == minute) {
                continue;
            }
            let (current, open) = sample(&state, minute).await;
            if let Some(previous) = last.replace(current)
                && let Err(error) = state.store.record_traffic(minute_between(previous, current, open)).await
            {
                tracing::warn!(%error, "접속과 거절 기록을 남기지 못했습니다");
            }
        }
    });
}

#[derive(Deserialize)]
pub(super) struct TrafficQuery {
    range: OpsTrafficRange,
}

fn span(range: OpsTrafficRange) -> (i64, u32) {
    match range {
        OpsTrafficRange::Today => (0, 1),
        OpsTrafficRange::Week => (6, 10),
        OpsTrafficRange::Month => (29, 30),
    }
}

pub(super) struct Window {
    pub range: OpsTrafficRange,
    pub from: i64,
    pub span: MinuteSpan,
    pub step_secs: u32,
}

pub(super) fn window(state: &AppState, query: Result<Query<TrafficQuery>, QueryRejection>) -> Result<Window, ApiError> {
    let Ok(Query(TrafficQuery { range })) = query else { return Err(ApiError::invalid_request("기간은 today, week, month 중 하나입니다")) };
    let now = KstTime::from_unix(state.clock.now_secs());
    let (days_before, step_minutes) = span(range);
    let from = KstTime::from_kst_civil(now.kst_date().add_days(-days_before), TimeOfDay::hms(0, 0, 0).ok_or_else(ApiError::internal)?).unix();
    let span = MinuteSpan { from: from / MINUTE_SECS, end: now.unix().div_euclid(MINUTE_SECS), step: i64::from(step_minutes) };
    Ok(Window { range, from, span, step_secs: step_minutes * MINUTE_SECS as u32 })
}

pub(super) async fn traffic(state: Shared, query: Result<Query<TrafficQuery>, QueryRejection>) -> Result<Json<OpsTraffic>, ApiError> {
    let Window { range, from, span, step_secs } = window(&state, query)?;
    let buckets = state.store.traffic_buckets(span.from, span.end, span.step).await?;
    Ok(Json(OpsTraffic {
        range,
        from,
        step_secs,
        connections: buckets.iter().map(|bucket| bucket.connections).collect(),
        visitor_connections: buckets.iter().map(|bucket| bucket.visitor_connections).collect(),
        refused_connections: buckets.iter().map(|bucket| bucket.refused_connections).collect(),
        refused_reads: buckets.iter().map(|bucket| bucket.refused_reads).collect(),
        unknown_minutes: buckets.iter().map(|bucket| bucket.unknown_minutes).collect(),
    }))
}
