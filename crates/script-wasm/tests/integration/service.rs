use script::builtins::{Builtin, DrawFunction, PRICE_AVERAGES, SeriesField, StrategyFunction};
use script::catalog;
use script_wasm::service;
use serde_json::json;

const SOURCE: &str = "strategy(\"60일 신고가 돌파\", period=\"1D\", capital=100_000_000)\nn = param(60, 10, 180, step=5, label=\"신고가 봉 수\")\nmult = param(2.0, 1.0, 5.0)\n\ndef breakout(length):\n    top = highest(high, length)\n    return close > shift(top, 1)\n\nbusy = value > sma(value, 20) * mult\nbuy(when=breakout(n) and busy, max_positions=10, size=size_equal())\nsell(when=cross_down(close, sma(close, 5)), label=\"5일선 이탈\")\nstop_loss(8)\ntime_stop(40)\n";

fn summary(source: &str) -> Vec<(u64, String)> {
    let analysis = service::analyze(source);
    assert_eq!(analysis["ok"], json!(true), "{analysis}");
    analysis["summary"].as_array().unwrap().iter().map(|l| (l["line"].as_u64().unwrap(), l["text"].as_str().unwrap().to_string())).collect()
}

#[test]
fn every_language_name_has_a_description() {
    for name in catalog::every_language_name() {
        let entry = catalog::find(name).unwrap_or_else(|| panic!("{name} 설명이 없습니다"));
        assert!(entry.signature.starts_with(name), "{name}: {}", entry.signature);
        assert!(!entry.doc.is_empty());
    }
    assert_eq!(catalog::ENTRIES.iter().filter(|e| e.kind != catalog::EntryKind::Keyword).count(), SeriesField::ALL.len() + Builtin::all().count() + StrategyFunction::ALL.len() + DrawFunction::ALL.len() + PRICE_AVERAGES.len() + 3 + 5);
}

#[test]
fn the_summary_reads_what_the_code_does_line_by_line() {
    let lines = summary(SOURCE);
    let texts: Vec<&str> = lines.iter().map(|(_, t)| t.as_str()).collect();
    assert_eq!(texts, [
        "「60일 신고가 돌파」 일봉 전략, 시작 자산 1억 원.",
        "매수: 종가가 전 봉 60봉 고가 최고값보다 큼, 그리고 거래대금이 거래대금의 20봉 평균 × 2보다 큼일 때 다음 봉 시가에 산다. 최대 10종목, 같은 비중.",
        "매도(5일선 이탈): 종가가 종가의 5봉 평균을 아래로 뚫음이면 다음 봉 시가에 판다.",
        "손절: 평균 단가보다 8% 내리면 판다.",
        "시간 청산: 진입 뒤 40봉이 지나면 판다.",
        "비용: 기본값(수수료 0.015%, 슬리피지 0.1%, 거래세 0%).",
    ]);
    assert_eq!(lines.iter().map(|(l, _)| *l).collect::<Vec<_>>(), [1, 10, 11, 12, 13, 0]);
}

#[test]
fn the_summary_follows_each_edit_of_the_code() {
    let edited = SOURCE.replace("stop_loss(8)", "stop_loss(9)").replace("param(60,", "param(120,").replace("period=\"1D\"", "period=\"1W\"");
    let texts: Vec<String> = summary(&edited).into_iter().map(|(_, t)| t).collect();
    assert!(texts.contains(&"손절: 평균 단가보다 9% 내리면 판다.".to_string()), "{texts:?}");
    assert!(texts[0].contains("주봉 전략"), "{texts:?}");
    assert!(texts[1].contains("전 봉 120봉 고가 최고값"), "{texts:?}");
    let with_costs = format!("{SOURCE}costs(commission=0.01, slippage=0.2, tax=0.18)\n");
    assert!(summary(&with_costs).iter().any(|(l, t)| *l == 14 && t == "비용: 수수료 0.01%, 슬리피지 0.2%, 거래세 0.18%."));
}

#[test]
fn errors_come_back_located_without_a_summary() {
    let analysis = service::analyze("import os\nbuy(when=close > open)\n");
    assert_eq!(analysis["ok"], json!(false));
    assert!(analysis["summary"].is_null());
    assert_eq!((analysis["diagnostics"][0]["line"].clone(), analysis["diagnostics"][0]["category"].clone()), (json!(1), json!("blocked")));
}

#[test]
fn formatting_returns_the_canonical_text_or_the_syntax_errors() {
    assert_eq!(service::format("x=sma( close,20 )\nbuy(when=close>x)\n"), json!({"ok": true, "text": "x = sma(close, 20)\nbuy(when=close > x)\n"}));
    let broken = service::format("x = (1\n");
    assert_eq!(broken["ok"], json!(false));
    assert_eq!(broken["diagnostics"][0]["category"], json!("syntax"));
}

#[test]
fn completion_offers_this_codes_names_first_then_the_builtins() {
    let names = |source: &str, prefix: &str| -> Vec<String> { service::complete(source, prefix).as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap().to_string()).collect() };
    assert_eq!(names(SOURCE, "br"), ["breakout"]);
    assert_eq!(names(SOURCE, "bu"), ["busy", "buy"]);
    assert_eq!(names(SOURCE, "sm"), ["sma"]);
    assert_eq!(names(SOURCE, "cross"), ["cross_up", "cross_down"]);
    assert!(names(SOURCE, "").len() <= service::MAX_COMPLETIONS);
    assert!(names("x = (", "s").contains(&"sma".to_string()), "읽지 못하는 코드에서도 내장 이름은 나온다");
    let first = &service::complete(SOURCE, "sma")[0];
    assert!(first.is_null() || first["name"] != json!("sma"), "다 친 이름은 다시 권하지 않는다");
}

#[test]
fn description_covers_builtins_and_this_codes_functions() {
    assert_eq!(service::describe(SOURCE, "breakout"), json!({"name": "breakout", "kind": "user_function", "signature": "breakout(length)", "doc": "이 코드에서 만든 함수. 호출 자리에 펼쳐진다."}));
    assert_eq!(service::describe(SOURCE, "shift")["signature"], json!("shift(x, n)"));
    assert!(service::describe(SOURCE, "nothing").is_null());
}

#[test]
fn a_deep_expression_summarizes_without_overflowing() {
    let mut source = String::from("x = close\n");
    for _ in 0..1_500 {
        source.push_str("x = x + 1\n");
    }
    source.push_str("buy(when=x > 0)\n");
    let analysis = service::analyze(&source);
    assert!(analysis["ok"] == json!(false) || analysis["summary"][0]["text"].as_str().unwrap().contains('…'));
}

#[test]
fn the_analysis_names_the_strategy_period_range_and_where_each_param_default_is() {
    let analysis = service::analyze("strategy(\"분\", period=\"60m\", start=\"2026-01-05\")\nn = param(5, 2, 20)\nbuy(when=close > sma(close, n))\n");
    assert_eq!(analysis["strategy"], json!({"period": "60m", "minute": true, "start": "2026-01-05", "end": null}));
    assert_eq!(analysis["source"]["params"][0]["at"], json!({"line": 2, "col": 11, "endLine": 2, "endCol": 12}));
    assert_eq!(analysis["source"]["period"]["line"], 1);
    let daily = service::analyze("buy(when=close > open)\n");
    assert_eq!(daily["strategy"], json!({"period": "1D", "minute": false, "start": null, "end": null}));
}

fn completed(source: &str, prefix: &str) -> Vec<(String, String)> {
    service::complete_indicator(source, prefix).as_array().unwrap().iter().map(|e| (e["name"].as_str().unwrap().to_string(), e["kind"].as_str().unwrap().to_string())).collect()
}

#[test]
fn completion_knows_the_names_every_kind_of_assignment_makes() {
    let source = "zz_first, zz_second = close, open\nif close > open:\n    zz_branch = 1\nelse:\n    zz_branch = 2\nfor zz_step in range(2):\n    zz_loop = zz_step\nzz_total = 0\nzz_total += 1\n";
    let mut found: Vec<String> = completed(source, "zz_").into_iter().filter(|(_, kind)| kind == "user_variable").map(|(name, _)| name).collect();
    found.sort();
    assert_eq!(found, ["zz_branch", "zz_first", "zz_loop", "zz_second", "zz_step", "zz_total"]);
}

#[test]
fn completion_and_hover_offer_the_bar_loop_and_the_missing_value() {
    let loop_line = ("for bar in bars:".to_string(), "keyword".to_string());
    for prefix in ["f", "fo", "for"] {
        assert!(completed("x = close\n", prefix).contains(&loop_line), "{prefix}");
    }
    for prefix in ["fo", "for"] {
        assert_eq!(completed("x = close\n", prefix)[0], loop_line, "{prefix}");
    }
    assert!(completed("x = close\n", "n").contains(&("na".to_string(), "keyword".to_string())));
    assert!(completed("na = 1\n", "n").iter().all(|(name, kind)| name != "na" || kind == "user_variable"));
    for name in ["na", "bars"] {
        assert_eq!(service::describe_indicator("x = close\n", name)["kind"], json!("keyword"), "{name}");
        assert_eq!(service::describe("x = close\n", name)["name"], json!(name));
    }
}

#[test]
fn a_new_name_the_code_takes_over_is_not_explained_as_the_built_in() {
    for name in ["hl2", "hlc3", "ohlc4", "bb", "stoch"] {
        let taken = [format!("{name} = close\n"), format!("{name}, other = close, open\n"), format!("for {name} in range(2):\n    x = 1\n")];
        for source in &taken {
            assert_eq!(service::describe_indicator(source, name), serde_json::Value::Null, "{source}");
            assert!(completed(source, &name[..1]).iter().all(|(found, kind)| found != name || kind.starts_with("user_")), "{source}");
        }
        for source in ["x = close\n".to_string(), format!("def f({name}):\n    return {name}\n"), format!("def f(x):\n    {name} = x\n    return {name}\n")] {
            assert_eq!(service::describe_indicator(&source, name)["name"], json!(name), "{source}");
        }
        assert!(completed("x = close\n", &name[..1]).iter().any(|(found, _)| found == name), "{name}");
    }
    assert_eq!(service::describe_indicator("def bb(x):\n    return x\n", "bb")["kind"], json!("user_function"));
}
