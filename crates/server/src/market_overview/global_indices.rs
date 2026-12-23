use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;

use super::{GlobalIndicesSnapshot, OverviewHost};
use crate::api::UnixSeconds;

pub async fn global_indices<H: OverviewHost>(State(host): State<Arc<H>>) -> Json<GlobalIndicesSnapshot> {
    match host.overview_shared().global_indices.current() {
        Some(loaded) => Json(GlobalIndicesSnapshot {
            updated_at: Some(UnixSeconds(loaded.header.as_of)),
            items: loaded.body.items.clone(),
        }),
        None => Json(GlobalIndicesSnapshot::default()),
    }
}
