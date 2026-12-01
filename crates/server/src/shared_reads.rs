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

pub use crate::screener::store::Store as ScreenerStore;

pub struct NoBroker;

fn no_broker_failure() -> crate::market_source::SourceError {
    crate::market_source::SourceError::Failed(crate::market_source::SourceFailure {
        code: crate::api::ApiErrorCode::NotPrepared,
        reason: crate::api::ApiErrorReason::UnsupportedBySource,
        message: "공용 읽기는 증권사를 부르지 않습니다".to_owned(),
        retry_at: None,
        manual_action_required: false,
    })
}

fn refused<T: Send + 'static>() -> futures::future::BoxFuture<'static, Result<T, crate::market_source::SourceError>> {
    Box::pin(async { Err(no_broker_failure()) })
}

impl crate::market_source::MarketSource for NoBroker {
    fn features(&self) -> crate::market_source::MarketFeatures {
        crate::market_source::MarketFeatures::NONE
    }

    fn outage(&self) -> Option<crate::market_source::SourceError> {
        Some(no_broker_failure())
    }

    fn list_outage(&self) -> Option<crate::market_source::SourceError> {
        Some(no_broker_failure())
    }

    fn until_outage(&self) -> futures::future::BoxFuture<'_, crate::market_source::SourceError> {
        Box::pin(async { no_broker_failure() })
    }

    fn until_list_outage(&self) -> futures::future::BoxFuture<'_, crate::market_source::SourceError> {
        Box::pin(async { no_broker_failure() })
    }

    fn directory(&self, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Directory, crate::market_source::SourceError>> {
        refused()
    }

    fn fundamentals(&self, _: domain::StockCode, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<crate::market_source::StockFundamentals>, crate::market_source::SourceError>> {
        refused()
    }

    fn quotes(&self, _: Vec<(domain::StockCode, domain::Venue)>, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<crate::market_source::QuoteRow>, crate::market_source::SourceError>> {
        refused()
    }

    fn day_summary(&self, _: domain::StockCode, _: domain::Venue, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::DaySummary, crate::market_source::SourceError>> {
        refused()
    }

    fn chart_page(&self, _: domain::SeriesKey, _: domain::KstDate, _: Option<crate::market_source::Cursor>, _: crate::market_source::Priority, _: crate::market_source::MergeScope) -> futures::future::BoxFuture<'_, Result<crate::market_source::ChartPage, crate::market_source::SourceError>> {
        refused()
    }

    fn order_book(&self, _: domain::StockCode, _: domain::Venue, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::OrderBookSnapshot, crate::market_source::SourceError>> {
        refused()
    }

    fn trades_page(&self, _: domain::StockCode, _: domain::Venue, _: Option<crate::market_source::Cursor>, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::TapePage<crate::api::TradePrint>, crate::market_source::SourceError>> {
        refused()
    }

    fn program_trades_page(&self, _: domain::StockCode, _: domain::KstDate, _: Option<crate::market_source::Cursor>, _: crate::market_source::Priority) -> futures::future::BoxFuture<'_, Result<crate::market_source::TapePage<crate::api::ProgramTradePoint>, crate::market_source::SourceError>> {
        refused()
    }
}

pub fn shared_screener(store: ScreenerStore, symbols: std::sync::Arc<crate::symbols::SymbolDirectory>, clock: crate::clock::Clock) -> std::sync::Arc<crate::screener::Screener> {
    let source: std::sync::Arc<dyn crate::market_source::MarketSource> = std::sync::Arc::new(NoBroker);
    let bars = std::sync::Arc::new(crate::bars::BarService::new(source, symbols.clone(), clock.clone()));
    std::sync::Arc::new(crate::screener::Screener::new(store, crate::market_source::KiwoomHandle::absent(), bars, symbols, clock))
}

pub use crate::etf::{EtfBook, EtfHost, routes_for as etf_routes};
pub use crate::heatmap_board::board_from as heatmap_board;
pub use crate::heatmap_flow::flow_from as heatmap_flow;
pub use crate::kiwoom_themes::CatalogStore;

pub fn check_heatmap_themes(all: &crate::api::HeatmapThemes) -> Result<(), ApiFailure> {
    Ok(crate::setup_documents::check_heatmap_themes(all)?)
}

pub fn heatmap_source_is_kiwoom(query: &HashMap<String, String>) -> bool {
    query.get("source").map(String::as_str) == Some("kiwoom")
}
