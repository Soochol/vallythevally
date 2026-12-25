use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;

use super::{MarketCalendarSnapshot, OverviewHost};
use crate::api::UnixSeconds;

pub async fn market_calendar<H: OverviewHost>(State(host): State<Arc<H>>) -> Json<MarketCalendarSnapshot> {
    match host.overview_shared().market_calendar.current() {
        Some(loaded) => Json(MarketCalendarSnapshot { updated_at: Some(UnixSeconds(loaded.header.as_of)), events: loaded.body.events() }),
        None => Json(MarketCalendarSnapshot::default()),
    }
}
