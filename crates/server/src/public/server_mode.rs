use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::calendar::CalendarSnapshot;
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

impl ServerMode {
    pub fn new(mode: ServerModeKind, calendar: CalendarSnapshot) -> Self {
        let CalendarSnapshot { market_closed_today, closed_days, open_overrides } = calendar;
        Self { mode, market_closed_today, closed_days, open_overrides }
    }
}

async fn current_mode(st: &AppState, mode: ServerModeKind) -> Json<ServerMode> {
    let calendar = CalendarSnapshot::load_async(st.collector_paths.snapshot(), st.clock.now().kst_date()).await;
    Json(ServerMode::new(mode, calendar))
}

pub async fn local(State(st): State<Arc<AppState>>) -> Json<ServerMode> {
    current_mode(&st, ServerModeKind::Local).await
}

pub(super) async fn public(State(st): State<Arc<AppState>>) -> Json<ServerMode> {
    current_mode(&st, ServerModeKind::Public).await
}
