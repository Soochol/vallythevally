use std::collections::{BTreeMap, BTreeSet};
use std::num::NonZeroU64;

use domain::{KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Venue, Volume, Weekday};
use indicators::MaMethod;
use serde_json::json;

use super::*;
use crate::api::{
    PriceCompareBar, PriceCompareTest,
    BollingerTest, Bound, Broker, Direction, Extreme, IchimokuTest, MaOrder, MacdTest, Market, MinuteBarMode,
    PriceField, RecentBars, RsiTest, Side, StochasticTest, SurgeField,
};
use crate::kiwoom::wire::{MillionWon, ScreenerListing};
use crate::screener::Observation;
use crate::screener::engine;
use crate::screener::rules::parse_screen;
use crate::screener::store::{DayBar, Store, Write};
use crate::screener::summary::{CollectionBasis, CollectionId, MissingSummary, StockSummary, SummaryBatch};

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn open_days(from: KstDate, count: usize) -> Vec<KstDate> {
    std::iter::successors(Some(from), |d| Some(d.add_days(1)))
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .take(count)
        .collect()
}

fn row(symbol: &str, d: KstDate, close: f64, change_rate: Option<f64>, traded_million_won: Option<u64>) -> ScreenerHistoryRow {
    ScreenerHistoryRow {
        symbol: SymbolCode(symbol.to_owned()),
        name: format!("종목{symbol}"),
        day: api::KstDate(d),
        close,
        change_rate,
        traded_million_won,
        signals: Vec::new(),
        matched_conditions: Vec::new(),
    }
}

#[test]
fn validate_range_accepts_up_to_two_years_including_leap_year_clamp_and_rejects_over() {
    assert!(validate_range(day(2024, 1, 2), day(2026, 1, 2)).is_ok());
    assert!(validate_range(day(2024, 1, 2), day(2026, 1, 3)).is_err());
    assert!(validate_range(day(2024, 2, 29), day(2026, 2, 28)).is_ok());
    assert!(validate_range(day(2024, 2, 29), day(2026, 3, 1)).is_err());
    assert!(validate_range(day(2026, 5, 10), day(2026, 5, 9)).is_err());
    assert!(validate_range(day(2026, 5, 10), day(2026, 5, 10)).is_ok());
}

#[test]
fn validate_range_handles_leap_year_two_year_boundaries() {
    assert!(validate_range(day(2022, 3, 1), day(2024, 2, 29)).is_ok());
    assert!(validate_range(day(2022, 2, 28), day(2024, 2, 29)).is_err());
    assert!(validate_range(day(2024, 2, 29), day(2026, 2, 28)).is_ok());
    assert!(validate_range(day(2024, 2, 29), day(2026, 3, 1)).is_err());
}

#[test]
fn sort_rows_breaks_same_day_ties_by_traded_desc_then_symbol_asc_for_day_sorts() {
    let d1 = day(2026, 2, 9);
    let d2 = day(2026, 2, 10);
    let base = vec![
        row("000010", d2, 10_000.0, Some(1.0), Some(100)),
        row("000030", d2, 10_000.0, Some(1.0), Some(500)),
        row("000020", d2, 10_000.0, Some(1.0), Some(500)),
        row("000005", d2, 10_000.0, None, None),
        row("000001", d1, 10_000.0, Some(2.0), Some(9_000)),
    ];

    let mut desc = base.clone();
    sort_rows(&mut desc, ScreenerHistorySort::DayDesc);
    let desc_syms: Vec<&str> = desc.iter().map(|r| r.symbol.0.as_str()).collect();
    assert_eq!(desc_syms, vec!["000020", "000030", "000010", "000005", "000001"]);

    let mut asc = base.clone();
    sort_rows(&mut asc, ScreenerHistorySort::DayAsc);
    let asc_syms: Vec<&str> = asc.iter().map(|r| r.symbol.0.as_str()).collect();
    assert_eq!(asc_syms, vec!["000001", "000020", "000030", "000010", "000005"]);

    let mut by_close = base.clone();
    sort_rows(&mut by_close, ScreenerHistorySort::CloseDesc);
    let close_syms: Vec<&str> = by_close.iter().map(|r| r.symbol.0.as_str()).collect();
    assert_eq!(close_syms, vec!["000005", "000010", "000020", "000030", "000001"]);

    let mut by_rate_desc = base.clone();
    sort_rows(&mut by_rate_desc, ScreenerHistorySort::ChangeRateDesc);
    let rate_desc_syms: Vec<&str> = by_rate_desc.iter().map(|r| r.symbol.0.as_str()).collect();
    assert_eq!(rate_desc_syms, vec!["000001", "000010", "000020", "000030", "000005"]);

    let mut by_traded_asc = base;
    sort_rows(&mut by_traded_asc, ScreenerHistorySort::TradedAsc);
    let traded_asc_syms: Vec<&str> = by_traded_asc.iter().map(|r| r.symbol.0.as_str()).collect();
    assert_eq!(traded_asc_syms, vec!["000010", "000020", "000030", "000001", "000005"]);
}

#[test]
fn refused_for_history_refuses_only_unsupported_conditions_and_not_status_excludes() {
    let screen: Screen = serde_json::from_value(json!({
        "id": "S1",
        "name": "검증",
        "markets": ["kospi"],
        "exclude": [
            "etf",
            "preferred",
            "managed",
            "investment_caution_alert",
            "investment_warning",
            "investment_danger",
            "investment_caution",
            "short_term_overheated",
            "trading_halted"
        ],
        "conditions": [
            {"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 20},
            {"kind": "rank", "by": "gain", "within": 10},
            {"kind": "new_high", "period": "W", "recentBars": 1, "field": "high", "n": 5},
            {"kind": "new_high", "period": "M", "recentBars": 1, "field": "high", "n": 3},
            {"kind": "surge", "period": "5m", "recentBars": 1, "field": "volume", "n": 10, "times": 2.0},
            {"kind": "quote_wall", "period": "5m", "recentBars": 1, "side": "ask", "basis": "same", "test": "reach", "minWallWon": null},
            {"kind": "quote_totals", "period": "5m", "recentBars": 1, "mode": "buy_dominant", "minRatio": null, "minTotalWon": null},
            {"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "range", "min": 1.5, "max": null}, "minTotalWon": null},
            {"kind": "market_cap", "min": 100_000_000_000.0, "max": null},
            {"kind": "program_net_buy", "days": 3, "minMillionWon": 100.0, "maxMillionWon": null},
            {"kind": "price_compare", "period": "D", "recentBars": 1, "left": "close", "bar": {"kind": "same"}, "right": "open", "test": {"kind": "above"}},
            {"kind": "price_compare", "period": "W", "recentBars": 1, "left": "close", "bar": {"kind": "previous"}, "right": "high", "test": {"kind": "above"}},
            {"kind": "price_compare", "period": "M", "recentBars": 1, "left": "low", "bar": {"kind": "ago", "bars": 2}, "right": "low", "test": {"kind": "below"}},
            {"kind": "price_compare", "period": "5m", "recentBars": 1, "left": "close", "bar": {"kind": "same"}, "right": "open", "test": {"kind": "above"}}
        ]
    }))
    .unwrap();
    let refused = refused_for_history(&screen);
    assert_eq!(refused.len(), 6);
    assert_eq!(refused[5].target, ScreenerHistoryRefusalTarget::Condition { index: 13 });
    assert_eq!(refused[5].reason, refused[1].reason);
    assert_eq!(refused[0].target, ScreenerHistoryRefusalTarget::Condition { index: 1 });
    assert_eq!(refused[1].target, ScreenerHistoryRefusalTarget::Condition { index: 4 });
    assert_eq!(refused[2].target, ScreenerHistoryRefusalTarget::Condition { index: 5 });
    assert_eq!(refused[3].target, ScreenerHistoryRefusalTarget::Condition { index: 6 });
    assert_eq!(refused[4].target, ScreenerHistoryRefusalTarget::Condition { index: 7 });
    assert_eq!(refused[4].reason, refused[3].reason);
}

#[test]
fn partition_excludes_separates_kind_and_deduplicated_status_excludes_in_order() {
    let input = [
        ExcludeKind::Etf,
        ExcludeKind::TradingHalted,
        ExcludeKind::Preferred,
        ExcludeKind::Managed,
        ExcludeKind::TradingHalted,
        ExcludeKind::Reit,
        ExcludeKind::InvestmentCautionAlert,
        ExcludeKind::Spac,
        ExcludeKind::InvestmentWarning,
        ExcludeKind::Etn,
        ExcludeKind::InvestmentDanger,
        ExcludeKind::Infrastructure,
        ExcludeKind::InvestmentCaution,
        ExcludeKind::MutualFund,
        ExcludeKind::ShortTermOverheated,
        ExcludeKind::Managed,
    ];
    let (applied, skipped) = partition_excludes(&input);
    assert_eq!(
        applied,
        vec![
            ExcludeKind::Etf,
            ExcludeKind::Preferred,
            ExcludeKind::Reit,
            ExcludeKind::Spac,
            ExcludeKind::Etn,
            ExcludeKind::Infrastructure,
            ExcludeKind::MutualFund,
        ]
    );
    assert_eq!(
        skipped,
        vec![
            ExcludeKind::TradingHalted,
            ExcludeKind::Managed,
            ExcludeKind::InvestmentCautionAlert,
            ExcludeKind::InvestmentWarning,
            ExcludeKind::InvestmentDanger,
            ExcludeKind::InvestmentCaution,
            ExcludeKind::ShortTermOverheated,
        ]
    );
}

#[test]
fn run_history_skips_status_excludes_and_applies_kind_excludes() {
    let days = open_days(day(2026, 3, 2), 3);
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let bar_for = |d| DayBar {
        day: d,
        ohlcv: Ohlcv::try_new(
            Price::from_centi(10_000 * 100).unwrap(),
            Price::from_centi(10_000 * 100).unwrap(),
            Price::from_centi(10_000 * 100).unwrap(),
            Price::from_centi(10_000 * 100).unwrap(),
            Volume(1_000),
        )
        .unwrap(),
        traded: MillionWon(10),
    };
    let entries = [
        ("310001", "정상주", vec![]),
        ("310002", "관리주", vec![ExcludeKind::Managed]),
        ("310003", "정지주", vec![ExcludeKind::TradingHalted]),
        ("310004", "이티에프", vec![ExcludeKind::Etf]),
    ];
    let listings: Vec<ScreenerListing> = entries
        .iter()
        .map(|(code, name, excludable_as)| ScreenerListing {
            code: StockCode::parse(code).unwrap(),
            name: (*name).to_owned(),
            listed_on: Some(days[0]),
            excludable_as: excludable_as.clone(),
            market: Market::Kospi,
            listed_shares: NonZeroU64::new(1_000_000),
        })
        .collect();
    store.replace_listing(&listings).unwrap();
    store.extend_calendar(&days).unwrap();
    let writes: Vec<Write> = listings
        .iter()
        .map(|item| Write::Extend {
            code: item.code,
            bars: days.iter().copied().map(bar_for).collect(),
            reached_origin: true,
        })
        .collect();
    store.write(&writes).unwrap();
    store.set_last_day(*days.last().unwrap()).unwrap();
    let edition = Edition::load(&store).unwrap();

    let screen = Screen {
        id: "S-SKIP".into(),
        name: "상태제외건너뜀".into(),
        markets: vec![],
        exclude: vec![
            ExcludeKind::Managed,
            ExcludeKind::Etf,
            ExcludeKind::TradingHalted,
            ExcludeKind::Managed,
        ],
        conditions: vec![],
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    };
    let runnable = parse_screen(&screen).unwrap();
    let cancel = AtomicBool::new(false);
    let result = run_history(
        &edition,
        &runnable,
        days[0],
        *days.last().unwrap(),
        ScreenerHistorySort::DayAsc,
        DEFAULT_HISTORY_LIMIT,
        &cancel,
        None,
    )
    .unwrap();
    assert_eq!(result.skipped_excludes, vec![ExcludeKind::Managed, ExcludeKind::TradingHalted]);
    let symbols: Vec<&str> = result.rows.iter().map(|r| r.symbol.0.as_str()).collect();
    assert_eq!(symbols, vec!["310001", "310002", "310003"]);
}

struct Lcg(u64);

impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0
    }

    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + (self.next() % (hi - lo + 1))
    }

    fn coin(&mut self) -> bool {
        self.next().is_multiple_of(2)
    }
}

struct SyntheticStock {
    code: StockCode,
    name: String,
    listed_on: Option<KstDate>,
    complete: bool,
    listed_shares: Option<NonZeroU64>,
    bars: Vec<DayBar>,
    micro: Vec<(KstDate, i64, i64, i32)>,
}

fn build_store_up_to(
    stocks: &[SyntheticStock],
    calendar: &[KstDate],
    cutoff: KstDate,
) -> (tempfile::TempDir, Store, Edition) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
    let listings: Vec<ScreenerListing> = stocks
        .iter()
        .map(|s| ScreenerListing {
            code: s.code,
            name: s.name.clone(),
            listed_on: s.listed_on,
            excludable_as: vec![],
            market: Market::Kospi,
            listed_shares: s.listed_shares,
        })
        .collect();
    store.replace_listing(&listings).unwrap();
    let cal_cut: Vec<KstDate> = calendar.iter().copied().filter(|&d| d <= cutoff).collect();
    store.extend_calendar(&cal_cut).unwrap();
    let writes: Vec<Write> = stocks
        .iter()
        .map(|s| {
            let mut bars: Vec<DayBar> = s.bars.iter().filter(|b| b.day <= cutoff).cloned().collect();
            if bars.last().is_some_and(|b| b.day < cutoff) {
                let last_close = bars.last().unwrap().ohlcv.close();
                bars.push(DayBar {
                    day: cutoff,
                    ohlcv: Ohlcv::try_new(last_close, last_close, last_close, last_close, Volume(0)).unwrap(),
                    traded: MillionWon(0),
                });
            }
            Write::Extend { code: s.code, bars, reached_origin: s.complete }
        })
        .collect();
    store.write(&writes).unwrap();
    store.set_last_day(cutoff).unwrap();

    let (_, mut conn) = store.reader_at_generation().unwrap();
    let tx = conn.transaction().unwrap();
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO daily_micro (symbol, date, program_net_won, whale_net_won, vi_count) VALUES (?, ?, ?, ?, ?)",
            )
            .unwrap();
        for s in stocks {
            for &(d, prog, whale, vi) in &s.micro {
                if d <= cutoff {
                    let ymd = d.year() * 10_000 + i32::from(d.month()) * 100 + i32::from(d.day());
                    stmt.execute(duckdb::params![s.code.as_str(), ymd, prog, whale, vi]).unwrap();
                }
            }
        }
    }
    tx.commit().unwrap();
    let edition = Edition::load(&store).unwrap();
    (dir, store, edition)
}

fn today_screen_result(edition: &Edition, store: &Store, screen: &RunnableScreen) -> crate::api::ScreenerResult {
    let stored_day = edition.last_day().unwrap();
    let at = KstTime::from_kst_civil(stored_day, TimeOfDay::MIDNIGHT);
    let stocks: BTreeMap<_, _> = edition
        .stock_codes()
        .map(|code| (*code, StockSummary { received_at: at, result: Err(MissingSummary::OtherDate(stored_day)) }))
        .collect();
    let batch = SummaryBatch {
        id: CollectionId::next(),
        basis: CollectionBasis { generation: edition.generation(), update_epoch: 1 },
        target: stored_day.add_days(1),
        broker: Broker::Kiwoom,
        venue: Venue::Krx,
        started_at: at,
        completed_at: at,
        stocks,
    };
    engine::screen(edition, screen, &batch, Observation::PreviousOnly(stored_day), store, None, engine::MicroContext::default()).unwrap()
}

fn today_picks(edition: &Edition, store: &Store, screen: &RunnableScreen) -> BTreeSet<StockCode> {
    today_screen_result(edition, store, screen)
        .rows
        .iter()
        .map(|r| StockCode::parse(&r.symbol.0).unwrap())
        .collect()
}

fn open_days_with_empty_holiday_week(from: KstDate, total: usize) -> (Vec<KstDate>, usize) {
    let raw = open_days(from, total + 5);
    let holiday_mon = raw
        .iter()
        .copied()
        .skip(90)
        .find(|d| d.weekday() == Weekday::Mon)
        .unwrap();
    let holiday_fri = holiday_mon.add_days(4);
    let days: Vec<KstDate> = raw.into_iter().filter(|&d| d < holiday_mon || d > holiday_fri).collect();
    let after_holiday_idx = days.iter().position(|&d| d > holiday_fri).unwrap();
    (days, after_holiday_idx)
}

fn build_synthetic_market(seed: u64, with_halts: bool) -> (Vec<KstDate>, usize, Vec<SyntheticStock>) {
    let mut rng = Lcg(seed);
    let (days, after_holiday_idx) = open_days_with_empty_holiday_week(day(2025, 1, 2), 180);
    let mut stocks = Vec::new();
    for i in 0..10 {
        let code = StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap();
        let start_idx = if i < 6 { 0 } else if i == 8 { 25 } else { (rng.next() % 45) as usize };
        let complete = i != 8 && i % 3 != 0;
        let listed_on = if i == 8 { Some(days[0]) } else { Some(days[start_idx]) };
        let listed_shares = if i == 9 { None } else { NonZeroU64::new(rng.range(500_000, 5_000_000)) };
        let mut price = rng.range(5_000, 30_000) * 100;
        let mut bars = Vec::new();
        let mut micro = Vec::new();
        for (d_idx, &d) in days.iter().enumerate().skip(start_idx) {
            if with_halts && d_idx > start_idx + 2 && d_idx % 17 == (i % 7) {
                continue;
            }
            let step = rng.range(0, 12) as i64 - 6;
            price = ((price as i64) * (100 + step) / 100).max(500 * 100) as u64;
            let high = price + rng.range(0, 4) * 100;
            let low = price.saturating_sub(rng.range(0, 4) * 100).max(100);
            let open = rng.range(low, high);
            let vol = rng.range(100, 50_000);
            let traded = (price / 100) * vol / 1_000_000;
            let ohlcv = Ohlcv::try_new(
                Price::from_centi(open).unwrap(),
                Price::from_centi(high).unwrap(),
                Price::from_centi(low).unwrap(),
                Price::from_centi(price).unwrap(),
                Volume(vol),
            )
            .unwrap();
            bars.push(DayBar { day: d, ohlcv, traded: MillionWon(traded.max(1)) });
            if d_idx >= 30 && rng.range(0, 2) > 0 {
                let prog = (rng.range(0, 400) as i64 - 150) * 10_000_000;
                let whale = (rng.range(0, 400) as i64 - 150) * 10_000_000;
                let vi = if rng.range(0, 5) == 0 { 1 } else { 0 };
                micro.push((d, prog, whale, vi));
            }
        }
        stocks.push(SyntheticStock {
            code,
            name: format!("종목{i}"),
            listed_on,
            complete,
            listed_shares,
            bars,
            micro,
        });
    }
    (days, after_holiday_idx, stocks)
}

fn random_period_condition(rng: &mut Lcg, period: ScreenPeriod) -> Condition {
    let rb = |n| RecentBars::try_from(n).unwrap();
    let recent = rb(rng.range(1, 3));
    let (short_n, med_n, fast_len, slow_len, sig_len, disp) = match period {
        ScreenPeriod::Day => (rng.range(3, 10) as u32, 6u16, 3u16, 7u16, 3u16, 5u16),
        ScreenPeriod::Week => (rng.range(2, 6) as u32, 4u16, 2u16, 5u16, 2u16, 3u16),
        ScreenPeriod::Month => (rng.range(1, 3) as u32, 3u16, 2u16, 3u16, 2u16, 2u16),
        _ => unreachable!(),
    };
    let vol_min = match period {
        ScreenPeriod::Day => 5_000.0,
        ScreenPeriod::Week => 30_000.0,
        ScreenPeriod::Month => 150_000.0,
        _ => unreachable!(),
    };
    match rng.next() % 19 {
        0 => Condition::NewHigh { period, recent_bars: recent, field: BarField::High, n: short_n },
        1 => Condition::NewLow { period, recent_bars: recent, field: BarField::Low, n: short_n },
        2 => {
            if rng.coin() {
                Condition::ValueRange {
                    period,
                    recent_bars: recent,
                    field: BarField::Close,
                    min: Bound(Some(6_000.0)),
                    max: Bound(None),
                }
            } else {
                Condition::ValueRange {
                    period,
                    recent_bars: recent,
                    field: BarField::Volume,
                    min: Bound(Some(vol_min)),
                    max: Bound(None),
                }
            }
        }
        3 => Condition::Change {
            period,
            recent_bars: recent,
            back: rng.range(1, u64::from(short_n.min(3))) as u32,
            min_pct: Bound(Some(-4.0)),
            max_pct: Bound(Some(10.0)),
        },
        4 => Condition::NearExtreme {
            period,
            recent_bars: recent,
            extreme: if rng.coin() { Extreme::High } else { Extreme::Low },
            n: short_n,
            within_pct: 12.0,
        },
        5 => Condition::Surge {
            period,
            recent_bars: recent,
            field: if rng.coin() { SurgeField::Volume } else { SurgeField::TradedValue },
            n: short_n.max(2),
            times: 1.1,
        },
        6 => Condition::VolumePercent { period, recent_bars: recent, min_pct: 90.0 },
        7 => Condition::VolumePivotBreakout {
            period,
            recent_bars: recent,
            n: short_n.max(2),
            streak: None,
            within: None,
            close_vs_pivot_min_pct: None,
            close_vs_pivot_max_pct: None,
        },
        8 => Condition::VolumePivotBreakout {
            period,
            recent_bars: recent,
            n: short_n.max(2),
            streak: Some(2),
            within: Some(4),
            close_vs_pivot_min_pct: Some(-10.0),
            close_vs_pivot_max_pct: Some(20.0),
        },
        9 => Condition::MaPosition {
            period,
            recent_bars: recent,
            field: PriceField::Close,
            method: if rng.coin() { MaMethod::Sma } else { MaMethod::Ema },
            length: med_n,
            side: if rng.coin() { Side::Above } else { Side::Below },
        },
        10 => Condition::MaAlignment {
            period,
            recent_bars: recent,
            method: MaMethod::Ema,
            lengths: vec![fast_len, slow_len],
            order: if rng.coin() { MaOrder::Bullish } else { MaOrder::Bearish },
        },
        11 => Condition::MaCross {
            period,
            recent_bars: recent,
            method: MaMethod::Sma,
            fast: if rng.coin() { Some(fast_len) } else { None },
            slow: slow_len,
            direction: if rng.coin() { Direction::Up } else { Direction::Down },
        },
        12 => Condition::Rsi {
            period,
            recent_bars: recent,
            length: med_n,
            test: RsiTest::Range { min: Bound(Some(35.0)), max: Bound(None) },
        },
        13 => Condition::Macd {
            period,
            recent_bars: recent,
            fast: fast_len,
            slow: slow_len,
            signal: sig_len,
            test: MacdTest::VsSignal { side: Side::Above },
        },
        14 => Condition::Stochastic {
            period,
            recent_bars: recent,
            k: med_n,
            d: sig_len,
            smooth: sig_len,
            test: StochasticTest::Range { min: Bound(Some(20.0)), max: Bound(Some(85.0)) },
        },
        15 => Condition::Bollinger {
            period,
            recent_bars: recent,
            length: med_n,
            k: 1.0,
            test: BollingerTest::Outside { side: Side::Above },
        },
        16 => Condition::Ichimoku {
            period,
            recent_bars: recent,
            conversion: fast_len,
            base: slow_len,
            span_b: slow_len + 1,
            displacement: disp,
            test: IchimokuTest::Cloud { side: Side::Above },
        },
        17 => {
            let fields = [PriceField::Open, PriceField::High, PriceField::Low, PriceField::Close];
            let left = fields[rng.range(0, 3) as usize];
            let bar = match rng.range(0, 2) {
                0 => PriceCompareBar::Same,
                1 => PriceCompareBar::Previous,
                _ => PriceCompareBar::Ago { bars: rng.range(1, 3) as u32 },
            };
            let mut right = fields[rng.range(0, 3) as usize];
            if bar == PriceCompareBar::Same && right == left {
                right = fields[(left as usize + 1) % 4];
            }
            let test = if rng.coin() { PriceCompareTest::AtLeast } else { PriceCompareTest::BelowBy { pct: 1.5 } };
            Condition::PriceCompare { period, recent_bars: recent, left, bar, right, test }
        }
        _ => {
            if rng.coin() {
                Condition::MarketCap { min: Bound(Some(1_000_000_000.0)), max: Bound(None) }
            } else {
                Condition::ProgramNetBuy { days: 3, min_million_won: Bound(Some(-500.0)), max_million_won: Bound(None) }
            }
        }
    }
}

fn random_screen(rng: &mut Lcg, trial: usize) -> Screen {
    let periods: &[ScreenPeriod] = match trial % 6 {
        0 => &[ScreenPeriod::Week],
        1 => &[ScreenPeriod::Month],
        2 => &[ScreenPeriod::Day, ScreenPeriod::Week],
        3 => &[ScreenPeriod::Day, ScreenPeriod::Month],
        4 => &[ScreenPeriod::Week, ScreenPeriod::Month],
        _ => &[ScreenPeriod::Day, ScreenPeriod::Week, ScreenPeriod::Month],
    };
    let mut conditions = Vec::with_capacity(periods.len() + 1);
    for &period in periods {
        conditions.push(random_period_condition(rng, period));
    }
    if rng.next().is_multiple_of(3) {
        let extra = periods[(rng.next() as usize) % periods.len()];
        conditions.push(random_period_condition(rng, extra));
    }
    Screen {
        id: "P1".into(),
        name: "속성검증".into(),
        markets: vec![],
        exclude: vec![],
        conditions,
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    }
}

#[test]
fn property_history_matches_today_run_difference_on_contiguous_and_halted_markets() {
    for &(seed, with_halts) in &[(11u64, false), (29u64, false), (47u64, true)] {
        let (days, after_holiday_idx, stocks) = build_synthetic_market(seed, with_halts);
        let last_day = *days.last().unwrap();
        let (_full_dir, _full_store, full_edition) = build_store_up_to(&stocks, &days, last_day);
        let mut rng = Lcg(seed ^ 0x9e37_79b9_7f4a_7c15);

        let week_first_idx = (110..days.len())
            .find(|&i| days[i].weekday() == Weekday::Mon && i != after_holiday_idx)
            .unwrap();
        let month_first_idx = (110..days.len())
            .find(|&i| days[i].month() != days[i - 1].month())
            .unwrap();
        let mid_week_month_idx = (130..days.len() - 5)
            .find(|&i| days[i].weekday() == Weekday::Wed && days[i].day() >= 10 && days[i].day() <= 20)
            .unwrap();
        let target_indices = [
            after_holiday_idx,
            week_first_idx,
            month_first_idx,
            mid_week_month_idx,
            days.len() - 1,
        ];
        let mut store_cache: BTreeMap<KstDate, (tempfile::TempDir, Store, Edition)> = BTreeMap::new();

        for trial in 0..60 {
            let screen = random_screen(&mut rng, trial);
            let runnable = parse_screen(&screen).unwrap();
            let target_idx = target_indices[trial % target_indices.len()];
            let target_day = days[target_idx];

            let cancel = AtomicBool::new(false);
            let hist = run_history(
                &full_edition,
                &runnable,
                target_day,
                target_day,
                ScreenerHistorySort::DayDesc,
                DEFAULT_HISTORY_LIMIT,
                &cancel,
                None,
            )
            .unwrap();
            let hist_syms: BTreeSet<StockCode> = hist.rows.iter().map(|r| StockCode::parse(&r.symbol.0).unwrap()).collect();

            let at_d = {
                let (_, store, edition) = store_cache
                    .entry(target_day)
                    .or_insert_with(|| build_store_up_to(&stocks, &days, target_day));
                today_picks(edition, store, &runnable)
            };

            if !with_halts {
                let prev_day = days[target_idx - 1];
                let at_prev = {
                    let (_, store, edition) = store_cache
                        .entry(prev_day)
                        .or_insert_with(|| build_store_up_to(&stocks, &days, prev_day));
                    today_picks(edition, store, &runnable)
                };
                let expected: BTreeSet<StockCode> = at_d.difference(&at_prev).copied().collect();
                assert_eq!(
                    hist_syms, expected,
                    "seed={seed} trial={trial} day={target_day} conditions={:?}",
                    screen.conditions
                );
            } else {
                let mut expected = BTreeSet::new();
                let mut prev_picks: BTreeMap<KstDate, BTreeSet<StockCode>> = BTreeMap::new();
                for s in &stocks {
                    let Some(pos) = s.bars.iter().position(|b| b.day == target_day) else {
                        continue;
                    };
                    if !at_d.contains(&s.code) {
                        continue;
                    }
                    if pos == 0 {
                        expected.insert(s.code);
                        continue;
                    }
                    let prev_bar_day = s.bars[pos - 1].day;
                    let at_prev = prev_picks.entry(prev_bar_day).or_insert_with(|| {
                        let (_, store, edition) = store_cache
                            .entry(prev_bar_day)
                            .or_insert_with(|| build_store_up_to(&stocks, &days, prev_bar_day));
                        today_picks(edition, store, &runnable)
                    });
                    if !at_prev.contains(&s.code) {
                        expected.insert(s.code);
                    }
                }
                assert_eq!(
                    hist_syms, expected,
                    "halted seed={seed} trial={trial} day={target_day} conditions={:?}",
                    screen.conditions
                );
            }
        }
    }
}

#[path = "history_higher_tests.rs"]
mod higher_tests;

#[path = "history_custom_tests.rs"]
mod custom_tests;
