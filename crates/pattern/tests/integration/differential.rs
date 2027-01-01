use std::collections::HashMap;

use pattern::{
    ATR_PERIOD, Alignment, BarColumns, BarFeatures, BarPosition, CONVERGENCE_THRESHOLD,
    CandleDirection, ComponentScores, DirectionMatch, FrameFilter, MA_DIST_CLAMP, MIN_FRAME_BARS,
    PatternIndex, PatternMatch, PatternRef, SLOPE20_THRESHOLD, SLOPE60_THRESHOLD, ScoringConfig,
    SearchFilters, SearchOutput, SearchStats, Slope, StockScope, StockSeries, TrendFrame,
    VMA_PERIOD, VOL_SPIKE_THRESHOLD, VolumeFilter, search,
};

struct RawStock {
    cells: Vec<u32>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
}

struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64)
    }
}

fn naive_sma(values: &[f64], period: usize) -> Vec<f64> {
    let mut out = vec![f64::NAN; values.len()];
    for k in (period - 1)..values.len() {
        let mut sum = 0.0;
        for &v in &values[(k + 1 - period)..=k] {
            sum += v;
        }
        out[k] = sum / period as f64;
    }
    out
}

fn naive_sign(v: f32) -> i8 {
    if v > 0.0 {
        1
    } else if v < 0.0 {
        -1
    } else {
        0
    }
}

fn naive_alignment(ma5: f64, ma20: f64, ma60: f64, ma120: Option<f64>) -> Alignment {
    let hi = ma5.max(ma20).max(ma60);
    let lo = ma5.min(ma20).min(ma60);
    if lo > 0.0 && (hi - lo) / lo < CONVERGENCE_THRESHOLD {
        return Alignment::Converging;
    }
    if ma5 > ma20 && ma20 > ma60 {
        if ma120.is_some_and(|m| ma60 > m) {
            return Alignment::FullBullish;
        }
        return Alignment::ShortBullish;
    }
    if ma5 < ma20 && ma20 < ma60 {
        return Alignment::Bearish;
    }
    Alignment::Mixed
}

fn naive_slope(curr: f64, prev5: f64, threshold: f64) -> Slope {
    let r = (curr - prev5) / prev5;
    if r > threshold {
        Slope::Up
    } else if r < -threshold {
        Slope::Down
    } else {
        Slope::Flat
    }
}

fn naive_position(o: f64, l: f64, c: f64, ma5: f64, ma20: f64, ma60: f64) -> BarPosition {
    let top = o.max(c);
    let bot = o.min(c);
    if l <= ma60 && ma60 < bot {
        BarPosition::Support60
    } else if bot < ma20 && ma20 < top {
        BarPosition::Cross20
    } else if l <= ma20 && ma20 < bot {
        BarPosition::Support20
    } else if bot < ma5 && ma5 < top && c > ma20 {
        BarPosition::Cross5
    } else if c > ma5 && c > ma20 {
        BarPosition::Above5
    } else if ma5.min(ma20) <= c && c <= ma5.max(ma20) {
        BarPosition::Between5And20
    } else if ma20.min(ma60) <= c && c <= ma20.max(ma60) {
        BarPosition::Between20And60
    } else {
        BarPosition::Below60
    }
}

struct NaiveStock {
    cells: Vec<u32>,
    feats: Vec<Option<BarFeatures>>,
    frames: Vec<Option<TrendFrame>>,
}

fn build_naive_stock(raw: &RawStock) -> NaiveStock {
    let n = raw.cells.len();
    let ma5 = naive_sma(&raw.close, 5);
    let ma20 = naive_sma(&raw.close, 20);
    let ma60 = naive_sma(&raw.close, 60);
    let ma120 = naive_sma(&raw.close, 120);
    let mut tr = vec![0.0; n];
    for (k, slot) in tr.iter_mut().enumerate().take(n) {
        *slot = if k == 0 {
            raw.high[0] - raw.low[0]
        } else {
            raw.high[k].max(raw.close[k - 1]) - raw.low[k].min(raw.close[k - 1])
        };
    }
    let atr20 = naive_sma(&tr, ATR_PERIOD);
    let vma20 = naive_sma(&raw.volume, VMA_PERIOD);

    let mut feats = vec![None; n];
    let mut frames = vec![None; n];
    let clamp = MA_DIST_CLAMP as f64;

    for k in 0..n {
        if k >= ATR_PERIOD
            && raw.cells[k] == raw.cells[k - 1] + 1
            && atr20[k - 1].is_finite()
            && atr20[k - 1] > 0.0
        {
            let a = atr20[k - 1];
            let o = raw.open[k];
            let h = raw.high[k];
            let l = raw.low[k];
            let c = raw.close[k];
            let top = o.max(c);
            let bot = o.min(c);
            let dir = if c > o {
                CandleDirection::Up
            } else if c < o {
                CandleDirection::Down
            } else {
                CandleDirection::Flat
            };
            let vr = if vma20[k - 1].is_finite() && vma20[k - 1] > 0.0 && raw.volume[k] > 0.0 {
                let q = raw.volume[k] / vma20[k - 1];
                let r = if q.is_finite() && q > 0.0 {
                    q.log2()
                } else {
                    raw.volume[k].log2() - vma20[k - 1].log2()
                };
                if r.is_finite() { r as f32 } else { 0.0 }
            } else {
                0.0
            };
            let feat = BarFeatures {
                body: ((c - o) / a) as f32,
                upper_tail: ((h - top) / a) as f32,
                lower_tail: ((bot - l) / a) as f32,
                gap: ((o - raw.close[k - 1]) / a) as f32,
                vol_ratio: vr,
                ma5_dist: ((c - ma5[k]) / a).clamp(-clamp, clamp) as f32,
                ma20_dist: ((c - ma20[k]) / a).clamp(-clamp, clamp) as f32,
                dir,
            };
            if feat.body.is_finite()
                && feat.upper_tail.is_finite()
                && feat.lower_tail.is_finite()
                && feat.gap.is_finite()
                && feat.vol_ratio.is_finite()
                && feat.ma5_dist.is_finite()
                && feat.ma20_dist.is_finite()
            {
                feats[k] = Some(feat);
            }
        }

        if k + 1 >= MIN_FRAME_BARS
            && ma5[k].is_finite()
            && ma5[k] > 0.0
            && ma20[k].is_finite()
            && ma20[k] > 0.0
            && ma60[k].is_finite()
            && ma60[k] > 0.0
            && ma20[k - 5].is_finite()
            && ma20[k - 5] > 0.0
            && ma60[k - 5].is_finite()
            && ma60[k - 5] > 0.0
        {
            let m120 = (ma120[k].is_finite() && ma120[k] > 0.0).then_some(ma120[k]);
            frames[k] = Some(TrendFrame {
                alignment: naive_alignment(ma5[k], ma20[k], ma60[k], m120),
                slope20: naive_slope(ma20[k], ma20[k - 5], SLOPE20_THRESHOLD),
                slope60: naive_slope(ma60[k], ma60[k - 5], SLOPE60_THRESHOLD),
                position: naive_position(raw.open[k], raw.low[k], raw.close[k], ma5[k], ma20[k], ma60[k]),
            });
        }
    }

    NaiveStock { cells: raw.cells.clone(), feats, frames }
}

fn naive_search(
    stocks: &[NaiveStock],
    query: &PatternRef,
    filters: &SearchFilters,
    scoring: &ScoringConfig,
) -> SearchOutput {
    let ref_bars = query.bars();
    let n = ref_bars.len();
    let ref_frame = query.frame();
    let sep = n.max(scoring.min_separation_bars);
    let weights: Vec<f64> = (0..n).map(|i| 1.0 + 0.6 * (i as f64 / (n - 1) as f64)).collect();
    let wsum: f64 = weights.iter().sum();
    let band = ((n as f64 * 0.25).round() as usize).max(1);
    let use_vol = filters.volume != VolumeFilter::Off;
    let use_pos = filters.match_ma_position;

    let stock_ids: Vec<usize> = match &filters.stock_scope {
        StockScope::All => (0..stocks.len()).collect(),
        StockScope::Single(i) => vec![*i],
        StockScope::Subset(v) => {
            let mut s = v.clone();
            s.sort_unstable();
            s.dedup();
            s
        }
    };

    let mut stats = SearchStats::default();
    let mut cands = Vec::new();

    for &stock_index in &stock_ids {
        let s = &stocks[stock_index];
        for end_bar in (MIN_FRAME_BARS - 1)..s.cells.len() {
            if let Some((lo_c, hi_c)) = filters.cell_range {
                let c = s.cells[end_bar];
                if c < lo_c || c > hi_c {
                    continue;
                }
            }
            let Some(frame) = s.frames[end_bar] else {
                continue;
            };
            let start_bar = end_bar + 1 - n;
            let mut window = Vec::with_capacity(n);
            let mut all_valid = true;
            for b in start_bar..=end_bar {
                if let Some(f) = s.feats[b] {
                    window.push(f);
                } else {
                    all_valid = false;
                    break;
                }
            }
            if !all_valid {
                continue;
            }
            stats.scanned += 1;

            if let Some(loc) = query.location()
                && loc.stock_index == stock_index
                && end_bar.abs_diff(loc.end_bar) < sep
            {
                continue;
            }
            if filters.frame.alignment && frame.alignment != ref_frame.alignment {
                continue;
            }
            if filters.frame.slope20 && frame.slope20 != ref_frame.slope20 {
                continue;
            }
            if filters.frame.slope60 && frame.slope60 != ref_frame.slope60 {
                continue;
            }
            if filters.frame.bar_position && frame.position != ref_frame.position {
                continue;
            }
            stats.passed_frame += 1;

            if filters.volume == VolumeFilter::Spike
                && (window[n - 1].vol_ratio >= VOL_SPIKE_THRESHOLD)
                    != (ref_bars[n - 1].vol_ratio >= VOL_SPIKE_THRESHOLD)
            {
                continue;
            }

            let pair_diff = |i: usize, j: usize| -> [f64; 5] {
                let r = ref_bars[i];
                let c = window[j];
                [
                    (r.body as f64 - c.body as f64).abs(),
                    ((r.upper_tail as f64 - c.upper_tail as f64).abs()
                        + (r.lower_tail as f64 - c.lower_tail as f64).abs())
                        * 0.5,
                    (r.gap as f64 - c.gap as f64).abs(),
                    if use_pos {
                        ((r.ma5_dist as f64 - c.ma5_dist as f64).abs()
                            + (r.ma20_dist as f64 - c.ma20_dist as f64).abs())
                            * 0.5
                    } else {
                        0.0
                    },
                    if use_vol { (r.vol_ratio as f64 - c.vol_ratio as f64).abs() } else { 0.0 },
                ]
            };

            let finalize = |avg: [f64; 5], shift: u8, dir_miss: u8| -> Option<(f32, ComponentScores, u8, u8)> {
                let comp_sc = |diff: f64, scale: f32| -> f32 {
                    (1.0 - (diff / scale as f64).min(1.0)).clamp(0.0, 1.0) as f32
                };
                let body = comp_sc(avg[0], scoring.scales.body);
                let tail = comp_sc(avg[1], scoring.scales.tail);
                let gap = comp_sc(avg[2], scoring.scales.gap);
                let ma_position = use_pos.then(|| comp_sc(avg[3], scoring.scales.ma_position));
                let volume = use_vol.then(|| comp_sc(avg[4], scoring.scales.volume));

                let mut num = body as f64 * scoring.weights.body as f64
                    + tail as f64 * scoring.weights.tail as f64
                    + gap as f64 * scoring.weights.gap as f64;
                let mut den = scoring.weights.body as f64
                    + scoring.weights.tail as f64
                    + scoring.weights.gap as f64;
                if let Some(p) = ma_position {
                    num += p as f64 * scoring.weights.ma_position as f64;
                    den += scoring.weights.ma_position as f64;
                }
                if let Some(v) = volume {
                    num += v as f64 * scoring.weights.volume as f64;
                    den += scoring.weights.volume as f64;
                }
                let score = ((num / den) * 100.0).clamp(0.0, 100.0) as f32;
                if score < scoring.min_score {
                    return None;
                }
                Some((score, ComponentScores { body, tail, gap, ma_position, volume }, shift, dir_miss))
            };

            let eval_direct = || -> Option<(f32, ComponentScores, u8, u8)> {
                let mut dm = 0usize;
                for k in 0..n {
                    if window[k].dir != ref_bars[k].dir {
                        dm += 1;
                    }
                }
                match filters.direction {
                    DirectionMatch::All if dm > 0 => return None,
                    DirectionMatch::AtLeast80Percent if dm > n / 5 => return None,
                    _ => {}
                }
                if use_pos {
                    let mut pm = 0usize;
                    for k in 0..n {
                        if naive_sign(window[k].ma5_dist) != naive_sign(ref_bars[k].ma5_dist)
                            || naive_sign(window[k].ma20_dist) != naive_sign(ref_bars[k].ma20_dist)
                        {
                            pm += 1;
                        }
                    }
                    if pm > n / 4 {
                        return None;
                    }
                }
                let mut sum = [0.0; 5];
                for (k, &w) in weights.iter().enumerate().take(n) {
                    let d = pair_diff(k, k);
                    for q in 0..5 {
                        sum[q] += d[q] * w;
                    }
                }
                for s_item in &mut sum {
                    *s_item /= wsum;
                }
                finalize(sum, 0u8, dm as u8)
            };

            let result = if !filters.use_dtw {
                eval_direct()
            } else {
                let (dir_states, dir_has_overflow) = match filters.direction {
                    DirectionMatch::All => (1usize, false),
                    DirectionMatch::AtLeast80Percent => (n / 5 + 1, false),
                    DirectionMatch::Any => (n / 5 + 2, true),
                };
                let pos_states = if use_pos { n / 4 + 1 } else { 1usize };
                let total_states = dir_states * pos_states;
                let mut dp = vec![vec![vec![f64::INFINITY; total_states]; n]; n];
                let mut bp = vec![vec![vec![0u8; total_states]; n]; n];
                for i in 0..n {
                    for j in 0..n {
                        if i.abs_diff(j) > band {
                            continue;
                        }
                        let step_dir = usize::from(window[j].dir != ref_bars[i].dir);
                        if !dir_has_overflow && step_dir >= dir_states {
                            continue;
                        }
                        let step_pos = usize::from(
                            use_pos
                                && (naive_sign(window[j].ma5_dist) != naive_sign(ref_bars[i].ma5_dist)
                                    || naive_sign(window[j].ma20_dist) != naive_sign(ref_bars[i].ma20_dist)),
                        );
                        if step_pos >= pos_states {
                            continue;
                        }
                        let d = pair_diff(i, j);
                        let mut tot = 0.0;
                        if scoring.weights.body > 0.0 {
                            tot += d[0] * scoring.weights.body as f64 / scoring.scales.body as f64;
                        }
                        if scoring.weights.tail > 0.0 {
                            tot += d[1] * scoring.weights.tail as f64 / scoring.scales.tail as f64;
                        }
                        if scoring.weights.gap > 0.0 {
                            tot += d[2] * scoring.weights.gap as f64 / scoring.scales.gap as f64;
                        }
                        if use_pos && scoring.weights.ma_position > 0.0 {
                            tot += d[3] * scoring.weights.ma_position as f64
                                / scoring.scales.ma_position as f64;
                        }
                        if use_vol && scoring.weights.volume > 0.0 {
                            tot += d[4] * scoring.weights.volume as f64
                                / scoring.scales.volume as f64;
                        }
                        let c = tot * weights[i];
                        if i == 0 && j == 0 {
                            let sd = if dir_has_overflow { step_dir.min(dir_states - 1) } else { step_dir };
                            dp[0][0][sd * pos_states + step_pos] = c;
                            continue;
                        }
                        for prev_d in 0..dir_states {
                            let next_d = if dir_has_overflow {
                                (prev_d + step_dir).min(dir_states - 1)
                            } else {
                                prev_d + step_dir
                            };
                            if next_d >= dir_states {
                                continue;
                            }
                            let dec_d = u8::from(prev_d < next_d) * 0x04;
                            for prev_p in 0..pos_states {
                                let next_p = prev_p + step_pos;
                                if next_p >= pos_states {
                                    continue;
                                }
                                let prev_st = prev_d * pos_states + prev_p;
                                let mut best = f64::INFINITY;
                                let mut p_dir = 0u8;
                                if i > 0 && j > 0 && dp[i - 1][j - 1][prev_st] < best {
                                    best = dp[i - 1][j - 1][prev_st];
                                    p_dir = 0;
                                }
                                if i > 0 && dp[i - 1][j][prev_st] < best {
                                    best = dp[i - 1][j][prev_st];
                                    p_dir = 1;
                                }
                                if j > 0 && dp[i][j - 1][prev_st] < best {
                                    best = dp[i][j - 1][prev_st];
                                    p_dir = 2;
                                }
                                if best.is_finite() {
                                    let next_st = next_d * pos_states + next_p;
                                    let cand_cost = best + c;
                                    if cand_cost < dp[i][j][next_st] {
                                        dp[i][j][next_st] = cand_cost;
                                        let dec_p = u8::from(prev_p < next_p) * 0x08;
                                        bp[i][j][next_st] = p_dir | dec_d | dec_p;
                                    }
                                }
                            }
                        }
                    }
                }
                let mut best_out = eval_direct();
                for end_d in 0..dir_states {
                    for end_p in 0..pos_states {
                        let end_st = end_d * pos_states + end_p;
                        if !dp[n - 1][n - 1][end_st].is_finite() {
                            continue;
                        }
                        let mut i = n - 1;
                        let mut j = n - 1;
                        let mut d_st = end_d;
                        let mut p_st = end_p;
                        let mut sum = [0.0; 5];
                        let mut wl = 0.0;
                        let mut max_shift = 0usize;
                        let mut dm = 0usize;
                        loop {
                            let d = pair_diff(i, j);
                            for q in 0..5 {
                                sum[q] += d[q] * weights[i];
                            }
                            wl += weights[i];
                            max_shift = max_shift.max(i.abs_diff(j));
                            if window[j].dir != ref_bars[i].dir {
                                dm += 1;
                            }
                            if i == 0 && j == 0 {
                                break;
                            }
                            let entry = bp[i][j][d_st * pos_states + p_st];
                            if (entry & 0x04) != 0 {
                                d_st -= 1;
                            }
                            if (entry & 0x08) != 0 {
                                p_st -= 1;
                            }
                            match entry & 0x03 {
                                0 => {
                                    i -= 1;
                                    j -= 1;
                                }
                                1 => i -= 1,
                                _ => j -= 1,
                            }
                        }
                        for s_item in &mut sum {
                            *s_item /= wl;
                        }
                        if let Some(cand) = finalize(sum, max_shift as u8, dm as u8) {
                            let better = match best_out {
                                None => true,
                                Some(cur) => match cand.0.total_cmp(&cur.0) {
                                    std::cmp::Ordering::Greater => true,
                                    std::cmp::Ordering::Less => false,
                                    std::cmp::Ordering::Equal => (cand.2, cand.3) < (cur.2, cur.3),
                                },
                            };
                            if better {
                                best_out = Some(cand);
                            }
                        }
                    }
                }
                best_out
            };

            let Some((score, components, shift, dir_miss)) = result else {
                continue;
            };
            stats.above_min_score += 1;
            cands.push(PatternMatch {
                stock_index,
                start_bar,
                end_bar,
                end_cell: s.cells[end_bar],
                score,
                components,
                dtw_shift: shift,
                dir_mismatches: dir_miss,
                frame,
            });
        }
    }

    cands.sort_unstable_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.stock_index.cmp(&b.stock_index))
            .then_with(|| b.end_bar.cmp(&a.end_bar))
    });
    let mut per_stock: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut selected = Vec::new();
    for c in cands {
        let arr = per_stock.entry(c.stock_index).or_default();
        if arr.len() >= scoring.max_per_stock {
            continue;
        }
        if arr.iter().any(|&b| b.abs_diff(c.end_bar) < sep) {
            continue;
        }
        arr.push(c.end_bar);
        selected.push(c);
        if selected.len() >= scoring.max_results {
            break;
        }
    }
    SearchOutput { matches: selected, stats }
}

fn generate_universe() -> Vec<RawStock> {
    let mut stocks = Vec::new();
    let drifts = [0.0025, -0.0018, 0.0002, 0.0015, -0.0005, 0.003, 0.0, 0.001, -0.002, 0.0008, 0.002, -0.001];

    for (idx, &drift) in drifts.iter().enumerate() {
        let mut rng = SplitMix64::new(10_000 + idx as u64 * 97);
        let len = 260;
        let mut cells = Vec::with_capacity(len);
        let mut open = Vec::with_capacity(len);
        let mut high = Vec::with_capacity(len);
        let mut low = Vec::with_capacity(len);
        let mut close = Vec::with_capacity(len);
        let mut volume = Vec::with_capacity(len);

        let mut cell = 500u32;
        let mut price = 8_000.0 + idx as f64 * 1_500.0;
        for k in 0..len {
            if idx % 3 == 1 && k == 140 {
                cell += 4;
            }
            cells.push(cell);
            cell += 1;

            if idx == 4 && (150..174).contains(&k) {
                open.push(price);
                high.push(price);
                low.push(price);
                close.push(price);
                volume.push(50_000.0);
                continue;
            }

            let regime_drift = if k % 90 < 45 { drift } else { -drift * 0.6 };
            let gap_pct = (rng.next_f64() - 0.5) * 0.015;
            let o = (price * (1.0 + gap_pct)).max(100.0);
            let body_r = rng.next_f64();
            let c = if body_r < 0.06 {
                o
            } else {
                let body_pct = regime_drift + (rng.next_f64() - 0.5) * 0.04;
                (o * (1.0 + body_pct)).max(100.0)
            };
            let top = o.max(c);
            let bot = o.min(c);
            let h = top * (1.0 + rng.next_f64() * 0.018);
            let l = (bot * (1.0 - rng.next_f64() * 0.018)).max(50.0);
            let spike = if rng.next_f64() < 0.12 { 3.2 } else { 1.0 };
            let v = if idx == 7 && k == 180 {
                0.0
            } else {
                100_000.0 * (0.4 + rng.next_f64() * 1.4) * spike
            };

            open.push(o);
            high.push(h);
            low.push(l);
            close.push(c);
            volume.push(v);
            price = c;
        }
        stocks.push(RawStock { cells, open, high, low, close, volume });
    }
    stocks
}

fn assert_outputs_equal(actual: &SearchOutput, expected: &SearchOutput) {
    assert_eq!(actual.stats, expected.stats);
    assert_eq!(actual.matches.len(), expected.matches.len());
    for (a, e) in actual.matches.iter().zip(expected.matches.iter()) {
        assert_eq!(a.stock_index, e.stock_index);
        assert_eq!(a.start_bar, e.start_bar);
        assert_eq!(a.end_bar, e.end_bar);
        assert_eq!(a.end_cell, e.end_cell);
        assert_eq!(a.dtw_shift, e.dtw_shift);
        assert_eq!(a.dir_mismatches, e.dir_mismatches);
        assert_eq!(a.frame, e.frame);
        assert!((a.score - e.score).abs() < 1e-4, "score mismatch: {} vs {}", a.score, e.score);
        assert!((a.components.body - e.components.body).abs() < 1e-4);
        assert!((a.components.tail - e.components.tail).abs() < 1e-4);
        assert!((a.components.gap - e.components.gap).abs() < 1e-4);
        match (a.components.ma_position, e.components.ma_position) {
            (Some(x), Some(y)) => assert!((x - y).abs() < 1e-4),
            (None, None) => {}
            other => panic!("ma_position presence mismatch: {other:?}"),
        }
        match (a.components.volume, e.components.volume) {
            (Some(x), Some(y)) => assert!((x - y).abs() < 1e-4),
            (None, None) => {}
            other => panic!("volume presence mismatch: {other:?}"),
        }
    }
}

#[test]
fn fast_engine_matches_naive_reference_across_window_lengths_and_filters() {
    let raw_stocks = generate_universe();
    let naive_stocks: Vec<NaiveStock> = raw_stocks.iter().map(build_naive_stock).collect();
    let index = PatternIndex::new(
        raw_stocks
            .iter()
            .map(|r| {
                let cols =
                    BarColumns::new(&r.cells, &r.open, &r.high, &r.low, &r.close, &r.volume)
                        .unwrap();
                StockSeries::from_bars(&cols)
            })
            .collect(),
    );

    let scoring = ScoringConfig {
        min_score: 52.0,
        max_results: 25,
        max_per_stock: 3,
        min_separation_bars: 10,
        ..ScoringConfig::default()
    };

    let filter_matrix = vec![
        SearchFilters::default(),
        SearchFilters {
            frame: FrameFilter {
                alignment: true,
                slope20: true,
                slope60: true,
                bar_position: true,
            },
            ..SearchFilters::default()
        },
        SearchFilters {
            frame: FrameFilter {
                alignment: false,
                slope20: false,
                slope60: false,
                bar_position: false,
            },
            match_ma_position: true,
            volume: VolumeFilter::Similar,
            direction: DirectionMatch::AtLeast80Percent,
            ..SearchFilters::default()
        },
        SearchFilters {
            frame: FrameFilter {
                alignment: true,
                slope20: true,
                slope60: false,
                bar_position: false,
            },
            match_ma_position: false,
            volume: VolumeFilter::Spike,
            direction: DirectionMatch::Any,
            ..SearchFilters::default()
        },
        SearchFilters {
            frame: FrameFilter {
                alignment: true,
                slope20: false,
                slope60: false,
                bar_position: false,
            },
            use_dtw: true,
            direction: DirectionMatch::All,
            ..SearchFilters::default()
        },
        SearchFilters {
            frame: FrameFilter {
                alignment: false,
                slope20: true,
                slope60: false,
                bar_position: false,
            },
            use_dtw: true,
            match_ma_position: true,
            volume: VolumeFilter::Spike,
            direction: DirectionMatch::AtLeast80Percent,
            ..SearchFilters::default()
        },
        SearchFilters {
            frame: FrameFilter {
                alignment: false,
                slope20: false,
                slope60: false,
                bar_position: false,
            },
            use_dtw: true,
            match_ma_position: true,
            volume: VolumeFilter::Similar,
            direction: DirectionMatch::Any,
            cell_range: Some((580, 720)),
            excluded_cells: None,
            stock_scope: StockScope::Subset(vec![0, 2, 4, 7, 11, 2]),
        },
        SearchFilters {
            frame: FrameFilter {
                alignment: false,
                slope20: false,
                slope60: false,
                bar_position: false,
            },
            use_dtw: false,
            direction: DirectionMatch::Any,
            stock_scope: StockScope::Single(1),
            ..SearchFilters::default()
        },
    ];

    for window_len in [3usize, 5, 8, 12, 15] {
        let end_bar = 200;
        let start_bar = end_bar + 1 - window_len;
        let query = index.stock(0).unwrap().extract_ref(0, start_bar, end_bar).unwrap();

        for filters in &filter_matrix {
            let actual = search(&index, &query, filters, &scoring).unwrap();
            let expected = naive_search(&naive_stocks, &query, filters, &scoring);
            assert_outputs_equal(&actual, &expected);
        }

        let saved = PatternRef::from_features(query.bars().to_vec(), query.frame(), None).unwrap();
        let filters = SearchFilters {
            use_dtw: window_len % 2 == 1,
            direction: DirectionMatch::AtLeast80Percent,
            match_ma_position: true,
            ..SearchFilters::default()
        };
        let actual = search(&index, &saved, &filters, &scoring).unwrap();
        let expected = naive_search(&naive_stocks, &saved, &filters, &scoring);
        assert_outputs_equal(&actual, &expected);
    }
}
