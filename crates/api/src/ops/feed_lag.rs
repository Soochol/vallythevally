use std::path::Path;
use std::sync::Arc;

use axum::Json;
use axum::extract::Query;
use axum::extract::rejection::QueryRejection;
use browser_contract::UnixSeconds;
use contract::ops::OpsFeedLag;
use server::shared_reads::read_collector_status;
use tokio::time::MissedTickBehavior;

use super::network::{gateway, noted, round_trip_ms};
use super::traffic::{MINUTE_SECS, TrafficQuery, Window, window};
use crate::app::{AppState, Shared, wait_for_shutdown};
use crate::error::ApiError;
use crate::store::{NetworkMinute, ProbeMinute, QuoteLagRow};

async fn recent_quote_lag(state: &AppState, socket: &Path) -> Vec<QuoteLagRow> {
    let asked = read_collector_status(socket, UnixSeconds(state.clock.now_secs()));
    let Ok(Ok(page)) = tokio::time::timeout(state.operator_config().socket_timeout, asked).await else { return Vec::new() };
    page.status
        .into_iter()
        .flat_map(|status| status.keys)
        .flat_map(|key| {
            key.quote_lag.into_iter().map(move |lag| QuoteLagRow { minute: lag.minute, key_name: key.name.clone(), books: lag.books, median_secs: lag.median_secs, max_secs: lag.max_secs })
        })
        .collect()
}

async fn probe(state: &AppState, minute: &mut NetworkMinute) {
    let Some(internet) = state.operator_config().internet_probe else { return };
    let to_gateway = async {
        match gateway().await {
            Some(address) => Some(round_trip_ms(address).await),
            None => None,
        }
    };
    let (gateway_answer, internet_answer) = tokio::join!(to_gateway, round_trip_ms(internet));
    if let Some(answer) = gateway_answer {
        minute.gateway = noted(minute.gateway, answer);
    }
    minute.internet = noted(minute.internet, internet_answer);
}

async fn record(state: &AppState, network: NetworkMinute) -> Result<(), sqlx::Error> {
    if network.internet != ProbeMinute::default() {
        state.store.record_network(network).await?;
    }
    if let Some(socket) = &state.operator_config().collector_socket {
        state.store.record_quote_lag(recent_quote_lag(state, socket).await).await?;
    }
    Ok(())
}

pub(crate) fn spawn_feed_lag(state: &Arc<AppState>) {
    let config = state.operator_config();
    if config.collector_socket.is_none() && config.internet_probe.is_none() {
        return;
    }
    let weak = Arc::downgrade(state);
    let mut shutdown = state.shutdown.clone();
    let every = config.feed_lag_poll_interval;
    let started_minute = state.clock.now_secs().div_euclid(MINUTE_SECS);
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
        ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let empty = |minute: i64| NetworkMinute { minute, gateway: ProbeMinute::default(), internet: ProbeMinute::default() };
        let mut network = empty(started_minute);
        loop {
            tokio::select! {
                biased;
                _ = wait_for_shutdown(&mut shutdown) => return,
                _ = ticker.tick() => {}
            }
            let Some(state) = weak.upgrade() else { return };
            let minute = state.clock.now_secs().div_euclid(MINUTE_SECS);
            if minute != network.minute {
                let ended = std::mem::replace(&mut network, empty(minute));
                if let Err(error) = record(&state, ended).await {
                    tracing::warn!(%error, "시세 지연과 인터넷 응답 기록을 남기지 못했습니다");
                }
            }
            probe(&state, &mut network).await;
        }
    });
}

pub(super) async fn feed_lag(state: Shared, query: Result<Query<TrafficQuery>, QueryRejection>) -> Result<Json<OpsFeedLag>, ApiError> {
    let Window { range, from, span, step_secs } = window(&state, query)?;
    let (quotes, network) = tokio::try_join!(state.store.quote_lag_buckets(span), state.store.network_buckets(span))?;
    Ok(Json(OpsFeedLag {
        range,
        from,
        step_secs,
        median_secs: quotes.iter().map(|bucket| bucket.median_secs).collect(),
        max_secs: quotes.iter().map(|bucket| bucket.max_secs).collect(),
        gateway_ms: network.iter().map(|bucket| bucket.gateway_ms).collect(),
        internet_ms: network.iter().map(|bucket| bucket.internet_ms).collect(),
        gateway_lost: network.iter().map(|bucket| bucket.gateway_lost).collect(),
        internet_lost: network.iter().map(|bucket| bucket.internet_lost).collect(),
    }))
}
