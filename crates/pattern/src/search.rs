use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;

use crate::index::{PatternIndex, StockSeries};
use crate::score::PreparedQuery;
use crate::types::{
    MIN_FRAME_BARS, PatternError, PatternMatch, PatternRef, ReferenceLocation, ScoringConfig,
    SearchFilters, SearchOutput, SearchStats, StockScope,
};

const PARALLEL_MIN_STOCKS: usize = 64;
const WORKER_CHUNK_STOCKS: usize = 16;
const MAX_WORKER_THREADS: usize = 256;

struct ScanContext<'a> {
    stocks: &'a [StockSeries],
    prepared: &'a PreparedQuery,
    ref_loc: Option<ReferenceLocation>,
    cell_range: Option<(u32, u32)>,
    excluded_cells: Option<(u32, u32)>,
    sep: usize,
    max_per_stock: usize,
}

pub fn search(
    index: &PatternIndex,
    query: &PatternRef,
    filters: &SearchFilters,
    scoring: &ScoringConfig,
) -> Result<SearchOutput, PatternError> {
    search_with_cancel(index, query, filters, scoring, 1, &|| false)
}

pub fn search_with_cancel(
    index: &PatternIndex,
    query: &PatternRef,
    filters: &SearchFilters,
    scoring: &ScoringConfig,
    threads: usize,
    should_stop: &dyn Fn() -> bool,
) -> Result<SearchOutput, PatternError> {
    let prepared = PreparedQuery::new(query, filters, scoring)?;
    if let Some((start, end)) = filters.cell_range
        && start > end
    {
        return Err(PatternError::InvalidCellRange { start, end });
    }
    if should_stop() {
        return Err(PatternError::Cancelled);
    }

    let stock_indices = resolve_stock_scope(index.stocks().len(), &filters.stock_scope)?;
    let ctx = ScanContext {
        stocks: index.stocks(),
        prepared: &prepared,
        ref_loc: query.location(),
        cell_range: filters.cell_range,
        excluded_cells: filters.excluded_cells,
        sep: prepared.window_len().max(scoring.min_separation_bars),
        max_per_stock: scoring.max_per_stock,
    };
    let max_useful_threads =
        stock_indices.len().div_ceil(WORKER_CHUNK_STOCKS).clamp(1, MAX_WORKER_THREADS);
    let worker_threads = threads.clamp(1, max_useful_threads);

    let (candidates, stats) = if worker_threads > 1 && stock_indices.len() >= PARALLEL_MIN_STOCKS {
        scan_parallel(&ctx, &stock_indices, worker_threads, should_stop)?
    } else {
        scan_sequential(&ctx, &stock_indices, should_stop)?
    };

    let matches = deduplicate_nms(candidates, prepared.window_len(), scoring);
    Ok(SearchOutput { matches, stats })
}

pub fn deduplicate_nms(
    mut candidates: Vec<PatternMatch>,
    window_bars: usize,
    scoring: &ScoringConfig,
) -> Vec<PatternMatch> {
    if scoring.max_results == 0 || scoring.max_per_stock == 0 || candidates.is_empty() {
        return Vec::new();
    }
    candidates.sort_unstable_by(compare_matches);
    let sep = window_bars.max(scoring.min_separation_bars);
    let mut per_stock: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut selected = Vec::with_capacity(scoring.max_results.min(candidates.len()));

    for cand in candidates {
        let picked = per_stock.entry(cand.stock_index).or_default();
        if picked.len() >= scoring.max_per_stock {
            continue;
        }
        if picked.iter().any(|&bar| bar.abs_diff(cand.end_bar) < sep) {
            continue;
        }
        picked.push(cand.end_bar);
        selected.push(cand);
        if selected.len() >= scoring.max_results {
            break;
        }
    }
    selected
}

fn compare_matches(a: &PatternMatch, b: &PatternMatch) -> std::cmp::Ordering {
    b.score
        .total_cmp(&a.score)
        .then_with(|| a.stock_index.cmp(&b.stock_index))
        .then_with(|| b.end_bar.cmp(&a.end_bar))
}

fn resolve_stock_scope(stock_count: usize, scope: &StockScope) -> Result<Vec<usize>, PatternError> {
    match scope {
        StockScope::All => Ok((0..stock_count).collect()),
        StockScope::Single(idx) => {
            if *idx >= stock_count {
                return Err(PatternError::InvalidStockIndex { stock_index: *idx, stock_count });
            }
            Ok(vec![*idx])
        }
        StockScope::Subset(indices) => {
            let mut resolved = Vec::with_capacity(indices.len());
            for &idx in indices {
                if idx >= stock_count {
                    return Err(PatternError::InvalidStockIndex { stock_index: idx, stock_count });
                }
                resolved.push(idx);
            }
            resolved.sort_unstable();
            resolved.dedup();
            Ok(resolved)
        }
    }
}

fn scan_sequential(
    ctx: &ScanContext<'_>,
    stock_indices: &[usize],
    should_stop: &dyn Fn() -> bool,
) -> Result<(Vec<PatternMatch>, SearchStats), PatternError> {
    let mut all_matches = Vec::new();
    let mut stock_buf = Vec::new();
    let mut stats = SearchStats::default();

    for &stock_index in stock_indices {
        if should_stop() {
            return Err(PatternError::Cancelled);
        }
        scan_stock(ctx, stock_index, &mut stock_buf, &mut all_matches, &mut stats);
    }

    Ok((all_matches, stats))
}

fn drain_chunks<F>(
    ctx: &ScanContext<'_>,
    stock_indices: &[usize],
    next_idx: &AtomicUsize,
    mut check_stop: F,
) -> (Vec<PatternMatch>, SearchStats)
where
    F: FnMut() -> bool,
{
    let total = stock_indices.len();
    let mut local_matches = Vec::new();
    let mut stock_buf = Vec::new();
    let mut local_stats = SearchStats::default();
    loop {
        if check_stop() {
            break;
        }
        let start = next_idx.fetch_add(WORKER_CHUNK_STOCKS, Ordering::Relaxed);
        if start >= total {
            break;
        }
        let end = (start + WORKER_CHUNK_STOCKS).min(total);
        for &stock_index in &stock_indices[start..end] {
            if check_stop() {
                break;
            }
            scan_stock(ctx, stock_index, &mut stock_buf, &mut local_matches, &mut local_stats);
        }
    }
    (local_matches, local_stats)
}

fn scan_parallel(
    ctx: &ScanContext<'_>,
    stock_indices: &[usize],
    worker_threads: usize,
    should_stop: &dyn Fn() -> bool,
) -> Result<(Vec<PatternMatch>, SearchStats), PatternError> {
    let next_idx = AtomicUsize::new(0);
    let cancelled = AtomicBool::new(false);
    let helper_count = worker_threads.saturating_sub(1);

    let (all_matches, stats) = thread::scope(|scope| {
        let mut handles = Vec::with_capacity(helper_count);
        for _ in 0..helper_count {
            handles.push(scope.spawn(|| {
                drain_chunks(ctx, stock_indices, &next_idx, || {
                    cancelled.load(Ordering::Relaxed)
                })
            }));
        }

        let (mut main_matches, mut main_stats) =
            drain_chunks(ctx, stock_indices, &next_idx, || {
                if should_stop() {
                    cancelled.store(true, Ordering::Relaxed);
                    true
                } else {
                    false
                }
            });

        for handle in handles {
            let (worker_matches, worker_stats) =
                handle.join().unwrap_or_else(|payload| std::panic::resume_unwind(payload));
            main_matches.extend(worker_matches);
            main_stats.scanned += worker_stats.scanned;
            main_stats.passed_frame += worker_stats.passed_frame;
            main_stats.above_min_score += worker_stats.above_min_score;
        }

        (main_matches, main_stats)
    });

    if cancelled.load(Ordering::Relaxed) || should_stop() {
        return Err(PatternError::Cancelled);
    }

    Ok((all_matches, stats))
}

fn scan_stock(
    ctx: &ScanContext<'_>,
    stock_index: usize,
    stock_buf: &mut Vec<PatternMatch>,
    out_matches: &mut Vec<PatternMatch>,
    stats: &mut SearchStats,
) {
    let series = &ctx.stocks[stock_index];
    let prepared = ctx.prepared;
    let sep = ctx.sep;
    let max_per_stock = ctx.max_per_stock;
    let self_end = ctx.ref_loc.filter(|l| l.stock_index == stock_index).map(|l| l.end_bar);

    let len = series.len();
    let n = prepared.window_len();
    let mut lo = MIN_FRAME_BARS - 1;
    let mut hi = len;

    if let Some((min_cell, max_cell)) = ctx.cell_range {
        let cells = series.cells();
        lo = lo.max(cells.partition_point(|&c| c < min_cell));
        hi = hi.min(cells.partition_point(|&c| c <= max_cell));
    }
    if lo >= hi {
        return;
    }

    let cells = series.cells();
    let packed_frames = series.packed_frames();
    let dir_windows = series.dir_windows();
    let features = series.features();
    let n_u8 = n as u8;

    stock_buf.clear();

    for end_bar in lo..hi {
        let packed = packed_frames[end_bar];
        if !packed.is_valid_frame() || packed.valid_run() < n_u8 {
            continue;
        }
        stats.scanned += 1;

        if let Some(ref_end) = self_end
            && end_bar.abs_diff(ref_end) < sep
        {
            continue;
        }
        let start_bar = end_bar + 1 - n;
        if let Some((first, last)) = ctx.excluded_cells
            && cells[start_bar] <= last
            && cells[end_bar] >= first
        {
            continue;
        }
        if !prepared.matches_frame(packed) {
            continue;
        }
        stats.passed_frame += 1;

        if !prepared.matches_vol_spike(packed) {
            continue;
        }

        let Some(outcome) = prepared.score_window(&features[start_bar..=end_bar], dir_windows[end_bar])
        else {
            continue;
        };
        stats.above_min_score += 1;

        if max_per_stock > 0
            && let Some(frame) = packed.unpack_frame()
        {
            stock_buf.push(PatternMatch {
                stock_index,
                start_bar,
                end_bar,
                end_cell: cells[end_bar],
                score: outcome.score,
                components: outcome.components,
                dtw_shift: outcome.dtw_shift,
                dir_mismatches: outcome.dir_mismatches,
                frame,
            });
        }
    }

    if stock_buf.is_empty() || max_per_stock == 0 {
        return;
    }
    stock_buf.sort_unstable_by(compare_matches);
    let mut picked_bars = Vec::with_capacity(max_per_stock.min(stock_buf.len()));
    for cand in stock_buf.drain(..) {
        if picked_bars.len() >= max_per_stock {
            break;
        }
        if picked_bars.iter().any(|&bar: &usize| bar.abs_diff(cand.end_bar) < sep) {
            continue;
        }
        picked_bars.push(cand.end_bar);
        out_matches.push(cand);
    }
}
