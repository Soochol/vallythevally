use crate::index::{
    ALIGNMENT_MASK, CompactFeatures, POSITION_MASK, POSITION_SHIFT, PackedFrame, SLOPE20_MASK,
    SLOPE20_SHIFT, SLOPE60_MASK, SLOPE60_SHIFT, VALID_FRAME_BIT, encode_alignment, encode_dir,
    encode_position, encode_slope,
};
use crate::types::{
    ComponentScores, DirectionMatch, MAX_WINDOW_BARS, PatternError, PatternRef, ScoringConfig,
    SearchFilters, VOL_SPIKE_THRESHOLD, VolumeFilter,
};

const DTW_STATES_MEDIUM: usize = 5;
const DTW_STATES_LARGE: usize = 20;
const BACK_DIR_MASK: u8 = 0x03;
const BACK_DEC_DIR_BIT: u8 = 0x04;
const BACK_DEC_POS_BIT: u8 = 0x08;

#[inline]
pub(crate) fn value_sign(v: f32) -> i8 {
    if v > 0.0 {
        1
    } else if v < 0.0 {
        -1
    } else {
        0
    }
}

struct AvgDiffs {
    body: f64,
    tail: f64,
    gap: f64,
    pos: f64,
    vol: f64,
}

pub(crate) struct ScoreOutcome {
    pub(crate) score: f32,
    pub(crate) components: ComponentScores,
    pub(crate) dtw_shift: u8,
    pub(crate) dir_mismatches: u8,
}

pub(crate) struct PreparedQuery {
    n: usize,
    ref_bars: [CompactFeatures; MAX_WINDOW_BARS],
    ref_dirs: [u8; MAX_WINDOW_BARS],
    ref_ma5_signs: [i8; MAX_WINDOW_BARS],
    ref_ma20_signs: [i8; MAX_WINDOW_BARS],
    bar_weights: [f64; MAX_WINDOW_BARS],
    bar_weight_sum: f64,
    band: usize,
    ref_dir_bits: u32,
    dir_mask: u32,
    first_dir_shift: u32,
    first_ref_dir: u32,
    last_ref_dir: u32,
    max_dir_miss: usize,
    max_ma_pos_miss: usize,
    frame_mask: u16,
    frame_expected: u16,
    require_vol_spike_match: bool,
    ref_vol_spike: bool,
    match_ma_position: bool,
    use_volume: bool,
    use_dtw: bool,
    direction: DirectionMatch,
    scale_body: f64,
    scale_tail: f64,
    scale_gap: f64,
    scale_ma_position: f64,
    scale_volume: f64,
    weight_body: f64,
    weight_tail: f64,
    weight_gap: f64,
    weight_ma_position: f64,
    weight_volume: f64,
    active_weight_sum: f64,
    dtw_k_body: f64,
    dtw_k_tail: f64,
    dtw_k_gap: f64,
    dtw_k_pos: f64,
    dtw_k_vol: f64,
    min_score: f32,
}

impl PreparedQuery {
    pub(crate) fn new(
        query: &PatternRef,
        filters: &SearchFilters,
        scoring: &ScoringConfig,
    ) -> Result<Self, PatternError> {
        validate_scoring(filters, scoring)?;

        let bars = query.bars();
        let n = bars.len();

        let mut ref_bars = [CompactFeatures::default(); MAX_WINDOW_BARS];
        let mut ref_dirs = [0u8; MAX_WINDOW_BARS];
        let mut ref_ma5_signs = [0i8; MAX_WINDOW_BARS];
        let mut ref_ma20_signs = [0i8; MAX_WINDOW_BARS];
        let mut bar_weights = [0.0f64; MAX_WINDOW_BARS];
        let mut bar_weight_sum = 0.0f64;
        let mut ref_dir_bits = 0u32;

        let denom = (n - 1) as f64;
        for (i, b) in bars.iter().enumerate() {
            ref_bars[i] = CompactFeatures {
                body: b.body,
                upper_tail: b.upper_tail,
                lower_tail: b.lower_tail,
                gap: b.gap,
                vol_ratio: b.vol_ratio,
                ma5_dist: b.ma5_dist,
                ma20_dist: b.ma20_dist,
            };
            let encoded_dir = encode_dir(b.dir);
            ref_dirs[i] = encoded_dir as u8;
            ref_dir_bits = (ref_dir_bits << 2) | encoded_dir;
            ref_ma5_signs[i] = value_sign(b.ma5_dist);
            ref_ma20_signs[i] = value_sign(b.ma20_dist);

            let w = 1.0 + 0.6 * (i as f64 / denom);
            bar_weights[i] = w;
            bar_weight_sum += w;
        }

        let dir_mask = (1u32 << (2 * n)) - 1;
        let first_dir_shift = (2 * (n - 1)) as u32;
        let first_ref_dir = ref_dirs[0] as u32;
        let last_ref_dir = ref_dirs[n - 1] as u32;
        let band = ((n as f64 * 0.25).round() as usize).max(1);

        let frame = query.frame();
        let mut frame_mask = VALID_FRAME_BIT;
        let mut frame_expected = VALID_FRAME_BIT;
        if filters.frame.alignment {
            frame_mask |= ALIGNMENT_MASK;
            frame_expected |= encode_alignment(frame.alignment);
        }
        if filters.frame.slope20 {
            frame_mask |= SLOPE20_MASK;
            frame_expected |= encode_slope(frame.slope20) << SLOPE20_SHIFT;
        }
        if filters.frame.slope60 {
            frame_mask |= SLOPE60_MASK;
            frame_expected |= encode_slope(frame.slope60) << SLOPE60_SHIFT;
        }
        if filters.frame.bar_position {
            frame_mask |= POSITION_MASK;
            frame_expected |= encode_position(frame.position) << POSITION_SHIFT;
        }

        let use_volume = filters.volume != VolumeFilter::Off;
        let require_vol_spike_match = filters.volume == VolumeFilter::Spike;
        let ref_vol_spike = bars[n - 1].vol_ratio >= VOL_SPIKE_THRESHOLD;

        let scale_body = scoring.scales.body as f64;
        let scale_tail = scoring.scales.tail as f64;
        let scale_gap = scoring.scales.gap as f64;
        let scale_ma_position = scoring.scales.ma_position as f64;
        let scale_volume = scoring.scales.volume as f64;

        let weight_body = scoring.weights.body as f64;
        let weight_tail = scoring.weights.tail as f64;
        let weight_gap = scoring.weights.gap as f64;
        let weight_ma_position = scoring.weights.ma_position as f64;
        let weight_volume = scoring.weights.volume as f64;

        let mut active_weight_sum = weight_body + weight_tail + weight_gap;
        if filters.match_ma_position {
            active_weight_sum += weight_ma_position;
        }
        if use_volume {
            active_weight_sum += weight_volume;
        }

        Ok(Self {
            n,
            ref_bars,
            ref_dirs,
            ref_ma5_signs,
            ref_ma20_signs,
            bar_weights,
            bar_weight_sum,
            band,
            ref_dir_bits,
            dir_mask,
            first_dir_shift,
            first_ref_dir,
            last_ref_dir,
            max_dir_miss: n / 5,
            max_ma_pos_miss: n / 4,
            frame_mask,
            frame_expected,
            require_vol_spike_match,
            ref_vol_spike,
            match_ma_position: filters.match_ma_position,
            use_volume,
            use_dtw: filters.use_dtw,
            direction: filters.direction,
            scale_body,
            scale_tail,
            scale_gap,
            scale_ma_position,
            scale_volume,
            weight_body,
            weight_tail,
            weight_gap,
            weight_ma_position,
            weight_volume,
            active_weight_sum,
            dtw_k_body: weight_body / scale_body,
            dtw_k_tail: weight_tail / scale_tail,
            dtw_k_gap: weight_gap / scale_gap,
            dtw_k_pos: if filters.match_ma_position {
                weight_ma_position / scale_ma_position
            } else {
                0.0
            },
            dtw_k_vol: if use_volume { weight_volume / scale_volume } else { 0.0 },
            min_score: scoring.min_score,
        })
    }

    #[inline]
    pub(crate) fn window_len(&self) -> usize {
        self.n
    }

    #[inline]
    pub(crate) fn matches_frame(&self, packed: PackedFrame) -> bool {
        (packed.raw() & self.frame_mask) == self.frame_expected
    }

    #[inline]
    pub(crate) fn matches_vol_spike(&self, packed: PackedFrame) -> bool {
        !self.require_vol_spike_match || packed.vol_spike() == self.ref_vol_spike
    }

    #[inline]
    pub(crate) fn score_window(
        &self,
        cand_window: &[CompactFeatures],
        cand_dir_window: u32,
    ) -> Option<ScoreOutcome> {
        if self.use_dtw {
            self.score_dtw(cand_window, cand_dir_window)
        } else {
            self.score_direct(cand_window, cand_dir_window)
        }
    }

    fn score_direct(
        &self,
        cand_window: &[CompactFeatures],
        cand_dir_window: u32,
    ) -> Option<ScoreOutcome> {
        let diff = (cand_dir_window ^ self.ref_dir_bits) & self.dir_mask;
        let dir_mismatches = ((diff | (diff >> 1)) & 0x5555_5555).count_ones() as usize;
        match self.direction {
            DirectionMatch::All if dir_mismatches > 0 => return None,
            DirectionMatch::AtLeast80Percent if dir_mismatches > self.max_dir_miss => return None,
            _ => {}
        }

        let n = self.n;
        if self.match_ma_position {
            let mut pos_mismatches = 0usize;
            for (k, c) in cand_window.iter().enumerate().take(n) {
                if value_sign(c.ma5_dist) != self.ref_ma5_signs[k]
                    || value_sign(c.ma20_dist) != self.ref_ma20_signs[k]
                {
                    pos_mismatches += 1;
                    if pos_mismatches > self.max_ma_pos_miss {
                        return None;
                    }
                }
            }
        }

        let mut sum_body = 0.0f64;
        let mut sum_tail = 0.0f64;
        let mut sum_gap = 0.0f64;
        let mut sum_pos = 0.0f64;
        let mut sum_vol = 0.0f64;

        for (k, c) in cand_window.iter().enumerate().take(n) {
            let r = &self.ref_bars[k];
            let w = self.bar_weights[k];
            sum_body += (r.body as f64 - c.body as f64).abs() * w;
            sum_tail += ((r.upper_tail as f64 - c.upper_tail as f64).abs()
                + (r.lower_tail as f64 - c.lower_tail as f64).abs())
                * 0.5
                * w;
            sum_gap += (r.gap as f64 - c.gap as f64).abs() * w;
            if self.match_ma_position {
                sum_pos += ((r.ma5_dist as f64 - c.ma5_dist as f64).abs()
                    + (r.ma20_dist as f64 - c.ma20_dist as f64).abs())
                    * 0.5
                    * w;
            }
            if self.use_volume {
                sum_vol += (r.vol_ratio as f64 - c.vol_ratio as f64).abs() * w;
            }
        }

        let inv_w = 1.0 / self.bar_weight_sum;
        self.finalize_score(
            AvgDiffs {
                body: sum_body * inv_w,
                tail: sum_tail * inv_w,
                gap: sum_gap * inv_w,
                pos: sum_pos * inv_w,
                vol: sum_vol * inv_w,
            },
            0,
            dir_mismatches as u8,
        )
    }

    fn score_dtw(
        &self,
        cand_window: &[CompactFeatures],
        cand_dir_window: u32,
    ) -> Option<ScoreOutcome> {
        let n = self.n;
        if self.direction == DirectionMatch::All {
            let cand_last = cand_dir_window & 0b11;
            let cand_first = (cand_dir_window >> self.first_dir_shift) & 0b11;
            if cand_last != self.last_ref_dir || cand_first != self.first_ref_dir {
                return None;
            }
        }

        let mut cand_dirs = [0u8; MAX_WINDOW_BARS];
        for (j, slot) in cand_dirs.iter_mut().enumerate().take(n) {
            let shift = (2 * (n - 1 - j)) as u32;
            *slot = ((cand_dir_window >> shift) & 0b11) as u8;
        }

        let (dir_states, dir_has_overflow) = match self.direction {
            DirectionMatch::All => (1usize, false),
            DirectionMatch::AtLeast80Percent => (self.max_dir_miss + 1, false),
            DirectionMatch::Any => (self.max_dir_miss + 2, true),
        };
        let pos_states = if self.match_ma_position { self.max_ma_pos_miss + 1 } else { 1usize };
        let total_states = dir_states * pos_states;

        if total_states == 1 {
            self.run_dtw_dp::<1>(cand_window, cand_dir_window, &cand_dirs, dir_states, pos_states, dir_has_overflow)
        } else if total_states <= DTW_STATES_MEDIUM {
            self.run_dtw_dp::<DTW_STATES_MEDIUM>(
                cand_window,
                cand_dir_window,
                &cand_dirs,
                dir_states,
                pos_states,
                dir_has_overflow,
            )
        } else {
            self.run_dtw_dp::<DTW_STATES_LARGE>(
                cand_window,
                cand_dir_window,
                &cand_dirs,
                dir_states,
                pos_states,
                dir_has_overflow,
            )
        }
    }

    fn run_dtw_dp<const S: usize>(
        &self,
        cand_window: &[CompactFeatures],
        cand_dir_window: u32,
        cand_dirs: &[u8; MAX_WINDOW_BARS],
        dir_states: usize,
        pos_states: usize,
        dir_has_overflow: bool,
    ) -> Option<ScoreOutcome> {
        let n = self.n;
        let mut dp = [[[f64::INFINITY; S]; MAX_WINDOW_BARS]; MAX_WINDOW_BARS];
        let mut back = [[[0u8; S]; MAX_WINDOW_BARS]; MAX_WINDOW_BARS];

        for i in 0..n {
            let j_lo = i.saturating_sub(self.band);
            let j_hi = (i + self.band).min(n - 1);
            let r = &self.ref_bars[i];
            let w_i = self.bar_weights[i];
            let r_dir = self.ref_dirs[i];
            let r_ma5_sign = self.ref_ma5_signs[i];
            let r_ma20_sign = self.ref_ma20_signs[i];

            for j in j_lo..=j_hi {
                let step_dir = usize::from(cand_dirs[j] != r_dir);
                if !dir_has_overflow && step_dir >= dir_states {
                    continue;
                }
                let c = &cand_window[j];
                let step_pos = usize::from(
                    self.match_ma_position
                        && (value_sign(c.ma5_dist) != r_ma5_sign
                            || value_sign(c.ma20_dist) != r_ma20_sign),
                );
                if step_pos >= pos_states {
                    continue;
                }

                let cb = (r.body as f64 - c.body as f64).abs();
                let ct = ((r.upper_tail as f64 - c.upper_tail as f64).abs()
                    + (r.lower_tail as f64 - c.lower_tail as f64).abs())
                    * 0.5;
                let cg = (r.gap as f64 - c.gap as f64).abs();
                let mut tot = 0.0f64;
                if self.dtw_k_body > 0.0 {
                    tot += cb * self.dtw_k_body;
                }
                if self.dtw_k_tail > 0.0 {
                    tot += ct * self.dtw_k_tail;
                }
                if self.dtw_k_gap > 0.0 {
                    tot += cg * self.dtw_k_gap;
                }
                if self.dtw_k_pos > 0.0 {
                    let cp = ((r.ma5_dist as f64 - c.ma5_dist as f64).abs()
                        + (r.ma20_dist as f64 - c.ma20_dist as f64).abs())
                        * 0.5;
                    tot += cp * self.dtw_k_pos;
                }
                if self.dtw_k_vol > 0.0 {
                    let cv = (r.vol_ratio as f64 - c.vol_ratio as f64).abs();
                    tot += cv * self.dtw_k_vol;
                }
                let cell_cost = tot * w_i;

                if i == 0 && j == 0 {
                    let start_d =
                        if dir_has_overflow { step_dir.min(dir_states - 1) } else { step_dir };
                    dp[0][0][start_d * pos_states + step_pos] = cell_cost;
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
                    let dec_dir = u8::from(prev_d < next_d) * BACK_DEC_DIR_BIT;

                    for prev_p in 0..pos_states {
                        let next_p = prev_p + step_pos;
                        if next_p >= pos_states {
                            continue;
                        }
                        let prev_state = prev_d * pos_states + prev_p;
                        let mut best_pred = f64::INFINITY;
                        let mut bp = 0u8;
                        if i > 0 && j > 0 && dp[i - 1][j - 1][prev_state] < best_pred {
                            best_pred = dp[i - 1][j - 1][prev_state];
                            bp = 0;
                        }
                        if i > 0 && dp[i - 1][j][prev_state] < best_pred {
                            best_pred = dp[i - 1][j][prev_state];
                            bp = 1;
                        }
                        if j > 0 && dp[i][j - 1][prev_state] < best_pred {
                            best_pred = dp[i][j - 1][prev_state];
                            bp = 2;
                        }
                        if !best_pred.is_finite() {
                            continue;
                        }
                        let cand_cost = best_pred + cell_cost;
                        let next_state = next_d * pos_states + next_p;
                        if cand_cost < dp[i][j][next_state] {
                            dp[i][j][next_state] = cand_cost;
                            let dec_pos = u8::from(prev_p < next_p) * BACK_DEC_POS_BIT;
                            back[i][j][next_state] = bp | dec_dir | dec_pos;
                        }
                    }
                }
            }
        }

        let mut best_outcome = self.score_direct(cand_window, cand_dir_window);

        for end_d in 0..dir_states {
            for end_p in 0..pos_states {
                let end_state = end_d * pos_states + end_p;
                if !dp[n - 1][n - 1][end_state].is_finite() {
                    continue;
                }
                let mut i = n - 1;
                let mut j = n - 1;
                let mut d = end_d;
                let mut p = end_p;
                let mut sum_body = 0.0f64;
                let mut sum_tail = 0.0f64;
                let mut sum_gap = 0.0f64;
                let mut sum_pos = 0.0f64;
                let mut sum_vol = 0.0f64;
                let mut path_weight_sum = 0.0f64;
                let mut max_shift = 0usize;
                let mut dir_mismatches = 0usize;

                loop {
                    let r = &self.ref_bars[i];
                    let c = &cand_window[j];
                    let w_i = self.bar_weights[i];
                    sum_body += (r.body as f64 - c.body as f64).abs() * w_i;
                    sum_tail += ((r.upper_tail as f64 - c.upper_tail as f64).abs()
                        + (r.lower_tail as f64 - c.lower_tail as f64).abs())
                        * 0.5
                        * w_i;
                    sum_gap += (r.gap as f64 - c.gap as f64).abs() * w_i;
                    if self.match_ma_position {
                        sum_pos += ((r.ma5_dist as f64 - c.ma5_dist as f64).abs()
                            + (r.ma20_dist as f64 - c.ma20_dist as f64).abs())
                            * 0.5
                            * w_i;
                    }
                    if self.use_volume {
                        sum_vol += (r.vol_ratio as f64 - c.vol_ratio as f64).abs() * w_i;
                    }
                    if cand_dirs[j] != self.ref_dirs[i] {
                        dir_mismatches += 1;
                    }
                    path_weight_sum += w_i;
                    max_shift = max_shift.max(i.abs_diff(j));

                    if i == 0 && j == 0 {
                        break;
                    }
                    let entry = back[i][j][d * pos_states + p];
                    if (entry & BACK_DEC_DIR_BIT) != 0 {
                        d -= 1;
                    }
                    if (entry & BACK_DEC_POS_BIT) != 0 {
                        p -= 1;
                    }
                    match entry & BACK_DIR_MASK {
                        0 => {
                            i -= 1;
                            j -= 1;
                        }
                        1 => {
                            i -= 1;
                        }
                        _ => {
                            j -= 1;
                        }
                    }
                }

                let inv_w = 1.0 / path_weight_sum;
                if let Some(outcome) = self.finalize_score(
                    AvgDiffs {
                        body: sum_body * inv_w,
                        tail: sum_tail * inv_w,
                        gap: sum_gap * inv_w,
                        pos: sum_pos * inv_w,
                        vol: sum_vol * inv_w,
                    },
                    max_shift as u8,
                    dir_mismatches as u8,
                ) && best_outcome.as_ref().is_none_or(|cur| is_better_outcome(&outcome, cur))
                {
                    best_outcome = Some(outcome);
                }
            }
        }

        best_outcome
    }

    fn finalize_score(
        &self,
        diffs: AvgDiffs,
        dtw_shift: u8,
        dir_mismatches: u8,
    ) -> Option<ScoreOutcome> {
        let body = component_score(diffs.body, self.scale_body);
        let tail = component_score(diffs.tail, self.scale_tail);
        let gap = component_score(diffs.gap, self.scale_gap);
        let ma_position = self
            .match_ma_position
            .then(|| component_score(diffs.pos, self.scale_ma_position));
        let volume = self
            .use_volume
            .then(|| component_score(diffs.vol, self.scale_volume));

        let mut weighted_sum = body as f64 * self.weight_body
            + tail as f64 * self.weight_tail
            + gap as f64 * self.weight_gap;
        if let Some(p) = ma_position {
            weighted_sum += p as f64 * self.weight_ma_position;
        }
        if let Some(v) = volume {
            weighted_sum += v as f64 * self.weight_volume;
        }
        let score = ((weighted_sum / self.active_weight_sum) * 100.0).clamp(0.0, 100.0) as f32;
        if score < self.min_score {
            return None;
        }

        Some(ScoreOutcome {
            score,
            components: ComponentScores { body, tail, gap, ma_position, volume },
            dtw_shift,
            dir_mismatches,
        })
    }
}

#[inline]
fn is_better_outcome(cand: &ScoreOutcome, best: &ScoreOutcome) -> bool {
    match cand.score.total_cmp(&best.score) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Equal => {
            (cand.dtw_shift, cand.dir_mismatches) < (best.dtw_shift, best.dir_mismatches)
        }
    }
}

#[inline]
fn component_score(avg_diff: f64, scale: f64) -> f32 {
    (1.0 - (avg_diff / scale).min(1.0)).clamp(0.0, 1.0) as f32
}

fn validate_scoring(filters: &SearchFilters, scoring: &ScoringConfig) -> Result<(), PatternError> {
    let s = scoring.scales;
    if !s.body.is_finite()
        || s.body <= 0.0
        || !s.tail.is_finite()
        || s.tail <= 0.0
        || !s.gap.is_finite()
        || s.gap <= 0.0
        || !s.ma_position.is_finite()
        || s.ma_position <= 0.0
        || !s.volume.is_finite()
        || s.volume <= 0.0
    {
        return Err(PatternError::InvalidScoringConfig("눈금은 모두 0보다 큰 유한 값이어야 합니다."));
    }

    let w = scoring.weights;
    if !w.body.is_finite()
        || w.body < 0.0
        || !w.tail.is_finite()
        || w.tail < 0.0
        || !w.gap.is_finite()
        || w.gap < 0.0
        || !w.ma_position.is_finite()
        || w.ma_position < 0.0
        || !w.volume.is_finite()
        || w.volume < 0.0
    {
        return Err(PatternError::InvalidScoringConfig("가중치는 모두 0 이상의 유한 값이어야 합니다."));
    }

    let mut active_weight_sum = w.body as f64 + w.tail as f64 + w.gap as f64;
    if filters.match_ma_position {
        active_weight_sum += w.ma_position as f64;
    }
    if filters.volume != VolumeFilter::Off {
        active_weight_sum += w.volume as f64;
    }
    if !active_weight_sum.is_finite() || active_weight_sum <= 0.0 {
        return Err(PatternError::InvalidScoringConfig("활성 항목 가중치 합은 0보다 커야 합니다."));
    }

    if !scoring.min_score.is_finite() || !(0.0..=100.0).contains(&scoring.min_score) {
        return Err(PatternError::InvalidScoringConfig("최소 일치도는 0 이상 100 이하여야 합니다."));
    }
    Ok(())
}
