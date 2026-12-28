use super::period::{is_minute, period_name};
use crate::api::{BarField, Bound, BollingerBand, BollingerTest, Condition, Direction, Extreme, IchimokuTest, MacdTest, MaOrder, PriceCompareBar, PriceCompareTest, PriceField, RsiTest, Screen, ScreenPeriod, ScreenRankBy, Side, StochasticTest, SurgeField};

#[derive(Debug, Clone, PartialEq)]
pub struct Converted {
    pub source: String,
    pub unsupported: Vec<String>,
    pub conditions: usize,
}

fn number(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 { format!("{}", value as i64) } else { format!("{value}") }
}

fn bar_field(field: BarField) -> &'static str {
    match field {
        BarField::Open => "open",
        BarField::High => "high",
        BarField::Low => "low",
        BarField::Close => "close",
        BarField::Volume => "volume",
        BarField::TradedValue => "value",
    }
}

fn price_field(field: PriceField) -> &'static str {
    match field {
        PriceField::Open => "open",
        PriceField::High => "high",
        PriceField::Low => "low",
        PriceField::Close => "close",
    }
}

const EXACT_PERCENT_DIGITS: usize = 8;

fn price_compare(left: PriceField, bar: PriceCompareBar, right: PriceField, test: PriceCompareTest) -> Result<String, String> {
    let left = price_field(left);
    let right = match bar {
        PriceCompareBar::Same => price_field(right).to_string(),
        PriceCompareBar::Previous => format!("shift({}, 1)", price_field(right)),
        PriceCompareBar::Ago { bars } => format!("shift({}, {bars})", price_field(right)),
    };
    let by = |gap: String, pct: f64| {
        let text = pct.to_string();
        let (whole, fraction) = text.split_once('.').unwrap_or((&text, ""));
        let digits = format!("{whole}{fraction}");
        if digits.len() > EXACT_PERCENT_DIGITS {
            return Err(format!("주가 비교 조건은 %의 숫자가 {EXACT_PERCENT_DIGITS}자리를 넘어 전략 코드로 옮길 수 없습니다"));
        }
        Ok(format!("({gap}) * 100{} >= {} * {right}", "0".repeat(fraction.len()), digits.trim_start_matches('0')))
    };
    Ok(match test {
        PriceCompareTest::Above => format!("{left} > {right}"),
        PriceCompareTest::AtLeast => format!("{left} >= {right}"),
        PriceCompareTest::Below => format!("{left} < {right}"),
        PriceCompareTest::AtMost => format!("{left} <= {right}"),
        PriceCompareTest::Equal => format!("{left} == {right}"),
        PriceCompareTest::AboveBy { pct } => by(format!("{left} - {right}"), pct)?,
        PriceCompareTest::BelowBy { pct } => by(format!("{right} - {left}"), pct)?,
    })
}

fn ma(method: indicators::MaMethod, x: &str, n: u16) -> String {
    match method {
        indicators::MaMethod::Sma => format!("sma({x}, {n})"),
        indicators::MaMethod::Ema => format!("ema({x}, {n})"),
    }
}

fn compare(value: &str, side: Side, of: &str) -> String {
    match side {
        Side::Above => format!("{value} > {of}"),
        Side::Below => format!("{value} < {of}"),
    }
}

fn cross(direction: Direction, a: &str, b: &str) -> String {
    match direction {
        Direction::Up => format!("cross_up({a}, {b})"),
        Direction::Down => format!("cross_down({a}, {b})"),
    }
}

fn within(value: &str, min: Bound, max: Bound) -> String {
    let mut parts = vec![format!("defined({value})")];
    if let Some(lo) = min.0 {
        parts.push(format!("{value} >= {}", number(lo)));
    }
    if let Some(hi) = max.0 {
        parts.push(format!("{value} <= {}", number(hi)));
    }
    parts.join(" and ")
}

fn kind_name(condition: &Condition) -> &'static str {
    match condition {
        Condition::NewHigh { .. } => "신고가",
        Condition::NewLow { .. } => "신저가",
        Condition::ValueRange { .. } => "값 범위",
        Condition::PriceCompare { .. } => "주가 비교",
        Condition::Change { .. } => "등락률",
        Condition::NearExtreme { .. } => "고가·저가 근접",
        Condition::Surge { .. } => "급증",
        Condition::VolumePercent { .. } => "거래량 %",
        Condition::VolumePivotBreakout { .. } => "거래량 기준봉 고가 돌파",
        Condition::MaPosition { .. } => "이평 위치",
        Condition::MaAlignment { .. } => "이평 정배열·역배열",
        Condition::MaCross { .. } => "이평 교차",
        Condition::Rsi { .. } => "RSI",
        Condition::Macd { .. } => "MACD",
        Condition::Stochastic { .. } => "스토캐스틱",
        Condition::Bollinger { .. } => "볼린저",
        Condition::Ichimoku { .. } => "일목",
        Condition::Rank { by, .. } => match by {
            ScreenRankBy::TradedValue => "거래대금 순위",
            ScreenRankBy::Volume => "거래량 순위",
            ScreenRankBy::Gain => "상승률 순위",
            ScreenRankBy::Loss => "하락률 순위",
        },
        Condition::MarketCap { .. } => "시가총액",
        Condition::ProgramNetBuy { .. } => "프로그램 순매수",
        Condition::WhaleNetBuy { .. } => "고래 순매수",
        Condition::ViTriggered { .. } => "VI 발동",
        Condition::QuoteWall { .. } => "호가벽 도달",
        Condition::QuoteTotals { .. } => "호가 총잔량 우위",
        Condition::QuoteRatio { .. } => "호가비",
        Condition::CustomIndicator { .. } => "내 지표",
    }
}

fn period_of(condition: &Condition) -> Option<ScreenPeriod> {
    match condition {
        Condition::NewHigh { period, .. }
        | Condition::NewLow { period, .. }
        | Condition::ValueRange { period, .. }
        | Condition::Change { period, .. }
        | Condition::PriceCompare { period, .. }
        | Condition::NearExtreme { period, .. }
        | Condition::Surge { period, .. }
        | Condition::VolumePercent { period, .. }
        | Condition::VolumePivotBreakout { period, .. }
        | Condition::MaPosition { period, .. }
        | Condition::MaAlignment { period, .. }
        | Condition::MaCross { period, .. }
        | Condition::Rsi { period, .. }
        | Condition::Macd { period, .. }
        | Condition::Stochastic { period, .. }
        | Condition::Bollinger { period, .. }
        | Condition::Ichimoku { period, .. }
        | Condition::QuoteWall { period, .. }
        | Condition::QuoteTotals { period, .. }
        | Condition::QuoteRatio { period, .. }
        | Condition::CustomIndicator { period, .. } => Some(*period),
        Condition::Rank { .. } | Condition::MarketCap { .. } | Condition::ProgramNetBuy { .. } | Condition::WhaleNetBuy { .. } | Condition::ViTriggered { .. } => None,
    }
}

fn recent_of(condition: &Condition) -> u64 {
    match condition {
        Condition::NewHigh { recent_bars, .. }
        | Condition::NewLow { recent_bars, .. }
        | Condition::ValueRange { recent_bars, .. }
        | Condition::Change { recent_bars, .. }
        | Condition::PriceCompare { recent_bars, .. }
        | Condition::NearExtreme { recent_bars, .. }
        | Condition::Surge { recent_bars, .. }
        | Condition::VolumePercent { recent_bars, .. }
        | Condition::VolumePivotBreakout { recent_bars, .. }
        | Condition::MaPosition { recent_bars, .. }
        | Condition::MaAlignment { recent_bars, .. }
        | Condition::MaCross { recent_bars, .. }
        | Condition::Rsi { recent_bars, .. }
        | Condition::Macd { recent_bars, .. }
        | Condition::Stochastic { recent_bars, .. }
        | Condition::Bollinger { recent_bars, .. }
        | Condition::Ichimoku { recent_bars, .. }
        | Condition::QuoteWall { recent_bars, .. }
        | Condition::QuoteTotals { recent_bars, .. }
        | Condition::QuoteRatio { recent_bars, .. }
        | Condition::CustomIndicator { recent_bars, .. } => u64::from(*recent_bars),
        Condition::Rank { .. }
        | Condition::MarketCap { .. }
        | Condition::ProgramNetBuy { .. }
        | Condition::WhaleNetBuy { .. }
        | Condition::ViTriggered { .. } => 1,
    }
}

pub fn condition_expr(condition: &Condition) -> Result<String, String> {
    let name = kind_name(condition);
    match condition {
        Condition::QuoteWall { .. } | Condition::QuoteTotals { .. } | Condition::QuoteRatio { .. } => {
            return Err(format!("{name} 조건은 분봉 전용 호가 조건이라 전략 코드로 옮길 수 없습니다"));
        }
        Condition::CustomIndicator { .. } => {
            return Err(format!("{name} 조건은 전략 코드로 옮길 수 없습니다"));
        }
        Condition::Rank { .. } => {
            return Err(format!("{name} 조건은 오늘 전 종목 시세로 매기는 순위라 전략 코드로 옮길 수 없습니다"));
        }
        Condition::VolumePivotBreakout { .. } => {
            return Err(format!("{name} 조건은 앞 봉들 중 거래량이 가장 많은 봉의 고가를 가리키는 값이 전략 언어에 없어 전략 코드로 옮길 수 없습니다"));
        }
        _ => {}
    }
    match period_of(condition) {
        None => return Err(format!("{name} 조건은 그 계열을 저장소에 더하기 전(PR 16)에는 전략 코드로 옮길 수 없습니다")),
        Some(ScreenPeriod::Day) => {}
        Some(period) if is_minute(period) => return Err(format!("{} {name} 조건은 옮기지 않습니다. 전략 코드 변환은 일봉 조건만 지원합니다", period_name(period))),
        Some(period) => return Err(format!("{} {name} 조건은 옮기지 않습니다. 조건검색은 진행 중인 {}으로 판정하고 전략 코드의 tf()는 끝난 봉만 보므로 같은 종목을 고르지 않습니다", period_name(period), period_name(period))),
    }
    Ok(match condition {
        Condition::NewHigh { field, n, .. } => format!("{f} == highest({f}, {n})", f = bar_field(*field)),
        Condition::NewLow { field, n, .. } => format!("{f} == lowest({f}, {n})", f = bar_field(*field)),
        Condition::ValueRange { field, min, max, .. } => within(bar_field(*field), *min, *max),
        Condition::Change { back, min_pct, max_pct, .. } => within(&format!("pct_change(close, {back})"), *min_pct, *max_pct),
        Condition::PriceCompare { left, bar, right, test, .. } => price_compare(*left, *bar, *right, *test)?,
        Condition::NearExtreme { extreme, n, within_pct, .. } => match extreme {
            Extreme::High => format!("(highest(high, {n}) - close) * 100 <= {} * highest(high, {n})", number(*within_pct)),
            Extreme::Low => format!("(close - lowest(low, {n})) * 100 <= {} * lowest(low, {n})", number(*within_pct)),
        },
        Condition::Surge { field, n, times, .. } => {
            let f = match field {
                SurgeField::Volume => "volume",
                SurgeField::TradedValue => "value",
            };
            format!("shift(sum({f}, {n}), 1) > 0 and {f} * {n} >= {} * shift(sum({f}, {n}), 1)", number(*times))
        }
        Condition::VolumePercent { min_pct, .. } => format!("shift(volume, 1) > 0 and volume * 100 >= {} * shift(volume, 1)", number(*min_pct)),
        Condition::MaPosition { field, method, length, side, .. } => compare(price_field(*field), *side, &ma(*method, "close", *length)),
        Condition::MaAlignment { method, lengths, order, .. } => {
            let side = match order {
                MaOrder::Bullish => Side::Above,
                MaOrder::Bearish => Side::Below,
            };
            let parts: Vec<String> = lengths.windows(2).map(|w| compare(&ma(*method, "close", w[0]), side, &ma(*method, "close", w[1]))).collect();
            if parts.is_empty() { format!("defined({})", ma(*method, "close", lengths.first().copied().unwrap_or(1))) } else { parts.join(" and ") }
        }
        Condition::MaCross { method, fast, slow, direction, .. } => match fast {
            Some(fast) => cross(*direction, &ma(*method, "close", *fast), &ma(*method, "close", *slow)),
            None => cross(*direction, "close", &ma(*method, "close", *slow)),
        },
        Condition::Rsi { length, test, .. } => {
            let rsi = format!("rsi(close, {length})");
            match test {
                RsiTest::Range { min, max } => within(&rsi, *min, *max),
                RsiTest::Breakout { value, direction } => cross(*direction, &rsi, &number(*value)),
            }
        }
        Condition::Macd { fast, slow, signal, test, .. } => {
            let line = format!("macd(close, {fast}, {slow}, {signal})");
            let sig = format!("macd_signal(close, {fast}, {slow}, {signal})");
            match test {
                MacdTest::SignalCross { direction } => cross(*direction, &line, &sig),
                MacdTest::ZeroBreakout { direction } => format!("{} and defined(shift({sig}, 1))", cross(*direction, &line, "0")),
                MacdTest::VsSignal { side } => compare(&line, *side, &sig),
            }
        }
        Condition::Stochastic { k, d, smooth, test, .. } => {
            let k_line = format!("stoch_k({k}, {d}, {smooth})");
            let d_line = format!("stoch_d({k}, {d}, {smooth})");
            match test {
                StochasticTest::Cross { direction } => cross(*direction, &k_line, &d_line),
                StochasticTest::Range { min, max } => format!("{} and defined({d_line})", within(&k_line, *min, *max)),
            }
        }
        Condition::Bollinger { length, k, test, .. } => {
            let band = |band: BollingerBand| match band {
                BollingerBand::Upper => format!("bb_upper(close, {length}, {})", number(*k)),
                BollingerBand::Lower => format!("bb_lower(close, {length}, {})", number(*k)),
            };
            match test {
                BollingerTest::Outside { side: Side::Above } => format!("close > {}", band(BollingerBand::Upper)),
                BollingerTest::Outside { side: Side::Below } => format!("close < {}", band(BollingerBand::Lower)),
                BollingerTest::Cross { band: which, direction } => cross(*direction, "close", &band(*which)),
            }
        }
        Condition::Ichimoku { conversion, base, span_b, displacement, test, .. } => {
            let ahead = displacement.saturating_sub(1);
            let span_a = format!("shift(ichimoku_span_a({conversion}, {base}), {ahead})");
            let span_b_line = format!("shift(ichimoku_span_b({span_b}), {ahead})");
            match test {
                IchimokuTest::Cloud { side } => format!("{} and {}", compare("close", *side, &span_a), compare("close", *side, &span_b_line)),
                IchimokuTest::Cross { direction } => format!(
                    "{} and defined(shift({span_a}, 1)) and defined(shift({span_b_line}, 1))",
                    cross(*direction, &format!("ichimoku_conversion({conversion})"), &format!("ichimoku_base({base})"))
                ),
            }
        }
        Condition::Rank { .. }
        | Condition::MarketCap { .. }
        | Condition::ProgramNetBuy { .. }
        | Condition::WhaleNetBuy { .. }
        | Condition::ViTriggered { .. }
        | Condition::VolumePivotBreakout { .. }
        | Condition::QuoteWall { .. }
        | Condition::QuoteTotals { .. }
        | Condition::QuoteRatio { .. }
        | Condition::CustomIndicator { .. } => unreachable!("앞에서 거른다"),
    })
}

fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

const RULE_HEAD: &str = "strategy(\"조건\", period=\"1D\")";
const TIME_STOP: &str = "time_stop(20)";

fn condition_rule(condition: &Condition) -> Result<String, String> {
    let expr = condition_expr(condition)?;
    let recent = recent_of(condition);
    let rule = if recent > 1 { format!("bars_since({expr}) < {recent}") } else { expr };
    match script::compile(&format!("{RULE_HEAD}\nbuy(when={rule})\n{TIME_STOP}\n")) {
        Ok(_) => Ok(rule),
        Err(_) => Err(format!("{} 조건은 값이 전략 코드에 쓸 수 있는 범위를 넘어 옮길 수 없습니다", kind_name(condition))),
    }
}

pub fn convert(screen: &Screen) -> Converted {
    let mut unsupported = Vec::new();
    let mut lines = vec![format!("strategy({}, period=\"1D\")", quoted(if screen.name.is_empty() { "조건식에서 연 전략" } else { &screen.name })), String::new()];
    let kinds: Vec<String> = screen.exclude.iter().map(crate::userdata::wire_name).collect();
    let (static_kinds, status_kinds): (Vec<String>, Vec<String>) = kinds.into_iter().partition(|k| script::builtins::UNIVERSE_KINDS.contains(&k.as_str()));
    if !status_kinds.is_empty() {
        unsupported.push(format!("상태 제외({})는 오늘 지정 상태라 과거 날짜에 쓰면 미래참조이므로 옮기지 않습니다", status_kinds.join(", ")));
    }
    if !screen.markets.is_empty() || !static_kinds.is_empty() {
        let markets: Vec<String> = if screen.markets.is_empty() { vec!["kospi".into(), "kosdaq".into()] } else { screen.markets.iter().map(crate::userdata::wire_name).collect() };
        lines.push(format!("universe(markets={}, exclude={})", quoted(&markets.join("+")), quoted(&static_kinds.join(","))));
        lines.push(String::new());
    }
    let mut translated = 0;
    let mut terms = Vec::new();
    for clause in screen.clauses() {
        let mut names = Vec::new();
        for condition in &screen.conditions[clause] {
            match condition_rule(condition) {
                Ok(rule) => {
                    translated += 1;
                    let name = format!("c{translated}");
                    lines.push(format!("{name} = {rule}"));
                    names.push(name);
                }
                Err(reason) => unsupported.push(reason),
            }
        }
        match names.len() {
            0 => (),
            1 => terms.append(&mut names),
            _ => terms.push(format!("({})", names.join(" or "))),
        }
    }
    if translated > 0 {
        lines.push(String::new());
    }
    let when = if terms.is_empty() { "True".to_string() } else { terms.join(" and ") };
    lines.push(format!("buy(when={when})"));
    lines.push(TIME_STOP.to_string());
    Converted { source: lines.join("\n") + "\n", unsupported, conditions: translated }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use domain::{KstDate, KstTime, Period, TimeOfDay, Venue, Weekday};
    use serde_json::{Value, json};

    use super::*;
    use crate::api::Broker;
    use crate::screener::engine;
    use crate::screener::memory::Edition;
    use crate::screener::rules::parse_screen;
    use crate::screener::summary::{CollectionBasis, CollectionId, MissingSummary, StockSummary, SummaryBatch};
    use crate::screener::Observation;

    fn open_days(from: KstDate, count: usize) -> Vec<KstDate> {
        std::iter::successors(Some(from), |d| Some(d.add_days(1))).filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun)).take(count).collect()
    }

    fn screen(conditions: Vec<Value>) -> Screen {
        serde_json::from_value(json!({"id": "S1", "name": "대조", "markets": [], "exclude": [], "conditions": conditions})).unwrap()
    }

    fn screener_picks(edition: &Edition, store: &crate::screener::store::Store, screen: &Screen) -> BTreeSet<String> {
        let stored_day = edition.last_day().unwrap();
        let at = KstTime::from_kst_civil(stored_day, TimeOfDay::MIDNIGHT);
        let stocks: BTreeMap<_, _> = edition.stock_codes().map(|code| (*code, StockSummary { received_at: at, result: Err(MissingSummary::OtherDate(stored_day)) })).collect();
        let batch = SummaryBatch { id: CollectionId::next(), basis: CollectionBasis { generation: edition.generation(), update_epoch: 1 }, target: stored_day.add_days(1), broker: Broker::Kiwoom, venue: Venue::Krx, started_at: at, completed_at: at, stocks };
        let runnable = parse_screen(screen).unwrap();
        let result = engine::screen(edition, &runnable, &batch, Observation::PreviousOnly(stored_day), store, None, engine::MicroContext::default()).unwrap_or_else(|e| panic!("조건검색 판정 실패: {}", e.into_body().message));
        result.rows.iter().map(|row| row.symbol.0.clone()).collect()
    }

    fn code_picks(edition: &Edition, source: &str) -> BTreeSet<String> {
        let program = script::compile(source).unwrap_or_else(|e| panic!("{source}\n{}", e.iter().map(|d| d.to_string()).collect::<Vec<_>>().join("\n")));
        let Some(script::program::Action::Buy { when, .. }) = program.buy().cloned() else { panic!("buy가 없다") };
        let plan = script::plan::Plan::new(&program);
        let bars = edition.period_bars(Period::Day).unwrap();
        let codes: Vec<String> = edition.stock_codes().map(|c| c.as_str().to_string()).collect();
        let mut picked = BTreeSet::new();
        for (s, code) in codes.iter().enumerate() {
            let range = bars.range(s);
            if range.is_empty() {
                continue;
            }
            let c = crate::backtest_run::columns(bars, range);
            let input = script::exec::Bars::new(&c.open, &c.high, &c.low, &c.close, &c.volume, &c.value).unwrap();
            let mut evaluation = script::exec::Evaluation::new(&program.graph, &program.params, &plan, input);
            evaluation.run().unwrap();
            let last = match evaluation.column(when) {
                Some(script::exec::Column::Condition(v)) => v.last().copied().unwrap_or(false),
                Some(script::exec::Column::Bool(b)) => *b,
                other => panic!("조건이 아니다: {other:?}"),
            };
            if last {
                picked.insert(code.clone());
            }
        }
        picked
    }

    fn cases() -> Vec<(&'static str, Vec<Value>)> {
        let d = |kind: &str, recent: u32, rest: Value| {
            let mut object = rest.as_object().unwrap().clone();
            object.insert("kind".into(), json!(kind));
            object.insert("period".into(), json!("D"));
            object.insert("recentBars".into(), json!(recent));
            Value::Object(object)
        };
        vec![
            ("신고가 종가 20", vec![d("new_high", 1, json!({"field": "close", "n": 20}))]),
            ("신고가 고가 5 최근 3", vec![d("new_high", 3, json!({"field": "high", "n": 5}))]),
            ("신고가 거래량 10 최근 2", vec![d("new_high", 2, json!({"field": "volume", "n": 10}))]),
            ("신고가 거래대금 4", vec![d("new_high", 1, json!({"field": "traded_value", "n": 4}))]),
            ("신저가 저가 4 최근 2", vec![d("new_low", 2, json!({"field": "low", "n": 4}))]),
            ("값 범위 종가", vec![d("value_range", 3, json!({"field": "close", "min": 6000.0, "max": 30000.0}))]),
            ("값 범위 거래량 하한", vec![d("value_range", 1, json!({"field": "volume", "min": 500000.0, "max": null}))]),
            ("등락률 상승", vec![d("change", 2, json!({"back": 2, "minPct": 1.0, "maxPct": null}))]),
            ("등락률 하락", vec![d("change", 1, json!({"back": 5, "minPct": null, "maxPct": -1.0}))]),
            ("고가 근접", vec![d("near_extreme", 1, json!({"extreme": "high", "n": 6, "withinPct": 3.0}))]),
            ("저가 근접", vec![d("near_extreme", 2, json!({"extreme": "low", "n": 10, "withinPct": 5.0}))]),
            ("거래량 급증", vec![d("surge", 2, json!({"field": "volume", "n": 3, "times": 1.2}))]),
            ("거래대금 급증", vec![d("surge", 1, json!({"field": "traded_value", "n": 5, "times": 1.5}))]),
            ("거래량 %", vec![d("volume_percent", 2, json!({"minPct": 150.0}))]),
            ("양봉", vec![d("price_compare", 1, json!({"left": "close", "bar": {"kind": "same"}, "right": "open", "test": {"kind": "above"}}))]),
            ("같은 봉 0.5% 음봉", vec![d("price_compare", 1, json!({"left": "close", "bar": {"kind": "same"}, "right": "open", "test": {"kind": "below_by", "pct": 0.5}}))]),
            ("직전 봉 갭상승", vec![d("price_compare", 1, json!({"left": "open", "bar": {"kind": "previous"}, "right": "close", "test": {"kind": "above_by", "pct": 0.3}}))]),
            ("3봉 전 고가 돌파", vec![d("price_compare", 1, json!({"left": "close", "bar": {"kind": "ago", "bars": 3}, "right": "high", "test": {"kind": "above"}}))]),
            ("최근 3봉 저가 이탈", vec![d("price_compare", 3, json!({"left": "close", "bar": {"kind": "previous"}, "right": "low", "test": {"kind": "below"}}))]),
            ("윗꼬리 없는 봉", vec![d("price_compare", 3, json!({"left": "high", "bar": {"kind": "same"}, "right": "close", "test": {"kind": "equal"}}))]),
            ("시가 이상 전일 이하", vec![d("price_compare", 1, json!({"left": "close", "bar": {"kind": "same"}, "right": "open", "test": {"kind": "at_least"}})), d("price_compare", 1, json!({"left": "low", "bar": {"kind": "previous"}, "right": "high", "test": {"kind": "at_most"}}))]),
            ("이평 위", vec![d("ma_position", 3, json!({"field": "close", "method": "sma", "length": 20, "side": "above"}))]),
            ("이평 아래", vec![d("ma_position", 1, json!({"field": "low", "method": "ema", "length": 10, "side": "below"}))]),
            ("정배열", vec![d("ma_alignment", 1, json!({"method": "ema", "lengths": [5, 20], "order": "bullish"}))]),
            ("역배열", vec![d("ma_alignment", 2, json!({"method": "sma", "lengths": [5, 20, 60], "order": "bearish"}))]),
            ("종가 이평 상향 돌파", vec![d("ma_cross", 5, json!({"method": "sma", "fast": null, "slow": 20, "direction": "up"}))]),
            ("데드크로스", vec![d("ma_cross", 10, json!({"method": "ema", "fast": 5, "slow": 20, "direction": "down"}))]),
            ("RSI 범위", vec![d("rsi", 5, json!({"length": 14, "test": {"kind": "range", "min": null, "max": 45.0}}))]),
            ("RSI 돌파", vec![d("rsi", 10, json!({"length": 14, "test": {"kind": "breakout", "value": 50.0, "direction": "up"}}))]),
            ("MACD 신호선 교차", vec![d("macd", 3, json!({"fast": 6, "slow": 13, "signal": 4, "test": {"kind": "signal_cross", "direction": "up"}}))]),
            ("MACD 0선 하향", vec![d("macd", 10, json!({"fast": 12, "slow": 26, "signal": 9, "test": {"kind": "zero_breakout", "direction": "down"}}))]),
            ("MACD 신호선 위", vec![d("macd", 1, json!({"fast": 12, "slow": 26, "signal": 9, "test": {"kind": "vs_signal", "side": "above"}}))]),
            ("스토캐스틱 교차", vec![d("stochastic", 5, json!({"k": 14, "d": 3, "smooth": 3, "test": {"kind": "cross", "direction": "up"}}))]),
            ("스토캐스틱 범위", vec![d("stochastic", 1, json!({"k": 5, "d": 3, "smooth": 3, "test": {"kind": "range", "min": 20.0, "max": 80.0}}))]),
            ("볼린저 위 이탈", vec![d("bollinger", 3, json!({"length": 20, "k": 1.0, "test": {"kind": "outside", "side": "above"}}))]),
            ("볼린저 아래 이탈", vec![d("bollinger", 5, json!({"length": 10, "k": 1.5, "test": {"kind": "outside", "side": "below"}}))]),
            ("볼린저 위 선 돌파", vec![d("bollinger", 10, json!({"length": 20, "k": 2.0, "test": {"kind": "cross", "band": "upper", "direction": "up"}}))]),
            ("구름 위", vec![d("ichimoku", 1, json!({"conversion": 9, "base": 26, "spanB": 52, "displacement": 26, "test": {"kind": "cloud", "side": "above"}}))]),
            ("전환선 기준선 교차", vec![d("ichimoku", 10, json!({"conversion": 9, "base": 26, "spanB": 52, "displacement": 26, "test": {"kind": "cross", "direction": "up"}}))]),
            ("여러 줄", vec![d("ma_position", 1, json!({"field": "close", "method": "sma", "length": 20, "side": "above"})), d("rsi", 3, json!({"length": 14, "test": {"kind": "range", "min": 40.0, "max": null}}))]),
        ]
    }

    #[test]
    fn a_stock_dropped_from_the_listing_never_shows_in_the_screener() {
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), 300);
        let (_dir, store) = crate::backtest_run::tests::market(24, &days);
        let before = Edition::load(&store).unwrap();
        let picked: BTreeSet<String> = cases().into_iter().flat_map(|(_, conditions)| screener_picks(&before, &store, &screen(conditions))).collect();
        let gone = picked.iter().next().expect("어느 조건이든 고르는 종목이 있다").clone();
        let kept: Vec<_> = (0..24).map(|i| format!("{:06}", 300_000 + i)).filter(|code| *code != gone).map(|code| {
            let code = domain::StockCode::parse(&code).unwrap();
            crate::kiwoom::wire::ScreenerListing { code, name: format!("가상{}", code.as_str()), listed_on: Some(days[0]), excludable_as: vec![], market: crate::api::Market::Kospi, listed_shares: std::num::NonZeroU64::new(1_000_000) }
        }).collect();
        store.replace_listing(&kept).unwrap();
        let after = Edition::load(&store).unwrap();
        assert_eq!(after.stock_codes().count(), 24);
        for (label, conditions) in cases() {
            assert!(!screener_picks(&after, &store, &screen(conditions)).contains(&gone), "{label}: 상장폐지된 {gone}이 조건검색에 나왔다");
        }
    }

    #[test]
    fn each_daily_condition_converts_to_code_that_picks_the_screeners_stocks() {
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), 300);
        let (_dir, store) = crate::backtest_run::tests::market(24, &days);
        let edition = Edition::load(&store).unwrap();
        let mut differing = Vec::new();
        let mut nonempty = 0;
        let mut kinds = BTreeSet::new();
        for (label, conditions) in cases() {
            for c in &conditions {
                kinds.insert(c["kind"].as_str().unwrap().to_string());
            }
            let screen = screen(conditions);
            let converted = convert(&screen);
            assert!(converted.unsupported.is_empty(), "{label}: {:?}", converted.unsupported);
            let (screener, code) = (screener_picks(&edition, &store, &screen), code_picks(&edition, &converted.source));
            if !screener.is_empty() {
                nonempty += 1;
            }
            if screener != code {
                differing.push(format!("{label}: 조건검색 {screener:?} / 코드 {code:?}\n{}", converted.source));
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n\n"));
        assert_eq!(kinds.len(), 16, "일봉으로 옮길 수 있는 조건 종류 16개를 모두 대조한다: {kinds:?}");
        assert!(nonempty >= cases().len() * 2 / 3, "고정 입력이 대부분의 조건에서 종목을 골라야 대조가 의미 있다: {nonempty}");
    }

    #[test]
    fn stocks_with_less_history_than_the_recent_window_are_picked_by_both() {
        const RECENT: usize = 100;
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), 300);
        let history_bars: Vec<usize> = (1..RECENT).chain([days.len(); 4]).collect();
        let (_dir, store) = crate::backtest_run::tests::market_of(&history_bars, &days);
        let edition = Edition::load(&store).unwrap();
        let short: BTreeSet<String> = (0..RECENT - 1).map(|i| format!("{:06}", 300_000 + i)).collect();
        let mut differing = Vec::new();
        let mut kinds = BTreeSet::new();
        let mut kinds_picking_short = BTreeSet::new();
        for (label, mut conditions) in cases() {
            for c in &mut conditions {
                c["recentBars"] = json!(RECENT);
                kinds.insert(c["kind"].as_str().unwrap().to_string());
            }
            let screen = screen(conditions.clone());
            let converted = convert(&screen);
            assert!(converted.unsupported.is_empty(), "{label}: {:?}", converted.unsupported);
            let (screener, code) = (screener_picks(&edition, &store, &screen), code_picks(&edition, &converted.source));
            if screener.iter().any(|c| short.contains(c)) {
                kinds_picking_short.extend(conditions.iter().map(|c| c["kind"].as_str().unwrap().to_string()));
            }
            if screener != code {
                let only_screener: Vec<_> = screener.difference(&code).collect();
                let only_code: Vec<_> = code.difference(&screener).collect();
                differing.push(format!("{label}: 조건검색만 {only_screener:?} / 코드만 {only_code:?}"));
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n"));
        assert_eq!(kinds_picking_short, kinds, "모든 조건 종류에서 이력이 짧은 종목이 골라져야 대조가 의미 있다");
        assert_eq!(kinds.len(), 16);
    }

    #[test]
    fn price_compare_reads_as_code_with_whole_number_percent_factors() {
        let expr = |bar: Value, right: &str, test: Value| {
            let screen = screen(vec![json!({"kind": "price_compare", "period": "D", "recentBars": 1, "left": "close", "bar": bar, "right": right, "test": test})]);
            condition_expr(&screen.conditions[0]).unwrap()
        };
        let same = || json!({"kind": "same"});
        assert_eq!(expr(same(), "open", json!({"kind": "above"})), "close > open");
        assert_eq!(expr(json!({"kind": "previous"}), "high", json!({"kind": "at_least"})), "close >= shift(high, 1)");
        assert_eq!(expr(json!({"kind": "ago", "bars": 3}), "close", json!({"kind": "equal"})), "close == shift(close, 3)");
        assert_eq!(expr(same(), "open", json!({"kind": "above_by", "pct": 5.0})), "(close - open) * 100 >= 5 * open");
        assert_eq!(expr(same(), "open", json!({"kind": "above_by", "pct": 3.3})), "(close - open) * 1000 >= 33 * open");
        assert_eq!(expr(same(), "open", json!({"kind": "below_by", "pct": 0.05})), "(open - close) * 10000 >= 5 * open");
    }

    #[test]
    fn a_condition_whose_code_would_not_run_is_named_and_left_out() {
        let compare = |bar: Value, test: Value| json!({"kind": "price_compare", "period": "D", "recentBars": 1, "left": "close", "bar": bar, "right": "open", "test": test});
        let ago = |bars: u32| compare(json!({"kind": "ago", "bars": bars}), json!({"kind": "above"}));
        let above_by = |pct: f64| compare(json!({"kind": "same"}), json!({"kind": "above_by", "pct": pct}));
        let change = |back: u32| json!({"kind": "change", "period": "D", "recentBars": 1, "back": back, "minPct": 5.0, "maxPct": null});
        let new_high = |n: u32| json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": n});
        for (condition, left_out) in [
            (ago(5000), None),
            (ago(5001), Some("주가 비교 조건은")),
            (ago(u32::MAX), Some("주가 비교 조건은")),
            (above_by(12.345678), None),
            (above_by(3.3333333333333335), Some("주가 비교 조건은")),
            (above_by(1e-306), Some("주가 비교 조건은")),
            (above_by(1e-307), Some("주가 비교 조건은")),
            (change(5001), Some("등락률 조건은")),
            (new_high(5001), Some("신고가 조건은")),
        ] {
            let converted = convert(&screen(vec![condition.clone(), json!({"kind": "change", "period": "D", "recentBars": 1, "back": 1, "minPct": 5.0, "maxPct": null})]));
            assert!(script::compile(&converted.source).is_ok(), "{condition}: {}", converted.source);
            match left_out {
                None => assert_eq!((converted.unsupported.len(), converted.conditions), (0, 2), "{condition}: {:?}", converted.unsupported),
                Some(name) => {
                    assert_eq!((converted.unsupported.len(), converted.conditions), (1, 1), "{condition}: {:?}", converted.unsupported);
                    assert!(converted.unsupported[0].starts_with(name), "{}", converted.unsupported[0]);
                }
            }
        }
    }

    #[test]
    fn candle_colour_matches_the_one_bar_average_of_the_close() {
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), 300);
        let (_dir, store) = crate::backtest_run::tests::market(24, &days);
        let edition = Edition::load(&store).unwrap();
        for (test, side) in [("above", "below"), ("below", "above")] {
            let candle = screen(vec![json!({"kind": "price_compare", "period": "D", "recentBars": 1, "left": "close", "bar": {"kind": "same"}, "right": "open", "test": {"kind": test}})]);
            let average = screen(vec![json!({"kind": "ma_position", "period": "D", "recentBars": 1, "field": "open", "method": "sma", "length": 1, "side": side})]);
            let picked = screener_picks(&edition, &store, &candle);
            assert!(!picked.is_empty());
            assert_eq!(picked, screener_picks(&edition, &store, &average), "{test}");
        }
    }

    #[test]
    fn conditions_that_need_later_features_are_named_and_left_out() {
        let screen: Screen = serde_json::from_value(json!({"id": "S1", "name": "가\"나", "markets": ["kosdaq"], "exclude": [], "conditions": [
            {"kind": "new_high", "period": "W", "recentBars": 1, "field": "close", "n": 5},
            {"kind": "surge", "period": "5m", "recentBars": 2, "field": "volume", "n": 20, "times": 3.0},
            {"kind": "market_cap", "min": 1e11, "max": null},
            {"kind": "program_net_buy", "days": 5, "minMillionWon": 100.0, "maxMillionWon": null},
            {"kind": "whale_net_buy", "days": 5, "minMillionWon": 100.0, "maxMillionWon": null},
            {"kind": "vi_triggered", "days": 5, "minCount": 1},
            {"kind": "quote_wall", "period": "5m", "recentBars": 1, "side": "ask", "basis": "same", "test": "fresh_reach", "minWallWon": 100_000_000},
            {"kind": "quote_totals", "period": "5m", "recentBars": 1, "mode": "to_buy", "minRatio": 1.5, "minTotalWon": null},
            {"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "breakout", "value": 2.0, "direction": "up"}, "minTotalWon": null},
            {"kind": "rsi", "period": "D", "recentBars": 1, "length": 14, "test": {"kind": "range", "min": null, "max": 30.0}}
        ]})).unwrap();
        let converted = convert(&screen);
        assert_eq!(converted.conditions, 1);
        assert_eq!(converted.unsupported.len(), 9, "{:?}", converted.unsupported);
        assert!(converted.unsupported[0].contains("주봉 신고가 조건은 옮기지 않습니다"), "{}", converted.unsupported[0]);
        assert!(converted.unsupported[1].contains("5분봉 급증 조건은 옮기지 않습니다"), "{}", converted.unsupported[1]);
        assert!(converted.unsupported[2].contains("시가총액"));
        assert!(converted.unsupported[6].contains("호가벽 도달"), "{}", converted.unsupported[6]);
        assert!(converted.unsupported[7].contains("호가 총잔량 우위"), "{}", converted.unsupported[7]);
        assert_eq!(converted.unsupported[8], "호가비 조건은 분봉 전용 호가 조건이라 전략 코드로 옮길 수 없습니다");
        assert_eq!(converted.source, "strategy(\"가\\\"나\", period=\"1D\")\n\nuniverse(markets=\"kosdaq\", exclude=\"\")\n\nc1 = defined(rsi(close, 14)) and rsi(close, 14) <= 30\n\nbuy(when=c1)\ntime_stop(20)\n");
        script::compile(&converted.source).unwrap();
        let empty = convert(&screen_of_nothing());
        assert_eq!(empty.source, "strategy(\"빈 조건식\", period=\"1D\")\n\nbuy(when=True)\ntime_stop(20)\n");
    }

    #[test]
    fn a_rank_condition_is_named_and_left_out_of_the_code() {
        let screen: Screen = serde_json::from_value(json!({"id": "S6", "name": "순위", "markets": [], "exclude": [], "conditions": [
            {"kind": "rank", "by": "gain", "within": 20},
            {"kind": "rsi", "period": "D", "recentBars": 1, "length": 14, "test": {"kind": "range", "min": null, "max": 30.0}}
        ]})).unwrap();
        let converted = convert(&screen);
        assert_eq!(converted.conditions, 1);
        assert_eq!(converted.unsupported.len(), 1, "{:?}", converted.unsupported);
        assert!(converted.unsupported[0].contains("상승률 순위 조건은"), "{}", converted.unsupported[0]);
        script::compile(&converted.source).unwrap();
    }

    #[test]
    fn the_volume_pivot_breakout_is_named_and_left_out_of_the_code() {
        let screen: Screen = serde_json::from_value(json!({"id": "S5", "name": "기준봉", "markets": [], "exclude": [], "conditions": [
            {"kind": "volume_pivot_breakout", "period": "D", "recentBars": 1, "n": 4}
        ]})).unwrap();
        let converted = convert(&screen);
        assert_eq!(converted.conditions, 0);
        assert_eq!(converted.unsupported.len(), 1, "{:?}", converted.unsupported);
        assert!(converted.unsupported[0].contains("거래량 기준봉 고가 돌파 조건은"), "{}", converted.unsupported[0]);
        script::compile(&converted.source).unwrap();
    }

    #[test]
    fn market_and_kind_ranges_become_a_universe_and_status_exclusions_are_named() {
        let screen: Screen = serde_json::from_value(json!({"id": "S3", "name": "범위", "markets": [], "exclude": ["etf", "spac", "managed", "trading_halted"], "conditions": []})).unwrap();
        let converted = convert(&screen);
        assert_eq!(converted.source, "strategy(\"범위\", period=\"1D\")\n\nuniverse(markets=\"kospi+kosdaq\", exclude=\"etf,spac\")\n\nbuy(when=True)\ntime_stop(20)\n");
        assert_eq!(converted.unsupported, ["상태 제외(managed, trading_halted)는 오늘 지정 상태라 과거 날짜에 쓰면 미래참조이므로 옮기지 않습니다"]);
        script::compile(&converted.source).unwrap();
        let only_status: Screen = serde_json::from_value(json!({"id": "S4", "name": "상태만", "markets": [], "exclude": ["managed"], "conditions": []})).unwrap();
        assert!(!convert(&only_status).source.contains("universe"));
    }

    fn joined(conditions: Vec<Value>, or_with_previous: &[u32]) -> Screen {
        let mut screen = screen(conditions);
        screen.or_with_previous = or_with_previous.to_vec();
        screen
    }

    #[test]
    fn or_groups_convert_to_code_that_picks_the_screeners_stocks_even_where_values_are_missing() {
        const RECENT: usize = 100;
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), 300);
        let history_bars: Vec<usize> = (1..RECENT).chain([days.len(); 24]).collect();
        let (_dir, store) = crate::backtest_run::tests::market_of(&history_bars, &days);
        let edition = Edition::load(&store).unwrap();
        let pool: Vec<Value> = cases().into_iter().filter(|(_, conditions)| conditions.len() == 1).map(|(_, mut conditions)| conditions.remove(0)).collect();
        let mut differing = Vec::new();
        let (mut widened, mut short_picked) = (0, 0);
        for first in 0..pool.len() {
            for step in [1, 7, 19] {
                let conditions: Vec<Value> = [0, step, step + 5].iter().map(|offset| pool[(first + offset) % pool.len()].clone()).collect();
                for or_with_previous in [vec![1], vec![2], vec![1, 2]] {
                    let screen = joined(conditions.clone(), &or_with_previous);
                    let converted = convert(&screen);
                    assert_eq!((converted.unsupported.len(), converted.conditions), (0, 3), "{:?}", converted.unsupported);
                    let (screener, code) = (screener_picks(&edition, &store, &screen), code_picks(&edition, &converted.source));
                    if screener != code {
                        let only_screener: Vec<_> = screener.difference(&code).collect();
                        let only_code: Vec<_> = code.difference(&screener).collect();
                        differing.push(format!("{}: 조건검색만 {only_screener:?} / 코드만 {only_code:?}", converted.source));
                    }
                    widened += usize::from(screener.len() > screener_picks(&edition, &store, &joined(conditions.clone(), &[])).len());
                    short_picked += usize::from(screener.iter().any(|code| code.as_str() < "300099"));
                }
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n"));
        assert!(widened > 100 && short_picked > 50, "{widened} {short_picked}");
    }

    #[test]
    fn a_group_keeps_its_parentheses_only_while_two_of_its_conditions_translate() {
        let change = |back: u32| json!({"kind": "change", "period": "D", "recentBars": 1, "back": back, "minPct": 5.0, "maxPct": null});
        let rank = || json!({"kind": "rank", "by": "gain", "within": 20});
        let when = |conditions: Vec<Value>, or_with_previous: &[u32]| {
            let converted = convert(&joined(conditions, or_with_previous));
            assert!(script::compile(&converted.source).is_ok(), "{}", converted.source);
            let line = converted.source.lines().find_map(|line| line.strip_prefix("buy(when=")?.strip_suffix(')')).unwrap().to_owned();
            (line, converted.conditions, converted.unsupported.len())
        };
        assert_eq!(when(vec![change(1), change(2), change(3)], &[1]), ("(c1 or c2) and c3".to_owned(), 3, 0));
        assert_eq!(when(vec![change(1), change(2), change(3)], &[2]), ("c1 and (c2 or c3)".to_owned(), 3, 0));
        assert_eq!(when(vec![change(1), change(2), change(3)], &[1, 2]), ("(c1 or c2 or c3)".to_owned(), 3, 0));
        assert_eq!(when(vec![change(1), rank(), change(3)], &[1, 2]), ("(c1 or c2)".to_owned(), 2, 1));
        assert_eq!(when(vec![change(1), rank(), change(3)], &[1]), ("c1 and c2".to_owned(), 2, 1));
        assert_eq!(when(vec![rank(), rank(), change(3)], &[1]), ("c1".to_owned(), 1, 2));
        assert_eq!(when(vec![rank(), rank()], &[1]), ("True".to_owned(), 0, 2));
    }

    fn screen_of_nothing() -> Screen {
        serde_json::from_value(json!({"id": "S2", "name": "빈 조건식", "markets": [], "exclude": [], "conditions": []})).unwrap()
    }
}
