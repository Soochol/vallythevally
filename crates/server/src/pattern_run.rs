use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::State;
use axum::routing::post;
use axum::{Extension, Json, Router};
use domain::{KstDate, Period, StockCode};
use pattern::{
    Alignment, BarColumns, BarFeatures, BarPosition, CandleDirection, ComponentScores,
    DirectionMatch, FrameFilter, PatternError, PatternIndex, PatternRef, ReferenceLocation,
    ScoringConfig, SearchFilters, SeriesIndicators, Slope, StockScope, StockSeries, TrendFrame,
    VolumeFilter, compute_series_indicators, search_with_cancel,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::api::{
    self, BarField, SimilarDirectionFilter, SimilarPeriodFilter, SimilarScopeFilter,
    SimilarSlopeFilter, SimilarVolumeFilter, SimilarWindowFilters,
};
use crate::backtest_run::{CancelOnDrop, Stop, locked};
use crate::http::{ApiFailure, AppState, PublicRoute};
use crate::screener::memory::{Edition, PeriodBars};
use crate::user_routes::read_json;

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
const THREE_YEARS_BARS: usize = 750;
const ONE_YEAR_BARS: usize = 250;
const SIX_MONTHS_BARS: usize = 125;
const MAX_IDLE_LANES: usize = 256;
const OPERATOR_LANE: &str = "operator";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PatternAlignment {
    Converging,
    FullBullish,
    ShortBullish,
    Bearish,
    Mixed,
}

impl From<Alignment> for PatternAlignment {
    fn from(value: Alignment) -> Self {
        match value {
            Alignment::Converging => Self::Converging,
            Alignment::FullBullish => Self::FullBullish,
            Alignment::ShortBullish => Self::ShortBullish,
            Alignment::Bearish => Self::Bearish,
            Alignment::Mixed => Self::Mixed,
        }
    }
}

impl From<PatternAlignment> for Alignment {
    fn from(value: PatternAlignment) -> Self {
        match value {
            PatternAlignment::Converging => Self::Converging,
            PatternAlignment::FullBullish => Self::FullBullish,
            PatternAlignment::ShortBullish => Self::ShortBullish,
            PatternAlignment::Bearish => Self::Bearish,
            PatternAlignment::Mixed => Self::Mixed,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PatternSlope {
    Down,
    Flat,
    Up,
}

impl From<Slope> for PatternSlope {
    fn from(value: Slope) -> Self {
        match value {
            Slope::Down => Self::Down,
            Slope::Flat => Self::Flat,
            Slope::Up => Self::Up,
        }
    }
}

impl From<PatternSlope> for Slope {
    fn from(value: PatternSlope) -> Self {
        match value {
            PatternSlope::Down => Self::Down,
            PatternSlope::Flat => Self::Flat,
            PatternSlope::Up => Self::Up,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PatternBarPosition {
    Support60,
    Cross20,
    Support20,
    Cross5,
    Above5,
    Between5And20,
    Between20And60,
    Below60,
}

impl From<BarPosition> for PatternBarPosition {
    fn from(value: BarPosition) -> Self {
        match value {
            BarPosition::Support60 => Self::Support60,
            BarPosition::Cross20 => Self::Cross20,
            BarPosition::Support20 => Self::Support20,
            BarPosition::Cross5 => Self::Cross5,
            BarPosition::Above5 => Self::Above5,
            BarPosition::Between5And20 => Self::Between5And20,
            BarPosition::Between20And60 => Self::Between20And60,
            BarPosition::Below60 => Self::Below60,
        }
    }
}

impl From<PatternBarPosition> for BarPosition {
    fn from(value: PatternBarPosition) -> Self {
        match value {
            PatternBarPosition::Support60 => Self::Support60,
            PatternBarPosition::Cross20 => Self::Cross20,
            PatternBarPosition::Support20 => Self::Support20,
            PatternBarPosition::Cross5 => Self::Cross5,
            PatternBarPosition::Above5 => Self::Above5,
            PatternBarPosition::Between5And20 => Self::Between5And20,
            PatternBarPosition::Between20And60 => Self::Between20And60,
            PatternBarPosition::Below60 => Self::Below60,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PatternCandleDirection {
    Down,
    Flat,
    Up,
}

impl From<CandleDirection> for PatternCandleDirection {
    fn from(value: CandleDirection) -> Self {
        match value {
            CandleDirection::Down => Self::Down,
            CandleDirection::Flat => Self::Flat,
            CandleDirection::Up => Self::Up,
        }
    }
}

impl From<PatternCandleDirection> for CandleDirection {
    fn from(value: PatternCandleDirection) -> Self {
        match value {
            PatternCandleDirection::Down => Self::Down,
            PatternCandleDirection::Flat => Self::Flat,
            PatternCandleDirection::Up => Self::Up,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternTrendFrame {
    pub alignment: PatternAlignment,
    pub slope20: PatternSlope,
    pub slope60: PatternSlope,
    pub position: PatternBarPosition,
}

impl From<TrendFrame> for PatternTrendFrame {
    fn from(value: TrendFrame) -> Self {
        Self {
            alignment: value.alignment.into(),
            slope20: value.slope20.into(),
            slope60: value.slope60.into(),
            position: value.position.into(),
        }
    }
}

impl From<PatternTrendFrame> for TrendFrame {
    fn from(value: PatternTrendFrame) -> Self {
        Self {
            alignment: value.alignment.into(),
            slope20: value.slope20.into(),
            slope60: value.slope60.into(),
            position: value.position.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternBarFeature {
    pub body: f32,
    pub upper_tail: f32,
    pub lower_tail: f32,
    pub gap: f32,
    pub vol_ratio: f32,
    pub ma5_dist: f32,
    pub ma20_dist: f32,
    pub dir: PatternCandleDirection,
}

impl From<BarFeatures> for PatternBarFeature {
    fn from(value: BarFeatures) -> Self {
        Self {
            body: value.body,
            upper_tail: value.upper_tail,
            lower_tail: value.lower_tail,
            gap: value.gap,
            vol_ratio: value.vol_ratio,
            ma5_dist: value.ma5_dist,
            ma20_dist: value.ma20_dist,
            dir: value.dir.into(),
        }
    }
}

impl From<PatternBarFeature> for BarFeatures {
    fn from(value: PatternBarFeature) -> Self {
        Self {
            body: value.body,
            upper_tail: value.upper_tail,
            lower_tail: value.lower_tail,
            gap: value.gap,
            vol_ratio: value.vol_ratio,
            ma5_dist: value.ma5_dist,
            ma20_dist: value.ma20_dist,
            dir: value.dir.into(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum PatternReferenceInput {
    Bars {
        code: String,
        start: String,
        end: String,
    },
    Features {
        #[serde(default)]
        #[ts(optional)]
        code: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        name: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        start: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        end: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        market: Option<api::Market>,
        #[serde(default, rename = "excludeSelf")]
        #[ts(optional)]
        exclude_self: Option<bool>,
        bars: Vec<PatternBarFeature>,
        frame: PatternTrendFrame,
    },
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternSimilarRequest {
    #[serde(rename = "ref")]
    pub reference: PatternReferenceInput,
    #[serde(default)]
    #[ts(optional)]
    pub filters: Option<SimilarWindowFilters>,
    #[serde(default)]
    #[ts(optional)]
    pub until_date: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub min_score: Option<f32>,
    #[serde(default)]
    #[ts(optional)]
    pub max_results: Option<u32>,
    #[serde(default)]
    #[ts(optional)]
    pub session: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternBar {
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    #[ts(type = "number")]
    pub volume: u64,
    pub ma5: Option<f64>,
    pub ma20: Option<f64>,
    pub ma60: Option<f64>,
    pub atr20: Option<f64>,
    pub vma20: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternComponentScores {
    pub body: f32,
    pub tail: f32,
    pub gap: f32,
    pub ma_position: Option<f32>,
    pub volume: Option<f32>,
}

impl From<ComponentScores> for PatternComponentScores {
    fn from(value: ComponentScores) -> Self {
        Self {
            body: value.body,
            tail: value.tail,
            gap: value.gap,
            ma_position: value.ma_position,
            volume: value.volume,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternReferenceSummary {
    pub code: Option<String>,
    pub name: Option<String>,
    pub start: Option<String>,
    pub end: Option<String>,
    pub bar_count: u32,
    pub frame: PatternTrendFrame,
    pub features: Vec<PatternBarFeature>,
    pub bars: Vec<PatternBar>,
    pub core_start_index: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternSearchStats {
    #[ts(type = "number")]
    pub total: u64,
    #[ts(type = "number")]
    pub passed_frame: u64,
    #[ts(type = "number")]
    pub above_min_score: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternMatchItem {
    pub code: String,
    pub name: String,
    pub start: String,
    pub end: String,
    pub score: f32,
    pub components: PatternComponentScores,
    pub dtw_shift: u8,
    pub dir_mismatches: u8,
    pub frame: PatternTrendFrame,
    pub bars: Vec<PatternBar>,
    pub core_start_index: u32,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternSimilarResponse {
    #[ts(type = "number")]
    pub generation: u64,
    pub last_day: Option<String>,
    pub reference: Arc<PatternReferenceSummary>,
    pub scanned: PatternSearchStats,
    pub matches: Arc<Vec<PatternMatchItem>>,
    pub elapsed_ms: u32,
    pub cached: bool,
}

#[derive(Debug, Clone)]
struct PatternSimilarResult {
    generation: u64,
    last_day: Option<String>,
    reference: Arc<PatternReferenceSummary>,
    scanned: PatternSearchStats,
    matches: Arc<Vec<PatternMatchItem>>,
    elapsed_ms: u32,
}

impl PatternSimilarResult {
    fn to_response(&self, cached: bool) -> PatternSimilarResponse {
        PatternSimilarResponse {
            generation: self.generation,
            last_day: self.last_day.clone(),
            reference: self.reference.clone(),
            scanned: self.scanned,
            matches: self.matches.clone(),
            elapsed_ms: self.elapsed_ms,
            cached,
        }
    }
}

type Key = ([u8; 32], u64);

struct DerivedIndex {
    generation: u64,
    index: Arc<PatternIndex>,
}

struct Lane {
    gate: tokio::sync::Mutex<()>,
    current: Mutex<Option<Arc<AtomicBool>>>,
}

pub struct PatternService {
    permits: tokio::sync::Semaphore,
    index: RwLock<Option<DerivedIndex>>,
    building: tokio::sync::Mutex<()>,
    cache: Mutex<VecDeque<(Key, Arc<PatternSimilarResult>)>>,
    lanes: Mutex<HashMap<String, Arc<Lane>>>,
    time_limit: Duration,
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
            index: RwLock::new(None),
            building: tokio::sync::Mutex::new(()),
            cache: Mutex::new(VecDeque::new()),
            lanes: Mutex::new(HashMap::new()),
            time_limit,
        }
    }

    pub fn cached_count(&self) -> usize {
        locked(&self.cache).len()
    }

    fn cached(&self, key: &Key) -> Option<Arc<PatternSimilarResult>> {
        let mut cache = locked(&self.cache);
        let at = cache.iter().position(|(k, _)| k == key)?;
        let hit = cache.remove(at)?;
        let result = hit.1.clone();
        cache.push_front(hit);
        Some(result)
    }

    fn remember(&self, key: Key, result: Arc<PatternSimilarResult>) {
        let mut cache = locked(&self.cache);
        cache.retain(|(k, _)| *k != key);
        cache.push_front((key, result));
        cache.truncate(CACHED_RESULTS);
    }

    fn existing_lane(&self, owner: &str) -> Option<Arc<Lane>> {
        locked(&self.lanes).get(owner).cloned()
    }

    fn lane(&self, owner: &str) -> Arc<Lane> {
        let mut lanes = locked(&self.lanes);
        if lanes.len() >= MAX_IDLE_LANES {
            lanes.retain(|key, lane| key == owner || Arc::strong_count(lane) > 1);
        }
        lanes
            .entry(owner.to_string())
            .or_insert_with(|| Arc::new(Lane { gate: tokio::sync::Mutex::new(()), current: Mutex::new(None) }))
            .clone()
    }

    fn clear_lane_current(lane: &Lane, cancel: &Arc<AtomicBool>) {
        let mut current = locked(&lane.current);
        if current.as_ref().is_some_and(|c| Arc::ptr_eq(c, cancel)) {
            *current = None;
        }
    }

    async fn ensure_index(&self, edition: &Arc<Edition>) -> Result<Arc<PatternIndex>, ApiFailure> {
        let generation = edition.generation();
        if let Some(index) = self.read_index(generation) {
            return Ok(index);
        }
        let _guard = self.building.lock().await;
        if let Some(index) = self.read_index(generation) {
            return Ok(index);
        }
        let source = edition.clone();
        let started = Instant::now();
        let built = tokio::task::spawn_blocking(move || Arc::new(build_index(&source)))
            .await
            .map_err(|e| ApiFailure::new(api::ApiErrorCode::Internal, format!("패턴 인덱스 생성 작업이 끝나지 못했습니다: {e}")))?;
        tracing::info!(
            generation,
            stocks = built.stocks().len(),
            bars = built.total_bars(),
            bytes = built.memory_bytes(),
            took_ms = started.elapsed().as_millis() as u64,
            "유사 패턴 파생 인덱스를 생성했습니다"
        );
        let mut slot = self.index.write().unwrap_or_else(std::sync::PoisonError::into_inner);
        *slot = Some(DerivedIndex { generation, index: built.clone() });
        Ok(built)
    }

    fn read_index(&self, generation: u64) -> Option<Arc<PatternIndex>> {
        let slot = self.index.read().unwrap_or_else(std::sync::PoisonError::into_inner);
        slot.as_ref().filter(|d| d.generation == generation).map(|d| d.index.clone())
    }

    pub async fn search(
        &self,
        edition: Arc<Edition>,
        request: PatternSimilarRequest,
        owner: &str,
    ) -> Result<PatternSimilarResponse, ApiFailure> {
        let parsed = parse_request(request)?;
        let key = (fingerprint(&parsed), edition.generation());
        if let Some(hit) = self.cached(&key) {
            if let Some(lane) = self.existing_lane(owner)
                && let Some(previous) = locked(&lane.current).take()
            {
                previous.store(true, Ordering::SeqCst);
            }
            return Ok(hit.to_response(true));
        }

        let lane = self.lane(owner);
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(previous) = locked(&lane.current).replace(cancel.clone()) {
            previous.store(true, Ordering::SeqCst);
        }
        let _lane_guard = LaneGuard { lane: lane.clone(), cancel: cancel.clone() };
        let _cancel_on_drop = CancelOnDrop(cancel.clone());
        let _turn = lane.gate.lock().await;
        if cancel.load(Ordering::SeqCst) {
            return Err(stopped(Stop::Cancelled, self.time_limit));
        }
        if let Some(hit) = self.cached(&key) {
            return Ok(hit.to_response(true));
        }

        let _permit = self
            .permits
            .acquire()
            .await
            .map_err(|_| ApiFailure::new(api::ApiErrorCode::Internal, "유사 패턴 실행 자리를 얻지 못했습니다"))?;
        if cancel.load(Ordering::SeqCst) {
            return Err(stopped(Stop::Cancelled, self.time_limit));
        }

        let index = self.ensure_index(&edition).await?;
        if cancel.load(Ordering::SeqCst) {
            return Err(stopped(Stop::Cancelled, self.time_limit));
        }

        let deadline = Instant::now() + self.time_limit;
        let flag = cancel.clone();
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
        self.remember(key, result.clone());
        Ok(result.to_response(false))
    }
}

struct LaneGuard {
    lane: Arc<Lane>,
    cancel: Arc<AtomicBool>,
}

impl Drop for LaneGuard {
    fn drop(&mut self) {
        PatternService::clear_lane_current(&self.lane, &self.cancel);
    }
}

enum ComputeError {
    Stopped(Stop),
    Api(ApiFailure),
}

enum ParsedReference {
    Bars {
        code: StockCode,
        start: KstDate,
        end: KstDate,
    },
    Features {
        code: Option<StockCode>,
        name: Option<String>,
        start: Option<KstDate>,
        end: Option<KstDate>,
        market: Option<api::Market>,
        exclude_self: bool,
        bars: Vec<BarFeatures>,
        frame: TrendFrame,
    },
}

struct ParsedRequest {
    reference: ParsedReference,
    filters: SimilarWindowFilters,
    until_date: Option<KstDate>,
    min_score: f32,
    max_results: u32,
}

fn parse_iso_date(text: &str, label: &str) -> Result<KstDate, ApiFailure> {
    let b = text.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return Err(ApiFailure::bad_request(format!("{label}은 YYYY-MM-DD 형식이어야 합니다: {text}")));
    }
    let ymd = [b[0], b[1], b[2], b[3], b[5], b[6], b[8], b[9]];
    let digits = std::str::from_utf8(&ymd)
        .map_err(|_| ApiFailure::bad_request(format!("{label}은 YYYY-MM-DD 형식이어야 합니다: {text}")))?;
    KstDate::parse_yyyymmdd(digits)
        .ok_or_else(|| ApiFailure::bad_request(format!("{label}은 올바른 날짜여야 합니다: {text}")))
}

fn parse_request(request: PatternSimilarRequest) -> Result<ParsedRequest, ApiFailure> {
    let min_score = request.min_score.unwrap_or(DEFAULT_MIN_SCORE);
    if !min_score.is_finite() || !(0.0..=100.0).contains(&min_score) {
        return Err(ApiFailure::bad_request("minScore는 0 이상 100 이하의 유한한 수여야 합니다"));
    }
    let max_results = request.max_results.unwrap_or(DEFAULT_MAX_RESULTS);
    if !(1..=MAX_RESULTS_LIMIT).contains(&max_results) {
        return Err(ApiFailure::bad_request(format!("maxResults는 1 이상 {MAX_RESULTS_LIMIT} 이하여야 합니다")));
    }
    let until_date = request
        .until_date
        .as_deref()
        .map(|raw| parse_iso_date(raw, "untilDate"))
        .transpose()?;

    let reference = match request.reference {
        PatternReferenceInput::Bars { code, start, end } => {
            let code = StockCode::parse(&code)
                .map_err(|_| ApiFailure::bad_request(format!("종목코드 형식이 아닙니다: {code}")))?;
            let start = parse_iso_date(&start, "기준 시작일")?;
            let end = parse_iso_date(&end, "기준 종료일")?;
            if start > end {
                return Err(ApiFailure::bad_request(format!("기준 시작일({start})이 종료일({end})보다 늦습니다")));
            }
            ParsedReference::Bars { code, start, end }
        }
        PatternReferenceInput::Features { code, name, start, end, market, exclude_self, bars, frame } => {
            let code = code
                .as_deref()
                .map(|raw| {
                    StockCode::parse(raw)
                        .map_err(|_| ApiFailure::bad_request(format!("종목코드 형식이 아닙니다: {raw}")))
                })
                .transpose()?;
            let start = start.as_deref().map(|raw| parse_iso_date(raw, "기준 시작일")).transpose()?;
            let end = end.as_deref().map(|raw| parse_iso_date(raw, "기준 종료일")).transpose()?;
            if let (Some(s), Some(e)) = (start, end)
                && s > e
            {
                return Err(ApiFailure::bad_request(format!("기준 시작일({s})이 종료일({e})보다 늦습니다")));
            }
            let domain_bars: Vec<BarFeatures> = bars.into_iter().map(Into::into).collect();
            let domain_frame: TrendFrame = frame.into();
            PatternRef::from_features(domain_bars.clone(), domain_frame, None)
                .map_err(|e| ApiFailure::bad_request(e.to_string()))?;
            ParsedReference::Features {
                code,
                name,
                start,
                end,
                market,
                exclude_self: exclude_self.unwrap_or(true),
                bars: domain_bars,
                frame: domain_frame,
            }
        }
    };

    Ok(ParsedRequest { reference, filters: request.filters.unwrap_or_default(), until_date, min_score, max_results })
}

fn normalize_f32(value: f32) -> u32 {
    if value == 0.0 { 0.0f32.to_bits() } else { value.to_bits() }
}

fn hash_optional_str(hasher: &mut Sha256, value: Option<&str>) {
    match value {
        Some(s) => {
            hasher.update([1u8]);
            hasher.update((s.len() as u64).to_le_bytes());
            hasher.update(s.as_bytes());
        }
        None => hasher.update([0u8]),
    }
}

fn hash_optional_date(hasher: &mut Sha256, value: Option<KstDate>) {
    match value {
        Some(d) => {
            hasher.update([1u8]);
            hasher.update(d.days_since_epoch().to_le_bytes());
        }
        None => hasher.update([0u8]),
    }
}

fn fingerprint(parsed: &ParsedRequest) -> [u8; 32] {
    let mut hasher = Sha256::new();
    match &parsed.reference {
        ParsedReference::Bars { code, start, end } => {
            hasher.update([b'B']);
            hasher.update(code.as_str().as_bytes());
            hasher.update(start.days_since_epoch().to_le_bytes());
            hasher.update(end.days_since_epoch().to_le_bytes());
        }
        ParsedReference::Features { code, name, start, end, market, exclude_self, bars, frame } => {
            hasher.update([b'F']);
            hash_optional_str(&mut hasher, code.as_ref().map(StockCode::as_str));
            hash_optional_str(&mut hasher, name.as_deref());
            hash_optional_date(&mut hasher, *start);
            hash_optional_date(&mut hasher, *end);
            let market_tag = match market {
                None => 0u8,
                Some(api::Market::Kospi) => 1u8,
                Some(api::Market::Kosdaq) => 2u8,
            };
            hasher.update([market_tag, u8::from(*exclude_self)]);
            hasher.update([
                frame.alignment as u8,
                (frame.slope20 as i8) as u8,
                (frame.slope60 as i8) as u8,
                frame.position as u8,
            ]);
            hasher.update((bars.len() as u32).to_le_bytes());
            for bar in bars {
                hasher.update(normalize_f32(bar.body).to_le_bytes());
                hasher.update(normalize_f32(bar.upper_tail).to_le_bytes());
                hasher.update(normalize_f32(bar.lower_tail).to_le_bytes());
                hasher.update(normalize_f32(bar.gap).to_le_bytes());
                hasher.update(normalize_f32(bar.vol_ratio).to_le_bytes());
                hasher.update(normalize_f32(bar.ma5_dist).to_le_bytes());
                hasher.update(normalize_f32(bar.ma20_dist).to_le_bytes());
                hasher.update([(bar.dir as i8) as u8]);
            }
        }
    }
    let f = &parsed.filters;
    let vol_tag = match f.vol {
        SimilarVolumeFilter::Off => 0u8,
        SimilarVolumeFilter::Similar => 1u8,
        SimilarVolumeFilter::Spike => 2u8,
    };
    let slope_tag = match f.slope {
        SimilarSlopeFilter::Off => 0u8,
        SimilarSlopeFilter::Same => 1u8,
    };
    let dir_tag = match f.dir {
        SimilarDirectionFilter::All => 0u8,
        SimilarDirectionFilter::Most => 1u8,
        SimilarDirectionFilter::Any => 2u8,
    };
    let period_tag = match f.period {
        SimilarPeriodFilter::All => 0u8,
        SimilarPeriodFilter::ThreeYears => 1u8,
        SimilarPeriodFilter::OneYear => 2u8,
        SimilarPeriodFilter::SixMonths => 3u8,
    };
    let scope_tag = match f.scope {
        SimilarScopeFilter::All => 0u8,
        SimilarScopeFilter::Market => 1u8,
        SimilarScopeFilter::SelfOnly => 2u8,
    };
    hasher.update([
        u8::from(f.align),
        u8::from(f.pos),
        u8::from(f.dtw),
        vol_tag,
        slope_tag,
        u8::from(f.slope60),
        u8::from(f.bar_position),
        dir_tag,
        period_tag,
        scope_tag,
    ]);
    hash_optional_date(&mut hasher, parsed.until_date);
    hasher.update(normalize_f32(parsed.min_score).to_le_bytes());
    hasher.update(parsed.max_results.to_le_bytes());
    hasher.finalize().into()
}

fn stopped(stop: Stop, limit: Duration) -> ApiFailure {
    match stop {
        Stop::Cancelled => ApiFailure::new(api::ApiErrorCode::Conflict, "새 검색이 들어와 이전 검색을 멈췄습니다"),
        Stop::TimeLimit => ApiFailure::bad_request(format!("검색 시간 한도 {}초를 넘어 검색을 멈췄습니다. 기간이나 종목 범위를 줄이세요", limit.as_secs())),
    }
}

struct ScratchColumns {
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
}

impl ScratchColumns {
    fn new() -> Self {
        Self { open: Vec::new(), high: Vec::new(), low: Vec::new(), close: Vec::new(), volume: Vec::new() }
    }

    fn load<'a>(&mut self, daily: &'a PeriodBars, stock: usize) -> &'a [u32] {
        let range = daily.range(stock);
        let len = range.len();
        self.open.clear();
        self.high.clear();
        self.low.clear();
        self.close.clear();
        self.volume.clear();
        self.open.reserve(len);
        self.high.reserve(len);
        self.low.reserve(len);
        self.close.reserve(len);
        self.volume.reserve(len);
        let col_open = daily.column(BarField::Open);
        let col_high = daily.column(BarField::High);
        let col_low = daily.column(BarField::Low);
        let col_close = daily.column(BarField::Close);
        let col_volume = daily.column(BarField::Volume);
        for at in range.clone() {
            self.open.push(col_open.at(at) as f64 / 100.0);
            self.high.push(col_high.at(at) as f64 / 100.0);
            self.low.push(col_low.at(at) as f64 / 100.0);
            self.close.push(col_close.at(at) as f64 / 100.0);
            self.volume.push(col_volume.at(at) as f64);
        }
        daily.cells(range)
    }
}

fn empty_stock_series() -> StockSeries {
    let cols = BarColumns::new(&[], &[], &[], &[], &[], &[]).expect("빈 봉 열은 언제나 유효하다");
    StockSeries::from_bars(&cols)
}

fn build_stock_series(daily: &PeriodBars, stock: usize, scratch: &mut ScratchColumns) -> StockSeries {
    let cells = scratch.load(daily, stock);
    match BarColumns::new(cells, &scratch.open, &scratch.high, &scratch.low, &scratch.close, &scratch.volume) {
        Ok(cols) => StockSeries::from_bars(&cols),
        Err(error) => {
            tracing::warn!(stock, %error, "유효하지 않은 일봉이 있어 패턴 인덱스에서 건너뜁니다");
            empty_stock_series()
        }
    }
}

fn build_index(edition: &Edition) -> PatternIndex {
    let stock_count = edition.stock_count();
    let Some(daily) = edition.period_bars(Period::Day) else {
        return PatternIndex::new(Vec::new());
    };
    let threads = std::thread::available_parallelism()
        .map(std::num::NonZeroUsize::get)
        .unwrap_or(1)
        .clamp(1, INDEX_BUILD_MAX_THREADS);

    if threads <= 1 || stock_count < INDEX_BUILD_PARALLEL_MIN_STOCKS {
        let mut scratch = ScratchColumns::new();
        let stocks = (0..stock_count).map(|s| build_stock_series(daily, s, &mut scratch)).collect();
        return PatternIndex::new(stocks);
    }

    let chunk_size = stock_count.div_ceil(threads);
    let chunks: Vec<Vec<StockSeries>> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(threads);
        let mut start = 0;
        while start < stock_count {
            let end = (start + chunk_size).min(stock_count);
            handles.push(scope.spawn(move || {
                let mut scratch = ScratchColumns::new();
                (start..end).map(|s| build_stock_series(daily, s, &mut scratch)).collect::<Vec<_>>()
            }));
            start = end;
        }
        handles.into_iter().map(|h| h.join().expect("인덱스 생성 스레드")).collect()
    });

    let mut stocks = Vec::with_capacity(stock_count);
    for chunk in chunks {
        stocks.extend(chunk);
    }
    PatternIndex::new(stocks)
}

fn find_bar_by_date(cells: &[u32], calendar: &[KstDate], target: KstDate) -> Option<usize> {
    cells.binary_search_by_key(&target, |&c| calendar[c as usize]).ok()
}

fn finite(v: f64) -> Option<f64> {
    v.is_finite().then_some(v)
}

struct StockBarIndicators {
    cells: Vec<u32>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume_u64: Vec<u64>,
    indicators: SeriesIndicators,
}

impl StockBarIndicators {
    fn compute(daily: &PeriodBars, stock: usize) -> Option<Self> {
        let range = daily.range(stock);
        let len = range.len();
        let cells = daily.cells(range.clone()).to_vec();
        let mut open = Vec::with_capacity(len);
        let mut high = Vec::with_capacity(len);
        let mut low = Vec::with_capacity(len);
        let mut close = Vec::with_capacity(len);
        let mut volume_f64 = Vec::with_capacity(len);
        let mut volume_u64 = Vec::with_capacity(len);
        let col_open = daily.column(BarField::Open);
        let col_high = daily.column(BarField::High);
        let col_low = daily.column(BarField::Low);
        let col_close = daily.column(BarField::Close);
        let col_volume = daily.column(BarField::Volume);
        for at in range {
            open.push(col_open.at(at) as f64 / 100.0);
            high.push(col_high.at(at) as f64 / 100.0);
            low.push(col_low.at(at) as f64 / 100.0);
            close.push(col_close.at(at) as f64 / 100.0);
            let vol = u64::try_from(col_volume.at(at)).unwrap_or(u64::MAX);
            volume_u64.push(vol);
            volume_f64.push(vol as f64);
        }
        let cols = BarColumns::new(&cells, &open, &high, &low, &close, &volume_f64).ok()?;
        let indicators = compute_series_indicators(&cols);
        Some(Self { cells, open, high, low, close, volume_u64, indicators })
    }

    fn slice(&self, calendar: &[KstDate], start_bar: usize, end_bar: usize) -> (Vec<PatternBar>, u32) {
        if start_bar > end_bar || end_bar >= self.cells.len() {
            return (Vec::new(), 0);
        }
        let slice_start = start_bar.saturating_sub(CONTEXT_BARS);
        let mut bars = Vec::with_capacity(end_bar - slice_start + 1);
        for i in slice_start..=end_bar {
            bars.push(PatternBar {
                date: calendar[self.cells[i] as usize].to_string(),
                open: self.open[i],
                high: self.high[i],
                low: self.low[i],
                close: self.close[i],
                volume: self.volume_u64[i],
                ma5: finite(self.indicators.ma5[i]),
                ma20: finite(self.indicators.ma20[i]),
                ma60: finite(self.indicators.ma60[i]),
                atr20: finite(self.indicators.atr20[i]),
                vma20: finite(self.indicators.vma20[i]),
            });
        }
        (bars, (start_bar - slice_start) as u32)
    }
}

struct ResolvedReference {
    pattern_ref: PatternRef,
    stock_index: Option<usize>,
    market: Option<api::Market>,
    bar_range: Option<(usize, usize)>,
    code: Option<String>,
    name: Option<String>,
    start: Option<String>,
    end: Option<String>,
}

fn resolve_reference(
    edition: &Edition,
    index: &PatternIndex,
    calendar: &[KstDate],
    reference: &ParsedReference,
) -> Result<ResolvedReference, ApiFailure> {
    match reference {
        ParsedReference::Bars { code, start, end } => {
            let Some(stock_idx) = edition.stock_position(code) else {
                return Err(ApiFailure::new(api::ApiErrorCode::NotFound, format!("메모리 판에 없는 종목입니다: {}", code.as_str())));
            };
            let Some((_, stock_name, market)) = edition.stock_info(stock_idx) else {
                return Err(ApiFailure::new(api::ApiErrorCode::NotFound, format!("메모리 판에 없는 종목입니다: {}", code.as_str())));
            };
            let Some(series) = index.stock(stock_idx) else {
                return Err(ApiFailure::new(api::ApiErrorCode::NotFound, format!("패턴 인덱스에 없는 종목입니다: {}", code.as_str())));
            };
            let Some(start_bar) = find_bar_by_date(series.cells(), calendar, *start) else {
                return Err(ApiFailure::new(api::ApiErrorCode::NotFound, format!("기준 시작일에 해당하는 일봉이 없습니다: {} ({start})", code.as_str())));
            };
            let Some(end_bar) = find_bar_by_date(series.cells(), calendar, *end) else {
                return Err(ApiFailure::new(api::ApiErrorCode::NotFound, format!("기준 종료일에 해당하는 일봉이 없습니다: {} ({end})", code.as_str())));
            };
            let pattern_ref = series
                .extract_ref(stock_idx, start_bar, end_bar)
                .map_err(|e| ApiFailure::bad_request(e.to_string()))?;
            Ok(ResolvedReference {
                pattern_ref,
                stock_index: Some(stock_idx),
                market: Some(market),
                bar_range: Some((start_bar, end_bar)),
                code: Some(code.as_str().to_string()),
                name: Some(stock_name.to_string()),
                start: Some(start.to_string()),
                end: Some(end.to_string()),
            })
        }
        ParsedReference::Features { code, name, start, end, market, exclude_self, bars, frame } => {
            let stock_index = code.and_then(|c| edition.stock_position(&c));
            let stock_info = stock_index.and_then(|idx| edition.stock_info(idx));
            let resolved_market = stock_info.map(|(_, _, m)| m).or(*market);
            let resolved_end_bar = stock_index
                .zip(*end)
                .and_then(|(idx, d)| find_bar_by_date(index.stock(idx)?.cells(), calendar, d));
            let location = if *exclude_self {
                stock_index
                    .zip(resolved_end_bar)
                    .map(|(stock_index, end_bar)| ReferenceLocation { stock_index, end_bar })
            } else {
                None
            };
            let pattern_ref = PatternRef::from_features(bars.clone(), *frame, location)
                .map_err(|e| ApiFailure::bad_request(e.to_string()))?;
            let bar_range = match (stock_index, *start, resolved_end_bar) {
                (Some(idx), Some(start_date), Some(end_bar)) => index
                    .stock(idx)
                    .and_then(|s| find_bar_by_date(s.cells(), calendar, start_date))
                    .filter(|&sb| sb <= end_bar && end_bar - sb + 1 == bars.len())
                    .map(|sb| (sb, end_bar)),
                _ => None,
            };
            Ok(ResolvedReference {
                pattern_ref,
                stock_index,
                market: resolved_market,
                bar_range,
                code: code.map(|c| c.as_str().to_string()),
                name: name.clone().or_else(|| stock_info.map(|(_, n, _)| n.to_string())),
                start: start.map(|d| d.to_string()),
                end: end.map(|d| d.to_string()),
            })
        }
    }
}

fn resolve_scope(
    edition: &Edition,
    scope: SimilarScopeFilter,
    reference_stock: Option<usize>,
    reference_market: Option<api::Market>,
) -> Result<StockScope, ApiFailure> {
    match scope {
        SimilarScopeFilter::All => Ok(StockScope::All),
        SimilarScopeFilter::SelfOnly => {
            let Some(stock_idx) = reference_stock else {
                return Err(ApiFailure::bad_request("이 종목만 범위는 메모리 판에 있는 기준 종목이 필요합니다"));
            };
            Ok(StockScope::Single(stock_idx))
        }
        SimilarScopeFilter::Market => {
            let Some(target_market) = reference_market else {
                return Err(ApiFailure::bad_request("같은 시장 범위는 기준 종목의 시장 정보가 필요합니다"));
            };
            let subset = (0..edition.stock_count())
                .filter(|&s| edition.stock_info(s).is_some_and(|(_, _, m)| m == target_market))
                .collect();
            Ok(StockScope::Subset(subset))
        }
    }
}

fn build_search_filters(
    filters: &SimilarWindowFilters,
    cell_range: Option<(u32, u32)>,
    stock_scope: StockScope,
) -> SearchFilters {
    SearchFilters {
        frame: FrameFilter {
            alignment: filters.align,
            slope20: matches!(filters.slope, SimilarSlopeFilter::Same),
            slope60: filters.slope60,
            bar_position: filters.bar_position,
        },
        match_ma_position: filters.pos,
        use_dtw: filters.dtw,
        volume: match filters.vol {
            SimilarVolumeFilter::Off => VolumeFilter::Off,
            SimilarVolumeFilter::Similar => VolumeFilter::Similar,
            SimilarVolumeFilter::Spike => VolumeFilter::Spike,
        },
        direction: match filters.dir {
            SimilarDirectionFilter::All => DirectionMatch::All,
            SimilarDirectionFilter::Most => DirectionMatch::AtLeast80Percent,
            SimilarDirectionFilter::Any => DirectionMatch::Any,
        },
        cell_range,
        stock_scope,
    }
}

fn compute(
    edition: &Edition,
    index: &PatternIndex,
    parsed: &ParsedRequest,
    should_stop: &(dyn Fn() -> Option<Stop> + Sync),
) -> Result<PatternSimilarResult, ComputeError> {
    let started = Instant::now();
    let calendar = edition.calendar();
    let Some(daily) = edition.period_bars(Period::Day) else {
        return Err(ComputeError::Api(ApiFailure::new(
            api::ApiErrorCode::ScreenerNotReady,
            "스크리너 일봉 판이 준비되지 않았습니다",
        )));
    };

    let resolved = resolve_reference(edition, index, calendar, &parsed.reference).map_err(ComputeError::Api)?;
    let stock_scope = resolve_scope(edition, parsed.filters.scope, resolved.stock_index, resolved.market)
        .map_err(ComputeError::Api)?;

    let mut stock_indicators: HashMap<usize, StockBarIndicators> = HashMap::new();
    let (ref_bars, ref_core_start_index) = match (resolved.stock_index, resolved.bar_range) {
        (Some(stock_idx), Some((start_bar, end_bar))) => {
            if let Some(ind) = StockBarIndicators::compute(daily, stock_idx) {
                let sliced = ind.slice(calendar, start_bar, end_bar);
                stock_indicators.insert(stock_idx, ind);
                sliced
            } else {
                (Vec::new(), 0)
            }
        }
        _ => (Vec::new(), 0),
    };

    let reference_summary = Arc::new(PatternReferenceSummary {
        code: resolved.code,
        name: resolved.name,
        start: resolved.start,
        end: resolved.end,
        bar_count: resolved.pattern_ref.len() as u32,
        frame: resolved.pattern_ref.frame().into(),
        features: resolved.pattern_ref.bars().iter().copied().map(Into::into).collect(),
        bars: ref_bars,
        core_start_index: ref_core_start_index,
    });

    let last_day = edition.last_day().map(|d| d.to_string());
    if calendar.is_empty() {
        return Ok(PatternSimilarResult {
            generation: edition.generation(),
            last_day,
            reference: reference_summary,
            scanned: PatternSearchStats { total: 0, passed_frame: 0, above_min_score: 0 },
            matches: Arc::new(Vec::new()),
            elapsed_ms: started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32,
        });
    }

    let until_cell = match parsed.until_date {
        Some(until) => {
            let count = calendar.partition_point(|&d| d <= until);
            if count == 0 {
                return Ok(PatternSimilarResult {
                    generation: edition.generation(),
                    last_day,
                    reference: reference_summary,
                    scanned: PatternSearchStats { total: 0, passed_frame: 0, above_min_score: 0 },
                    matches: Arc::new(Vec::new()),
                    elapsed_ms: started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32,
                });
            }
            count - 1
        }
        None => calendar.len() - 1,
    };

    let min_cell = match parsed.filters.period {
        SimilarPeriodFilter::All => 0,
        SimilarPeriodFilter::ThreeYears => until_cell.saturating_sub(THREE_YEARS_BARS),
        SimilarPeriodFilter::OneYear => until_cell.saturating_sub(ONE_YEAR_BARS),
        SimilarPeriodFilter::SixMonths => until_cell.saturating_sub(SIX_MONTHS_BARS),
    };
    let search_filters = build_search_filters(&parsed.filters, Some((min_cell as u32, until_cell as u32)), stock_scope);
    let scoring = ScoringConfig {
        min_score: parsed.min_score,
        max_results: parsed.max_results as usize,
        ..ScoringConfig::default()
    };

    let threads = std::thread::available_parallelism()
        .map(std::num::NonZeroUsize::get)
        .unwrap_or(1)
        .clamp(1, SEARCH_MAX_THREADS);
    let stop_reason = Mutex::new(None);
    let output = search_with_cancel(index, &resolved.pattern_ref, &search_filters, &scoring, threads, &|| match should_stop() {
        Some(stop) => {
            *locked(&stop_reason) = Some(stop);
            true
        }
        None => false,
    });

    let output = match output {
        Ok(out) => out,
        Err(PatternError::Cancelled) => {
            return Err(ComputeError::Stopped(locked(&stop_reason).unwrap_or(Stop::Cancelled)));
        }
        Err(error) => return Err(ComputeError::Api(ApiFailure::bad_request(error.to_string()))),
    };

    let mut matches = Vec::with_capacity(output.matches.len());
    for item in output.matches {
        let Some((code, name, _)) = edition.stock_info(item.stock_index) else {
            continue;
        };
        let Some(series) = index.stock(item.stock_index) else {
            continue;
        };
        let start_date = calendar[series.cells()[item.start_bar] as usize].to_string();
        let end_date = calendar[item.end_cell as usize].to_string();
        if !stock_indicators.contains_key(&item.stock_index)
            && let Some(ind) = StockBarIndicators::compute(daily, item.stock_index)
        {
            stock_indicators.insert(item.stock_index, ind);
        }
        let (bars, core_start_index) = stock_indicators
            .get(&item.stock_index)
            .map_or_else(|| (Vec::new(), 0), |ind| ind.slice(calendar, item.start_bar, item.end_bar));
        matches.push(PatternMatchItem {
            code: code.as_str().to_string(),
            name: name.to_string(),
            start: start_date,
            end: end_date,
            score: item.score,
            components: item.components.into(),
            dtw_shift: item.dtw_shift,
            dir_mismatches: item.dir_mismatches,
            frame: item.frame.into(),
            bars,
            core_start_index,
        });
    }

    Ok(PatternSimilarResult {
        generation: edition.generation(),
        last_day,
        reference: reference_summary,
        scanned: PatternSearchStats {
            total: output.stats.scanned,
            passed_frame: output.stats.passed_frame,
            above_min_score: output.stats.above_min_score,
        },
        matches: Arc::new(matches),
        elapsed_ms: started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32,
    })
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
    let owner = match (public, principal) {
        (Some(_), Some(Extension(principal))) => format!("account:{}", principal.key),
        (Some(_), None) => {
            return Err(ApiFailure::new(
                api::ApiErrorCode::SignedOut,
                "로그인한 뒤 유사 패턴을 검색할 수 있습니다",
            ));
        }
        (None, _) => request
            .session
            .as_deref()
            .filter(|s| !s.is_empty() && s.len() <= 64)
            .map_or_else(|| OPERATOR_LANE.to_string(), |s| format!("session:{s}")),
    };
    let edition = st.screener.current_edition().await?;
    Ok(Json(st.pattern.search(edition, request, &owner).await?))
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;

    use axum::http::{Request, StatusCode};
    use domain::{Ohlcv, Price, Volume};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;
    use crate::api::Market as Board;
    use crate::backtest_run::tests::{market, open_days};
    use crate::kiwoom::wire::{MillionWon, ScreenerListing};
    use crate::screener::store::{DayBar, Store, Write};

    fn load_edition(store: &Store) -> Arc<Edition> {
        Arc::new(Edition::load(store).unwrap())
    }

    fn bars_request(code: &str, start: KstDate, end: KstDate) -> PatternSimilarRequest {
        PatternSimilarRequest {
            reference: PatternReferenceInput::Bars {
                code: code.to_string(),
                start: start.to_string(),
                end: end.to_string(),
            },
            filters: Some(SimilarWindowFilters::default()),
            until_date: None,
            min_score: Some(0.0),
            max_results: None,
            session: None,
        }
    }

    fn filters_mut(req: &mut PatternSimilarRequest) -> &mut SimilarWindowFilters {
        req.filters.get_or_insert_with(SimilarWindowFilters::default)
    }

    fn walk_mixed_markets(stocks: usize, days: &[KstDate]) -> (tempfile::TempDir, Store) {
        let (dir, store) = market(stocks, days);
        let listing: Vec<ScreenerListing> = (0..stocks)
            .map(|i| {
                let code = StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap();
                let board = if i % 2 == 0 { Board::Kospi } else { Board::Kosdaq };
                ScreenerListing {
                    code,
                    name: format!("가상{}", code.as_str()),
                    listed_on: Some(days[0]),
                    excludable_as: vec![],
                    market: board,
                    listed_shares: NonZeroU64::new(1_000_000),
                }
            })
            .collect();
        store.replace_listing(&listing).unwrap();
        (dir, store)
    }

    fn synthetic_bars(seed: u64, days: &[KstDate]) -> Vec<DayBar> {
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut next = move |below: u64| {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) % below
        };
        let mut close = 500_000 + next(500_000);
        days.iter()
            .map(|&day| {
                let open = close;
                close = (close * (9_700 + next(601)) / 10_000).max(10_000);
                let high = open.max(close) * (10_000 + next(120)) / 10_000;
                let low = open.min(close) * (10_000 - next(120)) / 10_000;
                let centi = |v: u64| Price::from_centi(v).unwrap();
                let volume = 2_000 + next(500_000);
                DayBar {
                    day,
                    ohlcv: Ohlcv::try_new(centi(open), centi(high), centi(low), centi(close), Volume(volume)).unwrap(),
                    traded: MillionWon(volume * close / 100_000_000 + 1),
                }
            })
            .collect()
    }

    #[tokio::test]
    async fn bars_reference_returns_enriched_matches_and_context_bars() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
        let (_dir, store) = market(10, &days);
        let edition = load_edition(&store);
        let service = PatternService::default();

        let mut req = bars_request("300000", days[100], days[104]);
        filters_mut(&mut req).align = false;
        filters_mut(&mut req).dir = SimilarDirectionFilter::Any;
        req.min_score = Some(10.0);
        req.max_results = Some(10);

        let resp = service.search(edition.clone(), req, "op").await.unwrap();
        assert!(!resp.cached);
        assert_eq!(resp.generation, edition.generation());
        assert_eq!(resp.last_day.as_deref(), Some(days[139].to_string().as_str()));
        assert_eq!(resp.reference.code.as_deref(), Some("300000"));
        assert_eq!(resp.reference.name.as_deref(), Some("가상300000"));
        assert_eq!(resp.reference.bar_count, 5);
        assert_eq!(resp.reference.features.len(), 5);
        assert_eq!(resp.reference.core_start_index, CONTEXT_BARS as u32);
        assert_eq!(resp.reference.bars.len(), 5 + CONTEXT_BARS);
        assert_eq!(resp.reference.bars[CONTEXT_BARS].date, days[100].to_string());
        assert_eq!(resp.reference.bars.last().unwrap().date, days[104].to_string());
        assert!(resp.reference.bars.last().unwrap().ma5.is_some());
        assert!(resp.reference.bars.last().unwrap().ma20.is_some());
        assert!(resp.reference.bars.last().unwrap().ma60.is_some());
        assert!(resp.reference.bars.last().unwrap().atr20.is_some());
        assert!(resp.reference.bars.last().unwrap().vma20.is_some());

        assert!(!resp.matches.is_empty());
        assert!(resp.matches.len() <= 10);
        assert!(resp.scanned.total > 0);
        for m in resp.matches.iter() {
            assert_eq!(m.core_start_index, CONTEXT_BARS as u32);
            assert_eq!(m.bars.len(), 5 + CONTEXT_BARS);
            assert_eq!(m.bars[m.core_start_index as usize].date, m.start);
            assert_eq!(m.bars.last().unwrap().date, m.end);
            assert!(m.bars.last().unwrap().ma20.is_some());
        }
    }

    #[tokio::test]
    async fn features_reference_supports_existing_self_exclusion_and_missing_stock() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
        let (_dir, store) = market(8, &days);
        let edition = load_edition(&store);
        let service = PatternService::default();

        let mut seed_req = bars_request("300000", days[100], days[104]);
        filters_mut(&mut seed_req).align = false;
        filters_mut(&mut seed_req).dir = SimilarDirectionFilter::Any;
        seed_req.min_score = Some(0.0);
        let seed = service.search(edition.clone(), seed_req, "op").await.unwrap();

        let excluded_req = PatternSimilarRequest {
            reference: PatternReferenceInput::Features {
                code: Some("300000".into()),
                name: Some("저장종목".into()),
                start: Some(days[100].to_string()),
                end: Some(days[104].to_string()),
                market: None,
                exclude_self: Some(true),
                bars: seed.reference.features.clone(),
                frame: seed.reference.frame,
            },
            filters: Some(SimilarWindowFilters {
                align: false,
                dir: SimilarDirectionFilter::Any,
                scope: SimilarScopeFilter::SelfOnly,
                ..SimilarWindowFilters::default()
            }),
            until_date: None,
            min_score: Some(0.0),
            max_results: Some(20),
            session: None,
        };
        let excluded = service.search(edition.clone(), excluded_req, "op").await.unwrap();
        assert_eq!(excluded.reference.bars.len(), 5 + CONTEXT_BARS);
        assert!(excluded.matches.iter().all(|m| !(m.code == "300000" && m.end == days[104].to_string())));

        let included_req = PatternSimilarRequest {
            reference: PatternReferenceInput::Features {
                code: Some("300000".into()),
                name: None,
                start: Some(days[100].to_string()),
                end: Some(days[104].to_string()),
                market: None,
                exclude_self: Some(false),
                bars: seed.reference.features.clone(),
                frame: seed.reference.frame,
            },
            filters: Some(SimilarWindowFilters {
                align: false,
                dir: SimilarDirectionFilter::Any,
                scope: SimilarScopeFilter::SelfOnly,
                ..SimilarWindowFilters::default()
            }),
            until_date: None,
            min_score: Some(99.0),
            max_results: Some(5),
            session: None,
        };
        let included = service.search(edition.clone(), included_req, "op").await.unwrap();
        assert!(included.matches.iter().any(|m| m.code == "300000" && m.end == days[104].to_string() && m.score >= 99.9));

        let missing_stock_req = PatternSimilarRequest {
            reference: PatternReferenceInput::Features {
                code: Some("999999".into()),
                name: Some("상장폐지종목".into()),
                start: Some(days[100].to_string()),
                end: Some(days[104].to_string()),
                market: Some(Board::Kospi),
                exclude_self: Some(true),
                bars: seed.reference.features.clone(),
                frame: seed.reference.frame,
            },
            filters: Some(SimilarWindowFilters {
                align: false,
                dir: SimilarDirectionFilter::Any,
                scope: SimilarScopeFilter::Market,
                ..SimilarWindowFilters::default()
            }),
            until_date: None,
            min_score: Some(0.0),
            max_results: Some(10),
            session: None,
        };
        let missing = service.search(edition.clone(), missing_stock_req, "op").await.unwrap();
        assert_eq!(missing.reference.code.as_deref(), Some("999999"));
        assert_eq!(missing.reference.name.as_deref(), Some("상장폐지종목"));
        assert!(missing.reference.bars.is_empty());
        assert_eq!(missing.reference.core_start_index, 0);
        assert!(!missing.matches.is_empty());

        let no_code_req = PatternSimilarRequest {
            reference: PatternReferenceInput::Features {
                code: None,
                name: None,
                start: None,
                end: None,
                market: None,
                exclude_self: None,
                bars: seed.reference.features.clone(),
                frame: seed.reference.frame,
            },
            filters: Some(SimilarWindowFilters {
                align: false,
                dir: SimilarDirectionFilter::Any,
                ..SimilarWindowFilters::default()
            }),
            until_date: None,
            min_score: Some(0.0),
            max_results: Some(10),
            session: None,
        };
        let no_code = service.search(edition, no_code_req, "op").await.unwrap();
        assert!(no_code.reference.code.is_none());
        assert!(no_code.reference.bars.is_empty());
        assert!(!no_code.matches.is_empty());
    }

    #[tokio::test]
    async fn until_date_and_period_and_scope_filters_bound_results() {
        let days = open_days(KstDate::new(2023, 1, 2).unwrap(), 320);
        let (_dir, store) = walk_mixed_markets(10, &days);
        let edition = load_edition(&store);
        let service = PatternService::default();

        let mut early = bars_request("300000", days[280], days[284]);
        early.until_date = Some("2020-01-01".into());
        filters_mut(&mut early).align = false;
        filters_mut(&mut early).dir = SimilarDirectionFilter::Any;
        let early_resp = service.search(edition.clone(), early, "op").await.unwrap();
        assert_eq!(early_resp.scanned.total, 0);
        assert!(early_resp.matches.is_empty());

        let cutoff = days[200];
        let mut bounded = bars_request("300000", days[280], days[284]);
        bounded.until_date = Some(cutoff.to_string());
        filters_mut(&mut bounded).align = false;
        filters_mut(&mut bounded).dir = SimilarDirectionFilter::Any;
        let bounded_resp = service.search(edition.clone(), bounded, "op").await.unwrap();
        assert!(!bounded_resp.matches.is_empty());
        assert!(bounded_resp.matches.iter().all(|m| m.end <= cutoff.to_string()));

        let mut short_period = bars_request("300000", days[280], days[284]);
        filters_mut(&mut short_period).align = false;
        filters_mut(&mut short_period).dir = SimilarDirectionFilter::Any;
        filters_mut(&mut short_period).period = SimilarPeriodFilter::SixMonths;
        let short_resp = service.search(edition.clone(), short_period, "op").await.unwrap();
        let min_six_months = days[319 - SIX_MONTHS_BARS].to_string();
        assert!(short_resp.matches.iter().all(|m| m.end >= min_six_months));

        let mut all_period = bars_request("300000", days[280], days[284]);
        filters_mut(&mut all_period).align = false;
        filters_mut(&mut all_period).dir = SimilarDirectionFilter::Any;
        filters_mut(&mut all_period).period = SimilarPeriodFilter::All;
        let all_resp = service.search(edition.clone(), all_period, "op").await.unwrap();
        assert!(all_resp.scanned.total > short_resp.scanned.total);

        let mut one_year = bars_request("300000", days[280], days[284]);
        filters_mut(&mut one_year).align = false;
        filters_mut(&mut one_year).dir = SimilarDirectionFilter::Any;
        filters_mut(&mut one_year).period = SimilarPeriodFilter::OneYear;
        let one_year_resp = service.search(edition.clone(), one_year, "op").await.unwrap();
        assert!(one_year_resp.scanned.total >= short_resp.scanned.total);

        let mut three_years = bars_request("300000", days[280], days[284]);
        filters_mut(&mut three_years).align = false;
        filters_mut(&mut three_years).dir = SimilarDirectionFilter::Any;
        filters_mut(&mut three_years).period = SimilarPeriodFilter::ThreeYears;
        let three_years_resp = service.search(edition.clone(), three_years, "op").await.unwrap();
        assert_eq!(three_years_resp.scanned.total, all_resp.scanned.total);

        let mut market_scope = bars_request("300000", days[280], days[284]);
        filters_mut(&mut market_scope).align = false;
        filters_mut(&mut market_scope).dir = SimilarDirectionFilter::Any;
        filters_mut(&mut market_scope).scope = SimilarScopeFilter::Market;
        let market_resp = service.search(edition.clone(), market_scope, "op").await.unwrap();
        assert!(!market_resp.matches.is_empty());
        for m in market_resp.matches.iter() {
            let pos = edition.stock_position(&StockCode::parse(&m.code).unwrap()).unwrap();
            assert_eq!(edition.stock_info(pos).unwrap().2, Board::Kospi);
        }

        let mut self_scope = bars_request("300000", days[280], days[284]);
        filters_mut(&mut self_scope).align = false;
        filters_mut(&mut self_scope).dir = SimilarDirectionFilter::Any;
        filters_mut(&mut self_scope).scope = SimilarScopeFilter::SelfOnly;
        let self_resp = service.search(edition.clone(), self_scope, "op").await.unwrap();
        assert!(self_resp.matches.iter().all(|m| m.code == "300000"));

        let missing_self_err = service
            .search(
                edition,
                PatternSimilarRequest {
                    reference: PatternReferenceInput::Features {
                        code: Some("999999".into()),
                        name: None,
                        start: None,
                        end: None,
                        market: None,
                        exclude_self: Some(true),
                        bars: all_resp.reference.features.clone(),
                        frame: all_resp.reference.frame,
                    },
                    filters: Some(SimilarWindowFilters {
                        scope: SimilarScopeFilter::SelfOnly,
                        ..SimilarWindowFilters::default()
                    }),
                    until_date: None,
                    min_score: None,
                    max_results: None,
                    session: None,
                },
                "op",
            )
            .await
            .unwrap_err()
            .into_body();
        assert_eq!(missing_self_err.code, api::ApiErrorCode::BadRequest);
    }

    #[tokio::test]
    async fn dtw_volume_direction_and_ma_position_filters_affect_components() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 160);
        let (_dir, store) = market(10, &days);
        let edition = load_edition(&store);
        let service = PatternService::default();

        let mut base = bars_request("300000", days[100], days[104]);
        filters_mut(&mut base).align = false;
        filters_mut(&mut base).dir = SimilarDirectionFilter::Any;
        filters_mut(&mut base).pos = true;
        filters_mut(&mut base).vol = SimilarVolumeFilter::Similar;
        filters_mut(&mut base).dtw = true;
        base.min_score = Some(0.0);
        let resp = service.search(edition.clone(), base, "op").await.unwrap();
        assert!(!resp.matches.is_empty());
        assert!(resp.matches.iter().all(|m| m.components.ma_position.is_some() && m.components.volume.is_some()));

        let mut strict_dir = bars_request("300000", days[100], days[104]);
        filters_mut(&mut strict_dir).align = false;
        filters_mut(&mut strict_dir).dir = SimilarDirectionFilter::All;
        strict_dir.min_score = Some(0.0);
        let strict_resp = service.search(edition, strict_dir, "op").await.unwrap();
        assert!(strict_resp.matches.iter().all(|m| m.dir_mismatches == 0));
    }

    #[tokio::test]
    async fn cache_ignores_session_and_invalidates_on_new_generation() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
        let (_dir, store) = market(6, &days);
        let service = PatternService::default();
        let before = load_edition(&store);

        let mut req_a = bars_request("300000", days[100], days[104]);
        req_a.session = Some("tab-a".into());
        filters_mut(&mut req_a).align = false;
        filters_mut(&mut req_a).dir = SimilarDirectionFilter::Any;
        let first = service.search(before.clone(), req_a.clone(), "session:tab-a").await.unwrap();
        assert!(!first.cached);
        assert_eq!(service.cached_count(), 1);

        let mut req_b = req_a.clone();
        req_b.session = Some("tab-b".into());
        let second = service.search(before.clone(), req_b, "session:tab-b").await.unwrap();
        assert!(second.cached);
        assert!(Arc::ptr_eq(&first.matches, &second.matches));
        assert!(Arc::ptr_eq(&first.reference, &second.reference));

        let more = open_days(days.last().unwrap().add_days(1), 5);
        let code = StockCode::parse("300000").unwrap();
        store.write(&[Write::Extend { code, bars: synthetic_bars(77, &more), reached_origin: true }]).unwrap();
        store.extend_calendar(&more).unwrap();
        store.set_last_day(*more.last().unwrap()).unwrap();
        let after = load_edition(&store);
        assert!(after.generation() > before.generation());

        let third = service.search(after.clone(), req_a, "session:tab-a").await.unwrap();
        assert!(!third.cached);
        assert_eq!(third.generation, after.generation());
        assert_eq!(third.last_day.as_deref(), Some(more[4].to_string().as_str()));
    }

    #[tokio::test]
    async fn newer_same_owner_cancels_older_and_timeout_is_not_cached() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
        let (_dir, store) = market(6, &days);
        let edition = load_edition(&store);

        let strict = PatternService::new(1, Duration::ZERO);
        let mut req = bars_request("300000", days[100], days[104]);
        filters_mut(&mut req).align = false;
        filters_mut(&mut req).dir = SimilarDirectionFilter::Any;
        let err = strict.search(edition.clone(), req.clone(), "op").await.unwrap_err().into_body();
        assert_eq!(err.code, api::ApiErrorCode::BadRequest);
        assert!(err.message.contains("검색 시간 한도"));
        assert_eq!(strict.cached_count(), 0);

        let service = Arc::new(PatternService::new(1, TIME_LIMIT));
        let held = service.permits.acquire().await.unwrap();
        let older = tokio::spawn({
            let (service, edition, req) = (service.clone(), edition.clone(), req.clone());
            async move { service.search(edition, req, "same").await }
        });
        let lane = service.lane("same");
        let older_flag = loop {
            if let Some(flag) = locked(&lane.current).clone() {
                break flag;
            }
            tokio::task::yield_now().await;
        };
        let mut newer_req = req.clone();
        newer_req.max_results = Some(15);
        let newer = tokio::spawn({
            let (service, edition) = (service.clone(), edition.clone());
            async move { service.search(edition, newer_req, "same").await }
        });
        while !older_flag.load(Ordering::SeqCst) {
            tokio::task::yield_now().await;
        }
        drop(held);

        let older_err = older.await.unwrap().unwrap_err().into_body();
        assert_eq!(older_err.code, api::ApiErrorCode::Conflict);
        let newer_resp = newer.await.unwrap().unwrap();
        assert!(!newer_resp.cached);
        assert_eq!(service.cached_count(), 1);
        let retry_old = service.search(edition.clone(), req.clone(), "other").await.unwrap();
        assert!(!retry_old.cached);

        let held_again = service.permits.acquire().await.unwrap();
        let mut slow_req = req.clone();
        slow_req.max_results = Some(12);
        let slow = tokio::spawn({
            let (service, edition) = (service.clone(), edition.clone());
            async move { service.search(edition, slow_req, "same").await }
        });
        let slow_flag = loop {
            if let Some(flag) = locked(&lane.current).clone() {
                break flag;
            }
            tokio::task::yield_now().await;
        };
        let cached_hit = service.search(edition, req, "same").await.unwrap();
        assert!(cached_hit.cached);
        assert!(slow_flag.load(Ordering::SeqCst));
        drop(held_again);
        let slow_err = slow.await.unwrap().unwrap_err().into_body();
        assert_eq!(slow_err.code, api::ApiErrorCode::Conflict);
    }

    #[tokio::test]
    async fn validation_and_not_found_errors_return_expected_codes() {
        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
        let (_dir, store) = market(4, &days);
        let edition = load_edition(&store);
        let service = PatternService::default();

        let unknown_stock = service
            .search(edition.clone(), bars_request("999999", days[100], days[104]), "op")
            .await
            .unwrap_err()
            .into_body();
        assert_eq!(unknown_stock.code, api::ApiErrorCode::NotFound);

        let missing_bar_day = service
            .search(edition.clone(), bars_request("300000", KstDate::new(2024, 1, 6).unwrap(), days[104]), "op")
            .await
            .unwrap_err()
            .into_body();
        assert_eq!(missing_bar_day.code, api::ApiErrorCode::NotFound);

        let too_short = service
            .search(edition.clone(), bars_request("300000", days[100], days[101]), "op")
            .await
            .unwrap_err()
            .into_body();
        assert_eq!(too_short.code, api::ApiErrorCode::BadRequest);

        let insufficient_history = service
            .search(edition.clone(), bars_request("300000", days[0], days[4]), "op")
            .await
            .unwrap_err()
            .into_body();
        assert_eq!(insufficient_history.code, api::ApiErrorCode::BadRequest);

        let mut bad_score = bars_request("300000", days[100], days[104]);
        bad_score.min_score = Some(120.0);
        assert_eq!(service.search(edition.clone(), bad_score, "op").await.unwrap_err().into_body().code, api::ApiErrorCode::BadRequest);

        let mut bad_until = bars_request("300000", days[100], days[104]);
        bad_until.until_date = Some("2024-02-30".into());
        assert_eq!(service.search(edition.clone(), bad_until, "op").await.unwrap_err().into_body().code, api::ApiErrorCode::BadRequest);

        let mut bad_max = bars_request("300000", days[100], days[104]);
        bad_max.max_results = Some(51);
        assert_eq!(service.search(edition, bad_max, "op").await.unwrap_err().into_body().code, api::ApiErrorCode::BadRequest);
    }

    #[tokio::test]
    async fn http_route_enforces_public_login_and_empty_store_readiness() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let store = Store::open(&dir.path().join("empty.duckdb")).unwrap();
        let clock = crate::clock::Clock::system();
        let symbols = Arc::new(crate::symbols::SymbolDirectory::default());
        let transport: Arc<dyn crate::kiwoom::transport::Transport> = Arc::new(DummyTransport);
        let auth = crate::kiwoom::auth::KiwoomAuth::new(
            crate::config::Secret::new("k".into()),
            crate::config::Secret::new("s".into()),
            None,
        );
        let rest = crate::kiwoom::rest::KiwoomRest::new(transport, auth, clock.clone());
        let (stream, _desired) = crate::kiwoom::stream::KiwoomStream::detached();
        let (_events_tx, events_rx) = tokio::sync::mpsc::channel(8);
        let state = crate::app::application(crate::app::ApplicationInputs {
            rest,
            clock,
            symbols,
            db,
            screener_store: store,
            stream: (stream, events_rx),
            static_dir: dir.path().to_path_buf(),
            screener_update_on_connect: false,
        });

        let payload = serde_json::json!({
            "ref": { "kind": "bars", "code": "005930", "start": "2024-03-04", "end": "2024-03-08" }
        })
        .to_string();

        let public_app = routes()
            .route_layer(Extension(PublicRoute))
            .with_state(state.clone());
        let unauth = public_app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/patterns/similar")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);
        let unauth_json: serde_json::Value = serde_json::from_slice(&unauth.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(unauth_json["error"]["code"], "signed_out");

        let operator_app = routes().with_state(state);
        let empty = operator_app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/patterns/similar")
                    .header("content-type", "application/json")
                    .body(Body::from(payload))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(empty.status(), StatusCode::CONFLICT);
        let empty_json: serde_json::Value = serde_json::from_slice(&empty.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(empty_json["error"]["code"], "screener_not_ready");

        let days = open_days(KstDate::new(2024, 1, 2).unwrap(), 140);
        let (_market_dir, populated) = market(4, &days);
        let db2 = crate::db::AppDb::open(&dir.path().join("vally2.db")).await.unwrap();
        let clock2 = crate::clock::Clock::system();
        let transport2: Arc<dyn crate::kiwoom::transport::Transport> = Arc::new(DummyTransport);
        let auth2 = crate::kiwoom::auth::KiwoomAuth::new(
            crate::config::Secret::new("k".into()),
            crate::config::Secret::new("s".into()),
            None,
        );
        let rest2 = crate::kiwoom::rest::KiwoomRest::new(transport2, auth2, clock2.clone());
        let (stream2, _desired2) = crate::kiwoom::stream::KiwoomStream::detached();
        let (_events_tx2, events_rx2) = tokio::sync::mpsc::channel(8);
        let ready_state = crate::app::application(crate::app::ApplicationInputs {
            rest: rest2,
            clock: clock2,
            symbols: Arc::new(crate::symbols::SymbolDirectory::default()),
            db: db2,
            screener_store: populated,
            stream: (stream2, events_rx2),
            static_dir: dir.path().to_path_buf(),
            screener_update_on_connect: false,
        });
        let ready_app = routes().with_state(ready_state);

        let omitted_filters = serde_json::json!({
            "ref": {
                "kind": "bars",
                "code": "300000",
                "start": days[100].to_string(),
                "end": days[104].to_string()
            }
        })
        .to_string();
        let ok_omitted = ready_app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/patterns/similar")
                    .header("content-type", "application/json")
                    .body(Body::from(omitted_filters))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_omitted.status(), StatusCode::OK);
        let omitted_json: serde_json::Value = serde_json::from_slice(&ok_omitted.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(omitted_json["cached"], false);

        let null_filters = serde_json::json!({
            "ref": {
                "kind": "bars",
                "code": "300000",
                "start": days[100].to_string(),
                "end": days[104].to_string()
            },
            "filters": null
        })
        .to_string();
        let ok_null = ready_app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/patterns/similar")
                    .header("content-type", "application/json")
                    .body(Body::from(null_filters))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_null.status(), StatusCode::OK);
        let null_json: serde_json::Value = serde_json::from_slice(&ok_null.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(null_json["cached"], true);
    }

    struct DummyTransport;

    impl crate::kiwoom::transport::Transport for DummyTransport {
        fn send(
            &self,
            _req: crate::kiwoom::transport::HttpRequest,
        ) -> futures::future::BoxFuture<'static, Result<crate::kiwoom::transport::HttpResponse, crate::kiwoom::transport::TransportError>> {
            Box::pin(async { Err(crate::kiwoom::transport::TransportError::refused()) })
        }
    }
}
