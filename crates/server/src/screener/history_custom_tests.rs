use serde_json::Value;

use super::*;
use crate::api::ScreenerSignal;
use crate::screener::IndicatorSources;

const INDICATORS: [(&str, &str); 3] = [
    ("trend", "n = param(3, 2, 30)\nfast = ema(close, n)\nslow = ema(close, n + 3)\nup = close > sma(close, n)\nstrength = rsi(close, n)\nturn = macd_hist(close, 2, 4, 2)\ndrive = adx(n)\nspan = atr(n)\nplace = stoch_k(n, 2, 2)\n"),
    ("session", "n = param(3, 2, 30)\ntotal = cum(volume)\nbalance = obv()\nsmoothed = ema(balance, n)\ntoday = cum_day(volume)\nbusy = today >= volume and total > today and bars_since(close > open) <= 1\nfair = vwap_n(n)\nbusiest = poc(n)\n"),
    ("breakout", "times = param(1.1, 1, 5, step=0.1)\nday = 1 if volume >= shift(volume, 1) * times and shift(volume, 1) > 0 else 0\nbroke = False\nfor k in range(1, 4):\n    broke = broke or (shift(day, k) > 0 and high > shift(high, k) and volume > shift(volume, k))\nsignal = close > sma(close, 3) and broke\n"),
];

fn indicators() -> IndicatorSources {
    IndicatorSources::Account(INDICATORS.iter().map(|&(id, source)| (id.to_owned(), source.to_owned())).collect())
}

struct Picked {
    indicator: &'static str,
    name: &'static str,
    test: Value,
}

fn picked() -> Vec<Picked> {
    let holds = || json!({"kind": "holds"});
    let value = |op: &str, value: f64| json!({"kind": "compare", "op": op, "against": {"kind": "value", "value": value}});
    let output = |op: &str, name: &str| json!({"kind": "compare", "op": op, "against": {"kind": "output", "output": {"from": "variable", "name": name}}});
    let of = |indicator, name, test| Picked { indicator, name, test };
    vec![
        of("trend", "up", holds()),
        of("trend", "fast", output("cross_up", "slow")),
        of("trend", "strength", value("above", 55.0)),
        of("trend", "turn", value("cross_down", 0.0)),
        of("trend", "drive", value("above", 25.0)),
        of("trend", "span", value("above", 700.0)),
        of("trend", "place", value("cross_up", 50.0)),
        of("session", "busy", holds()),
        of("session", "balance", output("above", "smoothed")),
        of("session", "total", value("above", 600_000.0)),
        of("session", "fair", output("cross_up", "busiest")),
        of("breakout", "signal", holds()),
    ]
}

fn custom(picked: &Picked, period: ScreenPeriod, recent: u32, param: Option<f64>) -> Condition {
    let mut condition = json!({"kind": "custom_indicator", "period": period, "recentBars": recent, "indicatorId": picked.indicator, "output": {"from": "variable", "name": picked.name}, "test": picked.test});
    if let Some(value) = param {
        let key = if picked.indicator == "breakout" { "times" } else { "n" };
        condition["params"] = json!({ key: value });
    }
    serde_json::from_value(condition).unwrap()
}

const PERIODS: [ScreenPeriod; 3] = [ScreenPeriod::Day, ScreenPeriod::Week, ScreenPeriod::Month];

fn custom_screens(rng: &mut Lcg) -> Vec<Screen> {
    let picked = picked();
    let param = |rng: &mut Lcg, of: &Picked| {
        rng.coin().then(|| if of.indicator == "breakout" { 1.0 + rng.range(0, 6) as f64 / 10.0 } else { rng.range(2, 5) as f64 })
    };
    (0..picked.len() * PERIODS.len())
        .map(|trial| {
            let first = &picked[trial / PERIODS.len()];
            let recent = [1, 3, 2][(trial / PERIODS.len() + trial) % 3];
            let chosen = param(rng, first);
            let mut conditions = vec![custom(first, PERIODS[trial % PERIODS.len()], recent, chosen)];
            if trial % 5 == 1 {
                let second = &picked[rng.range(0, picked.len() as u64 - 1) as usize];
                let period = PERIODS[rng.range(0, 2) as usize];
                let recent = rng.range(1, 4) as u32;
                let chosen = param(rng, second);
                conditions.push(custom(second, period, recent, chosen));
            }
            if trial % 4 == 2 {
                let period = PERIODS[rng.range(0, 2) as usize];
                let ordinary = random_period_condition(rng, period);
                conditions.insert(rng.range(0, 1) as usize, ordinary);
            }
            Screen { id: "C1".into(), name: "내지표속성".into(), markets: vec![], exclude: vec![], conditions, minute_bars: MinuteBarMode::Confirmed, or_with_previous: vec![] }
        })
        .collect()
}

fn bound(screen: &Screen) -> RunnableScreen {
    parse_screen(screen).unwrap().bind(&indicators()).unwrap_or_else(|_| panic!("내 지표 묶기 실패: {:?}", screen.conditions)).unhurried()
}

fn history_of(edition: &Edition, screen: &RunnableScreen, from: KstDate, to: KstDate) -> Vec<ScreenerHistoryRow> {
    let result = run_history(edition, screen, from, to, ScreenerHistorySort::DayAsc, MAX_HISTORY_LIMIT, &AtomicBool::new(false), None).unwrap();
    assert!(!result.truncated);
    result.rows
}

type Picks = BTreeMap<StockCode, Vec<ScreenerSignal>>;
type Keyed = BTreeMap<(KstDate, StockCode), Vec<ScreenerSignal>>;

fn latest_picks(edition: &Edition, store: &Store, screen: &RunnableScreen) -> Picks {
    today_screen_result(edition, store, screen).rows.into_iter().map(|row| (StockCode::parse(&row.symbol.0).unwrap(), row.signals)).collect()
}

fn latest_by_day(stocks: &[SyntheticStock], calendar: &[KstDate], cuts: &[KstDate], screens: &[RunnableScreen]) -> BTreeMap<KstDate, Vec<Picks>> {
    let at_cut = |cut: KstDate| {
        let (_dir, store, edition) = build_store_up_to(stocks, calendar, cut);
        (cut, screens.iter().map(|screen| latest_picks(&edition, &store, screen)).collect::<Vec<_>>())
    };
    std::thread::scope(|scope| {
        let workers: Vec<_> = cuts.chunks(cuts.len().div_ceil(4)).map(|part| scope.spawn(move || part.iter().map(|&cut| at_cut(cut)).collect::<Vec<_>>())).collect();
        workers.into_iter().flat_map(|worker| worker.join().expect("최신 실행 스레드")).collect()
    })
}

#[derive(Default)]
struct Seen {
    rows: usize,
    unmatched: usize,
    screens_with_rows: usize,
    screens_with_ordinary_rows: usize,
    by_period: [usize; 3],
    earlier_bar: [usize; 3],
}

#[test]
fn property_indicator_history_matches_the_latest_run_on_every_day_with_its_signals() {
    const FIRST: usize = 40;
    let mut seen = Seen::default();
    let mut screens_total = 0;
    for &(seed, with_halts) in &[(11u64, false), (47u64, true)] {
        let (days, _, stocks) = build_synthetic_market(seed, with_halts);
        let last_day = *days.last().unwrap();
        let (_full_dir, _full_store, full_edition) = build_store_up_to(&stocks, &days, last_day);
        let screens = custom_screens(&mut Lcg(seed ^ 0x5bd1_e995_9e37_79b9));
        let runnables: Vec<RunnableScreen> = screens.iter().map(bound).collect();
        let latest = latest_by_day(&stocks, &days, &days[FIRST - 20..], &runnables);
        for (index, (screen, runnable)) in screens.iter().zip(&runnables).enumerate() {
            screens_total += 1;
            let mut expected = Keyed::new();
            for stock in &stocks {
                for (at, bar) in stock.bars.iter().enumerate().filter(|(_, bar)| bar.day >= days[FIRST]) {
                    let Some(signals) = latest[&bar.day][index].get(&stock.code) else {
                        seen.unmatched += 1;
                        continue;
                    };
                    if at == 0 || !latest[&stock.bars[at - 1].day][index].contains_key(&stock.code) {
                        expected.insert((bar.day, stock.code), signals.clone());
                    }
                }
            }
            let got: Keyed = history_of(&full_edition, runnable, days[FIRST], last_day)
                .into_iter()
                .map(|row| ((row.day.0, StockCode::parse(&row.symbol.0).unwrap()), row.signals))
                .collect();
            assert_eq!(got, expected, "seed={seed} conditions={:?}", screen.conditions);
            seen.rows += got.len();
            seen.screens_with_rows += usize::from(!got.is_empty());
            seen.screens_with_ordinary_rows += usize::from(!got.is_empty() && screen.conditions.iter().any(|c| !matches!(c, Condition::CustomIndicator { .. })));
            for ((day, code), signals) in &got {
                let bars = &stocks.iter().find(|stock| stock.code == *code).unwrap().bars;
                for signal in signals {
                    let period = PERIODS.iter().position(|&p| p == signal.period).unwrap();
                    seen.by_period[period] += 1;
                    let row_bar_start = match signal.period {
                        ScreenPeriod::Week => day.add_days(-i64::from(day.weekday() as u8 - Weekday::Mon as u8)),
                        ScreenPeriod::Month => KstDate::new(day.year(), day.month(), 1).unwrap(),
                        _ => *day,
                    };
                    let earlier = signal.date.0 < row_bar_start;
                    let next_bar = bars.iter().map(|bar| bar.day).find(|&next| next > signal.date.0).unwrap_or(last_day.add_days(1));
                    let ends_its_bar = match signal.period {
                        ScreenPeriod::Week => next_bar.add_days(-i64::from(next_bar.weekday() as u8 - Weekday::Mon as u8)) > signal.date.0,
                        ScreenPeriod::Month => next_bar.month() != signal.date.0.month(),
                        _ => true,
                    };
                    assert!(bars.iter().any(|bar| bar.day == signal.date.0) && signal.at.is_none(), "{signal:?} {day}");
                    assert!(if earlier { ends_its_bar } else { signal.date.0 == *day }, "{signal:?} {day}");
                    seen.earlier_bar[period] += usize::from(earlier);
                }
            }
        }
    }
    assert!(seen.screens_with_rows * 3 > screens_total * 2, "{} / {screens_total}", seen.screens_with_rows);
    assert!(seen.screens_with_ordinary_rows >= 5, "{}", seen.screens_with_ordinary_rows);
    assert!(seen.rows > 1_000 && seen.unmatched > 10_000, "{} {}", seen.rows, seen.unmatched);
    assert!(seen.by_period.iter().all(|&n| n > 200), "{:?}", seen.by_period);
    assert!(seen.earlier_bar.iter().all(|&n| n > 20), "{:?}", seen.earlier_bar);
}

#[test]
fn appending_later_bars_never_changes_earlier_indicator_rows() {
    let (days, _, stocks) = build_synthetic_market(29, false);
    let last_day = *days.last().unwrap();
    let (_full_dir, _full_store, full_edition) = build_store_up_to(&stocks, &days, last_day);
    let mid_week = (100..days.len()).find(|&i| days[i].weekday() == Weekday::Wed && days[i].day() > 10 && days[i].day() < 20).unwrap();
    let screens = custom_screens(&mut Lcg(29));
    let mut compared = 0;
    for &cut in &[days[mid_week], days[mid_week + 17], days[150]] {
        let (_dir, _store, edition) = build_store_up_to(&stocks, &days, cut);
        for screen in &screens {
            let runnable = bound(screen);
            let short = history_of(&edition, &runnable, days[40], cut);
            let long: Vec<ScreenerHistoryRow> = history_of(&full_edition, &runnable, days[40], last_day).into_iter().filter(|row| row.day.0 <= cut).collect();
            assert_eq!(short, long, "cut={cut} conditions={:?}", screen.conditions);
            compared += short.len();
        }
    }
    assert!(compared > 500, "{compared}");
}

#[test]
fn an_indicator_signal_lasting_several_days_yields_only_its_first_day() {
    let days = open_days(day(2025, 3, 3), 12);
    let closes: [u64; 12] = [90, 90, 110, 120, 130, 90, 90, 90, 110, 110, 90, 90];
    let code = StockCode::parse("300000").unwrap();
    let bars = days
        .iter()
        .zip(closes)
        .map(|(&day, close)| {
            let price = Price::from_centi(close * 100).unwrap();
            DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(1) }
        })
        .collect();
    let stocks = [SyntheticStock { code, name: "가상".into(), listed_on: Some(days[0]), complete: true, listed_shares: NonZeroU64::new(1_000), bars, micro: Vec::new() }];
    let (_dir, _store, edition) = build_store_up_to(&stocks, &days, days[11]);
    let screen_with = |recent: u32| {
        let condition = json!({"kind": "custom_indicator", "period": "D", "recentBars": recent, "indicatorId": "high", "output": {"from": "variable", "name": "up"}, "test": {"kind": "holds"}});
        Screen { id: "C2".into(), name: "첫날".into(), markets: vec![], exclude: vec![], conditions: vec![serde_json::from_value(condition).unwrap()], minute_bars: MinuteBarMode::Confirmed, or_with_previous: vec![] }
    };
    let sources = IndicatorSources::Account([("high".to_owned(), "up = close > 100\n".to_owned())].into_iter().collect());
    let firsts = |recent: u32| {
        let runnable = parse_screen(&screen_with(recent)).unwrap().bind(&sources).unwrap_or_else(|_| panic!("내 지표 묶기 실패"));
        history_of(&edition, &runnable, days[0], days[11]).into_iter().map(|row| (row.day.0, row.signals[0].date.0)).collect::<Vec<_>>()
    };
    assert_eq!(firsts(1), [(days[2], days[2]), (days[8], days[8])]);
    assert_eq!(firsts(3), [(days[2], days[2]), (days[8], days[8])]);
    assert_eq!(firsts(4), [(days[2], days[2])]);
    let unread = parse_screen(&screen_with(1)).unwrap();
    let ran = run_history(&edition, &unread, days[0], days[11], ScreenerHistorySort::DayAsc, DEFAULT_HISTORY_LIMIT, &AtomicBool::new(false), None);
    assert!(matches!(ran, Err(HistoryRunError::Unbound)), "{ran:?}");
}

#[test]
fn an_indicator_lookback_counts_short_histories_as_the_latest_run_does() {
    let days = open_days(day(2025, 3, 3), 12);
    let rising = |code: &str, from: usize, complete: bool| {
        let bars = (from..days.len())
            .map(|at| {
                let price = Price::from_centi((100 + at as u64 * 10) * 100).unwrap();
                DayBar { day: days[at], ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(1) }
            })
            .collect();
        SyntheticStock { code: StockCode::parse(code).unwrap(), name: code.into(), listed_on: Some(days[0]), complete, listed_shares: NonZeroU64::new(1_000), bars, micro: Vec::new() }
    };
    let stocks = [rising("300000", 0, true), rising("300001", 2, false)];
    let condition = json!({"kind": "custom_indicator", "period": "D", "recentBars": 3, "indicatorId": "avg", "output": {"from": "variable", "name": "up"}, "test": {"kind": "holds"}});
    let screen = Screen { id: "C3".into(), name: "이력".into(), markets: vec![], exclude: vec![], conditions: vec![serde_json::from_value(condition).unwrap()], minute_bars: MinuteBarMode::Confirmed, or_with_previous: vec![] };
    let sources = IndicatorSources::Account([("avg".to_owned(), "up = close > sma(close, 4)\n".to_owned())].into_iter().collect());
    let runnable = parse_screen(&screen).unwrap().bind(&sources).unwrap_or_else(|_| panic!("내 지표 묶기 실패")).unhurried();
    let (_dir, _store, edition) = build_store_up_to(&stocks, &days, days[11]);
    let history = run_history(&edition, &runnable, days[0], days[11], ScreenerHistorySort::DayAsc, DEFAULT_HISTORY_LIMIT, &AtomicBool::new(false), None).unwrap();
    let rows: Vec<(&str, KstDate)> = history.rows.iter().map(|row| (row.symbol.0.as_str(), row.day.0)).collect();
    assert_eq!(rows, [("300000", days[3]), ("300001", days[7])]);
    assert_eq!((history.excluded.listed_too_short, history.excluded.history_short), (4, 4));
    let latest = days.iter().fold((0, 0), |sum, &cut| {
        let (_dir, store, edition) = build_store_up_to(&stocks, &days, cut);
        let excluded = today_screen_result(&edition, &store, &runnable).excluded;
        (sum.0 + excluded.listed_too_short, sum.1 + excluded.history_short)
    });
    assert_eq!(latest, (4, 4));
}

#[test]
fn a_week_or_month_signal_carries_the_last_traded_day_of_its_bar_when_the_bar_opens_on_a_holiday() {
    let days = [day(2026, 9, 29), day(2026, 9, 30), day(2026, 10, 2), day(2026, 10, 6), day(2026, 10, 7), day(2026, 10, 8)];
    let bars = days
        .iter()
        .zip([90, 90, 90, 90, 110, 110])
        .map(|(&day, close)| {
            let price = Price::from_centi(close * 100).unwrap();
            DayBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(1) }
        })
        .collect();
    let stocks = [SyntheticStock { code: StockCode::parse("300000").unwrap(), name: "가상".into(), listed_on: Some(days[0]), complete: true, listed_shares: NonZeroU64::new(1_000), bars, micro: Vec::new() }];
    let sources = IndicatorSources::Account([("high".to_owned(), "up = close > 100\nlow_close = close < 100\n".to_owned())].into_iter().collect());
    for (period, recent, name, cut, expected_signal) in [
        ("W", 1, "up", days[4], days[4]),
        ("M", 1, "up", days[4], days[4]),
        ("W", 2, "low_close", days[3], days[3]),
        ("W", 2, "low_close", days[5], days[2]),
        ("M", 2, "low_close", days[5], days[1]),
    ] {
        let condition = json!({"kind": "custom_indicator", "period": period, "recentBars": recent, "indicatorId": "high", "output": {"from": "variable", "name": name}, "test": {"kind": "holds"}});
        let screen = Screen { id: "C3".into(), name: "휴일".into(), markets: vec![], exclude: vec![], conditions: vec![serde_json::from_value(condition).unwrap()], minute_bars: MinuteBarMode::Confirmed, or_with_previous: vec![] };
        let runnable = parse_screen(&screen).unwrap().bind(&sources).unwrap_or_else(|_| panic!("내 지표 묶기 실패")).unhurried();
        let (_dir, store, edition) = build_store_up_to(&stocks, &days[..=days.iter().position(|&d| d == cut).unwrap()], cut);
        let latest: Vec<KstDate> = latest_picks(&edition, &store, &runnable).into_values().map(|signals| signals[0].date.0).collect();
        assert_eq!(latest, [expected_signal], "{period} {name} {cut}");
        if name == "up" {
            let past: Vec<(KstDate, KstDate)> = history_of(&edition, &runnable, days[0], cut).into_iter().map(|row| (row.day.0, row.signals[0].date.0)).collect();
            assert_eq!(past, [(cut, expected_signal)], "{period} {name} {cut}");
        }
    }
}
