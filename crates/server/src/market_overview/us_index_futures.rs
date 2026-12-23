use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;

use super::{OverviewHost, UsIndexFuturesSnapshot};
use crate::api::UnixSeconds;

pub async fn us_index_futures<H: OverviewHost>(State(host): State<Arc<H>>) -> Json<UsIndexFuturesSnapshot> {
    match host.overview_shared().us_index_futures.current() {
        Some(loaded) => Json(UsIndexFuturesSnapshot {
            updated_at: Some(UnixSeconds(loaded.header.as_of)),
            items: loaded.body.items.clone(),
        }),
        None => Json(UsIndexFuturesSnapshot::default()),
    }
}
