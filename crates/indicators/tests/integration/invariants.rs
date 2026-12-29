use indicators::{BarInput, Columns, Engine, Folded, Input, LineId, MaMethod, Memory, Output, PreviewScratch, Spec, StepValues, Tail, ValidSpec, compute};
use proptest::prelude::*;

struct Bars {
    t: Vec<i64>,
    open: Vec<f64>,
    high: Vec<f64>,
    low: Vec<f64>,
    close: Vec<f64>,
    volume: Vec<f64>,
    traded_value: Vec<f64>,
}

impl Bars {
    fn from(bars: &[BarInput]) -> Self {
        let col = |f: fn(&BarInput) -> f64| bars.iter().map(f).collect();
        Bars {
            t: bars.iter().map(|b| b.t).collect(),
            open: col(|b| b.open),
            high: col(|b| b.high),
            low: col(|b| b.low),
            close: col(|b| b.close),
            volume: col(|b| b.volume),
            traded_value: col(|b| b.traded_value),
        }
    }

    fn columns(&self) -> Columns<'_> {
        Columns::new(&self.t, &self.open, &self.high, &self.low, &self.close, &self.volume)
            .and_then(|columns| columns.with_traded_value(&self.traded_value))
            .unwrap()
    }
}

fn valid(spec: Spec) -> ValidSpec {
    ValidSpec::new(spec).unwrap()
}

fn compute_bars(spec: &ValidSpec, bars: &[BarInput]) -> Output {
    compute(spec, &Bars::from(bars).columns())
}

fn bits(values: &[f64]) -> Vec<u64> {
    values.iter().map(|v| v.to_bits()).collect()
}

fn assert_same_output(a: &Output, b: &Output) {
    assert_eq!(a.lines.len(), b.lines.len());
    for (x, y) in a.lines.iter().zip(&b.lines) {
        assert_eq!((x.id, x.shift), (y.id, y.shift));
        assert_eq!(bits(&x.values), bits(&y.values), "{:?}", x.id);
    }
}

fn at_index(output: &Output, i: usize) -> Vec<(LineId, u64)> {
    output.lines.iter().map(|l| (l.id, l.values[i].to_bits())).collect()
}

fn last_of(output: &Output) -> Vec<(LineId, u64)> {
    output.lines.iter().map(|l| (l.id, l.values.last().unwrap().to_bits())).collect()
}

fn tail_bits(tail: &Tail) -> Vec<(LineId, u64)> {
    tail.values.iter().map(|(id, v)| (*id, v.to_bits())).collect()
}

fn step_bits(step: &StepValues) -> Vec<(LineId, u64)> {
    step.iter().map(|(id, v)| (id, v.to_bits())).collect()
}

fn period() -> impl Strategy<Value = u16> {
    1u16..30
}

fn spec() -> impl Strategy<Value = ValidSpec> {
    prop_oneof![
        (prop_oneof![Just(MaMethod::Sma), Just(MaMethod::Ema)], period()).prop_map(|(method, period)| Spec::Ma { method, period }),
        (period(), 0.5f64..3.0).prop_map(|(period, k)| Spec::Bollinger { period, k }),
        (period(), period(), period(), period())
            .prop_map(|(conversion, base, span_b, displacement)| Spec::Ichimoku { conversion, base, span_b, displacement }),
        proptest::option::of(period()).prop_map(|ma_period| Spec::Volume { ma_period }),
        proptest::option::of(period()).prop_map(|ma_period| Spec::TradedValue { ma_period }),
        (period(), proptest::option::of(period())).prop_map(|(period, signal)| Spec::Rsi { period, signal }),
        (period(), 1u16..20, period()).prop_map(|(fast, gap, signal)| Spec::Macd { fast, slow: fast + gap, signal }),
        (period(), period(), period()).prop_map(|(k, d, smooth)| Spec::StochSlow { k, d, smooth }),
    ]
    .prop_map(|spec| ValidSpec::new(spec).unwrap())
}

type Row = (f64, f64, f64, f64, f64, f64);

fn traded_value() -> impl Strategy<Value = f64> {
    prop_oneof![4 => (0u32..1_000_000).prop_map(f64::from), 1 => Just(f64::NAN)]
}

fn bar() -> impl Strategy<Value = Row> {
    (1_000u32..1_100, 1_000u32..1_100, 0u32..30, 0u32..30, 0u32..1_000_000, traded_value()).prop_map(|(o, c, up, down, v, traded)| {
        let (o, c) = (f64::from(o), f64::from(c));
        (o, o.max(c) + f64::from(up), o.min(c) - f64::from(down), c, f64::from(v), traded)
    })
}

fn bars(max: usize) -> impl Strategy<Value = Vec<BarInput>> {
    proptest::collection::vec(bar(), 1..max).prop_map(|rows| {
        rows.into_iter()
            .enumerate()
            .map(|(i, (open, high, low, close, volume, traded_value))| BarInput { t: 60 * i as i64, open, high, low, close, volume, traded_value })
            .collect()
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(400))]

    #[test]
    fn pushing_confirmed_bars_equals_computing_all(spec in spec(), bars in bars(120), split in 0usize..120) {
        let split = split.min(bars.len());
        let head = Bars::from(&bars[..split]);
        let mut engine = Engine::new(&spec, &head.columns());
        for n in split..bars.len() {
            let tail = engine.push_confirmed(&bars[n]).unwrap();
            prop_assert_eq!(tail_bits(&tail), last_of(&compute_bars(&spec, &bars[..=n])));
        }
        assert_same_output(engine.output(), &compute_bars(&spec, &bars));
    }

    #[test]
    fn preview_equals_computing_with_the_current_bar_and_changes_nothing(spec in spec(), bars in bars(120)) {
        let (current, confirmed) = bars.split_last().unwrap();
        let engine = Engine::new(&spec, &Bars::from(confirmed).columns());
        let before = engine.output().clone();
        let preview = engine.preview(current).unwrap();
        prop_assert_eq!(tail_bits(&preview), last_of(&compute_bars(&spec, &bars)));
        assert_same_output(engine.output(), &before);
    }

    #[test]
    fn warmup_is_the_first_bar_where_every_line_has_a_value(spec in spec(), bars in bars(200)) {
        let bars: Vec<BarInput> = bars.into_iter().map(|bar| BarInput { traded_value: bar.volume, ..bar }).collect();
        let output = compute_bars(&spec, &bars);
        let all_defined = |i: usize| output.lines.iter().all(|l| l.values[i].is_finite());
        let first = (0..bars.len()).find(|&i| all_defined(i));
        let warmup = spec.warmup();
        if warmup <= bars.len() {
            prop_assert_eq!(first, Some(warmup - 1));
            prop_assert!((warmup - 1..bars.len()).all(all_defined));
        } else {
            prop_assert_eq!(first, None);
        }
    }

    #[test]
    fn a_value_of_bounded_memory_comes_out_the_same_from_only_its_last_bars(spec in spec(), bars in bars(200), from in 0usize..200) {
        let from = from.min(bars.len() - 1);
        let whole = compute_bars(&spec, &bars);
        let tail = compute_bars(&spec, &bars[from..]);
        if let Memory::LastBars(n) = spec.memory() {
            for (all, part) in whole.lines.iter().zip(&tail.lines) {
                for i in from + n - 1..bars.len() {
                    prop_assert_eq!(all.values[i].to_bits(), part.values[i - from].to_bits(), "{:?} {}번째 봉", all.id, i);
                }
            }
        }
    }

    #[test]
    fn inputs_a_spec_does_not_read_change_no_value(spec in spec(), bars in bars(120), others in proptest::collection::vec(bar(), 120)) {
        let read = spec.inputs();
        let unread_replaced: Vec<BarInput> = bars
            .iter()
            .zip(&others)
            .map(|(bar, &(open, high, low, close, volume, traded_value))| {
                let keep = |input: Input, own: f64, other: f64| if read.contains(&input) { own } else { other };
                BarInput {
                    t: bar.t,
                    open: keep(Input::Open, bar.open, open),
                    high: keep(Input::High, bar.high, high),
                    low: keep(Input::Low, bar.low, low),
                    close: keep(Input::Close, bar.close, close),
                    volume: keep(Input::Volume, bar.volume, volume),
                    traded_value: keep(Input::TradedValue, bar.traded_value, traded_value),
                }
            })
            .collect();
        assert_same_output(&compute_bars(&spec, &bars), &compute_bars(&spec, &unread_replaced));
    }

    #[test]
    fn line_shifts_come_from_the_spec(spec in spec(), bars in bars(10)) {
        let output = compute_bars(&spec, &bars);
        let ids: Vec<LineId> = output.lines.iter().map(|l| l.id).collect();
        prop_assert_eq!(ids, spec.lines());
        for line in &output.lines {
            prop_assert_eq!(Some(line.shift), spec.shift_of(line.id));
            prop_assert_eq!(line.values.len(), bars.len());
        }
    }

    #[test]
    fn folded_confirmed_bars_and_last_ring_match_compute_bitwise(
        spec in spec(),
        bars in bars(120),
        split in 0usize..120,
        keep in 0usize..40,
    ) {
        let split = split.min(bars.len());
        let whole = compute_bars(&spec, &bars);
        let head = Bars::from(&bars[..split]);
        let mut folded = Folded::from_columns(&spec, &head.columns(), keep);
        prop_assert_eq!(folded.len(), split);
        prop_assert_eq!(folded.keep(), keep);
        prop_assert_eq!(folded.last_len(), split.min(keep));
        prop_assert_eq!(folded.last_t(), split.checked_sub(1).map(|i| bars[i].t));
        for bars_ago in 0..folded.last_len() {
            let expected = at_index(&whole, split - 1 - bars_ago);
            let step = folded.last(bars_ago).unwrap();
            prop_assert_eq!(step_bits(&step), expected.clone());
            for &(id, bits) in &expected {
                prop_assert_eq!(folded.last_value(id, bars_ago).unwrap().to_bits(), bits);
            }
        }
        prop_assert!(folded.last(folded.last_len()).is_none());
        for (n, bar) in bars.iter().enumerate().skip(split) {
            let tail = folded.push_confirmed(bar).unwrap();
            prop_assert_eq!(tail_bits(&tail), at_index(&whole, n));
            prop_assert_eq!(folded.len(), n + 1);
            prop_assert_eq!(folded.last_t(), Some(bar.t));
            prop_assert_eq!(folded.last_len(), (n + 1).min(keep));
            if let Some(latest) = folded.last(0) {
                prop_assert_eq!(step_bits(&latest), at_index(&whole, n));
            }
            if let Some(oldest_ago) = folded.last_len().checked_sub(1) {
                prop_assert_eq!(step_bits(&folded.last(oldest_ago).unwrap()), at_index(&whole, n - oldest_ago));
            }
        }
    }

    #[test]
    fn folded_preview_matches_compute_bitwise_and_preserves_state(
        spec in spec(),
        bars in bars(120),
        keep in 0usize..40,
        alt in bar(),
    ) {
        let (current, confirmed) = bars.split_last().unwrap();
        let alt_current = BarInput { t: current.t, open: alt.0, high: alt.1, low: alt.2, close: alt.3, volume: alt.4, traded_value: alt.5 };
        let folded = Folded::from_columns(&spec, &Bars::from(confirmed).columns(), keep);
        let expected_current = last_of(&compute_bars(&spec, &bars));
        let mut alt_bars = confirmed.to_vec();
        alt_bars.push(alt_current);
        let expected_alt = last_of(&compute_bars(&spec, &alt_bars));

        let mut scratch = PreviewScratch::default();
        let first = folded.preview(current).unwrap();
        let first_values = folded.preview_values(current).unwrap();
        let first_scratch = folded.preview_values_with(current, &mut scratch).unwrap();
        prop_assert_eq!(tail_bits(&first), expected_current.clone());
        prop_assert_eq!(step_bits(&first_values), expected_current.clone());
        prop_assert_eq!(step_bits(&first_scratch), expected_current.clone());

        let second = folded.preview(&alt_current).unwrap();
        let second_scratch = folded.preview_values_with(&alt_current, &mut scratch).unwrap();
        prop_assert_eq!(tail_bits(&second), expected_alt.clone());
        prop_assert_eq!(step_bits(&second_scratch), expected_alt);

        let repeated = folded.preview(current).unwrap();
        prop_assert_eq!(tail_bits(&repeated), expected_current);

        prop_assert_eq!(folded.len(), confirmed.len());
        if !confirmed.is_empty() {
            let confirmed_output = compute_bars(&spec, confirmed);
            for bars_ago in 0..folded.last_len() {
                let idx = confirmed.len() - 1 - bars_ago;
                prop_assert_eq!(step_bits(&folded.last(bars_ago).unwrap()), at_index(&confirmed_output, idx));
            }
        }
    }

    #[test]
    fn folded_new_pushed_bar_by_bar_matches_from_columns_bitwise(
        spec in spec(),
        bars in bars(120),
        keep in 0usize..40,
    ) {
        let (current, confirmed) = bars.split_last().unwrap();
        let by_columns = Folded::from_columns(&spec, &Bars::from(confirmed).columns(), keep);
        let mut by_step = Folded::new(&spec, keep);
        for bar in confirmed {
            by_step.push_confirmed_values(bar).unwrap();
        }
        prop_assert_eq!(by_step.len(), by_columns.len());
        prop_assert_eq!(by_step.last_t(), by_columns.last_t());
        prop_assert_eq!(by_step.last_len(), by_columns.last_len());
        for bars_ago in 0..by_step.last_len() {
            prop_assert_eq!(step_bits(&by_step.last(bars_ago).unwrap()), step_bits(&by_columns.last(bars_ago).unwrap()));
        }
        prop_assert_eq!(
            step_bits(&by_step.preview_values(current).unwrap()),
            step_bits(&by_columns.preview_values(current).unwrap()),
        );
    }
}

#[test]
fn flat_prices_sit_in_the_middle_of_rsi_and_stochastic() {
    let flat: Vec<BarInput> =
        (0..40).map(|i| BarInput { t: i, open: 100.0, high: 100.0, low: 100.0, close: 100.0, volume: 1.0, traded_value: 1.0 }).collect();
    let rsi = compute_bars(&valid(Spec::Rsi { period: 14, signal: None }), &flat);
    assert_eq!(rsi.lines[0].values[39], 50.0);
    let stoch = compute_bars(&valid(Spec::StochSlow { k: 5, d: 3, smooth: 3 }), &flat);
    assert_eq!((stoch.lines[0].values[39], stoch.lines[1].values[39]), (50.0, 50.0));
}

#[test]
fn columns_reject_ragged_or_unordered_input() {
    let x = [1.0, 2.0];
    assert!(Columns::new(&[1, 2], &x, &x, &x, &x, &[1.0]).is_err());
    assert!(Columns::new(&[2, 2], &x, &x, &x, &x, &x).is_err());
    assert!(Columns::new(&[1, 2], &x, &x, &x, &x, &x).is_ok());
}

#[test]
fn columns_reject_missing_or_infinite_prices_and_volume() {
    let x = [1.0, 2.0];
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let y = [1.0, bad];
        assert!(Columns::new(&[1, 2], &y, &x, &x, &x, &x).is_err(), "open {bad}");
        assert!(Columns::new(&[1, 2], &x, &y, &x, &x, &x).is_err(), "high {bad}");
        assert!(Columns::new(&[1, 2], &x, &x, &y, &x, &x).is_err(), "low {bad}");
        assert!(Columns::new(&[1, 2], &x, &x, &x, &y, &x).is_err(), "close {bad}");
        assert!(Columns::new(&[1, 2], &x, &x, &x, &x, &y).is_err(), "volume {bad}");
    }
}

#[test]
fn traded_value_may_be_missing_but_never_infinite() {
    let x = [1.0, 2.0];
    let columns = || Columns::new(&[1, 2], &x, &x, &x, &x, &x).unwrap();
    assert!(columns().with_traded_value(&[f64::NAN, 2.0]).is_ok());
    assert!(columns().with_traded_value(&[1.0]).is_err());
    for bad in [f64::INFINITY, f64::NEG_INFINITY] {
        assert!(columns().with_traded_value(&[1.0, bad]).is_err(), "{bad}");
    }
}

#[test]
fn a_bar_without_traded_value_is_blank_and_the_average_uses_the_bars_that_have_one() {
    let bars: Vec<BarInput> = [10.0, f64::NAN, 30.0, 50.0]
        .into_iter()
        .enumerate()
        .map(|(i, traded_value)| BarInput { t: 60 * i as i64, open: 1.0, high: 1.0, low: 1.0, close: 1.0, volume: 1.0, traded_value })
        .collect();
    let output = compute_bars(&valid(Spec::TradedValue { ma_period: Some(2) }), &bars);
    let [value, average] = [&output.lines[0], &output.lines[1]].map(|line| (line.id, line.values.clone()));
    assert_eq!((value.0, average.0), (LineId::TradedValue, LineId::Ma));
    assert!(value.1[1].is_nan() && average.1[1].is_nan());
    assert_eq!(value.1[2..], [30.0, 50.0]);
    assert_eq!(average.1[2..], [20.0, 40.0]);
}

#[test]
fn columns_without_a_traded_value_column_draw_nothing() {
    let x = [1.0, 2.0];
    let columns = Columns::new(&[1, 2], &x, &x, &x, &x, &x).unwrap();
    let output = compute(&valid(Spec::TradedValue { ma_period: Some(1) }), &columns);
    assert!(output.lines.iter().all(|line| line.values.iter().all(|v| v.is_nan())));
}

#[test]
fn invalid_specs_never_become_valid() {
    for (spec, field) in [
        (Spec::Bollinger { period: 2, k: -2.0 }, "k"),
        (Spec::Macd { fast: 3, slow: 2, signal: 1 }, "slow"),
        (Spec::Ichimoku { conversion: 1, base: 1, span_b: 1, displacement: 0 }, "displacement"),
        (Spec::Ma { method: MaMethod::Ema, period: 0 }, "period"),
        (Spec::Rsi { period: 14, signal: Some(0) }, "signal"),
        (Spec::StochSlow { k: 5, d: 0, smooth: 3 }, "d"),
        (Spec::Volume { ma_period: Some(0) }, "maPeriod"),
        (Spec::TradedValue { ma_period: Some(0) }, "maPeriod"),
    ] {
        let errors = ValidSpec::new(spec.clone()).unwrap_err();
        assert_eq!(errors.iter().map(|e| e.field.as_str()).collect::<Vec<_>>(), [field], "{spec:?}");
    }
}

#[test]
fn pushing_or_previewing_a_bad_next_bar_is_rejected_like_the_full_input() {
    let first = BarInput { t: 60, open: 10.0, high: 10.0, low: 10.0, close: 10.0, volume: 10.0, traded_value: 10.0 };
    let next = BarInput { t: 120, open: 30.0, high: 30.0, low: 30.0, close: 30.0, volume: 30.0, traded_value: 30.0 };
    let spec = valid(Spec::Ma { method: MaMethod::Sma, period: 2 });
    for bad in [
        BarInput { t: 60, ..next },
        BarInput { t: 59, ..next },
        BarInput { close: f64::NAN, ..next },
        BarInput { volume: f64::INFINITY, ..next },
        BarInput { traded_value: f64::INFINITY, ..next },
    ] {
        let full = Bars::from(&[first, bad]);
        let full_error = Columns::new(&full.t, &full.open, &full.high, &full.low, &full.close, &full.volume)
            .and_then(|columns| columns.with_traded_value(&full.traded_value))
            .unwrap_err();
        let mut engine = Engine::new(&spec, &Bars::from(&[first]).columns());
        assert_eq!(engine.preview(&bad).unwrap_err(), full_error, "{bad:?}");
        assert_eq!(engine.push_confirmed(&bad).unwrap_err(), full_error, "{bad:?}");
        assert_eq!(engine.output().lines[0].values.len(), 1, "{bad:?}");
        assert_eq!(tail_bits(&engine.push_confirmed(&next).unwrap()), [(LineId::Ma, 20f64.to_bits())]);
    }
}

#[test]
fn previewing_the_same_next_bar_again_is_allowed() {
    let bars: Vec<BarInput> =
        (0..3).map(|i| BarInput { t: 60 * i, open: 1.0, high: 2.0, low: 0.5, close: 1.5, volume: 3.0, traded_value: 3.0 }).collect();
    let engine = Engine::new(&valid(Spec::Ma { method: MaMethod::Sma, period: 2 }), &Bars::from(&bars[..2]).columns());
    let first = engine.preview(&bars[2]).unwrap();
    let changed = engine.preview(&BarInput { close: 2.5, ..bars[2] }).unwrap();
    assert_eq!(tail_bits(&engine.preview(&bars[2]).unwrap()), tail_bits(&first));
    assert_ne!(tail_bits(&changed), tail_bits(&first));
}

#[test]
fn folded_rejects_bad_next_bars_and_releases_ema_seed_memory() {
    let first = BarInput { t: 60, open: 10.0, high: 10.0, low: 10.0, close: 10.0, volume: 10.0, traded_value: 10.0 };
    let next = BarInput { t: 120, open: 30.0, high: 30.0, low: 30.0, close: 30.0, volume: 30.0, traded_value: 30.0 };
    let spec = valid(Spec::Ma { method: MaMethod::Sma, period: 2 });
    for bad in [
        BarInput { t: 60, ..next },
        BarInput { t: 59, ..next },
        BarInput { close: f64::NAN, ..next },
        BarInput { volume: f64::INFINITY, ..next },
        BarInput { traded_value: f64::INFINITY, ..next },
    ] {
        let full = Bars::from(&[first, bad]);
        let full_error = Columns::new(&full.t, &full.open, &full.high, &full.low, &full.close, &full.volume)
            .and_then(|columns| columns.with_traded_value(&full.traded_value))
            .unwrap_err();
        let mut folded = Folded::from_columns(&spec, &Bars::from(&[first]).columns(), 2);
        assert_eq!(folded.preview(&bad).unwrap_err(), full_error, "{bad:?}");
        assert_eq!(folded.push_confirmed(&bad).unwrap_err(), full_error, "{bad:?}");
        assert_eq!(folded.len(), 1, "{bad:?}");
        assert_eq!(tail_bits(&folded.push_confirmed(&next).unwrap()), [(LineId::Ma, 20f64.to_bits())]);
    }

    let ema_spec = valid(Spec::Ma { method: MaMethod::Ema, period: 100 });
    let mut ema = Folded::new(&ema_spec, 1);
    let before = ema.bytes();
    for i in 0..100 {
        ema.push_confirmed(&BarInput { t: i, open: 10.0, high: 10.0, low: 10.0, close: 10.0, volume: 1.0, traded_value: 1.0 }).unwrap();
    }
    assert!(ema.bytes() < before);
}
