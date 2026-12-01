use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use server::api::RankingRequest;
use server::clock::Clock;
use server::financials::Financials;
use server::shared_data::{Loaded, SharedData, SharedDataSettings, SymbolsBody};
use server::shared_reads::{self as reads, ReadFailure};
use server::symbols::{Directory, SymbolDirectory};

pub const RANKING_BODY_LIMIT: usize = 4 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadsConfig {
    pub shared_dir: PathBuf,
    pub poll: Duration,
    pub financial_db: Option<PathBuf>,
}

pub struct Reads {
    shared: Arc<SharedData>,
    symbols: Arc<SymbolDirectory>,
    loaded_symbols: Mutex<Option<Arc<Loaded<SymbolsBody>>>>,
    financials: Option<Arc<Financials>>,
    clock: Clock,
}

impl Reads {
    pub fn new(config: &ReadsConfig, clock: Clock) -> Arc<Reads> {
        let shared = SharedData::new();
        shared.enable(config.shared_dir.clone());
        let financials = config.financial_db.as_deref().map(|path| Financials::read_only(path, clock.clone()));
        Arc::new(Reads { shared, symbols: Arc::new(SymbolDirectory::default()), loaded_symbols: Mutex::new(None), financials, clock })
    }

    pub fn start(self: &Arc<Self>, config: &ReadsConfig) -> tokio::task::JoinHandle<()> {
        let settings = SharedDataSettings { dir: config.shared_dir.clone(), poll: config.poll };
        let reads = self.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(settings.poll);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                reads.refresh(&settings.dir).await;
            }
        })
    }

    pub async fn refresh(&self, dir: &std::path::Path) {
        self.shared.poll_reads(dir).await;
        self.sync_symbols();
    }

    fn sync_symbols(&self) {
        let Some(current) = self.shared.symbols.current() else { return };
        let mut loaded = self.loaded_symbols.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if loaded.as_ref().is_some_and(|previous| Arc::ptr_eq(previous, &current)) {
            return;
        }
        let directory = current.body.directory();
        tracing::info!(count = directory.len(), date = %current.header.observation_date, "공용 자료의 종목 사전을 바꿨습니다");
        self.symbols.replace(directory);
        *loaded = Some(current);
    }

    pub fn shared(&self) -> &SharedData {
        &self.shared
    }

    fn directory(&self) -> Result<Arc<Directory>, ReadFailure> {
        self.symbols.updates().borrow().clone().ok_or_else(|| reads::not_prepared("수집기가 아직 종목 사전을 만들지 않았습니다"))
    }

    pub fn router(self: &Arc<Self>) -> Router {
        let mut router = Router::new()
            .route("/api/symbols", get(search))
            .route("/api/symbols/{code}", get(symbol))
            .route("/api/rankings", post(rankings).layer(DefaultBodyLimit::disable()))
            .route("/api/market-overview/index", get(|State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>| async move { reads::overview_index(&r.shared, &q) }))
            .route("/api/market-overview/sectors", get(|State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>| async move { reads::overview_sectors(&r.shared, &q) }))
            .route("/api/market-overview/flow", get(|State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>| async move { reads::overview_flow(&r.shared, &q) }))
            .route("/api/market-overview/turnover", get(|State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>| async move { reads::overview_turnover(&r.shared, &q) }))
            .route("/api/market-overview/streaks", get(|State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>| async move { reads::overview_streaks(&r.shared, &q) }))
            .route("/api/market-overview/themes", get(|State(r): State<Arc<Reads>>| async move { reads::overview_themes(&r.shared, r.clock.now()) }))
            .route("/api/market-overview/vi", get(vi))
            .with_state(self.clone());
        if let Some(financials) = &self.financials {
            router = router.merge(server::financials::routes_with(financials.clone(), self.symbols.clone(), || reads::not_prepared("수집기가 아직 종목 사전을 만들지 않았습니다")));
        }
        router
    }
}

async fn search(State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Vec<server::api::SymbolInfo>>, ReadFailure> {
    let filter = reads::search_filter(&q)?;
    let query = q.get("q").map_or("", String::as_str);
    if server::symbols::normalize(query).is_empty() {
        return Ok(Json(Vec::new()));
    }
    let directory: Arc<Directory> = r.directory()?;
    Ok(Json(reads::search_in(directory.as_ref(), query, filter)))
}

async fn symbol(State(r): State<Arc<Reads>>, Path(code): Path<String>) -> Result<Json<server::api::SymbolInfo>, ReadFailure> {
    let symbol = reads::parse_symbol(&code)?;
    let directory: Arc<Directory> = r.directory()?;
    reads::symbol_in(directory.as_ref(), symbol, &code).map(Json)
}

async fn rankings(State(r): State<Arc<Reads>>, body: Body) -> Response {
    let body = match to_bytes(body, RANKING_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => return reads::too_large(RANKING_BODY_LIMIT).into_response(),
    };
    let request: RankingRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => return reads::invalid(format!("순위 요청 본문을 읽지 못했습니다: {error}")).into_response(),
    };
    let now = r.clock.now();
    let found = match reads::find_ranking(&r.shared, &request, true, now) {
        Ok(Some(found)) => found,
        Ok(None) => return reads::not_prepared("수집기가 미리 만들지 않은 순위 조건입니다").into_response(),
        Err(failure) => return failure.into_response(),
    };
    match r.directory().and_then(|directory| found.present(&directory, now)) {
        Ok(page) => Json(page).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn vi(State(r): State<Arc<Reads>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let directory = r.symbols.updates().borrow().clone();
    match reads::overview_vi(&r.shared, directory.as_deref(), &q, r.clock.now()) {
        Ok(card) => card.into_response(),
        Err(failure) => failure.into_response(),
    }
}
