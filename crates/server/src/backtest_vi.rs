use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use axum::Extension;
use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstDate, KstTime, StockCode, Symbol, TimeOfDay};
use serde::Serialize;
use ts_rs::TS;

use crate::api;
use crate::collected::kind::CollectedViEvent;
use crate::http::{ApiFailure, AppState, PublicRoute};
use crate::market_source::vi::ViMarket;

pub const UNRELEASED_SECS: i64 = 150;
pub const MAX_RANGE_DAYS: i64 = 366;

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestViDay {
    pub date: String,
    #[ts(type = "Array<[number, number]>")]
    pub intervals: Vec<[i64; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestVi {
    pub code: String,
    pub covered: Vec<String>,
    pub days: Vec<BacktestViDay>,
}

pub fn intervals(date: KstDate, events: &[CollectedViEvent]) -> Vec<[i64; 2]> {
    let at = |tod: TimeOfDay| KstTime::from_kst_civil(date, tod).unix();
    let mut by_trigger: BTreeMap<u32, Option<TimeOfDay>> = BTreeMap::new();
    for event in events.iter().filter(|e| e.market == ViMarket::Krx) {
        let slot = by_trigger.entry(event.triggered.secs()).or_insert(None);
        if let Some(released) = event.released.filter(|r| r.secs() >= event.triggered.secs()) {
            *slot = Some(slot.map_or(released, |s| if released.secs() > s.secs() { released } else { s }));
        }
    }
    let mut spans: Vec<[i64; 2]> = by_trigger
        .into_iter()
        .map(|(start, released)| {
            let start_at = at(TimeOfDay::hms(start / 3600, start / 60 % 60, start % 60).expect("받은 발동 시각"));
            [start_at, released.map_or(start_at + UNRELEASED_SECS, at)]
        })
        .collect();
    spans.sort_unstable();
    let mut merged: Vec<[i64; 2]> = Vec::with_capacity(spans.len());
    for span in spans {
        match merged.last_mut() {
            Some(last) if span[0] <= last[1] => last[1] = last[1].max(span[1]),
            _ => merged.push(span),
        }
    }
    merged
}

fn day_param(q: &HashMap<String, String>, name: &str) -> Result<KstDate, ApiFailure> {
    let text = q.get(name).map(String::as_str).unwrap_or_default();
    Some(text).filter(|t| t.len() == 10 && t.as_bytes()[4] == b'-' && t.as_bytes()[7] == b'-').and_then(|t| KstDate::parse_yyyymmdd(&t.replace('-', ""))).ok_or_else(|| ApiFailure::bad_request(format!("{name}는 YYYY-MM-DD입니다: {text:?}")))
}

pub async fn vi(State(st): State<Arc<AppState>>, public: Option<Extension<PublicRoute>>, principal: Option<Extension<crate::public::Principal>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<BacktestVi>, ApiFailure> {
    if public.is_some() && principal.is_none() {
        return Err(ApiFailure::new(api::ApiErrorCode::SignedOut, "로그인한 뒤 백테스트를 실행할 수 있습니다"));
    }
    let paths = st.collector_paths.snapshot();
    vi_from(&st.collected, paths, st.clock.now(), &q).await
}

pub async fn vi_from(collected: &Arc<crate::collected::Collected>, paths: crate::shared_data::CollectorPaths, now: KstTime, q: &HashMap<String, String>) -> Result<Json<BacktestVi>, ApiFailure> {
    let code = q.get("code").cloned().unwrap_or_default();
    let stock: StockCode = match Symbol::parse(&code).map_err(|e| ApiFailure::bad_request(e.to_string()))? {
        Symbol::Stock(stock) => stock,
        Symbol::Index(_) => return Err(ApiFailure::bad_request("지수에는 VI가 없습니다")),
    };
    let (from, to) = (day_param(q, "from")?, day_param(q, "to")?);
    if from > to || to.days_since_epoch() - from.days_since_epoch() > MAX_RANGE_DAYS {
        return Err(ApiFailure::bad_request(format!("기간은 1년 안이어야 합니다: {from} ~ {to}")));
    }
    let failed = |e: String| ApiFailure::new(api::ApiErrorCode::Internal, format!("수집 VI 기록을 읽지 못했습니다: {e}"));
    let listed = collected.vi_days(paths.clone(), stock, now).await.map_err(failed)?;
    let mut covered = Vec::new();
    let mut days = Vec::new();
    for date_str in listed {
        let Some(date) = KstDate::parse_yyyymmdd(&date_str).filter(|d| *d >= from && *d <= to) else { continue };
        let slice = collected.vi_day(paths.clone(), stock, date, &date_str, None, now).await.map_err(failed)?;
        covered.push(date.to_string());
        let spans = intervals(date, &slice.snapshots);
        if !spans.is_empty() {
            days.push(BacktestViDay { date: date.to_string(), intervals: spans });
        }
    }
    covered.sort();
    days.sort_by(|a, b| a.date.cmp(&b.date));
    Ok(Json(BacktestVi { code: stock.as_str().to_string(), covered, days }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collected::kind::ViKind;
    use crate::market_source::vi::ViDirection;

    fn event(market: ViMarket, triggered: (u32, u32, u32), released: Option<(u32, u32, u32)>) -> CollectedViEvent {
        let tod = |(h, m, s): (u32, u32, u32)| TimeOfDay::hms(h, m, s).unwrap();
        CollectedViEvent {
            recv_ms: 0,
            market,
            kind: ViKind::Static,
            direction: ViDirection::Up,
            trigger_price_won: None,
            triggered: tod(triggered),
            released: released.map(tod),
            action: None,
            static_base_won: None,
            dynamic_base_won: None,
            static_deviation_pct: None,
            dynamic_deviation_pct: None,
            trigger_change_pct: None,
            trigger_count: None,
        }
    }

    #[test]
    fn krx_events_pair_by_trigger_time_and_an_unreleased_one_lasts_the_longest_seen_auction() {
        let date = KstDate::new(2026, 11, 24).unwrap();
        let at = |h, m, s| KstTime::from_kst_civil(date, TimeOfDay::hms(h, m, s).unwrap()).unix();
        let events = [
            event(ViMarket::Krx, (10, 0, 5), None),
            event(ViMarket::Krx, (10, 0, 5), Some((10, 2, 19))),
            event(ViMarket::Nxt, (8, 30, 0), Some((8, 32, 0))),
            event(ViMarket::Krx, (13, 15, 0), None),
            event(ViMarket::Krx, (13, 16, 0), Some((13, 18, 0))),
        ];
        assert_eq!(intervals(date, &events), [[at(10, 0, 5), at(10, 2, 19)], [at(13, 15, 0), at(13, 18, 0)]], "NXT는 빼고, 해제가 없으면 150초로 보고, 겹치면 합친다");
    }
}
