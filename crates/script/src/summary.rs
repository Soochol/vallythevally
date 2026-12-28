use crate::ast::{BinaryOp, CompareOp};
use crate::builtins::{Builtin, SeriesField};
use crate::graph::{ExprId, Feed, Graph, Node, number_text};
use crate::indicator::{Indicator, MarkAt, PaintKind};
use crate::limits;
use josa::{particle, toward};
use crate::program::{Action, FillAt, Holdout, Param, Period, Program, Sizing};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SummaryLine {
    pub line: u32,
    pub text: String,
}

const MAX_PHRASE: usize = 240;

fn spoken(text: &str) -> &str {
    text.trim_end_matches(|c: char| !c.is_alphanumeric())
}

fn subject(text: &str) -> String {
    format!("{text}{}", particle(spoken(text), "이", "가"))
}

fn object(text: &str) -> String {
    format!("{text}{}", particle(spoken(text), "을", "를"))
}

fn with(text: &str) -> String {
    format!("{text}{}", particle(spoken(text), "과", "와"))
}

fn of(text: &str) -> String {
    format!("{text}의")
}

const MAX_DEPTH: usize = 40;

struct Phrases<'p> {
    graph: &'p Graph,
    params: &'p [Param],
    depth: std::cell::Cell<usize>,
    own: std::cell::Cell<Option<ExprId>>,
}

impl Phrases<'_> {
    fn number(&self, id: ExprId) -> Option<String> {
        match self.graph.node(id) {
            Node::Param(p) => {
                let param = self.params.get(usize::from(p.0))?;
                Some(number_text(param.default))
            }
            _ => self.graph.constant(id).map(number_text),
        }
    }

    fn named(&self, name: &str, id: ExprId, room: &mut u64) -> String {
        if let Node::Param(p) = self.graph.node(id)
            && let Some(param) = self.params.get(usize::from(p.0)).filter(|param| param.name.as_deref() == Some(name))
        {
            return format!("기본값 {}, 범위 {}~{}", number_text(param.default), number_text(param.low), number_text(param.high));
        }
        match room.checked_sub(self.graph.tree_size(id)) {
            Some(left) => {
                *room = left;
                self.phrase(id)
            }
            None => "식이 길어 풀어 쓰지 않습니다".into(),
        }
    }

    fn bars(&self, id: ExprId) -> String {
        format!("{}봉", self.number(id).unwrap_or_else(|| "?".into()))
    }

    fn phrase(&self, id: ExprId) -> String {
        let text = self.raw(id);
        if text.chars().count() > MAX_PHRASE { format!("{}…", text.chars().take(MAX_PHRASE).collect::<String>()) } else { text }
    }

    fn raw(&self, id: ExprId) -> String {
        if self.depth.get() >= MAX_DEPTH {
            return "…".into();
        }
        self.depth.set(self.depth.get() + 1);
        let text = self.raw_inner(id);
        self.depth.set(self.depth.get() - 1);
        text
    }

    fn carried(&self, id: ExprId) -> String {
        let Some(origin) = self.graph.origin(id) else { return "봉마다 이어 계산한 값".into() };
        let init = match self.graph.node(origin.init) {
            Node::Bool(true) => "참".into(),
            Node::Bool(false) => "거짓".into(),
            _ => self.or_missing(origin.init),
        };
        let outer = self.own.replace(Some(origin.held));
        let end = self.raw(origin.end);
        self.own.set(outer);
        format!("봉마다 이어 계산한 값(처음 {init}, 그다음 {end})")
    }

    fn or_missing(&self, id: ExprId) -> String {
        if self.graph.constant(id).is_some_and(f64::is_nan) { "값 없음".into() } else { self.raw(id) }
    }

    fn earlier(&self, held: Option<ExprId>) -> String {
        match held.filter(|&held| self.own.get() != Some(held)).and_then(|held| self.graph.held_name(held)) {
            Some(name) => format!("앞 봉 {name}"),
            None => "앞 봉 값".into(),
        }
    }

    fn operand(&self, parent: BinaryOp, id: ExprId, right: bool) -> String {
        let written = self.raw(id);
        let grouped = match self.graph.node(id) {
            Node::Arith(op, ..) if self.graph.ty(id).is_series() => {
                let (own, outer) = (binding(*op), binding(parent));
                own < outer || (own == outer && right && !(*op == parent && matches!(parent, BinaryOp::Add | BinaryOp::Mul)))
            }
            _ => false,
        };
        if grouped { format!("({written})") } else { written }
    }

    fn grouped(&self, id: ExprId) -> String {
        let written = self.raw(id);
        let arithmetic = matches!(self.graph.node(id), Node::Arith(..)) && self.graph.ty(id).is_series();
        if arithmetic { format!("({written})") } else { written }
    }

    fn raw_inner(&self, id: ExprId) -> String {
        if let Some(n) = self.number(id).filter(|_| matches!(self.graph.node(id), Node::Number(_) | Node::Param(_) | Node::Neg(_) | Node::Arith(..)) && !self.graph.ty(id).is_series()) {
            return n;
        }
        match self.graph.node(id).clone() {
            Node::Number(bits) => number_text(f64::from_bits(bits)),
            Node::Bool(true) => "항상".into(),
            Node::Bool(false) => "결코 아님".into(),
            Node::Series(field) => series_name(field).into(),
            Node::SeriesIn(field, Feed::Period(period) | Feed::Forming(period)) => format!("{} {}", period_name(period), series_name(field)),
            Node::SeriesIn(field, Feed::Symbol(_)) => series_name(field).into(),
            Node::Read(Feed::Period(period), inner) => format!("(지난 {} 기준 {})", period_name(period), self.raw(inner)),
            Node::Read(Feed::Forming(period), inner) => format!("(그날까지의 {} 기준 {})", this_bar(period), self.raw(inner)),
            Node::Read(Feed::Symbol(ticker), inner) => format!("({}의 {})", ticker.as_str(), self.raw(inner)),
            Node::Param(_) => self.number(id).unwrap_or_default(),
            Node::Neg(a) => format!("-{}", self.raw(a)),
            Node::Arith(op, a, b) => {
                let symbol = match op {
                    BinaryOp::Add => "+",
                    BinaryOp::Sub => "-",
                    BinaryOp::Mul => "×",
                    BinaryOp::Div => "÷",
                    BinaryOp::FloorDiv => "÷(몫)",
                    BinaryOp::Mod => "나머지",
                    BinaryOp::Pow => "^",
                };
                format!("{} {symbol} {}", self.operand(op, a, false), self.operand(op, b, true))
            }
            Node::Compare(op, a, b) => {
                let (a, b) = (self.raw(a), self.raw(b));
                match op {
                    CompareOp::Gt => format!("{} {}보다 큼", subject(&a), b),
                    CompareOp::Ge => format!("{} {} 이상", subject(&a), b),
                    CompareOp::Lt => format!("{} {}보다 작음", subject(&a), b),
                    CompareOp::Le => format!("{} {} 이하", subject(&a), b),
                    CompareOp::Eq => format!("{} {} 같음", subject(&a), with(&b)),
                    CompareOp::Ne => format!("{} {} 다름", subject(&a), with(&b)),
                }
            }
            Node::And(a, b) => format!("{}, 그리고 {}", self.raw(a), self.raw(b)),
            Node::Or(a, b) => format!("({} 또는 {})", self.raw(a), self.raw(b)),
            Node::Not(a) => format!("{} 아님", subject(&format!("({})", self.raw(a)))),
            Node::Select { test, then, otherwise } => format!("({}이면 {}, 아니면 {})", self.raw(test), self.raw(then), self.raw(otherwise)),
            Node::Call(builtin, args) => self.call(builtin, &args),
            Node::Held(..) => self.earlier(Some(id)),
            Node::Each(x, _) => self.or_missing(x),
            Node::Prior { x, .. } => self.earlier(self.graph.origin(x).map(|origin| origin.held)),
            Node::Fold(..) | Node::Slot(..) => self.carried(id),
        }
    }

    fn call(&self, builtin: Builtin, args: &[ExprId]) -> String {
        let x = |i: usize| self.raw(args[i]);
        let n = |i: usize| self.bars(args[i]);
        match builtin {
            Builtin::Sma => format!("{} {} 평균", of(&x(0)), n(1)),
            Builtin::Ema => format!("{} {} 지수평균", of(&x(0)), n(1)),
            Builtin::Wma => format!("{} {} 가중평균", of(&x(0)), n(1)),
            Builtin::Rsi => format!("{} RSI({})", of(&x(0)), self.number(args[1]).unwrap_or_default()),
            Builtin::Roc | Builtin::PctChange => format!("{} {} 변화율", of(&x(0)), n(1)),
            Builtin::Momentum | Builtin::Change => format!("{} {} 차이", of(&x(0)), n(1)),
            Builtin::Macd => format!("{} MACD", of(&x(0))),
            Builtin::MacdSignal => format!("{} MACD 신호선", of(&x(0))),
            Builtin::MacdHist => format!("{} MACD 막대", of(&x(0))),
            Builtin::StochK => "스토캐스틱 %K".into(),
            Builtin::StochD => "스토캐스틱 %D".into(),
            Builtin::Stdev => format!("{} {} 표준편차", of(&x(0)), n(1)),
            Builtin::TrueRange => "진폭".into(),
            Builtin::Atr => format!("{} 평균 진폭", n(0)),
            Builtin::BbUpper => format!("{} 볼린저 위 선", of(&x(0))),
            Builtin::BbMid => format!("{} 볼린저 가운데 선", of(&x(0))),
            Builtin::BbLower => format!("{} 볼린저 아래 선", of(&x(0))),
            Builtin::IchimokuConversion => "일목 전환선".into(),
            Builtin::IchimokuBase => "일목 기준선".into(),
            Builtin::IchimokuSpanA => "일목 선행스팬 A".into(),
            Builtin::IchimokuSpanB => "일목 선행스팬 B".into(),
            Builtin::Highest => format!("{} {} 최고값", n(1), x(0)),
            Builtin::Lowest => format!("{} {} 최저값", n(1), x(0)),
            Builtin::Sum => format!("{} {} 합", n(1), x(0)),
            Builtin::Cum => format!("{} 누적", x(0)),
            Builtin::Shift => match self.number(args[1]).as_deref() {
                Some("0") => x(0),
                Some("1") => format!("전 봉 {}", self.grouped(args[0])),
                _ => format!("{} 전 {}", n(1), self.grouped(args[0])),
            },
            Builtin::CrossUp => format!("{} {} 위로 뚫음", subject(&x(0)), object(&x(1))),
            Builtin::CrossDown => format!("{} {} 아래로 뚫음", subject(&x(0)), object(&x(1))),
            Builtin::Rising => format!("{} {} 연속 오름", subject(&x(0)), n(1)),
            Builtin::Falling => format!("{} {} 연속 내림", subject(&x(0)), n(1)),
            Builtin::Count => format!("{} 안에서 ({}) 횟수", n(1), x(0)),
            Builtin::BarsSince => format!("({}) 뒤 지난 봉 수", x(0)),
            Builtin::Defined if matches!(self.graph.node(args[0]), Node::Held(..) | Node::Prior { .. }) => format!("{} 값이 있음", x(0).trim_end_matches(" 값")),
            Builtin::Defined => format!("{} 값이 있음", x(0)),
            Builtin::Abs => format!("|{}|", x(0)),
            Builtin::Min => format!("{} {} 중 작은 값", with(&x(0)), x(1)),
            Builtin::Max => format!("{} {} 중 큰 값", with(&x(0)), x(1)),
            Builtin::Log => format!("log({})", x(0)),
            Builtin::Sqrt => format!("√({})", x(0)),
            Builtin::Round => format!("{} 반올림", x(0)),
            Builtin::RankTop => format!("그날 {} 상위 {}종목", of(&x(0)), self.number(args[1]).unwrap_or_default()),
            Builtin::RankPct => format!("그날 {} 백분위", of(&x(0))),
            Builtin::CumDay => format!("{} 당일 누적", x(0)),
            Builtin::Since => format!("({}) 봉부터 {} 누적", x(0), x(1)),
            Builtin::Obv => "OBV".into(),
            Builtin::Mfi => format!("{} MFI", n(0)),
            Builtin::VwapN => format!("{} 거래량 가중 평균 가격", n(0)),
            Builtin::Cci => format!("{} CCI", n(0)),
            Builtin::WilliamsR => format!("{} 윌리엄스 %R", n(0)),
            Builtin::Adx => format!("{} ADX", n(0)),
            Builtin::DiPlus => format!("{} +DI", n(0)),
            Builtin::DiMinus => format!("{} -DI", n(0)),
            Builtin::KeltnerUpper => format!("{} 켈트너 위 선", n(0)),
            Builtin::KeltnerMid => format!("{} 켈트너 가운데 선", n(0)),
            Builtin::KeltnerLower => format!("{} 켈트너 아래 선", n(0)),
            Builtin::DonchianUpper => format!("{} 돈치안 위 선", n(0)),
            Builtin::DonchianMid => format!("{} 돈치안 가운데 선", n(0)),
            Builtin::DonchianLower => format!("{} 돈치안 아래 선", n(0)),
            Builtin::GapUp => "갭 상승".into(),
            Builtin::GapDown => "갭 하락".into(),
            Builtin::Body => "봉 몸통 길이".into(),
            Builtin::UpperWick => "윗꼬리 길이".into(),
            Builtin::Supertrend => format!("{} 슈퍼트렌드", n(0)),
            Builtin::SupertrendUp => format!("{} 슈퍼트렌드가 오름 추세", n(0)),
            Builtin::Psar => "파라볼릭 SAR".into(),
            Builtin::LowerWick => "아랫꼬리 길이".into(),
            Builtin::Zscore => format!("{} {} z점수", of(&x(0)), n(1)),
            Builtin::Correlation => format!("{} {} {} 상관계수", with(&x(0)), of(&x(1)), n(2)),
            Builtin::Beta => format!("{} 대비 {} {} 베타", x(1), of(&x(0)), n(2)),
            Builtin::Poc => format!("{} 매물 중심 가격", n(0)),
            Builtin::VaHigh => format!("{} 매물 구간 위 가격", n(0)),
            Builtin::VaLow => format!("{} 매물 구간 아래 가격", n(0)),
        }
    }
}

fn series_name(field: SeriesField) -> &'static str {
    match field {
        SeriesField::Open => "시가",
        SeriesField::High => "고가",
        SeriesField::Low => "저가",
        SeriesField::Close => "종가",
        SeriesField::Volume => "거래량",
        SeriesField::Value => "거래대금",
        SeriesField::Kospi => "코스피 지수",
        SeriesField::Kosdaq => "코스닥 지수",
        SeriesField::MarketCap => "시가총액",
        SeriesField::ProgramNet => "프로그램 순매수",
        SeriesField::WhaleNet => "고래 순매수",
        SeriesField::ViCount => "VI 발동 횟수",
        SeriesField::ProgramDay => "프로그램 당일 누적 순매수",
        SeriesField::ProgramQty => "프로그램 순매수 수량",
        SeriesField::ProgramQtyDay => "프로그램 당일 누적 순매수 수량",
        SeriesField::ProgramShare => "프로그램 비중",
        SeriesField::ForeignNet => "외국인 순매수",
        SeriesField::InstitutionNet => "기관 순매수",
        SeriesField::ForeignBrokerNet => "외국계 창구 순매수 수량",
        SeriesField::ForeignBrokerDay => "외국계 창구 당일 누적 순매수 수량",
        SeriesField::WhaleDay => "초대형 체결 당일 누적 순매수",
        SeriesField::LargeDay => "대형 체결 당일 누적 순매수",
        SeriesField::MidDay => "중형 체결 당일 누적 순매수",
        SeriesField::RetailDay => "소형 체결 당일 누적 순매수",
        SeriesField::TradeSpeed => "초당 체결 건수",
        SeriesField::TradeAmount => "체결대금",
        SeriesField::BuyRatio => "매수 체결 비율",
        SeriesField::TradeStrength => "체결강도",
        SeriesField::AskTotal => "매도 총잔량",
        SeriesField::BidTotal => "매수 총잔량",
        SeriesField::AskTotalWon => "매도 총잔량 금액",
        SeriesField::BidTotalWon => "매수 총잔량 금액",
        SeriesField::Revenue => "매출액",
        SeriesField::OperatingIncome => "영업이익",
        SeriesField::OwnerRoe => "지배주주 ROE",
        SeriesField::InvestingCashFlow => "투자활동 현금흐름",
        SeriesField::Dps => "주당 배당금",
        SeriesField::DebtRatio => "부채비율",
        SeriesField::Time => "봉 시각",
        SeriesField::Session => "장 구분",
    }
}

fn this_bar(period: Period) -> &'static str {
    match period {
        Period::Week => "이번 주 봉",
        Period::Month => "이번 달 봉",
        _ => period_name(period),
    }
}

fn period_name(period: Period) -> &'static str {
    match period {
        Period::Minute1 => "1분봉",
        Period::Minute3 => "3분봉",
        Period::Minute5 => "5분봉",
        Period::Minute10 => "10분봉",
        Period::Minute15 => "15분봉",
        Period::Minute30 => "30분봉",
        Period::Minute60 => "60분봉",
        Period::Day => "일봉",
        Period::Week => "주봉",
        Period::Month => "월봉",
        Period::Quarter => "분기봉",
        Period::Year => "년봉",
    }
}

fn binding(op: BinaryOp) -> u8 {
    match op {
        BinaryOp::Add | BinaryOp::Sub => 0,
        BinaryOp::Mul | BinaryOp::Div | BinaryOp::FloorDiv | BinaryOp::Mod => 1,
        BinaryOp::Pow => 2,
    }
}

fn won(amount: f64) -> String {
    if amount >= 1e8 && (amount / 1e8).fract() == 0.0 {
        format!("{}억 원", number_text(amount / 1e8))
    } else if amount >= 1e4 && (amount / 1e4).fract() == 0.0 {
        format!("{}만 원", number_text(amount / 1e4))
    } else {
        format!("{} 원", number_text(amount))
    }
}

pub fn summarize_indicator(indicator: &Indicator) -> Vec<SummaryLine> {
    let phrases = Phrases { graph: &indicator.graph, params: &indicator.params, depth: std::cell::Cell::new(0), own: std::cell::Cell::new(None) };
    let plots = indicator.plots.iter().map(|plot| {
        let moved = match plot.shift {
            0 => String::new(),
            ahead @ 1.. => format!(", {ahead}봉 앞으로 옮겨"),
            behind => format!(", {}봉 뒤로 옮겨", behind.unsigned_abs()),
        };
        let scaled = if plot.own_scale { ", 눈금은 따로" } else { "" };
        let colored = plot.color.map(|when| format!(", {}일 때 색을 바꿔", phrases.phrase(when))).unwrap_or_default();
        SummaryLine { line: plot.span.start.line, text: format!("차트에 그리기: {}{moved}{scaled}{colored}", phrases.phrase(plot.value)) }
    });
    let marks = indicator.marks.iter().map(|mark| {
        let side = match mark.at {
            MarkAt::Above => "위",
            MarkAt::Below => "아래",
        };
        SummaryLine { line: mark.span.start.line, text: format!("차트에 표시: {}일 때 봉 {side}에 「{}」", phrases.phrase(mark.when), mark.label) }
    });
    let fills = indicator.fills.iter().map(|fill| SummaryLine { line: fill.span.start.line, text: format!("차트에 칠하기: {} {} 사이", with(&phrases.phrase(fill.upper)), phrases.phrase(fill.lower)) });
    let paints = indicator.paints.iter().map(|paint| {
        let painted = match paint.kind {
            PaintKind::Background => "배경색",
            PaintKind::BarColor => "봉 색",
        };
        SummaryLine { line: paint.span.start.line, text: format!("차트에 칠하기: {}일 때 {painted} 「{}」", phrases.phrase(paint.when), paint.label) }
    });
    let numbers = indicator.numbers.iter().map(|number| {
        let side = match number.at {
            MarkAt::Above => "위",
            MarkAt::Below => "아래",
        };
        SummaryLine { line: number.span.start.line, text: format!("차트에 숫자: {}일 때 봉 {side}에 {} 값 「{}」", phrases.phrase(number.when), phrases.phrase(number.value), number.label) }
    });
    let alerts = indicator.alerts.iter().map(|alert| SummaryLine { line: alert.span.start.line, text: format!("알림: {}일 때 「{}」", phrases.phrase(alert.when), alert.label) });
    let mut lines: Vec<SummaryLine> = plots.chain(marks).chain(fills).chain(paints).chain(numbers).chain(alerts).collect();
    let mut room = limits::EXPANDED_NODES;
    lines.extend(indicator.steps.iter().filter_map(|step| {
        let name = step.name.as_deref()?;
        Some(SummaryLine { line: step.line, text: format!("{name}: {}", phrases.named(name, step.value, &mut room)) })
    }));
    lines.sort_by_key(|line| line.line);
    lines
}

pub fn summarize(program: &Program) -> Vec<SummaryLine> {
    let phrases = Phrases { graph: &program.graph, params: &program.params, depth: std::cell::Cell::new(0), own: std::cell::Cell::new(None) };
    let value = |id: ExprId| phrases.number(id).unwrap_or_else(|| "?".into());
    let mut lines: Vec<SummaryLine> = Vec::new();
    let mut costs_written = false;
    for at in &program.actions {
        let line = at.span.start.line;
        let text = match &at.action {
            Action::Strategy { name, period, start, end, capital, benchmark } => {
                let range = match (start, end) {
                    (Some(s), Some(e)) => format!(", {s} ~ {e}"),
                    (Some(s), None) => format!(", {s}부터"),
                    (None, Some(e)) => format!(", {e}까지"),
                    (None, None) => String::new(),
                };
                let capital = phrases.graph.constant(*capital).map_or_else(|| "?".into(), won);
                let compared = match benchmark {
                    Some(index) if !period.is_minute() => format!(", {} 비교", with(index.korean())),
                    _ => String::new(),
                };
                format!("「{name}」 {} 전략{range}, 시작 자산 {capital}{compared}.", period_name(*period))
            }
            Action::Buy { when, rank, max_positions, size, at } => {
                let size = match size {
                    Sizing::Equal => "같은 비중".to_string(),
                    Sizing::Fraction(f) => format!("자산의 {}%", phrases.graph.constant(*f).map_or_else(|| "?".into(), |v| number_text(v * 100.0))),
                    Sizing::Risk { pct, per_share } => format!("자산의 {}%를 1주 위험({})으로 나눈 수량", value(*pct), phrases.phrase(*per_share)),
                    Sizing::Volatility { target, .. } => format!("연 변동성 {}%에 맞춘 비중", value(*target)),
                };
                let ranked = rank.map(|r| format!(" 후보가 많으면 {} 큰 순.", phrases.phrase(r))).unwrap_or_default();
                let fill = match at {
                    FillAt::Open => "다음 봉 시가",
                    FillAt::Close => "그 봉 종가",
                };
                format!("매수: {}일 때 {fill}에 산다. 최대 {}종목, {size}.{ranked}", phrases.phrase(*when), value(*max_positions))
            }
            Action::Sell { when, label } => {
                let label = label.as_ref().map(|l| format!("({l})")).unwrap_or_default();
                format!("매도{label}: {}이면 다음 봉 시가에 판다.", phrases.phrase(*when))
            }
            Action::StopLoss { pct } => format!("손절: 평균 단가보다 {}% 내리면 판다.", value(*pct)),
            Action::TakeProfit { pct, portion } => match phrases.graph.constant(*portion) {
                Some(p) if p < 1.0 => format!("분할 익절: 평균 단가보다 {}% 오르면 남은 수량의 {}%를 판다.", value(*pct), number_text(p * 100.0)),
                _ => format!("익절: 평균 단가보다 {}% 오르면 판다.", value(*pct)),
            },
            Action::TrailingStop { pct } => format!("트레일링: 보유 뒤 최고가보다 {}% 내리면 판다.", value(*pct)),
            Action::TimeStop { bars, at: FillAt::Open } => format!("시간 청산: 진입 뒤 {}봉이 지나면 판다.", value(*bars)),
            Action::TimeStop { bars, at: FillAt::Close } => match value(*bars).as_str() {
                "0" => "시간 청산: 산 봉의 종가에 판다.".into(),
                bars => format!("시간 청산: 산 봉에서 {bars}봉 뒤 종가에 판다."),
            },
            Action::Costs { commission, slippage, tax } => {
                costs_written = true;
                match tax {
                    Some(tax) => format!("비용: 수수료 {}%, 슬리피지 {}%, 거래세 {}%.", value(*commission), value(*slippage), value(*tax)),
                    None => format!("비용: 수수료 {}%, 슬리피지 {}%, 거래세는 매도일의 법정 세율.", value(*commission), value(*slippage)),
                }
            }
            Action::Plot { value: shown, label } => format!("표시: {} 「{label}」{} 그린다.", object(&phrases.phrase(*shown)), toward(spoken(label))),
            Action::Fills { volume_share, price_limits, halted, tick } => {
                let on = |id: &ExprId| phrases.graph.constant(*id).is_some_and(|v| v != 0.0);
                format!(
                    "체결 제약: 그 봉 거래량의 {}%까지 산다{}{}{}.",
                    value(*volume_share),
                    if on(price_limits) { ", 상·하한가에 갇힌 봉에서는 사고팔지 않는다" } else { "" },
                    if on(halted) { ", 거래량 0 봉에서는 체결하지 않는다" } else { "" },
                    if on(tick) { ", 호가단위로 맞춰 체결한다" } else { "" }
                )
            }
            Action::AddPosition { when, size, max_adds } => format!("추가 매수: 보유 중 {}이면 다음 봉 시가에 첫 진입 수량의 {}%를 더 산다. 최대 {}번.", phrases.phrase(*when), phrases.graph.constant(*size).map_or_else(|| "?".into(), |v| number_text(v * 100.0)), value(*max_adds)),
            Action::Rebalance { every, hold } => {
                let every = match every {
                    crate::program::Every::Weekly => "매주",
                    crate::program::Every::Monthly => "매달",
                    crate::program::Every::Quarterly => "매 분기",
                };
                format!("리밸런싱: {every} 마지막 봉에 {} 아닌 보유 종목을 다음 봉 시가에 팔고, 새로 사는 것도 그날만 한다.", subject(&phrases.phrase(*hold)))
            }
            Action::Holdout(Holdout::Percent(pct)) => format!("표본 밖 검증: 마지막 {}% 구간을 봉인한다.", value(*pct)),
            Action::Holdout(Holdout::From(from)) => format!("표본 밖 검증: {from}부터 봉인한다."),
            Action::Universe { markets, exclude, filter } => {
                let markets = markets.iter().map(|m| if m == "kospi" { "코스피" } else { "코스닥" }).collect::<Vec<_>>().join("·");
                let excluded = if exclude.is_empty() { String::new() } else { format!(", {} 제외", exclude.join("·")) };
                let filtered = filter.map(|f| format!(", 그날 {}인 종목만", phrases.phrase(f))).unwrap_or_default();
                format!("대상: {markets}{excluded}{filtered}.")
            }
        };
        lines.push(SummaryLine { line, text });
    }
    if !costs_written {
        lines.push(SummaryLine { line: 0, text: "비용: 기본값(수수료 0.015%, 슬리피지 0.1%, 거래세 0%).".into() });
    }
    lines
}

