mod accumulation;
mod activity;
mod catalog;
mod collect;
mod daily_moves;
mod history;
mod ma;
mod ownership;
mod river;
mod shares;
mod universe;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::response::Json;
use axum::routing::get;
use axum::{Extension, Router};
use domain::{StockCode, Symbol};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{self, KstDate, UnixSeconds};
use crate::http::{ApiFailure, AppState};
use ma::MaCache;
pub use collect::{
    AFTER_CLOSE_COLLECT_AT, CALL_SPACING as PDF_CALL_SPACING, COLLECT_AT, DEFAULT_NAVER_BASE_URL, EtfBook, NaverClient, PdfCollectHost, PdfDayOutcome, PdfSchedule, PdfSource, StandalonePdfHost,
    collect_day as collect_pdf_day, run_loop as run_pdf_loop, start as start_collection,
};
pub use daily_moves::{EtfStockNews, EtfStockNewsItem};
pub use ownership::{EtfOwnership, EtfOwnershipCause, EtfStockOwnership};
pub use river::{EtfRiver, EtfRiverFund, EtfRiverHolding, EtfRiverStock};
pub use catalog::{Catalog, Fund, Holding, Loaded, MAX_WEIGHT_SUM_BPS, Rejection};
pub use shares::{
    CALL_SPACING as SHARES_CALL_SPACING, DEFAULT_BACKFILL_DAYS, DEFAULT_KRX_BASE_URL, EtfFlowDirection, EtfFlowRankRow, EtfFlowRanking, EtfFlowScope, EtfFlowSort, EtfFlowSummary,
    EtfLeverage, EtfLeverageExposure, EtfLeverageFund, EtfLeverageRow, EtfLeverageTarget, EtfSharesBook, EtfSharesLatest, EtfSharesPoint, EtfSharesSeries, EtfSharesState, EtfSharesStatus, FetchError as SharesFetchError, KrxClient, MAX_BACKFILL_DAYS, SharesCollectHost,
    SharesSchedule, SharesSource, StandaloneSharesHost, StoredSharesRow, run_loop as run_shares_loop,
    start as start_shares_collection,
};

const FOLDER_READ_POLL_SECS: i64 = 30 * 60;
const LEVERAGE_DAYS: usize = 40;

pub fn start_folder_reader(state: Arc<AppState>, pdf_dir: PathBuf, shares_dir: PathBuf) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            state.etf.read_folders(Some(&pdf_dir), Some(&shares_dir)).await;
            let next = state.clock.now().plus_secs(FOLDER_READ_POLL_SECS);
            state.clock.sleep_until(next).await;
        }
    })
}

pub fn start_from_config(state: Arc<AppState>, config: &crate::config::Config) {
    if config.etf_collect {
        collect::start_with_spacing(state.clone(), config.etf_pdf_dir.clone(), config.naver_base_url.clone(), config.etf_call_spacing);
        shares::start_with_spacing(
            state,
            config.etf_shares_dir.clone(),
            config.krx_base_url.clone(),
            config.krx_api_key.clone(),
            config.etf_shares_backfill_days,
            config.etf_call_spacing,
        );
    } else {
        tracing::info!("VALLY_ETF_COLLECT=off로 ETF 자료 받기를 끄고 폴더만 읽습니다");
        start_folder_reader(state, config.etf_pdf_dir.clone(), config.etf_shares_dir.clone());
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfStyle {
    Active,
    Passive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfDataSource {
    Snapshot,
    Collected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfDataStatus {
    pub source: EtfDataSource,
    pub holdings_as_of: KstDate,
    pub last_attempt_at: Option<UnixSeconds>,
    pub refresh_failed: bool,
    pub holdings_updated_at: Option<UnixSeconds>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfMaState {
    Above,
    Equal,
    Below,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfMaStates {
    pub ma20: Option<EtfMaState>,
    pub ma60: Option<EtfMaState>,
    pub ma120: Option<EtfMaState>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfRecentActivity {
    pub added: u32,
    pub removed: u32,
    pub increased: u32,
    pub decreased: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfFundSummary {
    pub code: String,
    pub name: String,
    pub issuer: String,
    pub style: EtfStyle,
    pub picks_stocks: bool,
    pub benchmark: String,
    pub holdings_count: u32,
    pub top5_weight_bps: u32,
    pub effective_holdings: f64,
    pub status: EtfDataStatus,
    pub recent_activity: Option<EtfRecentActivity>,
    #[ts(type = "number | null")]
    pub latest_aum_won: Option<u64>,
    #[ts(type = "number | null")]
    pub net_flow_5d_won: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfSimilarFund {
    pub fund: EtfFundSummary,
    pub overlap_bps: u32,
    pub common_count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfSimilarFunds {
    pub code: String,
    pub items: Vec<EtfSimilarFund>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfFundList {
    pub funds: Vec<EtfFundSummary>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfHolding {
    pub code: String,
    pub name: String,
    pub weight_bps: u32,
    pub ma: EtfMaStates,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfFundDetail {
    pub fund: EtfFundSummary,
    pub holdings: Vec<EtfHolding>,
    pub ma_as_of: Option<KstDate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfStockHolder {
    pub fund: EtfFundSummary,
    pub weight_bps: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfStockHolders {
    pub code: String,
    pub name: Option<String>,
    pub ma: EtfMaStates,
    pub ma_as_of: Option<KstDate>,
    #[ts(type = "number | null")]
    pub flow_5d_won: Option<i64>,
    pub holders: Vec<EtfStockHolder>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfChangeKind {
    Added,
    Removed,
    Increased,
    Decreased,
    Unchanged,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfChangePair {
    pub before: KstDate,
    pub after: KstDate,
    pub common_scale: Option<f64>,
    pub added: u32,
    pub removed: u32,
    pub increased: u32,
    pub decreased: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfHistory {
    pub code: String,
    pub first_collected_on: Option<KstDate>,
    pub pairs: Vec<EtfChangePair>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfChangeRow {
    pub code: String,
    pub name: String,
    pub before_quantity: Option<f64>,
    pub after_quantity: Option<f64>,
    pub real_change: Option<f64>,
    pub kind: EtfChangeKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfChanges {
    pub code: String,
    pub before: KstDate,
    pub after: KstDate,
    pub common_scale: Option<f64>,
    pub rows: Vec<EtfChangeRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfAccumulationStyle {
    Active,
    All,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfAccumulationDirection {
    #[default]
    Buy,
    Sell,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfAccumulationContributor {
    pub fund_code: String,
    pub fund_name: String,
    pub style: EtfStyle,
    pub kind: EtfChangeKind,
    pub real_change: Option<f64>,
    pub before_weight_bps: Option<u32>,
    pub after_weight_bps: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfAccumulationRow {
    pub code: String,
    pub name: String,
    pub buying_etf_count: u32,
    pub added_etf_count: u32,
    pub increased_etf_count: u32,
    pub selling_etf_count: u32,
    pub removed_etf_count: u32,
    pub decreased_etf_count: u32,
    pub median_real_change: Option<f64>,
    pub ma: EtfMaStates,
    pub contributors: Vec<EtfAccumulationContributor>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfAccumulation {
    pub window: u32,
    pub style: EtfAccumulationStyle,
    pub direction: EtfAccumulationDirection,
    pub from_date: Option<KstDate>,
    pub to_date: Option<KstDate>,
    pub collected_days: u32,
    pub compared_days: Vec<KstDate>,
    pub ma_as_of: Option<KstDate>,
    pub rows: Vec<EtfAccumulationRow>,
}

pub trait EtfHost: Send + Sync + 'static {
    fn etf(&self) -> &EtfBook;
    fn etf_screener(&self) -> &Arc<crate::screener::Screener>;
    fn etf_symbols(&self) -> &crate::symbols::SymbolDirectory;
}

impl<T: EtfHost> EtfHost for Arc<T> {
    fn etf(&self) -> &EtfBook {
        T::etf(self)
    }

    fn etf_screener(&self) -> &Arc<crate::screener::Screener> {
        T::etf_screener(self)
    }

    fn etf_symbols(&self) -> &crate::symbols::SymbolDirectory {
        T::etf_symbols(self)
    }
}

impl EtfHost for AppState {
    fn etf(&self) -> &EtfBook {
        &self.etf
    }

    fn etf_screener(&self) -> &Arc<crate::screener::Screener> {
        &self.screener
    }

    fn etf_symbols(&self) -> &crate::symbols::SymbolDirectory {
        &self.symbols
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    routes_for::<AppState>()
}

pub fn routes_for<H: EtfHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/etf/funds", get(funds::<H>))
        .route("/api/etf/funds/{code}", get(fund::<H>))
        .route("/api/etf/funds/{code}/similar", get(similar::<H>))
        .route("/api/etf/funds/{code}/history", get(history::<H>))
        .route("/api/etf/funds/{code}/changes", get(changes::<H>))
        .route("/api/etf/funds/{code}/shares", get(fund_shares::<H>))
        .route("/api/etf/stocks/{code}", get(stock::<H>))
        .route("/api/etf/stocks/{code}/ownership", get(ownership_of::<H>))
        .route("/api/etf/accumulation", get(accumulation::<H>))
        .route("/api/etf/flows", get(flows::<H>))
        .route("/api/etf/river", get(money_river::<H>))
        .route("/api/etf/stock-news", get(stock_news::<H>))
        .route("/api/etf/leverage", get(leverage::<H>))
        .layer(Extension(Arc::new(daily_moves::DailyMovesCache::default())))
        .layer(Extension(Arc::new(ownership::OwnershipCache::default())))
        .layer(Extension(Arc::new(river::RiverCache::default())))
        .layer(Extension(Arc::new(MaCache::default())))
        .layer(Extension(Arc::new(accumulation::AccumulationCache::default())))
        .layer(Extension(Arc::new(activity::RecentActivityCache::default())))
}

fn summary<H: EtfHost>(st: &H, fund: &Fund, recent_activity: Option<EtfRecentActivity>) -> EtfFundSummary {
    let hint = st.etf().shares().fund_hint(fund.code);
    EtfFundSummary {
        code: fund.code.as_str().into(),
        name: fund.name.clone(),
        issuer: fund.issuer.clone(),
        style: fund.style,
        picks_stocks: fund.picks_stocks(),
        benchmark: fund.benchmark.clone(),
        holdings_count: fund.holdings.len() as u32,
        top5_weight_bps: fund.top_weight_bpss,
        effective_holdings: fund.effective_holdings,
        status: fund.status.clone(),
        recent_activity,
        latest_aum_won: hint.map(|h| h.latest_aum_won),
        net_flow_5d_won: hint.and_then(|h| h.net_flow_5d_won),
    }
}

fn code_in(path: &str) -> Result<StockCode, ApiFailure> {
    StockCode::parse(path).map_err(|e| ApiFailure::bad_request(e.to_string()))
}

fn stock_name<H: EtfHost>(st: &H, catalog: &Catalog, code: StockCode) -> Option<String> {
    let listed = st.etf_symbols().updates().borrow().as_ref().and_then(|dir| dir.get(Symbol::Stock(code)).map(|info| info.name.clone()));
    listed.or_else(|| catalog.stock_name(code).map(str::to_owned))
}

async fn funds<H: EtfHost>(
    State(st): State<Arc<H>>,
    Extension(activity_cache): Extension<Arc<activity::RecentActivityCache>>,
) -> Json<EtfFundList> {
    let catalog = st.etf().catalog();
    let activity = activity_cache.get(&st).await;
    Json(EtfFundList { funds: catalog.funds().iter().map(|f| summary(&st, f, activity.get(&f.code).copied())).collect() })
}

async fn fund<H: EtfHost>(
    State(st): State<Arc<H>>,
    Extension(cache): Extension<Arc<MaCache>>,
    Extension(activity_cache): Extension<Arc<activity::RecentActivityCache>>,
    Path(code): Path<String>,
) -> Result<Json<EtfFundDetail>, ApiFailure> {
    let catalog = st.etf().catalog();
    let fund = catalog.fund(code_in(&code)?).ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, format!("없는 ETF입니다: {code}")))?;
    let ma = cache.snapshot(st.etf_screener(), || catalog.stock_codes()).await;
    let activity = activity_cache.get(&st).await;
    let holdings = fund
        .holdings
        .iter()
        .map(|h| EtfHolding { code: h.code.as_str().into(), name: stock_name(&st, &catalog, h.code).unwrap_or_default(), weight_bps: h.weight_bps, ma: ma.states(h.code) })
        .collect();
    Ok(Json(EtfFundDetail { fund: summary(&st, fund, activity.get(&fund.code).copied()), holdings, ma_as_of: ma.as_of.map(KstDate) }))
}

async fn similar<H: EtfHost>(
    State(st): State<Arc<H>>,
    Extension(activity_cache): Extension<Arc<activity::RecentActivityCache>>,
    Path(code): Path<String>,
) -> Result<Json<EtfSimilarFunds>, ApiFailure> {
    let code = listed_fund(&st, &code)?;
    let catalog = st.etf().catalog();
    let activity = activity_cache.get(&st).await;
    let items = catalog
        .similar(code, 6)
        .into_iter()
        .map(|(fund, overlap_bps, common_count)| EtfSimilarFund {
            fund: summary(&st, fund, activity.get(&fund.code).copied()),
            overlap_bps,
            common_count,
        })
        .collect();
    Ok(Json(EtfSimilarFunds { code: code.as_str().into(), items }))
}

async fn stock<H: EtfHost>(
    State(st): State<Arc<H>>,
    Extension(cache): Extension<Arc<MaCache>>,
    Extension(activity_cache): Extension<Arc<activity::RecentActivityCache>>,
    Path(code): Path<String>,
) -> Result<Json<EtfStockHolders>, ApiFailure> {
    let catalog = st.etf().catalog();
    let stock = code_in(&code)?;
    let ma = cache
        .snapshot(st.etf_screener(), || {
            let mut codes = catalog.stock_codes();
            codes.push(stock);
            codes
        })
        .await;
    let activity = activity_cache.get(&st).await;
    let holders = catalog
        .holders(stock)
        .into_iter()
        .map(|(fund, weight_bps)| EtfStockHolder { fund: summary(&st, fund, activity.get(&fund.code).copied()), weight_bps })
        .collect();
    Ok(Json(EtfStockHolders { code: stock.as_str().into(), name: stock_name(&st, &catalog, stock), ma: ma.states(stock), ma_as_of: ma.as_of.map(KstDate), flow_5d_won: river::flow_into(&*st, stock, 5), holders }))
}

fn listed_fund<H: EtfHost>(st: &H, code: &str) -> Result<StockCode, ApiFailure> {
    let code = code_in(code)?;
    st.etf().catalog().fund(code).ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, format!("없는 ETF입니다: {}", code.as_str())))?;
    Ok(code)
}

async fn collection_of<H: EtfHost>(st: &H, code: StockCode) -> history::Collection {
    match st.etf().pdf_dir() {
        Some(dir) => history::read_collection(dir, code).await,
        None => history::Collection::new(),
    }
}

fn day_in(query: &HashMap<String, String>, name: &str) -> Result<domain::KstDate, ApiFailure> {
    let text = query.get(name).ok_or_else(|| ApiFailure::bad_request(format!("{name} 날짜가 필요합니다")))?;
    text.parse::<KstDate>().map(|date| date.0).map_err(ApiFailure::bad_request)
}

async fn history<H: EtfHost>(State(st): State<Arc<H>>, Path(code): Path<String>) -> Result<Json<EtfHistory>, ApiFailure> {
    let code = listed_fund(&st, &code)?;
    let collection = collection_of(&st, code).await;
    Ok(Json(EtfHistory { code: code.as_str().into(), first_collected_on: collection.keys().next().map(|day| KstDate(*day)), pairs: history::pairs(&collection) }))
}

async fn changes<H: EtfHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(query): Query<HashMap<String, String>>) -> Result<Json<EtfChanges>, ApiFailure> {
    let code = listed_fund(&st, &code)?;
    let (before, after) = (day_in(&query, "before")?, day_in(&query, "after")?);
    if before >= after {
        return Err(ApiFailure::bad_request("before는 after보다 앞선 날짜여야 합니다"));
    }
    let collection = collection_of(&st, code).await;
    history::changes(code, &collection, before, after).map(Json).ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, format!("{}의 {before}·{after} 자료가 없습니다", code.as_str())))
}

async fn accumulation<H: EtfHost>(
    State(st): State<Arc<H>>,
    Extension(ma_cache): Extension<Arc<MaCache>>,
    Extension(acc_cache): Extension<Arc<accumulation::AccumulationCache>>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<EtfAccumulation>, ApiFailure> {
    let window = accumulation::parse_window(&query)?;
    let style = accumulation::parse_style(&query)?;
    let direction = accumulation::parse_direction(&query)?;
    let on = query.contains_key("on").then(|| day_in(&query, "on")).transpose()?;
    let found = acc_cache.get(&st, &ma_cache, accumulation::ComparedSpan { window, on }, style, direction).await;
    match on {
        Some(day) if found.from_date.is_none() => Err(ApiFailure::new(api::ApiErrorCode::NotFound, format!("{day}에 견줄 구성 자료가 없습니다"))),
        _ => Ok(Json(found)),
    }
}

async fn stock_news<H: EtfHost>(State(st): State<Arc<H>>, Extension(cache): Extension<Arc<daily_moves::DailyMovesCache>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<EtfStockNews>, ApiFailure> {
    let codes = daily_moves::parse_codes(&query)?;
    let since = query.contains_key("since").then(|| day_in(&query, "since")).transpose()?;
    Ok(Json(daily_moves::stock_news(&*st, &cache, &codes, since).await))
}

async fn leverage<H: EtfHost>(State(st): State<Arc<H>>) -> Json<EtfLeverage> {
    let stocks: Vec<StockCode> = EtfLeverageTarget::ALL.iter().filter_map(|target| StockCode::parse(target.rate_code()).ok()).collect();
    let screener = st.etf_screener();
    let (trading_days, closes) = match (screener.recent_trading_days(LEVERAGE_DAYS).await, screener.recent_dated_closes(stocks, LEVERAGE_DAYS).await) {
        (Ok(days), Ok(recent)) => (days, recent.closes),
        (Err(error), _) | (_, Err(error)) => {
            tracing::warn!(%error, "레버리지 ETF의 평소 금액을 셈할 일봉을 읽지 못했습니다");
            (Vec::new(), HashMap::new())
        }
    };
    let closes = closes.into_iter().map(|(code, bars)| (code, bars.into_iter().map(|(day, price)| (day, price.centi() as f64)).collect())).collect();
    Json(st.etf().shares().leverage(&closes, &trading_days))
}

async fn money_river<H: EtfHost>(State(st): State<Arc<H>>, Extension(cache): Extension<Arc<river::RiverCache>>) -> Json<EtfRiver> {
    Json(river::river(&*st, &cache).await)
}

async fn ownership_of<H: EtfHost>(State(st): State<Arc<H>>, Extension(cache): Extension<Arc<ownership::OwnershipCache>>, Path(code): Path<String>) -> Result<Json<EtfStockOwnership>, ApiFailure> {
    ownership::stock_ownership(&*st, &cache, code_in(&code)?).await.map(Json)
}

async fn flows<H: EtfHost>(
    State(st): State<Arc<H>>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<EtfFlowRanking>, ApiFailure> {
    let window = shares::parse_window(&query)?;
    let direction = shares::parse_direction(&query)?;
    let scope = shares::parse_scope(&query)?;
    let sort = shares::parse_sort(&query)?;
    let limit = shares::parse_limit(&query)?;
    let catalog = st.etf().catalog();
    Ok(Json(st.etf().shares().flows(&catalog, window, direction, scope, sort, limit)))
}

async fn fund_shares<H: EtfHost>(
    State(st): State<Arc<H>>,
    Path(code): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<EtfSharesSeries>, ApiFailure> {
    let stock = code_in(&code)?;
    let days = shares::parse_days(&query)?;
    let catalog = st.etf().catalog();
    st.etf()
        .shares()
        .series(&catalog, stock, days)
        .map(Json)
        .ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, format!("상장좌수 자료가 없는 ETF입니다: {code}")))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::num::NonZeroU64;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use axum::extract::State as AxumState;
    use axum::http::StatusCode;
    use domain::{KstDate, Market, Ohlcv, Price, SymbolInfo, SymbolKind, Volume};
    use futures::future::BoxFuture;

    use super::*;
    use crate::app::{ApplicationInputs, application};
    use crate::clock::{Clock, kst};
    use crate::config::Config;
    use crate::db::AppDb;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::stream::KiwoomStream;
    use crate::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
    use crate::kiwoom::wire::{MillionWon, ScreenerListing};
    use crate::screener::store::{DayBar, Store, Write};
    use crate::symbols::{Directory, SymbolDirectory};

    struct RejectTransport;

    impl Transport for RejectTransport {
        fn send(&self, _req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
            Box::pin(async { Err(TransportError::refused()) })
        }
    }

    async fn count_hit(AxumState(counter): AxumState<Arc<AtomicUsize>>) -> StatusCode {
        counter.fetch_add(1, Ordering::SeqCst);
        StatusCode::OK
    }

    #[tokio::test]
    async fn etf_collect_off_makes_zero_external_calls_and_reads_existing_folders_ignoring_temp_files() {
        let tmp = tempfile::tempdir().unwrap();
        let pdf_dir = tmp.path().join("etf-pdf");
        let shares_dir = tmp.path().join("etf-shares");
        let day_pdf_dir = pdf_dir.join("pdf/20261119");
        let days_shares_dir = shares_dir.join("days");
        std::fs::create_dir_all(&day_pdf_dir).unwrap();
        std::fs::create_dir_all(&days_shares_dir).unwrap();

        std::fs::write(
            day_pdf_dir.join("091160.json"),
            r#"{"schemaVersion":1,"code":"091160","asOf":"2026-11-19","holdings":[{"code":"005930","name":"삼성전자","cuQuantity":100.0,"weightBps":6000}]}"#,
        )
        .unwrap();
        std::fs::write(day_pdf_dir.join(".091160.json.tmp-99999"), "{not valid json").unwrap();
        std::fs::write(
            days_shares_dir.join("20261119.json"),
            r#"{"schemaVersion":1,"date":"2026-11-19","rows":[{"code":"091160","name":"KODEX 반도체","listedShares":1000000,"aumWon":40000000000,"marketCapWon":40020000000,"nav":40000.0,"closePrice":40020,"tradingValueWon":5000000000}]}"#,
        )
        .unwrap();
        std::fs::write(days_shares_dir.join(".20261119.json.tmp-99999"), "{not valid json").unwrap();

        let hits = Arc::new(AtomicUsize::new(0));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route("/api/domestic/detail/{code}/ETFComponent", get(count_hit))
            .route("/svc/apis/etp/etf_bydd_trd", get(count_hit))
            .with_state(hits.clone());
        let server_task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let clock = Clock::frozen(kst(KstDate::new(2026, 11, 20).unwrap(), 20, 0, 0));
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(Directory::build(vec![SymbolInfo {
            symbol: Symbol::Stock(StockCode::parse("091160").unwrap()),
            name: "KODEX 반도체".into(),
            kind: SymbolKind::Etf,
            market: Market::Kospi,
            nxt_enabled: false,
        }]));
        let db = AppDb::test_at(&tmp.path().join("vally.db")).await;
        let screener_store = Store::pending_read_only(tmp.path().join("screener.duckdb"), 1);
        let rest = KiwoomRest::new(Arc::new(RejectTransport), KiwoomAuth::keyless(None), clock.clone());
        let state = application(ApplicationInputs {
            rest,
            clock,
            symbols,
            db,
            screener_store,
            stream: (KiwoomStream::detached().0, tokio::sync::mpsc::channel(1).1),
            static_dir: tmp.path().to_path_buf(),
            screener_update_on_connect: false,
        });

        let mut vars = BTreeMap::new();
        vars.insert("VALLY_LOCK_PATH".into(), tmp.path().join("server.lock").to_string_lossy().into_owned());
        vars.insert("VALLY_TOKEN_PATH".into(), tmp.path().join("token.json").to_string_lossy().into_owned());
        vars.insert("VALLY_KIWOOM_KEY_PATH".into(), tmp.path().join("keys.json").to_string_lossy().into_owned());
        vars.insert("VALLY_ETF_COLLECT".into(), "off".into());
        vars.insert("VALLY_ETF_PDF_DIR".into(), pdf_dir.to_string_lossy().into_owned());
        vars.insert("VALLY_ETF_SHARES_DIR".into(), shares_dir.to_string_lossy().into_owned());
        vars.insert("VALLY_NAVER_BASE_URL".into(), base_url.clone());
        vars.insert("VALLY_KRX_BASE_URL".into(), base_url);
        vars.insert("VALLY_KRX_API_KEY".into(), "synthetic-test-key".into());
        let (config, warnings) = Config::from_values(vars).unwrap();
        assert!(warnings.is_empty());
        assert!(!config.etf_collect);

        start_from_config(state.clone(), &config);

        let mut folder_reads = state.etf.watch_folder_reads();
        let read_once = folder_reads.wait_for(|reads| *reads >= 1);
        tokio::time::timeout(Duration::from_secs(30), read_once).await.expect("ETF 폴더 읽기가 끝나지 않았다").unwrap();
        let next_read = state.clock.now().plus_secs(FOLDER_READ_POLL_SECS);
        tokio::time::timeout(Duration::from_secs(30), state.clock.until_someone_sleeps_until(next_read)).await.expect("다음 폴더 읽기 시각까지 자지 않았다");
        test_features::idle::until_idle().await;

        let fund = state.etf.catalog().fund(StockCode::parse("091160").unwrap()).unwrap().clone();
        assert_eq!(fund.status.source, EtfDataSource::Collected);
        assert_eq!(fund.status.holdings_as_of.0, KstDate::new(2026, 11, 19).unwrap());
        assert_eq!(state.etf.shares().status().collected_days, 1);
        assert_eq!(state.etf.shares().status().state, EtfSharesState::Ready);
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        server_task.abort();
    }

    #[tokio::test]
    async fn a_delisted_etf_leaves_ownership_and_stock_news_on_the_first_read() {
        let tmp = tempfile::tempdir().unwrap();
        let etf = StockCode::parse("444200").unwrap();
        let held = StockCode::parse("005930").unwrap();
        let days = [KstDate::new(2026, 11, 17).unwrap(), KstDate::new(2026, 11, 18).unwrap()];
        let pdf_dir = tmp.path().join("etf-pdf");
        let shares_dir = tmp.path().join("etf-shares");
        std::fs::create_dir_all(shares_dir.join("days")).unwrap();
        let row = |code: &str, weight_bps: u32| serde_json::json!({"code": code, "name": code, "cuQuantity": 100.0, "weightBps": weight_bps});
        let holdings = [vec![row("000660", 10_000)], vec![row("000660", 5_000), row(held.as_str(), 5_000)]];
        for (day, holdings) in days.into_iter().zip(holdings) {
            let folder = pdf_dir.join("pdf").join(day.yyyymmdd());
            std::fs::create_dir_all(&folder).unwrap();
            let pdf = serde_json::json!({"schemaVersion": 1, "code": etf.as_str(), "asOf": day.to_string(), "holdings": holdings});
            std::fs::write(folder.join("444200.json"), pdf.to_string()).unwrap();
            let shares = serde_json::json!({"schemaVersion": 1, "date": day.to_string(), "rows": [{"code": etf.as_str(), "name": "시험액티브", "listedShares": 100, "aumWon": 1_000, "marketCapWon": 1_000, "nav": 10.0, "closePrice": 10, "tradingValueWon": 1}]});
            std::fs::write(shares_dir.join("days").join(format!("{}.json", day.yyyymmdd())), shares.to_string()).unwrap();
        }

        let store_path = tmp.path().join("screener.duckdb");
        let writer = Store::open(&store_path).unwrap();
        writer.replace_listing(&[ScreenerListing { code: held, name: "삼성전자".into(), listed_on: Some(days[0]), excludable_as: vec![], market: crate::api::Market::Kospi, listed_shares: NonZeroU64::new(1_000) }]).unwrap();
        writer.extend_calendar(&days).unwrap();
        let price = Price::from_centi(1_000).unwrap();
        let bar = |day| DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1)).unwrap(), traded: MillionWon(1) };
        writer.write(&[Write::Replace { code: held, bars: days.map(bar).to_vec() }]).unwrap();
        writer.set_last_day(days[1]).unwrap();
        drop(writer);

        let listed = |codes: &[StockCode]| {
            Directory::build(codes.iter().map(|&code| SymbolInfo { symbol: Symbol::Stock(code), name: code.as_str().into(), kind: SymbolKind::Etf, market: Market::Kospi, nxt_enabled: false }).collect())
        };
        let symbols = Arc::new(SymbolDirectory::default());
        symbols.replace(listed(&[etf]));
        let clock = Clock::frozen(kst(KstDate::new(2026, 11, 19).unwrap(), 11, 0, 0));
        let state = application(ApplicationInputs {
            rest: KiwoomRest::new(Arc::new(RejectTransport), KiwoomAuth::keyless(None), clock.clone()),
            clock,
            symbols: symbols.clone(),
            db: AppDb::test_at(&tmp.path().join("vally.db")).await,
            screener_store: Store::open(&store_path).unwrap(),
            stream: (KiwoomStream::detached().0, tokio::sync::mpsc::channel(1).1),
            static_dir: tmp.path().to_path_buf(),
            screener_update_on_connect: false,
        });
        state.etf.read_folders(Some(&pdf_dir), Some(&shares_dir)).await;

        let ownership = ownership::OwnershipCache::default();
        let moves = daily_moves::DailyMovesCache::default();
        let codes = std::collections::HashSet::from([held]);
        for _ in 0..2 {
            assert!(ownership::stock_ownership(&*state, &ownership, held).await.unwrap().ownership.is_some());
            assert_eq!(daily_moves::stock_news(&*state, &moves, &codes, Some(days[0])).await.items.len(), 1);
        }

        symbols.replace(listed(&[]));
        let owned_after = ownership::stock_ownership(&*state, &ownership, held).await.unwrap().ownership;
        symbols.replace(listed(&[etf]));
        for _ in 0..2 {
            assert_eq!(daily_moves::stock_news(&*state, &moves, &codes, Some(days[0])).await.items.len(), 1);
        }
        symbols.replace(listed(&[]));
        let news_after = daily_moves::stock_news(&*state, &moves, &codes, Some(days[0])).await.items;

        assert_eq!((owned_after, news_after), (None, Vec::new()));
    }
}
