use std::collections::HashMap;
use std::sync::LazyLock;

use crate::graph::ExprId;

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
    Session,
}

impl SeriesField {
    pub const ALL: [SeriesField; 40] = [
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
        SeriesField::Session,
    ];

    const NAMES: [&'static str; SeriesField::ALL.len()] = {
        let mut names = [""; SeriesField::ALL.len()];
        let mut at = 0;
        while at < names.len() {
            names[at] = SeriesField::ALL[at].name();
            at += 1;
        }
        names
    };

    pub const fn name(self) -> &'static str {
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
            SeriesField::Session => "session",
        }
    }

    pub fn is_market(self) -> bool {
        !matches!(self, SeriesField::Open | SeriesField::High | SeriesField::Low | SeriesField::Close | SeriesField::Volume | SeriesField::Value)
    }

    pub fn is_chart_only(self) -> bool {
        self >= SeriesField::ProgramDay
    }

    pub fn is_chart_material(self) -> bool {
        matches!(self, SeriesField::Kospi | SeriesField::Kosdaq) || self.is_collected() || (self.is_chart_only() && self != SeriesField::Time)
    }

    pub fn is_approximate(self) -> bool {
        self == SeriesField::MarketCap
    }

    pub fn is_collected(self) -> bool {
        matches!(self, SeriesField::ProgramNet | SeriesField::WhaleNet | SeriesField::ViCount)
    }

    pub fn from_name(name: &str) -> Option<SeriesField> {
        SeriesField::NAMES.iter().position(|held| *held == name).map(|at| SeriesField::ALL[at])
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
    CumDay,
    Since,
    Obv,
    Mfi,
    VwapN,
    Cci,
    WilliamsR,
    Adx,
    DiPlus,
    DiMinus,
    KeltnerUpper,
    KeltnerMid,
    KeltnerLower,
    DonchianUpper,
    DonchianMid,
    DonchianLower,
    GapUp,
    GapDown,
    Body,
    UpperWick,
    LowerWick,
    Zscore,
    Correlation,
    Beta,
    Poc,
    VaHigh,
    VaLow,
    Supertrend,
    SupertrendUp,
    Psar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ArgKind {
    Series,
    Condition,
    Length,
    Lag,
    Number,
    Rate,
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
    pub name: &'static str,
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

use ArgKind::{Condition, Digits, Lag, Length, Number, Rate, Series};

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
const DAY_TOTAL: &[ParamSpec] = &[req("x", Series)];
const SINCE: &[ParamSpec] = &[req("c", Condition), req("x", Series)];
const N20: &[ParamSpec] = &[opt("n", Length, 20.0)];
const N60: &[ParamSpec] = &[opt("n", Length, 60.0)];
const KELTNER: &[ParamSpec] = &[opt("n", Length, 20.0), opt("k", Number, 2.0)];
const SUPERTREND: &[ParamSpec] = &[opt("n", Length, 10.0), opt("k", Number, 3.0)];
const PSAR: &[ParamSpec] = &[opt("start", Rate, 0.02), opt("step", Rate, 0.02), opt("limit", Rate, 0.2)];
const ZSCORE: &[ParamSpec] = &[req("x", Series), opt("n", Length, 20.0)];
const PAIR_N: &[ParamSpec] = &[req("a", Series), req("b", Series), req("n", Length)];

const fn sig(builtin: Builtin, params: &'static [ParamSpec], returns: Returns) -> Signature {
    Signature { name: builtin.name(), builtin, params, returns }
}

static SIGNATURES: [Signature; 73] = [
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
    sig(Builtin::CumDay, DAY_TOTAL, Returns::Series),
    sig(Builtin::Since, SINCE, Returns::Series),
    sig(Builtin::Obv, NONE, Returns::Series),
    sig(Builtin::Mfi, ATR, Returns::Series),
    sig(Builtin::VwapN, N20, Returns::Series),
    sig(Builtin::Cci, N20, Returns::Series),
    sig(Builtin::WilliamsR, ATR, Returns::Series),
    sig(Builtin::Adx, ATR, Returns::Series),
    sig(Builtin::DiPlus, ATR, Returns::Series),
    sig(Builtin::DiMinus, ATR, Returns::Series),
    sig(Builtin::KeltnerUpper, KELTNER, Returns::Series),
    sig(Builtin::KeltnerMid, KELTNER, Returns::Series),
    sig(Builtin::KeltnerLower, KELTNER, Returns::Series),
    sig(Builtin::DonchianUpper, N20, Returns::Series),
    sig(Builtin::DonchianMid, N20, Returns::Series),
    sig(Builtin::DonchianLower, N20, Returns::Series),
    sig(Builtin::GapUp, NONE, Returns::Condition),
    sig(Builtin::GapDown, NONE, Returns::Condition),
    sig(Builtin::Body, NONE, Returns::Series),
    sig(Builtin::UpperWick, NONE, Returns::Series),
    sig(Builtin::LowerWick, NONE, Returns::Series),
    sig(Builtin::Zscore, ZSCORE, Returns::Series),
    sig(Builtin::Correlation, PAIR_N, Returns::Series),
    sig(Builtin::Beta, PAIR_N, Returns::Series),
    sig(Builtin::Poc, N60, Returns::Series),
    sig(Builtin::VaHigh, N60, Returns::Series),
    sig(Builtin::VaLow, N60, Returns::Series),
    sig(Builtin::Supertrend, SUPERTREND, Returns::Series),
    sig(Builtin::SupertrendUp, SUPERTREND, Returns::Condition),
    sig(Builtin::Psar, PSAR, Returns::Series),
];

impl Builtin {
    pub const fn name(self) -> &'static str {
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
            Builtin::CumDay => "cum_day",
            Builtin::Since => "since",
            Builtin::Obv => "obv",
            Builtin::Mfi => "mfi",
            Builtin::VwapN => "vwap_n",
            Builtin::Cci => "cci",
            Builtin::WilliamsR => "williams_r",
            Builtin::Adx => "adx",
            Builtin::DiPlus => "di_plus",
            Builtin::DiMinus => "di_minus",
            Builtin::KeltnerUpper => "keltner_upper",
            Builtin::KeltnerMid => "keltner_mid",
            Builtin::KeltnerLower => "keltner_lower",
            Builtin::DonchianUpper => "donchian_upper",
            Builtin::DonchianMid => "donchian_mid",
            Builtin::DonchianLower => "donchian_lower",
            Builtin::GapUp => "gap_up",
            Builtin::GapDown => "gap_down",
            Builtin::Body => "body",
            Builtin::UpperWick => "upper_wick",
            Builtin::LowerWick => "lower_wick",
            Builtin::Zscore => "zscore",
            Builtin::Correlation => "correlation",
            Builtin::Beta => "beta",
            Builtin::Poc => "poc",
            Builtin::VaHigh => "va_high",
            Builtin::VaLow => "va_low",
            Builtin::Supertrend => "supertrend",
            Builtin::SupertrendUp => "supertrend_up",
            Builtin::Psar => "psar",
        }
    }

    pub fn reads_bars(self) -> bool {
        !SIGNATURES.iter().filter(|signature| signature.builtin == self).any(|signature| signature.params.iter().any(|param| matches!(param.kind, ArgKind::Series | ArgKind::Condition)))
    }

    pub fn is_cross_sectional(self) -> bool {
        matches!(self, Builtin::RankTop | Builtin::RankPct)
    }

    fn yields_to_user(self) -> bool {
        matches!(self, Builtin::Cum | Builtin::CumDay | Builtin::Since | Builtin::Poc | Builtin::VaHigh | Builtin::VaLow | Builtin::Supertrend | Builtin::SupertrendUp | Builtin::Psar)
    }

    pub(crate) fn computed_together(self) -> &'static [Builtin] {
        const TOGETHER: [&[Builtin]; 4] = [
            &[Builtin::Macd, Builtin::MacdSignal, Builtin::MacdHist],
            &[Builtin::StochK, Builtin::StochD],
            &[Builtin::Adx, Builtin::DiPlus, Builtin::DiMinus],
            &[Builtin::Poc, Builtin::VaHigh, Builtin::VaLow],
        ];
        TOGETHER.into_iter().find(|group| group.contains(&self)).unwrap_or_default()
    }

    pub(crate) fn operands(self, args: &[ExprId]) -> Operands {
        let mut operands = Operands::default();
        let mut factors = 0;
        let params = SIGNATURES.iter().find(|s| s.builtin == self).map_or(NONE, |s| s.params);
        for (spec, &arg) in params.iter().zip(args) {
            match spec.kind {
                ArgKind::Series | ArgKind::Condition => {
                    let slot = if operands.a.is_none() { &mut operands.a } else { &mut operands.b };
                    *slot = Some(arg);
                }
                ArgKind::Length => operands.length = Some(arg),
                ArgKind::Number | ArgKind::Rate => {
                    operands.factors[factors] = Some(arg);
                    factors += 1;
                }
                ArgKind::Lag | ArgKind::Digits => {}
            }
        }
        operands
    }

    pub fn all() -> impl Iterator<Item = Builtin> {
        SIGNATURES.iter().map(|s| s.builtin)
    }
}

pub(crate) struct Bundle {
    pub name: &'static str,
    pub outputs: &'static [Builtin],
    pub example: &'static str,
}

const BUNDLES: [Bundle; 3] = [
    Bundle { name: "macd", outputs: &[Builtin::Macd, Builtin::MacdSignal, Builtin::MacdHist], example: "선, 신호, 막대 = macd(close)" },
    Bundle { name: "bb", outputs: &[Builtin::BbUpper, Builtin::BbMid, Builtin::BbLower], example: "위, 가운데, 아래 = bb(close, 20, 2)" },
    Bundle { name: "stoch", outputs: &[Builtin::StochK, Builtin::StochD], example: "k, d = stoch()" },
];

pub(crate) fn bundle_only_names() -> impl Iterator<Item = &'static str> {
    BUNDLES.iter().filter(|bundle| bundle.outputs[0].name() != bundle.name).map(|bundle| bundle.name)
}

pub(crate) fn bundle(name: &str) -> Option<&'static Bundle> {
    BUNDLES.iter().find(|bundle| bundle.name == name)
}

pub struct PriceAverage {
    pub name: &'static str,
    pub fields: &'static [SeriesField],
}

pub const PRICE_AVERAGES: [PriceAverage; 3] = [
    PriceAverage { name: "hl2", fields: &[SeriesField::High, SeriesField::Low] },
    PriceAverage { name: "hlc3", fields: &[SeriesField::High, SeriesField::Low, SeriesField::Close] },
    PriceAverage { name: "ohlc4", fields: &[SeriesField::Open, SeriesField::High, SeriesField::Low, SeriesField::Close] },
];

pub(crate) fn price_average(name: &str) -> Option<&'static PriceAverage> {
    PRICE_AVERAGES.iter().find(|average| average.name == name)
}

pub(crate) fn signature(name: &str) -> Option<&'static Signature> {
    static BY_NAME: LazyLock<HashMap<&str, &Signature>> = LazyLock::new(|| SIGNATURES.iter().map(|s| (s.name, s)).collect());
    BY_NAME.get(name).copied()
}

pub(crate) fn shift_signature() -> &'static Signature {
    signature(Builtin::Shift.name()).expect("`shift`는 서명표에 있다")
}

pub fn can_be_renamed(name: &str) -> bool {
    name == SYMBOL || name == NA || signature(name).is_some_and(|s| s.builtin.yields_to_user()) || DrawFunction::from_name(name).is_some() || SeriesField::from_name(name).is_some_and(SeriesField::is_chart_only) || bundle_only_names().any(|held| held == name) || price_average(name).is_some()
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Operands {
    pub a: Option<ExprId>,
    pub b: Option<ExprId>,
    pub length: Option<ExprId>,
    pub factors: [Option<ExprId>; 3],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DrawFunction {
    Mark,
    Fill,
    Background,
    BarColor,
    Number,
    Alert,
}

impl DrawFunction {
    pub const ALL: [DrawFunction; 6] = [DrawFunction::Mark, DrawFunction::Fill, DrawFunction::Background, DrawFunction::BarColor, DrawFunction::Number, DrawFunction::Alert];

    pub fn name(self) -> &'static str {
        match self {
            DrawFunction::Mark => "mark",
            DrawFunction::Fill => "fill",
            DrawFunction::Background => "background",
            DrawFunction::BarColor => "bar_color",
            DrawFunction::Number => "number",
            DrawFunction::Alert => "alert",
        }
    }

    pub fn from_name(name: &str) -> Option<DrawFunction> {
        match name {
            "mark" => Some(DrawFunction::Mark),
            "fill" => Some(DrawFunction::Fill),
            "background" => Some(DrawFunction::Background),
            "bar_color" => Some(DrawFunction::BarColor),
            "number" => Some(DrawFunction::Number),
            "alert" => Some(DrawFunction::Alert),
            _ => None,
        }
    }

    pub(crate) fn params(self) -> &'static [&'static str] {
        match self {
            DrawFunction::Mark => &["c", "label", "at"],
            DrawFunction::Fill => &["a", "b", "label"],
            DrawFunction::Background | DrawFunction::BarColor | DrawFunction::Alert => &["c", "label"],
            DrawFunction::Number => &["c", "x", "label", "at"],
        }
    }

    pub(crate) fn positional(self) -> usize {
        match self {
            DrawFunction::Mark | DrawFunction::Background | DrawFunction::BarColor | DrawFunction::Alert => 2,
            DrawFunction::Fill | DrawFunction::Number => 3,
        }
    }
}

pub(crate) const BLOCKED_CALLS: [&str; 13] = ["open", "eval", "exec", "compile", "input", "print", "globals", "locals", "vars", "getattr", "setattr", "delattr", "__import__"];


pub(crate) const TF: &str = "tf";
pub(crate) const SYMBOL: &str = "symbol";
pub(crate) const NA: &str = "na";
pub(crate) const BARS: &str = "bars";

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
            StrategyFunction::Buy => &["when", "rank", "max_positions", "size", "at"],
            StrategyFunction::Sell => &["when", "label"],
            StrategyFunction::StopLoss | StrategyFunction::TrailingStop => &["pct"],
            StrategyFunction::TakeProfit => &["pct", "portion"],
            StrategyFunction::TimeStop => &["bars", "at"],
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
