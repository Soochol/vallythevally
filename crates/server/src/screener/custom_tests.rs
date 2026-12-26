use std::collections::BTreeMap;
use std::sync::Arc;

use domain::{Ohlcv, Volume, Weekday};
use script::screening::{Comparison, Judge, Operand, Output, OutputKind, Rule, Test};
use script::stream::{Bar as TraceBar, IndicatorTrace};

use super::*;
use crate::api::{Market, MinuteBarMode, MinuteSession, ScreenerMinuteBasis};
use crate::kiwoom::wire::{MillionWon, ScreenerListing};
use crate::screener::minute::{ClosedPeriodEdition, ClosedStockBars};
use crate::screener::store::{DayBar, Write};
use crate::shared_data::{MinuteBar, MinuteBook, MinuteInstrument, MinuteVenue};

const SOURCE: &str = "typical = (high + low + close) / 3\nfast = ema(typical, 3)\nunit = value / volume\nsignal = cross_up(close, fast) or (unit > fast and cum_day(volume) > 5000)\n";

#[derive(Debug, Clone, Copy)]
struct Raw {
    t: i64,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
    value: f64,
}

fn wave(seed: usize, at: usize) -> (u64, u64, u64, u64, u64) {
    let swing = |n: usize| ((n * 7919 + seed * 104_729 + n * n * 31) % 401) as u64;
    let open = 10_000 + swing(at);
    let close = 10_000 + swing(at + 1);
    let high = open.max(close) + swing(at + 2) % 90;
    let low = open.min(close) - swing(at + 3) % 90;
    let volume = 100 + swing(at + 4) * 23;
    (open, high, low, close, volume)
}

fn weekdays(from: KstDate, count: usize) -> Vec<KstDate> {
    std::iter::successors(Some(from), |day| Some(day.add_days(1))).filter(|day| !matches!(day.weekday(), Weekday::Sat | Weekday::Sun)).take(count).collect()
}

fn trace_column(bars: &[Raw]) -> Vec<bool> {
    let indicator = script::compile_indicator(SOURCE).unwrap();
    let step = indicator.steps.iter().position(|step| step.name.as_deref() == Some("signal")).unwrap();
    let inputs = bars.iter().map(|bar| TraceBar { t: bar.t as f64, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume, value: bar.value, materials: Default::default() });
    let trace = IndicatorTrace::new(indicator, &[], inputs).unwrap();
    trace.column(step).unwrap().iter().map(|&v| v == 1.0).collect()
}

fn judge() -> Judge {
    let indicator = script::compile_indicator(SOURCE).unwrap();
    let rule = Rule { output: Output { from: OutputKind::Variable, name: "signal".into() }, test: Test::Holds };
    Judge::new(&indicator, &rule, &BTreeMap::new()).unwrap()
}

fn codes() -> Vec<StockCode> {
    (0..3).map(|i| StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap()).collect()
}

fn store_with(days: &[KstDate]) -> (tempfile::TempDir, Edition) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open_with_threads(&dir.path().join("screener.duckdb"), 1).unwrap();
    let listing: Vec<ScreenerListing> = codes()
        .into_iter()
        .map(|code| ScreenerListing { code, name: code.as_str().to_owned(), listed_on: days.first().copied(), excludable_as: vec![], market: Market::Kospi, listed_shares: NonZeroU64::new(1_000_000) })
        .collect();
    store.replace_listing(&listing).unwrap();
    store.extend_calendar(days).unwrap();
    let writes: Vec<Write> = codes()
        .into_iter()
        .enumerate()
        .map(|(seed, code)| Write::Replace { code, bars: days.iter().enumerate().map(|(at, &day)| day_bar(seed, at, day)).collect() })
        .collect();
    store.write(&writes).unwrap();
    store.set_last_day(*days.last().unwrap()).unwrap();
    let edition = Edition::load(&store).unwrap();
    (dir, edition)
}

fn halted(seed: usize, at: usize) -> bool {
    (at + seed * 5) % 17 == 4
}

fn day_values(seed: usize, at: usize) -> Bar {
    let (open, high, low, close, volume) = wave(seed, at);
    let volume = if halted(seed, at) { 0 } else { volume };
    Bar { open: open * 100, high: high * 100, low: low * 100, close: close * 100, volume, traded: volume * close / 1_000_000 }
}

fn day_bar(seed: usize, at: usize, day: KstDate) -> DayBar {
    let bar = day_values(seed, at);
    let price = |centi| Price::from_centi(centi).unwrap();
    DayBar { day, ohlcv: Ohlcv::try_new(price(bar.open), price(bar.high), price(bar.low), price(bar.close), Volume(bar.volume)).unwrap(), traded: MillionWon(bar.traded) }
}

fn grouped(period: Period, days: &[(KstDate, Bar)]) -> Vec<(KstDate, Raw)> {
    let mut out: Vec<(KstDate, Raw)> = Vec::new();
    for &(day, bar) in days.iter().filter(|(_, bar)| bar.volume > 0) {
        let start = period.bucket(midnight(day)).start().kst_date();
        let one = Raw { t: midnight(day).unix(), open: bar.open as f64 / 100.0, high: bar.high as f64 / 100.0, low: bar.low as f64 / 100.0, close: bar.close as f64 / 100.0, volume: bar.volume as f64, value: bar.traded as f64 * 1e6 };
        match out.last_mut() {
            Some((held, joined)) if *held == start => {
                joined.high = joined.high.max(one.high);
                joined.low = joined.low.min(one.low);
                joined.close = one.close;
                joined.volume += one.volume;
                joined.value += one.value;
            }
            _ => out.push((start, one)),
        }
    }
    out
}

fn traded_stock<'e>(edition: &'e Edition, stored: usize, today: Option<Bar>) -> Stock<'e> {
    let held = &edition.stocks[stored];
    Stock {
        stored,
        code: held.code,
        name: &held.name,
        excludable_as: held.excludable_as,
        listed_on: held.listed_on,
        listed_shares: held.listed_shares,
        complete: held.complete,
        first_stored_day: held.first_day,
        on_last_day: held.on_last_day,
        refetch: held.refetch,
        today,
    }
}

#[test]
fn calendar_judgment_equals_the_chart_engine_on_every_bar_with_todays_bar_in_progress() {
    let all = weekdays(KstDate::new(2026, 1, 5).unwrap(), 90);
    let judge = judge();
    let mut seen = [0usize; 2];
    for stored_count in [71, 75, 83, 87] {
        let (stored_days, today) = (&all[..stored_count], all[stored_count]);
        let (_dir, edition) = store_with(stored_days);
        let calendars = Calendars::for_edition(&edition, Some(today));
        for (seed, code) in codes().into_iter().enumerate() {
            let stored = edition.stocks.iter().position(|s| s.code == code).unwrap();
            let today_bar = day_values(seed + 1, stored_count);
            let today_bar = Bar { volume: today_bar.volume.max(100), ..today_bar };
            let mut raw: Vec<(KstDate, Bar)> = stored_days.iter().enumerate().map(|(at, &day)| (day, day_values(seed, at))).collect();
            raw.push((today, today_bar));
            let stock = traded_stock(&edition, stored, Some(today_bar));
            for period in CalendarPeriod::ALL {
                let cells = calendars.of(period);
                let series = calendar_series(&edition, period, cells, &cell_days(cells), true, &stock);
                let domain_period = match period {
                    CalendarPeriod::Day => Period::Day,
                    CalendarPeriod::Week => Period::Week,
                    CalendarPeriod::Month => Period::Month,
                };
                let expected = grouped(domain_period, &raw);
                let starts: Vec<KstDate> = series.cells().iter().map(|&cell| cells.start_day(cell)).collect();
                assert_eq!(starts, expected.iter().map(|(start, _)| *start).collect::<Vec<_>>(), "{period:?} {stored_count} {seed}");
                let bars: Vec<Raw> = expected.into_iter().map(|(_, bar)| bar).collect();
                let wanted = trace_column(&bars);
                assert_eq!(judge.column(series.bars()), wanted, "{period:?} {stored_count} {seed}");
                seen[0] += wanted.iter().filter(|&&held| !held).count();
                seen[1] += wanted.iter().filter(|&&held| held).count();
            }
        }
    }
    assert!(seen[0] > 100 && seen[1] > 100, "{seen:?}");
}

struct MinuteRaw {
    closed: Vec<Raw>,
    live: Vec<(u16, Raw)>,
}

fn closed_bars(seed: usize, period: MinutePeriod, previous: KstDate) -> Vec<Raw> {
    let midnight = today_midnight_unix(previous);
    (0..40)
        .map(|at| {
            let (open, high, low, close, volume) = wave(seed + period.index() * 11, at);
            let minute = 540 + at as i64 * i64::from(period.step()).min(9);
            Raw { t: midnight + minute * 60, open: open as f64, high: high as f64, low: low as f64, close: close as f64, volume: volume as f64, value: (volume * close) as f64 }
        })
        .collect()
}

fn live_minutes(seed: usize) -> Vec<(u16, Raw)> {
    (540..=603u16)
        .filter(|minute| !(usize::from(*minute) + seed).is_multiple_of(13))
        .map(|minute| {
            let (open, high, low, close, volume) = wave(seed + 7, usize::from(minute));
            (minute, Raw { t: 0, open: open as f64, high: high as f64, low: low as f64, close: close as f64, volume: volume as f64, value: (volume * close) as f64 })
        })
        .collect()
}

fn minute_grouped(period: MinutePeriod, today: KstDate, now_minute: u16, mode: MinuteBarMode, raw: &MinuteRaw) -> Vec<Raw> {
    let midnight = today_midnight_unix(today);
    let step = period.step();
    let mut joined: Vec<(u16, Raw)> = Vec::new();
    for &(minute, one) in &raw.live {
        let start = 540 + (minute - 540) / step * step;
        match joined.last_mut() {
            Some((held, bar)) if *held == start => {
                bar.high = bar.high.max(one.high);
                bar.low = bar.low.min(one.low);
                bar.close = one.close;
                bar.volume += one.volume;
                bar.value += one.value;
            }
            _ => joined.push((start, Raw { t: midnight + i64::from(start) * 60, ..one })),
        }
    }
    let today_bars = joined.into_iter().filter(|(start, _)| mode == MinuteBarMode::Current || start + step <= now_minute).map(|(_, bar)| bar);
    raw.closed.iter().copied().chain(today_bars).collect()
}

#[test]
fn minute_judgment_equals_the_chart_engine_on_every_bar_in_every_period_and_mode() {
    let days = weekdays(KstDate::new(2026, 3, 2).unwrap(), 6);
    let (stored_days, today) = (&days[..5], days[5]);
    let previous = stored_days[4];
    let (_dir, edition) = store_with(stored_days);
    let book = MinuteBook::new();
    book.publish_krx_bars(
        today,
        codes().into_iter().enumerate().map(|(seed, code)| {
            let minutes: BTreeMap<u16, MinuteBar> = live_minutes(seed)
                .into_iter()
                .map(|(minute, bar)| {
                    let bar = MinuteBar {
                        symbol: code.as_str().to_owned(),
                        instrument: MinuteInstrument::Stock,
                        venue: Some(MinuteVenue::Krx),
                        minute,
                        open: bar.open,
                        high: bar.high,
                        low: bar.low,
                        close: bar.close,
                        volume: bar.volume as i64,
                        value: bar.value as i64,
                        trades: 5,
                        first_sec: u32::from(minute) * 60,
                        last_sec: u32::from(minute) * 60 + 40,
                    };
                    (minute, bar)
                })
                .collect();
            (code, minutes)
        }),
    );
    let closed: Vec<(MinutePeriod, Arc<ClosedPeriodEdition>)> = MinutePeriod::ALL
        .into_iter()
        .map(|period| {
            let stocks = codes().into_iter().enumerate().map(|(seed, code)| {
                let bars = closed_bars(seed, period, previous);
                let take = |get: fn(&Raw) -> f64| bars.iter().map(|bar| get(bar) as u32).collect::<Vec<u32>>();
                ClosedStockBars {
                    code,
                    bar_starts: bars.iter().map(|bar| bar.t).collect(),
                    open_won: take(|bar| bar.open),
                    high_won: take(|bar| bar.high),
                    low_won: take(|bar| bar.low),
                    close_won: take(|bar| bar.close),
                    volume: bars.iter().map(|bar| bar.volume as u64).collect(),
                    value_won: bars.iter().map(|bar| bar.value as u64).collect(),
                }
            });
            (period, Arc::new(ClosedPeriodEdition::from_stocks(period, Some(previous), stocks)))
        })
        .collect();
    let now = KstTime::from_kst_civil(today, TimeOfDay::hms(10, 4, 30).unwrap());
    let judge = judge();
    let mut seen = [0usize; 2];
    for mode in [MinuteBarMode::Confirmed, MinuteBarMode::Current] {
        let ctx = MinuteContext {
            session: MinuteSession::Open,
            mode,
            now,
            today,
            live: book.krx_snapshot(),
            closed: closed.clone(),
            requires_quotes: false,
            quote_live: None,
            closed_quotes: Vec::new(),
            basis: ScreenerMinuteBasis { session: MinuteSession::Open, periods: vec![], quote_watermark: None },
        };
        for (seed, code) in codes().into_iter().enumerate() {
            let stored = edition.stocks.iter().position(|s| s.code == code).unwrap();
            let stock = traded_stock(&edition, stored, None);
            for period in MinutePeriod::ALL {
                let raw = MinuteRaw { closed: closed_bars(seed, period, previous), live: live_minutes(seed) };
                let bars = minute_grouped(period, today, 604, mode, &raw);
                let series = minute_series(&edition, &ctx, period, &stock);
                assert_eq!(series.cells(), bars.iter().map(|bar| bar.t).collect::<Vec<_>>(), "{period:?} {mode:?} {seed}");
                let wanted = trace_column(&bars);
                assert_eq!(judge.column(series.bars()), wanted, "{period:?} {mode:?} {seed}");
                seen[0] += wanted.iter().filter(|&&held| !held).count();
                seen[1] += wanted.iter().filter(|&&held| held).count();
            }
        }
    }
    assert!(seen[0] > 100 && seen[1] > 100, "{seen:?}");
}

#[test]
fn a_comparison_with_a_number_holds_exactly_where_the_traced_line_is_above_it() {
    let bars: Vec<Raw> = (0..30)
        .map(|at| {
            let (open, high, low, close, volume) = wave(1, at);
            Raw { t: 1_767_225_600 + at as i64 * 86_400, open: open as f64, high: high as f64, low: low as f64, close: close as f64, volume: volume as f64, value: (volume * close) as f64 }
        })
        .collect();
    let indicator = script::compile_indicator(SOURCE).unwrap();
    let step = indicator.steps.iter().position(|step| step.name.as_deref() == Some("fast")).unwrap();
    let inputs = bars.iter().map(|bar| TraceBar { t: bar.t as f64, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume, value: bar.value, materials: Default::default() });
    let fast = IndicatorTrace::new(indicator, &[], inputs).unwrap().column(step).unwrap().to_vec();
    let rule = Rule { output: Output { from: OutputKind::Variable, name: "fast".into() }, test: Test::Compare { op: Comparison::Above, against: Operand::Value(10_200.0) } };
    let judge = Judge::new(&script::compile_indicator(SOURCE).unwrap(), &rule, &BTreeMap::new()).unwrap();
    let column = |of: fn(&Raw) -> f64| bars.iter().map(of).collect::<Vec<f64>>();
    let (open, high, low, close, volume, value) = (column(|b| b.open), column(|b| b.high), column(|b| b.low), column(|b| b.close), column(|b| b.volume), column(|b| b.value));
    let wanted: Vec<bool> = fast.iter().map(|&v| v > 10_200.0).collect();
    assert!(wanted.contains(&true) && wanted.contains(&false));
    assert_eq!(judge.column(script::exec::Bars::new(&open, &high, &low, &close, &volume, &value).unwrap()), wanted);
}
