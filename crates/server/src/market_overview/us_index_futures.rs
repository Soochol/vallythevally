use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;

use super::UsIndexFuturesSnapshot;
use crate::api::UnixSeconds;
use crate::http::AppState;
use crate::shared_data::SharedData;

pub fn shared_us_index_futures(shared: &SharedData) -> Json<UsIndexFuturesSnapshot> {
    match shared.us_index_futures.current() {
        Some(loaded) => Json(UsIndexFuturesSnapshot {
            updated_at: Some(UnixSeconds(loaded.header.as_of)),
            items: loaded.body.items.clone(),
        }),
        None => Json(UsIndexFuturesSnapshot::default()),
    }
}

pub async fn us_index_futures(State(st): State<Arc<AppState>>) -> Json<UsIndexFuturesSnapshot> {
    shared_us_index_futures(&st.shared_data)
}
