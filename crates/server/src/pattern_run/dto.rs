use std::sync::Arc;

pub use pattern::{
    Alignment as PatternAlignment,
    BarFeatures as PatternBarFeature,
    BarPosition as PatternBarPosition,
    CandleDirection as PatternCandleDirection,
    ComponentScores as PatternComponentScores,
    Slope as PatternSlope,
    TrendFrame as PatternTrendFrame,
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{self, ExcludeKind, KstDate, SimilarWindowFilters};

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum PatternReferenceInput {
    Bars {
        code: String,
        start: KstDate,
        end: KstDate,
        #[serde(default, rename = "barCount")]
        #[ts(optional)]
        bar_count: Option<u32>,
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
        start: Option<KstDate>,
        #[serde(default)]
        #[ts(optional)]
        end: Option<KstDate>,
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
    pub until_date: Option<KstDate>,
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternBar {
    pub date: KstDate,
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

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternReferenceSummary {
    pub code: Option<String>,
    pub name: Option<String>,
    pub start: Option<KstDate>,
    pub end: Option<KstDate>,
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
    pub start: KstDate,
    pub end: KstDate,
    pub score: f32,
    pub components: PatternComponentScores,
    pub dtw_shift: u8,
    pub dir_mismatches: u8,
    pub frame: PatternTrendFrame,
    pub bars: Vec<PatternBar>,
    pub core_start_index: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatternSimilarResponse {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<ExcludeKind>>", optional)]
    pub exclude: Vec<ExcludeKind>,
    #[ts(type = "number")]
    pub generation: u64,
    pub last_day: Option<KstDate>,
    pub reference: Arc<PatternReferenceSummary>,
    pub scanned: PatternSearchStats,
    pub matches: Arc<Vec<PatternMatchItem>>,
    pub elapsed_ms: u32,
    pub cached: bool,
}

pub(super) struct PatternSimilarResult {
    pub exclude: Vec<ExcludeKind>,
    pub generation: u64,
    pub last_day: Option<KstDate>,
    pub reference: Arc<PatternReferenceSummary>,
    pub scanned: PatternSearchStats,
    pub matches: Arc<Vec<PatternMatchItem>>,
    pub elapsed_ms: u32,
}

impl PatternSimilarResult {
    pub(super) fn to_response(&self, cached: bool) -> PatternSimilarResponse {
        PatternSimilarResponse {
            exclude: self.exclude.clone(),
            generation: self.generation,
            last_day: self.last_day,
            reference: self.reference.clone(),
            scanned: self.scanned,
            matches: self.matches.clone(),
            elapsed_ms: self.elapsed_ms,
            cached,
        }
    }
}
