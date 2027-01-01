use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use pattern::{
    ATR_PERIOD, Alignment, BarColumns, BarFeatures, BarPosition, CONVERGENCE_THRESHOLD,
    CandleDirection, ComponentScales, ComponentWeights, DirectionMatch, FrameFilter, MA_DIST_CLAMP,
    MAX_WINDOW_BARS, MIN_FRAME_BARS, MIN_WINDOW_BARS, PatternError, PatternIndex, PatternMatch,
    PatternRef, ReferenceLocation, SLOPE20_THRESHOLD, SLOPE60_THRESHOLD, ScoringConfig,
    SearchFilters, Slope, StockScope, StockSeries, TrendFrame, VOL_SPIKE_THRESHOLD, VolumeFilter,
    classify_alignment, classify_bar_position, classify_slope, compute_series_indicators,
    deduplicate_nms, search, search_with_cancel,
};

struct RawSeries {
    cells: Vec<u32>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
}

impl RawSeries {
    fn as_columns(&self) -> BarColumns<'_> {
        BarColumns::new(
            &self.cells,
            &self.open,
            &self.high,
            &self.low,
            &self.close,
            &self.volume,
        )
        .unwrap()
    }

    fn to_stock_series(&self) -> StockSeries {
        StockSeries::from_bars(&self.as_columns())
    }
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

fn generate_trending_series(len: usize, seed: u64, drift: f64) -> RawSeries {
    let mut rng = SplitMix64::new(seed);
    let mut cells = Vec::with_capacity(len);
    let mut open = Vec::with_capacity(len);
    let mut high = Vec::with_capacity(len);
    let mut low = Vec::with_capacity(len);
    let mut close = Vec::with_capacity(len);
    let mut volume = Vec::with_capacity(len);

    let mut price = 10_000.0;
    for k in 0..len {
        cells.push(1_000 + k as u32);
        let gap_pct = (rng.next_f64() - 0.5) * 0.012;
        let body_pct = drift + (rng.next_f64() - 0.48) * 0.032;
        let o = (price * (1.0 + gap_pct)).max(100.0);
        let c = (o * (1.0 + body_pct)).max(100.0);
        let top = o.max(c);
        let bot = o.min(c);
        let h = top * (1.0 + rng.next_f64() * 0.015);
        let l = (bot * (1.0 - rng.next_f64() * 0.015)).max(50.0);
        let v = 100_000.0 * (0.4 + rng.next_f64() * 2.2);

        open.push(o);
        high.push(h);
        low.push(l);
        close.push(c);
        volume.push(v);
        price = c;
    }

    RawSeries { cells, open, high, low, close, volume }
}

fn apply_candle_shapes(
    raw: &mut RawSeries,
    start: usize,
    shapes: &[(f64, f64, f64, f64, f64)],
) {
    let ind = compute_series_indicators(&raw.as_columns());
    let base_atr = ind.atr20[start - 1];
    let base_vma = ind.vma20[start - 1];
    let mut prev_c = raw.close[start - 1];

    for (offset, &(gap_atr, body_atr, up_atr, lo_atr, vol_mult)) in shapes.iter().enumerate() {
        let k = start + offset;
        let o = (prev_c + gap_atr * base_atr).max(100.0);
        let c = (o + body_atr * base_atr).max(100.0);
        let top = o.max(c);
        let bot = o.min(c);
        let h = top + up_atr.max(0.0) * base_atr;
        let l = (bot - lo_atr.max(0.0) * base_atr).max(50.0);
        raw.open[k] = o;
        raw.close[k] = c;
        raw.high[k] = h;
        raw.low[k] = l;
        raw.volume[k] = base_vma * vol_mult;
        prev_c = c;
    }
}

fn sample_bar_feature(body: f32, dir: CandleDirection) -> BarFeatures {
    BarFeatures {
        body,
        upper_tail: 0.2,
        lower_tail: 0.2,
        gap: 0.05,
        vol_ratio: 0.0,
        ma5_dist: 0.5,
        ma20_dist: 1.0,
        dir,
    }
}

fn sample_frame() -> TrendFrame {
    TrendFrame {
        alignment: Alignment::FullBullish,
        slope20: Slope::Up,
        slope60: Slope::Up,
        position: BarPosition::Above5,
    }
}

#[test]
fn defaults_match_documented_contract() {
    assert_eq!(MIN_WINDOW_BARS, 3);
    assert_eq!(MAX_WINDOW_BARS, 15);
    assert_eq!(ATR_PERIOD, 20);
    assert_eq!(MIN_FRAME_BARS, 65);
    assert_eq!(CONVERGENCE_THRESHOLD, 0.03);
    assert_eq!(SLOPE20_THRESHOLD, 0.006);
    assert_eq!(SLOPE60_THRESHOLD, 0.003);
    assert_eq!(MA_DIST_CLAMP, 4.0);
    assert_eq!(VOL_SPIKE_THRESHOLD, 0.6);

    let ff = FrameFilter::default();
    assert!(ff.alignment);
    assert!(!ff.slope20);
    assert!(!ff.slope60);
    assert!(!ff.bar_position);

    let sf = SearchFilters::default();
    assert_eq!(sf.frame, ff);
    assert!(!sf.match_ma_position);
    assert!(!sf.use_dtw);
    assert_eq!(sf.volume, VolumeFilter::Off);
    assert_eq!(sf.direction, DirectionMatch::All);
    assert_eq!(sf.cell_range, None);
    assert_eq!(sf.stock_scope, StockScope::All);

    let sc = ScoringConfig::default();
    assert_eq!(sc.scales, ComponentScales { body: 1.1, tail: 0.8, gap: 0.8, ma_position: 1.4, volume: 1.6 });
    assert_eq!(sc.weights, ComponentWeights { body: 35.0, tail: 25.0, gap: 12.0, ma_position: 18.0, volume: 10.0 });
    assert_eq!(sc.min_score, 60.0);
    assert_eq!(sc.max_results, 30);
    assert_eq!(sc.max_per_stock, 3);
    assert_eq!(sc.min_separation_bars, 10);

    assert!(Alignment::FullBullish.is_bullish());
    assert!(Alignment::ShortBullish.is_bullish());
    assert!(!Alignment::Converging.is_bullish());
    assert!(!Alignment::Bearish.is_bullish());
    assert!(!Alignment::Mixed.is_bullish());
}

#[test]
fn bar_columns_rejects_invalid_inputs_at_boundary() {
    let cells = [1, 2, 3];
    let o = [10.0, 11.0, 12.0];
    let h = [12.0, 13.0, 14.0];
    let l = [9.0, 10.0, 11.0];
    let c = [11.0, 12.0, 13.0];
    let v = [100.0, 0.0, 200.0];
    assert!(BarColumns::new(&cells, &o, &h, &l, &c, &v).is_ok());

    assert_eq!(
        BarColumns::new(&cells[..2], &o, &h, &l, &c, &v).unwrap_err(),
        PatternError::ColumnLengthMismatch
    );
    assert_eq!(
        BarColumns::new(&[1, 2, 2], &o, &h, &l, &c, &v).unwrap_err(),
        PatternError::NonAscendingCells { bar: 2, prev: 2, curr: 2 }
    );
    assert_eq!(
        BarColumns::new(&[1, 3, 2], &o, &h, &l, &c, &v).unwrap_err(),
        PatternError::NonAscendingCells { bar: 2, prev: 3, curr: 2 }
    );
    assert_eq!(
        BarColumns::new(&cells, &[10.0, 0.0, 12.0], &h, &l, &c, &v).unwrap_err(),
        PatternError::InvalidOhlc { bar: 1 }
    );
    assert_eq!(
        BarColumns::new(&cells, &[10.0, f64::NAN, 12.0], &h, &l, &c, &v).unwrap_err(),
        PatternError::InvalidOhlc { bar: 1 }
    );
    assert_eq!(
        BarColumns::new(&cells, &o, &h, &[9.0, 11.5, 11.0], &c, &v).unwrap_err(),
        PatternError::InvalidOhlc { bar: 1 }
    );
    assert_eq!(
        BarColumns::new(&cells, &o, &[12.0, 11.5, 14.0], &l, &c, &v).unwrap_err(),
        PatternError::InvalidOhlc { bar: 1 }
    );
    assert_eq!(
        BarColumns::new(&cells, &o, &h, &l, &c, &[100.0, -1.0, 200.0]).unwrap_err(),
        PatternError::InvalidVolume { bar: 1 }
    );
    assert_eq!(
        BarColumns::new(&cells, &o, &h, &l, &c, &[100.0, f64::INFINITY, 200.0]).unwrap_err(),
        PatternError::InvalidVolume { bar: 1 }
    );
}

#[test]
fn pattern_ref_and_search_boundary_validation() {
    let f = sample_bar_feature(0.5, CandleDirection::Up);
    assert_eq!(
        PatternRef::from_features(vec![f; 2], sample_frame(), None).unwrap_err(),
        PatternError::InvalidWindowLength { len: 2 }
    );
    assert_eq!(
        PatternRef::from_features(vec![f; 16], sample_frame(), None).unwrap_err(),
        PatternError::InvalidWindowLength { len: 16 }
    );
    assert!(PatternRef::from_features(vec![f; 3], sample_frame(), None).is_ok());
    assert!(PatternRef::from_features(vec![f; 15], sample_frame(), None).is_ok());

    let mut bad_feat = f;
    bad_feat.gap = f32::NAN;
    assert_eq!(
        PatternRef::from_features(vec![f, bad_feat, f], sample_frame(), None).unwrap_err(),
        PatternError::NonFiniteFeature { bar: 1 }
    );

    let raw = generate_trending_series(100, 1, 0.002);
    let series = raw.to_stock_series();
    assert_eq!(
        series.extract_ref(0, 75, 70).unwrap_err(),
        PatternError::BarRangeOutOfBounds { start_bar: 75, end_bar: 70, len: 100 }
    );
    assert_eq!(
        series.extract_ref(0, 95, 100).unwrap_err(),
        PatternError::BarRangeOutOfBounds { start_bar: 95, end_bar: 100, len: 100 }
    );
    assert_eq!(
        series.extract_ref(0, 70, 71).unwrap_err(),
        PatternError::InvalidWindowLength { len: 2 }
    );
    assert_eq!(
        series.extract_ref(0, 60, 63).unwrap_err(),
        PatternError::InsufficientHistory { end_bar: 63 }
    );

    let valid_ref = series.extract_ref(0, 70, 74).unwrap();
    let index = PatternIndex::new(vec![series]);

    let mut bad_scoring = ScoringConfig::default();
    bad_scoring.scales.body = 0.0;
    assert!(matches!(
        search(&index, &valid_ref, &SearchFilters::default(), &bad_scoring),
        Err(PatternError::InvalidScoringConfig(_))
    ));

    let bad_weights = ScoringConfig {
        weights: ComponentWeights {
            body: 0.0,
            tail: 0.0,
            gap: 0.0,
            ma_position: 10.0,
            volume: 10.0,
        },
        ..ScoringConfig::default()
    };
    assert!(matches!(
        search(&index, &valid_ref, &SearchFilters::default(), &bad_weights),
        Err(PatternError::InvalidScoringConfig(_))
    ));

    let bad_min = ScoringConfig { min_score: 101.0, ..ScoringConfig::default() };
    assert!(matches!(
        search(&index, &valid_ref, &SearchFilters::default(), &bad_min),
        Err(PatternError::InvalidScoringConfig(_))
    ));

    let bad_cell_range = SearchFilters {
        cell_range: Some((2000, 1500)),
        ..SearchFilters::default()
    };
    assert_eq!(
        search(&index, &valid_ref, &bad_cell_range, &ScoringConfig::default()).unwrap_err(),
        PatternError::InvalidCellRange { start: 2000, end: 1500 }
    );

    let bad_single = SearchFilters {
        stock_scope: StockScope::Single(1),
        ..SearchFilters::default()
    };
    assert_eq!(
        search(&index, &valid_ref, &bad_single, &ScoringConfig::default()).unwrap_err(),
        PatternError::InvalidStockIndex { stock_index: 1, stock_count: 1 }
    );

    let bad_subset = SearchFilters {
        stock_scope: StockScope::Subset(vec![0, 5]),
        ..SearchFilters::default()
    };
    assert_eq!(
        search(&index, &valid_ref, &bad_subset, &ScoringConfig::default()).unwrap_err(),
        PatternError::InvalidStockIndex { stock_index: 5, stock_count: 1 }
    );
}

#[test]
fn indicator_warmup_and_exact_values() {
    let n = 130;
    let cells: Vec<u32> = (0..n as u32).collect();
    let close: Vec<f64> = (1..=n).map(|k| 100.0 + k as f64 * 2.0).collect();
    let open: Vec<f64> = close.iter().map(|&c| c - 1.0).collect();
    let high: Vec<f64> = close.iter().map(|&c| c + 3.0).collect();
    let low: Vec<f64> = open.iter().map(|&o| o - 2.0).collect();
    let volume: Vec<f64> = (1..=n).map(|k| k as f64 * 10.0).collect();

    let cols = BarColumns::new(&cells, &open, &high, &low, &close, &volume).unwrap();
    let ind = compute_series_indicators(&cols);

    for k in 0..4 {
        assert!(ind.ma5[k].is_nan());
    }
    assert!((ind.ma5[4] - 106.0).abs() < 1e-12);

    for k in 0..19 {
        assert!(ind.ma20[k].is_nan());
        assert!(ind.atr20[k].is_nan());
        assert!(ind.vma20[k].is_nan());
    }
    assert!((ind.ma20[19] - 121.0).abs() < 1e-12);
    assert!((ind.vma20[19] - 105.0).abs() < 1e-12);
    assert!((ind.atr20[19] - 6.0).abs() < 1e-12);

    for k in 0..59 {
        assert!(ind.ma60[k].is_nan());
    }
    assert!(ind.ma60[59].is_finite());

    for k in 0..119 {
        assert!(ind.ma120[k].is_nan());
    }
    assert!(ind.ma120[119].is_finite());
}

#[test]
fn true_range_accounts_for_overnight_gaps() {
    let mut cells = Vec::new();
    let mut open = Vec::new();
    let mut high = Vec::new();
    let mut low = Vec::new();
    let mut close = Vec::new();
    let mut volume = Vec::new();

    for k in 0..21 {
        cells.push(k as u32);
        if k == 20 {
            open.push(150.0);
            high.push(152.0);
            low.push(149.0);
            close.push(151.0);
        } else {
            open.push(100.0);
            high.push(102.0);
            low.push(98.0);
            close.push(100.0);
        }
        volume.push(1000.0);
    }

    let cols = BarColumns::new(&cells, &open, &high, &low, &close, &volume).unwrap();
    let ind = compute_series_indicators(&cols);
    assert!((ind.atr20[19] - 4.0).abs() < 1e-12);
    let expected_atr20 = (19.0 * 4.0 + (152.0 - 100.0)) / 20.0;
    assert!((ind.atr20[20] - expected_atr20).abs() < 1e-12);
}

#[test]
fn classifies_all_alignments_slopes_and_bar_positions() {
    assert_eq!(classify_alignment(102.0, 101.0, 100.0, Some(90.0)), Alignment::Converging);
    assert_eq!(classify_alignment(120.0, 110.0, 100.0, Some(95.0)), Alignment::FullBullish);
    assert_eq!(classify_alignment(120.0, 110.0, 100.0, Some(100.0)), Alignment::ShortBullish);
    assert_eq!(classify_alignment(120.0, 110.0, 100.0, None), Alignment::ShortBullish);
    assert_eq!(classify_alignment(90.0, 100.0, 110.0, Some(120.0)), Alignment::Bearish);
    assert_eq!(classify_alignment(115.0, 100.0, 110.0, Some(90.0)), Alignment::Mixed);

    assert_eq!(classify_slope(101.0, 100.0, SLOPE20_THRESHOLD), Slope::Up);
    assert_eq!(classify_slope(99.0, 100.0, SLOPE20_THRESHOLD), Slope::Down);
    assert_eq!(classify_slope(100.5, 100.0, SLOPE20_THRESHOLD), Slope::Flat);
    assert_eq!(classify_slope(100.6, 100.0, SLOPE20_THRESHOLD), Slope::Flat);
    assert_eq!(classify_slope(100.4, 100.0, SLOPE60_THRESHOLD), Slope::Up);
    assert_eq!(classify_slope(100.0, 0.0, SLOPE60_THRESHOLD), Slope::Flat);

    assert_eq!(
        classify_bar_position(105.0, 99.0, 108.0, 107.0, 106.0, 100.0),
        BarPosition::Support60
    );
    assert_eq!(
        classify_bar_position(98.0, 97.0, 104.0, 105.0, 100.0, 90.0),
        BarPosition::Cross20
    );
    assert_eq!(
        classify_bar_position(102.0, 99.0, 106.0, 107.0, 100.0, 90.0),
        BarPosition::Support20
    );
    assert_eq!(
        classify_bar_position(103.0, 102.0, 107.0, 105.0, 100.0, 90.0),
        BarPosition::Cross5
    );
    assert_eq!(
        classify_bar_position(106.0, 105.5, 109.0, 105.0, 100.0, 90.0),
        BarPosition::Above5
    );
    assert_eq!(
        classify_bar_position(103.0, 101.0, 102.0, 105.0, 100.0, 90.0),
        BarPosition::Between5And20
    );
    assert_eq!(
        classify_bar_position(96.0, 94.0, 95.0, 105.0, 100.0, 90.0),
        BarPosition::Between20And60
    );
    assert_eq!(
        classify_bar_position(88.0, 85.0, 86.0, 105.0, 100.0, 90.0),
        BarPosition::Below60
    );
}

#[test]
fn halt_gaps_and_zero_atr_exclude_affected_windows() {
    let mut raw = generate_trending_series(160, 42, 0.002);
    for k in 100..160 {
        raw.cells[k] += 5;
    }
    let series = raw.to_stock_series();
    assert_eq!(series.valid_run(100), 0);
    assert!(series.bar_features(100).is_none());
    assert_eq!(series.valid_run(101), 1);
    assert_eq!(series.valid_run(104), 4);
    assert_eq!(series.valid_run(105), 5);
    assert_eq!(
        series.extract_ref(0, 100, 104).unwrap_err(),
        PatternError::InsufficientHistory { end_bar: 104 }
    );
    assert!(series.extract_ref(0, 101, 105).is_ok());

    let mut flat = generate_trending_series(160, 77, 0.001);
    for k in 80..105 {
        flat.open[k] = 5000.0;
        flat.high[k] = 5000.0;
        flat.low[k] = 5000.0;
        flat.close[k] = 5000.0;
    }
    let flat_series = flat.to_stock_series();
    assert_eq!(flat_series.valid_run(101), 0);
    assert!(flat_series.bar_features(101).is_none());
    assert_eq!(
        flat_series.extract_ref(0, 99, 103).unwrap_err(),
        PatternError::InsufficientHistory { end_bar: 103 }
    );

    let mut zero_vol = generate_trending_series(100, 99, 0.001);
    zero_vol.volume[75] = 0.0;
    let zv_series = zero_vol.to_stock_series();
    let feat = zv_series.bar_features(75).unwrap();
    assert_eq!(feat.vol_ratio, 0.0);
    assert!(feat.ma5_dist.abs() <= MA_DIST_CLAMP);
    assert!(feat.ma20_dist.abs() <= MA_DIST_CLAMP);
}

#[test]
fn self_exclusion_and_saved_feature_query_behavior() {
    let raw = generate_trending_series(220, 123, 0.002);
    let series_a = raw.to_stock_series();
    let series_b = raw.to_stock_series();
    let index = PatternIndex::new(vec![series_a, series_b]);

    let query = index.stock(0).unwrap().extract_ref(0, 120, 124).unwrap();
    let filters = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        ..SearchFilters::default()
    };
    let scoring = ScoringConfig { min_score: 99.0, min_separation_bars: 10, ..ScoringConfig::default() };

    let out = search(&index, &query, &filters, &scoring).unwrap();
    assert!(out.matches.iter().all(|m| !(m.stock_index == 0 && m.end_bar.abs_diff(124) < 10)));
    assert!(out.matches.iter().any(|m| m.stock_index == 1 && m.end_bar == 124 && m.score >= 99.9));

    let saved_query = PatternRef::from_features(query.bars().to_vec(), query.frame(), None).unwrap();
    let out_saved = search(&index, &saved_query, &filters, &scoring).unwrap();
    assert!(out_saved.matches.iter().any(|m| m.stock_index == 0 && m.end_bar == 124 && m.score >= 99.9));
    assert!(out_saved.matches.iter().any(|m| m.stock_index == 1 && m.end_bar == 124 && m.score >= 99.9));
}

#[test]
fn filters_direction_volume_ma_position_frame_cell_range_and_scope() {
    let mut base = generate_trending_series(160, 200, 0.003);
    let pattern_shapes = [
        (0.05, 0.9, 0.15, 0.1, 1.0),
        (0.0, -0.4, 0.1, 0.2, 0.9),
        (-0.05, -0.35, 0.1, 0.15, 0.8),
        (0.05, 0.6, 0.15, 0.1, 1.1),
        (0.1, 1.0, 0.1, 0.1, 2.5),
    ];
    apply_candle_shapes(&mut base, 110, &pattern_shapes);

    let mut one_dir_flip = base.clone_raw();
    let mut flipped = pattern_shapes;
    flipped[1].1 = 0.25;
    apply_candle_shapes(&mut one_dir_flip, 110, &flipped);

    let mut no_vol_spike = base.clone_raw();
    let mut quiet = pattern_shapes;
    quiet[4].4 = 0.8;
    apply_candle_shapes(&mut no_vol_spike, 110, &quiet);

    let index = PatternIndex::new(vec![
        base.to_stock_series(),
        one_dir_flip.to_stock_series(),
        no_vol_spike.to_stock_series(),
    ]);

    let query = index.stock(0).unwrap().extract_ref(0, 110, 114).unwrap();
    let scoring = ScoringConfig { min_score: 50.0, ..ScoringConfig::default() };

    let dir_all = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        direction: DirectionMatch::All,
        ..SearchFilters::default()
    };
    let out_all = search(&index, &query, &dir_all, &scoring).unwrap();
    assert!(!out_all.matches.iter().any(|m| m.stock_index == 1 && m.end_bar == 114));
    assert!(out_all.matches.iter().any(|m| m.stock_index == 2 && m.end_bar == 114));

    let dir_80 = SearchFilters { direction: DirectionMatch::AtLeast80Percent, ..dir_all.clone() };
    let out_80 = search(&index, &query, &dir_80, &scoring).unwrap();
    let m1 = out_80.matches.iter().find(|m| m.stock_index == 1 && m.end_bar == 114).unwrap();
    assert_eq!(m1.dir_mismatches, 1);

    let vol_spike = SearchFilters { volume: VolumeFilter::Spike, ..dir_all.clone() };
    let out_spike = search(&index, &query, &vol_spike, &scoring).unwrap();
    assert!(!out_spike.matches.iter().any(|m| m.stock_index == 2 && m.end_bar == 114));

    let vol_similar = SearchFilters { volume: VolumeFilter::Similar, ..dir_all.clone() };
    let out_sim = search(&index, &query, &vol_similar, &scoring).unwrap();
    let m2 = out_sim.matches.iter().find(|m| m.stock_index == 2 && m.end_bar == 114).unwrap();
    assert!(m2.components.volume.is_some());
    assert!(m2.components.ma_position.is_none());

    let ma_pos = SearchFilters { match_ma_position: true, ..dir_all.clone() };
    let out_ma = search(&index, &query, &ma_pos, &scoring).unwrap();
    let m2_ma = out_ma.matches.iter().find(|m| m.stock_index == 2 && m.end_bar == 114).unwrap();
    assert!(m2_ma.components.ma_position.is_some());

    let end_cell = index.stock(2).unwrap().cells()[114];
    let cell_only = SearchFilters {
        cell_range: Some((end_cell, end_cell)),
        ..dir_all.clone()
    };
    let out_cell = search(&index, &query, &cell_only, &scoring).unwrap();
    assert!(out_cell.matches.iter().all(|m| m.end_cell == end_cell));
    assert!(out_cell.matches.iter().any(|m| m.stock_index == 2 && m.end_bar == 114));

    let start_cell = index.stock(2).unwrap().cells()[115 - query.len()];
    for touched in [start_cell, end_cell] {
        let without = SearchFilters { excluded_cells: Some((touched, touched)), ..dir_all.clone() };
        let found = search(&index, &query, &without, &scoring).unwrap();
        assert!(!found.matches.iter().any(|m| m.stock_index == 2 && m.end_bar == 114));
    }
    let beside = SearchFilters { excluded_cells: Some((end_cell + 1, end_cell + 5)), ..dir_all.clone() };
    assert!(search(&index, &query, &beside, &scoring).unwrap().matches.iter().any(|m| m.stock_index == 2 && m.end_bar == 114));

    let subset_dup = SearchFilters {
        stock_scope: StockScope::Subset(vec![2, 2]),
        cell_range: Some((end_cell, end_cell)),
        ..dir_all
    };
    let out_sub = search(&index, &query, &subset_dup, &scoring).unwrap();
    assert_eq!(out_sub.stats.scanned, 1);
    assert_eq!(out_sub.matches.len(), 1);
    assert_eq!(out_sub.matches[0].stock_index, 2);
}

#[test]
fn dtw_finds_time_shifted_pattern_with_direction_all() {
    let mut ref_raw = generate_trending_series(160, 301, 0.002);
    let mut shifted_raw = ref_raw.clone_raw();

    let ref_shapes = [
        (0.0, 0.9, 0.1, 0.1, 1.0),
        (0.0, -0.45, 0.1, 0.15, 0.9),
        (0.0, -0.45, 0.1, 0.15, 0.9),
        (0.0, 0.7, 0.1, 0.1, 1.2),
        (0.0, 0.7, 0.1, 0.1, 1.2),
        (0.0, 1.1, 0.1, 0.1, 1.8),
    ];
    let shifted_shapes = [
        (0.0, 0.9, 0.1, 0.1, 1.0),
        (0.0, -0.45, 0.1, 0.15, 0.9),
        (0.0, 0.7, 0.1, 0.1, 1.2),
        (0.0, 0.7, 0.1, 0.1, 1.2),
        (0.0, 0.7, 0.1, 0.1, 1.2),
        (0.0, 1.1, 0.1, 0.1, 1.8),
    ];
    apply_candle_shapes(&mut ref_raw, 110, &ref_shapes);
    apply_candle_shapes(&mut shifted_raw, 110, &shifted_shapes);

    let index = PatternIndex::new(vec![ref_raw.to_stock_series(), shifted_raw.to_stock_series()]);
    let query = index.stock(0).unwrap().extract_ref(0, 110, 115).unwrap();
    let end_cell = index.stock(1).unwrap().cells()[115];

    let base_filters = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        direction: DirectionMatch::All,
        cell_range: Some((end_cell, end_cell)),
        stock_scope: StockScope::Single(1),
        ..SearchFilters::default()
    };
    let scoring = ScoringConfig { min_score: 75.0, ..ScoringConfig::default() };

    let direct = search(&index, &query, &base_filters, &scoring).unwrap();
    assert!(direct.matches.is_empty());

    let dtw_filters = SearchFilters { use_dtw: true, ..base_filters };
    let warped = search(&index, &query, &dtw_filters, &scoring).unwrap();
    assert_eq!(warped.matches.len(), 1);
    let m = warped.matches[0];
    assert_eq!(m.stock_index, 1);
    assert_eq!(m.end_bar, 115);
    assert_eq!(m.dir_mismatches, 0);
    assert!(m.dtw_shift >= 1);
    assert!(m.score >= 85.0);
}

#[test]
fn nms_enforces_separation_caps_and_deterministic_tie_breaking() {
    let make = |stock_index, end_bar, score| PatternMatch {
        stock_index,
        start_bar: end_bar - 4,
        end_bar,
        end_cell: end_bar as u32,
        score,
        components: pattern::ComponentScores {
            body: 0.9,
            tail: 0.9,
            gap: 0.9,
            ma_position: None,
            volume: None,
        },
        dtw_shift: 0,
        dir_mismatches: 0,
        frame: sample_frame(),
    };

    let cands = vec![
        make(1, 100, 80.0),
        make(0, 100, 80.0),
        make(0, 120, 80.0),
        make(0, 115, 79.0),
        make(0, 140, 80.0),
        make(0, 160, 80.0),
        make(2, 100, 85.0),
    ];
    let scoring = ScoringConfig {
        max_results: 4,
        max_per_stock: 2,
        min_separation_bars: 10,
        ..ScoringConfig::default()
    };
    let out = deduplicate_nms(cands, 5, &scoring);
    assert_eq!(out.len(), 4);
    assert_eq!((out[0].stock_index, out[0].end_bar), (2, 100));
    assert_eq!((out[1].stock_index, out[1].end_bar), (0, 160));
    assert_eq!((out[2].stock_index, out[2].end_bar), (0, 140));
    assert_eq!((out[3].stock_index, out[3].end_bar), (1, 100));

    let zero_cap = ScoringConfig { max_results: 0, ..scoring };
    assert!(deduplicate_nms(out, 5, &zero_cap).is_empty());
}

#[test]
fn negative_zero_ma_distance_matches_positive_zero() {
    let mut raw = generate_trending_series(120, 404, 0.002);
    let end_bar = 90;
    for k in 65..=90 {
        let mid = 10_000.0;
        raw.open[k] = mid - 50.0;
        raw.close[k] = mid;
        raw.high[k] = mid + 60.0;
        raw.low[k] = mid - 70.0;
        raw.volume[k] = 100_000.0;
    }
    let series = raw.to_stock_series();
    let ref_actual = series.extract_ref(0, end_bar - 2, end_bar).unwrap();
    assert_eq!(ref_actual.len(), 3);
    assert!(!ref_actual.is_empty());
    assert_eq!(
        ref_actual.location(),
        Some(ReferenceLocation { stock_index: 0, end_bar })
    );
    for b in ref_actual.bars() {
        assert_eq!(b.ma5_dist, 0.0);
        assert_eq!(b.ma20_dist, 0.0);
    }

    let neg_zero_bars: Vec<BarFeatures> = ref_actual
        .bars()
        .iter()
        .map(|&b| BarFeatures { ma5_dist: -0.0_f32, ma20_dist: -0.0_f32, ..b })
        .collect();
    let query_pos =
        PatternRef::from_features(ref_actual.bars().to_vec(), ref_actual.frame(), None).unwrap();
    let query_neg =
        PatternRef::from_features(neg_zero_bars, ref_actual.frame(), None).unwrap();

    let cell = series.cells()[end_bar];
    let index = PatternIndex::new(vec![series]);
    let filters = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        match_ma_position: true,
        cell_range: Some((cell, cell)),
        ..SearchFilters::default()
    };
    let scoring = ScoringConfig { min_score: 99.0, ..ScoringConfig::default() };

    let out_pos = search(&index, &query_pos, &filters, &scoring).unwrap();
    let out_neg = search(&index, &query_neg, &filters, &scoring).unwrap();
    assert_eq!(out_pos.matches.len(), 1);
    assert_eq!(out_pos, out_neg);
}

#[test]
fn dtw_rejects_unreachable_direction_all_and_respects_individual_frame_toggles() {
    let mut ref_raw = generate_trending_series(160, 601, 0.002);
    let mut wrong_end_raw = ref_raw.clone_raw();
    let mut flip_end = [
        (0.0, 0.8, 0.1, 0.1, 1.0),
        (0.0, -0.5, 0.1, 0.1, 1.0),
        (0.0, 0.7, 0.1, 0.1, 1.0),
        (0.0, 0.9, 0.1, 0.1, 1.0),
    ];
    apply_candle_shapes(&mut ref_raw, 110, &flip_end);
    flip_end[3].1 = -0.9;
    apply_candle_shapes(&mut wrong_end_raw, 110, &flip_end);

    let index = PatternIndex::new(vec![ref_raw.to_stock_series(), wrong_end_raw.to_stock_series()]);
    let query = index.stock(0).unwrap().extract_ref(0, 110, 113).unwrap();
    let cell = index.stock(1).unwrap().cells()[113];
    let filters = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        use_dtw: true,
        direction: DirectionMatch::All,
        cell_range: Some((cell, cell)),
        stock_scope: StockScope::Single(1),
        ..SearchFilters::default()
    };
    let scoring = ScoringConfig { min_score: 0.0, ..ScoringConfig::default() };
    let out = search(&index, &query, &filters, &scoring).unwrap();
    assert!(out.matches.is_empty());

    let mut all_frames = Vec::new();
    for seed in 0..8 {
        let drift = if seed % 2 == 0 { 0.004 } else { -0.004 };
        all_frames.push(generate_trending_series(160, 700 + seed, drift).to_stock_series());
    }
    let multi = PatternIndex::new(all_frames);
    let q = multi.stock(0).unwrap().extract_ref(0, 130, 134).unwrap();
    let q_frame = q.frame();
    let check_filter = |ff: FrameFilter| {
        let f = SearchFilters {
            frame: ff,
            direction: DirectionMatch::Any,
            ..SearchFilters::default()
        };
        let res = search(&multi, &q, &f, &ScoringConfig { min_score: 0.0, max_results: 200, ..ScoringConfig::default() }).unwrap();
        for m in &res.matches {
            if ff.alignment {
                assert_eq!(m.frame.alignment, q_frame.alignment);
            }
            if ff.slope20 {
                assert_eq!(m.frame.slope20, q_frame.slope20);
            }
            if ff.slope60 {
                assert_eq!(m.frame.slope60, q_frame.slope60);
            }
            if ff.bar_position {
                assert_eq!(m.frame.position, q_frame.position);
            }
        }
        res.stats.passed_frame
    };

    let none_passed = check_filter(FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false });
    let align_passed = check_filter(FrameFilter { alignment: true, slope20: false, slope60: false, bar_position: false });
    let s20_passed = check_filter(FrameFilter { alignment: false, slope20: true, slope60: false, bar_position: false });
    let s60_passed = check_filter(FrameFilter { alignment: false, slope20: false, slope60: true, bar_position: false });
    let pos_passed = check_filter(FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: true });
    let all_passed = check_filter(FrameFilter { alignment: true, slope20: true, slope60: true, bar_position: true });

    assert!(all_passed <= align_passed);
    assert!(all_passed <= s20_passed);
    assert!(all_passed <= s60_passed);
    assert!(all_passed <= pos_passed);
    assert!(align_passed <= none_passed);
}

#[test]
fn cancellation_and_multithread_parity() {
    let stocks: Vec<StockSeries> = (0..80)
        .map(|i| generate_trending_series(140, 500 + i as u64, 0.002).to_stock_series())
        .collect();
    let index = PatternIndex::new(stocks);
    let query = index.stock(0).unwrap().extract_ref(0, 100, 105).unwrap();
    let scoring = ScoringConfig { min_score: 55.0, ..ScoringConfig::default() };

    for use_dtw in [false, true] {
        let filters = SearchFilters {
            use_dtw,
            direction: DirectionMatch::AtLeast80Percent,
            match_ma_position: true,
            volume: VolumeFilter::Similar,
            ..SearchFilters::default()
        };
        let single = search_with_cancel(&index, &query, &filters, &scoring, 1, &|| false).unwrap();
        let multi = search_with_cancel(&index, &query, &filters, &scoring, 4, &|| false).unwrap();
        assert_eq!(single, multi);
    }

    assert_eq!(
        search_with_cancel(&index, &query, &SearchFilters::default(), &scoring, 1, &|| true)
            .unwrap_err(),
        PatternError::Cancelled
    );

    let calls = AtomicUsize::new(0);
    assert_eq!(
        search_with_cancel(&index, &query, &SearchFilters::default(), &scoring, 1, &|| {
            calls.fetch_add(1, Ordering::Relaxed) >= 5
        })
        .unwrap_err(),
        PatternError::Cancelled
    );

    let flag = AtomicBool::new(false);
    let par_calls = AtomicUsize::new(0);
    assert_eq!(
        search_with_cancel(&index, &query, &SearchFilters::default(), &scoring, 4, &|| {
            if par_calls.fetch_add(1, Ordering::Relaxed) >= 2 {
                flag.store(true, Ordering::Relaxed);
            }
            flag.load(Ordering::Relaxed)
        })
        .unwrap_err(),
        PatternError::Cancelled
    );
}

#[test]
fn dtw_direction_filter_is_monotonic_from_all_to_80_percent() {
    let len = 100;
    let cells: Vec<u32> = (0..len as u32).collect();
    let mut open = vec![10_000.0; len];
    let mut high = vec![10_050.0; len];
    let mut low = vec![9_950.0; len];
    let mut close = vec![10_000.0; len];
    let volume = vec![100_000.0; len];

    let c_open: [f64; 5] = [10_000.0, 10_000.0, 10_000.0, 10_000.0, 10_000.0];
    let c_close: [f64; 5] = [10_100.0, 9_999.0, 10_001.0, 10_100.0, 10_100.0];
    for (idx, (&o, &c)) in c_open.iter().zip(&c_close).enumerate() {
        let k = 80 + idx;
        open[k] = o;
        close[k] = c;
        high[k] = o.max(c);
        low[k] = o.min(c);
    }

    let cols = BarColumns::new(&cells, &open, &high, &low, &close, &volume).unwrap();
    let series = StockSeries::from_bars(&cols);
    let end_cell = series.cells()[84];
    let frame = series.trend_frame(84).unwrap();
    let mk = |body: f32, gap: f32, dir: CandleDirection| BarFeatures {
        body,
        upper_tail: 0.0,
        lower_tail: 0.0,
        gap,
        vol_ratio: 0.0,
        ma5_dist: 0.0,
        ma20_dist: 0.0,
        dir,
    };
    let ref_bars = vec![
        mk(1.0, 0.0, CandleDirection::Up),
        mk(0.01, -1.0, CandleDirection::Up),
        mk(-0.01, 0.01, CandleDirection::Down),
        mk(1.0, -0.01, CandleDirection::Up),
        mk(1.0, 0.0, CandleDirection::Up),
    ];
    let query = PatternRef::from_features(ref_bars, frame, None).unwrap();
    let index = PatternIndex::new(vec![series]);
    let scoring = ScoringConfig { min_score: 50.0, ..ScoringConfig::default() };

    let filters_all = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        use_dtw: true,
        direction: DirectionMatch::All,
        cell_range: Some((end_cell, end_cell)),
        ..SearchFilters::default()
    };
    let filters_80 = SearchFilters { direction: DirectionMatch::AtLeast80Percent, ..filters_all.clone() };
    let filters_any = SearchFilters { direction: DirectionMatch::Any, ..filters_all.clone() };

    let out_all = search(&index, &query, &filters_all, &scoring).unwrap();
    let out_80 = search(&index, &query, &filters_80, &scoring).unwrap();
    let out_any = search(&index, &query, &filters_any, &scoring).unwrap();
    assert_eq!(out_all.matches.len(), 1);
    assert_eq!(out_80.matches.len(), 1);
    assert_eq!(out_any.matches.len(), 1);
    assert!(out_80.matches[0].dir_mismatches <= 1);
}

#[test]
fn handles_extreme_limits_tiny_atr_large_f32_and_large_price_sma() {
    let stocks: Vec<StockSeries> = (0..64)
        .map(|i| generate_trending_series(80, 900 + i as u64, 0.002).to_stock_series())
        .collect();
    let index = PatternIndex::new(stocks);
    let extracted = index.stock(0).unwrap().extract_ref(0, 70, 72).unwrap();
    let query = PatternRef::from_features(extracted.bars().to_vec(), extracted.frame(), None).unwrap();
    let open_filters = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        ..SearchFilters::default()
    };
    let uncapped = ScoringConfig { min_score: 0.0, max_per_stock: usize::MAX, ..ScoringConfig::default() };
    let out_uncapped = search_with_cancel(&index, &query, &open_filters, &uncapped, usize::MAX, &|| false).unwrap();
    assert!(!out_uncapped.matches.is_empty());

    let len = 80;
    let cells: Vec<u32> = (0..len as u32).collect();
    let mut open = vec![1e-40; len];
    let mut high = vec![1.1e-40; len];
    let mut low = vec![1e-40; len];
    let mut close = vec![1e-40; len];
    let volume = vec![1000.0; len];
    close[64] = 100.0;
    high[64] = 100.0;
    for k in 65..len {
        let p = 100.0 + (k - 64) as f64;
        open[k] = p;
        low[k] = p;
        close[k] = p + 1.0;
        high[k] = p + 1.0;
    }
    let tiny_cols = BarColumns::new(&cells, &open, &high, &low, &close, &volume).unwrap();
    let tiny_series = StockSeries::from_bars(&tiny_cols);
    assert_eq!(tiny_series.valid_run(64), 0);
    assert!(tiny_series.bar_features(64).is_none());
    assert_eq!(
        tiny_series.extract_ref(0, 64, 66).unwrap_err(),
        PatternError::InsufficientHistory { end_bar: 66 }
    );

    let mut huge_open = vec![1.0; len];
    let mut huge_high = vec![2.0; len];
    let mut huge_low = vec![1.0; len];
    let mut huge_close = vec![2.0; len];
    for k in 0..64 {
        huge_open[k] = 1e-37;
        huge_low[k] = 1e-37;
        huge_close[k] = 1.1e-37;
        huge_high[k] = 1.1e-37;
    }
    huge_open[64] = 1e-37;
    huge_low[64] = 1e-37;
    huge_close[64] = 2.0;
    huge_high[64] = 2.0;
    let huge_cols = BarColumns::new(&cells, &huge_open, &huge_high, &huge_low, &huge_close, &volume).unwrap();
    let huge_series = StockSeries::from_bars(&huge_cols);
    let huge_ext = huge_series.extract_ref(0, 64, 66).unwrap();
    let mut neg_bars = huge_ext.bars().to_vec();
    neg_bars[0].body = -neg_bars[0].body;
    let neg_query = PatternRef::from_features(neg_bars, huge_ext.frame(), None).unwrap();
    let huge_idx = PatternIndex::new(vec![huge_series]);
    let cell66 = huge_idx.stock(0).unwrap().cells()[66];
    let mut zero_body = ScoringConfig { min_score: 0.0, ..ScoringConfig::default() };
    zero_body.weights.body = 0.0;
    let direct_f = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        direction: DirectionMatch::Any,
        cell_range: Some((cell66, cell66)),
        ..SearchFilters::default()
    };
    let dtw_f = SearchFilters { use_dtw: true, ..direct_f.clone() };
    assert_eq!(search(&huge_idx, &neg_query, &direct_f, &ScoringConfig { min_score: 0.0, ..ScoringConfig::default() }).unwrap().matches.len(), 1);
    assert_eq!(search(&huge_idx, &neg_query, &dtw_f, &ScoringConfig { min_score: 0.0, ..ScoringConfig::default() }).unwrap().matches.len(), 1);
    assert_eq!(search(&huge_idx, &neg_query, &dtw_f, &zero_body).unwrap().matches.len(), 1);

    let big_len = 250;
    let big_cells: Vec<u32> = (0..big_len as u32).collect();
    let big_o = vec![1e306; big_len];
    let big_h = vec![1.01e306; big_len];
    let big_l = vec![0.99e306; big_len];
    let big_c = vec![1e306; big_len];
    let big_v = vec![1000.0; big_len];
    let big_cols = BarColumns::new(&big_cells, &big_o, &big_h, &big_l, &big_c, &big_v).unwrap();
    let big_ind = compute_series_indicators(&big_cols);
    assert!(big_ind.ma5[249].is_finite() && (big_ind.ma5[249] - 1e306).abs() < 1e300);
    assert!(big_ind.ma120[249].is_finite() && (big_ind.ma120[249] - 1e306).abs() < 1e300);

    let max_o = vec![1e307; big_len];
    let max_h = vec![1.01e307; big_len];
    let max_l = vec![0.99e307; big_len];
    let max_c = vec![1e307; big_len];
    let max_cols = BarColumns::new(&big_cells, &max_o, &max_h, &max_l, &max_c, &big_v).unwrap();
    let max_ind = compute_series_indicators(&max_cols);
    assert!(max_ind.ma120[249].is_finite() && (max_ind.ma120[249] - 1e307).abs() < 1e301);

    let fmax_len = 130;
    let fmax_cells: Vec<u32> = (0..fmax_len as u32).collect();
    let fmax_o = vec![f64::MAX; fmax_len];
    let fmax_h = vec![f64::MAX; fmax_len];
    let fmax_l = vec![f64::MAX * 0.5; fmax_len];
    let fmax_c = vec![f64::MAX; fmax_len];
    let fmax_v = vec![f64::MAX; fmax_len];
    let fmax_cols = BarColumns::new(&fmax_cells, &fmax_o, &fmax_h, &fmax_l, &fmax_c, &fmax_v).unwrap();
    let fmax_ind = compute_series_indicators(&fmax_cols);
    let fmax_series = StockSeries::from_bars(&fmax_cols);
    assert_eq!(fmax_ind.ma20[129], f64::MAX);
    assert_eq!(fmax_ind.ma60[129], f64::MAX);
    assert_eq!(fmax_ind.ma120[129], f64::MAX);
    assert_eq!(fmax_ind.vma20[129], f64::MAX);
    assert!(fmax_series.trend_frame(129).is_some());

    let mut spike_v = vec![1e-200; 80];
    spike_v[70] = 1e200;
    let spike_o = vec![100.0; 80];
    let spike_h = vec![102.0; 80];
    let spike_l = vec![98.0; 80];
    let spike_c = vec![101.0; 80];
    let spike_cols = BarColumns::new(&cells, &spike_o, &spike_h, &spike_l, &spike_c, &spike_v).unwrap();
    let spike_series = StockSeries::from_bars(&spike_cols);
    let spike_feat = spike_series.bar_features(70).unwrap();
    assert!(spike_feat.vol_ratio > 1300.0);

    let mut drop_v = vec![1e200; 80];
    drop_v[70] = 1e-200;
    let drop_cols = BarColumns::new(&cells, &spike_o, &spike_h, &spike_l, &spike_c, &drop_v).unwrap();
    let drop_series = StockSeries::from_bars(&drop_cols);
    let drop_feat = drop_series.bar_features(70).unwrap();
    assert!(drop_feat.vol_ratio < -1300.0);
}

fn flat_series_with_overrides(len: usize, overrides: &[(usize, f64, f64, f64, f64)]) -> StockSeries {
    let cells: Vec<u32> = (0..len as u32).collect();
    let mut open = vec![10_000.0; len];
    let mut high = vec![10_050.0; len];
    let mut low = vec![9_950.0; len];
    let mut close = vec![10_000.0; len];
    let volume = vec![100_000.0; len];
    for &(idx, o, h, l, c) in overrides {
        open[idx] = o;
        high[idx] = h;
        low[idx] = l;
        close[idx] = c;
    }
    let cols = BarColumns::new(&cells, &open, &high, &low, &close, &volume).unwrap();
    StockSeries::from_bars(&cols)
}

#[test]
fn dtw_and_direction_filters_stay_monotonic_with_and_without_ma_position() {
    let ref_ma = flat_series_with_overrides(
        100,
        &[
            (76, 10_000.0, 10_000.0, 9_000.0, 9_000.0),
            (77, 9_000.0, 11_700.0, 9_000.0, 11_700.0),
            (78, 11_700.0, 11_700.0, 10_000.0, 10_000.0),
            (79, 10_000.0, 10_050.0, 9_950.0, 10_000.0),
            (80, 10_000.0, 10_600.0, 10_000.0, 10_600.0),
            (81, 10_600.0, 10_605.0, 10_600.0, 10_605.0),
            (82, 10_605.0, 10_610.0, 10_605.0, 10_610.0),
            (83, 10_610.0, 11_210.0, 10_610.0, 11_210.0),
            (84, 11_210.0, 11_810.0, 11_210.0, 11_810.0),
        ],
    );
    let cand_ma = flat_series_with_overrides(
        100,
        &[
            (76, 10_000.0, 10_000.0, 9_000.0, 9_000.0),
            (77, 9_000.0, 11_700.0, 9_000.0, 11_700.0),
            (78, 11_700.0, 11_700.0, 10_000.0, 10_000.0),
            (79, 10_000.0, 10_050.0, 9_950.0, 10_000.0),
            (80, 10_000.0, 10_550.0, 10_000.0, 10_550.0),
            (81, 10_550.0, 10_555.0, 10_550.0, 10_555.0),
            (82, 10_555.0, 11_155.0, 10_555.0, 11_155.0),
            (83, 11_155.0, 11_755.0, 11_155.0, 11_755.0),
            (84, 11_755.0, 12_355.0, 11_755.0, 12_355.0),
        ],
    );
    let q_ma = ref_ma.extract_ref(0, 80, 84).unwrap();
    let idx_ma = PatternIndex::new(vec![ref_ma, cand_ma]);
    let cell84 = idx_ma.stock(1).unwrap().cells()[84];
    let f_direct_ma = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        match_ma_position: true,
        direction: DirectionMatch::All,
        cell_range: Some((cell84, cell84)),
        stock_scope: StockScope::Single(1),
        ..SearchFilters::default()
    };
    let scoring_zero = ScoringConfig { min_score: 0.0, ..ScoringConfig::default() };
    let out_direct_ma = search(&idx_ma, &q_ma, &f_direct_ma, &scoring_zero).unwrap();
    let out_dtw_ma = search(&idx_ma, &q_ma, &SearchFilters { use_dtw: true, ..f_direct_ma }, &scoring_zero).unwrap();
    assert_eq!(out_direct_ma.matches.len(), 1);
    assert_eq!(out_dtw_ma.matches.len(), 1);
    assert!(out_dtw_ma.matches[0].score >= out_direct_ma.matches[0].score);

    let ref_ma_dir = flat_series_with_overrides(
        100,
        &[
            (76, 10_000.0, 10_000.0, 9_000.0, 9_000.0),
            (77, 9_000.0, 11_700.0, 9_000.0, 11_700.0),
            (78, 11_700.0, 11_700.0, 10_000.0, 10_000.0),
            (79, 10_000.0, 10_050.0, 9_950.0, 10_000.0),
            (80, 10_000.0, 10_600.0, 10_000.0, 10_600.0),
            (81, 10_600.0, 10_600.0, 10_595.0, 10_595.0),
            (82, 10_595.0, 10_600.0, 10_595.0, 10_600.0),
            (83, 10_600.0, 11_200.0, 10_600.0, 11_200.0),
            (84, 11_200.0, 11_800.0, 11_200.0, 11_800.0),
        ],
    );
    let cand_ma_dir = flat_series_with_overrides(
        100,
        &[
            (76, 10_000.0, 10_000.0, 9_000.0, 9_000.0),
            (77, 9_000.0, 11_700.0, 9_000.0, 11_700.0),
            (78, 11_700.0, 11_700.0, 10_000.0, 10_000.0),
            (79, 10_000.0, 10_050.0, 9_950.0, 10_000.0),
            (80, 10_000.0, 10_550.0, 10_000.0, 10_550.0),
            (81, 10_550.0, 10_550.0, 10_545.0, 10_545.0),
            (82, 10_545.0, 11_145.0, 10_545.0, 11_145.0),
            (83, 11_145.0, 11_745.0, 11_145.0, 11_745.0),
            (84, 11_745.0, 12_345.0, 11_745.0, 12_345.0),
        ],
    );
    let q_ma_dir = ref_ma_dir.extract_ref(0, 80, 84).unwrap();
    let idx_ma_dir = PatternIndex::new(vec![ref_ma_dir, cand_ma_dir]);
    let f_all_ma = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        use_dtw: true,
        match_ma_position: true,
        direction: DirectionMatch::All,
        cell_range: Some((cell84, cell84)),
        stock_scope: StockScope::Single(1),
        ..SearchFilters::default()
    };
    let out_all_ma = search(&idx_ma_dir, &q_ma_dir, &f_all_ma, &scoring_zero).unwrap();
    let out_80_ma = search(&idx_ma_dir, &q_ma_dir, &SearchFilters { direction: DirectionMatch::AtLeast80Percent, ..f_all_ma.clone() }, &scoring_zero).unwrap();
    let out_any_ma = search(&idx_ma_dir, &q_ma_dir, &SearchFilters { direction: DirectionMatch::Any, ..f_all_ma }, &scoring_zero).unwrap();
    assert_eq!(out_all_ma.matches.len(), 1);
    assert_eq!(out_80_ma.matches.len(), 1);
    assert_eq!(out_any_ma.matches.len(), 1);
    assert!(out_80_ma.matches[0].score >= out_all_ma.matches[0].score);
    assert!(out_any_ma.matches[0].score >= out_80_ma.matches[0].score);

    let ref_noma = flat_series_with_overrides(
        100,
        &[
            (80, 10_000.0, 10_100.0, 10_000.0, 10_100.0),
            (81, 10_100.0, 10_100.0, 10_050.0, 10_050.0),
            (82, 10_050.0, 10_100.0, 10_050.0, 10_100.0),
            (83, 10_100.0, 10_180.0, 10_100.0, 10_180.0),
            (84, 10_180.0, 10_260.0, 10_180.0, 10_260.0),
        ],
    );
    let cand_noma = flat_series_with_overrides(
        100,
        &[
            (80, 10_000.0, 10_100.0, 10_000.0, 10_100.0),
            (81, 10_100.0, 10_100.0, 10_050.0, 10_050.0),
            (82, 10_050.0, 10_050.0, 10_040.0, 10_040.0),
            (83, 10_040.0, 10_160.0, 10_040.0, 10_160.0),
            (84, 10_160.0, 10_240.0, 10_160.0, 10_240.0),
        ],
    );
    let q_noma = ref_noma.extract_ref(0, 80, 84).unwrap();
    let idx_noma = PatternIndex::new(vec![ref_noma, cand_noma]);
    let f_all_noma = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        use_dtw: true,
        direction: DirectionMatch::All,
        cell_range: Some((cell84, cell84)),
        stock_scope: StockScope::Single(1),
        ..SearchFilters::default()
    };
    let s_all = search(&idx_noma, &q_noma, &f_all_noma, &scoring_zero).unwrap().matches[0].score;
    let s_80 = search(&idx_noma, &q_noma, &SearchFilters { direction: DirectionMatch::AtLeast80Percent, ..f_all_noma.clone() }, &scoring_zero).unwrap().matches[0].score;
    let s_any = search(&idx_noma, &q_noma, &SearchFilters { direction: DirectionMatch::Any, ..f_all_noma }, &scoring_zero).unwrap().matches[0].score;
    assert!(s_80 >= s_all);
    assert!(s_any >= s_80);

    let cand_clamp = flat_series_with_overrides(
        100,
        &[
            (80, 10_000.0, 10_500.0, 10_000.0, 10_500.0),
            (81, 10_500.0, 10_510.0, 10_500.0, 10_510.0),
            (82, 10_510.0, 10_960.0, 10_510.0, 10_910.0),
            (83, 10_910.0, 11_410.0, 10_910.0, 11_410.0),
            (84, 11_410.0, 11_910.0, 11_410.0, 11_910.0),
        ],
    );
    let clamp_frame = cand_clamp.trend_frame(84).unwrap();
    let idx_clamp = PatternIndex::new(vec![cand_clamp]);
    let mk = |body: f32, upper_tail: f32| BarFeatures {
        body,
        upper_tail,
        lower_tail: 0.0,
        gap: 0.0,
        vol_ratio: 0.0,
        ma5_dist: 0.0,
        ma20_dist: 0.0,
        dir: CandleDirection::Up,
    };
    let q_clamp = PatternRef::from_features(
        vec![mk(5.0, 0.0), mk(5.0, 0.0), mk(0.1, 0.5), mk(5.0, 0.0), mk(8.0, 0.0)],
        clamp_frame,
        None,
    )
    .unwrap();
    let f_dir_clamp = SearchFilters {
        frame: FrameFilter { alignment: false, slope20: false, slope60: false, bar_position: false },
        use_dtw: false,
        direction: DirectionMatch::All,
        cell_range: Some((cell84, cell84)),
        ..SearchFilters::default()
    };
    let score_dir_clamp = search(&idx_clamp, &q_clamp, &f_dir_clamp, &scoring_zero).unwrap().matches[0].score;
    let score_dtw_clamp = search(&idx_clamp, &q_clamp, &SearchFilters { use_dtw: true, ..f_dir_clamp }, &scoring_zero).unwrap().matches[0].score;
    assert!(score_dtw_clamp >= score_dir_clamp);
}

impl RawSeries {
    fn clone_raw(&self) -> Self {
        Self {
            cells: self.cells.clone(),
            open: self.open.clone(),
            high: self.high.clone(),
            low: self.low.clone(),
            close: self.close.clone(),
            volume: self.volume.clone(),
        }
    }
}
