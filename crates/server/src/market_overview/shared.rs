use axum::response::Json;
use domain::KstTime;

use super::OverviewHost;
use super::dto::{MarketOverviewFlowCard, MarketOverviewIndexCard, MarketOverviewPhase, MarketOverviewSectorsCard, MarketOverviewStreaksCard, MarketOverviewTurnoverCard};
use super::samples::Sample;
use super::session::{observation_day, phase_at};
use crate::api::{ApiErrorCode, Broker, Market};
use crate::http::{ApiFailure, AppState, SourcePolicy};
use crate::shared_data::{DataKind, MarketCards, SharedData, broker_of_part, to_api_broker};

pub(crate) trait HasContext {
    fn set_phase(&mut self, phase: MarketOverviewPhase);
}

impl HasContext for MarketOverviewIndexCard {
    fn set_phase(&mut self, phase: MarketOverviewPhase) {
        self.context.phase = phase;
    }
}

impl HasContext for MarketOverviewSectorsCard {
    fn set_phase(&mut self, phase: MarketOverviewPhase) {
        self.context.phase = phase;
    }
}

impl HasContext for MarketOverviewFlowCard {
    fn set_phase(&mut self, phase: MarketOverviewPhase) {
        self.context.phase = phase;
    }
}

impl HasContext for MarketOverviewTurnoverCard {
    fn set_phase(&mut self, phase: MarketOverviewPhase) {
        self.context.phase = phase;
    }
}

impl HasContext for MarketOverviewStreaksCard {
    fn set_phase(&mut self, phase: MarketOverviewPhase) {
        self.context.phase = phase;
    }
}

pub(crate) fn card<T: Clone + HasContext>(shared: &SharedData, market: Market, card: &str, current_phase: MarketOverviewPhase, pick: impl FnOnce(&MarketCards) -> Option<&T>) -> Result<Json<T>, ApiFailure> {
    let board = shared.is_ready(DataKind::MarketOverview).then(|| shared.market_overview.current()).flatten();
    let mut found = board.as_ref().and_then(|board| pick(board.body.market(market))).cloned();
    if let Some(item) = &mut found {
        item.set_phase(current_phase);
    }
    found.map(Json).ok_or_else(|| ApiFailure::new(ApiErrorCode::NotPrepared, format!("수집기가 아직 {card}을(를) 만들지 않았습니다")))
}

pub(super) fn answer<T: Clone + HasContext>(st: &AppState, policy: SourcePolicy, market: Market, label: &str, pick: impl FnOnce(&MarketCards) -> Option<&T>) -> Option<Result<Json<T>, ApiFailure>> {
    let now = st.clock.now();
    let current_phase = phase_at(now, st.overview_is_trading_day(now.kst_date()));
    match (policy, card(&st.shared_data, market, label, current_phase, pick)) {
        (SourcePolicy::Operator, Err(_)) => None,
        (_, answered) => Some(answered),
    }
}

pub(super) fn samples_with_broker<H: OverviewHost + ?Sized>(host: &H, policy: SourcePolicy, now: KstTime, market: Market) -> (Vec<Sample>, Broker) {
    if host.overview_shared().market_samples_ready_for(observation_day(now)) {
        (samples(host.overview_shared(), now, market), broker(host))
    } else if policy.allows_live_fallback() {
        (host.overview_book().samples.samples(now, market), host.overview_broker())
    } else {
        (Vec::new(), broker(host))
    }
}

pub(super) fn samples(shared: &SharedData, now: KstTime, market: Market) -> Vec<Sample> {
    let Some(today) = shared.market_samples.current().filter(|today| today.day == observation_day(now)) else { return Vec::new() };
    let mut samples: Vec<_> = today.samples.iter().filter(|sample| sample.market == market).cloned().collect();
    samples.sort_by_key(|sample| sample.at);
    samples
}

pub(super) fn latest_samples(shared: &SharedData, market: Market) -> Vec<Sample> {
    let Some(latest) = shared.market_samples.current() else { return Vec::new() };
    let mut samples: Vec<_> = latest.samples.iter().filter(|sample| sample.market == market).cloned().collect();
    samples.sort_by_key(|sample| sample.at);
    samples
}

pub(super) fn broker<H: OverviewHost + ?Sized>(host: &H) -> Broker {
    host.overview_shared().market_overview.current().and_then(|board| broker_of_part(&board.header)).map_or_else(|| host.overview_broker(), to_api_broker)
}
