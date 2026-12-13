use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;

pub use crate::api::{ServerMode, ServerModeKind};
use crate::calendar::CalendarSnapshot;
use crate::http::AppState;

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
