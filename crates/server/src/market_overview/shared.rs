use axum::response::Json;
use domain::KstTime;

use super::samples::Sample;
use super::session::observation_day;
use crate::api::{ApiErrorCode, Broker, Market};
use crate::http::{ApiFailure, AppState, SourcePolicy};
use crate::shared_data::{DataKind, MarketCards, SharedData, broker_of_part, to_api_broker};

pub(crate) fn card<T: Clone>(shared: &SharedData, market: Market, card: &str, pick: impl FnOnce(&MarketCards) -> Option<&T>) -> Result<Json<T>, ApiFailure> {
    let board = shared.is_ready(DataKind::MarketOverview).then(|| shared.market_overview.current()).flatten();
    let found = board.as_ref().and_then(|board| pick(board.body.market(market))).cloned();
    found.map(Json).ok_or_else(|| ApiFailure::new(ApiErrorCode::NotPrepared, format!("수집기가 아직 {card}을(를) 만들지 않았습니다")))
}

pub(super) fn answer<T: Clone>(st: &AppState, policy: SourcePolicy, market: Market, label: &str, pick: impl FnOnce(&MarketCards) -> Option<&T>) -> Option<Result<Json<T>, ApiFailure>> {
    match (policy, card(&st.shared_data, market, label, pick)) {
        (SourcePolicy::Operator, Err(_)) => None,
        (_, answered) => Some(answered),
    }
}

pub(super) fn samples_with_broker(st: &AppState, policy: SourcePolicy, now: KstTime, market: Market) -> (Vec<Sample>, Broker) {
    if st.shared_data.market_samples_ready_for(observation_day(now)) {
        (samples(st, now, market), broker(st))
    } else if policy.allows_live_fallback() {
        (st.market_overview.samples.samples(now, market), super::overview_source(st).broker)
    } else {
        (Vec::new(), broker(st))
    }
}

pub(super) fn samples(st: &AppState, now: KstTime, market: Market) -> Vec<Sample> {
    let Some(today) = st.shared_data.market_samples.current().filter(|today| today.day == observation_day(now)) else { return Vec::new() };
    let mut samples: Vec<_> = today.samples.iter().filter(|sample| sample.market == market).cloned().collect();
    samples.sort_by_key(|sample| sample.at);
    samples
}

pub(super) fn latest_samples(st: &AppState, market: Market) -> Vec<Sample> {
    let Some(latest) = st.shared_data.market_samples.current() else { return Vec::new() };
    let mut samples: Vec<_> = latest.samples.iter().filter(|sample| sample.market == market).cloned().collect();
    samples.sort_by_key(|sample| sample.at);
    samples
}

pub(super) fn broker(st: &AppState) -> Broker {
    st.shared_data.market_overview.current().and_then(|board| broker_of_part(&board.header)).map_or_else(|| super::overview_source(st).broker, to_api_broker)
}
