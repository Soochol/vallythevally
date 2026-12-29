use std::collections::BTreeMap;

use sha2::{Digest, Sha256};

use super::custom::{self, IndicatorSources};
use super::period::{is_minute, period_name};
use super::shared::judged;
use super::writing::{Setting, Span, Writing};
use crate::strategies::{LeftOutCondition, MAX_LEFT_OUT_REASON_CHARS};
use crate::api::{BarField, Bound, BollingerBand, BollingerTest, Condition, Direction, ExcludeKind, Extreme, IchimokuTest, MacdTest, MaOrder, PriceCompareBar, PriceCompareTest, PriceField, RsiTest, Screen, ScreenPeriod, ScreenRankBy, Side, StochasticTest, SurgeField};

#[derive(Debug, Clone, PartialEq)]
pub struct Converted {
    pub source: Option<String>,
    pub left_out: Vec<LeftOutCondition>,
    pub conditions: usize,
}

fn left_out(condition: Option<usize>, reason: impl AsRef<str>) -> LeftOutCondition {
    let reason = reason.as_ref();
    let reason = match reason.char_indices().nth(MAX_LEFT_OUT_REASON_CHARS) {
        Some(_) => reason.chars().take(MAX_LEFT_OUT_REASON_CHARS - 1).chain(['…']).collect(),
        None => reason.to_owned(),
    };
    LeftOutCondition { condition: condition.map(|at| at as u32 + 1), reason }
}

pub fn fingerprint(screen: &Screen, sources: &IndicatorSources) -> String {
    let none = BTreeMap::new();
    let indicators = match sources {
        IndicatorSources::Account(owned) => owned,
        IndicatorSources::SignedOut => &none,
    };
    let conditions: Vec<_> = screen.conditions.iter().map(judged).collect();
    let read = (&screen.markets, &screen.exclude, &conditions, &screen.or_with_previous, indicators);
    let bytes = serde_json::to_vec(&read).expect("조건식은 언제나 직렬화된다");
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(super) fn bar_field(field: BarField) -> &'static str {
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

const BARS: Span = Span(1.0, 5000.0);
const LEVEL: Span = Span(0.0, 100.0);
const CHANGE_PERCENT: Span = Span(-100.0, 1000.0);
const GAP_PERCENT: Span = Span(0.0, 100.0);
const VOLUME_PERCENT: Span = Span(0.0, 10_000.0);
const TIMES: Span = Span(0.0, 100.0);
const BAND_WIDTH: Span = Span(0.0, 10.0);
const COLLECTED_DAYS: Span = Span(1.0, 60.0);
const MILLIONS: Span = Span(-10_000_000.0, 10_000_000.0);
const VI_TIMES: Span = Span(1.0, 1000.0);
const MARKET_CAP: Span = Span(0.0, 10_000_000_000_000_000.0);
const MILLION_DECIMALS: usize = 6;
const HAS_COLLECTED_ROW: &str = "defined(program_net) or defined(whale_net) or defined(vi_count)";

fn value_span(field: BarField) -> Span {
    match field {
        BarField::Open | BarField::High | BarField::Low | BarField::Close => Span(0.0, 10_000_000.0),
        BarField::Volume => Span(0.0, 10_000_000_000.0),
        BarField::TradedValue => Span(0.0, 100_000_000_000_000.0),
    }
}

fn ratio(w: &mut Writing, condition: &Condition, left: &str, unit: u32, op: &str, setting: Setting<'_>, right: &str) -> Result<String, String> {
    w.ratio(left, unit, op, setting, right)
        .ok_or_else(|| format!("{} 조건은 값의 숫자가 8자리를 넘어 코드로 옮길 수 없습니다", kind_name(condition)))
}

fn price_compare(w: &mut Writing, condition: &Condition, left: PriceField, bar: PriceCompareBar, right: PriceField, test: PriceCompareTest) -> Result<String, String> {
    let left = price_field(left);
    let right = match bar {
        PriceCompareBar::Same => price_field(right).to_string(),
        PriceCompareBar::Previous => w.term("기준", format!("shift({}, 1)", price_field(right))),
        PriceCompareBar::Ago { bars } => {
            let bars = w.number("봉_전", f64::from(bars), BARS);
            w.term("기준", format!("shift({}, {bars})", price_field(right)))
        }
    };
    let by = |w: &mut Writing, gap: String, pct: f64| {
        let gap = w.grouped("차이", gap);
        ratio(w, condition, &gap, 100, ">=", Setting { name: "비율", value: pct, span: GAP_PERCENT }, &right)
    };
    Ok(match test {
        PriceCompareTest::Above => format!("{left} > {right}"),
        PriceCompareTest::AtLeast => format!("{left} >= {right}"),
        PriceCompareTest::Below => format!("{left} < {right}"),
        PriceCompareTest::AtMost => format!("{left} <= {right}"),
        PriceCompareTest::Equal => format!("{left} == {right}"),
        PriceCompareTest::AboveBy { pct } => by(w, format!("{left} - {right}"), pct)?,
        PriceCompareTest::BelowBy { pct } => by(w, format!("{right} - {left}"), pct)?,
    })
}

fn ma(method: indicators::MaMethod, x: &str, n: &str) -> String {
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

fn within(w: &mut Writing, value: &str, min: Bound, max: Bound, span: Span) -> String {
    let mut parts = Vec::new();
    if min.0.is_none() && max.0.is_none() {
        parts.push(format!("defined({value})"));
    }
    if let Some(lo) = min.0 {
        parts.push(format!("{value} >= {}", w.number("최소", lo, span)));
    }
    if let Some(hi) = max.0 {
        parts.push(format!("{value} <= {}", w.number("최대", hi, span)));
    }
    parts.join(" and ")
}

fn collected_sum(w: &mut Writing, series: &str, name: &str, days: &str) -> String {
    let collected = format!("{series} if defined({series}) else 0");
    if !w.is_strategy() {
        return w.term(name, format!("sum({collected}, {days})"));
    }
    let day = w.statement("day", collected);
    w.statement("sum", format!("sum({day}, {days}) if defined(sum({day}, {days})) else cum({day})"))
}

fn net_buy(w: &mut Writing, condition: &Condition, series: &str, days: u32, min: Bound, max: Bound) -> Result<String, String> {
    let days = w.number("기간", f64::from(days), COLLECTED_DAYS);
    let present = if w.is_strategy() {
        format!("bars_since({HAS_COLLECTED_ROW}) < {days}")
    } else {
        w.term("자료_있음", format!("count(defined({series}), {days}) > 0"))
    };
    let bounds: Vec<(&str, &str, f64)> = [(">=", "최소", min), ("<=", "최대", max)].into_iter().filter_map(|(op, name, bound)| bound.0.map(|million| (op, name, million))).collect();
    let mut parts = vec![present];
    if bounds.is_empty() && w.is_strategy() {
        return Ok(parts.remove(0));
    }
    let total = collected_sum(w, series, "순매수", &days);
    for (op, name, million) in bounds {
        if million.to_string().split_once('.').is_some_and(|(_, fraction)| fraction.len() > MILLION_DECIMALS) {
            return Err(format!("{} 조건은 금액이 원 단위보다 잘게 나뉘어 코드로 옮길 수 없습니다", kind_name(condition)));
        }
        parts.push(format!("{total} {op} round({} * 1000000)", w.number(name, million, MILLIONS)));
    }
    Ok(parts.join(" and "))
}

pub(super) fn kind_name(condition: &Condition) -> &'static str {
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

pub(super) fn period_of(condition: &Condition) -> Option<ScreenPeriod> {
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

pub(super) fn recent_of(condition: &Condition) -> u64 {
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

fn writable(condition: &Condition) -> Result<(), String> {
    let name = kind_name(condition);
    if let Some(reason) = unwritable(condition) {
        return Err(reason);
    }
    match period_of(condition) {
        Some(period) if is_minute(period) => Err(format!("{} {name} 조건은 옮기지 않습니다. 전략 코드 변환은 분봉 조건을 지원하지 않습니다", period_name(period))),
        _ => Ok(()),
    }
}

fn up_to_that_day(period: Option<ScreenPeriod>, expr: String) -> String {
    let code = match period {
        Some(ScreenPeriod::Week) => "1W",
        Some(ScreenPeriod::Month) => "1M",
        _ => return expr,
    };
    format!("tf(\"{code}\", {expr}, current=True)")
}

fn unwritable(condition: &Condition) -> Option<String> {
    let name = kind_name(condition);
    match condition {
        Condition::QuoteWall { .. } | Condition::QuoteTotals { .. } | Condition::QuoteRatio { .. } => Some(format!("{name} 조건은 분봉 전용 호가 조건이라 전략 코드로 옮길 수 없습니다")),
        Condition::Rank { .. } => Some(format!("{name} 조건은 오늘 전 종목 시세로 매기는 순위라 전략 코드로 옮길 수 없습니다")),
        Condition::VolumePivotBreakout { .. } => Some(format!("{name} 조건은 앞 봉들 중 거래량이 가장 많은 봉의 고가를 가리키는 값이 전략 언어에 없어 전략 코드로 옮길 수 없습니다")),
        _ => None,
    }
}

pub(super) fn written(condition: &Condition, w: &mut Writing) -> Result<String, String> {
    Ok(match condition {
        Condition::NewHigh { field, n, .. } => {
            let n = w.number("기간", f64::from(*n), BARS);
            format!("{f} == highest({f}, {n})", f = bar_field(*field))
        }
        Condition::NewLow { field, n, .. } => {
            let n = w.number("기간", f64::from(*n), BARS);
            format!("{f} == lowest({f}, {n})", f = bar_field(*field))
        }
        Condition::ValueRange { field, min, max, .. } => within(w, bar_field(*field), *min, *max, value_span(*field)),
        Condition::Change { back, min_pct, max_pct, .. } => {
            let back = w.number("봉_전", f64::from(*back), BARS);
            let from = w.term("앞_종가", format!("shift(close, {back})"));
            if min_pct.0.is_none() && max_pct.0.is_none() {
                return Ok(format!("defined({from})"));
            }
            let change = w.grouped("변화", format!("close - {from}"));
            let mut parts = Vec::new();
            for (op, name, bound) in [(">=", "최소_등락률", min_pct), ("<=", "최대_등락률", max_pct)] {
                if let Some(pct) = bound.0 {
                    parts.push(ratio(w, condition, &change, 100, op, Setting { name, value: pct, span: CHANGE_PERCENT }, &from)?);
                }
            }
            parts.join(" and ")
        }
        Condition::PriceCompare { left, bar, right, test, .. } => price_compare(w, condition, *left, *bar, *right, *test)?,
        Condition::NearExtreme { extreme, n, within_pct, .. } => {
            let n = w.number("기간", f64::from(*n), BARS);
            let (bound, gap) = match extreme {
                Extreme::High => {
                    let top = w.term("최고가", format!("highest(high, {n})"));
                    let gap = format!("({top} - close)");
                    (top, gap)
                }
                Extreme::Low => {
                    let bottom = w.term("최저가", format!("lowest(low, {n})"));
                    let gap = format!("(close - {bottom})");
                    (bottom, gap)
                }
            };
            ratio(w, condition, &gap, 100, "<=", Setting { name: "거리", value: *within_pct, span: GAP_PERCENT }, &bound)?
        }
        Condition::Surge { field, n, times, .. } => {
            let f = match field {
                SurgeField::Volume => "volume",
                SurgeField::TradedValue => "value",
            };
            let n = w.number("기간", f64::from(*n), BARS);
            let before = w.term("직전_합", format!("shift(sum({f}, {n}), 1)"));
            let surged = ratio(w, condition, &format!("{f} * {n}"), 1, ">=", Setting { name: "배수", value: *times, span: TIMES }, &before)?;
            format!("{before} > 0 and {surged}")
        }
        Condition::VolumePercent { min_pct, .. } => {
            let before = w.term("직전_거래량", "shift(volume, 1)".to_owned());
            let grown = ratio(w, condition, "volume", 100, ">=", Setting { name: "비율", value: *min_pct, span: VOLUME_PERCENT }, &before)?;
            format!("{before} > 0 and {grown}")
        }
        Condition::MaPosition { field, method, length, side, .. } => {
            let length = w.number("길이", f64::from(*length), BARS);
            let average = w.term("이평", ma(*method, "close", &length));
            compare(price_field(*field), *side, &average)
        }
        Condition::MaAlignment { method, lengths, order, .. } => {
            let side = match order {
                MaOrder::Bullish => Side::Above,
                MaOrder::Bearish => Side::Below,
            };
            let numbers: Vec<String> = lengths.iter().enumerate().map(|(at, &length)| w.number(&format!("길이{}", at + 1), f64::from(length), BARS)).collect();
            let averages: Vec<String> = numbers.iter().enumerate().map(|(at, length)| w.term(&format!("이평{}", at + 1), ma(*method, "close", length))).collect();
            let parts: Vec<String> = averages.windows(2).map(|pair| compare(&pair[0], side, &pair[1])).collect();
            if parts.is_empty() { format!("defined({})", averages.first().cloned().unwrap_or_else(|| ma(*method, "close", "1"))) } else { parts.join(" and ") }
        }
        Condition::MaCross { method, fast, slow, direction, .. } => match fast {
            Some(fast) => {
                let fast = w.number("단기", f64::from(*fast), BARS);
                let slow = w.number("장기", f64::from(*slow), BARS);
                let fast = w.term("단기선", ma(*method, "close", &fast));
                let slow = w.term("장기선", ma(*method, "close", &slow));
                cross(*direction, &fast, &slow)
            }
            None => {
                let slow = w.number("길이", f64::from(*slow), BARS);
                let slow = w.term("이평", ma(*method, "close", &slow));
                cross(*direction, "close", &slow)
            }
        },
        Condition::Rsi { length, test, .. } => {
            let length = w.number("길이", f64::from(*length), BARS);
            let rsi = w.term("RSI값", format!("rsi(close, {length})"));
            match test {
                RsiTest::Range { min, max } => within(w, &rsi, *min, *max, LEVEL),
                RsiTest::Breakout { value, direction } => {
                    let level = w.number("기준값", *value, LEVEL);
                    cross(*direction, &rsi, &level)
                }
            }
        }
        Condition::Macd { fast, slow, signal, test, .. } => {
            let fast = w.number("단기", f64::from(*fast), BARS);
            let slow = w.number("장기", f64::from(*slow), BARS);
            let signal = w.number("신호", f64::from(*signal), BARS);
            let line = w.term("MACD선", format!("macd(close, {fast}, {slow}, {signal})"));
            let sig = w.term("신호선", format!("macd_signal(close, {fast}, {slow}, {signal})"));
            match test {
                MacdTest::SignalCross { direction } => cross(*direction, &line, &sig),
                MacdTest::ZeroBreakout { direction } => format!("{} and defined(shift({sig}, 1))", cross(*direction, &line, "0")),
                MacdTest::VsSignal { side } => compare(&line, *side, &sig),
            }
        }
        Condition::Stochastic { k, d, smooth, test, .. } => {
            let k = w.number("K기간", f64::from(*k), BARS);
            let d = w.number("D기간", f64::from(*d), BARS);
            let smooth = w.number("평활", f64::from(*smooth), BARS);
            let k_line = w.term("K선", format!("stoch_k({k}, {d}, {smooth})"));
            let d_line = w.term("D선", format!("stoch_d({k}, {d}, {smooth})"));
            match test {
                StochasticTest::Cross { direction } => cross(*direction, &k_line, &d_line),
                StochasticTest::Range { min, max } => {
                    let inside = within(w, &k_line, *min, *max, LEVEL);
                    format!("{inside} and defined({d_line})")
                }
            }
        }
        Condition::Bollinger { length, k, test, .. } => {
            let length = w.number("길이", f64::from(*length), BARS);
            let width = w.number("배수", *k, BAND_WIDTH);
            let mut band = |band: BollingerBand| match band {
                BollingerBand::Upper => w.term("상단", format!("bb_upper(close, {length}, {width})")),
                BollingerBand::Lower => w.term("하단", format!("bb_lower(close, {length}, {width})")),
            };
            match test {
                BollingerTest::Outside { side: Side::Above } => format!("close > {}", band(BollingerBand::Upper)),
                BollingerTest::Outside { side: Side::Below } => format!("close < {}", band(BollingerBand::Lower)),
                BollingerTest::Cross { band: which, direction } => cross(*direction, "close", &band(*which)),
            }
        }
        Condition::Ichimoku { conversion, base, span_b, displacement, test, .. } => {
            let conversion = w.number("전환", f64::from(*conversion), BARS);
            let base = w.number("기준", f64::from(*base), BARS);
            let span_b = w.number("선행B", f64::from(*span_b), BARS);
            let ahead = w.one_less("변위", *displacement, BARS);
            let span_a = w.term("선행스팬A", format!("shift(ichimoku_span_a({conversion}, {base}), {ahead})"));
            let span_b = w.term("선행스팬B", format!("shift(ichimoku_span_b({span_b}), {ahead})"));
            match test {
                IchimokuTest::Cloud { side } => format!("{} and {}", compare("close", *side, &span_a), compare("close", *side, &span_b)),
                IchimokuTest::Cross { direction } => {
                    let turn = w.term("전환선", format!("ichimoku_conversion({conversion})"));
                    let pivot = w.term("기준선", format!("ichimoku_base({base})"));
                    format!("{} and defined(shift({span_a}, 1)) and defined(shift({span_b}, 1))", cross(*direction, &turn, &pivot))
                }
            }
        }
        Condition::MarketCap { min, max } => within(w, "market_cap", *min, *max, MARKET_CAP),
        Condition::ProgramNetBuy { days, min_million_won, max_million_won } => net_buy(w, condition, "program_net", *days, *min_million_won, *max_million_won)?,
        Condition::WhaleNetBuy { days, min_million_won, max_million_won } => net_buy(w, condition, "whale_net", *days, *min_million_won, *max_million_won)?,
        Condition::ViTriggered { days, min_count } => {
            let days = w.number("기간", f64::from(*days), COLLECTED_DAYS);
            let total = collected_sum(w, "vi_count", "발동_횟수", &days);
            format!("{total} >= {}", w.number("횟수", f64::from(*min_count), VI_TIMES))
        }
        Condition::Rank { .. }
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

fn source_of<'a>(sources: &'a IndicatorSources, id: &str) -> Result<&'a str, String> {
    let IndicatorSources::Account(owned) = sources else {
        return Err("내 지표 조건은 로그인해야 옮길 수 있습니다".to_owned());
    };
    owned.get(id).map(String::as_str).ok_or_else(|| "내 지표를 찾을 수 없습니다. 지운 지표라면 되살리거나 이 조건을 빼세요".to_owned())
}

fn recently(expr: String, recent: u64) -> String {
    if recent > 1 { format!("bars_since({expr}) < {recent}") } else { expr }
}

fn custom_failure(why: impl std::fmt::Display) -> String {
    format!("내 지표 조건을 옮길 수 없습니다. {why}")
}

fn written_lines(condition: &Condition, name: &str, sources: &IndicatorSources) -> Result<Vec<String>, String> {
    if let Condition::CustomIndicator { period, recent_bars, indicator_id, output, test, params, .. } = condition
        && !is_minute(*period)
    {
        let recent = u64::from(*recent_bars);
        let spec = custom::spec(*period, recent, indicator_id, output, test, params)?;
        let source = source_of(sources, indicator_id)?;
        let prefix = format!("{name}_");
        let judged = |condition: &str, bars_to_require: Option<u64>| {
            let judged = recently(condition.to_owned(), recent);
            match bars_to_require {
                Some(bars) => format!("defined(shift(close, {})) and {judged}", bars - 1),
                None => judged,
            }
        };
        let (statements, expr) = if *period == ScreenPeriod::Day {
            let inlined = script::inline::inline(source, &spec.rule, &spec.params, &prefix).map_err(custom_failure)?;
            let expr = judged(&inlined.condition, inlined.bars_to_require);
            (inlined.statements, expr)
        } else {
            let wrapped = script::inline::inline_function(source, &spec.rule, &spec.params, &prefix, judged).map_err(custom_failure)?;
            (wrapped.statements, up_to_that_day(Some(*period), wrapped.call))
        };
        let mut lines: Vec<String> = statements.lines().map(str::to_owned).collect();
        lines.push(format!("{name} = {expr}"));
        return Ok(lines);
    }
    writable(condition)?;
    let mut writing = Writing::strategy(name);
    let expr = written(condition, &mut writing)?;
    let expr = up_to_that_day(period_of(condition), recently(expr, recent_of(condition)));
    Ok(writing.finish(name, &expr).lines().map(str::to_owned).collect())
}

const UNRUNNABLE_INDICATOR: &str = "이 지표의 코드는 전략 코드에서 그대로 계산할 수 없습니다.";

struct Term {
    name: String,
    lines: Vec<String>,
}

fn assembled(head: &[String], groups: &[Vec<Term>]) -> String {
    let mut lines = head.to_vec();
    lines.extend(groups.iter().flatten().flat_map(|term| term.lines.iter().cloned()));
    let when: Vec<String> = groups
        .iter()
        .filter_map(|group| match group.as_slice() {
            [] => None,
            [only] => Some(only.name.clone()),
            many => Some(format!("({})", many.iter().map(|term| term.name.as_str()).collect::<Vec<_>>().join(" or "))),
        })
        .collect();
    lines.push(String::new());
    lines.push(format!("buy(when={})", when.join(" and ")));
    lines.push(TIME_STOP.to_string());
    lines.join("\n") + "\n"
}

fn term(condition: &Condition, name: String, sources: &IndicatorSources) -> Result<Term, String> {
    let lines = written_lines(condition, &name, sources)?;
    let alone = [Vec::from([Term { name: name.clone(), lines: lines.clone() }])];
    match script::compile(&assembled(&[RULE_HEAD.to_string()], &alone)) {
        Ok(_) => Ok(Term { name, lines }),
        Err(diagnostics) => Err(match condition {
            Condition::CustomIndicator { .. } => custom_failure(diagnostics.first().map(|diagnostic| diagnostic.message.as_str()).filter(|message| !message.contains(&format!("{name}_"))).unwrap_or(UNRUNNABLE_INDICATOR)),
            _ => format!("{} 조건은 값이 전략 코드에 쓸 수 있는 범위를 넘어 옮길 수 없습니다", kind_name(condition)),
        }),
    }
}

fn exclude_label(kind: ExcludeKind) -> &'static str {
    match kind {
        ExcludeKind::Etf => "ETF",
        ExcludeKind::Preferred => "우선주",
        ExcludeKind::Reit => "리츠",
        ExcludeKind::Spac => "스팩",
        ExcludeKind::Etn => "ETN",
        ExcludeKind::Infrastructure => "인프라",
        ExcludeKind::MutualFund => "뮤추얼펀드",
        ExcludeKind::Managed => "관리종목",
        ExcludeKind::InvestmentCautionAlert => "투자주의환기종목",
        ExcludeKind::InvestmentWarning => "투자경고",
        ExcludeKind::InvestmentDanger => "투자위험",
        ExcludeKind::InvestmentCaution => "투자주의",
        ExcludeKind::ShortTermOverheated => "단기과열",
        ExcludeKind::TradingHalted => "거래정지",
    }
}

const PARTIAL_OR_GROUP: &str = "같은 '또는' 묶음에서 옮긴 조건만 보므로 조건식보다 적게 고를 수 있습니다";

pub fn convert(screen: &Screen, sources: &IndicatorSources) -> Converted {
    let mut skipped = Vec::new();
    let mut head = vec![format!("strategy({}, period=\"1D\")", quoted(if screen.name.is_empty() { "조건식에서 연 전략" } else { &screen.name })), String::new()];
    let (static_kinds, status_kinds): (Vec<ExcludeKind>, Vec<ExcludeKind>) = screen.exclude.iter().copied().partition(|kind| script::builtins::UNIVERSE_KINDS.contains(&crate::userdata::wire_name(kind).as_str()));
    if !status_kinds.is_empty() {
        let labels: Vec<&str> = status_kinds.into_iter().map(exclude_label).collect();
        skipped.push(left_out(None, format!("{} 제외는 오늘 지정된 상태라 지난 날에 적용하면 결과가 달라져 옮기지 않았습니다", labels.join("·"))));
    }
    if !screen.markets.is_empty() || !static_kinds.is_empty() {
        let markets: Vec<String> = if screen.markets.is_empty() { vec!["kospi".into(), "kosdaq".into()] } else { screen.markets.iter().map(crate::userdata::wire_name).collect() };
        let exclude: Vec<String> = static_kinds.iter().map(crate::userdata::wire_name).collect();
        head.push(format!("universe(markets={}, exclude={})", quoted(&markets.join("+")), quoted(&exclude.join(","))));
        head.push(String::new());
    }
    let mut translated = 0;
    let mut groups: Vec<Vec<Term>> = Vec::new();
    for clause in screen.clauses() {
        groups.push(Vec::new());
        let grouped = clause.len() > 1;
        let mut reasons = Vec::new();
        for at in clause {
            let condition = &screen.conditions[at];
            match term(condition, format!("c{}", translated + 1), sources) {
                Ok(term) => {
                    let group = groups.len() - 1;
                    groups[group].push(term);
                    match script::compile(&assembled(&head, &groups)) {
                        Ok(_) => translated += 1,
                        Err(diagnostics) => {
                            groups[group].pop();
                            let why = diagnostics.first().map(|diagnostic| diagnostic.message.clone()).unwrap_or_default();
                            reasons.push((at, format!("{} 조건까지 넣으면 전략 코드의 한도를 넘어 옮기지 않았습니다. {why}", kind_name(condition))));
                        }
                    }
                }
                Err(reason) => reasons.push((at, reason)),
            }
        }
        let partial = grouped && groups.last().is_some_and(|group| !group.is_empty());
        skipped.extend(reasons.into_iter().map(|(at, reason)| left_out(Some(at), if partial { format!("{}. {PARTIAL_OR_GROUP}", reason.trim_end_matches('.')) } else { reason })));
    }
    Converted { source: (translated > 0).then(|| assembled(&head, &groups)), left_out: skipped, conditions: translated }
}

#[cfg(test)]
pub(in crate::screener) mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use domain::{KstDate, KstTime, TimeOfDay, Venue, Weekday};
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

    fn no_indicators() -> IndicatorSources {
        IndicatorSources::Account(BTreeMap::new())
    }

    fn code_of(converted: &Converted) -> &str {
        converted.source.as_deref().expect("옮긴 조건이 있으면 코드를 준다")
    }

    fn screen(conditions: Vec<Value>) -> Screen {
        serde_json::from_value(json!({"id": "S1", "name": "대조", "markets": [], "exclude": [], "conditions": conditions})).unwrap()
    }

    fn screener_picks(edition: &Edition, store: &crate::screener::store::Store, screen: &Screen) -> BTreeSet<String> {
        screener_picks_with(edition, store, screen, &no_indicators())
    }

    fn screener_picks_with(edition: &Edition, store: &crate::screener::store::Store, screen: &Screen, sources: &IndicatorSources) -> BTreeSet<String> {
        let stored_day = edition.last_day().unwrap();
        let at = KstTime::from_kst_civil(stored_day, TimeOfDay::MIDNIGHT);
        let stocks: BTreeMap<_, _> = edition.stock_codes().map(|code| (*code, StockSummary { received_at: at, result: Err(MissingSummary::OtherDate(stored_day)) })).collect();
        let batch = SummaryBatch { id: CollectionId::next(), basis: CollectionBasis { generation: edition.generation(), update_epoch: 1 }, target: stored_day.add_days(1), broker: Broker::Kiwoom, venue: Venue::Krx, started_at: at, completed_at: at, stocks };
        let runnable = parse_screen(screen).unwrap().bind(sources).unwrap_or_else(|e| panic!("내 지표를 붙이지 못했다: {}", e.into_body().message)).unhurried();
        let result = engine::screen(edition, &runnable, &batch, Observation::PreviousOnly(stored_day), store, None, engine::MicroContext::default()).unwrap_or_else(|e| panic!("조건검색 판정 실패: {}", e.into_body().message));
        result.rows.iter().map(|row| row.symbol.0.clone()).collect()
    }

    fn code_picks(edition: &Edition, source: &str) -> BTreeSet<String> {
        judged_days(edition, source).into_iter().filter(|(_, days)| days.last().is_some_and(|(_, holds)| *holds)).map(|(code, _)| code).collect()
    }

    type JudgedDays = BTreeMap<String, Vec<(KstDate, bool)>>;

    fn days_it_starts_holding(judged: &JudgedDays) -> BTreeSet<(KstDate, String)> {
        judged
            .iter()
            .flat_map(|(code, days)| days.iter().enumerate().filter(|&(i, &(_, holds))| holds && (i == 0 || !days[i - 1].1)).map(move |(_, &(day, _))| (day, code.clone())))
            .collect()
    }

    fn held_on(judged: &JudgedDays, day: KstDate) -> BTreeSet<String> {
        judged.iter().filter(|(_, days)| days.binary_search_by_key(&day, |&(day, _)| day).is_ok_and(|at| days[at].1)).map(|(code, _)| code.clone()).collect()
    }

    fn past_search(edition: &Edition, screen: &Screen, sources: &IndicatorSources) -> BTreeSet<(KstDate, String)> {
        let runnable = parse_screen(screen).unwrap().bind(sources).unwrap_or_else(|e| panic!("내 지표를 붙이지 못했다: {}", e.into_body().message));
        let (first, last) = (edition.calendar()[0], edition.last_day().unwrap());
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let found = crate::screener::history::run_history(edition, &runnable, first, last, crate::api::ScreenerHistorySort::DayAsc, crate::screener::history::MAX_HISTORY_LIMIT, &cancel, None).unwrap_or_else(|_| panic!("과거 찾기 실패"));
        assert!(!found.truncated, "모든 날짜를 대조해야 한다");
        found.rows.iter().map(|row| (row.day.0, row.symbol.0.clone())).collect()
    }

    fn judged_days(edition: &Edition, source: &str) -> JudgedDays {
        let program = script::compile(source).unwrap_or_else(|e| panic!("{source}\n{}", e.iter().map(|d| d.to_string()).collect::<Vec<_>>().join("\n")));
        let strategy = backtest::Strategy::new(program.clone()).unwrap();
        let Some(script::program::Action::Buy { when, .. }) = program.buy().cloned() else { panic!("buy가 없다") };
        let plan = script::plan::Plan::new(&program);
        let prepared = crate::backtest_input::prepare(edition, &strategy).unwrap();
        let calendar = edition.cell_last_days(domain::Period::Day);
        let mut judged = BTreeMap::new();
        for &s in &prepared.stocks {
            let data = prepared.data(s);
            let stock = prepared.stock(s, &data);
            let mut input = script::exec::Bars::new(stock.open, stock.high, stock.low, stock.close, stock.volume, stock.value).unwrap();
            if let Some(market) = stock.market {
                input = input.with_market(market).unwrap();
            }
            let mut evaluation = script::exec::Evaluation::new(&program.graph, &program.params, &plan, input);
            let frames = data.frames();
            for frame in &frames {
                let mut higher = script::exec::Bars::new(frame.open, frame.high, frame.low, frame.close, frame.volume, frame.value).unwrap();
                if let Some(market) = frame.market {
                    higher = higher.with_market(market).unwrap();
                }
                evaluation.add_frame(frame.period, higher, frame.visible).unwrap();
            }
            evaluation.run().unwrap();
            let holds: Vec<bool> = match evaluation.column(when) {
                Some(script::exec::Column::Condition(v)) => v.clone(),
                Some(script::exec::Column::Bool(b)) => vec![*b; stock.days.len()],
                other => panic!("조건이 아니다: {other:?}"),
            };
            judged.insert(stock.code.to_string(), stock.days.iter().map(|&cell| calendar[cell as usize]).zip(holds).collect());
        }
        judged
    }

    pub(in crate::screener) fn cases() -> Vec<(&'static str, Vec<Value>)> {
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
            let converted = convert(&screen, &no_indicators());
            assert!(converted.left_out.is_empty(), "{label}: {:?}", converted.left_out);
            let (screener, code) = (screener_picks(&edition, &store, &screen), code_picks(&edition, code_of(&converted)));
            if !screener.is_empty() {
                nonempty += 1;
            }
            if screener != code {
                differing.push(format!("{label}: 조건검색 {screener:?} / 코드 {code:?}\n{}", code_of(&converted)));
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
            let converted = convert(&screen, &no_indicators());
            assert!(converted.left_out.is_empty(), "{label}: {:?}", converted.left_out);
            let (screener, code) = (screener_picks(&edition, &store, &screen), code_picks(&edition, code_of(&converted)));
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

    type DayValues = (u64, u64, u64, u64, u64);
    type Boundary = (&'static str, Vec<DayValues>, Value);

    fn market_of_bars(histories: &[&[DayValues]]) -> (tempfile::TempDir, crate::screener::store::Store, Vec<KstDate>) {
        use crate::screener::store::{DayBar, Store, Write};
        let longest = histories.iter().map(|history| history.len()).max().unwrap();
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), longest);
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_with_threads(&dir.path().join("screener.duckdb"), 1).unwrap();
        let codes: Vec<domain::StockCode> = (0..histories.len()).map(|i| domain::StockCode::parse(&format!("{:06}", 300_000 + i)).unwrap()).collect();
        let listing: Vec<crate::kiwoom::wire::ScreenerListing> = codes
            .iter()
            .zip(histories)
            .map(|(&code, history)| crate::kiwoom::wire::ScreenerListing { code, name: format!("가상{}", code.as_str()), listed_on: Some(days[days.len() - history.len()]), excludable_as: vec![], market: crate::api::Market::Kospi, listed_shares: std::num::NonZeroU64::new(1_000_000) })
            .collect();
        store.replace_listing(&listing).unwrap();
        let writes: Vec<Write> = codes
            .iter()
            .zip(histories)
            .map(|(&code, history)| {
                let price = |won: u64| domain::Price::from_centi(won * 100).unwrap();
                let bars = history
                    .iter()
                    .zip(&days[days.len() - history.len()..])
                    .map(|(&(open, high, low, close, volume), &day)| DayBar { day, ohlcv: domain::Ohlcv::try_new(price(open), price(high), price(low), price(close), domain::Volume(volume)).unwrap(), traded: crate::kiwoom::wire::MillionWon(volume) })
                    .collect();
                Write::Extend { code, bars, reached_origin: true }
            })
            .collect();
        store.write(&writes).unwrap();
        store.extend_calendar(&days).unwrap();
        store.set_last_day(*days.last().unwrap()).unwrap();
        (dir, store, days)
    }

    fn flat(price: u64, volume: u64) -> DayValues {
        (price, price, price, price, volume)
    }

    fn exact_boundaries() -> Vec<Boundary> {
        let condition = |kind: &str, rest: Value| {
            let mut object = rest.as_object().unwrap().clone();
            object.insert("kind".into(), json!(kind));
            object.insert("period".into(), json!("D"));
            object.insert("recentBars".into(), json!(1));
            Value::Object(object)
        };
        vec![
            ("등락률 최대 5%", vec![flat(10_000, 1_000), flat(10_500, 1_000)], condition("change", json!({"back": 1, "minPct": null, "maxPct": 5.0}))),
            ("등락률 최소 15%", vec![flat(10_000, 1_000), flat(11_500, 1_000)], condition("change", json!({"back": 1, "minPct": 15.0, "maxPct": null}))),
            ("급증 1.1배", vec![flat(10_000, 100), flat(10_000, 110)], condition("surge", json!({"field": "volume", "n": 1, "times": 1.1}))),
            ("거래량 2.2%", vec![flat(10_000, 1_500), flat(10_000, 33)], condition("volume_percent", json!({"minPct": 2.2}))),
            ("고점 근접 1.4%", vec![flat(5_500, 1_000), (5_423, 5_423, 5_423, 5_423, 1_000)], condition("near_extreme", json!({"extreme": "high", "n": 2, "withinPct": 1.4}))),
            ("저점 근접 1.4%", vec![flat(5_500, 1_000), (5_577, 5_577, 5_577, 5_577, 1_000)], condition("near_extreme", json!({"extreme": "low", "n": 2, "withinPct": 1.4}))),
        ]
    }

    #[test]
    fn a_value_exactly_on_the_boundary_is_picked_by_the_code_as_the_screener_picks_it() {
        let mut differing = Vec::new();
        for (label, history, condition) in exact_boundaries() {
            let (_dir, store, _days) = market_of_bars(&[&history]);
            let edition = Edition::load(&store).unwrap();
            let screen = screen(vec![condition]);
            let screener = screener_picks(&edition, &store, &screen);
            assert_eq!(screener.len(), 1, "{label}: 조건검색은 경계 값을 고른다");
            let converted = convert(&screen, &no_indicators());
            let code = code_picks(&edition, code_of(&converted));
            if screener != code {
                differing.push(format!("{label}: 조건검색 {screener:?} / 코드 {code:?}\n{}", code_of(&converted)));
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n"));
    }

    fn flow(kind: &str, days: u32, min: Option<f64>, max: Option<f64>) -> Value {
        json!({"kind": kind, "days": days, "minMillionWon": min, "maxMillionWon": max})
    }

    fn vi(days: u32, min_count: u32) -> Value {
        json!({"kind": "vi_triggered", "days": days, "minCount": min_count})
    }

    fn cap(min: Option<f64>, max: Option<f64>) -> Value {
        json!({"kind": "market_cap", "min": min, "max": max})
    }

    fn joined(conditions: Vec<Value>, or_with_previous: &[u32]) -> Screen {
        Screen { or_with_previous: or_with_previous.to_vec(), ..screen(conditions) }
    }

    #[derive(Debug, Clone, Copy, PartialEq)]
    enum Histories {
        SomeShort,
        AllLong,
    }

    #[derive(Debug, Clone, Copy, PartialEq)]
    enum Values {
        SometimesBlank,
        Complete,
    }

    fn market_with_sparse_flows() -> (tempfile::TempDir, crate::screener::store::Store, usize) {
        market_with_flows(Histories::SomeShort, Values::SometimesBlank)
    }

    fn market_with_flows(histories: Histories, values: Values) -> (tempfile::TempDir, crate::screener::store::Store, usize) {
        const FLOW_DAYS: usize = 8;
        let mut days = open_days(KstDate::new(2025, 1, 2).unwrap(), 302);
        days.remove(299);
        days.remove(296);
        let history_bars: Vec<usize> = (0..60).map(|i| if histories == Histories::SomeShort && i % 6 == 5 { 1 + i / 12 } else { days.len() }).collect();
        let (dir, store) = crate::backtest_run::tests::market_of(&history_bars, &days);
        let codes: Vec<String> = (0..history_bars.len()).map(|i| format!("{:06}", 300_000 + i)).collect();
        let mut state = 0x5EED_u64;
        let mut next = move |below: u64| {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) % below
        };
        let mut rows = Vec::new();
        for (stock, code) in codes.iter().enumerate() {
            for (back, &day) in days.iter().rev().take(FLOW_DAYS.min(history_bars[stock])).enumerate() {
                let silent_lately = stock % 9 == 4 && back < 5;
                if silent_lately || next(3) == 0 {
                    continue;
                }
                let present = |next: &mut dyn FnMut(u64) -> u64| next(8) != 0 || values == Values::Complete;
                let mut won = || present(&mut next).then(|| (next(15) as i64 - 6) * 50_000_000);
                let (whale, program) = (won(), won());
                let count = present(&mut next).then(|| next(6).saturating_sub(3) as i32);
                rows.push((day, code.as_str(), whale, program, count));
            }
        }
        crate::backtest_run::tests::write_sparse_micro(&store, dir.path(), &rows);
        let listing: Vec<_> = codes.iter().enumerate().map(|(i, code)| {
            let code = domain::StockCode::parse(code).unwrap();
            let listed_shares = (i % 11 != 3).then(|| std::num::NonZeroU64::new(1_000_000).unwrap());
            crate::kiwoom::wire::ScreenerListing { code, name: format!("가상{}", code.as_str()), listed_on: Some(days[days.len() - history_bars[i]]), excludable_as: vec![], market: crate::api::Market::Kospi, listed_shares }
        }).collect();
        store.replace_listing(&listing).unwrap();
        (dir, store, history_bars.len())
    }

    #[test]
    fn market_cap_and_collected_flow_conditions_pick_the_screeners_stocks() {
        let (_dir, store, stocks) = market_with_sparse_flows();
        let edition = Edition::load(&store).unwrap();
        let program = |days, min, max| flow("program_net_buy", days, min, max);
        let whale = |days, min, max| flow("whale_net_buy", days, min, max);
        let up = || json!({"kind": "change", "period": "D", "recentBars": 1, "back": 1, "minPct": 0.0, "maxPct": null});
        let cases = [
            ("프로그램 5일 하한", screen(vec![program(5, Some(100.0), None)])),
            ("프로그램 3일 범위", screen(vec![program(3, Some(-200.0), Some(100.0))])),
            ("프로그램 1일 상한 0", screen(vec![program(1, None, Some(0.0))])),
            ("프로그램 7일 음수 상한", screen(vec![program(7, None, Some(-50.0))])),
            ("고래 5일 소수 하한", screen(vec![whale(5, Some(0.5), None)])),
            ("고래 2일 음수 범위", screen(vec![whale(2, Some(-300.0), Some(-50.0))])),
            ("고래 4일 0 이상", screen(vec![whale(4, Some(0.0), None)])),
            ("VI 5일 1회", screen(vec![vi(5, 1)])),
            ("VI 5일 3회", screen(vec![vi(5, 3)])),
            ("VI 1일 1회", screen(vec![vi(1, 1)])),
            ("시가총액 하한", screen(vec![cap(Some(2e10), None)])),
            ("시가총액 상한", screen(vec![cap(None, Some(2e10))])),
            ("시가총액 범위", screen(vec![cap(Some(1e10), Some(3e10))])),
            ("프로그램 또는 VI 그리고 등락", joined(vec![program(5, Some(200.0), None), vi(3, 2), up()], &[1])),
            ("등락 그리고 고래 또는 시가총액", joined(vec![up(), whale(5, Some(300.0), None), cap(None, Some(1e10))], &[2])),
            ("세 조건 또는", joined(vec![program(1, Some(200.0), None), whale(1, Some(200.0), None), vi(1, 2)], &[1, 2])),
            ("두 또는 묶음", joined(vec![program(3, Some(0.0), None), cap(Some(3e10), None), vi(5, 1), up()], &[1, 3])),
        ];
        let mut differing = Vec::new();
        for (label, screen) in cases {
            let converted = convert(&screen, &no_indicators());
            assert!(converted.left_out.is_empty(), "{label}: {:?}", converted.left_out);
            let (screener, code) = (screener_picks(&edition, &store, &screen), code_picks(&edition, code_of(&converted)));
            assert!(!screener.is_empty() && screener.len() < stocks, "{label}: 일부만 골라야 대조가 의미 있다: {}", screener.len());
            if screener != code {
                let only_screener: Vec<_> = screener.difference(&code).collect();
                let only_code: Vec<_> = code.difference(&screener).collect();
                differing.push(format!("{label}: 조건검색만 {only_screener:?} / 코드만 {only_code:?}\n{}", code_of(&converted)));
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n\n"));
    }


    fn copy_of(original: &Value, id: &str, params: Value) -> (Value, String) {
        let parsed = screen(vec![original.clone()]).conditions.remove(0);
        let code = crate::screener::condition_code::condition_code(&parsed).unwrap();
        let recent = original.get("recentBars").and_then(Value::as_u64).unwrap_or(1);
        let copy = json!({"kind": "custom_indicator", "period": "D", "recentBars": recent, "indicatorId": id, "output": {"from": "variable", "name": code.output.name}, "test": {"kind": "holds"}, "params": params, "copiedFrom": original});
        (copy, code.source)
    }

    fn differences(edition: &Edition, store: &crate::screener::store::Store, screen: &Screen, sources: &IndicatorSources) -> (BTreeSet<String>, BTreeSet<String>, String) {
        let converted = convert(screen, sources);
        assert!(converted.left_out.is_empty(), "{:?}", converted.left_out);
        let (screener, code) = (screener_picks_with(edition, store, screen, sources), code_picks(edition, code_of(&converted)));
        (screener.difference(&code).cloned().collect(), code.difference(&screener).cloned().collect(), code_of(&converted).to_owned())
    }

    #[test]
    fn copies_of_every_daily_condition_convert_to_code_that_picks_the_screeners_stocks() {
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), 300);
        let short: Vec<usize> = (1..100).chain([days.len(); 24]).collect();
        let mut differing = Vec::new();
        for history_bars in [vec![days.len(); 24], short] {
            let (_dir, store) = crate::backtest_run::tests::market_of(&history_bars, &days);
            let edition = Edition::load(&store).unwrap();
            for (label, conditions) in cases() {
                let (copies, sources): (Vec<Value>, Vec<(String, String)>) = conditions.iter().enumerate().map(|(at, original)| {
                    let id = format!("copy{at}");
                    let (copy, source) = copy_of(original, &id, json!({}));
                    (copy, (id, source))
                }).unzip();
                let sources = IndicatorSources::Account(sources.into_iter().collect());
                let (only_screener, only_code, code) = differences(&edition, &store, &screen(copies), &sources);
                if !only_screener.is_empty() || !only_code.is_empty() {
                    differing.push(format!("{label}: 조건검색만 {only_screener:?} / 코드만 {only_code:?}\n{code}"));
                }
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n\n"));
    }

    fn flow_indicator_screens() -> (IndicatorSources, Vec<(&'static str, Screen)>) {
        let mut sources = BTreeMap::new();
        let mut copy = |id: &str, original: Value, params: Value| {
            let (condition, source) = copy_of(&original, id, params);
            sources.insert(id.to_owned(), source);
            condition
        };
        let program_1 = copy("program1", flow("program_net_buy", 1, Some(100.0), None), json!({}));
        let program_5 = copy("program5", flow("program_net_buy", 5, Some(100.0), None), json!({}));
        let program_range = copy("program3", flow("program_net_buy", 3, Some(-200.0), Some(100.0)), json!({}));
        let program_changed = copy("program_changed", flow("program_net_buy", 5, Some(100.0), None), json!({"기간": 2.0, "최소": 0.0}));
        let whale_4 = copy("whale4", flow("whale_net_buy", 4, Some(0.0), None), json!({}));
        let vi_5 = copy("vi5", vi(5, 1), json!({}));
        let vi_3_times = copy("vi5x3", vi(5, 3), json!({}));
        for (id, source) in [
            ("today", "up = program_net > 0\n"),
            ("summed", "up = sum(program_net, 3) > 0\n"),
            ("price_and_program", "up = program_net > 0 and close > shift(close, 1)\n"),
            ("price_and_whale", "up = sum(whale_net, 3) > 0 and close > sma(close, 3)\n"),
        ] {
            sources.insert(id.to_owned(), source.to_owned());
        }
        let up = || json!({"kind": "change", "period": "D", "recentBars": 1, "back": 1, "minPct": 0.0, "maxPct": null});
        let cases = vec![
            ("프로그램 1일 복사본", screen(vec![program_1.clone()])),
            ("프로그램 5일 복사본", screen(vec![program_5.clone()])),
            ("프로그램 범위 복사본", screen(vec![program_range])),
            ("숫자를 바꾼 복사본", screen(vec![program_changed])),
            ("고래 4일 복사본", screen(vec![whale_4.clone()])),
            ("VI 5일 복사본", screen(vec![vi_5.clone()])),
            ("VI 3회 복사본", screen(vec![vi_3_times])),
            ("오늘 프로그램 지표", screen(vec![holds("today", 1, "variable", "up")])),
            ("프로그램 합 지표", screen(vec![holds("summed", 1, "variable", "up")])),
            ("가격과 프로그램 지표", screen(vec![holds("price_and_program", 1, "variable", "up")])),
            ("가격과 고래 지표", screen(vec![holds("price_and_whale", 1, "variable", "up")])),
            ("복사본 또는 기본 조건 그리고 등락", joined(vec![program_5, vi(3, 2), up()], &[1])),
            ("등락 그리고 복사본 또는 복사본", joined(vec![up(), whale_4, vi_5], &[2])),
        ];
        (IndicatorSources::Account(sources), cases)
    }

    #[test]
    fn flow_indicators_and_copies_pick_the_screeners_stocks_where_every_stock_has_the_days_counted() {
        let (_dir, store, stocks) = market_with_flows(Histories::AllLong, Values::Complete);
        let edition = Edition::load(&store).unwrap();
        let (sources, cases) = flow_indicator_screens();
        let mut differing = Vec::new();
        for (label, screen) in cases {
            let picked = screener_picks_with(&edition, &store, &screen, &sources).len();
            assert!(picked > 0 && picked < stocks, "{label}: 일부만 골라야 대조가 의미 있다: {picked}");
            let (only_screener, only_code, code) = differences(&edition, &store, &screen, &sources);
            if !only_screener.is_empty() || !only_code.is_empty() {
                differing.push(format!("{label}: 조건검색만 {only_screener:?} / 코드만 {only_code:?}\n{code}"));
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n\n"));
    }

    #[test]
    fn a_flow_indicator_can_miss_only_stocks_listed_for_fewer_days_than_it_counts() {
        const LONGEST_COUNT: usize = 5;
        let (_dir, store, _stocks) = market_with_flows(Histories::SomeShort, Values::Complete);
        let edition = Edition::load(&store).unwrap();
        let bars = edition.period_bars(domain::Period::Day).unwrap();
        let listed_briefly: BTreeSet<String> = edition.stock_codes().enumerate().filter(|&(at, _)| bars.range(at).len() < LONGEST_COUNT).map(|(_, code)| code.as_str().to_owned()).collect();
        let (sources, cases) = flow_indicator_screens();
        let mut missed = BTreeSet::new();
        for (label, screen) in cases {
            let (only_screener, only_code, code) = differences(&edition, &store, &screen, &sources);
            assert!(only_code.is_empty(), "{label}: 조건검색에 없는 {only_code:?}\n{code}");
            assert!(only_screener.is_subset(&listed_briefly), "{label}: {only_screener:?}\n{code}");
            missed.extend(only_screener);
        }
        assert!(!missed.is_empty());
    }

    const INDICATORS: &[(&str, &str)] = &[
        ("trend", "n = param(5, 2, 60)\nextra = param(9, 2, 60)\navg = sma(close, n)\nup = close > avg\ngap = (close / avg - 1) * 100\nfast = sma(close, 3)\nslow = sma(close, extra)\nplot(avg, \"평균\")\nplot(rsi(close, 14), \"세기\")\nmark(cross_up(close, sma(close, 10)), \"돌파\")\nbuy_line = sma(close, 8)\nplot(buy_line)\n"),
        ("unnamed", "up = close > sma(close, param(5, 2, 60))\n"),
        ("korean", "기간 = param(10, 2, 60)\n평균 = sma(close, 기간)\n위 = close > 평균\n"),
        ("function", "def 폭(n):\n    top = highest(high, n)\n    return top - lowest(low, n)\n\nbroad = 폭(5) * 2 > 폭(20)\ntop = close\n"),
        ("branch", "mode = param(1, 0, 1)\nif mode > 0:\n    base = sma(close, 10)\nelse:\n    base = ema(close, 10)\nup = close > base\nscore = 0\nif close > open:\n    score = 1\nelse:\n    score = -1\nif volume > shift(volume, 1):\n    score += 1\n    paint = 1\nelse:\n    paint = 2\n"),
        ("loop", "total = 0\nfor i in range(3):\n    total += sma(close, 5 + i * 5)\nup = close > total / 3\n"),
        ("bars", "run = 0\nfor bar in bars:\n    if close > open:\n        run += 1\n    else:\n        run = 0\n"),
        ("empty_branch", "up = 0\npaint = 0\nif close > open:\n    paint = 1\nelif close < open:\n    up = 1\nelse:\n    paint = 2\n"),
        ("shadow", "c1 = close\nc2 = open\ncum = c1 > c2\ndef lift(x):\n    return x - c2\n\nrise = lift(c1) > 0 and cum\n"),
    ];

    fn owned_indicators() -> IndicatorSources {
        IndicatorSources::Account(INDICATORS.iter().map(|&(id, source)| (id.to_owned(), source.to_owned())).collect())
    }

    fn mine(id: &str, recent: u32, from: &str, name: &str, test: Value, params: Value) -> Value {
        json!({"kind": "custom_indicator", "period": "D", "recentBars": recent, "indicatorId": id, "output": {"from": from, "name": name}, "test": test, "params": params})
    }

    fn holds(id: &str, recent: u32, from: &str, name: &str) -> Value {
        mine(id, recent, from, name, json!({"kind": "holds"}), json!({}))
    }

    fn against(op: &str, value: f64) -> Value {
        json!({"kind": "compare", "op": op, "against": {"kind": "value", "value": value}})
    }

    fn between(op: &str, from: &str, name: &str) -> Value {
        json!({"kind": "compare", "op": op, "against": {"kind": "output", "output": {"from": from, "name": name}}})
    }

    #[test]
    fn custom_indicator_conditions_pick_the_screeners_stocks() {
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), 300);
        let (_dir, store) = crate::backtest_run::tests::market(60, &days);
        let edition = Edition::load(&store).unwrap();
        let sources = owned_indicators();
        let change = || json!({"kind": "change", "period": "D", "recentBars": 1, "back": 1, "minPct": 0.0, "maxPct": null});
        let cases = [
            ("참거짓 변수", screen(vec![holds("trend", 1, "variable", "up")])),
            ("참거짓 변수 최근 3봉", screen(vec![holds("trend", 3, "variable", "up")])),
            ("값 위", screen(vec![mine("trend", 1, "variable", "gap", against("above", 1.5), json!({}))])),
            ("값 아래 음수", screen(vec![mine("trend", 1, "variable", "gap", against("below", -1.5), json!({}))])),
            ("값 상향 돌파", screen(vec![mine("trend", 10, "variable", "gap", against("cross_up", 0.0), json!({}))])),
            ("변수끼리 위", screen(vec![mine("trend", 1, "variable", "fast", between("above", "variable", "slow"), json!({}))])),
            ("변수끼리 하향 돌파", screen(vec![mine("trend", 10, "variable", "fast", between("cross_down", "variable", "slow"), json!({}))])),
            ("표시", screen(vec![holds("trend", 5, "mark", "돌파")])),
            ("선 값", screen(vec![mine("trend", 1, "plot", "세기", against("below", 45.0), json!({}))])),
            ("이름에서 온 선", screen(vec![mine("trend", 10, "plot", "buy_line", between("cross_up", "variable", "fast"), json!({}))])),
            ("선과 선", screen(vec![mine("trend", 1, "plot", "평균", between("above", "plot", "buy_line"), json!({}))])),
            ("바꾼 param", screen(vec![mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 30.0}))])),
            ("이름 없는 param", screen(vec![mine("unnamed", 1, "variable", "up", json!({"kind": "holds"}), json!({"#0": 30.0}))])),
            ("한글 이름", screen(vec![mine("korean", 2, "variable", "위", json!({"kind": "holds"}), json!({"기간": 20.0}))])),
            ("def", screen(vec![holds("function", 1, "variable", "broad")])),
            ("if", screen(vec![holds("branch", 1, "variable", "up")])),
            ("if 바꾼 param", screen(vec![mine("branch", 1, "variable", "up", json!({"kind": "holds"}), json!({"mode": 0.0}))])),
            ("봉마다 갈리는 if", screen(vec![mine("branch", 1, "variable", "score", against("above", 1.0), json!({}))])),
            ("갈래를 비운 if", screen(vec![mine("empty_branch", 1, "variable", "up", against("above", 0.0), json!({}))])),
            ("for", screen(vec![holds("loop", 1, "variable", "up")])),
            ("for bar", screen(vec![mine("bars", 3, "variable", "run", against("above", 1.0), json!({}))])),
            ("전략 이름과 겹치는 변수", screen(vec![holds("shadow", 1, "variable", "rise")])),
            ("같은 지표 두 번", screen(vec![mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 3.0})), mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 50.0}))])),
            ("또는 묶음", joined(vec![holds("loop", 1, "variable", "up"), mine("bars", 1, "variable", "run", against("above", 2.0), json!({})), change()], &[1])),
        ];
        let mut differing = Vec::new();
        for (label, screen) in cases {
            let converted = convert(&screen, &sources);
            assert!(converted.left_out.is_empty(), "{label}: {:?}", converted.left_out);
            let (screener, code) = (screener_picks_with(&edition, &store, &screen, &sources), code_picks(&edition, code_of(&converted)));
            assert!(!screener.is_empty() && screener.len() < 60, "{label}: 일부만 골라야 대조가 의미 있다: {}", screener.len());
            if screener != code {
                let only_screener: Vec<_> = screener.difference(&code).collect();
                let only_code: Vec<_> = code.difference(&screener).collect();
                differing.push(format!("{label}: 조건검색만 {only_screener:?} / 코드만 {only_code:?}\n{}", code_of(&converted)));
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n\n"));
    }

    #[test]
    fn indicators_that_can_hold_without_values_skip_the_stocks_the_screener_calls_too_short() {
        let days = open_days(KstDate::new(2025, 1, 2).unwrap(), 300);
        let history_bars: Vec<usize> = (1..70).chain([days.len(); 12]).collect();
        let (_dir, store) = crate::backtest_run::tests::market_of(&history_bars, &days);
        let edition = Edition::load(&store).unwrap();
        let mut differing = Vec::new();
        for expr in [
            "not (close > sma(close, 50))",
            "close > open or close > sma(close, 50)",
            "not defined(sma(close, 50)) or close > open",
            "count(close > sma(close, 50), 5) < 3",
            "(close if close > sma(close, 50) else open) > 0",
            "max(close, sma(close, 50)) > 0",
            "abs(close - sma(close, 50)) >= 0 and close > open",
            "bars_since(close > sma(close, 50)) >= 0",
            "bars_since(close < sma(close, 50)) < 30",
            "sma(rsi(close, 14), 20) > 45",
            "cum(1 if close > sma(close, 50) else 0) < 3",
            "highest(close, 50) > close",
            "cross_up(close, sma(close, 50)) or close < open",
        ] {
            let sources = IndicatorSources::Account(BTreeMap::from([("x".to_owned(), format!("up = {expr}\n"))]));
            for recent in [1, 30] {
                let (only_screener, only_code, code) = differences(&edition, &store, &screen(vec![holds("x", recent, "variable", "up")]), &sources);
                if !only_screener.is_empty() || !only_code.is_empty() {
                    differing.push(format!("{expr} 최근 {recent}봉: 조건검색만 {} / 코드만 {}\n{code}", only_screener.len(), only_code.len()));
                }
            }
        }
        assert!(differing.is_empty(), "{}", differing.join("\n"));
    }

    fn trading_days_with_holidays(count: usize) -> Vec<KstDate> {
        open_days(KstDate::new(2021, 1, 4).unwrap(), count * 2).into_iter().enumerate().filter(|&(i, _)| i % 23 != 7 && !(200..204).contains(&i)).map(|(_, day)| day).take(count).collect()
    }

    fn in_period(conditions: &[Value], period: &str) -> Vec<Value> {
        conditions.iter().cloned().map(|mut condition| {
            if condition.get("period").is_some() {
                condition["period"] = json!(period);
            }
            condition
        }).collect()
    }

    struct Listed {
        days: Vec<KstDate>,
        history_bars: Vec<usize>,
    }

    impl Listed {
        fn new(days: usize, long: usize, short: &[usize]) -> Listed {
            assert!(short.windows(2).all(|pair| pair[0] > pair[1]), "뒤에 상장한 종목을 끝에 둬야 앞 날짜로 잘라도 종목코드가 그대로다");
            let days = trading_days_with_holidays(days);
            let history_bars = std::iter::repeat_n(days.len(), long).chain(short.iter().copied()).collect();
            Listed { days, history_bars }
        }

        fn through(&self, at: usize) -> (tempfile::TempDir, crate::screener::store::Store) {
            let cut = self.days.len() - at - 1;
            let history_bars: Vec<usize> = self.history_bars.iter().filter_map(|bars| bars.checked_sub(cut).filter(|&bars| bars > 0)).collect();
            crate::backtest_run::tests::market_of(&history_bars, &self.days[..=at])
        }

        fn sampled(&self) -> Vec<usize> {
            let last = self.days.len() - 1;
            let month_ends = (40..last).filter(|&i| self.days[i].month() != self.days[i + 1].month()).step_by(3);
            let after_holidays = (40..last).filter(|&i| self.days[i - 1].add_days(1) != self.days[i] && self.days[i - 1].weekday() != Weekday::Fri).step_by(3);
            (40..last).step_by(17).chain(month_ends).chain(after_holidays).chain([last]).collect::<BTreeSet<_>>().into_iter().collect()
        }

        fn assert_sampled_dates_cross_boundaries(&self) {
            let monday_of = |day: KstDate| day.add_days(-(day.weekday() as i64));
            let sampled = self.sampled();
            let has = |wanted: &dyn Fn(usize) -> bool| sampled.iter().any(|&i| i + 1 < self.days.len() && wanted(i));
            assert!(has(&|i| monday_of(self.days[i]) == monday_of(self.days[i + 1])), "주 중간 날");
            assert!(has(&|i| monday_of(self.days[i]) != monday_of(self.days[i + 1])), "주의 마지막 거래일");
            assert!(has(&|i| self.days[i].month() != self.days[i + 1].month()), "달의 마지막 거래일");
            assert!(has(&|i| self.days[i - 1].add_days(1) != self.days[i] && monday_of(self.days[i - 1]) == monday_of(self.days[i])), "주 안의 휴일 다음 날");
        }
    }

    fn differences_on_every_day(listed: &Listed, sources: &IndicatorSources, screens: &[(String, Screen)]) {
        listed.assert_sampled_dates_cross_boundaries();
        let (_dir, store) = listed.through(listed.days.len() - 1);
        let edition = Edition::load(&store).unwrap();
        let mut differing = Vec::new();
        let mut picking = 0;
        let judged: Vec<(&String, &Screen, String, JudgedDays)> = screens
            .iter()
            .map(|(label, screen)| {
                let converted = convert(screen, sources);
                assert!(converted.left_out.is_empty(), "{label}: {:?}", converted.left_out);
                let source = code_of(&converted).to_owned();
                let days = judged_days(&edition, &source);
                let (past, code) = (past_search(&edition, screen, sources), days_it_starts_holding(&days));
                picking += usize::from(!past.is_empty());
                if past != code {
                    let only_past: Vec<_> = past.difference(&code).take(5).collect();
                    let only_code: Vec<_> = code.difference(&past).take(5).collect();
                    differing.push(format!("{label}: 과거 찾기 {} / 코드 {}, 과거 찾기만 {only_past:?}, 코드만 {only_code:?}\n{source}", past.len(), code.len()));
                }
                (label, screen, source, days)
            })
            .collect();
        for at in listed.sampled() {
            let (_dir, store) = listed.through(at);
            let edition = Edition::load(&store).unwrap();
            let day = listed.days[at];
            for (label, screen, source, days) in &judged {
                let (screener, code) = (screener_picks_with(&edition, &store, screen, sources), held_on(days, day));
                if screener != code {
                    differing.push(format!("{label} {day:?}: 조건검색 {screener:?} / 코드 {code:?}\n{source}"));
                }
            }
        }
        assert!(differing.is_empty(), "{}건\n{}", differing.len(), differing.into_iter().take(8).collect::<Vec<_>>().join("\n\n"));
        assert!(picking * 10 >= screens.len() * 9, "대부분의 조건이 어느 날이든 골라야 대조가 의미 있다: {picking}/{}", screens.len());
    }

    #[test]
    fn weekly_and_monthly_conditions_pick_the_screeners_stocks_on_every_day() {
        let listed = Listed::new(1_400, 12, &[400, 130, 40, 9, 3]);
        for period in ["W", "M"] {
            let mut kinds = BTreeSet::new();
            let screens: Vec<(String, Screen)> = cases()
                .into_iter()
                .map(|(label, conditions)| {
                    kinds.extend(conditions.iter().map(|c| c["kind"].as_str().unwrap().to_string()));
                    (format!("{period} {label}"), screen(in_period(&conditions, period)))
                })
                .collect();
            assert_eq!(kinds.len(), 16);
            differences_on_every_day(&listed, &no_indicators(), &screens);
        }
    }

    #[test]
    fn a_recent_window_counts_weeks_and_months_also_where_history_is_short() {
        let listed = Listed::new(1_400, 4, &[203, 161, 119, 84, 56, 35, 21, 14, 7, 3]);
        for (period, recent) in [("W", 12), ("M", 6)] {
            let screens: Vec<(String, Screen)> = cases()
                .into_iter()
                .map(|(label, mut conditions)| {
                    for condition in &mut conditions {
                        condition["recentBars"] = json!(recent);
                    }
                    (format!("{period} 최근 {recent}봉 {label}"), screen(in_period(&conditions, period)))
                })
                .collect();
            differences_on_every_day(&listed, &no_indicators(), &screens);
        }
    }

    #[test]
    fn day_week_and_month_conditions_mix_in_one_screen_with_or_groups() {
        let at = |period: &str, label: &str| {
            let conditions = cases().into_iter().find(|(name, _)| *name == label).unwrap().1;
            in_period(&conditions, period).remove(0)
        };
        let screens = [
            ("일 그리고 주 그리고 월", screen(vec![at("D", "이평 위"), at("W", "RSI 범위"), at("M", "신저가 저가 4 최근 2")])),
            ("주 또는 월", joined(vec![at("W", "신고가 종가 20"), at("M", "MACD 신호선 위")], &[1])),
            ("일 또는 주 그리고 월", joined(vec![at("D", "거래량 급증"), at("W", "거래량 급증"), at("M", "이평 위")], &[1])),
            ("주 그리고 (일 또는 월) 그리고 주", joined(vec![at("W", "이평 아래"), at("D", "양봉"), at("M", "양봉"), at("W", "값 범위 종가")], &[2])),
        ]
        .map(|(label, screen)| (label.to_owned(), screen));
        differences_on_every_day(&Listed::new(600, 16, &[]), &no_indicators(), &screens);
    }

    const MOVED_INDICATORS: &[(&str, &str)] = &[
        ("deep", "k = sma(close, 5)\ndef gap(x):\n    return x - k\n\ndef twice(x):\n    return gap(x) * 2\n\nup = twice(close) > 0\n"),
        ("loop_in_def", "base = sma(close, param(4, 2, 60))\ndef above():\n    total = 0\n    for bar in bars:\n        if close > base:\n            total += 1\n        else:\n            total = 0\n    return total\n\nrun = above()\nup = run > 1\n"),
        ("loop_calls_def", "def rises(x):\n    return x > x[1]\n\nrun = 0\nfor bar in bars:\n    if rises(close):\n        run += 1\n    else:\n        run = 0\nup = run > 1\n"),
        ("inline_params", "up = sma(close, param(3, 2, 60)) > sma(close, param(8, 2, 60))\n"),
        ("range_param", "n = param(3, 2, 10)\ntotal = 0\nfor i in range(3):\n    total += sma(close, n + i)\nup = close > total / 3\n"),
        ("param_in_range", "total = 0\nfor i in range(3):\n    total += sma(close, param(4, 2, 10)) + i\nup = close > total / 3\n"),
        ("unpack", "a, b = sma(close, 3), sma(close, 8)\nx = a - b\nx = x * 2\nx += 1\nup = x > 1\n"),
        ("constants", "base = 4\nwide = base * 3\nlength = param(wide, base, wide * 2)\nup = close > sma(close, length)\n"),
        ("default_param", "def avg(n=param(5, 2, 60)):\n    return sma(close, n)\n\nup = close > avg()\n"),
        ("numbered_names", "p1 = close\ntf_line = sma(p1, param(5, 2, 60))\nup = p1 > tf_line\n"),
        ("reassigned_between_calls", "k = close\ndef off():\n    return close - k\n\na = off()\nk = open\nb = off()\nup = b > a\n"),
        ("loop_reads_outside", "k = sma(close, 5)\ndef over():\n    return close > k\n\nrun = 0\nfor bar in bars:\n    if over():\n        run += 1\n    else:\n        run = 0\nup = run > 1\n"),
        ("loop_reads_carried", "run = 0\ndef stepped():\n    return run + 1\n\nfor bar in bars:\n    if close > open:\n        run = stepped()\n    else:\n        run = 0\nup = run > 1\n"),
        ("read_before_assigned", "def f(n):\n    r = close - open\n    if n > 1:\n        r = close - k\n    return r\n\na = f(1)\nk = sma(close, 5)\nb = f(2)\nup = a > b\n"),
        ("read_before_assigned_in_bars", "def f(n):\n    r = close - open\n    if n > 0:\n        r = close - k\n    return r\n\nrun = 0\nfor bar in bars:\n    a = f(0)\n    k = open[1]\n    b = f(1)\n    if a > b:\n        run += 1\n    else:\n        run = 0\nup = run > 1\n"),
        ("read_before_branches", "def f(n):\n    r = close - open\n    if n > 0:\n        r = close - k\n    return r\n\na = f(0)\nif close > open:\n    k = sma(close, 3)\nelse:\n    k = sma(close, 8)\nb = f(1)\nup = a > b\n"),
        ("unpacked_bounds", "lo, hi = 2, 60\nn = param(5, lo, hi)\nup = close > sma(close, n)\n"),
        ("unpacked_mixed", "floor, line = 4, sma(close, 3)\nn = param(6, floor, 60)\nup = line > sma(close, n + floor)\n"),
        ("reassigned_bound", "lo = 2\nn = param(5, lo, 60)\nlo = 3\nup = close > sma(close, n + lo)\n"),
        ("updated_bound", "lo = 2\nlo += 2\nlo *= 1 + 1\nn = param(9, lo, 60)\nlo -= 5\nup = close > sma(close, n + lo)\n"),
        ("reassigned_default", "n = 4\nn = n + 1\ndef f(m=n):\n    return sma(close, m)\n\nn = 30\nup = close > f() and close < sma(close, n) * 1.2\n"),
        ("read_between_settings", "k = 3\ndef f():\n    return sma(close, k)\n\na = f()\nwide = param(5, k, 60)\nk = k + 9\nb = f()\nup = a > b and close > sma(close, wide)\n"),
        ("constant_in_branches", "n = 2\nif n > 1:\n    n = 5\nfor i in range(2):\n    n += 3\nbase = 4\nup = close > sma(close, n + param(5, base, 60))\n"),
        ("swapped_bounds", "lo, hi = 60, 2\nlo, hi = hi, lo\nn = param(5, lo, hi)\nup = close > sma(close, n)\n"),
        ("read_between_in_range", "k = 3\ndef avg():\n    return sma(close, k)\n\ntotal = 0\nfor i in range(3):\n    before = avg()\n    k = k + 4\n    total += before - avg()\nup = total > 0\n"),
        ("builtin_names_made_first", "hlc3 = (high + low + close) / 3\ndef over():\n    return close > hlc3\n\ndef cum(x):\n    return sma(x, 3)\n\nup = over() and cum(close) > close[3]\n"),
        ("builtin_read_before_made", "a = hlc3\nb = cum(close)\nhlc3 = open\ndef cum(x):\n    return x\n\nup = a > hlc3 and b > cum(close)\n"),
    ];

    fn every_indicator() -> IndicatorSources {
        IndicatorSources::Account(INDICATORS.iter().chain(MOVED_INDICATORS).map(|&(id, source)| (id.to_owned(), source.to_owned())).collect())
    }

    #[test]
    fn weekly_and_monthly_indicator_conditions_pick_the_screeners_stocks_on_every_day() {
        let listed = Listed::new(900, 10, &[200, 30, 3]);
        let sources = every_indicator();
        let conditions = [
            holds("trend", 1, "variable", "up"),
            holds("trend", 3, "variable", "up"),
            mine("trend", 1, "variable", "gap", against("above", 1.5), json!({})),
            mine("trend", 10, "variable", "gap", against("cross_up", 0.0), json!({})),
            mine("trend", 10, "variable", "fast", between("cross_down", "variable", "slow"), json!({})),
            holds("trend", 5, "mark", "돌파"),
            mine("trend", 1, "plot", "세기", against("below", 45.0), json!({})),
            mine("trend", 1, "plot", "평균", between("above", "plot", "buy_line"), json!({})),
            mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 12.0})),
            mine("unnamed", 1, "variable", "up", json!({"kind": "holds"}), json!({"#0": 8.0})),
            mine("korean", 2, "variable", "위", json!({"kind": "holds"}), json!({"기간": 6.0})),
            holds("function", 1, "variable", "broad"),
            holds("branch", 1, "variable", "up"),
            mine("branch", 1, "variable", "score", against("above", 1.0), json!({})),
            mine("empty_branch", 1, "variable", "up", against("above", 0.0), json!({})),
            holds("loop", 1, "variable", "up"),
            mine("bars", 3, "variable", "run", against("above", 1.0), json!({})),
            holds("shadow", 1, "variable", "rise"),
            holds("deep", 1, "variable", "up"),
            holds("deep", 4, "variable", "up"),
            holds("loop_in_def", 1, "variable", "up"),
            holds("loop_calls_def", 2, "variable", "up"),
            holds("inline_params", 1, "variable", "up"),
            holds("range_param", 1, "variable", "up"),
            holds("param_in_range", 1, "variable", "up"),
            holds("unpack", 1, "variable", "up"),
            holds("constants", 1, "variable", "up"),
            holds("default_param", 1, "variable", "up"),
            holds("numbered_names", 1, "variable", "up"),
            holds("reassigned_between_calls", 2, "variable", "up"),
            holds("loop_reads_outside", 1, "variable", "up"),
            holds("loop_reads_carried", 1, "variable", "up"),
            holds("read_before_assigned", 1, "variable", "up"),
            holds("read_before_assigned_in_bars", 1, "variable", "up"),
            holds("read_before_branches", 1, "variable", "up"),
            holds("unpacked_bounds", 1, "variable", "up"),
            holds("unpacked_mixed", 1, "variable", "up"),
            holds("reassigned_bound", 1, "variable", "up"),
            holds("updated_bound", 1, "variable", "up"),
            holds("reassigned_default", 1, "variable", "up"),
            holds("read_between_settings", 2, "variable", "up"),
            holds("constant_in_branches", 1, "variable", "up"),
            holds("swapped_bounds", 1, "variable", "up"),
            holds("read_between_in_range", 1, "variable", "up"),
            holds("builtin_names_made_first", 1, "variable", "up"),
            holds("builtin_read_before_made", 1, "variable", "up"),
        ];
        for period in ["W", "M"] {
            let mut screens: Vec<(String, Screen)> = conditions.iter().map(|condition| (format!("{period} {}", condition["indicatorId"]), screen(in_period(std::slice::from_ref(condition), period)))).collect();
            screens.push((format!("{period} 같은 지표 두 번"), screen(in_period(&[mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 3.0})), mine("deep", 1, "variable", "up", json!({"kind": "holds"}), json!({}))], period))));
            differences_on_every_day(&listed, &sources, &screens);
        }
        let weekly = in_period(&[holds("deep", 1, "variable", "up")], "W").remove(0);
        let monthly = in_period(&[holds("loop", 1, "variable", "up")], "M").remove(0);
        let mixed = ("일·주·월 지표 또는 묶음".to_owned(), joined(vec![holds("unpack", 1, "variable", "up"), weekly, monthly], &[2]));
        differences_on_every_day(&listed, &sources, &[mixed]);
    }

    #[test]
    fn a_weekly_indicator_keeps_settings_and_functions_outside_and_the_rest_inside() {
        let weekly = in_period(&[holds("deep", 1, "variable", "up"), mine("trend", 3, "variable", "up", json!({"kind": "holds"}), json!({"n": 30.0}))], "W");
        let converted = convert(&screen(weekly), &every_indicator());
        assert_eq!(code_of(&converted), "strategy(\"대조\", period=\"1D\")\n\ndef c1_gap(c1_k, x):\n    return x - c1_k\ndef c1_twice(c1_k, x):\n    return c1_gap(c1_k, x) * 2\ndef c1_tf():\n    c1_k = sma(close, 5)\n    c1_up = c1_twice(c1_k, close) > 0\n    return c1_up\nc1 = tf(\"1W\", c1_tf(), current=True)\nc2_n = param(30, 2, 60, label=\"n\")\ndef c2_tf():\n    c2_avg = sma(close, c2_n)\n    c2_up = close > c2_avg\n    return bars_since(c2_up) < 3\nc2 = tf(\"1W\", c2_tf(), current=True)\n\nbuy(when=c1 and c2)\ntime_stop(20)\n");
        let basic = convert(&screen(in_period(&[json!({"kind": "rsi", "period": "D", "recentBars": 5, "length": 14, "test": {"kind": "range", "min": null, "max": 45.0}})], "M")), &no_indicators());
        assert_eq!(code_of(&basic), "strategy(\"대조\", period=\"1D\")\n\nc1 = tf(\"1M\", bars_since(rsi(close, 14) <= 45) < 5, current=True)\n\nbuy(when=c1)\ntime_stop(20)\n");
    }

    #[test]
    fn only_the_lines_and_settings_the_judgement_reads_stay_in_the_code() {
        let screen = screen(vec![mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 30.0})), mine("branch", 2, "variable", "score", against("above", 1.0), json!({}))]);
        let converted = convert(&screen, &owned_indicators());
        let code = code_of(&converted);
        assert_eq!(code, "strategy(\"대조\", period=\"1D\")\n\nc1_n = param(30, 2, 60, label=\"n\")\nc1_avg = sma(close, c1_n)\nc1_up = close > c1_avg\nc1 = c1_up\nc2_score = 0\nif close > open:\n    c2_score = 1\nelse:\n    c2_score = -1\nif volume > shift(volume, 1):\n    c2_score += 1\nc2 = defined(shift(close, 1)) and bars_since(c2_score > 1) < 2\n\nbuy(when=c1 and c2)\ntime_stop(20)\n");
    }

    #[test]
    fn a_custom_condition_that_cannot_move_says_why() {
        let reason = |source: Option<&str>, condition: Value| {
            let sources = source.map_or(IndicatorSources::SignedOut, |source| IndicatorSources::Account(BTreeMap::from([("x".to_owned(), source.to_owned())])));
            let converted = convert(&screen(vec![condition]), &sources);
            assert_eq!((converted.conditions, &converted.source), (0, &None));
            assert_eq!(converted.left_out[0].condition, Some(1));
            converted.left_out[0].reason.clone()
        };
        let up = || holds("x", 1, "variable", "up");
        assert_eq!(reason(None, up()), "내 지표 조건은 로그인해야 옮길 수 있습니다");
        assert_eq!(reason(Some("up = close > open\n"), holds("gone", 1, "variable", "up")), "내 지표를 찾을 수 없습니다. 지운 지표라면 되살리거나 이 조건을 빼세요");
        assert!(reason(Some("up = close >\n"), up()).starts_with("내 지표 조건을 옮길 수 없습니다. 지표 코드에 오류가 있습니다."));
        assert!(reason(Some("up = foreign_net > 0\n"), up()).contains("`foreign_net`"));
        assert!(reason(Some("up = tf(\"1W\", close) > open\n"), up()).contains("`tf`"));
        assert!(reason(Some("other = close > open\n"), up()).contains("`up` 변수가 없습니다"));
        assert!(reason(Some("for i in range(1):\n    mark(close > shift(close, i + 1), \"up\")\n"), holds("x", 1, "mark", "up")).contains("함수나 반복 안에서 그린 선·표시는"));
        assert!(reason(Some("up = close > open\nfor i in range(2):\n    up = up and close > sma(close, param(5, 2, 60))\n"), mine("x", 1, "variable", "up", json!({"kind": "holds"}), json!({"#0": 10.0}))).contains("서로 다른 값"));
        let weekly = in_period(&[up()], "W").remove(0);
        assert!(reason(Some("up = tf(\"1M\", close) > open\n"), weekly.clone()).contains("`tf`"));
        assert!(reason(Some("up = close > open\nfor i in range(2):\n    up = up and close > sma(close, param(5, 2 + i, 60))\n"), weekly.clone()).ends_with("주봉·월봉 조건으로 옮길 수 없습니다. 숫자를 직접 적으세요."));
        assert!(reason(Some("line = close\ndef lift(x=line):\n    return x + 1\n\nup = lift() > open\n"), weekly.clone()).ends_with("주봉·월봉 조건으로 옮길 수 없습니다. 기본값에는 숫자를 직접 적으세요."));
        for (code, said) in [
            ("def f(i):\n    r = close - open\n    if i > 0:\n        r = close - k\n    return r\n\nup = close > open\nfor i in range(2):\n    up = up and f(i) > 0\n    k = sma(close, 5)\n", "전략 코드에서 그대로 계산할 수 없습니다"),
            ("def f():\n    return close\n\na = f()\ndef f():\n    return open\n\nup = a > f()\n", "같은 이름의 함수를 두 번"),
            ("def first():\n    return cum(close)\n\na = first()\ndef cum(x):\n    return x\n\nup = a > cum(close)\n", "(`cum`)을 새로 정하기 전에"),
            ("def f(n):\n    r = close\n    if n > 1:\n        r = hlc3\n    return r\n\na = f(2)\nhlc3 = 5\nup = a > f(2)\n", "(`hlc3`)을 새로 정하기 전에"),
            ("def f(n):\n    r = close\n    if n > 1:\n        r = hlc3\n    return r\n\na = f(2)\nhlc3 = open\nup = a > f(2)\n", "(`hlc3`)을 새로 정하기 전에"),
        ] {
            let why = reason(Some(code), weekly.clone());
            assert!(why.starts_with("내 지표 조건을 옮길 수 없습니다. ") && why.contains(said), "{code}: {why}");
            assert!(!why.contains("c1_"), "{code}: {why}");
        }
        let minutes = in_period(&[up()], "5m").remove(0);
        assert!(reason(Some("up = close > open\n"), minutes).starts_with("5분봉 내 지표 조건은 옮기지 않습니다"));
    }

    #[test]
    fn the_fingerprint_follows_what_decides_the_picks_and_not_the_name() {
        let base = screen(vec![holds("unnamed", 1, "variable", "up")]);
        let sources = owned_indicators();
        let print = fingerprint(&base, &sources);
        assert_eq!(print.len(), 64);
        assert_eq!(fingerprint(&Screen { id: "other".into(), name: "다른 이름".into(), ..base.clone() }, &sources), print);
        let mut as_copy = base.clone();
        as_copy.conditions = screen(vec![json!({"kind": "custom_indicator", "period": "D", "recentBars": 1, "indicatorId": "unnamed", "output": {"from": "variable", "name": "up"}, "test": {"kind": "holds"}, "params": {}, "copiedFrom": {"kind": "vi_triggered", "days": 5, "minCount": 1}})]).conditions;
        assert_eq!(fingerprint(&as_copy, &sources), print);
        let edited = IndicatorSources::Account(BTreeMap::from([("unnamed".to_owned(), "up = close < open\n".to_owned())]));
        for changed in [
            fingerprint(&base, &edited),
            fingerprint(&base, &no_indicators()),
            fingerprint(&screen(vec![holds("unnamed", 2, "variable", "up")]), &sources),
            fingerprint(&Screen { markets: vec![crate::api::Market::Kosdaq], ..base.clone() }, &sources),
            fingerprint(&Screen { exclude: vec![ExcludeKind::Etf], ..base.clone() }, &sources),
        ] {
            assert_ne!(changed, print);
        }
    }

    #[test]
    fn a_million_won_bound_finer_than_a_won_is_named_and_left_out() {
        let converted = convert(&screen(vec![flow("program_net_buy", 5, Some(0.0000005), None), flow("whale_net_buy", 5, Some(0.000001), None)]), &no_indicators());
        assert_eq!(converted.conditions, 1);
        assert!(code_of(&converted).contains("c1_sum >= round(0.000001 * 1000000)"), "{}", code_of(&converted));
        assert_eq!(converted.left_out.len(), 1, "{:?}", converted.left_out);
        assert_eq!(converted.left_out[0].condition, Some(1));
        assert!(converted.left_out[0].reason.contains("원 단위보다"), "{}", converted.left_out[0].reason);
    }

    #[test]
    fn price_compare_reads_as_code_with_whole_number_percent_factors() {
        let expr = |bar: Value, right: &str, test: Value| {
            let screen = screen(vec![json!({"kind": "price_compare", "period": "D", "recentBars": 1, "left": "close", "bar": bar, "right": right, "test": test})]);
            written_lines(&screen.conditions[0], "c1", &no_indicators()).unwrap().join("\n")
        };
        let same = || json!({"kind": "same"});
        assert_eq!(expr(same(), "open", json!({"kind": "above"})), "c1 = close > open");
        assert_eq!(expr(json!({"kind": "previous"}), "high", json!({"kind": "at_least"})), "c1 = close >= shift(high, 1)");
        assert_eq!(expr(json!({"kind": "ago", "bars": 3}), "close", json!({"kind": "equal"})), "c1 = close == shift(close, 3)");
        assert_eq!(expr(same(), "open", json!({"kind": "above_by", "pct": 5.0})), "c1 = (close - open) * 100 >= 5 * open");
        assert_eq!(expr(same(), "open", json!({"kind": "above_by", "pct": 3.3})), "c1 = (close - open) * 1000 >= 33 * open");
        assert_eq!(expr(same(), "open", json!({"kind": "below_by", "pct": 0.05})), "c1 = (open - close) * 10000 >= 5 * open");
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
            let converted = convert(&screen(vec![condition.clone(), json!({"kind": "change", "period": "D", "recentBars": 1, "back": 1, "minPct": 5.0, "maxPct": null})]), &no_indicators());
            assert!(script::compile(code_of(&converted)).is_ok(), "{condition}: {}", code_of(&converted));
            match left_out {
                None => assert_eq!((converted.left_out.len(), converted.conditions), (0, 2), "{condition}: {:?}", converted.left_out),
                Some(name) => {
                    assert_eq!((converted.left_out.len(), converted.conditions), (1, 1), "{condition}: {:?}", converted.left_out);
                    assert!(converted.left_out[0].reason.starts_with(name), "{}", converted.left_out[0].reason);
                    assert_eq!(converted.left_out[0].condition, Some(1));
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
            {"kind": "rank", "by": "traded_value", "within": 30},
            {"kind": "volume_pivot_breakout", "period": "D", "recentBars": 1, "n": 4},
            {"kind": "quote_wall", "period": "5m", "recentBars": 1, "side": "ask", "basis": "same", "test": "fresh_reach", "minWallWon": 100_000_000},
            {"kind": "quote_totals", "period": "5m", "recentBars": 1, "mode": "to_buy", "minRatio": 1.5, "minTotalWon": null},
            {"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "breakout", "value": 2.0, "direction": "up"}, "minTotalWon": null},
            {"kind": "rsi", "period": "D", "recentBars": 1, "length": 14, "test": {"kind": "range", "min": null, "max": 30.0}}
        ]})).unwrap();
        let converted = convert(&screen, &no_indicators());
        assert_eq!(converted.conditions, 2);
        let numbers: Vec<_> = converted.left_out.iter().map(|left| left.condition).collect();
        assert_eq!(numbers, (2..=7).map(Some).collect::<Vec<_>>(), "{:?}", converted.left_out);
        let reason = |at: usize| converted.left_out[at].reason.as_str();
        assert!(reason(0).contains("5분봉 급증 조건은 옮기지 않습니다"), "{}", reason(0));
        assert!(reason(1).contains("거래대금 순위"), "{}", reason(1));
        assert!(reason(2).contains("거래량 기준봉 고가 돌파"), "{}", reason(2));
        assert!(reason(3).contains("호가벽 도달"), "{}", reason(3));
        assert!(reason(4).contains("호가 총잔량 우위"), "{}", reason(4));
        assert_eq!(reason(5), "호가비 조건은 분봉 전용 호가 조건이라 전략 코드로 옮길 수 없습니다");
        assert_eq!(code_of(&converted), "strategy(\"가\\\"나\", period=\"1D\")\n\nuniverse(markets=\"kosdaq\", exclude=\"\")\n\nc1 = tf(\"1W\", close == highest(close, 5), current=True)\nc2 = rsi(close, 14) <= 30\n\nbuy(when=c1 and c2)\ntime_stop(20)\n");
        script::compile(code_of(&converted)).unwrap();
        let empty = convert(&screen_of_nothing(), &no_indicators());
        assert_eq!((empty.source, empty.left_out), (None, vec![]), "옮길 조건이 없으면 코드를 주지 않는다");
    }

    #[test]
    fn a_partly_translated_or_group_says_it_picks_fewer_than_the_screen() {
        let change = || json!({"kind": "change", "period": "D", "recentBars": 1, "back": 1, "minPct": 5.0, "maxPct": null});
        let rank = || json!({"kind": "rank", "by": "gain", "within": 20});
        let reasons = |conditions: Vec<Value>, or_with_previous: &[u32]| convert(&joined(conditions, or_with_previous), &no_indicators()).left_out.into_iter().map(|left| (left.condition, left.reason.ends_with(PARTIAL_OR_GROUP))).collect::<Vec<_>>();
        assert_eq!(reasons(vec![change(), rank()], &[1]), [(Some(2), true)]);
        assert_eq!(reasons(vec![rank(), change()], &[1]), [(Some(1), true)]);
        assert_eq!(reasons(vec![rank(), rank(), change()], &[1]), [(Some(1), false), (Some(2), false)], "묶음이 통째로 빠지면 남은 조건을 말하지 않는다");
        assert_eq!(reasons(vec![change(), rank()], &[]), [(Some(2), false)]);
    }

    #[test]
    fn a_condition_that_would_push_the_code_over_a_strategy_limit_is_named_and_left_out() {
        let conditions: Vec<Value> = (0..10).map(|i| json!({"kind": "ma_alignment", "period": "D", "recentBars": 1, "method": "ema", "lengths": (0..60).map(|n| 2 + i * 60 + n).collect::<Vec<u32>>(), "order": "bullish"})).collect();
        let converted = convert(&screen(conditions), &no_indicators());
        let source = code_of(&converted);
        script::compile(source).unwrap();
        assert!(converted.conditions >= 1 && converted.conditions < 10, "{}", converted.conditions);
        assert_eq!(converted.left_out.len(), 10 - converted.conditions, "{:?}", converted.left_out);
        assert!(converted.left_out.iter().all(|left| left.reason.starts_with("이평 정배열·역배열 조건까지 넣으면 전략 코드의 한도를 넘어")), "{:?}", converted.left_out);
        assert_eq!(converted.left_out[0].condition, Some(converted.conditions as u32 + 1));
    }

    #[test]
    fn a_rank_condition_is_named_and_left_out_of_the_code() {
        let screen: Screen = serde_json::from_value(json!({"id": "S6", "name": "순위", "markets": [], "exclude": [], "conditions": [
            {"kind": "rank", "by": "gain", "within": 20},
            {"kind": "rsi", "period": "D", "recentBars": 1, "length": 14, "test": {"kind": "range", "min": null, "max": 30.0}}
        ]})).unwrap();
        let converted = convert(&screen, &no_indicators());
        assert_eq!(converted.conditions, 1);
        assert_eq!(converted.left_out.len(), 1, "{:?}", converted.left_out);
        assert!(converted.left_out[0].reason.contains("상승률 순위 조건은"), "{}", converted.left_out[0].reason);
        script::compile(code_of(&converted)).unwrap();
    }

    #[test]
    fn the_volume_pivot_breakout_is_named_and_left_out_of_the_code() {
        let screen: Screen = serde_json::from_value(json!({"id": "S5", "name": "기준봉", "markets": [], "exclude": [], "conditions": [
            {"kind": "volume_pivot_breakout", "period": "D", "recentBars": 1, "n": 4}
        ]})).unwrap();
        let converted = convert(&screen, &no_indicators());
        assert_eq!((converted.conditions, &converted.source), (0, &None));
        assert_eq!(converted.left_out.len(), 1, "{:?}", converted.left_out);
        assert!(converted.left_out[0].reason.contains("거래량 기준봉 고가 돌파 조건은"), "{}", converted.left_out[0].reason);
    }

    #[test]
    fn market_and_kind_ranges_become_a_universe_and_status_exclusions_are_named() {
        let ranged = |exclude: Value| {
            let rsi = json!({"kind": "rsi", "period": "D", "recentBars": 1, "length": 14, "test": {"kind": "range", "min": null, "max": 30.0}});
            convert(&serde_json::from_value(json!({"id": "S3", "name": "범위", "markets": [], "exclude": exclude, "conditions": [rsi]})).unwrap(), &no_indicators())
        };
        let converted = ranged(json!(["etf", "spac", "managed", "trading_halted"]));
        assert_eq!(code_of(&converted), "strategy(\"범위\", period=\"1D\")\n\nuniverse(markets=\"kospi+kosdaq\", exclude=\"etf,spac\")\n\nc1 = rsi(close, 14) <= 30\n\nbuy(when=c1)\ntime_stop(20)\n");
        assert_eq!(converted.left_out, [LeftOutCondition { condition: None, reason: "관리종목·거래정지 제외는 오늘 지정된 상태라 지난 날에 적용하면 결과가 달라져 옮기지 않았습니다".into() }]);
        script::compile(code_of(&converted)).unwrap();
        assert!(!code_of(&ranged(json!(["managed"]))).contains("universe"));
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
                    let converted = convert(&screen, &no_indicators());
                    assert_eq!((converted.left_out.len(), converted.conditions), (0, 3), "{:?}", converted.left_out);
                    let (screener, code) = (screener_picks(&edition, &store, &screen), code_picks(&edition, code_of(&converted)));
                    if screener != code {
                        let only_screener: Vec<_> = screener.difference(&code).collect();
                        let only_code: Vec<_> = code.difference(&screener).collect();
                        differing.push(format!("{}: 조건검색만 {only_screener:?} / 코드만 {only_code:?}", code_of(&converted)));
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
            let converted = convert(&joined(conditions, or_with_previous), &no_indicators());
            let line = converted.source.as_deref().map(|source| {
                assert!(script::compile(source).is_ok(), "{source}");
                source.lines().find_map(|line| line.strip_prefix("buy(when=")?.strip_suffix(')')).unwrap().to_owned()
            });
            (line.unwrap_or_default(), converted.conditions, converted.left_out.len())
        };
        assert_eq!(when(vec![change(1), change(2), change(3)], &[1]), ("(c1 or c2) and c3".to_owned(), 3, 0));
        assert_eq!(when(vec![change(1), change(2), change(3)], &[2]), ("c1 and (c2 or c3)".to_owned(), 3, 0));
        assert_eq!(when(vec![change(1), change(2), change(3)], &[1, 2]), ("(c1 or c2 or c3)".to_owned(), 3, 0));
        assert_eq!(when(vec![change(1), rank(), change(3)], &[1, 2]), ("(c1 or c2)".to_owned(), 2, 1));
        assert_eq!(when(vec![change(1), rank(), change(3)], &[1]), ("c1 and c2".to_owned(), 2, 1));
        assert_eq!(when(vec![rank(), rank(), change(3)], &[1]), ("c1".to_owned(), 1, 2));
        assert_eq!(when(vec![rank(), rank()], &[1]), (String::new(), 0, 2));
    }

    const WEB_FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/src/features/backtest-page/fromScreen/converted.fixture.json");
    const WRITE_WEB_FIXTURE: &str = "WRITE_SCREEN_FIXTURE";

    fn bar_branches() -> Vec<(&'static str, &'static str, Value)> {
        let range = |min: Option<f64>, max: Option<f64>| json!({"kind": "range", "min": min, "max": max});
        let compare = |left: &str, bar: Value, right: &str, test: Value| json!({"left": left, "bar": bar, "right": right, "test": test});
        let same = || json!({"kind": "same"});
        let previous = || json!({"kind": "previous"});
        let toward = |kind: &str| json!({"kind": kind});
        let extreme = |field: &str, n: u32| json!({"field": field, "n": n});
        let ma = |field: &str, method: &str, length: u32, side: &str| json!({"field": field, "method": method, "length": length, "side": side});
        let cross = |method: &str, fast: Option<u32>, direction: &str| json!({"method": method, "fast": fast, "slow": 20, "direction": direction});
        let macd = |test: Value| json!({"fast": 12, "slow": 26, "signal": 9, "test": test});
        let stochastic = |test: Value| json!({"k": 14, "d": 3, "smooth": 3, "test": test});
        let cloud = |displacement: u32, test: Value| json!({"conversion": 9, "base": 26, "spanB": 52, "displacement": displacement, "test": test});
        vec![
            ("신고가 종가", "new_high", extreme("close", 20)),
            ("신고가 고가", "new_high", extreme("high", 120)),
            ("신고가 시가", "new_high", extreme("open", 20)),
            ("신고가 저가", "new_high", extreme("low", 20)),
            ("신고가 거래량", "new_high", extreme("volume", 10)),
            ("신고가 거래대금", "new_high", extreme("traded_value", 4)),
            ("신저가 저가", "new_low", extreme("low", 20)),
            ("신저가 종가", "new_low", extreme("close", 60)),
            ("신저가 거래량", "new_low", extreme("volume", 10)),
            ("값 범위 종가 하한", "value_range", json!({"field": "close", "min": 6000.0, "max": null})),
            ("값 범위 종가 상한", "value_range", json!({"field": "close", "min": null, "max": 30000.0})),
            ("값 범위 종가 둘 다", "value_range", json!({"field": "close", "min": 6000.0, "max": 30000.0})),
            ("값 범위 거래량", "value_range", json!({"field": "volume", "min": 500000.0, "max": null})),
            ("값 범위 거래대금", "value_range", json!({"field": "traded_value", "min": 1000000000.0, "max": 50000000000.0})),
            ("등락률 하한", "change", json!({"back": 1, "minPct": 5.0, "maxPct": null})),
            ("등락률 상한", "change", json!({"back": 5, "minPct": null, "maxPct": -3.0})),
            ("등락률 둘 다", "change", json!({"back": 2, "minPct": 1.0, "maxPct": 5.0})),
            ("주가 비교 높음", "price_compare", compare("close", same(), "open", toward("above"))),
            ("주가 비교 이상", "price_compare", compare("close", same(), "open", toward("at_least"))),
            ("주가 비교 낮음", "price_compare", compare("close", previous(), "low", toward("below"))),
            ("주가 비교 이하", "price_compare", compare("low", previous(), "high", toward("at_most"))),
            ("주가 비교 같음", "price_compare", compare("high", same(), "close", toward("equal"))),
            ("주가 비교 이상 높음", "price_compare", compare("open", previous(), "close", json!({"kind": "above_by", "pct": 0.3}))),
            ("주가 비교 이상 낮음", "price_compare", compare("close", same(), "open", json!({"kind": "below_by", "pct": 0.5}))),
            ("주가 비교 몇 봉 전", "price_compare", compare("close", json!({"kind": "ago", "bars": 3}), "high", json!({"kind": "above_by", "pct": 3.0}))),
            ("고가 근접", "near_extreme", json!({"extreme": "high", "n": 60, "withinPct": 3.0})),
            ("저가 근접", "near_extreme", json!({"extreme": "low", "n": 10, "withinPct": 5.0})),
            ("고가 근접 소수", "near_extreme", json!({"extreme": "high", "n": 20, "withinPct": 1.4})),
            ("등락률 소수", "change", json!({"back": 1, "minPct": 1.5, "maxPct": 5.25})),
            ("거래량 % 소수", "volume_percent", json!({"minPct": 152.5})),
            ("거래량 급증", "surge", json!({"field": "volume", "n": 20, "times": 3.0})),
            ("거래대금 급증", "surge", json!({"field": "traded_value", "n": 5, "times": 1.5})),
            ("거래량 %", "volume_percent", json!({"minPct": 150.0})),
            ("이평 위", "ma_position", ma("close", "sma", 20, "above")),
            ("이평 아래", "ma_position", ma("low", "ema", 10, "below")),
            ("정배열 둘", "ma_alignment", json!({"method": "ema", "lengths": [5, 20], "order": "bullish"})),
            ("역배열 셋", "ma_alignment", json!({"method": "sma", "lengths": [5, 20, 60], "order": "bearish"})),
            ("정배열 넷", "ma_alignment", json!({"method": "ema", "lengths": [5, 10, 20, 60], "order": "bullish"})),
            ("종가 이평 돌파", "ma_cross", cross("sma", None, "up")),
            ("데드크로스", "ma_cross", cross("ema", Some(5), "down")),
            ("RSI 하한", "rsi", json!({"length": 14, "test": range(Some(50.0), None)})),
            ("RSI 상한", "rsi", json!({"length": 14, "test": range(None, Some(30.0))})),
            ("RSI 둘 다", "rsi", json!({"length": 14, "test": range(Some(30.0), Some(70.0))})),
            ("RSI 위로 돌파", "rsi", json!({"length": 14, "test": {"kind": "breakout", "value": 50.0, "direction": "up"}})),
            ("RSI 아래로 돌파", "rsi", json!({"length": 14, "test": {"kind": "breakout", "value": 70.0, "direction": "down"}})),
            ("MACD 신호선 위로 교차", "macd", macd(json!({"kind": "signal_cross", "direction": "up"}))),
            ("MACD 신호선 아래로 교차", "macd", macd(json!({"kind": "signal_cross", "direction": "down"}))),
            ("MACD 0선 위로", "macd", macd(json!({"kind": "zero_breakout", "direction": "up"}))),
            ("MACD 0선 아래로", "macd", macd(json!({"kind": "zero_breakout", "direction": "down"}))),
            ("MACD 신호선 위", "macd", macd(json!({"kind": "vs_signal", "side": "above"}))),
            ("MACD 신호선 아래", "macd", macd(json!({"kind": "vs_signal", "side": "below"}))),
            ("스토캐스틱 위로 교차", "stochastic", stochastic(json!({"kind": "cross", "direction": "up"}))),
            ("스토캐스틱 아래로 교차", "stochastic", stochastic(json!({"kind": "cross", "direction": "down"}))),
            ("스토캐스틱 하한", "stochastic", stochastic(range(Some(20.0), None))),
            ("스토캐스틱 상한", "stochastic", stochastic(range(None, Some(80.0)))),
            ("스토캐스틱 둘 다", "stochastic", stochastic(range(Some(20.0), Some(80.0)))),
            ("볼린저 위 이탈", "bollinger", json!({"length": 20, "k": 2.0, "test": {"kind": "outside", "side": "above"}})),
            ("볼린저 아래 이탈", "bollinger", json!({"length": 10, "k": 1.5, "test": {"kind": "outside", "side": "below"}})),
            ("볼린저 위 선 돌파", "bollinger", json!({"length": 20, "k": 2.0, "test": {"kind": "cross", "band": "upper", "direction": "up"}})),
            ("볼린저 아래 선 이탈", "bollinger", json!({"length": 20, "k": 2.0, "test": {"kind": "cross", "band": "lower", "direction": "down"}})),
            ("구름 위", "ichimoku", cloud(26, json!({"kind": "cloud", "side": "above"}))),
            ("구름 아래", "ichimoku", cloud(26, json!({"kind": "cloud", "side": "below"}))),
            ("전환선 위로 교차", "ichimoku", cloud(26, json!({"kind": "cross", "direction": "up"}))),
            ("전환선 아래로 교차", "ichimoku", cloud(26, json!({"kind": "cross", "direction": "down"}))),
            ("구름 설정 바꿈", "ichimoku", cloud(22, json!({"kind": "cloud", "side": "above"}))),
        ]
    }

    fn web_fixture_screens() -> Vec<(String, Screen)> {
        let mut screens = Vec::new();
        for (label, kind, rest) in bar_branches() {
            for recent in [1, 3] {
                let mut condition = rest.clone();
                condition["kind"] = json!(kind);
                condition["period"] = json!("D");
                condition["recentBars"] = json!(recent);
                let name = if recent == 1 { label.to_string() } else { format!("{label} 최근 {recent}") };
                screens.push((name, screen(vec![condition])));
            }
        }
        let program = |days, min, max| flow("program_net_buy", days, min, max);
        let whale = |days, min, max| flow("whale_net_buy", days, min, max);
        let others = [
            ("시가총액 하한", cap(Some(2e11), None)),
            ("시가총액 상한", cap(None, Some(2e11))),
            ("시가총액 둘 다", cap(Some(1e11), Some(3e11))),
            ("프로그램 하한", program(5, Some(100.0), None)),
            ("프로그램 상한 0", program(1, None, Some(0.0))),
            ("프로그램 둘 다", program(3, Some(-200.0), Some(100.0))),
            ("고래 하한", whale(5, Some(0.5), None)),
            ("고래 음수 상한", whale(2, None, Some(-50.0))),
            ("VI 1일", vi(1, 1)),
            ("VI 며칠", vi(5, 3)),
        ];
        screens.extend(others.into_iter().map(|(label, condition)| (label.to_string(), screen(vec![condition]))));
        let change = || json!({"kind": "change", "period": "D", "recentBars": 1, "back": 1, "minPct": 5.0, "maxPct": null});
        let range = || json!({"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": 6000.0, "max": 30000.0});
        let high = || json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 60});
        screens.push(("또는 묶음".to_string(), joined(vec![range(), program(5, Some(100.0), None), change()], &[1])));
        screens.push(("시장과 제외".to_string(), Screen { markets: vec![crate::api::Market::Kosdaq], exclude: vec![ExcludeKind::Etf, ExcludeKind::Spac], ..screen(vec![high()]) }));
        screens.push(("한글과 따옴표 이름".to_string(), Screen { name: "\"급등\" 후보 \\ '눌림'".to_string(), ..screen(vec![high(), change()]) }));
        let mine_cases = [
            ("내 지표 참거짓", vec![holds("trend", 1, "variable", "up")]),
            ("내 지표 참거짓 최근 3", vec![holds("trend", 3, "variable", "up")]),
            ("내 지표 값 비교", vec![mine("trend", 1, "variable", "gap", against("above", 1.5), json!({}))]),
            ("내 지표 변수끼리", vec![mine("trend", 1, "variable", "fast", between("above", "variable", "slow"), json!({}))]),
            ("내 지표 돌파", vec![mine("trend", 10, "variable", "gap", against("cross_up", 0.0), json!({}))]),
            ("내 지표 def", vec![holds("function", 1, "variable", "broad")]),
            ("내 지표 if", vec![holds("branch", 1, "variable", "up")]),
            ("내 지표 for", vec![holds("loop", 1, "variable", "up")]),
            ("내 지표 for bar", vec![mine("bars", 3, "variable", "run", against("above", 1.0), json!({}))]),
            ("내 지표 바꾼 param", vec![mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 30.0}))]),
            ("내 지표 한글 이름", vec![mine("korean", 2, "variable", "위", json!({"kind": "holds"}), json!({"기간": 20.0}))]),
            ("내 지표 두 번", vec![mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 3.0})), mine("trend", 1, "variable", "up", json!({"kind": "holds"}), json!({"n": 50.0}))]),
        ];
        screens.extend(mine_cases.into_iter().map(|(label, conditions)| (label.to_string(), screen(conditions))));
        screens
    }

    fn in_long_bars(screen: &Screen, period: &str) -> Option<Screen> {
        let mut written = serde_json::to_value(screen).unwrap();
        let daily = written["conditions"].as_array().unwrap().clone();
        let moved = in_period(&daily, period);
        (moved != daily).then(|| {
            written["conditions"] = json!(moved);
            serde_json::from_value(written).unwrap()
        })
    }

    fn mixed_bar_screens() -> Vec<(String, Screen)> {
        let change = json!({"kind": "change", "period": "W", "recentBars": 1, "back": 1, "minPct": 5.0, "maxPct": null});
        let range = json!({"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": 6000.0, "max": 30000.0});
        let high = json!({"kind": "new_high", "period": "M", "recentBars": 1, "field": "high", "n": 60});
        let mixed = vec![range, change, high];
        vec![("일봉 주봉 월봉 섞음".to_string(), screen(mixed.clone())), ("일봉 주봉 월봉 또는 묶음".to_string(), joined(mixed, &[2]))]
    }

    #[test]
    fn the_web_reads_exactly_what_the_converter_writes() {
        let owned = owned_indicators();
        let copies = [("복사본 프로그램", flow("program_net_buy", 5, Some(100.0), None)), ("복사본 급증", json!({"kind": "surge", "period": "D", "recentBars": 3, "field": "volume", "n": 20, "times": 1.5}))].map(|(label, original)| {
            let (copy, source) = copy_of(&original, "copy", json!({}));
            (label.to_string(), screen(vec![copy]), IndicatorSources::Account(BTreeMap::from([("copy".to_owned(), source)])))
        });
        let daily: Vec<(String, Screen, IndicatorSources)> = web_fixture_screens().into_iter().map(|(name, screen)| (name, screen, owned.clone())).chain(copies).collect();
        let long = [("W", "주봉"), ("M", "월봉")].into_iter().flat_map(|(period, suffix)| daily.iter().filter_map(move |(name, screen, sources)| Some((format!("{name} {suffix}"), in_long_bars(screen, period)?, sources.clone()))));
        let mixed = mixed_bar_screens().into_iter().map(|(name, screen)| (name, screen, owned.clone()));
        let cases: Vec<Value> = daily.iter().cloned().chain(long).chain(mixed)
            .map(|(name, screen, sources)| {
                let converted = convert(&screen, &sources);
                assert!(converted.left_out.is_empty(), "{name}: {:?}", converted.left_out);
                json!({"name": name, "source": code_of(&converted)})
            })
            .collect();
        let written = serde_json::to_string_pretty(&cases).unwrap() + "\n";
        if std::env::var_os(WRITE_WEB_FIXTURE).is_some() {
            std::fs::write(WEB_FIXTURE, &written).unwrap();
        }
        let committed = std::fs::read_to_string(WEB_FIXTURE).unwrap_or_default();
        assert!(committed == written, "{WEB_FIXTURE}가 변환기 출력과 다릅니다. {WRITE_WEB_FIXTURE}=1 python3 scripts/dev.py cargo test -p server the_web_reads_exactly 로 다시 만들고, web의 converted.node.test.ts를 돌려 함께 커밋하세요");
    }

    fn screen_of_nothing() -> Screen {
        serde_json::from_value(json!({"id": "S2", "name": "빈 조건식", "markets": [], "exclude": [], "conditions": []})).unwrap()
    }
}
