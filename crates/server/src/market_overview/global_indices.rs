use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use browser_contract::market_overview::GlobalIndexId;

use super::{GlobalIndicesSnapshot, OverviewHost};
use crate::api::UnixSeconds;

pub async fn global_indices<H: OverviewHost>(State(host): State<Arc<H>>) -> Json<GlobalIndicesSnapshot> {
    let shared = host.overview_shared();
    let (usd_krw, spots) = (shared.global_indices.current(), shared.us_spot_indices.current());
    let usd_krw = usd_krw.iter().flat_map(|loaded| loaded.body.items.iter().filter(|quote| quote.id == GlobalIndexId::UsdKrw).map(|quote| (loaded.header.as_of, quote)));
    let spots = spots.iter().flat_map(|loaded| loaded.body.items.iter().map(|quote| (loaded.header.as_of, quote)));
    let served: Vec<_> = usd_krw.chain(spots).collect();
    Json(GlobalIndicesSnapshot {
        updated_at: served.iter().map(|(as_of, _)| *as_of).max().map(UnixSeconds),
        items: served.into_iter().map(|(_, quote)| quote.clone()).collect(),
    })
}
