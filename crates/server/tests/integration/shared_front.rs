use std::sync::Arc;

use axum::Router;
use axum::extract::{Json, State};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use market_time::Clock;
use server::api::{Broker, RankingRequest, ScreenerLiveRequest};
use server::http::AppState;
use server::screener::Screener;
use server::shared_data::{CollectorPaths, SharedData};
use server::shared_reads::{self as reads, CatalogStore, MarketOverview, OverviewHost, ReadFailure, SnapshotStore};
use server::symbols::SymbolDirectory;

type Front = State<Arc<SharedFront>>;

struct SharedFront(Arc<AppState>);

impl OverviewHost for SharedFront {
    fn overview_clock(&self) -> &Clock {
        self.0.overview_clock()
    }

    fn overview_shared(&self) -> &SharedData {
        self.0.overview_shared()
    }

    fn overview_symbols(&self) -> &SymbolDirectory {
        self.0.overview_symbols()
    }

    fn overview_screener(&self) -> Option<&Screener> {
        self.0.overview_screener()
    }

    fn overview_book(&self) -> &MarketOverview {
        self.0.overview_book()
    }

    fn overview_catalog(&self) -> &CatalogStore {
        self.0.overview_catalog()
    }

    fn overview_snapshots(&self) -> &dyn SnapshotStore {
        self.0.overview_snapshots()
    }

    fn overview_broker(&self) -> Broker {
        Broker::Kiwoom
    }

    fn overview_calendar_paths(&self) -> CollectorPaths {
        self.0.overview_calendar_paths()
    }
}

pub fn routes(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/rankings", post(rankings))
        .route("/api/screener/live", post(live_screen))
        .merge(reads::overview_routes::<SharedFront>())
        .with_state(Arc::new(SharedFront(state)))
}

async fn rankings(State(f): Front, Json(request): Json<RankingRequest>) -> Result<Response, ReadFailure> {
    let now = f.0.clock.now();
    let found = reads::find_ranking(&f.0.shared_data, &request, true, now)?.ok_or_else(reads::unprepared_ranking)?;
    let directory = f.0.symbols.updates().borrow().clone().expect("시험이 종목 사전을 넣는다");
    Ok(Json(found.present(&directory, now)?).into_response())
}

async fn live_screen(State(f): Front, Json(request): Json<ScreenerLiveRequest>) -> Result<Response, ReadFailure> {
    Ok(Json(f.0.screener.live_shared(&request).await?).into_response())
}
