use std::hash::{Hash, Hasher};

use domain::{KstDate, StockCode};
use pattern::{BarFeatures, PatternRef};
use sha2::{Digest, Sha256};

use super::dto::{PatternReferenceInput, PatternSimilarRequest};
use super::{DEFAULT_MAX_RESULTS, DEFAULT_MIN_SCORE, MAX_RESULTS_LIMIT};
use crate::api::{self, SimilarWindowFilters};
use crate::http::ApiFailure;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct CanonicalF32(u32);

impl CanonicalF32 {
    pub(super) fn from_f32(value: f32) -> Self {
        Self(if value == 0.0 { 0.0f32.to_bits() } else { value.to_bits() })
    }
}

fn hash_bar_features<H: Hasher>(bar: &BarFeatures, state: &mut H) {
    let BarFeatures { body, upper_tail, lower_tail, gap, vol_ratio, ma5_dist, ma20_dist, dir } = *bar;
    CanonicalF32::from_f32(body).hash(state);
    CanonicalF32::from_f32(upper_tail).hash(state);
    CanonicalF32::from_f32(lower_tail).hash(state);
    CanonicalF32::from_f32(gap).hash(state);
    CanonicalF32::from_f32(vol_ratio).hash(state);
    CanonicalF32::from_f32(ma5_dist).hash(state);
    CanonicalF32::from_f32(ma20_dist).hash(state);
    dir.hash(state);
}

pub(super) struct HashablePatternRef(pub(super) PatternRef);

impl Hash for HashablePatternRef {
    fn hash<H: Hasher>(&self, state: &mut H) {
        let bars = self.0.bars();
        bars.len().hash(state);
        for bar in bars {
            hash_bar_features(bar, state);
        }
        self.0.frame().hash(state);
    }
}

#[derive(Hash)]
pub(super) enum ParsedReference {
    Bars {
        code: StockCode,
        start: KstDate,
        end: KstDate,
        bar_count: Option<u32>,
    },
    Features {
        code: Option<StockCode>,
        name: Option<String>,
        start: Option<KstDate>,
        end: Option<KstDate>,
        market: Option<api::Market>,
        exclude_self: bool,
        pattern_ref: HashablePatternRef,
    },
}

#[derive(Hash)]
pub(super) struct ParsedRequest {
    pub reference: ParsedReference,
    pub filters: SimilarWindowFilters,
    pub until_date: Option<KstDate>,
    min_score_key: CanonicalF32,
    pub max_results: u32,
}

impl ParsedRequest {
    pub(super) fn min_score(&self) -> f32 {
        f32::from_bits(self.min_score_key.0)
    }
}

pub(super) fn parse_request(request: PatternSimilarRequest) -> Result<ParsedRequest, ApiFailure> {
    let min_score = request.min_score.unwrap_or(DEFAULT_MIN_SCORE);
    if !min_score.is_finite() || !(0.0..=100.0).contains(&min_score) {
        return Err(ApiFailure::bad_request("minScore는 0 이상 100 이하의 유한한 수여야 합니다"));
    }
    let max_results = request.max_results.unwrap_or(DEFAULT_MAX_RESULTS);
    if !(1..=MAX_RESULTS_LIMIT).contains(&max_results) {
        return Err(ApiFailure::bad_request(format!("maxResults는 1 이상 {MAX_RESULTS_LIMIT} 이하여야 합니다")));
    }
    let until_date = request.until_date.map(|d| d.0);
    let filters = request.filters.unwrap_or_default();
    if filters.exclude.iter().flatten().any(|kind| kind.is_status()) {
        return Err(ApiFailure::bad_request("exclude에는 종목 종류만 넣을 수 있습니다"));
    }

    let reference = match request.reference {
        PatternReferenceInput::Bars { code, start, end, bar_count } => {
            let code = StockCode::parse(&code)
                .map_err(|_| ApiFailure::bad_request(format!("종목코드 형식이 아닙니다: {code}")))?;
            if start.0 > end.0 {
                return Err(ApiFailure::bad_request(format!("기준 시작일({})이 종료일({})보다 늦습니다", start.0, end.0)));
            }
            ParsedReference::Bars { code, start: start.0, end: end.0, bar_count }
        }
        PatternReferenceInput::Features { code, name, start, end, market, exclude_self, bars, frame } => {
            let code = code
                .as_deref()
                .map(|raw| {
                    StockCode::parse(raw)
                        .map_err(|_| ApiFailure::bad_request(format!("종목코드 형식이 아닙니다: {raw}")))
                })
                .transpose()?;
            let start = start.map(|d| d.0);
            let end = end.map(|d| d.0);
            if let (Some(s), Some(e)) = (start, end)
                && s > e
            {
                return Err(ApiFailure::bad_request(format!("기준 시작일({s})이 종료일({e})보다 늦습니다")));
            }
            let validated = PatternRef::from_features(bars, frame, None)
                .map_err(|e| ApiFailure::bad_request(e.to_string()))?;
            ParsedReference::Features {
                code,
                name,
                start,
                end,
                market,
                exclude_self: exclude_self.unwrap_or(true),
                pattern_ref: HashablePatternRef(validated),
            }
        }
    };

    Ok(ParsedRequest {
        reference,
        filters,
        until_date,
        min_score_key: CanonicalF32::from_f32(min_score),
        max_results,
    })
}

struct Sha256Hasher(Sha256);

impl Sha256Hasher {
    fn new() -> Self {
        Self(Sha256::new())
    }

    fn finalize(self) -> [u8; 32] {
        self.0.finalize().into()
    }
}

impl Hasher for Sha256Hasher {
    fn finish(&self) -> u64 {
        unreachable!("Sha256Hasher는 finalize로 32바이트 다이제스트를 읽는다")
    }

    fn write(&mut self, bytes: &[u8]) {
        self.0.update(bytes);
    }
}

pub(super) fn fingerprint(parsed: &ParsedRequest) -> [u8; 32] {
    let mut hasher = Sha256Hasher::new();
    parsed.hash(&mut hasher);
    hasher.finalize()
}