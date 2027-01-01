use std::sync::Arc;

use domain::{KstDate, KstTime};

use super::dto::MarketOverviewContext;
use super::samples::Sample;
use super::session::{board_matches_day, observation_day, phase_at};
use super::{OverviewHost, host_is_trading_day, host_trading_days};
use crate::api::{ApiErrorCode, Broker, Market};
use crate::http::{ApiFailure, AppState};
use crate::shared_data::{Board, DataKind, Loaded, MarketCards, SharedData, broker_of_part, to_api_broker};

pub(super) enum Answer<'a, T> {
    Shared(T),
    AskBroker(&'a AppState),
}

pub(super) fn shared_or_broker<H: OverviewHost + ?Sized, T>(host: &H, shared: Result<T, ApiFailure>) -> Result<Answer<'_, T>, ApiFailure> {
    match (shared, host.operator_sources()) {
        (Ok(card), _) => Ok(Answer::Shared(card)),
        (Err(_), Some(st)) => Ok(Answer::AskBroker(st)),
        (Err(not_prepared), None) => Err(not_prepared),
    }
}

pub(super) async fn answer<'a, H: OverviewHost + ?Sized, T: Clone>(
    host: &'a H,
    market: Market,
    label: &str,
    pick: impl FnOnce(&MarketCards) -> Option<&T>,
    context_of: impl FnOnce(&mut T) -> &mut MarketOverviewContext,
) -> Result<Answer<'a, T>, ApiFailure> {
    let now = host.overview_clock().now();
    let current_phase = phase_at(now, host_is_trading_day(host, now.kst_date()).await);
    let shared = host.overview_shared();
    let board = shared.is_ready(DataKind::MarketOverview).then(|| shared.market_overview.current()).flatten();
    let mut found = board.as_ref().and_then(|board| pick(board.body.market(market))).cloned();
    if let Some(item) = &mut found {
        context_of(item).phase = current_phase;
    }
    shared_or_broker(host, found.ok_or_else(|| ApiFailure::new(ApiErrorCode::NotPrepared, format!("{label}{} 아직 준비되지 않았습니다", josa::particle(label, "이", "가")))))
}

pub(super) fn samples_with_broker<H: OverviewHost + ?Sized>(host: &H, now: KstTime, market: Market) -> (Vec<Sample>, Broker) {
    if host.overview_shared().market_samples_ready_for(observation_day(now)) {
        (samples(host.overview_shared(), now, market), broker(host))
    } else if host.operator_sources().is_some() {
        (host.overview_book().samples.samples(now, market), host.overview_broker())
    } else {
        (Vec::new(), broker(host))
    }
}

pub(super) async fn previous_trading_day_samples_with_broker<H: OverviewHost + ?Sized>(host: &H, now: KstTime, market: Market) -> Option<(KstDate, Vec<Sample>, Broker)> {
    let today = observation_day(now);
    let mut shared_loaded = host.overview_shared().is_enabled().then(|| host.overview_shared().market_samples.latest_before(today)).flatten();
    while let Some(loaded) = &shared_loaded
        && !host_is_trading_day(host, loaded.day).await
    {
        shared_loaded = host.overview_shared().market_samples.latest_before(loaded.day);
    }
    let shared_prev = shared_loaded.and_then(|loaded| {
        let filtered = loaded.samples_for(market);
        (!filtered.is_empty()).then(|| (loaded.day, filtered, broker(host)))
    });
    let local_prev = match host.operator_sources().and_then(|_| host.overview_book().samples.previous_samples(now, market)) {
        Some((day, samples)) if host_is_trading_day(host, day).await => Some((day, samples, host.overview_broker())),
        _ => None,
    };
    match (shared_prev, local_prev) {
        (Some(shared), Some(local)) if local.0 > shared.0 => Some(local),
        (Some(shared), _) => Some(shared),
        (None, local) => local,
    }
}

pub(super) fn samples(shared: &SharedData, now: KstTime, market: Market) -> Vec<Sample> {
    let Some(today) = shared.market_samples.current().filter(|today| today.day == observation_day(now)) else { return Vec::new() };
    today.samples_for(market)
}

pub(super) fn broker<H: OverviewHost + ?Sized>(host: &H) -> Broker {
    host.overview_shared().market_overview.current().and_then(|board| broker_of_part(&board.header)).map_or_else(|| host.overview_broker(), to_api_broker)
}

pub(crate) async fn fresh_board<H, B>(
    host: &H,
    kind: DataKind,
    board: &Board<B>,
    now: KstTime,
) -> Option<(Arc<Loaded<B>>, bool, bool)>
where
    H: OverviewHost + ?Sized,
    B: serde::de::DeserializeOwned,
{
    let loaded = host.overview_shared().is_ready(kind).then(|| board.current()).flatten()?;
    let (today_open, obs_open) = host_trading_days(host, now).await;
    let expected_day = observation_day(now).yyyymmdd();
    board_matches_day(&loaded.header.observation_date, &expected_day, !obs_open).then_some((loaded, today_open, obs_open))
}
