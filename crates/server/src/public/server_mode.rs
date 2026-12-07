use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::http::AppState;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ServerModeKind {
    Local,
    Public,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ServerMode {
    pub mode: ServerModeKind,
    #[serde(default)]
    pub market_closed_today: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub closed_days: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub open_overrides: Option<Vec<String>>,
}

async fn calendar_snapshot(st: &AppState) -> (bool, Option<Vec<String>>, Option<Vec<String>>) {
    let day = st.clock.now().kst_date();
    let paths = st.collector_paths.snapshot();
    if paths.hoga_dir().is_none() && paths.shared_dir().is_none() {
        return (!crate::calendar::is_weekday(day), None, None);
    }
    let year = day.year();
    tokio::task::spawn_blocking(move || {
        let cal = crate::calendar::TradingDayCalendar::load(&paths, [year - 1, year, year + 1]);
        let closed_today = !cal.is_trading_day(day);
        let (closed_days, open_overrides) = cal.snapshot_days();
        (
            closed_today,
            (!closed_days.is_empty()).then_some(closed_days),
            (!open_overrides.is_empty()).then_some(open_overrides),
        )
    })
    .await
    .unwrap_or_else(|_| (!crate::calendar::is_weekday(day), None, None))
}

pub async fn local(State(st): State<Arc<AppState>>) -> Json<ServerMode> {
    let (market_closed_today, closed_days, open_overrides) = calendar_snapshot(&st).await;
    Json(ServerMode { mode: ServerModeKind::Local, market_closed_today, closed_days, open_overrides })
}

pub(super) async fn public(State(st): State<Arc<AppState>>) -> Json<ServerMode> {
    let (market_closed_today, closed_days, open_overrides) = calendar_snapshot(&st).await;
    Json(ServerMode { mode: ServerModeKind::Public, market_closed_today, closed_days, open_overrides })
}
