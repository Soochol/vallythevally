#[path = "backtest_candidates.rs"]
pub mod candidates;
#[cfg(test)]
#[path = "backtest_examples.rs"]
mod examples;
#[path = "backtest_timing.rs"]
pub mod timing;
#[path = "backtest_verdict.rs"]
pub mod verdict;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use backtest::metrics::thinned;
use backtest::{BacktestError, Market, PriceBars, Strategy};
use domain::{KstDate, Period};
use script::graph::ParamId;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::api::{self, BarField};
use crate::backtest_benchmark::BacktestBenchmark;
pub use crate::backtest_trades::BacktestExitReason;
use crate::backtest_trades::{exit_reason, trade_columns, BacktestTradeColumns};
use backtest::metrics::hundredths;
use crate::clock::Clock;
use crate::compute_gate::{CancelOnDrop, LruCache, MAX_IDLE_LANES, OwnerLanes, Stop, locked, resolve_owner};
use crate::http::{ApiFailure, AppState};
use crate::screener::{IndicatorSources, Screener, custom_indicator_ids, operator_indicators};
use crate::strategies::LeftOutCondition;
use crate::screener::memory::{Edition, PeriodBars};
use crate::user_routes::read_json;

pub const BODY_LIMIT: usize = 2 * setup::JSON_LIMIT + 16 * 1024;
pub const CONCURRENT_RUNS: usize = 2;
pub const TIME_LIMIT: Duration = Duration::from_secs(10);
pub const CACHED_RESULTS: usize = 64;
pub const MAX_WAITING_RUNS: usize = 8;
pub const BUSY_RETRY_SECS: i64 = 5;
pub const RECENT_SIGNALS: usize = 2;
pub const TRADES_SHOWN: usize = 500;

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestRequest {
    pub source: String,
    #[serde(default)]
    pub params: Vec<BacktestParamValue>,
    #[serde(default)]
    #[ts(optional)]
    pub session: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestParamValue {
    pub id: u16,
    pub value: f64,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum BacktestResponse {
    Done { result: Arc<BacktestResult>, cached: bool, source: BacktestSource },
    Invalid { diagnostics: Vec<BacktestDiagnostic> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestSpan {
    pub line: u32,
    pub col: u32,
    pub end_line: u32,
    pub end_col: u32,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestParamSpec {
    pub id: u16,
    pub name: Option<String>,
    pub label: Option<String>,
    pub value: f64,
    pub low: f64,
    pub high: f64,
    pub step: Option<f64>,
    pub at: BacktestSpan,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestSource {
    pub params: Vec<BacktestParamSpec>,
    pub strategy: Option<BacktestSpan>,
    pub period: Option<BacktestSpan>,
}

fn span_of(span: script::Span) -> BacktestSpan {
    BacktestSpan { line: span.start.line, col: span.start.col, end_line: span.end.line, end_col: span.end.col }
}

fn source_of(program: &script::Program) -> BacktestSource {
    BacktestSource {
        params: program
            .params
            .iter()
            .map(|p| BacktestParamSpec { id: p.id.0, name: p.name.clone(), label: p.label.clone(), value: p.default, low: p.low, high: p.high, step: p.step, at: span_of(p.default_span) })
            .collect(),
        strategy: program.strategy_span.map(span_of),
        period: program.period_span.map(span_of),
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestDiagnostic {
    pub line: u32,
    pub col: u32,
    pub end_line: u32,
    pub end_col: u32,
    pub category: BacktestDiagnosticCategory,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BacktestDiagnosticCategory {
    Blocked,
    OutsideSubset,
    Syntax,
    Invalid,
    Limit,
    NotYet,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestResult {
    #[ts(type = "number")]
    pub generation: u64,
    pub name: String,
    pub period: String,
    pub first_day: Option<String>,
    pub last_day: Option<String>,
    pub stocks: u32,
    pub survivors_only: bool,
    pub delisted: u32,
    pub badges: Vec<BacktestBadge>,
    pub params: Vec<f64>,
    pub metrics: BacktestMetrics,
    pub equity: Vec<BacktestEquityPoint>,
    pub ghost: Vec<BacktestEquityPoint>,
    pub monthly: Vec<BacktestMonth>,
    pub trades: Vec<BacktestTrade>,
    pub trade_count: u32,
    pub elapsed_ms: u32,
    pub benchmark: Option<BacktestBenchmark>,
    pub columns: BacktestTradeColumns,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BacktestBadgeKind {
    Approximate,
    Range,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestBadge {
    pub kind: BacktestBadgeKind,
    pub series: String,
    pub message: String,
}

fn badges_of(edition: &Edition, used: &std::collections::BTreeSet<script::builtins::SeriesField>, tick: bool) -> Vec<BacktestBadge> {
    use script::builtins::SeriesField;
    let mut badges = Vec::new();
    for &field in used {
        let series = field.name().to_string();
        let index_code = match field {
            SeriesField::Kospi => Some("001"),
            SeriesField::Kosdaq => Some("101"),
            _ => None,
        };
        if let Some(code) = index_code.filter(|code| !edition.has_index(code)) {
            badges.push(BacktestBadge { kind: BacktestBadgeKind::Missing, series, message: format!("`{}` 지수 일봉({code})이 아직 저장소에 없어 비어 있습니다. 조건검색 업데이트가 받아 옵니다.", field.name()) });
        } else if field.is_approximate() {
            badges.push(BacktestBadge { kind: BacktestBadgeKind::Approximate, series, message: "`market_cap`은 오늘 상장주식수에 그날 종가를 곱한 근사값입니다. 과거 증자·감자·분할은 반영하지 않습니다.".into() });
        } else if field.is_collected() {
            let message = match edition.micro_since() {
                Some(since) => format!("`{}`{} 자료가 시작된 {since}부터 있어 실행 범위를 그날부터로 줄였습니다.", field.name(), josa::particle(field.name(), "은", "는")),
                None => format!("`{}` 자료가 아직 없어 비어 있습니다.", field.name()),
            };
            let kind = if edition.micro_since().is_some() { BacktestBadgeKind::Range } else { BacktestBadgeKind::Missing };
            badges.push(BacktestBadge { kind, series, message });
        }
    }
    if tick {
        badges.push(BacktestBadge { kind: BacktestBadgeKind::Approximate, series: "tick".into(), message: "호가단위는 수정주가에 적용한 근사값입니다. 과거 분할·증자 전 실제 가격대의 호가단위와 다를 수 있습니다.".into() });
    }
    badges
}

pub(crate) fn narrowed_rules(edition: &Edition, rules: &backtest::Rules, used: &std::collections::BTreeSet<script::builtins::SeriesField>) -> Option<backtest::Rules> {
    let since = date_of(edition.micro_since().filter(|_| used.iter().any(|f| f.is_collected()))?);
    let mut narrowed = rules.clone();
    narrowed.start = Some(narrowed.start.map_or(since, |start| start.max(since)));
    Some(narrowed)
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestMetrics {
    pub start_equity: f64,
    pub end_equity: f64,
    pub total_return: f64,
    pub cagr: Option<f64>,
    pub max_drawdown: f64,
    pub sharpe: Option<f64>,
    pub sortino: Option<f64>,
    pub trades: u32,
    pub open_trades: u32,
    pub win_rate: Option<f64>,
    pub payoff_ratio: Option<f64>,
    pub profit_factor: Option<f64>,
    pub average_bars_held: Option<f64>,
    pub calmar: Option<f64>,
    pub volatility: Option<f64>,
    pub exposure: Option<f64>,
    pub turnover: Option<f64>,
    pub positions: u32,
    pub position_win_rate: Option<f64>,
    pub expectancy: Option<f64>,
    pub average_return: Option<f64>,
    pub sqn: Option<f64>,
    pub average_win: Option<f64>,
    pub average_loss: Option<f64>,
    pub best_trade: Option<f64>,
    pub worst_trade: Option<f64>,
    pub max_consecutive_losses: u32,
    pub longest_drawdown_bars: u32,
    pub recovery_bars: Option<u32>,
    pub monthly_win_rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestEquityPoint {
    pub date: String,
    pub equity: f64,
    pub drawdown: f64,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestMonth {
    pub year: u32,
    pub month: u32,
    pub value: f64,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestTrade {
    pub code: String,
    pub name: String,
    pub entry_date: String,
    pub entry_price: f64,
    #[ts(type = "number")]
    pub quantity: u64,
    pub exit_date: Option<String>,
    pub exit_price: Option<f64>,
    pub profit: Option<f64>,
    pub return_pct: Option<f64>,
    pub reason: Option<BacktestExitReason>,
    pub label: Option<String>,
    pub bars_held: u32,
    pub mfe_pct: f64,
    pub mae_pct: f64,
}

type Key = ([u8; 32], u64);

pub(crate) struct CachedRun {
    pub(crate) simulation: backtest::Simulation,
    pub(crate) signals: Vec<(usize, backtest::Signals)>,
}

pub struct BacktestService {
    pub(crate) permits: Arc<tokio::sync::Semaphore>,
    slots: usize,
    cache: LruCache<Key, Arc<BacktestResult>>,
    recent: LruCache<Key, Arc<CachedRun>>,
    verdicts: LruCache<Key, Arc<verdict::BacktestVerdict>>,
    candidates: LruCache<Key, Arc<candidates::BacktestCandidates>>,
    timings: LruCache<Key, Arc<timing::BacktestTiming>>,
    lanes: OwnerLanes,
    pub(crate) sweeps: Mutex<HashMap<String, Arc<AtomicBool>>>,
    time_limit: Duration,
    waiting: AtomicUsize,
    max_waiting: usize,
    clock: Clock,
}

struct Waiting<'a>(&'a AtomicUsize);

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub(crate) struct QueuedSweep {
    service: Arc<BacktestService>,
    counted_as_waiting: bool,
    granted: Option<tokio::sync::OwnedSemaphorePermit>,
}

impl Drop for QueuedSweep {
    fn drop(&mut self) {
        if self.counted_as_waiting {
            self.service.waiting.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

impl Default for BacktestService {
    fn default() -> Self {
        BacktestService::new(CONCURRENT_RUNS, TIME_LIMIT)
    }
}

impl BacktestService {
    pub fn new(concurrent: usize, time_limit: Duration) -> Self {
        BacktestService {
            permits: Arc::new(tokio::sync::Semaphore::new(concurrent.max(1))),
            slots: concurrent.max(1),
            cache: LruCache::new(CACHED_RESULTS),
            recent: LruCache::new(RECENT_SIGNALS),
            verdicts: LruCache::new(CACHED_RESULTS),
            candidates: LruCache::new(CACHED_RESULTS),
            timings: LruCache::new(CACHED_RESULTS),
            lanes: OwnerLanes::new(MAX_IDLE_LANES),
            sweeps: Mutex::new(HashMap::new()),
            time_limit,
            waiting: AtomicUsize::new(0),
            max_waiting: MAX_WAITING_RUNS,
            clock: Clock::system(),
        }
    }

    pub fn with_queue_limit(mut self, max_waiting: usize) -> Self {
        self.max_waiting = max_waiting;
        self
    }

    pub fn with_clock(mut self, clock: Clock) -> Self {
        self.clock = clock;
        self
    }

    #[doc(hidden)]
    pub async fn occupy(&self) -> tokio::sync::SemaphorePermit<'_> {
        self.permits.acquire().await.expect("백테스트 실행 자리는 닫히지 않는다")
    }

    pub fn waiting_count(&self) -> usize {
        self.waiting.load(Ordering::SeqCst)
    }

    pub fn running_count(&self) -> usize {
        self.slots.saturating_sub(self.permits.available_permits())
    }

    pub(crate) fn queue_sweep(self: &Arc<Self>, label: &str) -> Result<QueuedSweep, ApiFailure> {
        if let Ok(permit) = self.permits.clone().try_acquire_owned() {
            return Ok(QueuedSweep { service: self.clone(), counted_as_waiting: false, granted: Some(permit) });
        }
        self.waiting
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |waiting| (waiting < self.max_waiting).then_some(waiting + 1))
            .map_err(|_| ApiFailure::busy(format!("{label} 대기열이 가득 찼습니다. 잠시 뒤 다시 실행하세요"), self.clock.now().plus_secs(BUSY_RETRY_SECS)))?;
        Ok(QueuedSweep { service: self.clone(), counted_as_waiting: true, granted: None })
    }

    async fn permit(&self, label: &'static str) -> Result<tokio::sync::SemaphorePermit<'_>, ApiFailure> {
        if let Ok(permit) = self.permits.try_acquire() {
            return Ok(permit);
        }
        self.waiting
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |waiting| (waiting < self.max_waiting).then_some(waiting + 1))
            .map_err(|_| ApiFailure::busy(format!("{label} 대기열이 가득 찼습니다. 잠시 뒤 다시 실행하세요"), self.clock.now().plus_secs(BUSY_RETRY_SECS)))?;
        let _waiting = Waiting(&self.waiting);
        self.permits.acquire().await.map_err(|_| ApiFailure::new(api::ApiErrorCode::Internal, format!("{label} 실행 자리를 얻지 못했습니다")))
    }

    pub(crate) async fn permit_counted(&self, mut queued: Option<QueuedSweep>) -> Option<tokio::sync::OwnedSemaphorePermit> {
        if let Some(permit) = queued.as_mut().and_then(|queued| queued.granted.take()) {
            return Some(permit);
        }
        if let Ok(permit) = self.permits.clone().try_acquire_owned() {
            return Some(permit);
        }
        let _own = queued.is_none().then(|| {
            self.waiting.fetch_add(1, Ordering::SeqCst);
            Waiting(&self.waiting)
        });
        let _queued = queued;
        self.permits.clone().acquire_owned().await.ok()
    }

    pub async fn trace(&self, edition: Arc<Edition>, strategy: Strategy, code: String) -> Result<BacktestTrace, ApiFailure> {
        let _permit = self.permit("타점").await?;
        let deadline = Instant::now() + self.time_limit;
        let cancel = CancelOnDrop(Arc::new(AtomicBool::new(false)));
        let flag = cancel.0.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            let should_stop = || if flag.load(Ordering::SeqCst) { Some(Stop::Cancelled) } else if Instant::now() >= deadline { Some(Stop::TimeLimit) } else { None };
            trace(&edition, &strategy, &code, &should_stop)
        })
        .await
        .map_err(|e| ApiFailure::new(api::ApiErrorCode::Internal, format!("타점 계산이 끝나지 못했습니다: {e}")))?;
        outcome.map_err(|failure| match failure {
            TraceFailure::Api(failure) => failure,
            TraceFailure::Stopped(stop) => stopped(stop, self.time_limit),
        })
    }

    pub fn cached_count(&self) -> usize {
        self.cache.len()
    }

    #[cfg(test)]
    pub(crate) fn recent_count(&self) -> usize {
        self.recent.len()
    }

    #[cfg(test)]
    pub(crate) fn lane(&self, owner: &str) -> Arc<crate::compute_gate::Lane> {
        self.lanes.lane(owner)
    }

    async fn run_cached<V, F>(&self, cache: &LruCache<Key, Arc<V>>, job: CachedJob<'_>, compute: F) -> Result<(Arc<V>, bool), ApiFailure>
    where
        V: Send + Sync + 'static,
        F: FnOnce(Option<Arc<CachedRun>>, &(dyn Fn() -> Option<Stop> + Sync)) -> Result<(V, Option<CachedRun>), ApiFailure> + Send + 'static,
    {
        let lane_key = format!("{}:{}", job.owner, job.kind);
        if let Some(cached) = cache.get(&job.key) {
            if job.cancel_on_hit {
                self.lanes.cancel_if_present(&lane_key);
            }
            return Ok((cached, true));
        }
        let ticket = self.lanes.enter(&lane_key);
        let _turn = ticket.wait_turn().await;
        if ticket.is_cancelled() {
            return Err(stopped(Stop::Cancelled, self.time_limit));
        }
        if let Some(cached) = cache.get(&job.key) {
            return Ok((cached, true));
        }
        let _permit = self.permit(job.label).await?;
        if ticket.is_cancelled() {
            return Err(stopped(Stop::Cancelled, self.time_limit));
        }
        let deadline = Instant::now() + self.time_limit;
        let flag = ticket.cancel_flag().clone();
        let recent = self.recent.get(&job.key);
        let outcome = tokio::task::spawn_blocking(move || {
            let should_stop = || if flag.load(Ordering::SeqCst) { Some(Stop::Cancelled) } else if Instant::now() >= deadline { Some(Stop::TimeLimit) } else { None };
            compute(recent, &should_stop)
        })
        .await
        .map_err(|e| ApiFailure::new(api::ApiErrorCode::Internal, format!("{} 작업이 끝나지 못했습니다: {e}", job.label)))?;
        let (value, fresh_run) = outcome?;
        if let Some(run) = fresh_run {
            self.recent.insert(job.key, Arc::new(run));
        }
        let value = Arc::new(value);
        cache.insert(job.key, value.clone());
        Ok((value, false))
    }

    pub async fn run(&self, edition: Arc<Edition>, request: BacktestRequest, owner: &str) -> Result<BacktestResponse, ApiFailure> {
        let program = match script::compile(&request.source) {
            Ok(program) => program,
            Err(diagnostics) => return Ok(BacktestResponse::Invalid { diagnostics: diagnostics.iter().map(diagnostic).collect() }),
        };
        let source = source_of(&program);
        let (strategy, key) = prepare_strategy(program, &request.params, &edition)?;
        let limit = self.time_limit;
        let (result, cached) = self
            .run_cached(&self.cache, CachedJob { key, owner, cancel_on_hit: true, kind: "run", label: "백테스트" }, move |_, stop| {
                compute_with_cache(&edition, &strategy, stop).map(|(r, c)| (r, Some(c))).map_err(|stop| stopped(stop, limit))
            })
            .await?;
        Ok(BacktestResponse::Done { result, cached, source })
    }

    pub async fn verdict(&self, edition: Arc<Edition>, request: BacktestRequest, owner: &str) -> Result<Arc<verdict::BacktestVerdict>, ApiFailure> {
        let program = compile_program(&request.source)?;
        let (strategy, key) = prepare_strategy(program, &request.params, &edition)?;
        let limit = self.time_limit;
        let (result, _) = self
            .run_cached(&self.verdicts, CachedJob { key, owner, cancel_on_hit: false, kind: "verdict", label: "백테스트 판정" }, move |recent, stop| {
                verdict::compute(&edition, &strategy, recent.as_deref(), stop).map_err(|err| match err {
                    verdict::VerdictError::Stopped(stop) => stopped(stop, limit),
                    verdict::VerdictError::Unsplittable => ApiFailure::bad_request("표본 안·밖 구간을 나눌 수 없습니다. `holdout(...)` 기준일이나 기간을 확인하세요"),
                })
            })
            .await?;
        Ok(result)
    }

    pub async fn candidates(&self, edition: Arc<Edition>, request: BacktestRequest, owner: &str) -> Result<Arc<candidates::BacktestCandidates>, ApiFailure> {
        let program = compile_program(&request.source)?;
        let (strategy, key) = prepare_strategy(program, &request.params, &edition)?;
        let limit = self.time_limit;
        let (result, _) = self
            .run_cached(&self.candidates, CachedJob { key, owner, cancel_on_hit: false, kind: "candidates", label: "오늘 후보" }, move |recent, stop| {
                candidates::compute(&edition, &strategy, recent.as_deref(), stop).map(|c| (c, None)).map_err(|stop| stopped(stop, limit))
            })
            .await?;
        Ok(result)
    }

    pub async fn timing(&self, edition: Arc<Edition>, request: BacktestRequest, owner: &str) -> Result<Arc<timing::BacktestTiming>, ApiFailure> {
        let program = compile_program(&request.source)?;
        let (strategy, key) = prepare_strategy(program, &request.params, &edition)?;
        let limit = self.time_limit;
        let (result, _) = self
            .run_cached(&self.timings, CachedJob { key, owner, cancel_on_hit: false, kind: "timing", label: "사고파는 때" }, move |recent, stop| {
                timing::compute(&edition, &strategy, recent.as_deref(), stop).map_err(|stop| stopped(stop, limit))
            })
            .await?;
        Ok(result)
    }
}

struct CachedJob<'a> {
    key: Key,
    owner: &'a str,
    cancel_on_hit: bool,
    kind: &'static str,
    label: &'static str,
}

pub(crate) fn compile_program(source: &str) -> Result<script::Program, ApiFailure> {
    script::compile(source).map_err(|d| ApiFailure::bad_request(d.first().map_or_else(|| "코드에 오류가 있습니다".to_string(), |d| d.to_string())))
}

fn prepare_strategy(program: script::Program, params: &[BacktestParamValue], edition: &Edition) -> Result<(Strategy, Key), ApiFailure> {
    let overrides: Vec<(ParamId, f64)> = params.iter().map(|p| (ParamId(p.id), p.value)).collect();
    let strategy = Strategy::with_params(program, &overrides).map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    refuse_minute(&strategy)?;
    let key = (fingerprint(&strategy), edition.generation());
    Ok((strategy, key))
}

fn stopped(stop: Stop, limit: Duration) -> ApiFailure {
    match stop {
        Stop::Cancelled => ApiFailure::new(api::ApiErrorCode::Conflict, "새 실행이 들어와 이 실행을 멈췄습니다"),
        Stop::TimeLimit => ApiFailure::bad_request(format!("실행 시간 한도 {}초를 넘어 이 실행을 멈췄습니다. 종목 범위나 기간을 줄이세요", limit.as_secs())),
    }
}

fn fingerprint(strategy: &Strategy) -> [u8; 32] {
    Sha256::digest(strategy.canonical().as_bytes()).into()
}

pub(crate) fn diagnostic(d: &script::diagnostic::Diagnostic) -> BacktestDiagnostic {
    use script::Category as C;
    let category = match d.category {
        C::Blocked(_) => BacktestDiagnosticCategory::Blocked,
        C::OutsideSubset => BacktestDiagnosticCategory::OutsideSubset,
        C::Syntax => BacktestDiagnosticCategory::Syntax,
        C::Invalid => BacktestDiagnosticCategory::Invalid,
        C::Limit => BacktestDiagnosticCategory::Limit,
        C::NotYet => BacktestDiagnosticCategory::NotYet,
    };
    BacktestDiagnostic { line: d.span.start.line, col: d.span.start.col, end_line: d.span.end.line, end_col: d.span.end.col, category, message: d.message.clone() }
}

pub(crate) fn domain_period(period: script::program::Period) -> Option<Period> {
    Some(match period {
        script::program::Period::Day => Period::Day,
        script::program::Period::Week => Period::Week,
        script::program::Period::Month => Period::Month,
        script::program::Period::Quarter => Period::Quarter,
        script::program::Period::Year => Period::Year,
        _ => return None,
    })
}

pub(crate) fn refuse_minute(strategy: &Strategy) -> Result<(), ApiFailure> {
    let period = strategy.rules().period;
    if period.is_minute() {
        return Err(ApiFailure::bad_request(format!("분봉 전략(\"{}\")은 서버가 아니라 브라우저 실행기에서 돕니다. 분봉 받기로 종목을 골라 실행하세요.", period.code())));
    }
    Ok(())
}

pub(crate) fn date_of(day: KstDate) -> backtest::Date {
    backtest::Date::from_ymd(day.year() as u32, u32::from(day.month()), u32::from(day.day())).expect("거래일은 올바른 날짜다")
}

pub(crate) struct EditionBars<'e> {
    pub(crate) code: &'e str,
    pub(crate) days: &'e [u32],
    pub(crate) bars: &'e PeriodBars,
    pub(crate) start: usize,
    pub(crate) taxed: bool,
    pub(crate) board: backtest::Board,
}

fn price(bars: &PeriodBars, field: BarField, at: usize) -> f64 {
    bars.column(field).at(at) as f64 / 100.0
}

impl PriceBars for EditionBars<'_> {
    fn code(&self) -> &str {
        self.code
    }

    fn days(&self) -> &[u32] {
        self.days
    }

    fn open(&self, i: usize) -> f64 {
        price(self.bars, BarField::Open, self.start + i)
    }

    fn high(&self, i: usize) -> f64 {
        price(self.bars, BarField::High, self.start + i)
    }

    fn low(&self, i: usize) -> f64 {
        price(self.bars, BarField::Low, self.start + i)
    }

    fn close(&self, i: usize) -> f64 {
        price(self.bars, BarField::Close, self.start + i)
    }

    fn volume(&self, i: usize) -> f64 {
        self.bars.column(BarField::Volume).at(self.start + i) as f64
    }

    fn sale_taxed(&self) -> bool {
        self.taxed
    }

    fn board(&self) -> backtest::Board {
        self.board
    }
}

pub(crate) struct Columns {
    pub(crate) open: Vec<f64>,
    pub(crate) high: Vec<f64>,
    pub(crate) low: Vec<f64>,
    pub(crate) close: Vec<f64>,
    pub(crate) volume: Vec<f64>,
    pub(crate) value: Vec<f64>,
}

pub(crate) fn columns(bars: &PeriodBars, range: std::ops::Range<usize>) -> Columns {
    let price = |field: BarField| range.clone().map(|at| self::price(bars, field, at)).collect::<Vec<f64>>();
    let take = |field: BarField, scale: f64| range.clone().map(|at| bars.column(field).at(at) as f64 * scale).collect::<Vec<f64>>();
    Columns { open: price(BarField::Open), high: price(BarField::High), low: price(BarField::Low), close: price(BarField::Close), volume: take(BarField::Volume, 1.0), value: take(BarField::TradedValue, 1_000_000.0) }
}

pub fn compute(edition: &Edition, strategy: &Strategy, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<BacktestResult, Stop> {
    Ok(compute_with_cache(edition, strategy, should_stop)?.0)
}

fn compute_with_cache(edition: &Edition, strategy: &Strategy, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<(BacktestResult, CachedRun), Stop> {
    let started = Instant::now();
    let series_used = strategy.program().series_used();
    let narrowed = narrowed_rules(edition, strategy.rules(), &series_used);
    let rules = narrowed.as_ref().unwrap_or(strategy.rules());
    let Some(prepared) = crate::backtest_input::prepare(edition, strategy) else { return Err(Stop::Cancelled) };
    let names: HashMap<&str, &str> = edition.stock_names().collect();
    let kept = crate::backtest_input::compute_signals(&prepared, strategy, should_stop)?;
    let (bars, codes, calendar) = (prepared.bars, &prepared.codes, &prepared.calendar);
    let used: Vec<usize> = kept.iter().map(|(s, _)| *s).collect();
    let mut markets: Vec<Market<EditionBars, &backtest::Signals>> = kept
        .iter()
        .map(|(s, sig)| {
            let range = bars.range(*s);
            Market { bars: EditionBars { code: &codes[*s], days: bars.cells(range.clone()), bars, start: range.start, taxed: prepared.sale_taxed[*s], board: prepared.boards[*s] }, signals: sig }
        })
        .collect();
    let stock_count = markets.len() as u32;
    let stop_reason = Mutex::new(None);
    let report = backtest::simulate_with_ghost_in_place(rules, calendar, &mut markets, &|| match should_stop() {
        Some(stop) => {
            *locked(&stop_reason) = Some(stop);
            true
        }
        None => false,
    });
    let (report, ghost) = match report {
        Ok(pair) => pair,
        Err(BacktestError::Stopped) => return Err(locked(&stop_reason).unwrap_or(Stop::Cancelled)),
        Err(_) => return Err(Stop::Cancelled),
    };
    let picked = thinned(&report.simulation.dates, &report.drawdown);
    let ghost_points = points_at(&picked, &ghost.dates, &ghost.equity, None);
    let closes = crate::backtest_benchmark::index_closes_of(&prepared, rules, &report.simulation);
    let benchmark = crate::backtest_benchmark::benchmark_of(rules, &report.simulation, &picked, &closes);
    let regimes = crate::backtest_benchmark::regimes_of(&prepared, rules, &report.simulation);
    let simulation = report.simulation.clone();
    let mut result = result_of(edition.generation(), strategy, report, Curves { picked, ghost: ghost_points, benchmark, regimes }, stock_count, &names, started.elapsed());
    result.delisted = edition.delisted_count(&used);
    result.badges = badges_of(edition, &series_used, rules.fills.tick);
    Ok((result, CachedRun { simulation, signals: kept }))
}

struct Curves {
    picked: Vec<usize>,
    ghost: Vec<BacktestEquityPoint>,
    benchmark: Option<BacktestBenchmark>,
    regimes: Vec<i8>,
}

fn result_of(generation: u64, strategy: &Strategy, report: backtest::Report, curves: Curves, stocks: u32, names: &HashMap<&str, &str>, elapsed: Duration) -> BacktestResult {
    let rules = strategy.rules();
    let simulation = &report.simulation;
    let m = &report.metrics;
    let trades = &simulation.trades;
    let shown: Vec<BacktestTrade> = trades
        .iter()
        .rev()
        .take(TRADES_SHOWN)
        .map(|t| {
            let (reason, label) = t.reason.as_ref().map(exit_reason).map_or((None, None), |(reason, label)| (Some(reason), label));
            BacktestTrade {
                code: t.code.clone(),
                name: names.get(t.code.as_str()).map_or_else(String::new, |n| n.to_string()),
                entry_date: t.entry_date.to_string(),
                entry_price: t.entry_price,
                quantity: t.quantity,
                exit_date: t.exit_date.map(|d| d.to_string()),
                exit_price: t.exit_price,
                profit: t.is_closed().then(|| t.profit()),
                return_pct: t.is_closed().then(|| t.return_pct()),
                reason,
                label,
                bars_held: t.bars_held as u32,
                mfe_pct: hundredths(t.max_favorable * 100.0),
                mae_pct: hundredths(t.max_adverse * 100.0),
            }
        })
        .collect();
    BacktestResult {
        generation,
        name: rules.name.clone(),
        period: script::program::Period::code(rules.period).to_string(),
        first_day: simulation.dates.first().map(|d| d.to_string()),
        last_day: simulation.dates.last().map(|d| d.to_string()),
        stocks,
        survivors_only: true,
        delisted: 0,
        badges: Vec::new(),
        params: strategy.param_values(),
        metrics: metrics_of(m),
        equity: points_at(&curves.picked, &simulation.dates, &simulation.equity, Some(&report.drawdown)),
        ghost: curves.ghost,
        monthly: report.monthly.iter().map(|r| BacktestMonth { year: r.year, month: r.month, value: r.value }).collect(),
        trades: shown,
        trade_count: trades.len() as u32,
        elapsed_ms: elapsed.as_millis().min(u128::from(u32::MAX)) as u32,
        benchmark: curves.benchmark,
        columns: trade_columns(rules, simulation, &curves.regimes),
    }
}

pub(crate) fn metrics_of(m: &backtest::Metrics) -> BacktestMetrics {
    BacktestMetrics {
        start_equity: m.start_equity,
        end_equity: m.end_equity,
        total_return: m.total_return,
        cagr: m.cagr,
        max_drawdown: m.max_drawdown,
        sharpe: m.sharpe,
        sortino: m.sortino,
        trades: m.trades as u32,
        open_trades: m.open_trades as u32,
        win_rate: m.win_rate,
        payoff_ratio: m.payoff_ratio,
        profit_factor: m.profit_factor,
        average_bars_held: m.average_bars_held,
        calmar: m.calmar,
        volatility: m.volatility,
        exposure: m.exposure,
        turnover: m.turnover,
        positions: m.positions as u32,
        position_win_rate: m.position_win_rate,
        expectancy: m.expectancy,
        average_return: m.average_return,
        sqn: m.sqn,
        average_win: m.average_win,
        average_loss: m.average_loss,
        best_trade: m.best_trade,
        worst_trade: m.worst_trade,
        max_consecutive_losses: m.max_consecutive_losses as u32,
        longest_drawdown_bars: m.longest_drawdown_bars as u32,
        recovery_bars: m.recovery_bars.map(|b| b as u32),
        monthly_win_rate: m.monthly_win_rate,
    }
}

pub(crate) fn points_at(picked: &[usize], dates: &[backtest::Date], equity: &[f64], drawdown: Option<&[f64]>) -> Vec<BacktestEquityPoint> {
    picked.iter().map(|&i| BacktestEquityPoint { date: dates[i].to_string(), equity: equity[i], drawdown: drawdown.map_or(0.0, |d| d[i]) }).collect()
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestTraceRequest {
    pub source: String,
    #[serde(default)]
    pub params: Vec<BacktestParamValue>,
    pub code: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestTraceBar {
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestTracePlot {
    pub label: String,
    pub values: Vec<Option<f64>>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BacktestTrace {
    pub code: String,
    pub name: String,
    pub period: String,
    pub bars: Vec<BacktestTraceBar>,
    pub plots: Vec<BacktestTracePlot>,
}

pub const TRACE_BARS: usize = 5_000;

pub enum TraceFailure {
    Api(ApiFailure),
    Stopped(Stop),
}

impl From<ApiFailure> for TraceFailure {
    fn from(failure: ApiFailure) -> Self {
        TraceFailure::Api(failure)
    }
}

impl From<Stop> for TraceFailure {
    fn from(stop: Stop) -> Self {
        TraceFailure::Stopped(stop)
    }
}

pub fn trace(edition: &Edition, strategy: &Strategy, code: &str, should_stop: &(dyn Fn() -> Option<Stop> + Sync)) -> Result<BacktestTrace, TraceFailure> {
    refuse_minute(strategy)?;
    let rules = strategy.rules();
    let Some(period) = domain_period(rules.period) else { return Err(ApiFailure::bad_request("이 주기는 서버에서 돌리지 않습니다").into()) };
    let stock_code = domain::StockCode::parse(code).map_err(|_| ApiFailure::bad_request(format!("종목코드 형식이 아닙니다: {code}")))?;
    let Some(position) = edition.stock_position(&stock_code) else { return Err(ApiFailure::new(api::ApiErrorCode::NotFound, format!("메모리 판에 없는 종목입니다: {code}")).into()) };
    let Some(prepared) = crate::backtest_input::prepare(edition, strategy) else { return Err(ApiFailure::bad_request("이 주기는 서버에서 돌리지 않습니다").into()) };
    let bars = prepared.bars;
    let range = bars.range(position);
    let data = prepared.data(position);
    let columns = &data.columns;
    let days = bars.cells(range);
    let calendar: Vec<backtest::Date> = edition.cell_last_days(period).into_iter().map(date_of).collect();
    let program = strategy.program();
    let plan = script::plan::Plan::new(program);
    let internal = |e: script::exec::ExecError| ApiFailure::new(api::ApiErrorCode::Internal, e.to_string());
    let mut script_bars = script::exec::Bars::new(&columns.open, &columns.high, &columns.low, &columns.close, &columns.volume, &columns.value).map_err(internal)?;
    if let Some(market) = prepared.stock(position, &data).market {
        script_bars = script_bars.with_market(market).map_err(internal)?;
    }
    let mut evaluation = script::exec::Evaluation::new(&program.graph, &program.params, &plan, script_bars);
    let frames = data.frames();
    for frame in &frames {
        let mut frame_bars = script::exec::Bars::new(frame.open, frame.high, frame.low, frame.close, frame.volume, frame.value).map_err(internal)?;
        if let Some(market) = frame.market {
            frame_bars = frame_bars.with_market(market).map_err(internal)?;
        }
        evaluation.add_frame(frame.period, frame_bars, frame.visible).map_err(internal)?;
    }
    for (id, value) in strategy.param_values().into_iter().enumerate() {
        evaluation.set_param(ParamId(id as u16), value).map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    }
    if strategy.has_cross() {
        let provided = crate::backtest_input::cross_columns(&prepared, strategy, should_stop)?;
        let own = prepared.stocks.iter().position(|&s| s == position);
        for (k, node) in strategy.cross_nodes().iter().enumerate() {
            let column = match (own, node.kind) {
                (Some(i), _) => provided[i][k].clone(),
                (None, script::plan::CrossKind::Top { .. }) => script::exec::Column::Condition(vec![false; days.len()]),
                (None, script::plan::CrossKind::Pct) => script::exec::Column::Series(vec![f64::NAN; days.len()]),
            };
            evaluation.provide(node.id, column);
        }
    }
    if let Some(stop) = should_stop() {
        return Err(stop.into());
    }
    evaluation.run().map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    let inside = |i: usize| {
        let date = calendar[days[i] as usize];
        rules.start.is_none_or(|s| date >= s) && rules.end.is_none_or(|e| date <= e)
    };
    let mut kept: Vec<usize> = (0..days.len()).filter(|&i| inside(i)).collect();
    if kept.len() > TRACE_BARS {
        kept.drain(..kept.len() - TRACE_BARS);
    }
    let plots = program
        .actions
        .iter()
        .filter_map(|a| match &a.action {
            script::program::Action::Plot { value, label } => Some((*value, label.clone())),
            _ => None,
        })
        .map(|(id, label)| {
            let values = match evaluation.column(id) {
                Some(script::exec::Column::Series(v)) => kept.iter().map(|&i| v[i]).collect(),
                Some(script::exec::Column::Number(n)) => vec![*n; kept.len()],
                _ => vec![f64::NAN; kept.len()],
            };
            BacktestTracePlot { label, values: values.into_iter().map(|v: f64| v.is_finite().then_some(v)).collect() }
        })
        .collect();
    let name = edition.stock_names().find(|(c, _)| *c == code).map_or_else(String::new, |(_, n)| n.to_string());
    Ok(BacktestTrace {
        code: code.to_string(),
        name,
        period: script::program::Period::code(rules.period).to_string(),
        bars: kept.iter().map(|&i| BacktestTraceBar { date: calendar[days[i] as usize].to_string(), open: columns.open[i], high: columns.high[i], low: columns.low[i], close: columns.close[i] }).collect(),
        plots,
    })
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[ts(export)]
pub enum BacktestFromScreen {
    Converted { source: String, fingerprint: String, left_out: Vec<LeftOutCondition> },
    Nothing { left_out: Vec<LeftOutCondition> },
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/backtest/run", post(run))
        .route("/api/backtest/verdict", post(run_verdict))
        .route("/api/backtest/candidates", post(run_candidates))
        .route("/api/backtest/timing", post(run_timing))
        .route("/api/backtest/trace", post(run_trace))
        .route("/api/backtest/from-screen", post(operator_from_screen))
        .route("/api/backtest/sweep", post(crate::backtest_sweep::sweep))
        .route("/api/backtest/vi", axum::routing::get(crate::backtest_vi::vi))
}

pub async fn verdict_from(screener: &Screener, service: &BacktestService, body: Body, owner_of: impl FnOnce(Option<&str>) -> Result<String, ApiFailure>) -> Result<Json<verdict::BacktestVerdict>, ApiFailure> {
    let request: BacktestRequest = read_json(body, BODY_LIMIT, "백테스트 판정 본문").await?;
    let owner = owner_of(request.session.as_deref())?;
    let _ = compile_program(&request.source)?;
    let edition = screener.current_edition().await?;
    Ok(Json((*service.verdict(edition, request, &owner).await?).clone()))
}

pub async fn candidates_from(screener: &Screener, service: &BacktestService, body: Body, owner_of: impl FnOnce(Option<&str>) -> Result<String, ApiFailure>) -> Result<Json<candidates::BacktestCandidates>, ApiFailure> {
    let request: BacktestRequest = read_json(body, BODY_LIMIT, "백테스트 후보 본문").await?;
    let owner = owner_of(request.session.as_deref())?;
    let _ = compile_program(&request.source)?;
    let edition = screener.current_edition().await?;
    Ok(Json((*service.candidates(edition, request, &owner).await?).clone()))
}

pub async fn timing_from(screener: &Screener, service: &BacktestService, body: Body, owner_of: impl FnOnce(Option<&str>) -> Result<String, ApiFailure>) -> Result<Json<timing::BacktestTiming>, ApiFailure> {
    let request: BacktestRequest = read_json(body, BODY_LIMIT, "백테스트 사고파는 때 본문").await?;
    let owner = owner_of(request.session.as_deref())?;
    let _ = compile_program(&request.source)?;
    let edition = screener.current_edition().await?;
    Ok(Json((*service.timing(edition, request, &owner).await?).clone()))
}

pub async fn screen_body(body: Body) -> Result<api::Screen, ApiFailure> {
    read_json(body, setup::JSON_LIMIT, "조건식 본문").await
}

pub async fn from_screen(screen: api::Screen, sources: IndicatorSources) -> Result<Json<BacktestFromScreen>, ApiFailure> {
    let translated = tokio::task::spawn_blocking(move || {
        let converted = crate::screener::to_code::convert(&screen, &sources);
        let left_out = converted.left_out;
        match converted.source {
            Some(source) => BacktestFromScreen::Converted { source, fingerprint: crate::screener::to_code::fingerprint(&screen, &sources), left_out },
            None => BacktestFromScreen::Nothing { left_out },
        }
    });
    translated.await.map(Json).map_err(|e| ApiFailure::new(api::ApiErrorCode::Internal, format!("조건식을 전략 코드로 옮기지 못했습니다: {e}")))
}

async fn operator_from_screen(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<BacktestFromScreen>, ApiFailure> {
    let screen = screen_body(body).await?;
    let sources = operator_indicators(&st, custom_indicator_ids(&screen)?).await?;
    from_screen(screen, sources).await
}

pub async fn trace_from(screener: &Screener, service: &BacktestService, body: Body) -> Result<Json<BacktestTrace>, ApiFailure> {
    let request: BacktestTraceRequest = read_json(body, BODY_LIMIT, "백테스트 타점 본문").await?;
    let program = compile_program(&request.source)?;
    let overrides: Vec<(ParamId, f64)> = request.params.iter().map(|p| (ParamId(p.id), p.value)).collect();
    let strategy = Strategy::with_params(program, &overrides).map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    let edition = screener.current_edition().await?;
    let code = request.code;
    service.trace(edition, strategy, code).await.map(Json)
}

pub async fn run_from(screener: &Screener, service: &BacktestService, body: Body, owner_of: impl FnOnce(Option<&str>) -> Result<String, ApiFailure>) -> Result<Json<BacktestResponse>, ApiFailure> {
    let request: BacktestRequest = read_json(body, BODY_LIMIT, "백테스트 본문").await?;
    let owner = owner_of(request.session.as_deref())?;
    if let Err(diagnostics) = script::compile(&request.source) {
        return Ok(Json(BacktestResponse::Invalid { diagnostics: diagnostics.iter().map(diagnostic).collect() }));
    }
    let edition = screener.current_edition().await?;
    Ok(Json(service.run(edition, request, &owner).await?))
}

async fn run_verdict(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<verdict::BacktestVerdict>, ApiFailure> {
    verdict_from(&st.screener, &st.backtest, body, |session| Ok(resolve_owner(session))).await
}

async fn run_candidates(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<candidates::BacktestCandidates>, ApiFailure> {
    candidates_from(&st.screener, &st.backtest, body, |session| Ok(resolve_owner(session))).await
}

async fn run_timing(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<timing::BacktestTiming>, ApiFailure> {
    timing_from(&st.screener, &st.backtest, body, |session| Ok(resolve_owner(session))).await
}

async fn run_trace(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<BacktestTrace>, ApiFailure> {
    trace_from(&st.screener, &st.backtest, body).await
}

async fn run(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<BacktestResponse>, ApiFailure> {
    run_from(&st.screener, &st.backtest, body, |session| Ok(resolve_owner(session))).await
}

#[cfg(test)]
pub(crate) mod tests {
    use std::num::NonZeroU64;

    use domain::{Ohlcv, Price, StockCode, Volume, Weekday};

    use super::*;
    use backtest::metrics::EQUITY_POINTS;
    use crate::api::Market as Board;
    use crate::kiwoom::wire::{MillionWon, ScreenerListing};
    use crate::screener::store::{DayBar, Store, Write};

    pub(crate) fn open_days(from: KstDate, count: usize) -> Vec<KstDate> {
        std::iter::successors(Some(from), |d| Some(d.add_days(1))).filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun)).take(count).collect()
    }

    fn walk(seed: u64, days: &[KstDate]) -> Vec<DayBar> {
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut next = move |below: u64| {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) % below
        };
        let mut close = 500_000 + next(5_000_000);
        days.iter()
            .map(|&day| {
                let open = close;
                close = (close * (9_600 + next(801)) / 10_000).max(10_000);
                let high = open.max(close) * (10_000 + next(150)) / 10_000;
                let low = open.min(close) * (10_000 - next(150)) / 10_000;
                let centi = |v: u64| Price::from_centi(v).unwrap();
                let volume = 1_000 + next(1_000_000);
                DayBar { day, ohlcv: Ohlcv::try_new(centi(open), centi(high), centi(low), centi(close), Volume(volume)).unwrap(), traded: MillionWon(volume * close / 100_000_000 + 1) }
            })
            .collect()
    }

    pub(crate) fn market(stocks: usize, days: &[KstDate]) -> (tempfile::TempDir, Store) {
        market_of(&vec![days.len(); stocks], days)
    }

    pub(crate) fn market_of(history_bars: &[usize], days: &[KstDate]) -> (tempfile::TempDir, Store) {
        let bars: Vec<Vec<DayBar>> = history_bars.iter().enumerate().map(|(i, &count)| walk(i as u64 + 1, &days[days.len() - count..])).collect();
        market_from(bars, days)
    }

    fn market_from(bars: Vec<Vec<DayBar>>, days: &[KstDate]) -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_with_threads(&dir.path().join("screener.duckdb"), 1).unwrap();
        let codes: Vec<StockCode> = (0..bars.len()).map(|i| StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap()).collect();
        let listing: Vec<ScreenerListing> = codes.iter().enumerate().map(|(i, &code)| ScreenerListing { code, name: format!("가상{}", code.as_str()), listed_on: Some(bars[i][0].day), excludable_as: vec![], market: Board::Kospi, listed_shares: NonZeroU64::new(1_000_000) }).collect();
        store.replace_listing(&listing).unwrap();
        let writes: Vec<Write> = codes.iter().zip(bars).map(|(&code, bars)| Write::Extend { code, bars, reached_origin: true }).collect();
        store.write(&writes).unwrap();
        store.extend_calendar(days).unwrap();
        store.set_last_day(*days.last().unwrap()).unwrap();
        (dir, store)
    }

    fn edition(store: &Store) -> Arc<Edition> {
        Arc::new(Edition::load(store).unwrap())
    }

    const SOURCE: &str = "strategy(\"시험\", capital=100000000)\nbuy(when=cross_up(sma(close, 5), sma(close, 20)), rank=roc(close, 20), max_positions=5)\nsell(when=cross_down(sma(close, 5), sma(close, 20)))\nstop_loss(8)\n";

    fn request(source: &str) -> BacktestRequest {
        BacktestRequest { source: source.into(), params: vec![], session: None }
    }

    fn done(response: BacktestResponse) -> (Arc<BacktestResult>, bool) {
        match response {
            BacktestResponse::Done { result, cached, .. } => (result, cached),
            BacktestResponse::Invalid { diagnostics } => panic!("컴파일 오류: {diagnostics:?}"),
        }
    }

    pub(crate) fn write_micro(store: &Store, dir: &std::path::Path, rows: &[(KstDate, &str, i64, i64, i32)]) {
        let rows: Vec<_> = rows.iter().map(|&(day, symbol, whale, program, vi)| (day, symbol, Some(whale), Some(program), Some(vi))).collect();
        write_sparse_micro(store, dir, &rows);
    }

    pub(crate) type SparseMicroRow<'a> = (KstDate, &'a str, Option<i64>, Option<i64>, Option<i32>);

    pub(crate) fn write_sparse_micro(store: &Store, dir: &std::path::Path, rows: &[SparseMicroRow<'_>]) {
        let shared = dir.join("shared");
        let micro_dir = crate::shared_data::daily_micro_dir(&shared);
        std::fs::create_dir_all(&micro_dir).unwrap();
        let mut by_date: std::collections::BTreeMap<i32, Vec<String>> = std::collections::BTreeMap::new();
        for &(day, symbol, whale, program, vi) in rows {
            let date = day.year() * 10_000 + i32::from(day.month()) * 100 + i32::from(day.day());
            let [whale, program, vi] = [whale, program, vi.map(i64::from)].map(|value| value.map_or_else(|| "NULL".to_string(), |value| value.to_string()));
            by_date.entry(date).or_default().push(format!("({date}, '{symbol}', {whale}, {program}, 0, 0, 0, {vi}, 0)"));
        }
        for (date, values) in by_date {
            let conn = duckdb::Connection::open_in_memory().unwrap();
            let path = micro_dir.join(format!("{date}.parquet")).to_string_lossy().replace('\'', "''");
            conn.execute_batch(&format!(
                "CREATE TABLE tmp (date INTEGER, symbol VARCHAR, whale_net_won BIGINT, program_net_won BIGINT, program_share_bps INTEGER, foreign_est_net_qty BIGINT, spoof_cancel_rate_bps INTEGER, vi_count INTEGER, vwap_close_gap_bps INTEGER);
                 INSERT INTO tmp VALUES {};
                 COPY tmp TO '{path}' (FORMAT PARQUET);",
                values.join(", ")
            ))
            .unwrap();
        }
        store.ingest_daily_micro(&shared).unwrap();
    }

    fn strategy_of(source: &str) -> backtest::Strategy {
        backtest::Strategy::new(script::compile(source).unwrap_or_else(|e| panic!("{e:?}"))).unwrap()
    }

    #[test]
    fn trades_of_a_current_week_and_month_before_a_cut_stay_when_later_bars_are_cut_or_changed() {
        const STOCKS: u64 = 24;
        let days = open_days(KstDate::new(2023, 1, 2).unwrap(), 420);
        let strategy = strategy_of("strategy(\"시험\", capital=100000000)\nweek = tf(\"1W\", sma(close, 4), current=True)\nmonth = tf(\"1M\", close > open, current=True)\nbuy(when=cross_up(close, week) and month, rank=roc(close, 20), max_positions=5)\nsell(when=close < week)\nstop_loss(8)\n");
        let closed_before = |bars: Vec<Vec<DayBar>>, days: &[KstDate], cut: KstDate| {
            let (_dir, store) = market_from(bars, days);
            let (_, run) = compute_with_cache(&edition(&store), &strategy, &|| None).unwrap();
            let cut = date_of(cut);
            run.simulation.trades.iter().filter(|trade| trade.exit_date.is_some_and(|exit| exit < cut)).map(|trade| format!("{} {:?} {} {:?} {:?} {}", trade.code, trade.entry_date, trade.entry_price, trade.exit_date, trade.exit_price, trade.quantity)).collect::<Vec<_>>()
        };
        let whole: Vec<Vec<DayBar>> = (0..STOCKS).map(|i| walk(i + 1, &days)).collect();
        for cut in [130, 201, 252, 333] {
            let expected = closed_before(whole.clone(), &days, days[cut]);
            assert!(expected.len() > 5, "{cut}: 자르기 전에 끝난 거래가 있어야 대조가 의미 있다: {}", expected.len());
            let shortened: Vec<Vec<DayBar>> = whole.iter().map(|bars| bars[..=cut].to_vec()).collect();
            assert_eq!(closed_before(shortened, &days[..=cut], days[cut]), expected, "{cut}: 뒤 봉을 자름");
            let changed: Vec<Vec<DayBar>> = (0..STOCKS).map(|i| whole[i as usize][..=cut].iter().copied().chain(walk(i + 901, &days).into_iter().skip(cut + 1)).collect()).collect();
            assert_eq!(closed_before(changed, &days, days[cut]), expected, "{cut}: 뒤 봉을 바꿈");
        }
    }

    #[test]
    fn index_series_read_the_stored_close_of_each_bar_and_of_each_week() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 40);
        let (_dir, store) = market(2, &days);
        let kospi: Vec<(KstDate, u64)> = days.iter().enumerate().map(|(i, &d)| (d, 250_000 + i as u64 * 100)).collect();
        store.write_index_days("001", &kospi[..30]).unwrap();
        let edition = edition(&store);
        let strategy = strategy_of("plot(tf(\"1W\", kospi), \"주\")\nbuy(when=kospi > kosdaq)\n");
        let prepared = crate::backtest_input::prepare(&edition, &strategy).unwrap();
        let data = prepared.data(0);
        let market = prepared.stock(0, &data).market.expect("시장 계열을 쓰면 열을 만든다");
        let expected: Vec<f64> = (0..40).map(|i| if i < 30 { 2_500.0 + i as f64 } else { f64::NAN }).collect();
        assert_eq!(format!("{:?}", market.kospi), format!("{expected:?}"), "그날 지수 종가, 없는 날은 NaN");
        assert!(market.kosdaq.iter().all(|v| v.is_nan()));
        let frames = data.frames();
        let week = frames[0].market.unwrap();
        let week_last = edition.cell_last_days(domain::Period::Week);
        let cells = edition.period_bars(domain::Period::Week).unwrap().cells(edition.period_bars(domain::Period::Week).unwrap().range(0));
        for (k, &cell) in cells.iter().enumerate() {
            let at = days.iter().position(|d| *d == week_last[cell as usize]).unwrap();
            let after = (cell as usize).checked_sub(1).map(|p| week_last[p]);
            let latest = (0..=at).rev().take_while(|&i| after.is_none_or(|a| days[i] > a)).find(|&i| i < 30);
            let want = latest.map_or(f64::NAN, |i| 2_500.0 + i as f64);
            assert!(week.kospi[k] == want || (want.is_nan() && week.kospi[k].is_nan()), "주봉은 그 주 안에서 종가가 있는 마지막 날의 지수 종가");
        }
        assert!(cells.iter().enumerate().any(|(k, &c)| { let at = days.iter().position(|d| *d == week_last[c as usize]).unwrap(); at >= 30 && !week.kospi[k].is_nan() }), "마지막 날 종가가 빠진 주도 그 주 앞 날 종가를 쓴다");
        let plain = crate::backtest_input::prepare(&edition, &strategy_of("buy(when=close > open)\n")).unwrap();
        assert!(plain.stock(0, &plain.data(0)).market.is_none(), "시장 계열을 안 쓰면 열을 만들지 않는다");
    }

    #[test]
    fn market_cap_is_the_close_times_todays_shares_and_flows_sum_over_the_week() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 20);
        let (dir, store) = market(1, &days);
        write_micro(&store, dir.path(), &[(days[3], "300000", 10, 100, 1), (days[4], "300000", 20, 200, 0), (days[8], "300000", 5, -50, 2)]);
        let edition = edition(&store);
        let strategy = strategy_of("plot(tf(\"1W\", program_net), \"주\")\nbuy(when=market_cap > 0 and whale_net > 0 and vi_count >= 0)\n");
        let prepared = crate::backtest_input::prepare(&edition, &strategy).unwrap();
        let data = prepared.data(0);
        let market = prepared.stock(0, &data).market.unwrap();
        for (cap, close) in market.market_cap.iter().zip(&data.columns.close) {
            assert_eq!(*cap, close * 1_000_000.0);
        }
        assert_eq!((market.program_net[3], market.whale_net[4], market.vi_count[8]), (100.0, 20.0, 2.0));
        assert!(market.program_net[0].is_nan() && market.program_net[5].is_nan(), "자료 행이 없는 날은 NaN");
        let week = data.frames()[0].market.unwrap();
        let week_last = edition.cell_last_days(domain::Period::Week);
        let cells = edition.period_bars(domain::Period::Week).unwrap().cells(edition.period_bars(domain::Period::Week).unwrap().range(0));
        let week_of = |day: KstDate| cells.iter().position(|&c| week_last[c as usize] >= day).unwrap();
        assert_eq!(week.program_net[week_of(days[3])], 100.0, "1/2~1/5 주에는 1/5 한 행");
        assert_eq!(week_of(days[4]), week_of(days[8]));
        assert_eq!(week.program_net[week_of(days[8])], 150.0, "1/8~1/12 주는 200 + (-50)");
    }

    #[test]
    fn the_result_carries_the_chosen_index_as_a_benchmark_curve_from_its_first_stored_day() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 60);
        let (_dir, store) = market(3, &days);
        let kospi: Vec<(KstDate, u64)> = days.iter().enumerate().skip(5).map(|(i, &d)| (d, 250_000 + i as u64 * 1_000)).collect();
        store.write_index_days("001", &kospi).unwrap();
        let edition = edition(&store);
        let result = compute(&edition, &strategy_of("strategy(\"비교\", capital=1000000)\nbuy(when=close > open)\n"), &|| None).unwrap();
        let benchmark = result.benchmark.expect("코스피 종가가 있으면 벤치마크를 싣는다");
        assert_eq!((benchmark.index.as_str(), benchmark.name.as_str(), benchmark.from_day.as_str()), ("kospi", "코스피", days[5].to_string().as_str()));
        assert_eq!(benchmark.equity.len(), result.equity.len());
        assert_eq!(benchmark.equity[0].equity, 1_000_000.0);
        let last = 2_500.0 + 59.0 * 10.0;
        assert!((benchmark.total_return - (last / 2_550.0 - 1.0)).abs() < 1e-12);
        assert!((benchmark.excess_return - (result.metrics.total_return - benchmark.total_return)).abs() < 1e-12);
        let kosdaq = compute(&edition, &strategy_of("universe(markets=\"kosdaq\")\nbuy(when=close > open)\n"), &|| None).unwrap();
        assert!(kosdaq.benchmark.is_none(), "코스닥 종가가 없으면 싣지 않는다");
    }

    #[test]
    fn a_week_whose_last_day_has_no_index_close_uses_the_latest_close_inside_that_week() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 30);
        let (_dir, store) = market(3, &days);
        let probe = edition(&store);
        let week_last = probe.cell_last_days(domain::Period::Week);
        let missing = week_last[1];
        let close_of = |i: usize| 250_000 + i as u64 * 1_000;
        let kospi: Vec<(KstDate, u64)> = days.iter().enumerate().filter(|(_, d)| **d != missing).map(|(i, &d)| (d, close_of(i))).collect();
        store.write_index_days("001", &kospi).unwrap();
        let edition = edition(&store);
        let result = compute(&edition, &strategy_of("strategy(\"주\", period=\"1W\", capital=1000000)\nbuy(when=close > open)\n"), &|| None).unwrap();
        let benchmark = result.benchmark.expect("벤치마크");
        let at = |day: KstDate| days.iter().position(|d| *d == day).unwrap();
        let base = close_of(at(week_last[0])) as f64;
        let inside = close_of(at(missing) - 1) as f64;
        let point = benchmark.equity.iter().find(|p| p.date == missing.to_string()).unwrap();
        assert!((point.equity - 1_000_000.0 * inside / base).abs() < 1e-6, "{} != {}", point.equity, 1_000_000.0 * inside / base);
    }

    #[test]
    fn a_long_benchmark_curve_is_thinned_on_the_same_days_as_the_equity_curve() {
        let days = open_days(KstDate::new(2010, 1, 4).unwrap(), 2_600);
        let (_dir, store) = market(2, &days);
        let kospi: Vec<(KstDate, u64)> = days.iter().enumerate().map(|(i, &d)| (d, if (2_000..2_100).contains(&i) { 150_000 } else { 250_000 + i as u64 })).collect();
        store.write_index_days("001", &kospi).unwrap();
        let edition = edition(&store);
        let result = compute(&edition, &strategy_of("buy(when=close > open)\nsell(when=close < open)\n"), &|| None).unwrap();
        assert!(result.equity.len() < days.len(), "솎는 길이여야 한다");
        let dates = |points: &[BacktestEquityPoint]| points.iter().map(|p| p.date.clone()).collect::<Vec<_>>();
        assert_eq!(dates(&result.benchmark.expect("벤치마크").equity), dates(&result.equity));
    }

    #[test]
    fn a_strategy_that_starts_late_still_judges_the_regime_from_its_first_day_with_earlier_index_history() {
        let days = open_days(KstDate::new(2020, 1, 2).unwrap(), 400);
        let (_dir, store) = market(2, &days);
        let kospi: Vec<(KstDate, u64)> = days.iter().enumerate().map(|(i, &d)| (d, 250_000 + i as u64 * 100)).collect();
        store.write_index_days("001", &kospi).unwrap();
        let edition = edition(&store);
        let source = format!("strategy(\"t\", start=\"{}\")\nbuy(when=close > open)\nsell(when=close < open)\n", days[300]);
        let result = compute(&edition, &strategy_of(&source), &|| None).unwrap();
        assert_eq!(result.first_day.as_deref(), Some(days[300].to_string().as_str()));
        assert!(!result.columns.regime.is_empty(), "닫힌 거래가 있어야 한다");
        assert!(result.columns.regime.iter().all(|&r| r == 1), "시작 전 지수 이력으로 첫날부터 120일선 위를 판단한다: {:?}", result.columns.regime);
    }

    #[test]
    fn a_missing_index_close_right_where_the_regime_window_begins_is_filled_from_an_even_earlier_close() {
        let days = open_days(KstDate::new(2020, 1, 2).unwrap(), 400);
        let (_dir, store) = market(2, &days);
        let kospi: Vec<(KstDate, u64)> = days.iter().enumerate().filter(|(i, _)| !(170..=185).contains(i)).map(|(i, &d)| (d, 250_000 + i as u64 * 100)).collect();
        store.write_index_days("001", &kospi).unwrap();
        let edition = edition(&store);
        let source = format!("strategy(\"t\", start=\"{}\")\nbuy(when=close > open)\nsell(when=close < open)\n", days[300]);
        let result = compute(&edition, &strategy_of(&source), &|| None).unwrap();
        assert!(!result.columns.regime.is_empty());
        assert!(result.columns.regime.iter().all(|&r| r == 1), "창 시작 자리의 결측은 그 전 종가로 채운다: {:?}", result.columns.regime);
    }

    #[test]
    fn badges_tell_approximate_missing_and_narrowed_series_and_collected_series_narrow_the_run() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 120);
        let (dir, store) = market(3, &days);
        write_micro(&store, dir.path(), &[(days[60], "300000", 1, 1, 0)]);
        let edition = edition(&store);
        let result = compute(&edition, &strategy_of("buy(when=market_cap > 0 and kosdaq > 0 or close > 0)\nsell(when=program_net > 0)\n"), &|| None).unwrap();
        let kinds: Vec<(BacktestBadgeKind, &str)> = result.badges.iter().map(|b| (b.kind, b.series.as_str())).collect();
        assert_eq!(kinds, [(BacktestBadgeKind::Missing, "kosdaq"), (BacktestBadgeKind::Approximate, "market_cap"), (BacktestBadgeKind::Range, "program_net"), (BacktestBadgeKind::Approximate, "tick")]);
        assert_eq!(result.first_day.as_deref(), Some(days[60].to_string().as_str()), "저장 계열을 쓰면 자료 시작일부터 돈다");
        let plain = compute(&edition, &strategy_of("buy(when=close > 0)\n"), &|| None).unwrap();
        assert_eq!(plain.badges.iter().map(|b| (b.kind, b.series.as_str())).collect::<Vec<_>>(), [(BacktestBadgeKind::Approximate, "tick")]);
        assert_eq!(plain.first_day.as_deref(), Some(days[0].to_string().as_str()));
        let unticked = compute(&edition, &strategy_of("buy(when=close > 0)\nfills(tick=False)\n"), &|| None).unwrap();
        assert!(unticked.badges.is_empty());
    }

    #[test]
    fn the_browser_runner_gives_the_server_core_result_on_the_same_bars() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 300);
        let (_dir, store) = market(12, &days);
        let edition = edition(&store);
        let source = "strategy(\"시험\", capital=100000000)\nn = param(5, 2, 20)\nbuy(when=cross_up(sma(close, n), sma(close, 20)), rank=roc(close, 20), max_positions=5)\nsell(when=cross_down(sma(close, n), sma(close, 20)))\nstop_loss(8)\ntake_profit(15, portion=0.5)\ncosts(commission=0.015, slippage=0.1)\n";
        let strategy = strategy_of(source);
        let server = serde_json::to_value(compute(&edition, &strategy, &|| None).unwrap()).unwrap();
        let prepared = crate::backtest_input::prepare(&edition, &strategy).unwrap();
        let (mut codes, mut offsets, mut t) = (Vec::new(), vec![0u32], Vec::new());
        let (mut open, mut high, mut low, mut close, mut volume) = (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for &s in &prepared.stocks {
            let data = prepared.data(s);
            let c = &data.columns;
            codes.push(prepared.codes[s].clone());
            let last = edition.cell_last_days(domain::Period::Day);
            t.extend(prepared.days(s).iter().map(|&cell| (last[cell as usize].days_since_epoch() * 86_400 - 9 * 3_600) as f64));
            open.extend(&c.open);
            high.extend(&c.high);
            low.extend(&c.low);
            close.extend(&c.close);
            volume.extend(&c.volume);
            offsets.push(t.len() as u32);
        }
        let columns = script_wasm::run::Columns { codes: &codes, offsets: &offsets, t: &t, open: &open, high: &high, low: &low, close: &close, volume: &volume, vi_offsets: &[], vi: &[] };
        let browser = script_wasm::run::run(source, &[], &columns);
        assert_eq!(browser["kind"], "done", "{browser}");
        let browser = &browser["result"];
        assert!(server["tradeCount"].as_u64().unwrap() > 5, "비교할 거래가 충분해야 한다");
        for key in ["name", "period", "firstDay", "lastDay", "stocks", "params", "metrics", "equity", "ghost", "monthly", "tradeCount"] {
            assert_eq!(browser[key], server[key], "{key}");
        }
        let without_name = |trades: &serde_json::Value| -> Vec<serde_json::Value> {
            trades.as_array().unwrap().iter().map(|t| {
                let mut t = t.clone();
                t.as_object_mut().unwrap().remove("name");
                t
            }).collect()
        };
        assert_eq!(without_name(&browser["trades"]), without_name(&server["trades"]));
    }

    #[tokio::test]
    async fn a_stock_dropped_from_the_listing_still_trades_in_the_backtest() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 300);
        let (_dir, store) = market(12, &days);
        let kept: Vec<ScreenerListing> = (0..11).map(|i| {
            let code = StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap();
            ScreenerListing { code, name: format!("가상{}", code.as_str()), listed_on: Some(days[0]), excludable_as: vec![], market: Board::Kospi, listed_shares: NonZeroU64::new(1_000_000) }
        }).collect();
        store.replace_listing(&kept).unwrap();
        let edition = edition(&store);
        assert_eq!(edition.stock_codes().count(), 12, "빠진 종목도 판에 오른다");
        let gone = edition.stock_position(&StockCode::parse("300011").unwrap()).unwrap();
        assert_eq!(edition.delisted_count(&[gone]), 1);
        assert!(!edition.period_bars(domain::Period::Day).unwrap().range(gone).is_empty(), "빠진 종목의 일봉이 판에 있다");
        let (result, _) = done(BacktestService::default().run(edition.clone(), request(SOURCE), "a").await.unwrap());
        assert_eq!((result.stocks, result.delisted), (12, 1));
    }

    #[test]
    fn etf_and_etn_sales_are_free_of_the_statutory_tax() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 30);
        let (_dir, store) = market(3, &days);
        let listing: Vec<ScreenerListing> = (0..3).map(|i| {
            let code = StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap();
            let excludable_as = match i { 0 => vec![crate::api::ExcludeKind::Etf], 1 => vec![crate::api::ExcludeKind::Etn], _ => vec![] };
            let market = if i == 2 { Board::Kosdaq } else { Board::Kospi };
            ScreenerListing { code, name: format!("가상{i}"), listed_on: Some(days[0]), excludable_as, market, listed_shares: NonZeroU64::new(1_000_000) }
        }).collect();
        store.replace_listing(&listing).unwrap();
        let edition = edition(&store);
        let strategy = backtest::Strategy::new(script::compile("buy(when=close > 0)\n").unwrap()).unwrap();
        let prepared = crate::backtest_input::prepare(&edition, &strategy).unwrap();
        assert_eq!(prepared.sale_taxed, [false, false, true]);
        assert_eq!(prepared.boards, [backtest::Board::Etf, backtest::Board::Etf, backtest::Board::Kosdaq]);
    }

    #[tokio::test]
    async fn the_same_code_on_the_same_generation_answers_from_the_cache() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 300);
        let (_dir, store) = market(12, &days);
        let service = BacktestService::default();
        let edition = edition(&store);
        let (first, cached) = done(service.run(edition.clone(), request(SOURCE), "a").await.unwrap());
        assert!(!cached);
        assert!(first.trade_count > 0, "고정 입력에서 거래가 나야 한다");
        assert_eq!((first.stocks, first.period.as_str(), first.generation), (12, "1D", edition.generation()));
        let reformatted = SOURCE.replace("max_positions=5", "max_positions = 5").replace("\nstop_loss", "\n\nstop_loss");
        let (second, cached) = done(service.run(edition.clone(), request(&reformatted), "b").await.unwrap());
        assert!(cached, "서식·빈 줄만 다른 같은 코드는 캐시에서 답한다");
        assert!(Arc::ptr_eq(&first, &second));
        let commented = format!("# 주석\nunused = sma(close, 3)\n{SOURCE}");
        assert!(done(service.run(edition.clone(), request(&commented), "b").await.unwrap()).1, "주석과 쓰지 않는 변수만 다른 코드도 같은 결과다");
        let changed = request(&SOURCE.replace("stop_loss(8)", "stop_loss(9)"));
        assert!(!done(service.run(edition.clone(), changed, "a").await.unwrap()).1);
        let with_param = request(&SOURCE.replace("stop_loss(8)", "stop_loss(param(8, 1, 20))"));
        assert!(done(service.run(edition.clone(), with_param.clone(), "a").await.unwrap()).1, "param 기본값이 같은 숫자면 같은 결과다");
        let swept = BacktestRequest { params: vec![BacktestParamValue { id: 0, value: 9.0 }], ..with_param };
        assert!(done(service.run(edition, swept, "a").await.unwrap()).1, "param 값을 9로 준 실행은 stop_loss(9) 결과와 같다");
        assert_eq!(service.cached_count(), 2);
    }

    #[tokio::test]
    async fn a_new_generation_computes_again() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 260);
        let (_dir, store) = market(6, &days);
        let service = BacktestService::default();
        let before = edition(&store);
        let (old, _) = done(service.run(before.clone(), request(SOURCE), "a").await.unwrap());
        let more = open_days(days.last().unwrap().add_days(1), 5);
        let code = StockCode::parse("300000").unwrap();
        store.write(&[Write::Extend { code, bars: walk(99, &more), reached_origin: true }]).unwrap();
        store.extend_calendar(&more).unwrap();
        store.set_last_day(*more.last().unwrap()).unwrap();
        let after = edition(&store);
        assert!(after.generation() > before.generation());
        let (new, cached) = done(service.run(after.clone(), request(SOURCE), "a").await.unwrap());
        assert!(!cached, "세대가 바뀌면 다시 계산한다");
        assert_eq!((new.generation, new.last_day.clone()), (after.generation(), Some(backtest::Date::from_ymd(more[4].year() as u32, u32::from(more[4].month()), u32::from(more[4].day())).unwrap().to_string())));
        assert_ne!(old.last_day, new.last_day);
    }

    #[tokio::test]
    async fn a_run_over_its_time_limit_stops_alone_and_is_not_cached() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 120);
        let (_dir, store) = market(4, &days);
        let edition = edition(&store);
        let strict = BacktestService::new(1, Duration::ZERO);
        let error = strict.run(edition.clone(), request(SOURCE), "a").await.unwrap_err();
        let body = error.into_body();
        assert_eq!(body.code, api::ApiErrorCode::BadRequest);
        assert!(body.message.contains("실행 시간 한도"), "{}", body.message);
        assert_eq!(strict.cached_count(), 0);
        let relaxed = BacktestService::default();
        assert!(!done(relaxed.run(edition, request(SOURCE), "a").await.unwrap()).1, "다른 실행은 그대로 돈다");
    }

    #[tokio::test]
    async fn a_full_wait_queue_refuses_at_once_with_a_retry_time_and_frees_up_as_runs_finish() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 200);
        let (_dir, store) = market(4, &days);
        let edition = edition(&store);
        let now = crate::clock::kst(KstDate::new(2024, 6, 3).unwrap(), 10, 0, 0);
        let service = Arc::new(BacktestService::new(1, TIME_LIMIT).with_queue_limit(1).with_clock(Clock::frozen(now)));
        let held = service.permits.acquire().await.unwrap();
        let waiter = tokio::spawn({
            let (service, edition) = (service.clone(), edition.clone());
            async move { service.run(edition, request(SOURCE), "first").await }
        });
        while service.waiting_count() == 0 {
            tokio::task::yield_now().await;
        }
        let refused = service.run(edition.clone(), request(&SOURCE.replace("stop_loss(8)", "stop_loss(6)")), "second").await.unwrap_err();
        assert_eq!(api::ApiErrorCode::KiwoomUnavailable, refused.into_body().code);
        let refused = service.run(edition.clone(), request(&SOURCE.replace("stop_loss(8)", "stop_loss(5)")), "third").await.unwrap_err();
        let body = refused.into_body();
        assert_eq!((body.reason, body.retry_at), (Some(api::ApiErrorReason::RateLimited), Some(api::UnixSeconds(now.plus_secs(BUSY_RETRY_SECS).unix()))));
        assert_eq!(service.waiting_count(), 1, "거절한 요청은 대기열에 남지 않는다");
        drop(held);
        assert!(!done(waiter.await.unwrap().unwrap()).1);
        assert_eq!(service.waiting_count(), 0);
        assert!(service.run(edition, request(SOURCE), "second").await.is_ok(), "대기열이 비면 다시 받는다");
    }

    #[tokio::test]
    async fn a_trace_takes_a_run_slot_and_is_refused_like_a_run_when_the_queue_is_full() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 80);
        let (_dir, store) = market(3, &days);
        let edition = edition(&store);
        let strategy = || Strategy::new(script::compile("buy(when=close > sma(close, 5))\nplot(sma(close, 5), \"평균\")\n").unwrap()).unwrap();
        let service = Arc::new(BacktestService::new(1, TIME_LIMIT).with_queue_limit(1));
        let held = service.permits.acquire().await.unwrap();
        let waiter = tokio::spawn({
            let (service, edition, strategy) = (service.clone(), edition.clone(), strategy());
            async move { service.trace(edition, strategy, "300001".into()).await }
        });
        while service.waiting_count() == 0 {
            tokio::task::yield_now().await;
        }
        let refused = service.trace(edition.clone(), strategy(), "300001".into()).await.unwrap_err().into_body();
        assert_eq!(refused.code, api::ApiErrorCode::KiwoomUnavailable);
        let refused_run = service.run(edition, request(SOURCE), "other").await.unwrap_err().into_body();
        assert_eq!(refused_run.code, refused.code);
        drop(held);
        assert_eq!(waiter.await.unwrap().unwrap().code, "300001");
    }

    #[tokio::test]
    async fn a_trace_over_the_time_limit_stops_including_the_cross_section_pass() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 80);
        let (_dir, store) = market(3, &days);
        let edition = edition(&store);
        let strategy = || Strategy::new(script::compile("buy(when=rank_top(roc(close, 10), 2))\nplot(close, \"종가\")\n").unwrap()).unwrap();
        let strict = BacktestService::new(1, Duration::ZERO);
        let body = strict.trace(edition.clone(), strategy(), "300001".into()).await.unwrap_err().into_body();
        assert!(body.message.contains("실행 시간 한도"), "{}", body.message);
        assert!(BacktestService::default().trace(edition, strategy(), "300001".into()).await.is_ok());
    }

    #[tokio::test]
    async fn a_newer_run_of_the_same_owner_cancels_the_older_and_the_cancelled_one_is_not_cached() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 200);
        let (_dir, store) = market(8, &days);
        let edition = edition(&store);
        let service = Arc::new(BacktestService::new(1, TIME_LIMIT));
        let held = service.permits.acquire().await.unwrap();
        let older = tokio::spawn({
            let (service, edition) = (service.clone(), edition.clone());
            async move { service.run(edition, request(SOURCE), "same").await }
        });
        let lane = service.lane("same:run");
        let older_flag = loop {
            if let Some(flag) = locked(&lane.current).clone() {
                break flag;
            }
            tokio::task::yield_now().await;
        };
        let newer = tokio::spawn({
            let (service, edition) = (service.clone(), edition.clone());
            async move { service.run(edition, request(&SOURCE.replace("stop_loss(8)", "stop_loss(7)")), "same").await }
        });
        while !older_flag.load(Ordering::SeqCst) {
            tokio::task::yield_now().await;
        }
        drop(held);
        let older = older.await.unwrap().unwrap_err().into_body();
        assert_eq!(older.code, api::ApiErrorCode::Conflict, "{}", older.message);
        assert!(!done(newer.await.unwrap().unwrap()).1);
        assert_eq!(service.cached_count(), 1, "취소한 실행은 캐시에 넣지 않는다");
        let again = done(service.run(edition, request(SOURCE), "other").await.unwrap());
        assert!(!again.1, "취소된 코드는 캐시에 없어 다시 계산한다");
    }

    #[tokio::test]
    async fn a_candidates_request_does_not_cancel_a_waiting_verdict_of_the_same_owner() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 200);
        let (_dir, store) = market(8, &days);
        let edition = edition(&store);
        let service = Arc::new(BacktestService::new(1, TIME_LIMIT));
        let held = service.permits.acquire().await.unwrap();
        let verdict = tokio::spawn({
            let (service, edition) = (service.clone(), edition.clone());
            async move { service.verdict(edition, request(SOURCE), "same").await }
        });
        let verdict_lane = service.lane("same:verdict");
        while locked(&verdict_lane.current).is_none() {
            tokio::task::yield_now().await;
        }
        let candidates = tokio::spawn({
            let (service, edition) = (service.clone(), edition.clone());
            async move { service.candidates(edition, request(SOURCE), "same").await }
        });
        let candidate_lane = service.lane("same:candidates");
        while locked(&candidate_lane.current).is_none() {
            tokio::task::yield_now().await;
        }
        assert!(!locked(&verdict_lane.current).as_ref().unwrap().load(Ordering::SeqCst), "후보 요청이 판정을 취소하면 안 된다");
        drop(held);
        assert!(verdict.await.unwrap().is_ok());
        assert!(candidates.await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn the_answer_locates_each_param_default_and_the_period_in_the_code_it_was_given() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 40);
        let (_dir, store) = market(2, &days);
        let source = "strategy(\"가\", period=\"1D\")\nn = param(20, 5, 60, step=5, label=\"길이\")\nbuy(when=close > sma(close, n))\n";
        let BacktestResponse::Done { source: located, .. } = BacktestService::default().run(edition(&store), request(source), "a").await.unwrap() else { panic!("통과해야 한다") };
        assert_eq!(located.strategy, Some(BacktestSpan { line: 1, col: 1, end_line: 1, end_col: 27 }));
        assert_eq!(located.period, Some(BacktestSpan { line: 1, col: 22, end_line: 1, end_col: 26 }));
        let param = &located.params[0];
        assert_eq!((param.name.as_deref(), param.label.as_deref(), param.value, param.low, param.high, param.step), (Some("n"), Some("길이"), 20.0, 5.0, 60.0, Some(5.0)));
        assert_eq!(param.at, BacktestSpan { line: 2, col: 11, end_line: 2, end_col: 13 });
    }

    #[tokio::test]
    async fn the_trace_gives_one_stocks_bars_and_plot_lines_inside_the_strategy_range() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 80);
        let (_dir, store) = market(3, &days);
        let edition = edition(&store);
        let source = "strategy(\"가\", start=\"2024-02-01\")\nn = param(5, 2, 20)\nbuy(when=close > sma(close, n))\nplot(sma(close, n), \"평균\")\nplot(close * 2, \"두 배\")\n";
        let strategy = Strategy::with_params(script::compile(source).unwrap(), &[(ParamId(0), 3.0)]).unwrap();
        let traced = trace(&edition, &strategy, "300001", &|| None).ok().unwrap();
        assert_eq!((traced.code.as_str(), traced.name.as_str(), traced.period.as_str()), ("300001", "가상300001", "1D"));
        assert_eq!(traced.bars.first().unwrap().date, "2024-02-01");
        assert_eq!(traced.bars.len(), days.iter().filter(|d| **d >= KstDate::new(2024, 2, 1).unwrap()).count());
        assert_eq!(traced.plots.iter().map(|p| p.label.as_str()).collect::<Vec<_>>(), ["평균", "두 배"]);
        let closes: Vec<f64> = traced.bars.iter().map(|b| b.close).collect();
        assert!(traced.plots[1].values.iter().zip(&closes).all(|(v, c)| *v == Some(c * 2.0)));
        let last = traced.bars.len() - 1;
        let expected = (closes[last] + closes[last - 1] + closes[last - 2]) / 3.0;
        assert!((traced.plots[0].values[last].unwrap() - expected).abs() < 1e-6, "param 덮어쓰기(3)가 반영된다");
        let service = BacktestService::default();
        assert_eq!(service.trace(edition.clone(), Strategy::with_params(script::compile(source).unwrap(), &[(ParamId(0), 3.0)]).unwrap(), "999999".into()).await.unwrap_err().into_body().code, api::ApiErrorCode::NotFound);
        assert_eq!(service.trace(edition, Strategy::with_params(script::compile(source).unwrap(), &[(ParamId(0), 3.0)]).unwrap(), "x".into()).await.unwrap_err().into_body().code, api::ApiErrorCode::BadRequest);
    }

    #[tokio::test]
    async fn invalid_code_answers_with_located_diagnostics() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 30);
        let (_dir, store) = market(2, &days);
        let response = BacktestService::default().run(edition(&store), request("import os\nbuy(when=close > open)\n"), "a").await.unwrap();
        let BacktestResponse::Invalid { diagnostics } = response else { panic!("오류가 나야 한다") };
        assert_eq!((diagnostics[0].line, diagnostics[0].col, diagnostics[0].category), (1, 1, BacktestDiagnosticCategory::Blocked));
    }

    #[test]
    fn the_equity_curve_is_thinned_to_two_thousand_points_keeping_the_deepest_drawdown() {
        let start = backtest::Date::from_ymd(2000, 1, 1).unwrap().ordinal();
        let dates: Vec<backtest::Date> = (0..9_000).map(|i| crate::backtest_run::tests::civil(start + i)).collect();
        let equity: Vec<f64> = (0..9_000).map(|i| 100.0 + (i as f64 * 0.01).sin()).collect();
        let mut drawdown = vec![0.0; 9_000];
        drawdown[4_321] = 0.5;
        let points = points_at(&thinned(&dates, &drawdown), &dates, &equity, Some(&drawdown));
        assert!(points.len() <= EQUITY_POINTS, "{}", points.len());
        assert_eq!(points.first().unwrap().date, dates[0].to_string());
        assert_eq!(points.last().unwrap().date, dates[8_999].to_string());
        assert!(points.iter().any(|p| p.drawdown == 0.5));
        assert_eq!(thinned(&dates[..10], &drawdown[..10]).len(), 10);
        assert!(thinned(&dates[..2_500], &drawdown).iter().all(|&i| i < 2_500));
    }

    #[test]
    #[ignore]
    fn the_whole_market_over_ten_years_on_the_memory_edition() {
        let days = open_days(KstDate::new(2016, 1, 4).unwrap(), 2_500);
        let (_dir, store) = market(2_500, &days);
        let edition = Edition::load(&store).unwrap();
        let spec = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../script/strategy-python.md")).unwrap();
        let start = spec.find("```python\n").unwrap() + "```python\n".len();
        let end = start + spec[start..].find("```").unwrap();
        let strategy = Strategy::new(script::compile(&spec[start..end].replace("start=\"2016-01-01\", ", "")).unwrap()).unwrap();
        for _ in 0..3 {
            let started = Instant::now();
            let result = compute(&edition, &strategy, &|| None).unwrap();
            println!("종목 {} × 봉 {}: {:?}, 거래 {}건", result.stocks, days.len(), started.elapsed(), result.trade_count);
        }
    }

    fn civil(ordinal: i64) -> backtest::Date {
        let z = ordinal + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = yoe + era * 400 + i64::from(m <= 2);
        backtest::Date::from_ymd(y as u32, m as u32, d as u32).unwrap()
    }
}
