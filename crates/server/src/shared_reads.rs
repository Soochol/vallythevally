use std::collections::HashMap;

use axum::response::Json;
use domain::KstTime;

use crate::http::ApiFailure;
use crate::market_overview::derived::parse_scope;
use crate::market_overview::{MarketOverviewFlowCard, MarketOverviewIndexCard, MarketOverviewSectorsCard, MarketOverviewStreaksCard, MarketOverviewThemesCard, MarketOverviewTurnoverCard, MarketOverviewViCard, OverviewParams, shared_card, shared_themes, shared_vi};
use crate::shared_data::SharedData;
use crate::symbols::Directory;

pub use crate::http::{ApiFailure as ReadFailure, parse_symbol, search_filter, search_in, symbol_in};
pub use crate::rankings::{SharedRanking, find_shared as find_ranking};

pub fn overview_index(shared: &SharedData, query: &HashMap<String, String>) -> Result<Json<MarketOverviewIndexCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    shared_card(shared, params.market, "지수 칸", |cards| cards.index.as_ref())
}

pub fn overview_sectors(shared: &SharedData, query: &HashMap<String, String>) -> Result<Json<MarketOverviewSectorsCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    shared_card(shared, params.market, "업종 칸", |cards| cards.sectors.as_ref())
}

pub fn overview_flow(shared: &SharedData, query: &HashMap<String, String>) -> Result<Json<MarketOverviewFlowCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    shared_card(shared, params.market, "수급 칸", |cards| cards.flow.iter().find(|card| card.period == params.period))
}

pub fn overview_turnover(shared: &SharedData, query: &HashMap<String, String>) -> Result<Json<MarketOverviewTurnoverCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    shared_card(shared, params.market, "거래대금 칸", |cards| cards.turnover.iter().find(|card| card.period == params.period))
}

pub fn overview_streaks(shared: &SharedData, query: &HashMap<String, String>) -> Result<Json<MarketOverviewStreaksCard>, ApiFailure> {
    let params = OverviewParams::parse(query)?;
    shared_card(shared, params.market, "연속 매매 칸", |cards| cards.streaks.as_ref())
}

pub fn overview_themes(shared: &SharedData, now: KstTime) -> Result<Json<MarketOverviewThemesCard>, ApiFailure> {
    shared_themes(shared, now)
}

pub fn overview_vi(shared: &SharedData, directory: Option<&Directory>, query: &HashMap<String, String>, now: KstTime) -> Result<Json<MarketOverviewViCard>, ApiFailure> {
    shared_vi(shared, directory, parse_scope(query)?, now)
}

pub fn not_prepared(message: impl Into<String>) -> ApiFailure {
    ApiFailure::new(crate::api::ApiErrorCode::NotPrepared, message)
}

pub fn method_not_allowed() -> ApiFailure {
    ApiFailure::new(crate::api::ApiErrorCode::MethodNotAllowed, "지원하지 않는 요청 방식입니다")
}

pub fn too_large(limit: usize) -> ApiFailure {
    ApiFailure::new(crate::api::ApiErrorCode::PayloadTooLarge, format!("요청 본문이 {limit}바이트를 넘습니다"))
}

pub fn invalid(message: impl Into<String>) -> ApiFailure {
    ApiFailure::bad_request(message)
}
