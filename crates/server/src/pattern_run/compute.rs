use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use domain::{KstDate, Period};
use pattern::{
    DirectionMatch, FrameFilter, PatternError, PatternIndex, PatternRef, ReferenceLocation,
    ScoringConfig, SearchFilters, StockScope, VolumeFilter, search_with_cancel,
};

use super::dto::{PatternMatchItem, PatternReferenceSummary, PatternSearchStats, PatternSimilarResult};
use super::index::StockBarIndicators;
use super::request::{ParsedReference, ParsedRequest};
use super::{FIVE_YEARS_BARS, ONE_YEAR_BARS, SEARCH_MAX_THREADS, THREE_YEARS_BARS, TWO_YEARS_BARS};
use crate::api::{
    self, SimilarDirectionFilter, SimilarPeriodFilter, SimilarScopeFilter, SimilarSlopeFilter,
    SimilarVolumeFilter, SimilarWindowFilters,
};
use crate::compute_gate::{Stop, locked};
use crate::http::ApiFailure;
use crate::screener::memory::Edition;

pub(super) enum ComputeError {
    Stopped(Stop),
    Api(ApiFailure),
}

struct ResolvedReference {
    pattern_ref: PatternRef,
    stock_index: Option<usize>,
    market: Option<api::Market>,
    bar_range: Option<(usize, usize)>,
    code: Option<String>,
    name: Option<String>,
    start: Option<api::KstDate>,
    end: Option<api::KstDate>,
}

fn find_bar_by_date(cells: &[u32], calendar: &[KstDate], target: KstDate) -> Option<usize> {
    cells.binary_search_by_key(&target, |&c| calendar[c as usize]).ok()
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
                start: Some(api::KstDate(*start)),
                end: Some(api::KstDate(*end)),
            })
        }
        ParsedReference::Features { code, name, start, end, market, exclude_self, pattern_ref } => {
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
            let resolved_ref = pattern_ref.0.clone().with_location(location);
            let bar_range = match (stock_index, *start, resolved_end_bar) {
                (Some(idx), Some(start_date), Some(end_bar)) => index
                    .stock(idx)
                    .and_then(|s| find_bar_by_date(s.cells(), calendar, start_date))
                    .filter(|&sb| sb <= end_bar && end_bar - sb + 1 == resolved_ref.len())
                    .map(|sb| (sb, end_bar)),
                _ => None,
            };
            Ok(ResolvedReference {
                pattern_ref: resolved_ref,
                stock_index,
                market: resolved_market,
                bar_range,
                code: code.map(|c| c.as_str().to_string()),
                name: name.clone().or_else(|| stock_info.map(|(_, n, _)| n.to_string())),
                start: start.map(api::KstDate),
                end: end.map(api::KstDate),
            })
        }
    }
}

fn resolve_scope(
    edition: &Edition,
    filters: &SimilarWindowFilters,
    reference_stock: Option<usize>,
    reference_market: Option<api::Market>,
) -> Result<StockScope, ApiFailure> {
    let searched = |within: &dyn Fn(api::Market) -> bool| {
        (0..edition.stock_count())
            .filter(|&s| edition.stock_info(s).is_some_and(|(_, _, m)| within(m)) && !edition.is_any_kind(s, &filters.exclude))
            .collect()
    };
    match filters.scope {
        SimilarScopeFilter::All if filters.exclude.is_empty() => Ok(StockScope::All),
        SimilarScopeFilter::All => Ok(StockScope::Subset(searched(&|_| true))),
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
            Ok(StockScope::Subset(searched(&|market| market == target_market)))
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

fn empty_result(
    edition: &Edition,
    last_day: Option<api::KstDate>,
    reference: Arc<PatternReferenceSummary>,
    started: Instant,
) -> PatternSimilarResult {
    PatternSimilarResult {
        generation: edition.generation(),
        last_day,
        reference,
        scanned: PatternSearchStats { total: 0, passed_frame: 0, above_min_score: 0 },
        matches: Arc::new(Vec::new()),
        elapsed_ms: started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32,
    }
}

fn resolve_until_cell(calendar: &[KstDate], until_date: Option<KstDate>) -> Option<usize> {
    if calendar.is_empty() {
        return None;
    }
    match until_date {
        Some(until) => calendar.partition_point(|&d| d <= until).checked_sub(1),
        None => Some(calendar.len() - 1),
    }
}

pub(super) fn compute(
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
            "조건검색 일봉 판이 준비되지 않았습니다",
        )));
    };

    let resolved = resolve_reference(edition, index, calendar, &parsed.reference).map_err(ComputeError::Api)?;
    let stock_scope = resolve_scope(edition, &parsed.filters, resolved.stock_index, resolved.market)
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
        frame: resolved.pattern_ref.frame(),
        features: resolved.pattern_ref.bars().to_vec(),
        bars: ref_bars,
        core_start_index: ref_core_start_index,
    });

    let last_day = edition.last_day().map(api::KstDate);
    let Some(until_cell) = resolve_until_cell(calendar, parsed.until_date) else {
        return Ok(empty_result(edition, last_day, reference_summary, started));
    };

    let min_cell = match parsed.filters.period {
        SimilarPeriodFilter::OneYear => until_cell.saturating_sub(ONE_YEAR_BARS),
        SimilarPeriodFilter::TwoYears => until_cell.saturating_sub(TWO_YEARS_BARS),
        SimilarPeriodFilter::ThreeYears => until_cell.saturating_sub(THREE_YEARS_BARS),
        SimilarPeriodFilter::FiveYears => until_cell.saturating_sub(FIVE_YEARS_BARS),
    };
    let search_filters = build_search_filters(&parsed.filters, Some((min_cell as u32, until_cell as u32)), stock_scope);
    let scoring = ScoringConfig {
        min_score: parsed.min_score(),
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
        let start_date = api::KstDate(calendar[series.cells()[item.start_bar] as usize]);
        let end_date = api::KstDate(calendar[item.end_cell as usize]);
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
            components: item.components,
            dtw_shift: item.dtw_shift,
            dir_mismatches: item.dir_mismatches,
            frame: item.frame,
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