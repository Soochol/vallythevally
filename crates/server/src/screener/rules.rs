use std::fmt;

use super::exact::Decimal;
use super::indicator::Indicator;
use super::line::{Kind, Line, PivotBreakoutOptions};
use super::market_cap::MarketCapRange;
use super::micro::MicroRule;
use super::minute::QuoteColumnNeeds;
use super::quote::QuoteRatioRule;
use super::rank::RankRule;
use super::period::{MinutePeriod, is_minute, minute_retention, period_name};
use crate::api::{BarField, Bound, Condition, ExcludeKind, Extreme, Market, MinuteBarMode, QuoteRatioTest, RsiTest, Screen, ScreenPeriod, StochasticTest, SurgeField};

const MAX_MICRO_DAYS: u32 = 60;

pub(crate) struct RunnableScreen {
    pub(super) lines: Vec<Line>,
    pub(super) market_caps: Vec<MarketCapRange>,
    pub(super) ranks: Vec<RankRule>,
    pub(super) micros: Vec<MicroRule>,
    pub(super) markets: Vec<Market>,
    pub(super) exclude: Vec<ExcludeKind>,
    pub(super) minute_bars: MinuteBarMode,
}

impl RunnableScreen {
    pub(super) fn covers(&self, market: Market) -> bool {
        self.markets.is_empty() || self.markets.contains(&market)
    }

    pub(super) fn has_minute_lines(&self) -> bool {
        self.lines.iter().any(|line| is_minute(line.period))
    }

    pub(super) fn has_calendar_lines(&self) -> bool {
        self.lines.iter().any(|line| !is_minute(line.period)) || !self.market_caps.is_empty() || !self.ranks.is_empty()
    }

    pub(super) fn minute_periods(&self) -> Vec<MinutePeriod> {
        let mut out = Vec::new();
        for line in &self.lines {
            if let Some(period) = MinutePeriod::of(line.period)
                && !out.contains(&period)
            {
                out.push(period);
            }
        }
        out
    }

    pub(super) fn quote_column_needs(&self) -> QuoteColumnNeeds {
        let mut needs = QuoteColumnNeeds::default();
        for line in &self.lines {
            match line.kind {
                Kind::QuoteWall { .. } => needs.peaks = true,
                Kind::QuoteTotals { .. } | Kind::QuoteRatio { .. } => needs.totals = true,
                _ => {}
            }
        }
        needs
    }

    pub(super) fn quote_column_needs_for(&self, period: MinutePeriod) -> QuoteColumnNeeds {
        let target = period.screen_period();
        let mut needs = QuoteColumnNeeds::default();
        for line in &self.lines {
            if line.period != target {
                continue;
            }
            match line.kind {
                Kind::QuoteWall { .. } => needs.peaks = true,
                Kind::QuoteTotals { .. } | Kind::QuoteRatio { .. } => needs.totals = true,
                _ => {}
            }
        }
        needs
    }

    pub(super) fn uses_quote_cells(&self) -> bool {
        self.quote_column_needs().any()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Invalid(String);

impl Invalid {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Invalid(message.into())
    }
}

impl fmt::Display for Invalid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

pub(crate) fn parse_screen(screen: &Screen) -> Result<RunnableScreen, Invalid> {
    let (mut lines, mut market_caps, mut ranks, mut micros) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (k, condition) in screen.conditions.iter().enumerate() {
        match rule_of(condition).map_err(|why| Invalid(format!("조건식 {}의 {}번째 조건: {why}", screen.name, k + 1)))? {
            Rule::Bars(line) => lines.push(line),
            Rule::MarketCap(range) => market_caps.push(range),
            Rule::Rank(rule) => ranks.push(rule),
            Rule::Micro(rule) => micros.push(rule),
        }
    }
    Ok(RunnableScreen { lines, market_caps, ranks, micros, markets: screen.markets.clone(), exclude: screen.exclude.clone(), minute_bars: screen.minute_bars })
}

enum Rule {
    Bars(Line),
    MarketCap(MarketCapRange),
    Rank(RankRule),
    Micro(MicroRule),
}

#[derive(Debug, Clone, Copy)]
enum Allowed {
    Any,
    NonNegative,
    Positive,
    Percent,
}

impl Allowed {
    fn decimal(self, what: &str, value: f64) -> Result<Decimal, String> {
        let (fits, rule) = match self {
            Allowed::Any => ((f64::MIN..=f64::MAX).contains(&value), "유한한 수"),
            Allowed::NonNegative => ((0.0..=f64::MAX).contains(&value), "0 이상의 유한한 수"),
            Allowed::Positive => (value > 0.0 && value <= f64::MAX, "0보다 큰 유한한 수"),
            Allowed::Percent => ((0.0..=100.0).contains(&value), "0~100인 수"),
        };
        let invalid = || format!("{what}는 {rule}여야 합니다: {value}");
        if fits { Decimal::of(value).ok_or_else(invalid) } else { Err(invalid()) }
    }
}

fn at_least_one(what: &str, value: u32) -> Result<(), String> {
    if value >= 1 { Ok(()) } else { Err(format!("{what}는 1 이상이어야 합니다")) }
}

fn require_minute(period: ScreenPeriod, label: &str) -> Result<(), String> {
    if is_minute(period) { Ok(()) } else { Err(format!("{label} 조건은 분봉 주기에서만 쓸 수 있습니다")) }
}

fn positive_opt_u64(what: &str, value: Option<u64>) -> Result<(), String> {
    if value == Some(0) { Err(format!("{what}는 1 이상이어야 합니다")) } else { Ok(()) }
}

fn micro_days(value: u32) -> Result<(), String> {
    if (1..=MAX_MICRO_DAYS).contains(&value) { Ok(()) } else { Err(format!("days는 1~{MAX_MICRO_DAYS}여야 합니다")) }
}

fn indicator_length(what: &str, value: u16) -> Result<(), String> {
    if value >= 1 { Ok(()) } else { Err(format!("{what}는 1~65,535여야 합니다")) }
}

fn fast_below_slow(fast: u16, slow: u16) -> Result<(), String> {
    if fast < slow { Ok(()) } else { Err(format!("fast는 slow보다 작아야 합니다: fast={fast}, slow={slow}")) }
}

fn bounds(min: Bound, max: Bound, allowed: Allowed) -> Result<(Option<Decimal>, Option<Decimal>), String> {
    let lowest = min.0.map(|v| allowed.decimal("min", v)).transpose()?;
    let highest = max.0.map(|v| allowed.decimal("max", v)).transpose()?;
    match (min.0, max.0) {
        (None, None) => Err("min과 max 가운데 하나는 있어야 합니다".to_owned()),
        (Some(lo), Some(hi)) if lo > hi => Err(format!("min은 max 이하여야 합니다: min={lo}, max={hi}")),
        _ => Ok((lowest, highest)),
    }
}

fn surged(field: SurgeField) -> BarField {
    match field {
        SurgeField::Volume => BarField::Volume,
        SurgeField::TradedValue => BarField::TradedValue,
    }
}

fn validate_minute_lookback(line: &Line) -> Result<(), String> {
    let Some(retention) = minute_retention(line.period) else {
        return Ok(());
    };
    let required = u64::try_from(line.needed_bars().max(1)).unwrap_or(u64::MAX).saturating_add(u64::from(line.recent_bars).saturating_sub(1));
    if required > u64::from(retention.bars) {
        let name = period_name(line.period);
        return Err(format!("{name} 조건은 필요 봉 수({required}봉)가 보관한 {name}(약 {}봉, {}거래일)보다 깁니다", retention.bars, retention.days));
    }
    Ok(())
}

fn rule_of(condition: &Condition) -> Result<Rule, String> {
    let line = |period, recent_bars, kind| {
        let built = Line { period, recent_bars, kind };
        validate_minute_lookback(&built)?;
        Ok(Rule::Bars(built))
    };
    let indicator = |period, recent_bars, built: Result<Indicator, &'static str>| line(period, recent_bars, Kind::Indicator(built?));
    match *condition {
        Condition::NewHigh { period, recent_bars, field, n } => {
            at_least_one("n", n)?;
            line(period, recent_bars, Kind::NewExtreme { extreme: Extreme::High, field, n })
        }
        Condition::NewLow { period, recent_bars, field, n } => {
            at_least_one("n", n)?;
            line(period, recent_bars, Kind::NewExtreme { extreme: Extreme::Low, field, n })
        }
        Condition::ValueRange { period, recent_bars, field, min, max } => {
            let (min, max) = bounds(min, max, Allowed::NonNegative)?;
            line(period, recent_bars, Kind::ValueRange { field, min, max })
        }
        Condition::Change { period, recent_bars, back, min_pct, max_pct } => {
            at_least_one("back", back)?;
            let (min_pct, max_pct) = bounds(min_pct, max_pct, Allowed::Any)?;
            line(period, recent_bars, Kind::Change { back, min_pct, max_pct })
        }
        Condition::NearExtreme { period, recent_bars, extreme, n, within_pct } => {
            at_least_one("n", n)?;
            let within_pct = Allowed::Percent.decimal("withinPct", within_pct)?;
            line(period, recent_bars, Kind::NearExtreme { extreme, n, within_pct })
        }
        Condition::Surge { period, recent_bars, field, n, times } => {
            at_least_one("n", n)?;
            let times = Allowed::Positive.decimal("times", times)?;
            line(period, recent_bars, Kind::Surge { field: surged(field), n, times })
        }
        Condition::VolumePercent { period, recent_bars, min_pct } => {
            let min_pct = Allowed::Positive.decimal("minPct", min_pct)?;
            line(period, recent_bars, Kind::VolumePercent { min_pct })
        }
        Condition::VolumePivotBreakout {
            period,
            recent_bars,
            n,
            streak,
            within,
            close_vs_pivot_min_pct,
            close_vs_pivot_max_pct,
        } => {
            at_least_one("n", n)?;
            if let Some(s) = streak {
                at_least_one("streak", s)?;
            }
            if let Some(w) = within {
                at_least_one("within", w)?;
            }
            let close_min_pct = close_vs_pivot_min_pct
                .map(|v| Allowed::Any.decimal("closeVsPivotMinPct", v))
                .transpose()?;
            let close_max_pct = close_vs_pivot_max_pct
                .map(|v| Allowed::Any.decimal("closeVsPivotMaxPct", v))
                .transpose()?;
            if let (Some(lo), Some(hi)) = (close_vs_pivot_min_pct, close_vs_pivot_max_pct)
                && lo > hi
            {
                return Err(format!("closeVsPivotMinPct는 closeVsPivotMaxPct 이하여야 합니다: min={lo}, max={hi}"));
            }
            line(
                period,
                recent_bars,
                Kind::VolumePivotBreakout(PivotBreakoutOptions {
                    n,
                    streak,
                    within,
                    close_min_pct,
                    close_max_pct,
                }),
            )
        }
        Condition::MaPosition { period, recent_bars, field, method, length, side } => {
            indicator_length("length", length)?;
            indicator(period, recent_bars, Indicator::ma_position(field, method, length, side))
        }
        Condition::MaAlignment { period, recent_bars, method, ref lengths, order } => {
            for &length in lengths {
                indicator_length("lengths", length)?;
            }
            if !(2..=5).contains(&lengths.len()) {
                return Err(format!("lengths는 2~5개여야 합니다: {}개", lengths.len()));
            }
            if lengths.windows(2).any(|pair| pair[0] >= pair[1]) {
                return Err(format!("lengths는 겹치지 않고 커지는 순서여야 합니다: {lengths:?}"));
            }
            indicator(period, recent_bars, Indicator::ma_alignment(method, lengths, order))
        }
        Condition::MaCross { period, recent_bars, method, fast, slow, direction } => {
            indicator_length("slow", slow)?;
            if let Some(fast) = fast {
                indicator_length("fast", fast)?;
                fast_below_slow(fast, slow)?;
            }
            indicator(period, recent_bars, Indicator::ma_cross(method, fast, slow, direction))
        }
        Condition::Rsi { period, recent_bars, length, test } => {
            indicator_length("length", length)?;
            match test {
                RsiTest::Range { min, max } => {
                    bounds(min, max, Allowed::Percent)?;
                }
                RsiTest::Breakout { value, .. } => {
                    Allowed::Percent.decimal("value", value)?;
                }
            }
            indicator(period, recent_bars, Indicator::rsi(length, test))
        }
        Condition::Macd { period, recent_bars, fast, slow, signal, test } => {
            indicator_length("fast", fast)?;
            indicator_length("slow", slow)?;
            indicator_length("signal", signal)?;
            fast_below_slow(fast, slow)?;
            indicator(period, recent_bars, Indicator::macd(fast, slow, signal, test))
        }
        Condition::Stochastic { period, recent_bars, k, d, smooth, test } => {
            indicator_length("k", k)?;
            indicator_length("d", d)?;
            indicator_length("smooth", smooth)?;
            if let StochasticTest::Range { min, max } = test {
                bounds(min, max, Allowed::Percent)?;
            }
            indicator(period, recent_bars, Indicator::stochastic(k, d, smooth, test))
        }
        Condition::Bollinger { period, recent_bars, length, k, test } => {
            indicator_length("length", length)?;
            Allowed::Positive.decimal("k", k)?;
            indicator(period, recent_bars, Indicator::bollinger(length, k, test))
        }
        Condition::Ichimoku { period, recent_bars, conversion, base, span_b, displacement, test } => {
            indicator_length("conversion", conversion)?;
            indicator_length("base", base)?;
            indicator_length("spanB", span_b)?;
            indicator_length("displacement", displacement)?;
            indicator(period, recent_bars, Indicator::ichimoku(conversion, base, span_b, displacement, test))
        }
        Condition::Rank { by, within } => {
            at_least_one("within", within)?;
            Ok(Rule::Rank(RankRule { by, within }))
        }
        Condition::MarketCap { min, max } => {
            let (min, max) = bounds(min, max, Allowed::NonNegative)?;
            Ok(Rule::MarketCap(MarketCapRange { min, max }))
        }
        Condition::ProgramNetBuy { days, min_million_won, max_million_won } => {
            micro_days(days)?;
            let (min, max) = bounds(min_million_won, max_million_won, Allowed::Any)?;
            Ok(Rule::Micro(MicroRule::ProgramNetBuy { days, min, max }))
        }
        Condition::WhaleNetBuy { days, min_million_won, max_million_won } => {
            micro_days(days)?;
            let (min, max) = bounds(min_million_won, max_million_won, Allowed::Any)?;
            Ok(Rule::Micro(MicroRule::WhaleNetBuy { days, min, max }))
        }
        Condition::ViTriggered { days, min_count } => {
            micro_days(days)?;
            at_least_one("minCount", min_count)?;
            Ok(Rule::Micro(MicroRule::ViTriggered { days, min_count }))
        }
        Condition::QuoteWall { period, recent_bars, side, basis, test, min_wall_won } => {
            require_minute(period, "호가벽 도달")?;
            positive_opt_u64("minWallWon", min_wall_won)?;
            line(period, recent_bars, Kind::QuoteWall { side, basis, test, min_wall_won })
        }
        Condition::QuoteTotals { period, recent_bars, mode, min_ratio, min_total_won } => {
            require_minute(period, "호가 총잔량")?;
            let min_ratio = min_ratio
                .map(|value| {
                    let invalid = || format!("minRatio는 1 이상의 유한한 수여야 합니다: {value}");
                    if (1.0..=f64::MAX).contains(&value) {
                        Decimal::of(value).ok_or_else(invalid)
                    } else {
                        Err(invalid())
                    }
                })
                .transpose()?;
            positive_opt_u64("minTotalWon", min_total_won)?;
            line(period, recent_bars, Kind::QuoteTotals { mode, min_ratio, min_total_won })
        }
        Condition::QuoteRatio { period, recent_bars, test, min_total_won } => {
            require_minute(period, "호가비")?;
            let test = match test {
                QuoteRatioTest::Range { min, max } => {
                    let (min, max) = bounds(min, max, Allowed::Positive)?;
                    QuoteRatioRule::Range { min, max }
                }
                QuoteRatioTest::Breakout { value, direction } => {
                    let value = Allowed::Positive.decimal("value", value)?;
                    QuoteRatioRule::Breakout { value, direction }
                }
            };
            positive_opt_u64("minTotalWon", min_total_won)?;
            line(period, recent_bars, Kind::QuoteRatio { test, min_total_won })
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::api::{RecentBars, Side};

    fn example(kind: &str) -> Value {
        match kind {
            "new_high" => json!({"kind": "new_high", "period": "D", "recentBars": 1, "field": "high", "n": 200}),
            "new_low" => json!({"kind": "new_low", "period": "W", "recentBars": 2, "field": "traded_value", "n": 52}),
            "value_range" => json!({"kind": "value_range", "period": "D", "recentBars": 1, "field": "traded_value", "min": 10_000_000_000.0, "max": null}),
            "change" => json!({"kind": "change", "period": "D", "recentBars": 1, "back": 20, "minPct": 30.0, "maxPct": null}),
            "near_extreme" => json!({"kind": "near_extreme", "period": "D", "recentBars": 1, "extreme": "high", "n": 200, "withinPct": 5.0}),
            "surge" => json!({"kind": "surge", "period": "D", "recentBars": 1, "field": "volume", "n": 20, "times": 3.0}),
            "volume_percent" => json!({"kind": "volume_percent", "period": "D", "recentBars": 1, "minPct": 200.0}),
            "volume_pivot_breakout" => json!({"kind": "volume_pivot_breakout", "period": "D", "recentBars": 1, "n": 4}),
            "ma_position" => json!({"kind": "ma_position", "period": "D", "recentBars": 1, "field": "close", "method": "sma", "length": 20, "side": "above"}),
            "ma_alignment" => json!({"kind": "ma_alignment", "period": "D", "recentBars": 1, "method": "ema", "lengths": [5, 20, 60, 120], "order": "bullish"}),
            "ma_cross" => json!({"kind": "ma_cross", "period": "D", "recentBars": 5, "method": "sma", "fast": 5, "slow": 20, "direction": "up"}),
            "rsi" => json!({"kind": "rsi", "period": "D", "recentBars": 3, "length": 14, "test": {"kind": "breakout", "value": 30.0, "direction": "up"}}),
            "macd" => json!({"kind": "macd", "period": "D", "recentBars": 1, "fast": 12, "slow": 26, "signal": 9, "test": {"kind": "signal_cross", "direction": "up"}}),
            "stochastic" => json!({"kind": "stochastic", "period": "D", "recentBars": 1, "k": 5, "d": 3, "smooth": 3, "test": {"kind": "range", "min": null, "max": 20.0}}),
            "bollinger" => json!({"kind": "bollinger", "period": "D", "recentBars": 1, "length": 20, "k": 2.0, "test": {"kind": "outside", "side": "above"}}),
            "ichimoku" => json!({"kind": "ichimoku", "period": "D", "recentBars": 1, "conversion": 9, "base": 26, "spanB": 52, "displacement": 26, "test": {"kind": "cloud", "side": "above"}}),
            "market_cap" => json!({"kind": "market_cap", "min": 300_000_000_000.0, "max": null}),
            "program_net_buy" => json!({"kind": "program_net_buy", "days": 5, "minMillionWon": 1_000.0, "maxMillionWon": null}),
            "whale_net_buy" => json!({"kind": "whale_net_buy", "days": 5, "minMillionWon": 500.0, "maxMillionWon": null}),
            "vi_triggered" => json!({"kind": "vi_triggered", "days": 5, "minCount": 1}),
            other => panic!("모르는 조건 종류 {other}"),
        }
    }

    fn with(kind: &str, key: &str, value: Value) -> Value {
        let mut condition = example(kind);
        condition[key] = value;
        condition
    }

    fn screen_of(conditions: Vec<Value>) -> Screen {
        serde_json::from_value(json!({"id": "S1", "name": "기본", "markets": ["kospi"], "exclude": ["etf"], "conditions": conditions})).unwrap()
    }

    fn judged(condition: Value) -> Result<(), String> {
        parse_screen(&screen_of(vec![condition])).map(drop).map_err(|invalid| invalid.to_string())
    }

    fn refused(why: &str) -> Result<(), String> {
        Err(format!("조건식 기본의 1번째 조건: {why}"))
    }

    #[test]
    fn a_rank_condition_needs_a_place_of_at_least_one_and_counts_as_a_calendar_line() {
        let rank = |by: &str, within: u32| json!({"kind": "rank", "by": by, "within": within});
        for by in ["traded_value", "volume", "gain", "loss"] {
            assert_eq!(judged(rank(by, 1)), Ok(()), "{by}");
            assert_eq!(judged(rank(by, 0)), refused("within는 1 이상이어야 합니다"), "{by}");
        }
        let alone = parse_screen(&screen_of(vec![rank("volume", 50), rank("gain", 10)])).unwrap();
        assert_eq!((alone.ranks.len(), alone.lines.len(), alone.has_calendar_lines(), alone.has_minute_lines()), (2, 0, true, false));
        let minute = json!({"kind": "ma_position", "period": "5m", "recentBars": 1, "field": "close", "method": "sma", "length": 20, "side": "above"});
        assert!(!parse_screen(&screen_of(vec![minute.clone()])).unwrap().has_calendar_lines());
        assert!(parse_screen(&screen_of(vec![minute, rank("volume", 50)])).unwrap().has_calendar_lines(), "분봉 조건에 순위를 섞어도 새 스냅샷마다 다시 판정한다");
    }

    #[test]
    fn bar_conditions_need_a_positive_count() {
        let cases = [
            (example("new_high"), Ok(())),
            (with("new_high", "n", json!(1)), Ok(())),
            (with("new_high", "n", json!(0)), refused("n는 1 이상이어야 합니다")),
            (example("new_low"), Ok(())),
            (with("new_low", "n", json!(0)), refused("n는 1 이상이어야 합니다")),
            (example("change"), Ok(())),
            (with("change", "back", json!(0)), refused("back는 1 이상이어야 합니다")),
            (example("near_extreme"), Ok(())),
            (with("near_extreme", "n", json!(0)), refused("n는 1 이상이어야 합니다")),
            (example("surge"), Ok(())),
            (with("surge", "n", json!(0)), refused("n는 1 이상이어야 합니다")),
            (example("volume_pivot_breakout"), Ok(())),
            (with("volume_pivot_breakout", "n", json!(1)), Ok(())),
            (with("volume_pivot_breakout", "n", json!(0)), refused("n는 1 이상이어야 합니다")),
            (with("volume_pivot_breakout", "streak", json!(2)), Ok(())),
            (with("volume_pivot_breakout", "streak", json!(0)), refused("streak는 1 이상이어야 합니다")),
            (with("volume_pivot_breakout", "within", json!(5)), Ok(())),
            (with("volume_pivot_breakout", "within", json!(0)), refused("within는 1 이상이어야 합니다")),
            (
                json!({"kind": "volume_pivot_breakout", "period": "D", "recentBars": 1, "n": 20, "streak": 2, "within": 10, "closeVsPivotMinPct": -3.0, "closeVsPivotMaxPct": 15.0}),
                Ok(()),
            ),
            (
                json!({"kind": "volume_pivot_breakout", "period": "D", "recentBars": 1, "n": 20, "closeVsPivotMinPct": 10.0, "closeVsPivotMaxPct": 5.0}),
                refused("closeVsPivotMinPct는 closeVsPivotMaxPct 이하여야 합니다: min=10, max=5"),
            ),
        ];
        for (condition, expected) in cases {
            assert_eq!(judged(condition.clone()), expected, "{condition}");
        }
    }

    #[test]
    fn value_range_and_market_cap_take_non_negative_bounds_with_one_end_at_least() {
        for kind in ["value_range", "market_cap"] {
            let bounded = |min: Value, max: Value| {
                let mut condition = example(kind);
                condition["min"] = min;
                condition["max"] = max;
                condition
            };
            let cases = [
                (bounded(json!(1.0), Value::Null), Ok(())),
                (bounded(Value::Null, json!(1.0)), Ok(())),
                (bounded(json!(0.0), json!(0.0)), Ok(())),
                (bounded(json!(5.0), json!(5.0)), Ok(())),
                (bounded(Value::Null, Value::Null), refused("min과 max 가운데 하나는 있어야 합니다")),
                (bounded(json!(-1.0), Value::Null), refused("min는 0 이상의 유한한 수여야 합니다: -1")),
                (bounded(Value::Null, json!(-0.5)), refused("max는 0 이상의 유한한 수여야 합니다: -0.5")),
                (bounded(json!(10.0), json!(9.5)), refused("min은 max 이하여야 합니다: min=10, max=9.5")),
            ];
            for (condition, expected) in cases {
                assert_eq!(judged(condition.clone()), expected, "{condition}");
            }
        }
    }

    #[test]
    fn change_takes_any_finite_bounds_and_percent_conditions_take_zero_to_one_hundred() {
        let cases = [
            (with("change", "minPct", json!(-99.5)), Ok(())),
            (with("change", "minPct", Value::Null), refused("min과 max 가운데 하나는 있어야 합니다")),
            (with("change", "maxPct", json!(29.9)), refused("min은 max 이하여야 합니다: min=30, max=29.9")),
            (with("near_extreme", "withinPct", json!(0.0)), Ok(())),
            (with("near_extreme", "withinPct", json!(100.0)), Ok(())),
            (with("near_extreme", "withinPct", json!(-0.1)), refused("withinPct는 0~100인 수여야 합니다: -0.1")),
            (with("near_extreme", "withinPct", json!(100.1)), refused("withinPct는 0~100인 수여야 합니다: 100.1")),
            (with("surge", "times", json!(0.5)), Ok(())),
            (with("surge", "times", json!(0.0)), refused("times는 0보다 큰 유한한 수여야 합니다: 0")),
            (with("surge", "times", json!(-3.0)), refused("times는 0보다 큰 유한한 수여야 합니다: -3")),
            (example("volume_percent"), Ok(())),
            (with("volume_percent", "minPct", json!(0.5)), Ok(())),
            (with("volume_percent", "minPct", json!(0.0)), refused("minPct는 0보다 큰 유한한 수여야 합니다: 0")),
            (with("volume_percent", "minPct", json!(-10.0)), refused("minPct는 0보다 큰 유한한 수여야 합니다: -10")),
        ];
        for (condition, expected) in cases {
            assert_eq!(judged(condition.clone()), expected, "{condition}");
        }
    }

    #[test]
    fn moving_average_conditions_need_lengths_that_fit() {
        let cases = [
            (example("ma_position"), Ok(())),
            (with("ma_position", "length", json!(65_535)), Ok(())),
            (with("ma_position", "length", json!(0)), refused("length는 1~65,535여야 합니다")),
            (example("ma_alignment"), Ok(())),
            (with("ma_alignment", "lengths", json!([5, 20])), Ok(())),
            (with("ma_alignment", "lengths", json!([65_531, 65_532, 65_533, 65_534, 65_535])), Ok(())),
            (with("ma_alignment", "lengths", json!([0, 20])), refused("lengths는 1~65,535여야 합니다")),
            (with("ma_alignment", "lengths", json!([20])), refused("lengths는 2~5개여야 합니다: 1개")),
            (with("ma_alignment", "lengths", json!([1, 2, 3, 4, 5, 6])), refused("lengths는 2~5개여야 합니다: 6개")),
            (with("ma_alignment", "lengths", json!([20, 5, 60])), refused("lengths는 겹치지 않고 커지는 순서여야 합니다: [20, 5, 60]")),
            (with("ma_alignment", "lengths", json!([5, 20, 20])), refused("lengths는 겹치지 않고 커지는 순서여야 합니다: [5, 20, 20]")),
            (example("ma_cross"), Ok(())),
            (with("ma_cross", "fast", Value::Null), Ok(())),
            (with("ma_cross", "slow", json!(0)), refused("slow는 1~65,535여야 합니다")),
            (with("ma_cross", "fast", json!(0)), refused("fast는 1~65,535여야 합니다")),
            (with("ma_cross", "fast", json!(20)), refused("fast는 slow보다 작아야 합니다: fast=20, slow=20")),
            (with("ma_cross", "fast", json!(60)), refused("fast는 slow보다 작아야 합니다: fast=60, slow=20")),
        ];
        for (condition, expected) in cases {
            assert_eq!(judged(condition.clone()), expected, "{condition}");
        }
    }

    #[test]
    fn rsi_and_stochastic_tests_stay_within_zero_to_one_hundred() {
        let rsi = |test: Value| with("rsi", "test", test);
        let stochastic = |test: Value| with("stochastic", "test", test);
        let cases = [
            (example("rsi"), Ok(())),
            (with("rsi", "length", json!(0)), refused("length는 1~65,535여야 합니다")),
            (rsi(json!({"kind": "range", "min": null, "max": 30.0})), Ok(())),
            (rsi(json!({"kind": "range", "min": 0.0, "max": 100.0})), Ok(())),
            (rsi(json!({"kind": "range", "min": null, "max": null})), refused("min과 max 가운데 하나는 있어야 합니다")),
            (rsi(json!({"kind": "range", "min": 70.0, "max": 30.0})), refused("min은 max 이하여야 합니다: min=70, max=30")),
            (rsi(json!({"kind": "range", "min": 70.0, "max": 100.5})), refused("max는 0~100인 수여야 합니다: 100.5")),
            (rsi(json!({"kind": "range", "min": -1.0, "max": null})), refused("min는 0~100인 수여야 합니다: -1")),
            (rsi(json!({"kind": "breakout", "value": 100.0, "direction": "down"})), Ok(())),
            (rsi(json!({"kind": "breakout", "value": 101.0, "direction": "up"})), refused("value는 0~100인 수여야 합니다: 101")),
            (rsi(json!({"kind": "breakout", "value": -0.5, "direction": "up"})), refused("value는 0~100인 수여야 합니다: -0.5")),
            (example("stochastic"), Ok(())),
            (stochastic(json!({"kind": "cross", "direction": "down"})), Ok(())),
            (with("stochastic", "k", json!(0)), refused("k는 1~65,535여야 합니다")),
            (with("stochastic", "d", json!(0)), refused("d는 1~65,535여야 합니다")),
            (with("stochastic", "smooth", json!(0)), refused("smooth는 1~65,535여야 합니다")),
            (stochastic(json!({"kind": "range", "min": 80.0, "max": 101.0})), refused("max는 0~100인 수여야 합니다: 101")),
            (stochastic(json!({"kind": "range", "min": 80.0, "max": 20.0})), refused("min은 max 이하여야 합니다: min=80, max=20")),
            (stochastic(json!({"kind": "range", "min": null, "max": null})), refused("min과 max 가운데 하나는 있어야 합니다")),
        ];
        for (condition, expected) in cases {
            assert_eq!(judged(condition.clone()), expected, "{condition}");
        }
    }

    #[test]
    fn macd_bollinger_and_ichimoku_need_fitting_settings() {
        let cases = [
            (example("macd"), Ok(())),
            (with("macd", "test", json!({"kind": "zero_breakout", "direction": "down"})), Ok(())),
            (with("macd", "test", json!({"kind": "vs_signal", "side": "below"})), Ok(())),
            (with("macd", "fast", json!(0)), refused("fast는 1~65,535여야 합니다")),
            (with("macd", "slow", json!(0)), refused("slow는 1~65,535여야 합니다")),
            (with("macd", "signal", json!(0)), refused("signal는 1~65,535여야 합니다")),
            (with("macd", "fast", json!(26)), refused("fast는 slow보다 작아야 합니다: fast=26, slow=26")),
            (with("macd", "slow", json!(10)), refused("fast는 slow보다 작아야 합니다: fast=12, slow=10")),
            (example("bollinger"), Ok(())),
            (with("bollinger", "test", json!({"kind": "cross", "band": "lower", "direction": "up"})), Ok(())),
            (with("bollinger", "length", json!(0)), refused("length는 1~65,535여야 합니다")),
            (with("bollinger", "k", json!(0.0)), refused("k는 0보다 큰 유한한 수여야 합니다: 0")),
            (with("bollinger", "k", json!(-2.0)), refused("k는 0보다 큰 유한한 수여야 합니다: -2")),
            (example("ichimoku"), Ok(())),
            (with("ichimoku", "test", json!({"kind": "cross", "direction": "up"})), Ok(())),
            (with("ichimoku", "conversion", json!(0)), refused("conversion는 1~65,535여야 합니다")),
            (with("ichimoku", "base", json!(0)), refused("base는 1~65,535여야 합니다")),
            (with("ichimoku", "spanB", json!(0)), refused("spanB는 1~65,535여야 합니다")),
            (with("ichimoku", "displacement", json!(0)), refused("displacement는 1~65,535여야 합니다")),
        ];
        for (condition, expected) in cases {
            assert_eq!(judged(condition.clone()), expected, "{condition}");
        }
    }

    #[test]
    fn a_number_that_is_not_finite_is_refused_where_json_cannot_carry_it() {
        let recent_bars = RecentBars::try_from(1).unwrap();
        let screen_with = |condition| Screen { id: "S1".to_owned(), name: "기본".to_owned(), markets: vec![], exclude: vec![], conditions: vec![condition], minute_bars: crate::api::MinuteBarMode::Confirmed };
        let surge = |times| Condition::Surge { period: ScreenPeriod::Day, recent_bars, field: SurgeField::Volume, n: 20, times };
        let volume_percent = |min_pct| Condition::VolumePercent { period: ScreenPeriod::Day, recent_bars, min_pct };
        let bollinger = |k| Condition::Bollinger { period: ScreenPeriod::Day, recent_bars, length: 20, k, test: crate::api::BollingerTest::Outside { side: Side::Above } };
        let near_extreme = |within_pct| Condition::NearExtreme { period: ScreenPeriod::Day, recent_bars, extreme: Extreme::High, n: 5, within_pct };
        let range = |min| Condition::MarketCap { min: Bound(Some(min)), max: Bound(None) };
        let cases = [
            (surge(f64::NAN), "times는 0보다 큰 유한한 수여야 합니다: NaN"),
            (surge(f64::INFINITY), "times는 0보다 큰 유한한 수여야 합니다: inf"),
            (volume_percent(f64::NAN), "minPct는 0보다 큰 유한한 수여야 합니다: NaN"),
            (volume_percent(f64::INFINITY), "minPct는 0보다 큰 유한한 수여야 합니다: inf"),
            (bollinger(f64::INFINITY), "k는 0보다 큰 유한한 수여야 합니다: inf"),
            (near_extreme(f64::NAN), "withinPct는 0~100인 수여야 합니다: NaN"),
            (range(f64::INFINITY), "min는 0 이상의 유한한 수여야 합니다: inf"),
        ];
        for (condition, why) in cases {
            let refusal = parse_screen(&screen_with(condition)).map(drop).map_err(|invalid| invalid.to_string());
            assert_eq!(refusal, refused(why));
        }
    }

    #[test]
    fn the_message_names_the_screen_and_the_failing_line_and_keeps_markets_and_exclusions() {
        let screen = screen_of(vec![example("new_high"), with("new_high", "n", json!(0)), with("rsi", "length", json!(0))]);
        assert_eq!(parse_screen(&screen).map(drop).unwrap_err().to_string(), "조건식 기본의 2번째 조건: n는 1 이상이어야 합니다");
        let runnable = parse_screen(&screen_of(vec![example("new_high"), example("market_cap"), example("rsi"), example("program_net_buy")])).unwrap();
        assert_eq!((runnable.lines.len(), runnable.market_caps.len(), runnable.micros.len(), runnable.markets.len(), runnable.exclude.len()), (2, 1, 1, 1, 1));
    }

    #[test]
    fn micro_conditions_validate_days_count_and_bounds() {
        let cases = [
            (example("program_net_buy"), Ok(())),
            (with("program_net_buy", "days", json!(1)), Ok(())),
            (with("program_net_buy", "days", json!(60)), Ok(())),
            (with("program_net_buy", "days", json!(0)), refused("days는 1~60여야 합니다")),
            (with("program_net_buy", "days", json!(61)), refused("days는 1~60여야 합니다")),
            (with("program_net_buy", "minMillionWon", json!(-500.0)), Ok(())),
            (with("program_net_buy", "minMillionWon", Value::Null), refused("min과 max 가운데 하나는 있어야 합니다")),
            (with("program_net_buy", "maxMillionWon", json!(500.0)), refused("min은 max 이하여야 합니다: min=1000, max=500")),
            (example("whale_net_buy"), Ok(())),
            (with("whale_net_buy", "days", json!(0)), refused("days는 1~60여야 합니다")),
            (with("whale_net_buy", "days", json!(61)), refused("days는 1~60여야 합니다")),
            (with("whale_net_buy", "minMillionWon", Value::Null), refused("min과 max 가운데 하나는 있어야 합니다")),
            (with("whale_net_buy", "maxMillionWon", json!(100.0)), refused("min은 max 이하여야 합니다: min=500, max=100")),
            (example("vi_triggered"), Ok(())),
            (with("vi_triggered", "days", json!(60)), Ok(())),
            (with("vi_triggered", "days", json!(0)), refused("days는 1~60여야 합니다")),
            (with("vi_triggered", "days", json!(61)), refused("days는 1~60여야 합니다")),
            (with("vi_triggered", "minCount", json!(0)), refused("minCount는 1 이상이어야 합니다")),
        ];
        for (condition, expected) in cases {
            assert_eq!(judged(condition.clone()), expected, "{condition}");
        }
    }

    #[test]
    fn minute_conditions_refuse_lookback_beyond_retained_bars() {
        let ok_5m = json!({"kind": "ma_position", "period": "5m", "recentBars": 1, "field": "close", "method": "sma", "length": 200, "side": "above"});
        assert_eq!(judged(ok_5m), Ok(()));

        let exact_5m = json!({"kind": "new_high", "period": "5m", "recentBars": 1, "field": "high", "n": 770});
        assert_eq!(judged(exact_5m), Ok(()));

        let over_5m = json!({"kind": "new_high", "period": "5m", "recentBars": 2, "field": "high", "n": 770});
        assert_eq!(judged(over_5m), refused("5분봉 조건은 필요 봉 수(771봉)가 보관한 5분봉(약 770봉, 10거래일)보다 깁니다"));

        let over_1m = json!({"kind": "ma_position", "period": "1m", "recentBars": 1, "field": "close", "method": "sma", "length": 800, "side": "above"});
        assert_eq!(judged(over_1m), refused("1분봉 조건은 필요 봉 수(800봉)가 보관한 1분봉(약 762봉, 2거래일)보다 깁니다"));

        let ok_ichimoku_5m = json!({"kind": "ichimoku", "period": "5m", "recentBars": 1, "conversion": 9, "base": 26, "spanB": 52, "displacement": 26, "test": {"kind": "cloud", "side": "above"}});
        assert_eq!(judged(ok_ichimoku_5m), Ok(()));

        let over_ichimoku_60m = json!({"kind": "ichimoku", "period": "60m", "recentBars": 1, "conversion": 9, "base": 26, "spanB": 760, "displacement": 26, "test": {"kind": "cloud", "side": "above"}});
        assert!(judged(over_ichimoku_60m).unwrap_err().contains("60분봉 조건은 필요 봉 수"));

        let runnable = parse_screen(&serde_json::from_value::<Screen>(json!({
            "id": "S2",
            "name": "분봉",
            "markets": [],
            "exclude": [],
            "minuteBars": "current",
            "conditions": [{"kind": "surge", "period": "5m", "recentBars": 3, "field": "volume", "n": 20, "times": 3.0}]
        })).unwrap()).unwrap();
        assert!(runnable.has_minute_lines());
    }

    #[test]
    fn quote_wall_and_quote_totals_validate_minute_only_filters_and_column_needs() {
        let wall_ok = json!({
            "kind": "quote_wall",
            "period": "5m",
            "recentBars": 1,
            "side": "ask",
            "basis": "same",
            "test": "fresh_reach",
            "minWallWon": 100_000_000
        });
        let wall_no_min = json!({
            "kind": "quote_wall",
            "period": "15m",
            "recentBars": 3,
            "side": "bid",
            "basis": "previous",
            "test": "break",
            "minWallWon": null
        });
        let totals_ok = json!({
            "kind": "quote_totals",
            "period": "5m",
            "recentBars": 2,
            "mode": "to_buy",
            "minRatio": 1.5,
            "minTotalWon": 500_000_000
        });
        let totals_plain = json!({
            "kind": "quote_totals",
            "period": "1m",
            "recentBars": 1,
            "mode": "buy_dominant",
            "minRatio": null,
            "minTotalWon": null
        });
        for ok in [&wall_ok, &wall_no_min, &totals_ok, &totals_plain] {
            assert_eq!(judged(ok.clone()), Ok(()), "{ok}");
        }

        for period in ["D", "W", "M"] {
            let mut bad_wall = wall_ok.clone();
            bad_wall["period"] = json!(period);
            assert!(judged(bad_wall).unwrap_err().contains("분봉 주기에서만"), "wall {period}");

            let mut bad_totals = totals_ok.clone();
            bad_totals["period"] = json!(period);
            assert!(judged(bad_totals).unwrap_err().contains("분봉 주기에서만"), "totals {period}");
        }

        let mut zero_wall = wall_ok.clone();
        zero_wall["minWallWon"] = json!(0);
        assert!(judged(zero_wall).unwrap_err().contains("minWallWon"));

        let mut low_ratio = totals_ok.clone();
        low_ratio["minRatio"] = json!(0.99);
        assert!(judged(low_ratio).unwrap_err().contains("minRatio"));

        let mut zero_total = totals_ok.clone();
        zero_total["minTotalWon"] = json!(0);
        assert!(judged(zero_total).unwrap_err().contains("minTotalWon"));

        let mut over_retention = wall_ok.clone();
        over_retention["period"] = json!("1m");
        over_retention["recentBars"] = json!(800);
        assert!(judged(over_retention).unwrap_err().contains("보관한 1분봉"));

        let nan_totals = Condition::QuoteTotals {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            mode: crate::api::QuoteTotalsMode::BuyDominant,
            min_ratio: Some(f64::NAN),
            min_total_won: None,
        };
        let screen_nan = Screen { id: "S".into(), name: "기본".into(), markets: vec![], exclude: vec![], minute_bars: crate::api::MinuteBarMode::Confirmed, conditions: vec![nan_totals] };
        assert!(parse_screen(&screen_nan).map(drop).unwrap_err().to_string().contains("minRatio"));

        let inf_totals = Condition::QuoteTotals {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(1).unwrap(),
            mode: crate::api::QuoteTotalsMode::ToSell,
            min_ratio: Some(f64::INFINITY),
            min_total_won: None,
        };
        let screen_inf = Screen { id: "S".into(), name: "기본".into(), markets: vec![], exclude: vec![], minute_bars: crate::api::MinuteBarMode::Confirmed, conditions: vec![inf_totals] };
        assert!(parse_screen(&screen_inf).map(drop).unwrap_err().to_string().contains("minRatio"));

        let normal = parse_screen(&screen_of(vec![json!({"kind": "value_range", "period": "5m", "recentBars": 1, "field": "close", "min": 1000.0, "max": null})])).unwrap();
        assert!(!normal.uses_quote_cells());
        assert_eq!(normal.quote_column_needs(), QuoteColumnNeeds::default());

        let wall_only = parse_screen(&screen_of(vec![wall_ok.clone()])).unwrap();
        assert!(wall_only.uses_quote_cells());
        assert_eq!(wall_only.quote_column_needs(), QuoteColumnNeeds { peaks: true, totals: false });
        assert_eq!(wall_only.quote_column_needs_for(MinutePeriod::M5), QuoteColumnNeeds { peaks: true, totals: false });
        assert_eq!(wall_only.quote_column_needs_for(MinutePeriod::M15), QuoteColumnNeeds::default());

        let totals_only = parse_screen(&screen_of(vec![totals_ok.clone()])).unwrap();
        assert!(totals_only.uses_quote_cells());
        assert_eq!(totals_only.quote_column_needs(), QuoteColumnNeeds { peaks: false, totals: true });

        let split_periods = parse_screen(&screen_of(vec![wall_no_min, totals_ok])).unwrap();
        assert_eq!(split_periods.quote_column_needs_for(MinutePeriod::M15), QuoteColumnNeeds { peaks: true, totals: false });
        assert_eq!(split_periods.quote_column_needs_for(MinutePeriod::M5), QuoteColumnNeeds { peaks: false, totals: true });
    }

    #[test]
    fn quote_ratio_validates_minute_only_bounds_breakout_lookback_and_column_needs() {
        let range_min = json!({
            "kind": "quote_ratio",
            "period": "5m",
            "recentBars": 1,
            "test": {"kind": "range", "min": 1.5, "max": null},
            "minTotalWon": null
        });
        let range_max = json!({
            "kind": "quote_ratio",
            "period": "1m",
            "recentBars": 762,
            "test": {"kind": "range", "min": null, "max": 0.5}
        });
        let range_both = json!({
            "kind": "quote_ratio",
            "period": "15m",
            "recentBars": 3,
            "test": {"kind": "range", "min": 0.5, "max": 2.0},
            "minTotalWon": 100_000_000
        });
        let range_equal = json!({
            "kind": "quote_ratio",
            "period": "5m",
            "recentBars": 1,
            "test": {"kind": "range", "min": 1.5, "max": 1.5},
            "minTotalWon": 1
        });
        let breakout_up = json!({
            "kind": "quote_ratio",
            "period": "5m",
            "recentBars": 2,
            "test": {"kind": "breakout", "value": 2.0, "direction": "up"},
            "minTotalWon": 500_000_000
        });
        let breakout_down = json!({
            "kind": "quote_ratio",
            "period": "1m",
            "recentBars": 761,
            "test": {"kind": "breakout", "value": 0.5, "direction": "down"},
            "minTotalWon": null
        });
        for ok in [&range_min, &range_max, &range_both, &range_equal, &breakout_up, &breakout_down] {
            assert_eq!(judged(ok.clone()), Ok(()), "{ok}");
        }

        for period in ["D", "W", "M"] {
            let mut bad_period = range_min.clone();
            bad_period["period"] = json!(period);
            assert_eq!(judged(bad_period), refused("호가비 조건은 분봉 주기에서만 쓸 수 있습니다"), "{period}");
        }

        let invalid_cases = [
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "range", "min": null, "max": null}}),
                "min과 max 가운데 하나는 있어야 합니다",
            ),
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "range", "min": 0.0, "max": null}}),
                "min는 0보다 큰 유한한 수여야 합니다: 0",
            ),
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "range", "min": -1.0, "max": null}}),
                "min는 0보다 큰 유한한 수여야 합니다: -1",
            ),
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "range", "min": null, "max": 0.0}}),
                "max는 0보다 큰 유한한 수여야 합니다: 0",
            ),
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "range", "min": null, "max": -0.5}}),
                "max는 0보다 큰 유한한 수여야 합니다: -0.5",
            ),
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "range", "min": 2.0, "max": 1.0}}),
                "min은 max 이하여야 합니다: min=2, max=1",
            ),
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "breakout", "value": 0.0, "direction": "up"}}),
                "value는 0보다 큰 유한한 수여야 합니다: 0",
            ),
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "breakout", "value": -2.0, "direction": "down"}}),
                "value는 0보다 큰 유한한 수여야 합니다: -2",
            ),
            (
                json!({"kind": "quote_ratio", "period": "5m", "recentBars": 1, "test": {"kind": "range", "min": 1.0, "max": null}, "minTotalWon": 0}),
                "minTotalWon는 1 이상이어야 합니다",
            ),
        ];
        for (cond, why) in invalid_cases {
            assert_eq!(judged(cond.clone()), refused(why), "{cond}");
        }

        let over_range = json!({
            "kind": "quote_ratio",
            "period": "1m",
            "recentBars": 763,
            "test": {"kind": "range", "min": 1.0, "max": null}
        });
        assert!(judged(over_range).unwrap_err().contains("보관한 1분봉"));

        let over_breakout = json!({
            "kind": "quote_ratio",
            "period": "1m",
            "recentBars": 762,
            "test": {"kind": "breakout", "value": 1.0, "direction": "up"}
        });
        assert!(judged(over_breakout).unwrap_err().contains("보관한 1분봉"));

        let recent_one = RecentBars::try_from(1).unwrap();
        let screen_with = |condition| Screen {
            id: "S".into(),
            name: "기본".into(),
            markets: vec![],
            exclude: vec![],
            minute_bars: crate::api::MinuteBarMode::Confirmed,
            conditions: vec![condition],
        };
        for (test, expected) in [
            (QuoteRatioTest::Range { min: Bound(Some(f64::NAN)), max: Bound(None) }, "min는 0보다 큰 유한한 수여야 합니다: NaN"),
            (QuoteRatioTest::Range { min: Bound(Some(f64::INFINITY)), max: Bound(None) }, "min는 0보다 큰 유한한 수여야 합니다: inf"),
            (QuoteRatioTest::Range { min: Bound(None), max: Bound(Some(f64::NAN)) }, "max는 0보다 큰 유한한 수여야 합니다: NaN"),
            (QuoteRatioTest::Range { min: Bound(None), max: Bound(Some(f64::INFINITY)) }, "max는 0보다 큰 유한한 수여야 합니다: inf"),
            (QuoteRatioTest::Breakout { value: f64::NAN, direction: crate::api::Direction::Up }, "value는 0보다 큰 유한한 수여야 합니다: NaN"),
            (QuoteRatioTest::Breakout { value: f64::INFINITY, direction: crate::api::Direction::Down }, "value는 0보다 큰 유한한 수여야 합니다: inf"),
        ] {
            let cond = Condition::QuoteRatio { period: ScreenPeriod::M5, recent_bars: recent_one, test, min_total_won: None };
            let err = parse_screen(&screen_with(cond)).map(drop).unwrap_err().to_string();
            assert_eq!(Err(err), refused(expected));
        }

        let ratio_only = parse_screen(&screen_of(vec![breakout_up])).unwrap();
        assert!(ratio_only.uses_quote_cells());
        assert_eq!(ratio_only.quote_column_needs(), QuoteColumnNeeds { peaks: false, totals: true });
        assert_eq!(ratio_only.quote_column_needs_for(MinutePeriod::M5), QuoteColumnNeeds { peaks: false, totals: true });
        assert_eq!(ratio_only.quote_column_needs_for(MinutePeriod::M15), QuoteColumnNeeds::default());
    }
}
