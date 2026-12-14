use std::collections::HashMap;
use std::time::Instant;

use domain::KstDate;
use journal_core::forensics::{
    FillSide, ForensicsBar, ForensicsDayInput, ForensicsFill, ForensicsProgramRow, InstrumentKind, SymbolSeriesInput, compute_day_forensics,
    day_start_unix,
};

#[test]
fn two_hundred_fills_over_a_full_day_of_minute_bars_runs_within_budget() {
    let date = KstDate::new(2026, 11, 25).unwrap();
    let base = day_start_unix(date);
    let mut bars = Vec::with_capacity(390);
    for m in 0..390u32 {
        let t = base + 9 * 3600 + i64::from(m) * 60;
        let p = 70_000.0 + f64::from((m % 20) as i32 - 10) * 100.0;
        bars.push(ForensicsBar { t, open: p, high: p + 200.0, low: p - 200.0, close: p + 50.0, volume: 1_000 });
    }
    let program: Vec<ForensicsProgramRow> = (0..390u32)
        .map(|m| ForensicsProgramRow {
            recv_ms: (base + 9 * 3600 + i64::from(m) * 60) * 1000,
            secs: 9 * 3600 + m * 60,
            net_buy_amount_million_won: i64::from(m) * 2,
            net_buy_amount_change_million_won: 2,
        })
        .collect();
    let mut symbols = HashMap::new();
    for idx in 0..5u32 {
        symbols.insert(
            format!("00593{idx}"),
            SymbolSeriesInput {
                kind: Some(InstrumentKind::Common),
                ticks: vec![],
                bars: bars.clone(),
                program: program.clone(),
                micro_events: vec![],
            },
        );
    }
    let fills: Vec<ForensicsFill> = (0..200u32)
        .map(|i| {
            let minute = 9 * 60 + (i % 380);
            let h = minute / 60;
            let m = minute % 60;
            ForensicsFill {
                order_no: format!("{i:06}"),
                code: format!("00593{}", i % 5),
                name: "합성종목".to_owned(),
                side: if i % 2 == 0 { FillSide::Buy } else { FillSide::Sell },
                quantity: 10,
                price: 70_000,
                time: format!("{h:02}{m:02}15"),
            }
        })
        .collect();
    let input = ForensicsDayInput {
        date: "20261125".to_owned(),
        account: Some("bench".to_owned()),
        fills,
        intended_prices: HashMap::new(),
        symbols,
    };

    let start = Instant::now();
    let output = compute_day_forensics(&input).unwrap();
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
    println!("journal-core 200 fills x 390 bars: {elapsed_ms:.2}ms");
    assert_eq!(output.items.len(), 200);
    assert!(output.items.iter().all(|item| item.collected));
    assert!(elapsed_ms < 200.0, "200건 포렌식 계산이 200ms를 넘었습니다: {elapsed_ms:.2}ms");
}
