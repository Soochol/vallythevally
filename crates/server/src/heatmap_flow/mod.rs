mod cache;
mod series;
mod shared;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use axum::routing::get;
use axum::{Extension, Router};
use domain::{Feed, Symbol, Venue};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{KstDate, SymbolCode, UnixSeconds};
use crate::http::{ApiFailure, AppState, Lookup, SourcePolicy, symbol_list, venue_param};
use crate::quotes::effective_venue;
use crate::shared_data::DataKind;
pub use cache::{DayError, FRESH_SECS, FlowCache};
pub use series::{BUCKET_MINUTES, Cell, CollectedCell, SymbolDay, Weighting, group_cells};

pub const REFRESH_SECS: u64 = 60;

pub const MAX_SYMBOLS: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HeatmapFlowPoint {
    pub t: UnixSeconds,
    pub rate: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HeatmapFlowSeries {
    pub date: KstDate,
    pub bucket_minutes: u32,
    pub points: Vec<HeatmapFlowPoint>,
    pub used: Vec<SymbolCode>,
    pub missing: Vec<SymbolCode>,
    pub over_limit: Vec<SymbolCode>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<SymbolCode>>", optional)]
    pub not_in_themes: Vec<SymbolCode>,
    #[ts(as = "Option<Vec<SymbolCode>>", optional)]
    pub not_collected: Vec<SymbolCode>,
    #[ts(optional = nullable)]
    pub as_of: Option<UnixSeconds>,
    pub limit: u32,
}

pub fn routes(cache: Arc<FlowCache>) -> Router<Arc<AppState>> {
    Router::new().route("/api/heatmap/flow", get(flow)).layer(Extension(cache))
}

fn code(symbol: Symbol) -> SymbolCode {
    SymbolCode(symbol.as_wire())
}

fn parse_symbols(q: &HashMap<String, String>) -> Result<Vec<Symbol>, ApiFailure> {
    let raw = q.get("symbols").map_or("", String::as_str);
    let mut symbols: Vec<Symbol> = Vec::new();
    for item in raw.split(',').filter(|s| !s.is_empty()) {
        let symbol = Symbol::parse(item).map_err(|e| ApiFailure::bad_request(format!("{e}: {item}")))?;
        if !symbols.contains(&symbol) {
            symbols.push(symbol);
        }
    }
    if symbols.is_empty() {
        return Err(ApiFailure::bad_request("symbols가 없습니다"));
    }
    Ok(symbols)
}

async fn feeds_of(st: &AppState, symbols: &[Symbol], requested: Venue) -> Result<Vec<Feed>, ApiFailure> {
    let directory = match requested {
        Venue::Nxt => Some(symbol_list(st).await?),
        _ => None,
    };
    Ok(feeds_in(directory.as_deref(), symbols, requested))
}

fn feeds_in(directory: Option<&crate::symbols::Directory>, symbols: &[Symbol], requested: Venue) -> Vec<Feed> {
    symbols
        .iter()
        .map(|symbol| {
            let venue = match symbol {
                Symbol::Stock(_) => Some(effective_venue(requested, directory.and_then(|d| d.get(*symbol)).is_some_and(|info| info.nxt_enabled))),
                Symbol::Index(_) => None,
            };
            Feed::new(*symbol, venue).expect("주식에는 거래소를, 지수에는 주지 않는다")
        })
        .collect()
}

struct Outcomes {
    days: Vec<Arc<series::SymbolDay>>,
    used: Vec<SymbolCode>,
    missing: Vec<SymbolCode>,
    not_collected: Vec<SymbolCode>,
    first_error: Option<crate::bars::BarError>,
}

fn sorted_outcomes(symbols: &[Symbol], outcomes: Vec<Result<Arc<series::SymbolDay>, DayError>>) -> Outcomes {
    let mut sorted = Outcomes { days: Vec::new(), used: Vec::new(), missing: Vec::new(), not_collected: Vec::new(), first_error: None };
    for (symbol, outcome) in symbols.iter().zip(outcomes) {
        match outcome {
            Ok(day) => {
                sorted.days.push(day);
                sorted.used.push(code(*symbol));
            }
            Err(DayError::NotCollected) => sorted.not_collected.push(code(*symbol)),
            Err(DayError::Bars(e)) => {
                tracing::info!(symbol = %symbol.as_wire(), reason = %e, "히트맵 흐름에서 종목을 뺍니다");
                sorted.missing.push(code(*symbol));
                sorted.first_error.get_or_insert(e);
            }
        }
    }
    sorted
}

fn series_of(st: &AppState, sorted: Outcomes, over_limit: Vec<Symbol>, not_in_themes: Vec<Symbol>) -> Result<HeatmapFlowSeries, ApiFailure> {
    series_at(st.clock.now(), sorted, over_limit, not_in_themes)
}

fn series_at(now: domain::KstTime, sorted: Outcomes, over_limit: Vec<Symbol>, not_in_themes: Vec<Symbol>) -> Result<HeatmapFlowSeries, ApiFailure> {
    let Outcomes { days, used, missing, not_collected, first_error } = sorted;
    if let Some(e) = first_error.filter(|_| days.is_empty()) {
        return Err(Lookup::Bars.failure(e, now));
    }
    let as_of = days.iter().filter_map(|day| day.as_of()).max().map(UnixSeconds);
    Ok(HeatmapFlowSeries {
        date: KstDate(now.kst_date()),
        bucket_minutes: BUCKET_MINUTES,
        points: group_cells(days.iter().map(Arc::as_ref)).into_iter().map(|c| HeatmapFlowPoint { t: UnixSeconds(c.t), rate: c.rate }).collect(),
        used,
        missing,
        over_limit: over_limit.into_iter().map(code).collect(),
        not_in_themes: not_in_themes.into_iter().map(code).collect(),
        not_collected,
        as_of,
        limit: MAX_SYMBOLS as u32,
    })
}

async fn resolve_outcomes(st: &AppState, policy: SourcePolicy, cache: Option<&FlowCache>, feeds: &[Feed]) -> Vec<Result<Arc<series::SymbolDay>, DayError>> {
    let mut outcomes: Vec<Result<Arc<series::SymbolDay>, DayError>> = feeds
        .iter()
        .map(|feed| {
            let shared_ready = st.shared_data.is_ready(DataKind::Minute) && st.shared_data.snapshot_ready_for_feed(*feed);
            if policy.is_public() || shared_ready {
                shared::day(st, *feed)
            } else {
                Err(DayError::NotCollected)
            }
        })
        .collect();
    if policy.allows_live_fallback()
        && let Some(cache) = cache
    {
        let uncollected: Vec<usize> = (0..outcomes.len()).filter(|i| matches!(outcomes[*i], Err(DayError::NotCollected))).collect();
        if !uncollected.is_empty() {
            let filled = futures::future::join_all(uncollected.iter().map(|i| cache.day(&st.bars, &st.clock, feeds[*i]))).await;
            for (i, outcome) in uncollected.into_iter().zip(filled) {
                outcomes[i] = outcome.map_err(DayError::Bars);
            }
        }
    }
    outcomes
}

async fn flow(State(st): State<Arc<AppState>>, policy: SourcePolicy, Extension(cache): Extension<Arc<FlowCache>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<HeatmapFlowSeries>, ApiFailure> {
    if policy.is_public() && !st.shared_data.is_enabled() {
        return Err(ApiFailure::new(crate::api::ApiErrorCode::NotPrepared, "공용 자료 폴더가 없어 흐름을 만들 수 없습니다"));
    }
    let mut symbols = parse_symbols(&q)?;
    let requested = venue_param(&q)?.unwrap_or(Venue::Combined);
    let over_limit = symbols.split_off(symbols.len().min(MAX_SYMBOLS));
    let feeds = feeds_of(&st, &symbols, requested).await?;
    let outcomes = resolve_outcomes(&st, policy, Some(&cache), &feeds).await;
    Ok(Json(series_of(&st, sorted_outcomes(&symbols, outcomes), over_limit, Vec::new())?))
}

pub async fn flow_within(st: &AppState, q: &HashMap<String, String>, allowed: &HashSet<Symbol>) -> Result<HeatmapFlowSeries, ApiFailure> {
    if !st.shared_data.is_enabled() {
        return Err(ApiFailure::new(crate::api::ApiErrorCode::NotPrepared, "공용 자료 폴더가 없어 흐름을 만들 수 없습니다"));
    }
    parse_symbols(q)?;
    let directory = match venue_param(q)? {
        Some(Venue::Nxt) => Some(symbol_list(st).await?),
        _ => None,
    };
    flow_from(&st.shared_data, st.clock.now(), directory.as_deref(), q, allowed)
}

pub fn flow_from(data: &crate::shared_data::SharedData, now: domain::KstTime, directory: Option<&crate::symbols::Directory>, q: &HashMap<String, String>, allowed: &HashSet<Symbol>) -> Result<HeatmapFlowSeries, ApiFailure> {
    let requested_symbols = parse_symbols(q)?;
    let requested = venue_param(q)?.unwrap_or(Venue::Combined);
    if requested == Venue::Nxt && directory.is_none() {
        return Err(ApiFailure::new(crate::api::ApiErrorCode::NotPrepared, "수집기가 아직 종목 사전을 만들지 않았습니다"));
    }
    let (mut symbols, not_in_themes): (Vec<Symbol>, Vec<Symbol>) = requested_symbols.into_iter().partition(|symbol| allowed.contains(symbol));
    let over_limit = symbols.split_off(symbols.len().min(MAX_SYMBOLS));
    let feeds = feeds_in(directory, &symbols, requested);
    let outcomes: Vec<_> = feeds.iter().map(|feed| shared::day_in(data, now, *feed)).collect();
    series_at(now, sorted_outcomes(&symbols, outcomes), over_limit, not_in_themes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kiwoom::rest::same_tr_burst_duration;

    #[test]
    fn the_symbol_limit_costs_at_most_a_third_of_the_refresh_interval_in_kiwoom_calls() {
        assert!(same_tr_burst_duration(MAX_SYMBOLS) <= std::time::Duration::from_secs(REFRESH_SECS) / 3);
        assert!(FRESH_SECS < REFRESH_SECS as i64);
    }
}
