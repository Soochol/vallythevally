#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum SeriesField {
    Open,
    High,
    Low,
    Close,
    Volume,
    Value,
    Kospi,
    Kosdaq,
    MarketCap,
    ProgramNet,
    WhaleNet,
    ViCount,
    ProgramDay,
    ProgramQty,
    ProgramQtyDay,
    ProgramShare,
    ForeignNet,
    InstitutionNet,
    ForeignBrokerNet,
    ForeignBrokerDay,
    WhaleDay,
    LargeDay,
    MidDay,
    RetailDay,
    TradeSpeed,
    TradeAmount,
    BuyRatio,
    TradeStrength,
    AskTotal,
    BidTotal,
    AskTotalWon,
    BidTotalWon,
    Revenue,
    OperatingIncome,
    OwnerRoe,
    InvestingCashFlow,
    Dps,
    DebtRatio,
    Time,
}

impl SeriesField {
    pub const ALL: [SeriesField; 39] = [
        SeriesField::Open,
        SeriesField::High,
        SeriesField::Low,
        SeriesField::Close,
        SeriesField::Volume,
        SeriesField::Value,
        SeriesField::Kospi,
        SeriesField::Kosdaq,
        SeriesField::MarketCap,
        SeriesField::ProgramNet,
        SeriesField::WhaleNet,
        SeriesField::ViCount,
        SeriesField::ProgramDay,
        SeriesField::ProgramQty,
        SeriesField::ProgramQtyDay,
        SeriesField::ProgramShare,
        SeriesField::ForeignNet,
        SeriesField::InstitutionNet,
        SeriesField::ForeignBrokerNet,
        SeriesField::ForeignBrokerDay,
        SeriesField::WhaleDay,
        SeriesField::LargeDay,
        SeriesField::MidDay,
        SeriesField::RetailDay,
        SeriesField::TradeSpeed,
        SeriesField::TradeAmount,
        SeriesField::BuyRatio,
        SeriesField::TradeStrength,
        SeriesField::AskTotal,
        SeriesField::BidTotal,
        SeriesField::AskTotalWon,
        SeriesField::BidTotalWon,
        SeriesField::Revenue,
        SeriesField::OperatingIncome,
        SeriesField::OwnerRoe,
        SeriesField::InvestingCashFlow,
        SeriesField::Dps,
        SeriesField::DebtRatio,
        SeriesField::Time,
    ];

    pub fn name(self) -> &'static str {
        match self {
            SeriesField::Open => "open",
            SeriesField::High => "high",
            SeriesField::Low => "low",
            SeriesField::Close => "close",
            SeriesField::Volume => "volume",
            SeriesField::Value => "value",
            SeriesField::Kospi => "kospi",
            SeriesField::Kosdaq => "kosdaq",
            SeriesField::MarketCap => "market_cap",
            SeriesField::ProgramNet => "program_net",
            SeriesField::WhaleNet => "whale_net",
            SeriesField::ViCount => "vi_count",
            SeriesField::ProgramDay => "program_day",
            SeriesField::ProgramQty => "program_qty",
            SeriesField::ProgramQtyDay => "program_qty_day",
            SeriesField::ProgramShare => "program_share",
            SeriesField::ForeignNet => "foreign_net",
            SeriesField::InstitutionNet => "institution_net",
            SeriesField::ForeignBrokerNet => "foreign_broker_net",
            SeriesField::ForeignBrokerDay => "foreign_broker_day",
            SeriesField::WhaleDay => "whale_day",
            SeriesField::LargeDay => "large_day",
            SeriesField::MidDay => "mid_day",
            SeriesField::RetailDay => "retail_day",
            SeriesField::TradeSpeed => "trade_speed",
            SeriesField::TradeAmount => "trade_amount",
            SeriesField::BuyRatio => "buy_ratio",
            SeriesField::TradeStrength => "trade_strength",
            SeriesField::AskTotal => "ask_total",
            SeriesField::BidTotal => "bid_total",
            SeriesField::AskTotalWon => "ask_total_won",
            SeriesField::BidTotalWon => "bid_total_won",
            SeriesField::Revenue => "revenue",
            SeriesField::OperatingIncome => "operating_income",
            SeriesField::OwnerRoe => "owner_roe",
            SeriesField::InvestingCashFlow => "investing_cash_flow",
            SeriesField::Dps => "dps",
            SeriesField::DebtRatio => "debt_ratio",
            SeriesField::Time => "time",
        }
    }

    pub fn is_market(self) -> bool {
        !matches!(self, SeriesField::Open | SeriesField::High | SeriesField::Low | SeriesField::Close | SeriesField::Volume | SeriesField::Value)
    }

    pub fn is_chart_only(self) -> bool {
        self >= SeriesField::ProgramDay
    }

    pub fn is_chart_material(self) -> bool {
        self == SeriesField::ProgramNet || (self.is_chart_only() && self != SeriesField::Time)
    }

    pub fn is_approximate(self) -> bool {
        self == SeriesField::MarketCap
    }

    pub fn is_collected(self) -> bool {
        matches!(self, SeriesField::ProgramNet | SeriesField::WhaleNet | SeriesField::ViCount)
    }

    pub fn from_name(name: &str) -> Option<SeriesField> {
        SeriesField::ALL.into_iter().find(|f| f.name() == name)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Builtin {
    Sma,
    Ema,
    Wma,
    Rsi,
    Roc,
    Momentum,
    Macd,
    MacdSignal,
    MacdHist,
    StochK,
    StochD,
    Stdev,
    TrueRange,
    Atr,
    BbUpper,
    BbMid,
    BbLower,
    IchimokuConversion,
    IchimokuBase,
    IchimokuSpanA,
    IchimokuSpanB,
    Highest,
    Lowest,
    Sum,
    Cum,
    Change,
    PctChange,
    Shift,
    CrossUp,
    CrossDown,
    Rising,
    Falling,
    Count,
    BarsSince,
    Defined,
    Abs,
    Min,
    Max,
    Log,
    Sqrt,
    Round,
    RankTop,
    RankPct,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ArgKind {
    Series,
    Condition,
    Length,
    Lag,
    Number,
    Digits,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ParamSpec {
    pub name: &'static str,
    pub kind: ArgKind,
    pub default: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Returns {
    Series,
    Condition,
    Elementwise,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Signature {
    pub builtin: Builtin,
    pub params: &'static [ParamSpec],
    pub returns: Returns,
}

const fn req(name: &'static str, kind: ArgKind) -> ParamSpec {
    ParamSpec { name, kind, default: None }
}

const fn opt(name: &'static str, kind: ArgKind, default: f64) -> ParamSpec {
    ParamSpec { name, kind, default: Some(default) }
}

use ArgKind::{Condition, Digits, Lag, Length, Number, Series};

const X_N: &[ParamSpec] = &[req("x", Series), req("n", Length)];
const RSI: &[ParamSpec] = &[req("x", Series), opt("n", Length, 14.0)];
const MACD: &[ParamSpec] = &[req("x", Series), opt("fast", Length, 12.0), opt("slow", Length, 26.0), opt("signal", Length, 9.0)];
const STOCH: &[ParamSpec] = &[opt("k", Length, 14.0), opt("d", Length, 3.0), opt("smooth", Length, 3.0)];
const NONE: &[ParamSpec] = &[];
const ATR: &[ParamSpec] = &[opt("n", Length, 14.0)];
const BB: &[ParamSpec] = &[req("x", Series), opt("n", Length, 20.0), opt("k", Number, 2.0)];
const ICHI_CONVERSION: &[ParamSpec] = &[opt("n", Length, 9.0)];
const ICHI_BASE: &[ParamSpec] = &[opt("n", Length, 26.0)];
const ICHI_SPAN_A: &[ParamSpec] = &[opt("conversion", Length, 9.0), opt("base", Length, 26.0)];
const ICHI_SPAN_B: &[ParamSpec] = &[opt("n", Length, 52.0)];
const CHANGE: &[ParamSpec] = &[req("x", Series), opt("n", Length, 1.0)];
const SHIFT: &[ParamSpec] = &[req("x", Series), req("n", Lag)];
const PAIR: &[ParamSpec] = &[req("a", Series), req("b", Series)];
const COUNT: &[ParamSpec] = &[req("c", Condition), req("n", Length)];
const BARS_SINCE: &[ParamSpec] = &[req("c", Condition)];
const X: &[ParamSpec] = &[req("x", Series)];
const ROUND: &[ParamSpec] = &[req("x", Series), opt("d", Digits, 0.0)];

const fn sig(builtin: Builtin, params: &'static [ParamSpec], returns: Returns) -> Signature {
    Signature { builtin, params, returns }
}

const SIGNATURES: [Signature; 43] = [
    sig(Builtin::Sma, X_N, Returns::Series),
    sig(Builtin::Ema, X_N, Returns::Series),
    sig(Builtin::Wma, X_N, Returns::Series),
    sig(Builtin::Rsi, RSI, Returns::Series),
    sig(Builtin::Roc, X_N, Returns::Series),
    sig(Builtin::Momentum, X_N, Returns::Series),
    sig(Builtin::Macd, MACD, Returns::Series),
    sig(Builtin::MacdSignal, MACD, Returns::Series),
    sig(Builtin::MacdHist, MACD, Returns::Series),
    sig(Builtin::StochK, STOCH, Returns::Series),
    sig(Builtin::StochD, STOCH, Returns::Series),
    sig(Builtin::Stdev, X_N, Returns::Series),
    sig(Builtin::TrueRange, NONE, Returns::Series),
    sig(Builtin::Atr, ATR, Returns::Series),
    sig(Builtin::BbUpper, BB, Returns::Series),
    sig(Builtin::BbMid, BB, Returns::Series),
    sig(Builtin::BbLower, BB, Returns::Series),
    sig(Builtin::IchimokuConversion, ICHI_CONVERSION, Returns::Series),
    sig(Builtin::IchimokuBase, ICHI_BASE, Returns::Series),
    sig(Builtin::IchimokuSpanA, ICHI_SPAN_A, Returns::Series),
    sig(Builtin::IchimokuSpanB, ICHI_SPAN_B, Returns::Series),
    sig(Builtin::Highest, X_N, Returns::Series),
    sig(Builtin::Lowest, X_N, Returns::Series),
    sig(Builtin::Sum, X_N, Returns::Series),
    sig(Builtin::Change, CHANGE, Returns::Series),
    sig(Builtin::PctChange, CHANGE, Returns::Series),
    sig(Builtin::Shift, SHIFT, Returns::Series),
    sig(Builtin::CrossUp, PAIR, Returns::Condition),
    sig(Builtin::CrossDown, PAIR, Returns::Condition),
    sig(Builtin::Rising, X_N, Returns::Condition),
    sig(Builtin::Falling, X_N, Returns::Condition),
    sig(Builtin::Count, COUNT, Returns::Series),
    sig(Builtin::BarsSince, BARS_SINCE, Returns::Series),
    sig(Builtin::Defined, X, Returns::Condition),
    sig(Builtin::Abs, X, Returns::Elementwise),
    sig(Builtin::Min, PAIR, Returns::Elementwise),
    sig(Builtin::Max, PAIR, Returns::Elementwise),
    sig(Builtin::Log, X, Returns::Elementwise),
    sig(Builtin::Sqrt, X, Returns::Elementwise),
    sig(Builtin::Round, ROUND, Returns::Elementwise),
    sig(Builtin::RankTop, X_N, Returns::Condition),
    sig(Builtin::RankPct, X, Returns::Series),
    sig(Builtin::Cum, X, Returns::Series),
];

impl Builtin {
    pub fn name(self) -> &'static str {
        match self {
            Builtin::Sma => "sma",
            Builtin::Ema => "ema",
            Builtin::Wma => "wma",
            Builtin::Rsi => "rsi",
            Builtin::Roc => "roc",
            Builtin::Momentum => "momentum",
            Builtin::Macd => "macd",
            Builtin::MacdSignal => "macd_signal",
            Builtin::MacdHist => "macd_hist",
            Builtin::StochK => "stoch_k",
            Builtin::StochD => "stoch_d",
            Builtin::Stdev => "stdev",
            Builtin::TrueRange => "true_range",
            Builtin::Atr => "atr",
            Builtin::BbUpper => "bb_upper",
            Builtin::BbMid => "bb_mid",
            Builtin::BbLower => "bb_lower",
            Builtin::IchimokuConversion => "ichimoku_conversion",
            Builtin::IchimokuBase => "ichimoku_base",
            Builtin::IchimokuSpanA => "ichimoku_span_a",
            Builtin::IchimokuSpanB => "ichimoku_span_b",
            Builtin::Highest => "highest",
            Builtin::Lowest => "lowest",
            Builtin::Sum => "sum",
            Builtin::Cum => "cum",
            Builtin::Change => "change",
            Builtin::PctChange => "pct_change",
            Builtin::Shift => "shift",
            Builtin::CrossUp => "cross_up",
            Builtin::CrossDown => "cross_down",
            Builtin::Rising => "rising",
            Builtin::Falling => "falling",
            Builtin::Count => "count",
            Builtin::BarsSince => "bars_since",
            Builtin::Defined => "defined",
            Builtin::Abs => "abs",
            Builtin::Min => "min",
            Builtin::Max => "max",
            Builtin::Log => "log",
            Builtin::Sqrt => "sqrt",
            Builtin::Round => "round",
            Builtin::RankTop => "rank_top",
            Builtin::RankPct => "rank_pct",
        }
    }

    pub fn is_cross_sectional(self) -> bool {
        matches!(self, Builtin::RankTop | Builtin::RankPct)
    }

    pub fn reads_bars(self) -> bool {
        matches!(self, Builtin::StochK | Builtin::StochD | Builtin::TrueRange | Builtin::Atr | Builtin::IchimokuConversion | Builtin::IchimokuBase | Builtin::IchimokuSpanA | Builtin::IchimokuSpanB)
    }

    pub fn all() -> impl Iterator<Item = Builtin> {
        SIGNATURES.iter().map(|s| s.builtin)
    }
}

pub(crate) fn signature(name: &str) -> Option<&'static Signature> {
    SIGNATURES.iter().find(|s| s.builtin.name() == name)
}

pub(crate) fn shift_signature() -> &'static Signature {
    &SIGNATURES[26]
}

pub(crate) fn can_be_renamed(name: &str) -> bool {
    name == Builtin::Cum.name() || SeriesField::from_name(name).is_some_and(SeriesField::is_chart_only)
}

pub(crate) const BLOCKED_CALLS: [&str; 13] = ["open", "eval", "exec", "compile", "input", "print", "globals", "locals", "vars", "getattr", "setattr", "delattr", "__import__"];


pub(crate) const TF: &str = "tf";

pub(crate) const NOT_YET_FUNCTIONS: [&str; 22] = [
    "obv", "mfi", "vwap_n", "cci", "williams_r", "adx", "di_plus", "di_minus", "keltner_upper", "keltner_mid", "keltner_lower", "donchian_upper", "donchian_mid", "donchian_lower", "gap_up", "gap_down", "body", "upper_wick", "lower_wick", "zscore", "correlation", "beta",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StrategyFunction {
    Strategy,
    Buy,
    Sell,
    StopLoss,
    TakeProfit,
    TrailingStop,
    TimeStop,
    Costs,
    Plot,
    Universe,
    AddPosition,
    Rebalance,
    Fills,
    Holdout,
}

pub const UNIVERSE_MARKETS: [&str; 2] = ["kospi", "kosdaq"];
pub const UNIVERSE_KINDS: [&str; 7] = ["etf", "etn", "spac", "reit", "preferred", "infrastructure", "mutual_fund"];
pub const STATUS_KINDS: [&str; 7] = ["managed", "investment_caution_alert", "investment_warning", "investment_danger", "investment_caution", "short_term_overheated", "trading_halted"];

impl StrategyFunction {
    pub const ALL: [StrategyFunction; 14] = [
        StrategyFunction::Strategy,
        StrategyFunction::Buy,
        StrategyFunction::Sell,
        StrategyFunction::StopLoss,
        StrategyFunction::TakeProfit,
        StrategyFunction::TrailingStop,
        StrategyFunction::TimeStop,
        StrategyFunction::Costs,
        StrategyFunction::Plot,
        StrategyFunction::Universe,
        StrategyFunction::AddPosition,
        StrategyFunction::Rebalance,
        StrategyFunction::Fills,
        StrategyFunction::Holdout,
    ];

    pub fn name(self) -> &'static str {
        match self {
            StrategyFunction::Strategy => "strategy",
            StrategyFunction::Buy => "buy",
            StrategyFunction::Sell => "sell",
            StrategyFunction::StopLoss => "stop_loss",
            StrategyFunction::TakeProfit => "take_profit",
            StrategyFunction::TrailingStop => "trailing_stop",
            StrategyFunction::TimeStop => "time_stop",
            StrategyFunction::Costs => "costs",
            StrategyFunction::Plot => "plot",
            StrategyFunction::Universe => "universe",
            StrategyFunction::AddPosition => "add_position",
            StrategyFunction::Rebalance => "rebalance",
            StrategyFunction::Fills => "fills",
            StrategyFunction::Holdout => "holdout",
        }
    }

    pub fn from_name(name: &str) -> Option<StrategyFunction> {
        StrategyFunction::ALL.into_iter().find(|f| f.name() == name)
    }

    pub(crate) fn params(self) -> &'static [&'static str] {
        match self {
            StrategyFunction::Strategy => &["name", "period", "start", "end", "capital", "benchmark"],
            StrategyFunction::Buy => &["when", "rank", "max_positions", "size"],
            StrategyFunction::Sell => &["when", "label"],
            StrategyFunction::StopLoss | StrategyFunction::TrailingStop => &["pct"],
            StrategyFunction::TakeProfit => &["pct", "portion"],
            StrategyFunction::TimeStop => &["bars"],
            StrategyFunction::Costs => &["commission", "slippage", "tax"],
            StrategyFunction::Plot => &["x", "label"],
            StrategyFunction::Universe => &["markets", "exclude", "where"],
            StrategyFunction::AddPosition => &["when", "size", "max_adds"],
            StrategyFunction::Rebalance => &["every", "hold"],
            StrategyFunction::Fills => &["volume_share", "price_limits", "halted", "tick"],
            StrategyFunction::Holdout => &["pct", "from"],
        }
    }

    pub(crate) fn positional(self) -> usize {
        match self {
            StrategyFunction::Strategy | StrategyFunction::StopLoss | StrategyFunction::TakeProfit | StrategyFunction::TrailingStop | StrategyFunction::TimeStop | StrategyFunction::Holdout => 1,
            StrategyFunction::Plot => 2,
            StrategyFunction::Buy | StrategyFunction::Sell | StrategyFunction::Costs | StrategyFunction::Universe | StrategyFunction::AddPosition | StrategyFunction::Rebalance | StrategyFunction::Fills => 0,
        }
    }

    pub(crate) fn once(self) -> bool {
        !matches!(self, StrategyFunction::Sell | StrategyFunction::TakeProfit | StrategyFunction::Plot)
    }
}

pub(crate) const SIZE_EQUAL: &str = "size_equal";
pub(crate) const SIZE_RISK: &str = "size_risk";
pub(crate) const SIZE_VOLATILITY: &str = "size_volatility";
pub const VOLATILITY_BARS: f64 = 20.0;
pub(crate) const PARAM: &str = "param";
