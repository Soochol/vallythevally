use std::thread;
use std::time::{Duration, Instant};

use pattern::{
    BarColumns, DirectionMatch, FrameFilter, PatternIndex, ScoringConfig, SearchFilters,
    StockSeries, search, search_with_cancel,
};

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

fn build_synthetic_series(len: usize, seed: u64) -> (StockSeries, Duration) {
    let mut rng = SplitMix64::new(seed);
    let mut cells = Vec::with_capacity(len);
    let mut open = Vec::with_capacity(len);
    let mut high = Vec::with_capacity(len);
    let mut low = Vec::with_capacity(len);
    let mut close = Vec::with_capacity(len);
    let mut volume = Vec::with_capacity(len);

    let drift = ((seed % 7) as f64 - 3.0) * 0.0007;
    let mut price = 10_000.0 + (seed % 50) as f64 * 500.0;
    for k in 0..len {
        cells.push(k as u32);
        let gap_pct = (rng.next_f64() - 0.5) * 0.012;
        let body_pct = drift + (rng.next_f64() - 0.5) * 0.036;
        let o = (price * (1.0 + gap_pct)).max(100.0);
        let c = (o * (1.0 + body_pct)).max(100.0);
        let top = o.max(c);
        let bot = o.min(c);
        let h = top * (1.0 + rng.next_f64() * 0.015);
        let l = (bot * (1.0 - rng.next_f64() * 0.015)).max(50.0);
        let v = 100_000.0 * (0.3 + rng.next_f64() * 2.5);
        open.push(o);
        high.push(h);
        low.push(l);
        close.push(c);
        volume.push(v);
        price = c;
    }

    let t0 = Instant::now();
    let cols = BarColumns::new(&cells, &open, &high, &low, &close, &volume).unwrap();
    let series = StockSeries::from_bars(&cols);
    (series, t0.elapsed())
}

#[test]
fn synthetic_index_memory_and_search_smoke() {
    let stock_count = 200;
    let bars_per_stock = 400;
    let stocks: Vec<StockSeries> = (0..stock_count)
        .map(|i| build_synthetic_series(bars_per_stock, 1_000 + i as u64).0)
        .collect();
    let index = PatternIndex::new(stocks);

    assert_eq!(index.total_bars(), stock_count * bars_per_stock);
    let bytes_per_bar = index.memory_bytes() as f64 / index.total_bars() as f64;
    assert!(bytes_per_bar <= 48.0, "expected compact SoA <= 48 B/bar, got {bytes_per_bar:.2}");

    let query = index.stock(0).unwrap().extract_ref(0, 350, 354).unwrap();
    let scoring = ScoringConfig::default();

    let direct = search(&index, &query, &SearchFilters::default(), &scoring).unwrap();
    assert!(direct.stats.scanned > 0);
    assert!(direct.stats.passed_frame <= direct.stats.scanned);
    assert!(direct.stats.above_min_score <= direct.stats.passed_frame);

    let dtw_filters = SearchFilters {
        use_dtw: true,
        direction: DirectionMatch::AtLeast80Percent,
        ..SearchFilters::default()
    };
    let dtw = search_with_cancel(&index, &query, &dtw_filters, &scoring, 4, &|| false).unwrap();
    assert_eq!(dtw.stats.scanned, direct.stats.scanned);
    assert_eq!(dtw.stats.passed_frame, direct.stats.passed_frame);
}

#[test]
#[ignore]
fn bench_10m_bars_build_memory_and_search() {
    let stock_count = 4_000usize;
    let bars_per_stock = 2_500usize;
    let threads = thread::available_parallelism().map_or(4, |n| n.get().min(8));

    let mut build_dur = Duration::ZERO;
    let mut stocks = Vec::with_capacity(stock_count);
    for i in 0..stock_count {
        let (series, elapsed) = build_synthetic_series(bars_per_stock, 50_000 + i as u64);
        build_dur += elapsed;
        stocks.push(series);
    }
    let index = PatternIndex::new(stocks);
    let build_ms = build_dur.as_secs_f64() * 1000.0;

    let mem_bytes = index.memory_bytes();
    let mem_mb = mem_bytes as f64 / (1024.0 * 1024.0);
    let bytes_per_bar = mem_bytes as f64 / index.total_bars() as f64;
    println!(
        "10M build: stocks={stock_count} bars={} build={build_ms:.1}ms mem={mem_mb:.1}MB ({bytes_per_bar:.2} B/bar) threads={threads}",
        index.total_bars()
    );

    let query = index.stock(0).unwrap().extract_ref(0, 2_000, 2_004).unwrap();
    let scoring = ScoringConfig::default();

    let scenarios: Vec<(&str, SearchFilters, usize)> = vec![
        ("default_1t", SearchFilters::default(), 1),
        ("default_mt", SearchFilters::default(), threads),
        (
            "no_frame_mt",
            SearchFilters {
                frame: FrameFilter {
                    alignment: false,
                    slope20: false,
                    slope60: false,
                    bar_position: false,
                },
                ..SearchFilters::default()
            },
            threads,
        ),
        (
            "dtw_default_mt",
            SearchFilters { use_dtw: true, ..SearchFilters::default() },
            threads,
        ),
    ];

    for (label, filters, n_threads) in scenarios {
        let mut samples = Vec::with_capacity(5);
        let mut last_stats = None;
        let mut last_matches = 0usize;
        for _ in 0..5 {
            let t0 = Instant::now();
            let out =
                search_with_cancel(&index, &query, &filters, &scoring, n_threads, &|| false)
                    .unwrap();
            samples.push(t0.elapsed().as_secs_f64() * 1000.0);
            last_stats = Some(out.stats);
            last_matches = out.matches.len();
        }
        samples.sort_by(|a, b| a.total_cmp(b));
        let p50 = samples[samples.len() / 2];
        let min = samples[0];
        let max = samples[samples.len() - 1];
        let st = last_stats.unwrap();
        println!(
            "scenario={label} p50={p50:.2}ms min={min:.2}ms max={max:.2}ms scanned={} passed_frame={} above_min={} matches={last_matches}",
            st.scanned, st.passed_frame, st.above_min_score
        );
    }
}
