use std::collections::BTreeSet;
use std::num::NonZeroU64;
use std::sync::atomic::AtomicBool;

use domain::{KstDate, Ohlcv, Price, StockCode, Volume};

use super::{SyntheticStock, build_store_up_to, day, open_days, today_picks, today_screen_result};
use super::super::{DEFAULT_HISTORY_LIMIT, run_history};
use crate::api::{BarField, Bound, Condition, MinuteBarMode, RecentBars, Screen, ScreenPeriod, ScreenerHistorySort};
use crate::kiwoom::wire::MillionWon;
use crate::screener::rules::parse_screen;
use crate::screener::store::DayBar;

fn bar_of(d: KstDate, open: u64, high: u64, low: u64, close: u64, vol: u64) -> DayBar {
    DayBar {
        day: d,
        ohlcv: Ohlcv::try_new(
            Price::from_centi(open * 100).unwrap(),
            Price::from_centi(high * 100).unwrap(),
            Price::from_centi(low * 100).unwrap(),
            Price::from_centi(close * 100).unwrap(),
            Volume(vol),
        )
        .unwrap(),
        traded: MillionWon((close * vol / 1_000_000).max(1)),
    }
}

#[test]
fn weekly_and_monthly_history_uses_in_progress_bar_without_future_leak() {
    let w1 = open_days(day(2026, 1, 5), 5);
    let w2 = open_days(day(2026, 1, 12), 5);
    let feb = open_days(day(2026, 2, 2), 5);
    let mut days = Vec::new();
    days.extend_from_slice(&w1);
    days.extend_from_slice(&w2);
    days.extend_from_slice(&feb);

    let mut bars = Vec::new();
    for &d in &w1 {
        bars.push(bar_of(d, 10_000, 10_000, 9_900, 10_000, 200));
    }
    bars.push(bar_of(w2[0], 9_500, 9_500, 9_400, 9_500, 500));
    bars.push(bar_of(w2[1], 9_600, 9_800, 9_500, 9_800, 600));
    bars.push(bar_of(w2[2], 9_800, 10_500, 9_700, 10_400, 500));
    bars.push(bar_of(w2[3], 10_400, 12_000, 10_300, 11_800, 10_000));
    bars.push(bar_of(w2[4], 11_800, 12_500, 11_500, 12_000, 10_000));
    bars.push(bar_of(feb[0], 12_000, 12_100, 11_900, 12_000, 1_000));
    bars.push(bar_of(feb[1], 12_000, 12_200, 11_900, 12_100, 1_000));
    bars.push(bar_of(feb[2], 12_100, 13_000, 12_000, 12_900, 5_000));
    bars.push(bar_of(feb[3], 12_900, 14_000, 12_800, 13_900, 20_000));
    bars.push(bar_of(feb[4], 13_900, 14_500, 13_800, 14_400, 20_000));

    let code = StockCode::parse("300001").unwrap();
    let stock = SyntheticStock {
        code,
        name: "진행중봉".into(),
        listed_on: Some(days[0]),
        complete: true,
        listed_shares: NonZeroU64::new(1_000_000),
        bars,
        micro: vec![],
    };
    let (_dir, _store, edition) = build_store_up_to(&[stock], &days, *days.last().unwrap());
    let cancel = AtomicBool::new(false);

    let weekly_high = parse_screen(&Screen {
        id: "WH".into(),
        name: "주봉신고가".into(),
        markets: vec![],
        exclude: vec![],
        conditions: vec![Condition::NewHigh {
            period: ScreenPeriod::Week,
            recent_bars: RecentBars::try_from(1).unwrap(),
            field: BarField::High,
            n: 2,
        }],
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    })
    .unwrap();
    let res_high = run_history(
        &edition,
        &weekly_high,
        w2[0],
        w2[4],
        ScreenerHistorySort::DayAsc,
        DEFAULT_HISTORY_LIMIT,
        &cancel,
        None,
    )
    .unwrap();
    let hit_days: Vec<KstDate> = res_high.rows.iter().map(|r| r.day.0).collect();
    assert_eq!(hit_days, vec![w2[2]]);

    let weekly_vol = parse_screen(&Screen {
        id: "WV".into(),
        name: "주봉거래량".into(),
        markets: vec![],
        exclude: vec![],
        conditions: vec![Condition::ValueRange {
            period: ScreenPeriod::Week,
            recent_bars: RecentBars::try_from(1).unwrap(),
            field: BarField::Volume,
            min: Bound(Some(1_500.0)),
            max: Bound(None),
        }],
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    })
    .unwrap();
    let res_vol_full = run_history(
        &edition,
        &weekly_vol,
        w2[0],
        w2[4],
        ScreenerHistorySort::DayAsc,
        DEFAULT_HISTORY_LIMIT,
        &cancel,
        None,
    )
    .unwrap();
    assert_eq!(res_vol_full.rows.iter().map(|r| r.day.0).collect::<Vec<_>>(), vec![w2[2]]);

    let res_vol_mid_week = run_history(
        &edition,
        &weekly_vol,
        w2[2],
        w2[4],
        ScreenerHistorySort::DayAsc,
        DEFAULT_HISTORY_LIMIT,
        &cancel,
        None,
    )
    .unwrap();
    assert_eq!(res_vol_mid_week.rows.iter().map(|r| r.day.0).collect::<Vec<_>>(), vec![w2[2]]);

    let res_vol_already_met = run_history(
        &edition,
        &weekly_vol,
        w2[3],
        w2[4],
        ScreenerHistorySort::DayAsc,
        DEFAULT_HISTORY_LIMIT,
        &cancel,
        None,
    )
    .unwrap();
    assert!(res_vol_already_met.rows.is_empty());

    let monthly_high = parse_screen(&Screen {
        id: "MH".into(),
        name: "월봉신고가".into(),
        markets: vec![],
        exclude: vec![],
        conditions: vec![Condition::NewHigh {
            period: ScreenPeriod::Month,
            recent_bars: RecentBars::try_from(1).unwrap(),
            field: BarField::High,
            n: 2,
        }],
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    })
    .unwrap();
    let res_month = run_history(
        &edition,
        &monthly_high,
        feb[0],
        feb[4],
        ScreenerHistorySort::DayAsc,
        DEFAULT_HISTORY_LIMIT,
        &cancel,
        None,
    )
    .unwrap();
    assert_eq!(res_month.rows.iter().map(|r| r.day.0).collect::<Vec<_>>(), vec![feb[2]]);
}

#[test]
fn empty_holiday_week_preserves_recent_bars_and_standings_matching_today_run() {
    let w1 = open_days(day(2026, 1, 5), 5);
    let w2 = open_days(day(2026, 1, 12), 5);
    let w4 = open_days(day(2026, 1, 26), 5);
    let mut days = Vec::new();
    days.extend_from_slice(&w1);
    days.extend_from_slice(&w2);
    days.extend_from_slice(&w4);

    let full_hit_bars: Vec<DayBar> = days
        .iter()
        .map(|&d| {
            let high = if w2.contains(&d) { 20_000 } else { 10_000 };
            bar_of(d, 10_000, high, 9_900, 10_000, 1_000)
        })
        .collect();
    let listed_short_bars: Vec<DayBar> = w4.iter().map(|&d| bar_of(d, 10_000, 15_000, 9_900, 10_000, 1_000)).collect();
    let history_short_bars: Vec<DayBar> = w2
        .iter()
        .chain(&w4)
        .map(|&d| bar_of(d, 10_000, 15_000, 9_900, 10_000, 1_000))
        .collect();

    let stocks = vec![
        SyntheticStock {
            code: StockCode::parse("300010").unwrap(),
            name: "정상통과".into(),
            listed_on: Some(days[0]),
            complete: true,
            listed_shares: NonZeroU64::new(1_000_000),
            bars: full_hit_bars,
            micro: vec![],
        },
        SyntheticStock {
            code: StockCode::parse("300020").unwrap(),
            name: "상장짧음".into(),
            listed_on: Some(w4[0]),
            complete: true,
            listed_shares: NonZeroU64::new(1_000_000),
            bars: listed_short_bars,
            micro: vec![],
        },
        SyntheticStock {
            code: StockCode::parse("300030").unwrap(),
            name: "이력부족".into(),
            listed_on: Some(days[0]),
            complete: false,
            listed_shares: NonZeroU64::new(1_000_000),
            bars: history_short_bars,
            micro: vec![],
        },
    ];

    let target_day = w4[0];
    let (_full_dir, _full_store, full_edition) = build_store_up_to(&stocks, &days, *days.last().unwrap());
    let (_cut_dir, cut_store, cut_edition) = build_store_up_to(&stocks, &days, target_day);
    let (_prev_dir, prev_store, prev_edition) = build_store_up_to(&stocks, &days, *w2.last().unwrap());

    let screen = parse_screen(&Screen {
        id: "HOL".into(),
        name: "빈주검증".into(),
        markets: vec![],
        exclude: vec![],
        conditions: vec![Condition::ValueRange {
            period: ScreenPeriod::Week,
            recent_bars: RecentBars::try_from(2).unwrap(),
            field: BarField::High,
            min: Bound(Some(18_000.0)),
            max: Bound(None),
        }],
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    })
    .unwrap();

    let today_res = today_screen_result(&cut_edition, &cut_store, &screen);
    let today_syms: BTreeSet<StockCode> = today_res.rows.iter().map(|r| StockCode::parse(&r.symbol.0).unwrap()).collect();
    assert_eq!(today_syms, BTreeSet::from([StockCode::parse("300010").unwrap()]));
    assert_eq!(today_res.excluded.listed_too_short, 0);
    assert_eq!(today_res.excluded.history_short, 0);

    let prev_syms = today_picks(&prev_edition, &prev_store, &screen);
    let cancel = AtomicBool::new(false);
    let hist = run_history(
        &full_edition,
        &screen,
        target_day,
        target_day,
        ScreenerHistorySort::DayAsc,
        DEFAULT_HISTORY_LIMIT,
        &cancel,
        None,
    )
    .unwrap();
    let hist_syms: BTreeSet<StockCode> = hist.rows.iter().map(|r| StockCode::parse(&r.symbol.0).unwrap()).collect();
    assert_eq!(hist_syms, today_syms.difference(&prev_syms).copied().collect());

    let standing_screen = parse_screen(&Screen {
        id: "HOL2".into(),
        name: "빈주판정".into(),
        markets: vec![],
        exclude: vec![],
        conditions: vec![Condition::NewHigh {
            period: ScreenPeriod::Week,
            recent_bars: RecentBars::try_from(2).unwrap(),
            field: BarField::High,
            n: 2,
        }],
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    })
    .unwrap();
    let today_standing = today_screen_result(&cut_edition, &cut_store, &standing_screen);
    let hist_standing = run_history(
        &full_edition,
        &standing_screen,
        target_day,
        target_day,
        ScreenerHistorySort::DayAsc,
        DEFAULT_HISTORY_LIMIT,
        &cancel,
        None,
    )
    .unwrap();
    assert_eq!(today_standing.excluded.listed_too_short, 1);
    assert_eq!(today_standing.excluded.history_short, 1);
    assert_eq!(hist_standing.excluded.listed_too_short, today_standing.excluded.listed_too_short);
    assert_eq!(hist_standing.excluded.history_short, today_standing.excluded.history_short);
    let expected_syms: BTreeSet<StockCode> = today_standing
        .rows
        .iter()
        .map(|r| StockCode::parse(&r.symbol.0).unwrap())
        .collect::<BTreeSet<_>>()
        .difference(&today_picks(&prev_edition, &prev_store, &standing_screen))
        .copied()
        .collect();
    let actual_syms: BTreeSet<StockCode> = hist_standing
        .rows
        .iter()
        .map(|r| StockCode::parse(&r.symbol.0).unwrap())
        .collect();
    assert_eq!(actual_syms, expected_syms);
}
