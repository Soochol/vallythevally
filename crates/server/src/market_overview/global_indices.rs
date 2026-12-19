use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;

use super::GlobalIndicesSnapshot;
use crate::api::UnixSeconds;
use crate::http::AppState;
use crate::shared_data::SharedData;

pub fn shared_global_indices(shared: &SharedData) -> Json<GlobalIndicesSnapshot> {
    match shared.global_indices.current() {
        Some(loaded) => Json(GlobalIndicesSnapshot {
            updated_at: Some(UnixSeconds(loaded.header.as_of)),
            items: loaded.body.items.clone(),
        }),
        None => Json(GlobalIndicesSnapshot::default()),
    }
}

pub async fn global_indices(State(st): State<Arc<AppState>>) -> Json<GlobalIndicesSnapshot> {
    shared_global_indices(&st.shared_data)
}
