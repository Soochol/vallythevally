use std::collections::{BTreeMap, HashMap};

use domain::{KstDate, StockCode, TimeOfDay};
use journal_core::entry_intraday::{
    DayValues, Minute, ProgramAtEntry, ProgramPoint, ToEntry, ValueRank, entry_minute, index_change_pct, program_at, up_to_entry, volume_before,
};
use journal_core::forensics::{
    DiagnosisTag, ExecutionForensic, ExecutionForensics, FillSide, ForensicsBar, ForensicsDayInput, ForensicsFill, ForensicsMicroEvent,
    ForensicsMicroKind, ForensicsMicroSide, ForensicsProgramRow, ForensicsTick, InstrumentKind, SymbolSeriesInput, TickSide, UNCOLLECTED_SUMMARY,
    compute_day_forensics, day_start_unix,
};
use serde_json::Value;

const GOLDEN_PRE_MOVE_JSON: &str = include_str!("../fixtures/forensics_expected.json");

fn at_ms(date: KstDate, h: u32, m: u32, s: u32) -> i64 {
    (day_start_unix(date) + i64::from(TimeOfDay::hms(h, m, s).unwrap().secs())) * 1000
}

fn hms_secs(h: u32, m: u32, s: u32) -> u32 {
    TimeOfDay::hms(h, m, s).unwrap().secs()
}

fn tick(date: KstDate, h: u32, m: u32, s: u32, price_won: u64, signed_qty: i64) -> ForensicsTick {
    let side = if signed_qty > 0 {
        Some(TickSide::Buy)
    } else if signed_qty < 0 {
        Some(TickSide::Sell)
    } else {
        None
    };
    ForensicsTick {
        recv_ms: at_ms(date, h, m, s),
        secs: hms_secs(h, m, s),
        price_won,
        value_won: price_won.saturating_mul(signed_qty.unsigned_abs()),
        side,
    }
}

fn program(date: KstDate, h: u32, m: u32, s: u32, net_million: i64, change_million: i64) -> ForensicsProgramRow {
    ForensicsProgramRow {
        recv_ms: at_ms(date, h, m, s),
        secs: hms_secs(h, m, s),
        net_buy_amount_million_won: net_million,
        net_buy_amount_change_million_won: change_million,
    }
}

#[test]
fn core_forensics_matches_pre_move_server_golden_fixture_byte_for_byte() {
    let date = KstDate::new(2026, 11, 25).unwrap();
    let mut symbols = HashMap::new();
    symbols.insert(
        "005930".to_owned(),
        SymbolSeriesInput {
            kind: Some(InstrumentKind::Common),
            ticks: vec![
                tick(date, 9, 30, 10, 70_000, 100),
                tick(date, 9, 30, 15, 70_200, 50),
                tick(date, 9, 31, 0, 69_600, -100),
                tick(date, 9, 34, 0, 69_700, -50),
            ],
            bars: vec![],
            program: vec![
                program(date, 9, 30, 0, 20, 10),
                program(date, 9, 32, 0, -40, -60),
            ],
            micro_events: vec![ForensicsMicroEvent {
                recv_ms: at_ms(date, 9, 30, 12),
                kind: ForensicsMicroKind::SpoofCancel,
                side: ForensicsMicroSide::Ask,
                ratio_bps: 9_000,
            }],
        },
    );
    symbols.insert(
        "005380".to_owned(),
        SymbolSeriesInput {
            kind: Some(InstrumentKind::Common),
            ticks: vec![
                tick(date, 10, 0, 0, 70_000, -50),
                tick(date, 10, 2, 0, 70_600, 100),
                tick(date, 10, 4, 0, 70_500, 80),
            ],
            bars: vec![],
            program: vec![
                program(date, 9, 59, 55, 50, 10),
                program(date, 10, 3, 0, 220, 170),
            ],
            micro_events: vec![],
        },
    );
    symbols.insert(
        "000660".to_owned(),
        SymbolSeriesInput {
            kind: Some(InstrumentKind::Common),
            ticks: vec![
                tick(date, 9, 30, 15, 70_000, 100),
                tick(date, 9, 32, 0, 70_700, 100),
            ],
            bars: vec![],
            program: vec![],
            micro_events: vec![ForensicsMicroEvent {
                recv_ms: at_ms(date, 9, 30, 10),
                kind: ForensicsMicroKind::IcebergAbsorb,
                side: ForensicsMicroSide::Bid,
                ratio_bps: 20_000,
            }],
        },
    );
    symbols.insert(
        "035420".to_owned(),
        SymbolSeriesInput {
            kind: Some(InstrumentKind::Common),
            ticks: vec![
                tick(date, 9, 29, 30, 70_000, 2_000),
                tick(date, 9, 30, 15, 70_000, 50),
                tick(date, 9, 33, 0, 70_500, 100),
            ],
            bars: vec![],
            program: vec![],
            micro_events: vec![],
        },
    );

    let mut intended_prices = HashMap::new();
    intended_prices.insert("0001|005930".to_owned(), 70_000);
    intended_prices.insert("0003|005380".to_owned(), 70_100);

    let input = ForensicsDayInput {
        date: "20261125".to_owned(),
        account: Some("acc-golden".to_owned()),
        fills: vec![
            ForensicsFill { order_no: "0001".to_owned(), code: "005930".to_owned(), name: "삼성전자".to_owned(), side: FillSide::Buy, quantity: 10, price: 70_200, time: "093015".to_owned() },
            ForensicsFill { order_no: "0002".to_owned(), code: "000660".to_owned(), name: "SK하이닉스".to_owned(), side: FillSide::Buy, quantity: 10, price: 70_000, time: "093015".to_owned() },
            ForensicsFill { order_no: "0005".to_owned(), code: "035420".to_owned(), name: "NAVER".to_owned(), side: FillSide::Buy, quantity: 10, price: 70_000, time: "093015".to_owned() },
            ForensicsFill { order_no: "0003".to_owned(), code: "005380".to_owned(), name: "현대차".to_owned(), side: FillSide::Sell, quantity: 10, price: 70_000, time: "100000".to_owned() },
            ForensicsFill { order_no: "0004".to_owned(), code: "068270".to_owned(), name: "셀트리온".to_owned(), side: FillSide::Buy, quantity: 10, price: 70_000, time: "093015".to_owned() },
        ],
        intended_prices,
        symbols,
    };

    let actual: ExecutionForensics = compute_day_forensics(&input).unwrap();
    let expected: Value = serde_json::from_str(GOLDEN_PRE_MOVE_JSON).unwrap();
    let actual_json: Value = serde_json::to_value(&actual).unwrap();
    assert_eq!(actual_json, expected);
    assert_eq!(actual.items[4].summary, UNCOLLECTED_SUMMARY);
}

#[test]
fn bars_fallback_computes_mfe_mae_when_ticks_are_absent() {
    let date = KstDate::new(2026, 11, 25).unwrap();
    let base = day_start_unix(date);
    let mut symbols = HashMap::new();
    symbols.insert(
        "005930".to_owned(),
        SymbolSeriesInput {
            kind: Some(InstrumentKind::Common),
            ticks: vec![],
            bars: vec![
                ForensicsBar { t: base + 9 * 3600 + 30 * 60, open: 70_000.0, high: 70_300.0, low: 69_900.0, close: 70_100.0, volume: 1000 },
                ForensicsBar { t: base + 9 * 3600 + 32 * 60, open: 70_100.0, high: 70_700.0, low: 69_700.0, close: 70_500.0, volume: 2000 },
            ],
            program: vec![],
            micro_events: vec![],
        },
    );
    let input = ForensicsDayInput {
        date: "20261125".to_owned(),
        account: None,
        fills: vec![ForensicsFill {
            order_no: "b1".to_owned(),
            code: "005930".to_owned(),
            name: "삼성전자".to_owned(),
            side: FillSide::Buy,
            quantity: 10,
            price: 70_000,
            time: "093000".to_owned(),
        }],
        intended_prices: HashMap::new(),
        symbols,
    };
    let result = compute_day_forensics(&input).unwrap();
    let item: &ExecutionForensic = &result.items[0];
    assert!(item.collected);
    assert_eq!(item.diagnosis, DiagnosisTag::Neutral);
    assert_eq!(item.mfe_pct, Some(1.0));
    assert_eq!(item.mae_pct, Some(-0.43));
}

#[test]
fn entry_intraday_calculations_and_day_values_rank_work_deterministically() {
    let minutes = vec![
        Minute { minute: 539, high: 99_999.0, low: 1.0, close: 50_000.0, volume: 100.0, value: 5_000_000.0 },
        Minute { minute: 540, high: 71_000.0, low: 69_500.0, close: 70_500.0, volume: 1000.0, value: 70_000_000.0 },
        Minute { minute: 541, high: 71_500.0, low: 70_000.0, close: 71_000.0, volume: 500.0, value: 35_500_000.0 },
        Minute { minute: 542, high: 75_000.0, low: 68_000.0, close: 74_000.0, volume: 5000.0, value: 370_000_000.0 },
    ];
    let em = entry_minute(9 * 3600 + 2 * 60 + 30);
    assert_eq!(em, 542);
    let to_entry = up_to_entry(&minutes, em, 70_800.0);
    assert_eq!(
        to_entry,
        ToEntry {
            high: 71_500.0,
            low: 69_500.0,
            vwap: Some(105_500_000.0 / 1500.0),
            value: 105_500_000.0,
            volume: 1500.0,
        }
    );
    assert_eq!(volume_before(&minutes, em), 1500.0);
    let pct = index_change_pct(&minutes, em, 70_000.0).unwrap();
    assert!((pct - ((71_000.0 / 70_000.0 - 1.0) * 100.0)).abs() < 1e-9);

    let program_points = vec![
        ProgramPoint { secs: 9 * 3600 + 20 * 60, net_won: 100.0 },
        ProgramPoint { secs: 9 * 3600 + 50 * 60, net_won: 350.0 },
        ProgramPoint { secs: 10 * 3600, net_won: 500.0 },
        ProgramPoint { secs: 15 * 3600, net_won: 900.0 },
    ];
    assert_eq!(
        program_at(&program_points, 10 * 3600 + 1),
        ProgramAtEntry {
            to_entry: 500.0,
            last_window: 150.0,
            previous_window: 250.0,
            day: Some(900.0),
        }
    );

    let mut by_stock = HashMap::new();
    let s1 = StockCode::parse("005930").unwrap();
    let s2 = StockCode::parse("000660").unwrap();
    by_stock.insert(s1, BTreeMap::from([(540, 100.0), (541, 200.0)]));
    by_stock.insert(s2, BTreeMap::from([(540, 500.0)]));
    let dv = DayValues::from_minutes(by_stock);
    assert!(dv.has(s1));
    assert_eq!(dv.rank(s2, 542), Some(ValueRank { rank: 1, ranked: 2 }));
    assert_eq!(dv.rank(s1, 542), Some(ValueRank { rank: 2, ranked: 2 }));
}

#[test]
fn untrusted_extreme_timestamps_program_overflow_and_unsorted_intraday_do_not_panic() {
    let date = KstDate::new(2026, 11, 25).unwrap();
    let base = day_start_unix(date);
    let mut symbols = HashMap::new();
    symbols.insert(
        "005930".to_owned(),
        SymbolSeriesInput {
            kind: Some(InstrumentKind::Common),
            ticks: vec![],
            bars: vec![
                ForensicsBar { t: i64::MAX, open: 70_000.0, high: 70_100.0, low: 69_900.0, close: 70_000.0, volume: 1 },
                ForensicsBar { t: i64::MIN, open: 70_000.0, high: 70_100.0, low: 69_900.0, close: 70_000.0, volume: 1 },
                ForensicsBar { t: base + 9 * 3600 + 30 * 60, open: 70_000.0, high: 70_200.0, low: 69_800.0, close: 70_100.0, volume: 10 },
            ],
            program: vec![
                ForensicsProgramRow {
                    recv_ms: at_ms(date, 9, 30, 0),
                    secs: hms_secs(9, 30, 0),
                    net_buy_amount_million_won: i64::MAX,
                    net_buy_amount_change_million_won: -10,
                },
                ForensicsProgramRow {
                    recv_ms: at_ms(date, 9, 31, 0),
                    secs: hms_secs(9, 31, 0),
                    net_buy_amount_million_won: i64::MIN,
                    net_buy_amount_change_million_won: 0,
                },
            ],
            micro_events: vec![],
        },
    );
    let input = ForensicsDayInput {
        date: "20261125".to_owned(),
        account: None,
        fills: vec![ForensicsFill {
            order_no: "o1".to_owned(),
            code: "005930".to_owned(),
            name: "삼성전자".to_owned(),
            side: FillSide::Buy,
            quantity: 1,
            price: 70_000,
            time: "093000".to_owned(),
        }],
        intended_prices: HashMap::new(),
        symbols,
    };
    let result = compute_day_forensics(&input).unwrap();
    assert_eq!(result.items.len(), 1);
    assert!(result.items[0].collected);

    assert_eq!(entry_minute(u32::MAX), u16::MAX);

    let unsorted_minutes = vec![
        Minute { minute: 541, high: 71_500.0, low: 70_000.0, close: 71_000.0, volume: 500.0, value: 35_500_000.0 },
        Minute { minute: 540, high: 71_000.0, low: 69_500.0, close: 70_500.0, volume: 1000.0, value: 70_000_000.0 },
    ];
    let pct = index_change_pct(&unsorted_minutes, 542, 70_000.0).unwrap();
    assert!((pct - ((71_000.0 / 70_000.0 - 1.0) * 100.0)).abs() < 1e-9);

    let unsorted_program = vec![
        ProgramPoint { secs: 15 * 3600, net_won: 900.0 },
        ProgramPoint { secs: 9 * 3600 + 50 * 60, net_won: 350.0 },
        ProgramPoint { secs: 10 * 3600, net_won: 500.0 },
        ProgramPoint { secs: 9 * 3600 + 20 * 60, net_won: 100.0 },
    ];
    assert_eq!(
        program_at(&unsorted_program, 10 * 3600 + 1),
        ProgramAtEntry {
            to_entry: 500.0,
            last_window: 150.0,
            previous_window: 250.0,
            day: Some(900.0),
        }
    );
}
