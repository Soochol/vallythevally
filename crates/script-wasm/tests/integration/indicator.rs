use script::builtins::SeriesField;
use script::calendar::ChartBase;
use script::stream::{Bar, ChartFrame, Materials};
use script_wasm::indicator::{Columns, Run, Trace, chart_base, chart_frames, material_columns, material_fields};
use script_wasm::service;
use serde_json::{Value, json};

const SOURCE: &str = "n = param(3, 2, 10, label=\"기간\")\nplot(sma(close, n), \"평균\")\nplot(sum(program_net, 2), \"프로그램\")\nplot(value, \"거래대금\")\nplot(close * param(1.0, 0.5, 2.0), \"배수\")\n";

const T: [f64; 5] = [60.0, 120.0, 180.0, 240.0, 300.0];
const CLOSE: [f64; 5] = [10.0, 11.0, 12.0, 13.0, 14.0];
const VOLUME: [f64; 5] = [2.0, 2.0, 3.0, 3.0, 4.0];
const PROGRAM: [f64; 5] = [f64::NAN, 100.0, -40.0, 60.0, 5.0];
const TRADED: [f64; 5] = [20.0, 22.0, 36.0, 39.0, 56.0];

fn columns<'a>(len: usize, materials: &'a [(SeriesField, &'a [f64])]) -> Columns<'a> {
    Columns { t: &T[..len], open: &CLOSE[..len], high: &CLOSE[..len], low: &CLOSE[..len], close: &CLOSE[..len], volume: &VOLUME[..len], value: &TRADED[..len], materials }
}

fn opened(source: &str, keys: &[String], values: &[f64], columns: &Columns) -> Result<Run, String> {
    Run::new(source, keys, values, columns, ChartBase::Day, Vec::new())
}

fn start(keys: &[&str], values: &[f64], len: usize, program: &[f64]) -> Run {
    let keys: Vec<String> = keys.iter().map(ToString::to_string).collect();
    let program = [(SeriesField::ProgramNet, program)];
    let materials = if program[0].1.is_empty() { &[] } else { &program[..] };
    opened(SOURCE, &keys, values, &columns(len, materials)).unwrap()
}

fn shown(values: &[f64]) -> Vec<Value> {
    values.iter().map(|v| if v.is_nan() { Value::Null } else { json!(v) }).collect()
}

fn line(run: &Run, index: usize) -> Vec<Value> {
    shown(run.line(index).unwrap())
}

#[test]
fn lines_read_the_bars_the_program_flow_and_the_traded_value() {
    let run = start(&[], &[], 5, &PROGRAM);
    assert_eq!(json!(line(&run, 0)), json!([null, null, 11.0, 12.0, 13.0]));
    assert_eq!(json!(line(&run, 1)), json!([null, null, 60.0, 20.0, 65.0]));
    assert_eq!(json!(line(&run, 2)), json!([20.0, 22.0, 36.0, 39.0, 56.0]));
    assert!(run.line(4).unwrap_err().contains("4"));
    let none = start(&[], &[], 5, &[]);
    assert_eq!(json!(line(&none, 1)), json!([null, null, null, null, null]));
}

#[test]
fn params_are_picked_by_name_or_number_and_held_inside_their_range() {
    let chosen = start(&["n", "#1", "unknown"], &[2.0, 2.0, 9.0], 5, &[]);
    assert_eq!(json!(line(&chosen, 0)), json!([null, 10.5, 11.5, 12.5, 13.5]));
    assert_eq!(json!(line(&chosen, 3)), json!([20.0, 22.0, 24.0, 26.0, 28.0]));
    let outside = start(&["n", "#1"], &[1.0, f64::INFINITY], 5, &[]);
    assert_eq!(json!(line(&outside, 0)), json!([null, 10.5, 11.5, 12.5, 13.5]));
    assert_eq!(json!(line(&outside, 3)), json!([20.0, 22.0, 24.0, 26.0, 28.0]));
}

#[test]
fn a_forming_bar_is_answered_without_being_kept_and_a_confirmed_one_is_kept() {
    let mut run = start(&[], &[], 4, &PROGRAM[..4]);
    let bar = Bar { t: T[4], open: 14.0, high: 14.0, low: 14.0, close: 14.0, volume: 4.0, value: 56.0, materials: Materials::default().with(SeriesField::ProgramNet, 5.0) };
    let forming = run.preview(Bar { close: 20.0, value: 80.0, ..bar }).unwrap();
    assert_eq!(forming, [15.0, 65.0, 80.0, 20.0]);
    assert_eq!(run.line(0).unwrap().len(), 4);
    assert_eq!(run.push_confirmed(bar).unwrap(), [13.0, 65.0, 56.0, 14.0]);
    assert_eq!(line(&run, 0), line(&start(&[], &[], 5, &PROGRAM), 0));
    assert!(run.push_confirmed(bar).unwrap_err().contains("오름차순"));
}

#[test]
fn bars_that_do_not_line_up_and_code_with_errors_are_refused() {
    let short = Columns { close: &CLOSE[..4], ..columns(5, &[]) };
    assert!(opened(SOURCE, &[], &[], &short).err().unwrap().contains("close"));
    assert!(opened(SOURCE, &[], &[], &columns(5, &[(SeriesField::ProgramNet, &PROGRAM[..3])])).err().unwrap().contains("program"));
    assert!(opened("buy(when=close > 0)\n", &[], &[], &columns(5, &[])).err().unwrap().contains("1줄"));
}

#[test]
fn a_short_column_is_refused_with_the_particle_of_the_expected_length() {
    let refused = |len: usize| {
        let full = vec![1.0; len];
        let columns = Columns { t: &full, open: &full, high: &full, low: &full, close: &full[..len - 1], volume: &full, value: &full, materials: &[] };
        opened(SOURCE, &[], &[], &columns).err().unwrap()
    };
    assert_eq!(refused(5), "봉 열 `close`의 길이가 4인데 5여야 합니다.");
    assert_eq!(refused(10), "봉 열 `close`의 길이가 9인데 10이어야 합니다.");
}

#[test]
fn the_analysis_tells_the_chart_what_to_draw_and_reads_it_back_in_korean() {
    let analysis = service::analyze_indicator("n = param(20, 5, 60, step=5, label=\"기간\")\nplot(sma(close, n), \"평균\")\nplot(ichimoku_span_a(), \"A\", shift=25)\nplot(ichimoku_span_b(), \"B\", shift=25)\nplot(close, \"후행\", shift=-25)\n");
    assert_eq!(analysis["ok"], json!(true), "{analysis}");
    assert_eq!(analysis["summary"], json!([
        {"line": 1, "text": "n: 기본값 20, 범위 5~60"},
        {"line": 2, "text": "차트에 그리기: 종가의 20봉 평균"},
        {"line": 3, "text": "차트에 그리기: 일목 선행스팬 A, 25봉 앞으로 옮겨"},
        {"line": 4, "text": "차트에 그리기: 일목 선행스팬 B, 25봉 앞으로 옮겨"},
        {"line": 5, "text": "차트에 그리기: 종가, 25봉 뒤로 옮겨"},
    ]));
    let indicator = &analysis["indicator"];
    assert_eq!(indicator["params"], json!([{"id": 0, "name": "n", "label": "기간", "value": 20.0, "low": 5.0, "high": 60.0, "step": 5.0, "at": {"line": 1, "col": 11, "endLine": 1, "endCol": 13}}]));
    assert_eq!(indicator["plots"][1], json!({"label": "A", "shift": 25, "ownScale": false, "colored": false, "scale": "price", "tone": "none", "view": "line", "at": {"line": 3, "col": 1, "endLine": 3, "endCol": 39}}));
    assert_eq!((indicator["series"].clone(), indicator["place"].clone(), indicator["cloud"].clone()), (json!(["close"]), json!("price"), json!([1, 2])));
    let flow = service::analyze_indicator("plot(program_net, \"p\")\n");
    assert_eq!((flow["indicator"]["place"].clone(), flow["indicator"]["cloud"].clone(), flow["indicator"]["plots"][0]["tone"].clone()), (json!("own"), Value::Null, json!("sign")));
}

#[test]
fn a_refused_indicator_has_located_reasons_and_no_summary() {
    let analysis = service::analyze_indicator("plot(close, \"a\")\nbuy(when=close > open)\n");
    assert_eq!((analysis["ok"].clone(), analysis["summary"].clone()), (json!(false), Value::Null));
    assert_eq!((analysis["diagnostics"][0]["line"].clone(), analysis["diagnostics"][0]["category"].clone()), (json!(2), json!("invalid")));
}

fn names(entries: &Value) -> Vec<String> {
    entries.as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap().to_string()).collect()
}

#[test]
fn the_indicator_catalog_offers_materials_and_functions_and_says_why_the_rest_are_missing() {
    let catalog = service::indicator_catalog();
    let available = names(&catalog["available"]);
    let unavailable = names(&catalog["unavailable"]);
    for name in ["close", "value", "kospi", "whale_net", "session", "tf", "mark", "fill", "poc", "program_net", "foreign_net", "revenue", "time", "cum", "sma", "macd", "shift", "param", "plot"] {
        assert!(available.contains(&name.to_string()), "{name}");
    }
    for name in ["buy", "market_cap", "rank_top", "size_equal"] {
        assert!(unavailable.contains(&name.to_string()) && !available.contains(&name.to_string()), "{name}");
    }
    assert!(!available.contains(&"if".to_string()));
    let mut every: Vec<String> = available.iter().chain(&unavailable).cloned().collect();
    every.sort();
    let mut language: Vec<String> = script::catalog::every_language_name().map(ToString::to_string).collect();
    language.sort();
    assert_eq!(every, language);
}

#[test]
fn completion_and_description_stay_inside_what_an_indicator_may_use() {
    let source = "base = sma(close, 5)\ndef bend(x):\n    return x\n";
    let complete = |prefix: &str| names(&service::complete_indicator(source, prefix));
    assert_eq!(complete("b"), ["base", "bend", "bb", "beta", "body", "bb_mid", "bb_lower", "bb_upper", "bar_color", "bid_total", "buy_ratio", "background", "bars_since", "bid_total_won"]);
    assert_eq!(complete("market"), Vec::<String>::new());
    assert_eq!(complete("pl"), ["plot"]);
    assert!(service::describe_indicator(source, "buy").is_null());
    assert!(service::describe_indicator(source, "market_cap").is_null());
    assert_eq!(service::describe_indicator(source, "plot")["signature"], json!("plot(x, label, shift=0, own_scale=False, color=)"));
    assert_eq!(service::describe_indicator(source, "bend")["kind"], json!("user_function"));
    assert_eq!(service::describe(source, "plot")["signature"], json!("plot(x, label)"));
    assert_eq!(service::describe(source, "buy")["name"], json!("buy"));
}

#[test]
fn materials_arrive_side_by_side_and_only_by_names_the_chart_can_fill() {
    let names = |list: &[&str]| list.iter().map(ToString::to_string).collect::<Vec<_>>();
    let fields = material_fields(&names(&["ask_total", "bid_total"])).unwrap();
    let flat = [6.0, 8.0, 3.0, 2.0];
    let materials = material_columns(&fields, &flat, 2).unwrap();
    let mut run = opened("plot(ask_total / bid_total, \"호가비\")\n", &[], &[], &columns(2, &materials)).unwrap();
    assert_eq!(run.line(0).unwrap(), [2.0, 4.0]);
    let forming = Bar { t: T[2], open: 1.0, high: 1.0, low: 1.0, close: 1.0, volume: 1.0, value: f64::NAN, materials: run.materials(&[9.0, 3.0]).unwrap() };
    assert_eq!(run.preview(forming).unwrap(), [3.0]);
    assert!(run.materials(&[9.0]).is_err());
    assert!(material_columns(&fields, &flat[..3], 2).is_err());
    assert!(material_fields(&names(&["market_cap"])).unwrap_err().contains("market_cap"));
    assert!(material_fields(&names(&["time"])).is_err());
}

#[test]
fn the_korean_reading_keeps_the_grouping_of_the_formula() {
    let read = |expr: &str| service::analyze_indicator(&format!("plot({expr}, \"p\")\n"))["summary"][0]["text"].as_str().unwrap().to_string();
    assert_eq!(read("(high + low + close) / 3"), "차트에 그리기: (고가 + 저가 + 종가) ÷ 3");
    assert_eq!(read("high - (low - close)"), "차트에 그리기: 고가 - (저가 - 종가)");
    assert_eq!(read("high + low * 2 + close"), "차트에 그리기: 고가 + 저가 × 2 + 종가");
}

#[test]
fn the_trace_answers_a_column_for_each_named_or_plot_line_with_the_chosen_params() {
    let source = "n = param(3, 2, 10)\nup = close > shift(close, 1)\nflow = program_net\nplot(sma(close, n), \"평균\")\n";
    let program = [(SeriesField::ProgramNet, &PROGRAM[..])];
    let trace = Trace::new(source, &["n".to_string()], &[2.0], &columns(5, &program), ChartBase::Day, Vec::new()).unwrap();
    assert_eq!(trace.steps(), json!([{"line": 1, "name": "n"}, {"line": 2, "name": "up"}, {"line": 3, "name": "flow"}, {"line": 4, "name": null}]));
    let column = |index: usize| json!(shown(trace.column(index).unwrap()));
    assert_eq!(column(0), json!([2.0, 2.0, 2.0, 2.0, 2.0]));
    assert_eq!(column(1), json!([0.0, 1.0, 1.0, 1.0, 1.0]));
    assert_eq!(column(2), json!([null, 100.0, -40.0, 60.0, 5.0]));
    assert_eq!(column(3), json!([null, 10.5, 11.5, 12.5, 13.5]));
    assert!(trace.column(4).unwrap_err().contains("4"));
    assert!(Trace::new("buy(when=close > 0)\n", &[], &[], &columns(5, &[]), ChartBase::Day, Vec::new()).is_err());
}

#[test]
fn the_analysis_lists_marks_fills_colors_and_the_longer_periods() {
    let analysis = service::analyze_indicator("plot(close, \"a\", color=close > open)\nmark(close > open, \"m\", at=\"above\")\nfill(tf(\"1W\", high), tf(\"1D\", low), \"f\")\n");
    assert_eq!(analysis["ok"], json!(true), "{analysis}");
    let indicator = &analysis["indicator"];
    assert_eq!((indicator["plots"][0]["colored"].clone(), indicator["frames"].clone()), (json!(true), json!(["1D", "1W"])));
    assert_eq!(indicator["marks"], json!([{"label": "m", "side": "above", "at": {"line": 2, "col": 1, "endLine": 2, "endCol": 36}}]));
    assert_eq!((indicator["fills"][0]["label"].clone(), indicator["fills"][0]["scale"].clone(), indicator["place"].clone()), (json!("f"), json!("price"), json!("price")));
}

#[test]
fn longer_bars_arrive_column_by_column_and_the_base_period_decides_what_is_finished() {
    let day = |d: f64| d * 86_400.0;
    let periods = vec!["1D".to_string()];
    let flat = [day(1.0), day(2.0), 1.0, 2.0, 1.0, 2.0, 1.0, 2.0, 7.0, 8.0, 1.0, 1.0, f64::NAN, f64::NAN];
    let frames = chart_frames(&periods, &[2], &flat, &[0]).unwrap();
    let ChartFrame::Period { bars: held, .. } = &frames[0] else { panic!("{frames:?}") };
    assert_eq!(held.iter().map(|b| b.close).collect::<Vec<_>>(), [7.0, 8.0]);
    let t = [day(1.0), day(2.0), day(3.0)];
    let ones = [1.0; 3];
    let columns = Columns { t: &t, open: &ones, high: &ones, low: &ones, close: &ones, volume: &ones, value: &ones, materials: &[] };
    let run = Run::new("plot(tf(\"1D\", close), \"p\")\n", &[], &[], &columns, chart_base("1m").unwrap(), frames).unwrap();
    assert_eq!(json!(line(&run, 0)), json!([null, 7.0, 8.0]));
    assert!(chart_frames(&periods, &[2], &flat[..13], &[0]).is_err());
    assert!(chart_frames(&["2D".to_string()], &[0], &[], &[0]).is_err());
    assert!(chart_frames(&periods, &[2], &flat, &[]).is_err());
    assert!(chart_frames(&periods, &[2], &flat, &[1]).unwrap_err().contains("다른 종목"));
    assert!(chart_base("x").is_err());
}

#[test]
fn minute_bars_and_other_stocks_arrive_by_their_codes_and_the_other_stock_advances() {
    let codes = vec!["15m".to_string(), "005930".to_string()];
    let flat = [0.0, 1.0, 1.0, 1.0, 5.0, 1.0, f64::NAN, 900.0, 960.0, 1.0, 2.0, 1.0, 2.0, 1.0, 2.0, 70.0, 71.0, 1.0, 1.0, f64::NAN, f64::NAN];
    let frames = chart_frames(&codes, &[1, 2], &flat, &[0, 1]).unwrap();
    assert!(matches!(&frames[..], [ChartFrame::Period { .. }, ChartFrame::Symbol { forming: true, .. }]), "{frames:?}");
    let t = [900.0, 960.0, 1020.0];
    let ones = [1.0; 3];
    let columns = Columns { t: &t, open: &ones, high: &ones, low: &ones, close: &ones, volume: &ones, value: &ones, materials: &[] };
    let mut run = Run::new("plot(tf(\"15m\", close), \"a\")\nplot(symbol(\"005930\", close), \"b\")\n", &[], &[], &columns, chart_base("1m").unwrap(), frames).unwrap();
    assert_eq!((json!(line(&run, 0)), json!(line(&run, 1))), (json!([5.0, 5.0, 5.0]), json!([70.0, 71.0, null])));
    let peer = |t: f64, close: f64| Bar { t, open: close, high: close, low: close, close, volume: 1.0, value: f64::NAN, materials: Materials::default() };
    run.advance_symbol("005930", peer(1080.0, 73.0), false).unwrap();
    let forming = Bar { t: 1080.0, ..peer(1080.0, 1.0) };
    assert_eq!(run.preview(forming).unwrap(), [5.0, 73.0]);
    assert!(run.advance_symbol("005930", peer(900.0, 1.0), true).unwrap_err().contains("오름차순"));
    assert!(run.advance_symbol("삼성전자", peer(1140.0, 1.0), true).unwrap_err().contains("삼성전자"));
    let refused = Run::new("plot(tf(\"5m\", close), \"a\")\n", &[], &[], &columns, chart_base("3m").unwrap(), Vec::new()).err().unwrap();
    assert!(refused.contains("5분봉은 3분봉 차트"), "{refused}");
}

#[test]
fn the_analysis_names_the_other_stocks_the_paints_and_the_numbers() {
    let analysis = service::analyze_indicator("background(close > open, \"g\")\nbar_color(tf(\"15m\", close) > open, \"c\")\nnumber(symbol(\"005930\", close) > close, close, \"n\", at=\"below\")\n");
    assert_eq!(analysis["ok"], json!(true), "{analysis}");
    let indicator = &analysis["indicator"];
    assert_eq!((indicator["symbols"].clone(), indicator["frames"].clone(), indicator["place"].clone()), (json!(["005930"]), json!(["15m"]), json!("price")));
    assert_eq!(indicator["paints"], json!([{"label": "g", "kind": "background", "at": {"line": 1, "col": 1, "endLine": 1, "endCol": 30}}, {"label": "c", "kind": "bar_color", "at": {"line": 2, "col": 1, "endLine": 2, "endCol": 40}}]));
    assert_eq!((indicator["numbers"][0]["label"].clone(), indicator["numbers"][0]["side"].clone()), (json!("n"), json!("below")));
}

#[test]
fn the_analysis_lists_alerts_without_offering_them_as_outputs() {
    let analysis = service::analyze_indicator("alert(close > open, \"a\")\n");
    assert_eq!(analysis["ok"], json!(true), "{analysis}");
    let indicator = &analysis["indicator"];
    assert_eq!(indicator["alerts"], json!([{"label": "a", "at": {"line": 1, "col": 1, "endLine": 1, "endCol": 25}}]));
    assert_eq!((indicator["marks"].clone(), indicator["choices"].clone(), indicator["place"].clone()), (json!([]), json!([]), json!("price")));
}

#[test]
fn columns_of_different_lengths_are_refused_before_the_code_is_run() {
    let source = "plot(tf(\"60m\", close), \"a\")";
    let short = Columns { value: &TRADED[..1], ..columns(2, &[]) };
    let expected = "봉 열 `value`의 길이가 1인데 2여야 합니다.";
    assert_eq!(Run::new(source, &[], &[], &short, ChartBase::Day, Vec::new()).err().unwrap(), expected);
    assert_eq!(Trace::new(source, &[], &[], &short, ChartBase::Day, Vec::new()).err().unwrap(), expected);
}
