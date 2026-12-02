mod compute;
mod dto;
mod index;
mod request;

#[cfg(test)]
mod tests;

use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::State;
use axum::routing::post;
use axum::{Extension, Json, Router};
use pattern::PatternIndex;

use crate::api;
use crate::compute_gate::{DetachedInitError, LruCache, MAX_IDLE_LANES, OwnerLanes, Stop, resolve_owner};
use crate::http::{ApiFailure, AppState, PublicRoute};
use crate::screener::memory::Edition;
use crate::user_routes::read_json;

pub use dto::{
    PatternAlignment, PatternBar, PatternBarFeature, PatternBarPosition, PatternCandleDirection,
    PatternComponentScores, PatternMatchItem, PatternReferenceInput, PatternReferenceSummary,
    PatternSearchStats, PatternSimilarRequest, PatternSimilarResponse, PatternSlope,
    PatternTrendFrame,
};

use compute::{ComputeError, compute};
use dto::PatternSimilarResult;
use index::build_index;
use request::{fingerprint, parse_request};

pub const BODY_LIMIT: usize = setup::JSON_LIMIT;
pub const CONCURRENT_RUNS: usize = 4;
pub const TIME_LIMIT: Duration = Duration::from_secs(5);
pub const CACHED_RESULTS: usize = 64;
pub const CONTEXT_BARS: usize = 4;
pub const DEFAULT_MIN_SCORE: f32 = 60.0;
pub const DEFAULT_MAX_RESULTS: u32 = 30;
pub const MAX_RESULTS_LIMIT: u32 = 50;

const INDEX_BUILD_MAX_THREADS: usize = 8;
const INDEX_BUILD_PARALLEL_MIN_STOCKS: usize = 64;
const SEARCH_MAX_THREADS: usize = 8;
const MAX_EDITION_RETRIES: usize = 2;
const THREE_YEARS_BARS: usize = 750;
const ONE_YEAR_BARS: usize = 250;
const SIX_MONTHS_BARS: usize = 125;

type Key = ([u8; 32], u64);

#[cfg(test)]
type BuildHook = Arc<dyn Fn() + Send + Sync>;

pub struct PatternService {
    permits: tokio::sync::Semaphore,
    index_builds: Arc<tokio::sync::Semaphore>,
    cache: LruCache<Key, Arc<PatternSimilarResult>>,
    lanes: OwnerLanes,
    time_limit: Duration,
    #[cfg(test)]
    build_count: Arc<std::sync::atomic::AtomicUsize>,
    #[cfg(test)]
    build_hook: Arc<std::sync::Mutex<Option<BuildHook>>>,
}

impl Default for PatternService {
    fn default() -> Self {
        Self::new(CONCURRENT_RUNS, TIME_LIMIT)
    }
}

impl PatternService {
    pub fn new(concurrent: usize, time_limit: Duration) -> Self {
        Self {
            permits: tokio::sync::Semaphore::new(concurrent.max(1)),
            index_builds: Arc::new(tokio::sync::Semaphore::new(1)),
            cache: LruCache::new(CACHED_RESULTS),
            lanes: OwnerLanes::new(MAX_IDLE_LANES),
            time_limit,
            #[cfg(test)]
            build_count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            #[cfg(test)]
            build_hook: Arc::new(std::sync::Mutex::new(None)),
        }
    }

    pub fn cached_count(&self) -> usize {
        self.cache.len()
    }

    async fn index_for(&self, edition: &Arc<Edition>) -> Result<Arc<PatternIndex>, ApiFailure> {
        let source = edition.clone();
        #[cfg(test)]
        let build_count = self.build_count.clone();
        #[cfg(test)]
        let build_hook = crate::compute_gate::locked(&self.build_hook).clone();

        edition
            .pattern_index_cell()
            .get_or_init(&self.index_builds, move || {
                #[cfg(test)]
                {
                    build_count.fetch_add(1, Ordering::SeqCst);
                    if let Some(hook) = build_hook {
                        hook();
                    }
                }
                let started = Instant::now();
                let built = build_index(&source);
                tracing::info!(
                    generation = source.generation(),
                    stocks = built.stocks().len(),
                    bars = built.total_bars(),
                    bytes = built.memory_bytes(),
                    took_ms = started.elapsed().as_millis() as u64,
                    "유사 패턴 파생 인덱스를 생성했습니다"
                );
                built
            })
            .await
            .map_err(|err| {
                let message = match err {
                    DetachedInitError::GateClosed => "패턴 인덱스 생성 자리를 얻지 못했습니다".to_string(),
                    DetachedInitError::TaskFailed(detail) => format!("패턴 인덱스 생성 작업이 끝나지 못했습니다: {detail}"),
                    DetachedInitError::Aborted => "패턴 인덱스 생성 작업이 중단되었습니다".to_string(),
                };
                ApiFailure::new(api::ApiErrorCode::Internal, message)
            })
    }

    pub async fn search(
        &self,
        edition: Arc<Edition>,
        request: PatternSimilarRequest,
        owner: &str,
    ) -> Result<PatternSimilarResponse, ApiFailure> {
        self.search_with(request, owner, move || {
            let current = edition.clone();
            async move { Ok(current) }
        })
        .await
    }

    pub async fn search_with<F, Fut>(
        &self,
        request: PatternSimilarRequest,
        owner: &str,
        mut load_edition: F,
    ) -> Result<PatternSimilarResponse, ApiFailure>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<Arc<Edition>, ApiFailure>>,
    {
        let parsed = parse_request(request)?;
        let fp = fingerprint(&parsed);

        let initial_edition = load_edition().await?;
        if let Some(hit) = self.cache.get(&(fp, initial_edition.generation())) {
            self.lanes.cancel_if_present(owner);
            return Ok(hit.to_response(true));
        }

        let ticket = self.lanes.enter(owner);
        let _turn = ticket.wait_turn().await;
        if ticket.is_cancelled() {
            return Err(stopped(Stop::Cancelled, self.time_limit));
        }

        let deadline = Instant::now() + self.time_limit;
        let mut edition = load_edition().await?;
        if ticket.is_cancelled() {
            return Err(stopped(Stop::Cancelled, self.time_limit));
        }

        let (edition, index, _permit) = {
            let mut retries = 0usize;
            loop {
                if let Some(hit) = self.cache.get(&(fp, edition.generation())) {
                    return Ok(hit.to_response(true));
                }

                let index = self.index_for(&edition).await?;
                if ticket.is_cancelled() {
                    return Err(stopped(Stop::Cancelled, self.time_limit));
                }

                let permit = match self.permits.try_acquire() {
                    Ok(permit) => permit,
                    Err(_) => {
                        let waited = self
                            .permits
                            .acquire()
                            .await
                            .map_err(|_| ApiFailure::new(api::ApiErrorCode::Internal, "유사 패턴 실행 자리를 얻지 못했습니다"))?;
                        if ticket.is_cancelled() {
                            return Err(stopped(Stop::Cancelled, self.time_limit));
                        }
                        if retries < MAX_EDITION_RETRIES && Instant::now() < deadline {
                            drop(waited);
                            let latest = load_edition().await?;
                            if ticket.is_cancelled() {
                                return Err(stopped(Stop::Cancelled, self.time_limit));
                            }
                            if latest.generation() != edition.generation() {
                                edition = latest;
                                retries += 1;
                                continue;
                            }
                            let reacquired = self
                                .permits
                                .acquire()
                                .await
                                .map_err(|_| ApiFailure::new(api::ApiErrorCode::Internal, "유사 패턴 실행 자리를 얻지 못했습니다"))?;
                            if ticket.is_cancelled() {
                                return Err(stopped(Stop::Cancelled, self.time_limit));
                            }
                            reacquired
                        } else {
                            waited
                        }
                    }
                };
                break (edition, index, permit);
            }
        };

        let key = (fp, edition.generation());
        if let Some(hit) = self.cache.get(&key) {
            return Ok(hit.to_response(true));
        }

        let flag = ticket.cancel_flag().clone();
        let outcome = tokio::task::spawn_blocking(move || {
            compute(&edition, &index, &parsed, &|| {
                if flag.load(Ordering::SeqCst) {
                    Some(Stop::Cancelled)
                } else if Instant::now() >= deadline {
                    Some(Stop::TimeLimit)
                } else {
                    None
                }
            })
        })
        .await
        .map_err(|e| ApiFailure::new(api::ApiErrorCode::Internal, format!("유사 패턴 검색 작업이 끝나지 못했습니다: {e}")))?;

        let result = Arc::new(outcome.map_err(|err| match err {
            ComputeError::Stopped(stop) => stopped(stop, self.time_limit),
            ComputeError::Api(failure) => failure,
        })?);
        self.cache.insert(key, result.clone());
        Ok(result.to_response(false))
    }

    #[cfg(test)]
    fn index_build_count(&self) -> usize {
        self.build_count.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    fn set_build_hook(&self, hook: Option<BuildHook>) {
        *crate::compute_gate::locked(&self.build_hook) = hook;
    }
}

fn stopped(stop: Stop, limit: Duration) -> ApiFailure {
    match stop {
        Stop::Cancelled => ApiFailure::new(api::ApiErrorCode::Conflict, "새 검색이 들어와 이전 검색을 멈췄습니다"),
        Stop::TimeLimit => ApiFailure::bad_request(format!("검색 시간 한도 {}초를 넘어 검색을 멈췄습니다. 기간이나 종목 범위를 줄이세요", limit.as_secs())),
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new().route("/api/patterns/similar", post(run_similar))
}

async fn run_similar(
    State(st): State<Arc<AppState>>,
    public: Option<Extension<PublicRoute>>,
    principal: Option<Extension<crate::public::Principal>>,
    body: Body,
) -> Result<Json<PatternSimilarResponse>, ApiFailure> {
    let request: PatternSimilarRequest = read_json(body, BODY_LIMIT, "유사 패턴 검색 본문").await?;
    let owner = resolve_owner(
        public,
        principal,
        request.session.as_deref(),
        "로그인한 뒤 유사 패턴을 검색할 수 있습니다",
    )?;
    let screener = st.screener.clone();
    Ok(Json(
        st.pattern
            .search_with(request, &owner, move || {
                let screener = screener.clone();
                async move { screener.current_edition().await }
            })
            .await?,
    ))
}
