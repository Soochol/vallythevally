use script::diagnostic::Span;
use script::stream::IndicatorRun;
use script::Category;

use crate::support::bars::{Synthetic, chart_bar, drawn};
use crate::support::{compiled, errors, render, shape, without_spans};

const KOREAN: &str = "기간 = param(5, 2, 50, label=\"기간\")\n\ndef 평균_차(값, 길이=3):\n    평균 = sma(값, 길이)\n    return 값 - 평균\n차이 = 평균_차(close, 길이=기간)\n신호1 = cross_up(차이, 0)\nㅋㅋ = 차이 * 2\n";
const LATIN: &str = "ggg = param(5, 2, 50, label=\"기간\")\n\ndef aaaa(b, cc=3):\n    dd = sma(b, cc)\n    return b - dd\neee = aaaa(close, cc=ggg)\nfff = cross_up(eee, 0)\nhh = eee * 2\n";
const RENAMES: [(&str, &str); 8] = [("평균_차", "aaaa"), ("기간 =", "ggg ="), ("=기간)", "=ggg)"), ("값", "b"), ("길이", "cc"), ("평균", "dd"), ("차이", "eee"), ("신호1", "fff")];
const DRAW: &str = "plot(차이, \"폭\")\nmark(신호1, \"신호\")\nplot(ㅋㅋ, \"두 배\")\n";
const DRAW_LATIN: &str = "plot(eee, \"폭\")\nmark(fff, \"신호\")\nplot(hh, \"두 배\")\n";

fn decomposed(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        if !('가'..='힣').contains(&c) {
            out.push(c);
            continue;
        }
        let index = u32::from(c) - u32::from('가');
        out.push(char::from_u32(0x1100 + index / 588).unwrap());
        out.push(char::from_u32(0x1161 + index % 588 / 28).unwrap());
        if index % 28 > 0 {
            out.push(char::from_u32(0x11a7 + index % 28).unwrap());
        }
    }
    out
}

fn renamed(text: &str) -> String {
    RENAMES.iter().fold(text.replace("ㅋㅋ", "hh"), |text, (from, to)| text.replace(from, to))
}

fn outputs(source: &str) -> Vec<Vec<u64>> {
    let bars = Synthetic::new(60, 7);
    let run = IndicatorRun::new(drawn(source), &[], (0..60).map(|i| chart_bar(&bars, i))).unwrap();
    (0..run.indicator().outputs().len()).map(|i| run.line(i).unwrap().iter().map(|v| v.to_bits()).collect()).collect()
}

#[test]
fn korean_names_calculate_like_any_other_name() {
    assert_eq!(renamed(KOREAN), LATIN);
    let korean = format!("{KOREAN}{DRAW}");
    let latin = format!("{LATIN}{DRAW_LATIN}");
    assert_eq!(outputs(&korean), outputs(&latin));
    assert_eq!(drawn(&korean).params[0].name.as_deref(), Some("기간"));
    assert_eq!(renamed(&script::format(&korean).unwrap()), script::format(&latin).unwrap());
    let strategy = compiled(&format!("{KOREAN}buy(when=신호1)\n"));
    let same = compiled(&format!("{LATIN}buy(when=fff)\n"));
    assert_eq!(strategy.graph.len(), same.graph.len());
    assert_eq!(strategy.params[0].name.as_deref(), Some("기간"));
}

#[test]
fn decomposed_hangul_is_the_same_name_as_composed_hangul() {
    let composed = format!("{KOREAN}{DRAW}");
    let apart = decomposed(&composed).replace(&decomposed("\"기간\""), "\"기간\"").replace(&decomposed("\"폭\""), "\"폭\"").replace(&decomposed("\"신호\""), "\"신호\"").replace(&decomposed("\"두 배\""), "\"두 배\"");
    assert!(apart.chars().count() > composed.chars().count());
    assert_eq!(shape(&apart), shape(&composed));
    assert_eq!(outputs(&apart), outputs(&composed));
    let mixed = format!("값 = close\nplot({}, \"값\")\n", decomposed("값"));
    assert_eq!(outputs(&mixed), outputs("x = close\nplot(x, \"값\")\n"));
    for (name, whole) in [("\u{1100}\u{1161}", "가"), ("가\u{11a8}", "각"), ("\u{1112}\u{1175}\u{11c2}", "힣")] {
        assert_eq!(without_spans(&format!("{:?}", script::parse(&format!("{name} = 1\n")).unwrap())), shape(&format!("{whole} = 1\n")), "{whole}");
    }
}

#[test]
fn error_positions_count_the_characters_as_written() {
    let spans = |source: &str| errors(source).into_iter().map(|e| (e.category, e.span)).collect::<Vec<(Category, Span)>>();
    assert_eq!(spans("값 = 없는 + 1\nbuy(when=값 > 0)\n"), spans("x = yy + 1\nbuy(when=x > 0)\n"));
    let apart = spans(&format!("{} = missing + 1\nbuy(when=close > 0)\n", decomposed("값")));
    assert_eq!((apart[0].1.start.col, apart[0].1.end.col), (7, 14), "{apart:?}");
}

#[test]
fn a_name_cannot_start_with_a_digit_and_other_scripts_are_refused() {
    for source in ["5봉 = close\n", "価 = 1\n", "π = 1\n", "평균é = 1\n", "\u{1161} = 1\n", "\u{3164} = 1\n"] {
        let found = errors(&format!("{source}buy(when=close > 0)\n"));
        assert!(found.iter().any(|e| e.category == Category::Syntax), "{source}\n{}", render(&found));
    }
}
