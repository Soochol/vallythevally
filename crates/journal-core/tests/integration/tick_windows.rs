use std::collections::HashMap;

use domain::KstDate;
use journal_core::forensics::{
    FillSide, ForensicsBar, ForensicsDayInput, ForensicsFill, ForensicsTick, InstrumentKind, SymbolSeriesInput, TickSide, compute_day_forensics,
    day_start_unix,
};
use serde_json::Value;

const GOLDEN_LINES: &str = include_str!("../fixtures/tick_windows_expected.jsonl");
const OPEN_SECS: u32 = 9 * 3600;
const SESSION_SECS: u32 = 1_500;

struct Lcg(u64);

impl Lcg {
    fn below(&mut self, limit: u32) -> u32 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) % u64::from(limit)) as u32
    }

    fn shuffle<T>(&mut self, items: &mut [T]) {
        for last in (1..items.len()).rev() {
            items.swap(last, self.below(last as u32 + 1) as usize);
        }
    }
}

fn random_tick(random: &mut Lcg, base: i64) -> ForensicsTick {
    let secs = OPEN_SECS + 300 + random.below(SESSION_SECS / 5) * 5;
    let price_won = if random.below(6) == 0 { 0 } else { 69_000 + u64::from(random.below(21)) * 100 };
    ForensicsTick {
        recv_ms: (base + i64::from(secs)) * 1000 + i64::from(random.below(3)) * 400,
        secs,
        price_won,
        value_won: u64::from(random.below(5)) * 50_000_000,
        side: [Some(TickSide::Buy), Some(TickSide::Sell), None][random.below(3) as usize],
    }
}

fn random_bar(random: &mut Lcg, base: i64) -> ForensicsBar {
    let open = 69_000.0 + f64::from(random.below(21)) * 100.0;
    ForensicsBar {
        t: base + i64::from(OPEN_SECS + random.below(SESSION_SECS / 60) * 60),
        open,
        high: open + 200.0,
        low: if random.below(8) == 0 { 0.0 } else { open - 200.0 },
        close: open + 100.0,
        volume: 1_000,
    }
}

fn varied_day() -> ForensicsDayInput {
    let mut random = Lcg(2915);
    let base = day_start_unix(KstDate::new(2026, 11, 25).unwrap());
    let shuffled_ticks: Vec<_> = (0..150).map(|_| random_tick(&mut random, base)).collect();
    let mut ordered_ticks: Vec<_> = (0..150).map(|_| random_tick(&mut random, base)).collect();
    ordered_ticks.sort_by_key(|tick| (tick.secs, tick.recv_ms));
    let sparse_ticks: Vec<_> = (0..4).map(|_| random_tick(&mut random, base)).collect();
    let mut ordered_bars: Vec<_> = (0..20).map(|_| random_bar(&mut random, base)).collect();
    ordered_bars.sort_by_key(|bar| bar.t);
    let mut shuffled_bars = ordered_bars.clone();
    random.shuffle(&mut shuffled_bars);
    let with_ticks = |ticks| SymbolSeriesInput { kind: Some(InstrumentKind::Common), ticks, ..SymbolSeriesInput::default() };
    let with_bars = |bars| SymbolSeriesInput { kind: Some(InstrumentKind::Etf), bars, ..SymbolSeriesInput::default() };
    let symbols = HashMap::from([
        ("000001".to_owned(), with_ticks(shuffled_ticks)),
        ("000002".to_owned(), with_ticks(ordered_ticks)),
        ("000003".to_owned(), with_ticks(sparse_ticks)),
        ("000004".to_owned(), with_bars(ordered_bars)),
        ("000005".to_owned(), with_bars(shuffled_bars)),
    ]);
    let fills = (0..100u32)
        .map(|index| {
            let secs = OPEN_SECS + random.below((SESSION_SECS + 600) / 5) * 5;
            ForensicsFill {
                order_no: format!("{index:04}"),
                code: format!("{:06}", index % 5 + 1),
                name: "합성종목".to_owned(),
                side: if random.below(2) == 0 { FillSide::Buy } else { FillSide::Sell },
                quantity: 10,
                price: 69_500 + u64::from(random.below(11)) * 100,
                time: format!("{:02}{:02}{:02}", secs / 3600, secs / 60 % 60, secs % 60),
            }
        })
        .collect();
    ForensicsDayInput { date: "20261125".to_owned(), account: None, fills, intended_prices: HashMap::new(), symbols }
}

#[test]
fn unordered_tied_and_sparse_ticks_keep_the_golden_results() {
    let output = compute_day_forensics(&varied_day()).unwrap();
    let expected: Vec<Value> = GOLDEN_LINES.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(output.items.len(), expected.len());
    for (item, golden) in output.items.iter().zip(&expected) {
        assert_eq!(&serde_json::to_value(item).unwrap(), golden);
    }
}
