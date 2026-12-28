use std::fmt;
use std::num::NonZeroU32;

use super::clause::{Clauses, Placed};
use super::custom::{CustomDraft, CustomSpec, CustomTuning, Customs};
use super::exact::Decimal;
use super::indicator::{Indicator, price_field};
use super::line::{BarRule, ChangeRule, Kind, Line, PivotBreakoutOptions, PriceCompareRule, PriceTest, ValueRangeRule, VolumePercentRule};
use super::market_cap::MarketCapRange;
use super::micro::MicroRule;
use super::minute::QuoteColumnNeeds;
use super::quote::{QuoteRatioRule, QuoteRatioSpec};
use super::rank::RankRule;
use super::period::{MinutePeriod, is_minute, minute_retention, period_name};
use crate::api::{BarField, Bound, Condition, ExcludeKind, Extreme, Market, MinuteBarMode, PriceCompareBar, PriceCompareTest, QuoteRatioTest, RsiTest, Screen, ScreenPeriod, StochasticTest, SurgeField};

const MAX_MICRO_DAYS: u32 = 60;

pub(crate) struct RunnableScreen {
    pub(super) lines: Vec<Placed<Line>>,
    pub(super) market_caps: Vec<Placed<MarketCapRange>>,
    pub(super) ranks: Vec<Placed<RankRule>>,
    pub(super) micros: Vec<Placed<MicroRule>>,
    pub(super) clauses: Clauses,
    pub(super) markets: Vec<Market>,
    pub(super) exclude: Vec<ExcludeKind>,
    pub(super) minute_bars: MinuteBarMode,
    pub(super) customs: Customs,
    pub(super) tuning: CustomTuning,
}

impl RunnableScreen {
    pub(super) fn covers(&self, market: Market) -> bool {
        self.markets.is_empty() || self.markets.contains(&market)
    }

    fn bar_periods(&self) -> impl Iterator<Item = ScreenPeriod> + '_ {
        self.lines.iter().map(|line| line.rule.period).chain(self.customs.periods())
    }

    pub(super) fn reads_micro_data(&self) -> bool {
        !self.micros.is_empty() || self.customs.reads_collected()
    }

    pub(super) fn splits_micro_stage(&self) -> bool {
        !self.micros.is_empty() && !self.customs.reads_collected() && self.micros.iter().all(|micro| self.clauses.stands_alone(micro.at))
    }

    pub(super) fn has_minute_lines_only_in_groups(&self) -> bool {
        let alone_lines = self.lines.iter().filter(|line| self.clauses.stands_alone(line.at)).map(|line| line.rule.period);
        self.has_minute_lines() && !alone_lines.chain(self.customs.periods_where(|at| self.clauses.stands_alone(at))).any(is_minute)
    }

    pub(super) fn has_minute_lines(&self) -> bool {
        self.bar_periods().any(is_minute)
    }

    pub(super) fn has_calendar_lines(&self) -> bool {
        self.bar_periods().any(|period| !is_minute(period)) || !self.market_caps.is_empty() || !self.ranks.is_empty()
    }

    pub(super) fn minute_periods(&self) -> Vec<MinutePeriod> {
        let mut out = Vec::new();
        for period in self.bar_periods() {
            if let Some(period) = MinutePeriod::of(period)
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
            match line.rule.kind {
                Kind::QuoteWall { .. } => needs.peaks = true,
                Kind::QuoteTotals { .. } | Kind::QuoteRatio(_) => needs.totals = true,
                _ => {}
            }
        }
        needs
    }

    pub(super) fn quote_column_needs_for(&self, period: MinutePeriod) -> QuoteColumnNeeds {
        let target = period.screen_period();
        let mut needs = QuoteColumnNeeds::default();
        for line in &self.lines {
            if line.rule.period != target {
                continue;
            }
            match line.rule.kind {
                Kind::QuoteWall { .. } => needs.peaks = true,
                Kind::QuoteTotals { .. } | Kind::QuoteRatio(_) => needs.totals = true,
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
    check_or_positions(screen)?;
    let (mut lines, mut market_caps, mut ranks, mut micros) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut customs = Vec::new();
    for (at, condition) in screen.conditions.iter().enumerate() {
        let label = || format!("조건식 {}의 {}번째 조건", screen.name, at + 1);
        match rule_of(condition).map_err(|why| Invalid(format!("{}: {why}", label())))? {
            Rule::Bars(rule) => lines.push(Placed { at, rule }),
            Rule::Custom(spec) => customs.push(CustomDraft { label: label(), at, spec }),
            Rule::MarketCap(rule) => market_caps.push(Placed { at, rule }),
            Rule::Rank(rule) => ranks.push(Placed { at, rule }),
            Rule::Micro(rule) => micros.push(Placed { at, rule }),
        }
    }
    Ok(RunnableScreen { lines, market_caps, ranks, micros, clauses: Clauses::of(screen), markets: screen.markets.clone(), exclude: screen.exclude.clone(), minute_bars: screen.minute_bars, customs: Customs::of(customs), tuning: CustomTuning::default() })
}

fn check_or_positions(screen: &Screen) -> Result<(), Invalid> {
    let positions = &screen.or_with_previous;
    let in_range = positions.iter().all(|&at| at >= 1 && (at as usize) < screen.conditions.len());
    if in_range && positions.windows(2).all(|pair| pair[0] < pair[1]) {
        return Ok(());
    }
    Err(Invalid(format!("조건식 {}의 또는 자리는 둘째 조건부터 마지막 조건까지를 겹치지 않고 커지는 순서로 담아야 합니다: {positions:?}", screen.name)))
}

enum Rule {
    Bars(Line),
    MarketCap(MarketCapRange),
    Rank(RankRule),
    Micro(MicroRule),
    Custom(CustomSpec),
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
        let invalid = || format!("{} {rule}여야 합니다: {value}", topic(what));
        if fits { Decimal::of(value).ok_or_else(invalid) } else { Err(invalid()) }
    }
}

fn topic(what: &str) -> String {
    format!("{what}{}", josa::particle(what, "은", "는"))
}

fn at_least_one(what: &str, value: u32) -> Result<(), String> {
    if value >= 1 { Ok(()) } else { Err(format!("{} 1 이상이어야 합니다", topic(what))) }
}

fn require_minute(period: ScreenPeriod, label: &str) -> Result<MinutePeriod, String> {
    MinutePeriod::of(period).ok_or_else(|| format!("{label} 조건은 분봉 주기에서만 쓸 수 있습니다"))
}

fn positive_opt_u64(what: &str, value: Option<u64>) -> Result<(), String> {
    if value == Some(0) { Err(format!("{} 1 이상이어야 합니다", topic(what))) } else { Ok(()) }
}

fn micro_days(value: u32) -> Result<(), String> {
    if (1..=MAX_MICRO_DAYS).contains(&value) { Ok(()) } else { Err(format!("days는 1~{MAX_MICRO_DAYS}여야 합니다")) }
}

fn indicator_length(what: &str, value: u16) -> Result<(), String> {
    if value >= 1 { Ok(()) } else { Err(format!("{} 1~65,535여야 합니다", topic(what))) }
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

fn price_test(test: PriceCompareTest) -> Result<PriceTest, String> {
    let pct = |value| Allowed::Positive.decimal("pct", value);
    Ok(match test {
        PriceCompareTest::Above => PriceTest::Above,
        PriceCompareTest::AtLeast => PriceTest::AtLeast,
        PriceCompareTest::Below => PriceTest::Below,
        PriceCompareTest::AtMost => PriceTest::AtMost,
        PriceCompareTest::Equal => PriceTest::Equal,
        PriceCompareTest::AboveBy { pct: value } => PriceTest::AboveBy(pct(value)?),
        PriceCompareTest::BelowBy { pct: value } => PriceTest::BelowBy(pct(value)?),
    })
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
        return Err(format!("{name} 조건은 {}봉보다 크게 할 수 없습니다", retention.bars));
    }
    Ok(())
}

pub(super) fn check_condition(condition: &Condition) -> Result<(), String> {
    rule_of(condition).map(|_| ())
}

fn check_original(original: &Condition) -> Result<(), String> {
    if matches!(original, Condition::CustomIndicator { .. }) {
        return Err("복사본의 원본 조건에는 내 지표를 넣을 수 없습니다".to_owned());
    }
    check_condition(original).map_err(|why| format!("복사본의 원본 조건: {why}"))
}

fn rule_of(condition: &Condition) -> Result<Rule, String> {
    let line = |period, recent_bars, kind| {
        let built = Line { period, recent_bars, kind };
        validate_minute_lookback(&built)?;
        Ok(Rule::Bars(built))
    };
    let indicator = |period, recent_bars, built: Result<Indicator, &'static str>| line(period, recent_bars, Kind::Indicator(built?));
    match *condition {
        Condition::CustomIndicator { period, recent_bars, ref indicator_id, ref output, ref test, ref params, ref copied_from } => {
            if let Some(original) = copied_from {
                check_original(original)?;
            }
            super::custom::spec(period, u64::from(recent_bars), indicator_id, output, test, params).map(Rule::Custom)
        }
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
            line(period, recent_bars, Kind::Bar(BarRule::ValueRange(ValueRangeRule { field, min, max })))
        }
        Condition::Change { period, recent_bars, back, min_pct, max_pct } => {
            at_least_one("back", back)?;
            let (min_pct, max_pct) = bounds(min_pct, max_pct, Allowed::Any)?;
            line(period, recent_bars, Kind::Bar(BarRule::Change(ChangeRule { back, min_pct, max_pct })))
        }
        Condition::PriceCompare { period, recent_bars, left, bar, right, test } => {
            let back = match bar {
                PriceCompareBar::Same if left == right => return Err("같은 봉의 같은 값끼리는 견줄 수 없습니다".to_owned()),
                PriceCompareBar::Same => 0,
                PriceCompareBar::Previous => 1,
                PriceCompareBar::Ago { bars } => {
                    at_least_one("bars", bars)?;
                    bars
                }
            };
            let rule = PriceCompareRule { left: price_field(left), right: price_field(right), back, test: price_test(test)? };
            line(period, recent_bars, Kind::Bar(BarRule::PriceCompare(rule)))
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
            line(period, recent_bars, Kind::Bar(BarRule::VolumePercent(VolumePercentRule { min_pct })))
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
        Condition::QuoteRatio { period, recent_bars, test, min_total_won, streak } => {
            let minute_period = require_minute(period, "호가비")?;
            let rule = match test {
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
            let streak = streak
                .map(|s| {
                    let max = minute_period.regular_bars_per_day();
                    if (1..=max).contains(&s) {
                        Ok(NonZeroU32::new(s).expect("1 이상"))
                    } else {
                        Err(format!("streak는 1~{max}여야 합니다"))
                    }
                })
                .transpose()?;
            line(period, recent_bars, Kind::QuoteRatio(QuoteRatioSpec { rule, min_total_won, streak }))
        }
    }
}

#[cfg(test)]
#[path = "rules_tests.rs"]
mod tests;
