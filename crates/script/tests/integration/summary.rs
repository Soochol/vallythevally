use script::summary::summarize_indicator;

use crate::support::compiled;

fn texts(source: &str) -> Vec<String> {
    script::summary::summarize(&compiled(source)).into_iter().map(|l| l.text).collect()
}

fn condition(when: &str) -> String {
    let text = texts(&format!("buy(when={when})\n")).remove(0);
    text.strip_prefix("매수: ").and_then(|t| t.split_once("일 때 ")).unwrap().0.to_string()
}

fn plotted(call: &str) -> String {
    let lines = texts(&format!("buy(when=close > open)\n{call}\n"));
    assert_eq!(lines.len(), 3, "{lines:?}");
    lines[1].clone()
}

#[test]
fn a_plotted_value_and_its_label_take_their_own_particles() {
    for (call, sentence) in [
        ("plot(close, \"a\")", "표시: 종가를 「a」로 그린다."),
        ("plot(volume, \"거래량\")", "표시: 거래량을 「거래량」으로 그린다."),
        ("plot(rsi(close, 14), \"c\")", "표시: 종가의 RSI(14)를 「c」로 그린다."),
        ("plot(rsi(close, 13), \"평균선\")", "표시: 종가의 RSI(13)을 「평균선」으로 그린다."),
        ("plot(sma(close, 20), \"20일\")", "표시: 종가의 20봉 평균을 「20일」로 그린다."),
        ("plot(abs(volume), \"평균(20)\")", "표시: |거래량|을 「평균(20)」으로 그린다."),
        ("plot(sqrt(close), \"ma7\")", "표시: √(종가)를 「ma7」로 그린다."),
    ] {
        assert_eq!(plotted(call), sentence, "{call}");
    }
}

#[test]
fn comparisons_and_pairs_take_the_particle_of_the_value_before() {
    for (when, sentence) in [
        ("close == 3", "종가가 3과 같음"),
        ("close == 5", "종가가 5와 같음"),
        ("volume == open", "거래량이 시가와 같음"),
        ("close != 10", "종가가 10과 다름"),
        ("close != 2", "종가가 2와 다름"),
        ("close != 0.5", "종가가 0.5와 다름"),
        ("open != volume", "시가가 거래량과 다름"),
        ("min(sma(close, 20), 3) > open", "종가의 20봉 평균과 3 중 작은 값이 시가보다 큼"),
        ("max(close, 3) > open", "종가와 3 중 큰 값이 시가보다 큼"),
        ("max(volume, close) > open", "거래량과 종가 중 큰 값이 시가보다 큼"),
        ("abs(volume) > 3", "|거래량|이 3보다 큼"),
        ("cross_up(close, sma(close, 20))", "종가가 종가의 20봉 평균을 위로 뚫음"),
        ("cross_down(volume, open)", "거래량이 시가를 아래로 뚫음"),
    ] {
        assert_eq!(condition(when), sentence, "{when}");
    }
}

#[test]
fn a_negated_condition_takes_the_particle_of_its_last_word() {
    assert_eq!(condition("not close > open"), "(종가가 시가보다 큼)이 아님");
    assert_eq!(condition("not close <= open"), "(종가가 시가 이하)가 아님");
    let rebalanced = |hold: &str| texts(&format!("buy(when=close > open)\nrebalance(every=\"weekly\", hold={hold})\n")).remove(1);
    assert_eq!(rebalanced("close >= open"), "리밸런싱: 매주 마지막 봉에 종가가 시가 이상이 아닌 보유 종목을 다음 봉 시가에 팔고, 새로 사는 것도 그날만 한다.");
    assert_eq!(rebalanced("close <= open"), "리밸런싱: 매주 마지막 봉에 종가가 시가 이하가 아닌 보유 종목을 다음 봉 시가에 팔고, 새로 사는 것도 그날만 한다.");
}

fn indicator_texts(source: &str) -> Vec<(u32, String)> {
    summarize_indicator(&script::compile_indicator(source).unwrap()).into_iter().map(|l| (l.line, l.text)).collect()
}

#[test]
fn an_indicator_reads_back_its_named_lines_and_params_in_line_order() {
    let source = "length = param(20, 2, 60)\ncopy = length\nmean = sma(close, length)\nplot(mean, \"평균\")\nfor i in range(3):\n    last = close + i\n";
    let expected = [(1, "length: 기본값 20, 범위 2~60"), (2, "copy: 20"), (3, "mean: 종가의 20봉 평균"), (4, "차트에 그리기: 종가의 20봉 평균"), (6, "last: 종가 + 2")];
    assert_eq!(indicator_texts(source), expected.map(|(line, text)| (line, text.to_string())));
}

#[test]
fn a_constant_that_cannot_be_computed_reads_as_it_did_before_the_bar_loop() {
    assert_eq!(indicator_texts("x = 3 + sqrt(-1)\nplot(x)\n"), [(1, "x: NaN".to_string()), (2, "차트에 그리기: NaN".to_string())]);
}

#[test]
fn a_named_line_too_large_to_spell_out_says_so_instead_of_hanging() {
    let source = format!("a = close\n{}plot(close, \"a\")\n", "a = a * a + a\n".repeat(40));
    let texts = indicator_texts(&source);
    assert_eq!(texts.len(), 42);
    assert_eq!(texts[40].1, "a: 식이 길어 풀어 쓰지 않습니다");
    assert!(texts.iter().map(|(_, text)| text.chars().count()).sum::<usize>() < 10_000);
}

#[test]
fn the_summary_says_when_it_buys_and_sells() {
    let lines = |buy: &str, stop: &str| {
        let lines = texts(&format!("buy(when=close > open{buy})\ntime_stop({stop})\n"));
        (lines[0].clone(), lines[1].clone())
    };
    let open = "매수: 종가가 시가보다 큼일 때 다음 봉 시가에 산다. 최대 10종목, 같은 비중.".to_string();
    let close = "매수: 종가가 시가보다 큼일 때 그 봉 종가에 산다. 최대 10종목, 같은 비중.".to_string();
    assert_eq!(lines("", "3"), (open.clone(), "시간 청산: 진입 뒤 3봉이 지나면 판다.".into()));
    assert_eq!(lines(", at=\"open\"", "3, at=\"open\""), (open.clone(), "시간 청산: 진입 뒤 3봉이 지나면 판다.".into()));
    assert_eq!(lines(", at=\"close\"", "3, at=\"close\""), (close, "시간 청산: 산 봉에서 3봉 뒤 종가에 판다.".into()));
    assert_eq!(lines("", "0, at=\"close\""), (open, "시간 청산: 산 봉의 종가에 판다.".into()));
}
