use std::collections::{BTreeMap, HashMap};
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
use crate::investor_days::{InvestorDay, InvestorDayHistory, InvestorUnit, into_net_shares_history, is_intraday_session};
use crate::market_source::route::Picked;
use crate::market_source::{DayRange, OverviewSource, Priority};

pub fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new()
        .route("/api/symbols/{code}/foreign-holdings", get(foreign_holdings::<H>))
        .route("/api/symbols/{code}/investor-net-shares", get(investor_net_shares::<H>))
        .route("/api/symbols/{code}/investor-days", get(investor_days::<H>))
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
        let history = load_investor_days(st, stock, InvestorUnit::Shares, range, &overview, false).await?;
        Ok(Json(into_net_shares_history(history)))
    })
    .await
}

async fn investor_days<H: CollectedHost>(State(st): State<Arc<H>>, Path(code): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<InvestorDayHistory>, H::Failure> {
    st.answer(async {
        let st = st.as_ref();
        let unit_raw = q.get("unit").ok_or_else(|| ApiFailure::bad_request("unit이 없습니다"))?;
        let unit = InvestorUnit::parse(unit_raw).ok_or_else(|| ApiFailure::bad_request(format!("알 수 없는 unit입니다: {unit_raw}")))?;
        let (stock, range, overview) = history_query(st, &code, &q).await?;
        let history = load_investor_days(st, stock, unit, range, &overview, true).await?;
        Ok(Json(InvestorDayHistory { history, unit }))
    })
    .await
}

async fn load_investor_days<H: CollectedHost>(
    st: &H,
    stock: StockCode,
    unit: InvestorUnit,
    range: DayRange,
    overview: &Picked<dyn OverviewSource>,
    mark_intraday_estimated: bool,
) -> Result<api::DayHistory<InvestorDay>, ApiFailure> {
    let now = st.clock().now();
    let today = now.kst_date();
    let cache = st.services().investor_days;
    let snap = cache.snapshot(stock, unit, range, now);
    let mut by_day: BTreeMap<KstDate, InvestorDay> = snap.rows.into_iter().map(|row| (row.day.0, row)).collect();
    let mut skipped_days: Vec<api::SkippedDay> = Vec::new();
    let mut undated_rows: Vec<api::UndatedRow> = Vec::new();
    let mut exhausted_before = snap.exhausted_before;
    let mut today_source_estimated = snap.today_source_estimated;
    let mut any_no_readable_dates = false;

    for (index, fetch_range) in snap.missing.into_iter().enumerate() {
        let priority = if index == 0 { Priority::Screen } else { Priority::ScreenBulk };
        let history = overview
            .source
            .stock_investor_days(stock, unit, fetch_range, now, priority)
            .await
            .map_err(|e| Lookup::InvestorNetShares.failure(BarError::from(e), now))?;
        for row in &history.days {
            if range.contains(row.day.0) {
                by_day.insert(row.day.0, *row);
            }
        }
        skipped_days.extend(history.skipped_days.iter().cloned());
        undated_rows.extend(history.undated_rows.iter().cloned());
        if fetch_range.contains(today) {
            today_source_estimated = history.estimated_days.as_ref().is_some_and(|days| days.iter().any(|d| d.0 == today));
        }
        match history.coverage {
            api::RangeCoverage::WholeRange => {}
            api::RangeCoverage::KiwoomStartsLater { first_day } => {
                exhausted_before = Some(exhausted_before.map_or(first_day.0, |prev| prev.min(first_day.0)));
            }
            api::RangeCoverage::NoReadableDates => {
                any_no_readable_dates = true;
            }
        }
        if history.skipped_days.is_empty() && history.undated_rows.is_empty() && !matches!(history.coverage, api::RangeCoverage::NoReadableDates) {
            cache.insert_history(snap.ticket, stock, unit, fetch_range, history, now);
        }
    }

    skipped_days.sort_by_key(|s| s.day);
    skipped_days.dedup_by_key(|s| s.day);
    skipped_days.retain(|s| !by_day.contains_key(&s.day.0));
    let has_today = by_day.contains_key(&today);
    let days: Vec<InvestorDay> = by_day.into_values().collect();
    let coverage = if any_no_readable_dates && days.is_empty() && skipped_days.is_empty() && exhausted_before.is_none() {
        api::RangeCoverage::NoReadableDates
    } else if let Some(first_day) = exhausted_before
        && first_day > range.from()
    {
        api::RangeCoverage::KiwoomStartsLater { first_day: api::KstDate(first_day) }
    } else {
        api::RangeCoverage::WholeRange
    };
    let estimated_days = (has_today && (today_source_estimated || (mark_intraday_estimated && is_intraday_session(now)))).then(|| vec![api::KstDate(today)]);

    Ok(api::DayHistory {
        symbol: api::SymbolCode(Symbol::Stock(stock).as_wire()),
        from: api::KstDate(range.from()),
        to: api::KstDate(range.to()),
        coverage,
        days,
        source: overview.source.broker(),
        skipped_days,
        undated_rows,
        estimated_days,
    })
}

async fn history_query<H: CollectedHost>(st: &H, code: &str, q: &HashMap<String, String>) -> Result<(StockCode, DayRange, Picked<dyn OverviewSource>), ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 투자자별 자료가 없습니다"));
    };
    let day = |k: &str| -> Result<KstDate, ApiFailure> {
        let text = q.get(k).ok_or_else(|| ApiFailure::bad_request(format!("{k}{} 없습니다", josa::particle(k, "이", "가"))))?;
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
