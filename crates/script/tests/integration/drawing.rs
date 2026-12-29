use script::builtins::SeriesField;
use script::indicator::{MarkAt, Place, Scale, Tone, View};
use script::stream::{Bar, IndicatorRun, Materials};
use script::summary::summarize_indicator;

use crate::support::bars::{Synthetic, assert_exact, drawn, drawn_lines, flat_bar, series};
use crate::support::{compiled, render};

const NAN: f64 = f64::NAN;

fn closes(values: &[f64]) -> Vec<Bar> {
    values.iter().enumerate().map(|(i, &v)| flat_bar(60.0 * i as f64, v, 1.0)).collect()
}

fn refused(source: &str) -> String {
    match script::compile_indicator(source) {
        Ok(_) => panic!("오류가 나야 하는데 통과했습니다:\n{source}"),
        Err(errors) => render(&errors),
    }
}

#[test]
fn the_result_columns_are_plot_values_then_colors_then_marks_then_fill_bounds() {
    let source = "fill(close + 1, close - 1, \"띠\")\nmark(close > 11, \"돌파\", at=\"above\")\nplot(close, \"a\", color=close > 10)\nplot(close * 2, \"b\")\nplot(close * 3, \"c\", color=close < 10)\nmark(close < 11, \"아래\")\n";
    let lines = drawn_lines(source, closes(&[9.0, 12.0]));
    let expected: [[f64; 2]; 9] = [[9.0, 12.0], [18.0, 24.0], [27.0, 36.0], [0.0, 1.0], [1.0, 0.0], [0.0, 1.0], [1.0, 0.0], [10.0, 13.0], [8.0, 11.0]];
    assert_eq!(lines.len(), expected.len());
    for (line, want) in lines.iter().zip(&expected) {
        assert_exact("column", line, want);
    }
    let indicator = drawn(source);
    assert_eq!(indicator.marks.iter().map(|m| (m.label.as_str(), m.at)).collect::<Vec<_>>(), [("돌파", MarkAt::Above), ("아래", MarkAt::Below)]);
    assert_eq!(indicator.plots.iter().map(|p| p.color.is_some()).collect::<Vec<_>>(), [true, false, true]);
}

#[test]
fn a_condition_on_missing_values_is_false_and_a_missing_fill_bound_stays_missing() {
    let lines = drawn_lines("mark(sma(close, 2) > 0, \"m\")\nfill(sma(close, 2), close, \"f\")\n", closes(&[9.0, 11.0]));
    assert_exact("mark", &lines[0], &[0.0, 1.0]);
    assert_exact("fill", &lines[1], &[NAN, 10.0]);
}

#[test]
fn an_indicator_may_be_only_marks_or_only_a_fill() {
    assert_eq!(drawn("mark(close > open, \"양봉\")\n").layout().place, Place::Price);
    let band = drawn("fill(bb_upper(close), bb_lower(close), \"밴드\")\n").layout();
    assert_eq!((band.place, band.fills), (Place::Price, vec![Scale::Price]));
    let oscillator = drawn("fill(rsi(close), 50, \"r\")\n").layout();
    assert_eq!((oscillator.place, oscillator.fills), (Place::Own, vec![Scale::Other]));
    assert_eq!(drawn("plot(rsi(close), \"r\")\nmark(close > 0, \"m\")\n").layout().place, Place::Own);
    assert_eq!(drawn("plot(close, \"c\")\nfill(70, 30, \"f\")\n").layout().fills, [Scale::Price]);
    assert!(drawn("x = close\n").outputs().is_empty());
}

#[test]
fn mistakes_in_drawing_calls_are_refused_with_the_reason() {
    for (source, needle) in [
        ("mark(close, \"m\")\n", "`mark`의 `c`는 참거짓"),
        ("mark(close > 0)\n", "`mark`에 `label` 인수가 없습니다"),
        ("mark(close > 0, \"m\", at=\"left\")\n", "\"above\"나 \"below\""),
        ("mark(close > 0, \" \")\n", "이름이 비었습니다"),
        ("fill(close > 0, close, \"f\")\n", "`fill`의 `a`는 숫자"),
        ("plot(close, \"a\", color=close)\n", "`plot`의 `color`는 참거짓"),
        ("plot(close, \"a\")\nmark(close > 0, \"a\")\n", "`plot`·`mark`·`fill`·`background`·`bar_color`·`number`는 서로 다른 이름"),
        ("mark(close > 0, \"a\")\nfill(high, low, \"a\")\n", "서로 다른 이름"),
        ("fill(high, low, \"a\")\nplot(close, \"a\")\n", "서로 다른 이름"),
        ("mark(close > 0, \"a\")\nmark(close > 1, \"a\")\n", "표시마다 다른 이름"),
        ("x = mark(close > 0, \"a\")\nplot(close, \"c\")\n", "한 줄에 따로"),
        ("def f(x):\n    mark(x > 0, \"a\")\n    return x\nplot(close, \"c\")\n", "바깥에서 부르세요"),
        ("n = param(1, 0, 2)\nif n > 1:\n    mark(close > 0, \"a\")\nplot(close, \"c\")\n", "`if` 밖에서"),
    ] {
        let message = refused(source);
        assert!(message.contains(needle), "{source}: {message}");
    }
}

#[test]
fn plots_marks_and_fills_share_one_limit_of_sixteen() {
    let filled = |plots: usize, marks: usize, fills: usize| {
        let plots = (0..plots).map(|i| format!("plot(close, \"p{i}\")\n"));
        let marks = (0..marks).map(|i| format!("mark(close > 0, \"m{i}\")\n"));
        plots.chain(marks).chain((0..fills).map(|i| format!("fill(high, low, \"f{i}\")\n"))).collect::<String>()
    };
    assert_eq!(drawn(&filled(8, 4, 4)).outputs().len(), 20);
    for source in [filled(8, 4, 5), filled(16, 1, 0), filled(0, 17, 0)] {
        assert!(refused(&source).contains("17 / 16"), "{source}");
    }
}

#[test]
fn a_strategy_refuses_the_chart_only_drawing_calls_with_the_reason() {
    for (line, name) in [("mark(close > 0, \"m\")", "`mark`"), ("fill(high, low, \"f\")", "`fill`"), ("plot(close, \"a\", color=close > 0)", "`color`")] {
        let errors = script::compile(&format!("buy(when=close > 0)\n{line}\n")).unwrap_err();
        assert!(errors.len() == 1 && errors[0].message.contains(name) && errors[0].message.contains("차트에만 그리는 기능이라 백테스트에서는 쓸 수 없습니다"), "{line}: {}", render(&errors));
    }
}

#[test]
fn the_korean_reading_lists_drawings_in_the_order_they_are_written() {
    let text: Vec<String> = summarize_indicator(&drawn("mark(close > open, \"양봉\", at=\"above\")\nfill(high, low, \"f\")\nplot(close, \"a\", color=close > open)\nalert(close > open, \"양봉\")\n")).into_iter().map(|l| l.text).collect();
    assert_eq!(text, ["차트에 표시: 종가가 시가보다 큼일 때 봉 위에 「양봉」", "차트에 칠하기: 고가와 저가 사이", "차트에 그리기: 종가, 종가가 시가보다 큼일 때 색을 바꿔", "알림: 종가가 시가보다 큼일 때 「양봉」"]);
}

const RENAMEABLE: [&str; 9] = ["since", "cum_day", "poc", "va_high", "va_low", "mark", "fill", "alert", "session"];

#[test]
fn alert_conditions_are_the_last_columns_and_leave_the_earlier_ones_as_they_were() {
    let code = "fill(close + 1, close - 1, \"띠\")\nmark(close > 11, \"돌파\")\nplot(close, \"a\", color=close > 10)\n";
    let alerted = format!("alert(close > 11, \"돌파\")\n{code}alert(close < 10, \"이탈\")\n");
    let before = drawn_lines(code, closes(&[9.0, 12.0]));
    let after = drawn_lines(&alerted, closes(&[9.0, 12.0]));
    assert_eq!(after.len(), before.len() + 2);
    for (line, want) in after.iter().zip(&before) {
        assert_exact("earlier column", line, want);
    }
    assert_exact("first alert", &after[before.len()], &[0.0, 1.0]);
    assert_exact("second alert", &after[before.len() + 1], &[1.0, 0.0]);
    assert_eq!(drawn(&alerted).alerts.iter().map(|a| a.label.as_str()).collect::<Vec<_>>(), ["돌파", "이탈"]);
}

#[test]
fn an_indicator_may_be_only_an_alert_and_it_takes_no_pane() {
    let indicator = drawn("alert(rsi(close) > 70, \"과열\")\n");
    assert_eq!(indicator.outputs().len(), 1);
    assert_eq!(indicator.layout().place, Place::Price);
    assert_eq!(drawn("alert(kospi > 0, \"지수\")\n").layout().series, [SeriesField::Kospi]);
}

#[test]
fn an_alert_needs_a_condition_and_a_name_of_its_own_among_alerts() {
    for (source, needle) in [
        ("alert(close, \"a\")\n", "`alert`의 `c`는 참거짓"),
        ("alert(close > 0)\n", "`alert`에 `label` 인수가 없습니다"),
        ("alert(close > 0, \" \")\n", "이름이 비었습니다"),
        ("alert(close > 0, \"a\")\nalert(close > 1, \"a\")\n", "알림마다 다른 이름"),
        ("x = alert(close > 0, \"a\")\nplot(close, \"c\")\n", "한 줄에 따로"),
        ("def f(x):\n    alert(x > 0, \"a\")\n    return x\nplot(close, \"c\")\n", "바깥에서 부르세요"),
        ("n = param(1, 0, 2)\nif n > 1:\n    alert(close > 0, \"a\")\nplot(close, \"c\")\n", "`alert`는 `if` 밖에서"),
        ("if close > open:\n    alert(close > open, \"a\")\n", "`number`·`alert`를 부를 수 없습니다"),
    ] {
        let message = refused(source);
        assert!(message.contains(needle), "{source}: {message}");
    }
    assert_eq!(drawn("plot(close, \"a\")\nmark(close > 0, \"b\")\nalert(close > 0, \"a\")\nalert(close > 0, \"b\")\n").alerts.len(), 2);
}

#[test]
fn alerts_have_a_limit_of_their_own() {
    let alerts = |count: usize| (0..count).map(|i| format!("alert(close > 0, \"a{i}\")\n")).collect::<String>();
    let drawings = (0..16).map(|i| format!("plot(close, \"p{i}\")\n")).collect::<String>();
    assert_eq!(drawn(&format!("{drawings}{}", alerts(16))).outputs().len(), 32);
    assert!(refused(&alerts(17)).contains("`alert` 수 17 / 16"));
}

#[test]
fn a_streaming_alert_column_follows_the_preview_and_then_the_confirmed_bar() {
    let mut run = IndicatorRun::new(drawn("alert(close > 10, \"a\")\n"), &[], closes(&[9.0])).unwrap();
    assert_eq!(run.preview(flat_bar(60.0, 11.0, 1.0)).unwrap(), [1.0]);
    assert_eq!(run.push_confirmed(flat_bar(60.0, 10.0, 1.0)).unwrap(), [0.0]);
    assert_eq!(run.push_confirmed(flat_bar(120.0, 11.0, 1.0)).unwrap(), [1.0]);
}

#[test]
fn a_strategy_refuses_an_alert_with_its_own_reason() {
    let errors = script::compile("buy(when=close > 0)\nalert(close > 0, \"a\")\n").unwrap_err();
    assert!(errors.len() == 1 && errors[0].message.contains("`alert`") && errors[0].message.contains("알림은 화면에 띄운 차트의 지표에서만"), "{}", render(&errors));
}

#[test]
fn a_variable_or_function_of_the_users_own_keeps_its_meaning_under_a_new_name() {
    let bars = Synthetic::new(40, 8);
    let feed = || (0..40).map(|i| crate::support::bars::chart_bar(&bars, i));
    for name in RENAMEABLE {
        let variable = format!("{name} = close * 2\n");
        let function = format!("def {name}(x):\n    return x + 1\n");
        for (source, expr, meaning) in [(&variable, name.to_string(), "close * 2"), (&function, format!("{name}(close)"), "close + 1")] {
            assert_exact(name, &drawn_lines(&format!("{source}plot({expr}, \"p\")\n"), feed())[0], &drawn_lines(&format!("plot({meaning}, \"p\")\n"), feed())[0]);
            let strategy = compiled(&format!("{source}buy(when={expr} > close)\n"));
            assert!(strategy.buy().is_some(), "{name}");
            let held = series(meaning, &bars);
            let kept = crate::support::bars::condition(&format!("{meaning} > close"), &bars);
            assert_eq!(held.len(), kept.len());
        }
    }
    let called = compiled("def mark(x):\n    return x\nbuy(when=mark(close) > open)\n");
    assert!(called.buy().is_some());
    assert_exact("def mark in indicator", &drawn_lines("def mark(x):\n    return x\ny = mark(close)\nplot(y, \"p\")\n", feed())[0], &bars.close);
}

#[test]
fn index_flow_vi_and_session_materials_are_read_as_given_and_missing_stays_missing() {
    let fields = [SeriesField::Kospi, SeriesField::Kosdaq, SeriesField::WhaleNet, SeriesField::ViCount, SeriesField::Session];
    let held = [[2_500.0, NAN], [800.0, 801.0], [NAN, -3.0], [0.0, 2.0], [1.0, NAN]];
    let bars = (0..2).map(|i| Bar { materials: fields.iter().zip(&held).fold(Materials::default(), |m, (field, column)| m.with(*field, column[i])), ..flat_bar(60.0 * i as f64, 1.0, 1.0) });
    let source = "plot(kospi, \"a\")\nplot(kosdaq, \"b\")\nplot(whale_net, \"c\")\nplot(vi_count, \"d\")\nplot(session, \"e\")\n";
    for (line, column) in drawn_lines(source, bars).iter().zip(&held) {
        assert_exact("material", line, column);
    }
    assert_eq!(drawn(source).layout().series, fields);
    assert!(script::compile("buy(when=session > 0)\n").unwrap_err()[0].message.contains("차트 지표"));
}

#[test]
fn traded_value_is_the_given_one_and_blank_without_it() {
    let bars = [Bar { value: 999.0, ..flat_bar(0.0, 10.0, 3.0) }, flat_bar(60.0, 10.0, 3.0)];
    assert_exact("value", &drawn_lines("plot(value, \"v\")\n", bars)[0], &[999.0, f64::NAN]);
    let mut run = IndicatorRun::new(drawn("plot(value, \"v\")\n"), &[], bars).unwrap();
    assert_eq!(run.preview(Bar { value: 5.0, ..flat_bar(120.0, 10.0, 3.0) }).unwrap(), [5.0]);
    assert!(run.preview(flat_bar(120.0, 10.0, 3.0)).unwrap()[0].is_nan());
    let error = run.push_confirmed(Bar { value: f64::INFINITY, ..flat_bar(120.0, 10.0, 3.0) }).unwrap_err();
    assert!(error.to_string().contains("value"), "{error}");
}

#[test]
fn new_functions_land_on_the_pane_their_unit_belongs_to() {
    let scale = |expr: &str| drawn(&format!("plot({expr}, \"p\")\n")).layout().looks[0].scale;
    for expr in ["vwap_n()", "keltner_upper()", "keltner_mid()", "keltner_lower()", "donchian_upper()", "donchian_mid()", "donchian_lower()", "poc()", "va_high()", "va_low()", "cum_day(close * volume) / cum_day(volume)", "since(close > open, close * volume) / since(close > open, volume)", "tf(\"1W\", sma(close, 5))"] {
        assert_eq!(scale(expr), Scale::Price, "{expr}");
    }
    for expr in ["tf(\"1D\", volume)", "cum_day(volume)"] {
        assert_eq!(scale(expr), Scale::Volume, "{expr}");
    }
    for expr in ["obv()", "mfi()", "cci()", "williams_r()", "adx()", "di_plus()", "di_minus()", "body()", "upper_wick()", "lower_wick()", "zscore(close)", "correlation(close, open, 10)", "beta(close, open, 10)", "gap_up()", "whale_net", "session"] {
        assert_eq!(scale(expr), Scale::Other, "{expr}");
    }
    let signed: Vec<_> = drawn("plot(whale_net, \"a\")\nplot(cum_day(whale_net), \"b\")\nplot(since(close > open, whale_net), \"c\")\n").layout().looks.iter().map(|l| (l.tone, l.view)).collect();
    assert_eq!(signed, [(Tone::Sign, View::Bar), (Tone::Sign, View::Line), (Tone::Sign, View::Line)]);
}

#[test]
fn every_drawing_function_is_found_by_its_own_name() {
    for function in script::builtins::DrawFunction::ALL {
        assert_eq!(script::builtins::DrawFunction::from_name(function.name()), Some(function));
    }
}
