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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ServerMode {
    pub mode: ServerModeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub market_closed_today: Option<bool>,
}

async fn closed_today(st: &AppState) -> Option<bool> {
    let day = st.clock.now().kst_date();
    (!crate::calendar::is_trading_day_async(st.collector_paths.snapshot(), day).await).then_some(true)
}

pub async fn local(State(st): State<Arc<AppState>>) -> Json<ServerMode> {
    Json(ServerMode { mode: ServerModeKind::Local, market_closed_today: closed_today(&st).await })
}

pub(super) async fn public(State(st): State<Arc<AppState>>) -> Json<ServerMode> {
    Json(ServerMode { mode: ServerModeKind::Public, market_closed_today: closed_today(&st).await })
}
