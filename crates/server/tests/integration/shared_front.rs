use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Json, Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use market_time::Clock;
use server::api::{Broker, RankingRequest, ScreenerLiveRequest};
use server::calendar::is_trading_day_async;
use server::http::AppState;
use server::market_overview::observation_day;
use server::screener::Screener;
use server::shared_data::{CollectorPaths, SharedData};
use server::shared_reads::{self as reads, CatalogStore, MarketOverview, OverviewHost, ReadFailure, SnapshotStore};
use server::symbols::SymbolDirectory;

type Params = Query<HashMap<String, String>>;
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

impl SharedFront {
    async fn trading_days(&self) -> (bool, bool) {
        let now = self.0.clock.now();
        let paths = self.overview_calendar_paths();
        (is_trading_day_async(paths.clone(), now.kst_date()).await, is_trading_day_async(paths, observation_day(now)).await)
    }
}

pub fn routes(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/rankings", post(rankings))
        .route("/api/screener/live", post(live_screen))
        .route("/api/market-overview/index", get(|State(f): Front, Query(q): Params| async move {
            let directory = f.0.symbols.updates().borrow().clone();
            reads::overview_index(&f.0.shared_data, directory.as_deref(), &q, f.0.clock.now(), f.trading_days().await.0)
        }))
        .route("/api/market-overview/sectors", get(|State(f): Front, Query(q): Params| async move { reads::overview_sectors(&f.0.shared_data, &q, f.0.clock.now(), f.trading_days().await.0) }))
        .route("/api/market-overview/flow", get(|State(f): Front, Query(q): Params| async move { reads::overview_flow(&f.0.shared_data, &q, f.0.clock.now(), f.trading_days().await.0) }))
        .route("/api/market-overview/turnover", get(|State(f): Front, Query(q): Params| async move {
            let directory = f.0.symbols.updates().borrow().clone();
            reads::overview_turnover(&f.0.shared_data, directory.as_deref(), &q, f.0.clock.now(), f.trading_days().await.0)
        }))
        .route("/api/market-overview/credit", get(|State(f): Front, Query(q): Params| async move { reads::overview_credit(&f.0.shared_data, &q) }))
        .route("/api/market-overview/streaks", get(|State(f): Front, Query(q): Params| async move { reads::overview_streaks(&f.0.shared_data, &q, f.0.clock.now(), f.trading_days().await.0) }))
        .route("/api/market-overview/themes", get(|State(f): Front| async move {
            let (today_open, observed_open) = f.trading_days().await;
            reads::overview_themes(&f.0.shared_data, f.0.clock.now(), today_open, observed_open)
        }))
        .route("/api/market-overview/derived", get(|State(f): Front, Query(q): Params| async move { reads::overview_derived(f.as_ref(), &q).await }))
        .route("/api/market-overview/pro", get(|State(f): Front, Query(q): Params| async move { reads::overview_pro(f.as_ref(), &q).await }))
        .route("/api/market-overview/flow/intraday", get(|State(f): Front, Query(q): Params| async move { reads::overview_intraday_flow(f.as_ref(), &q).await }))
        .route("/api/market-overview/net-leaders", get(|State(f): Front, Query(q): Params| async move { reads::overview_net_leaders(f.as_ref(), &q).await }))
        .route("/api/market-overview/featured", get(|State(f): Front| async move { reads::overview_featured(f.as_ref()).await }))
        .route("/api/market-overview/global-indices", get(|State(f): Front| async move { reads::overview_global_indices(&f.0.shared_data) }))
        .route("/api/market-overview/us-index-futures", get(|State(f): Front| async move { reads::overview_us_index_futures(&f.0.shared_data) }))
        .with_state(Arc::new(SharedFront(state)))
}

async fn rankings(State(f): Front, Json(request): Json<RankingRequest>) -> Result<Response, ReadFailure> {
    let now = f.0.clock.now();
    let found = reads::find_ranking(&f.0.shared_data, &request, true, now)?.expect("공용 읽기는 없는 조건을 오류로 답한다");
    let directory = f.0.symbols.updates().borrow().clone().expect("시험이 종목 사전을 넣는다");
    Ok(Json(found.present(&directory, now)?).into_response())
}

async fn live_screen(State(f): Front, Json(request): Json<ScreenerLiveRequest>) -> Result<Response, ReadFailure> {
    Ok(Json(f.0.screener.live_shared(&request).await?).into_response())
}
