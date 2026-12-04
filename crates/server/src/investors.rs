use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, StockCode, Symbol};

use crate::api;
use crate::bars::BarError;
use crate::collected_host::CollectedHost;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::investor_days::{InvestorUnit, into_net_shares_history};
use crate::market_source::route::Picked;
use crate::market_source::{DayRange, OverviewSource, Priority};

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/symbols/{code}/foreign-holdings", get(foreign_holdings::<H>))
        .route("/api/symbols/{code}/investor-net-shares", get(investor_net_shares::<H>))
}

async fn foreign_holdings<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::DayHistory<api::ForeignHoldingDay>>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let (stock, range, overview) = history_query(st, &code, &q).await?;
        let history = overview.source.foreign_holdings(stock, range, st.clock().now(), Priority::Background).await;
        Ok(Json(history.map_err(|e| Lookup::ForeignHoldings.failure(BarError::from(e), st.clock().now()))?))
    })
    .await
}

async fn investor_net_shares<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::DayHistory<api::InvestorNetSharesDay>>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let (stock, range, overview) = history_query(st, &code, &q).await?;
        let history = overview.source.stock_investor_days(stock, InvestorUnit::Shares, range, st.clock().now(), Priority::Background).await;
        let history = history.map_err(|e| Lookup::InvestorNetShares.failure(BarError::from(e), st.clock().now()))?;
        Ok(Json(into_net_shares_history(history)))
    })
    .await
}

async fn history_query<H: CollectedHost>(st: &H, code: &str, q: &HashMap<String, String>) -> Result<(StockCode, DayRange, Picked<dyn OverviewSource>), ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 투자자별 자료가 없습니다"));
    };
    let day = |k: &str| -> Result<KstDate, ApiFailure> {
        let text = q.get(k).ok_or_else(|| ApiFailure::bad_request(format!("{k}가 없습니다")))?;
        Ok(text.parse::<api::KstDate>().map_err(|e| ApiFailure::bad_request(format!("{k}: {e}")))?.0)
    };
    let (from, to) = (day("from")?, day("to")?);
    let range = DayRange::new(from, to).ok_or_else(|| ApiFailure::bad_request(format!("from({from})이 to({to})보다 늦습니다")))?;
    if let Some(earliest) = st.source_budget().earliest_history(st.clock().now().kst_date())
        && from < earliest
    {
        return Err(ApiFailure::bad_request(format!("{earliest}부터 조회할 수 있습니다(최근 {}일): {from}~{to}", crate::collected_host::SHARED_HISTORY_DAYS)));
    }
    let directory = match st.listing() {
        Some(directory) => directory,
        None => st.source_reads().directory().await?,
    };
    if directory.get(Symbol::Stock(stock)).is_none() {
        return Err(ApiFailure::new(api::ApiErrorCode::UnknownSymbol, format!("없는 종목입니다: {code}")));
    }
    let overview = st.overview_source().ok_or_else(|| ApiFailure::new(api::ApiErrorCode::KiwoomUnavailable, "투자자별 자료를 받을 공급원이 없습니다"))?;
    Ok((stock, range, overview))
}
