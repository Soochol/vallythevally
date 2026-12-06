use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use contract::SymbolCode;
use contract::feed::{
    BookLevel as FeedBookLevel, BookState, BrokerRow, BrokersState, ExpectedFill, FeedVenue, IndexState, MAX_BROKER_CODE_BYTES, MAX_BROKER_NAME_BYTES, MAX_BROKER_ROWS, PrintVenue, ProgramRow, TradePrint,
    TradeSide as FeedTradeSide, ViDirection as FeedViDirection, ViMarket as FeedViMarket, ViRow,
};
use contract::ingest::MarketData;
use domain::{IndexCode, KstTime, Price, StockCode, Symbol, TimeOfDay, Venue, Volume};
use serde_json::{Value, json};

use crate::error::{WsRejection, judge_ws_ack};
use crate::secret::{AccountNumber, Secret};
use crate::wire::{AccountFill, AccountKind, WireError, WsControl, signed, stock_price, unsigned};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Exchange {
    Krx,
    Nxt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TradeSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RealTick {
    pub symbol: Symbol,
    pub hhmmss: TimeOfDay,
    pub price: Price,
    pub qty: Volume,
    pub exchange: Option<Exchange>,
    pub day: Option<DayTotals>,
    pub strength_centi: Option<u64>,
    pub same_time_ratio_centi: Option<u64>,
    pub side: Option<TradeSide>,
}

pub const BOOK_DEPTH: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DayTotals {
    pub change_centi: i64,
    pub cumulative: Volume,
    pub traded_million_won: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BookLevel {
    pub price: Price,
    pub qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExpectedTrade {
    pub price: Price,
    pub qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExpectedQuote {
    pub symbol: Symbol,
    pub hhmmss: TimeOfDay,
    pub price: Price,
    pub change_centi: i64,
    pub expected_qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BookSnapshot {
    pub symbol: Symbol,
    pub venue: Venue,
    pub hhmmss: TimeOfDay,
    pub asks: [Option<BookLevel>; BOOK_DEPTH],
    pub bids: [Option<BookLevel>; BOOK_DEPTH],
    pub total_ask_qty: Volume,
    pub total_bid_qty: Volume,
    pub expected: Option<ExpectedTrade>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RealProgramTrade {
    pub symbol: Symbol,
    pub hhmmss: TimeOfDay,
    pub price: Option<Price>,
    pub sell_qty: Volume,
    pub sell_amount_million_won: u64,
    pub buy_qty: Volume,
    pub buy_amount_million_won: u64,
    pub net_buy_qty: i64,
    pub net_buy_qty_change: i64,
    pub net_buy_amount_million_won: i64,
    pub net_buy_amount_change_million_won: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerEntry {
    pub member_code: String,
    pub member_name: String,
    pub cumulative_qty: Volume,
    pub change_qty: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerSnapshot {
    pub symbol: Symbol,
    pub sells: Vec<BrokerEntry>,
    pub buys: Vec<BrokerEntry>,
    pub foreign_est_net_qty: Option<i64>,
    pub foreign_est_net_change: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AfterHoursTotals {
    pub symbol: Symbol,
    pub hhmmss: TimeOfDay,
    pub total_ask_qty: Volume,
    pub total_bid_qty: Volume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum StreamKind {
    Trades,
    Index,
    Book(Venue),
    AfterHours,
    Program,
    Brokers,
}

impl StreamKind {
    pub fn base(symbol: Symbol) -> StreamKind {
        match symbol {
            Symbol::Stock(_) => StreamKind::Trades,
            Symbol::Index(_) => StreamKind::Index,
        }
    }

    pub fn serves(self, symbol: Symbol) -> bool {
        match symbol {
            Symbol::Stock(_) => self != StreamKind::Index,
            Symbol::Index(_) => self == StreamKind::Index,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ViMarket {
    Krx,
    Nxt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViDirection {
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViAlert {
    pub code: StockCode,
    pub market: ViMarket,
    pub direction: Option<ViDirection>,
    pub trigger_price: Option<Price>,
    pub static_base: Option<Price>,
    pub triggered: TimeOfDay,
    pub released: Option<TimeOfDay>,
}

pub fn kiwoom_stock_code(code: StockCode, venue: Venue) -> String {
    let suffix = match venue {
        Venue::Combined => "_AL",
        Venue::Krx => "",
        Venue::Nxt => "_NX",
    };
    format!("{}{suffix}", code.as_str())
}

#[derive(Debug, Clone, Copy, PartialEq, Hash, Eq, PartialOrd, Ord)]
pub enum RealType {
    Trade,
    Index,
    Book,
    Program,
    Broker,
    AfterHours,
    BookKrx,
    BookNxt,
    Expected,
}

impl RealType {
    pub const ALL: [RealType; 9] =
        [RealType::Trade, RealType::Index, RealType::Book, RealType::Program, RealType::Broker, RealType::AfterHours, RealType::BookKrx, RealType::BookNxt, RealType::Expected];

    pub fn book(venue: Venue) -> RealType {
        match venue {
            Venue::Combined => RealType::Book,
            Venue::Krx => RealType::BookKrx,
            Venue::Nxt => RealType::BookNxt,
        }
    }

    pub fn has_own_code(self) -> bool {
        matches!(self, RealType::BookKrx | RealType::BookNxt)
    }

    fn item_venue(self) -> Venue {
        match self {
            RealType::BookKrx => Venue::Krx,
            RealType::BookNxt => Venue::Nxt,
            _ => Venue::Combined,
        }
    }

    pub fn of(symbol: Symbol) -> RealType {
        match symbol {
            Symbol::Stock(_) => RealType::Trade,
            Symbol::Index(_) => RealType::Index,
        }
    }

    pub fn serves(self, symbol: Symbol) -> bool {
        match symbol {
            Symbol::Stock(_) => self != RealType::Index,
            Symbol::Index(_) => self == RealType::Index,
        }
    }

    pub fn companion(self) -> Option<RealType> {
        matches!(self, RealType::Book | RealType::BookKrx | RealType::BookNxt).then_some(RealType::AfterHours)
    }

    pub fn as_wire(self) -> &'static str {
        match self {
            RealType::Trade => "0B",
            RealType::Index => "0J",
            RealType::Book | RealType::BookKrx | RealType::BookNxt => "0D",
            RealType::Program => "0w",
            RealType::Broker => "0F",
            RealType::AfterHours => "0E",
            RealType::Expected => "0H",
        }
    }
}

pub type Registrations = BTreeSet<(RealType, Symbol)>;

pub const MARKET_TYPES: [RealType; 5] = [RealType::Trade, RealType::Index, RealType::Book, RealType::Program, RealType::Broker];

pub const REG_BATCH: usize = 50;

impl From<StreamKind> for RealType {
    fn from(kind: StreamKind) -> RealType {
        match kind {
            StreamKind::Trades => RealType::Trade,
            StreamKind::Index => RealType::Index,
            StreamKind::Book(venue) => RealType::book(venue),
            StreamKind::AfterHours => RealType::AfterHours,
            StreamKind::Program => RealType::Program,
            StreamKind::Brokers => RealType::Broker,
        }
    }
}

impl From<RealType> for StreamKind {
    fn from(kind: RealType) -> StreamKind {
        match kind {
            RealType::Trade => StreamKind::Trades,
            RealType::Index => StreamKind::Index,
            RealType::Book | RealType::BookKrx | RealType::BookNxt => StreamKind::Book(kind.item_venue()),
            RealType::AfterHours => StreamKind::AfterHours,
            RealType::Program => StreamKind::Program,
            RealType::Broker => StreamKind::Brokers,
            RealType::Expected => StreamKind::Trades,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountEvent {
    pub kind: AccountKind,
    pub account: AccountNumber,
    pub fill: Option<AccountFill>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsFrame {
    /// 받은 글자 그대로 돌려보낸다.
    Ping,
    Ack { control: WsControl, result: Result<(), WsRejection> },
    Real(Vec<Result<RealItem, WireError>>),
    Other(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RealItem {
    Trade(RealTick),
    /// 0B `15`가 0: 동시호가에만 나온다(kiwoom.md 11.3). 체결이 아니라 버린다.
    AuctionOnly,
    Expected(ExpectedQuote),
    NoExpectedPrice,
    /// 0J. 체결량은 `13`(누적거래량)의 증가분이라 세션이 앞 프레임과 비교해 정한다.
    Index { index: IndexCode, hhmmss: TimeOfDay, price: Price, cumulative: u64, change_centi: Option<i64> },
    Book(Box<BookSnapshot>),
    Program(RealProgramTrade),
    Broker(BrokerSnapshot),
    AfterHours(AfterHoursTotals),
    Vi(ViAlert),
    IgnoredVi,
    Account(AccountEvent),
    OtherType(String),
}

pub fn parse_ws_frame(text: &str) -> Result<WsFrame, WireError> {
    let Ok(Value::Object(frame)) = serde_json::from_str::<Value>(text) else {
        return Err(WireError("WebSocket 메시지가 JSON 객체가 아닙니다".into()));
    };
    let trnm = frame.get("trnm").and_then(Value::as_str).ok_or_else(|| WireError("WebSocket 메시지에 trnm이 없습니다".into()))?;
    let control = match trnm {
        "PING" => return Ok(WsFrame::Ping),
        "REAL" => {
            let Some(Value::Array(data)) = frame.get("data") else {
                return Err(WireError("REAL에 data 배열이 없습니다".into()));
            };
            return Ok(WsFrame::Real(data.iter().map(parse_real_item).collect()));
        }
        "LOGIN" => WsControl::Login,
        "REG" => WsControl::Reg,
        "REMOVE" => WsControl::Remove,
        other => return Ok(WsFrame::Other(other.to_owned())),
    };
    Ok(WsFrame::Ack { control, result: judge_ws_ack(&frame) })
}

pub fn parse_real_item(entry: &Value) -> Result<RealItem, WireError> {
    let text = |k: &str| entry.get(k).and_then(Value::as_str).ok_or_else(|| WireError(format!("REAL 항목에 {k}가 없습니다")));
    let (kind, item) = (text("type")?, text("item")?);
    let values = entry.get("values").ok_or_else(|| WireError(format!("{kind} {item}: values가 없습니다")))?;
    let field = |fid: &str| values.get(fid).and_then(Value::as_str).ok_or_else(|| WireError(format!("{kind} {item}: FID {fid}가 없습니다")));
    match kind {
        "0B" => {
            let code = item.strip_suffix("_AL").ok_or_else(|| WireError(format!("0B 통합 시세(_AL)가 아닙니다: {item:?}")))?;
            let code = StockCode::parse(code).map_err(|e| WireError(format!("{e}: {item:?}")))?;
            let qty_text = field("15")?;
            let qty = unsigned(qty_text)?;
            let side = match qty_text.trim().chars().next() {
                Some('+') => Some(TradeSide::Buy),
                Some('-') => Some(TradeSide::Sell),
                _ => None,
            };
            if qty == 0 {
                return Ok(RealItem::AuctionOnly);
            }
            let exchange = match values.get("9081").and_then(Value::as_str).map(str::trim) {
                Some("KRX") => Some(Exchange::Krx),
                Some("NXT") => Some(Exchange::Nxt),
                _ => None,
            };
            let day = (|| {
                let change_centi = signed(field("11").ok()?).ok()?.checked_mul(100)?;
                let traded_million_won = field("14").ok().and_then(|s| unsigned(s).ok());
                Some(DayTotals { change_centi, cumulative: Volume(unsigned(field("13").ok()?).ok()?), traded_million_won })
            })();
            let strength_centi = field("228").ok().and_then(|s| level_centi(s.trim().trim_start_matches(['+', '-'])));
            let same_time_ratio_centi = values.get("851").and_then(Value::as_str).and_then(|s| {
                let s = s.trim();
                if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                s.parse::<u64>().ok().filter(|&n| n > 0)
            });
            Ok(RealItem::Trade(RealTick { symbol: Symbol::Stock(code), hhmmss: hhmmss(field("20")?)?, price: stock_price(field("10")?)?, qty: Volume(qty), exchange, day, strength_centi, same_time_ratio_centi, side }))
        }
        "0J" => {
            let index = IndexCode::parse(item).map_err(|e| WireError(format!("{e}: {item:?}")))?;
            let change_centi = field("11").ok().and_then(signed_level_centi);
            Ok(RealItem::Index { index, hhmmss: hhmmss(field("20")?)?, price: index_level(field("10")?)?, cumulative: unsigned(field("13")?)?, change_centi })
        }
        "0H" => {
            let symbol = combined_stock("0H", item)?;
            let Some(price) = Price::from_centi(unsigned(field("10")?)?.checked_mul(100).ok_or_else(|| WireError(format!("0H {item}: 예상체결가가 너무 큽니다")))?) else {
                return Ok(RealItem::NoExpectedPrice);
            };
            let change_centi = signed(field("11")?)?.checked_mul(100).ok_or_else(|| WireError(format!("0H {item}: 전일대비가 너무 큽니다")))?;
            Ok(RealItem::Expected(ExpectedQuote { symbol, hhmmss: hhmmss(field("20")?)?, price, change_centi, expected_qty: Volume(unsigned(field("13")?)?) }))
        }
        "0D" => parse_book(item, values).map(|book| RealItem::Book(Box::new(book))),
        "0w" => parse_program(item, values).map(RealItem::Program),
        "0F" => parse_broker(item, values).map(RealItem::Broker),
        "0E" => parse_after_hours(item, values).map(RealItem::AfterHours),
        VI_REAL_TYPE => parse_vi(item, values),
        "00" | "04" => {
            let kind = if kind == "00" { AccountKind::OrderFill } else { AccountKind::Balance };
            let fill = (kind == AccountKind::OrderFill).then(|| parse_account_fill(values)).flatten();
            Ok(RealItem::Account(AccountEvent { kind, account: Secret::new(field("9201")?.trim().to_owned()), fill }))
        }
        other => Ok(RealItem::OtherType(other.to_owned())),
    }
}

fn parse_account_fill(values: &Value) -> Option<AccountFill> {
    let status = values.get("913").and_then(Value::as_str).map(str::trim);
    let positive_fid = |fid: u32| fid_or(values, fid, unsigned).ok().filter(|&qty| qty > 0);
    let quantity = positive_fid(915);
    let cumulative_quantity = positive_fid(911);
    if status != Some("체결") && quantity.is_none() {
        return None;
    }
    let order_no = values.get("9203").and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned);
    Some(AccountFill { order_no, quantity, cumulative_quantity })
}

fn combined_stock(kind: &str, item: &str) -> Result<Symbol, WireError> {
    let code = item.strip_suffix("_AL").ok_or_else(|| WireError(format!("{kind} 통합 시세(_AL)가 아닙니다: {item:?}")))?;
    StockCode::parse(code).map(Symbol::Stock).map_err(|e| WireError(format!("{e}: {item:?}")))
}

fn book_item(item: &str) -> Result<(Symbol, Venue), WireError> {
    let (code, venue) = match (item.strip_suffix("_AL"), item.strip_suffix("_NX")) {
        (Some(code), _) => (code, Venue::Combined),
        (_, Some(code)) => (code, Venue::Nxt),
        _ => (item, Venue::Krx),
    };
    StockCode::parse(code).map(|code| (Symbol::Stock(code), venue)).map_err(|e| WireError(format!("{e}: {item:?}")))
}

fn fid_or<T: Default>(values: &Value, fid: impl fmt::Display, read: fn(&str) -> Result<T, WireError>) -> Result<T, WireError> {
    let text = match values.get(fid.to_string()) {
        Some(Value::String(text)) => text.trim().to_owned(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    };
    if text.is_empty() { Ok(T::default()) } else { read(&text) }
}

fn required_time(values: &Value, fid: &str, kind: &str, item: &str) -> Result<TimeOfDay, WireError> {
    hhmmss(values.get(fid).and_then(Value::as_str).ok_or_else(|| WireError(format!("{kind} {item}: FID {fid}가 없습니다")))?)
}

fn won_or_absent(values: &Value, fid: u32) -> Result<Option<Price>, WireError> {
    Ok(Price::from_centi(fid_or(values, fid, unsigned)?.checked_mul(100).ok_or_else(|| WireError(format!("FID {fid}: 가격이 너무 큽니다")))?))
}

fn book_side(values: &Value, price_base: u32, qty_base: u32) -> Result<[Option<BookLevel>; BOOK_DEPTH], WireError> {
    let mut levels = [None; BOOK_DEPTH];
    for (depth, level) in levels.iter_mut().enumerate() {
        let depth = depth as u32 + 1;
        let qty = Volume(fid_or(values, qty_base + depth, unsigned)?);
        *level = won_or_absent(values, price_base + depth)?.map(|price| BookLevel { price, qty });
    }
    Ok(levels)
}

fn book_expected(values: &Value) -> Option<ExpectedTrade> {
    let read = |price_fid: u32, qty_fid: u32| -> Option<ExpectedTrade> {
        let price = won_or_absent(values, price_fid).ok()??;
        let qty = fid_or(values, qty_fid, unsigned).ok()?;
        Some(ExpectedTrade { price, qty: Volume(qty) })
    };
    read(291, 292).or_else(|| read(23, 24))
}

fn parse_book(item: &str, values: &Value) -> Result<BookSnapshot, WireError> {
    let expected = book_expected(values);
    let (symbol, venue) = book_item(item)?;
    Ok(BookSnapshot {
        symbol,
        venue,
        hhmmss: required_time(values, "21", "0D", item)?,
        asks: book_side(values, 40, 60)?,
        bids: book_side(values, 50, 70)?,
        total_ask_qty: Volume(fid_or(values, 121, unsigned)?),
        total_bid_qty: Volume(fid_or(values, 125, unsigned)?),
        expected,
    })
}

fn parse_after_hours(item: &str, values: &Value) -> Result<AfterHoursTotals, WireError> {
    Ok(AfterHoursTotals {
        symbol: combined_stock("0E", item)?,
        hhmmss: required_time(values, "21", "0E", item)?,
        total_ask_qty: Volume(fid_or(values, 131, unsigned)?),
        total_bid_qty: Volume(fid_or(values, 135, unsigned)?),
    })
}

pub const VI_REAL_TYPE: &str = "1h";
pub const VI_ITEM: &str = "";

fn vi_target(item: &str) -> Option<(StockCode, ViMarket)> {
    let trimmed = item.trim();
    let (raw, market) = match trimmed.strip_suffix("_NX") {
        Some(code) => (code, ViMarket::Nxt),
        None => (trimmed, ViMarket::Krx),
    };
    StockCode::parse(raw).ok().map(|code| (code, market))
}

fn parse_vi(item: &str, values: &Value) -> Result<RealItem, WireError> {
    let text = |fid: &str| values.get(fid).and_then(Value::as_str).map(str::trim).unwrap_or_default();
    let Some((code, market)) = vi_target(item) else {
        return Ok(RealItem::IgnoredVi);
    };
    let direction = match text("9069") {
        "1" => ViDirection::Up,
        "2" => ViDirection::Down,
        _ => return Ok(RealItem::IgnoredVi),
    };
    if !matches!(text("9068"), "1" | "2" | "3") {
        return Ok(RealItem::IgnoredVi);
    }
    Ok(RealItem::Vi(ViAlert {
        code,
        market,
        direction: Some(direction),
        trigger_price: won_or_absent(values, 1221)?,
        static_base: won_or_absent(values, 1236)?,
        triggered: required_time(values, "1223", VI_REAL_TYPE, item)?,
        released: vi_release_time(text("1224"))?,
    }))
}

pub fn vi_release_time(text: &str) -> Result<Option<TimeOfDay>, WireError> {
    match text.trim() {
        "" | "000000" => Ok(None),
        text => hhmmss(text).map(Some),
    }
}

fn parse_program(item: &str, values: &Value) -> Result<RealProgramTrade, WireError> {
    Ok(RealProgramTrade {
        symbol: combined_stock("0w", item)?,
        hhmmss: required_time(values, "20", "0w", item)?,
        price: won_or_absent(values, 10)?,
        sell_qty: Volume(fid_or(values, 202, unsigned)?),
        sell_amount_million_won: fid_or(values, 204, unsigned)?,
        buy_qty: Volume(fid_or(values, 206, unsigned)?),
        buy_amount_million_won: fid_or(values, 208, unsigned)?,
        net_buy_qty: fid_or(values, 210, signed)?,
        net_buy_qty_change: fid_or(values, 211, signed)?,
        net_buy_amount_million_won: fid_or(values, 212, signed)?,
        net_buy_amount_change_million_won: fid_or(values, 213, signed)?,
    })
}

pub fn parse_broker_side<'a>(
    get: &impl Fn(u32) -> Option<std::borrow::Cow<'a, str>>,
    code_base: u32,
    name_base: u32,
    qty_base: u32,
    change_base: u32,
) -> Result<Vec<BrokerEntry>, WireError> {
    let mut entries = Vec::new();
    for rank in 1..=5 {
        let code_raw = get(code_base + rank);
        let name_raw = get(name_base + rank);
        let member_code = code_raw.as_deref().map(str::trim).unwrap_or_default();
        let member_name = name_raw.as_deref().map(str::trim).unwrap_or_default();
        if member_code.is_empty() || member_name.is_empty() {
            continue;
        }
        let qty_raw = get(qty_base + rank);
        let change_raw = get(change_base + rank);
        let qty_text = qty_raw.as_deref().map(str::trim).unwrap_or_default();
        let change_text = change_raw.as_deref().map(str::trim).unwrap_or_default();
        let cumulative_qty = if qty_text.is_empty() { 0 } else { unsigned(qty_text)? };
        let change_qty = if change_text.is_empty() { 0 } else { signed(change_text)? };
        entries.push(BrokerEntry {
            member_code: member_code.to_owned(),
            member_name: member_name.to_owned(),
            cumulative_qty: Volume(cumulative_qty),
            change_qty,
        });
    }
    Ok(entries)
}

pub fn parse_broker_sides<'a>(
    get: impl Fn(u32) -> Option<std::borrow::Cow<'a, str>>,
) -> Result<(Vec<BrokerEntry>, Vec<BrokerEntry>), WireError> {
    let sells = parse_broker_side(&get, 145, 140, 160, 165)?;
    let buys = parse_broker_side(&get, 155, 150, 170, 175)?;
    Ok((sells, buys))
}

fn broker_side(values: &Value, code_base: u32, name_base: u32, qty_base: u32, change_base: u32) -> Result<Vec<BrokerEntry>, WireError> {
    let get = |fid: u32| match values.get(fid.to_string()) {
        Some(Value::String(text)) => Some(std::borrow::Cow::Borrowed(text.as_str())),
        Some(Value::Number(number)) => Some(std::borrow::Cow::Owned(number.to_string())),
        _ => None,
    };
    parse_broker_side(&get, code_base, name_base, qty_base, change_base)
}

fn parse_broker(item: &str, values: &Value) -> Result<BrokerSnapshot, WireError> {
    if !values.is_object() {
        return Err(WireError(format!("0F {item}: values가 객체가 아닙니다")));
    }
    let parse_opt_i64 = |fid: &str| {
        values.get(fid).and_then(|v| match v {
            Value::String(s) => s.trim().replace(',', "").parse::<i64>().ok(),
            Value::Number(n) => n.as_i64(),
            _ => None,
        })
    };
    Ok(BrokerSnapshot {
        symbol: combined_stock("0F", item)?,
        sells: broker_side(values, 145, 140, 160, 165)?,
        buys: broker_side(values, 155, 150, 170, 175)?,
        foreign_est_net_qty: parse_opt_i64("267"),
        foreign_est_net_change: parse_opt_i64("268"),
    })
}

pub fn hhmmss(s: &str) -> Result<TimeOfDay, WireError> {
    let s = s.trim();
    let bad = || WireError(format!("체결시각이 HHMMSS가 아닙니다: {s:?}"));
    if s.len() != 6 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad());
    }
    let n = |r: std::ops::Range<usize>| s[r].parse::<u32>().expect("ASCII 숫자");
    TimeOfDay::hms(n(0..2), n(2..4), n(4..6)).ok_or_else(bad)
}

/// 0J 지수는 소수 2자리 문자열이고 앞에 등락 부호가 붙는다(kiwoom.md 11.5). REST 지수(100배 정수)와 다르다.
pub fn index_level(s: &str) -> Result<Price, WireError> {
    level_centi(s.trim().trim_start_matches(['+', '-']))
        .and_then(Price::from_centi)
        .ok_or_else(|| WireError(format!("지수가 소수 2자리 이하의 양수가 아닙니다: {s:?}")))
}

pub fn signed_level_centi(s: &str) -> Option<i64> {
    let s = s.trim();
    let (negative, abs) = match s.strip_prefix('-') {
        Some(abs) => (true, abs),
        None => (false, s.strip_prefix('+').unwrap_or(s)),
    };
    let centi = i64::try_from(level_centi(abs)?).ok()?;
    Some(if negative { -centi } else { centi })
}

pub fn level_centi(abs: &str) -> Option<u64> {
    let (int, frac) = abs.split_once('.').unwrap_or((abs, ""));
    let digits = |x: &str| x.bytes().all(|b| b.is_ascii_digit());
    if int.is_empty() || frac.len() > 2 || !digits(int) || !digits(frac) {
        return None;
    }
    let int: u64 = int.parse().ok()?;
    let frac: u64 = format!("{frac:0<2}").parse().expect("두 자리 숫자");
    int.checked_mul(100)?.checked_add(frac)
}

/// REG·REMOVE의 `item`. 주식은 `_AL` 하나만 받고, 거래소 호가(ADR 0032)만 자기 거래소 코드를 쓴다(ADR 0007).
fn real_item_code(kind: RealType, symbol: Symbol) -> String {
    match symbol {
        Symbol::Stock(code) => kiwoom_stock_code(code, kind.item_venue()),
        Symbol::Index(index) => index.as_str().to_owned(),
    }
}

fn real_entry(kind: RealType, symbols: impl Iterator<Item = Symbol>) -> Value {
    json!({"item": symbols.map(|symbol| real_item_code(kind, symbol)).collect::<Vec<_>>(), "type": [kind.as_wire()]})
}

pub fn reg_message(registrations: &Registrations) -> String {
    let mut by_kind: BTreeMap<RealType, Vec<Symbol>> = BTreeMap::new();
    for &(kind, symbol) in registrations {
        by_kind.entry(kind).or_default().push(symbol);
    }
    let data: Vec<Value> = by_kind.into_iter().map(|(kind, symbols)| real_entry(kind, symbols.into_iter())).collect();
    json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": data}).to_string()
}

/// 0B와 0J를 한 REMOVE에 섞으면 105112로 실패한다(kiwoom.md §8). 그래서 종류 하나만 받는다.
pub fn remove_message(kind: RealType, symbols: &BTreeSet<Symbol>) -> String {
    json!({"trnm": "REMOVE", "grp_no": "1", "data": [real_entry(kind, symbols.iter().copied())]}).to_string()
}

pub fn vi_reg_message() -> String {
    json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [{"item": [""], "type": [VI_REAL_TYPE]}]}).to_string()
}

fn at_ms(received_at: KstTime, hhmmss: TimeOfDay) -> i64 {
    KstTime::from_kst_civil(received_at.kst_date(), hhmmss).unix().saturating_mul(1000)
}

fn won(price: Price) -> u32 {
    u32::try_from(price.centi() / 100).unwrap_or(u32::MAX)
}

fn shares(volume: Volume) -> u32 {
    u32::try_from(volume.0).unwrap_or(u32::MAX)
}

fn symbol_code(symbol: Symbol) -> Option<SymbolCode> {
    SymbolCode::parse(&symbol.as_wire()).ok()
}

fn feed_levels(levels: &[Option<BookLevel>]) -> Vec<FeedBookLevel> {
    levels.iter().flatten().map(|level| FeedBookLevel { price: won(level.price), quantity: level.qty.0 }).collect()
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn broker_rows(entries: &[BrokerEntry]) -> Vec<BrokerRow> {
    entries
        .iter()
        .take(MAX_BROKER_ROWS)
        .map(|entry| BrokerRow {
            code: entry.member_code.chars().filter(char::is_ascii).take(MAX_BROKER_CODE_BYTES).collect(),
            name: truncate_utf8(&entry.member_name, MAX_BROKER_NAME_BYTES),
            cumulative_qty: entry.cumulative_qty.0,
            change_qty: entry.change_qty,
        })
        .collect()
}

fn trade_data(tick: &RealTick, received_at: KstTime) -> Option<MarketData> {
    let Symbol::Stock(_) = tick.symbol else { return None };
    let side = match tick.side {
        Some(TradeSide::Buy) => FeedTradeSide::Buy,
        Some(TradeSide::Sell) => FeedTradeSide::Sell,
        None => FeedTradeSide::Unknown,
    };
    let print_venue = match tick.exchange {
        Some(Exchange::Krx) => PrintVenue::Krx,
        Some(Exchange::Nxt) => PrintVenue::Nxt,
        None => PrintVenue::Unknown,
    };
    let print = TradePrint { at_ms: at_ms(received_at, tick.hhmmss), price: won(tick.price), quantity: shares(tick.qty), side, venue: print_venue };
    Some(MarketData::Trades { symbol: symbol_code(tick.symbol)?, venue: FeedVenue::Combined, prints: vec![print] })
}

fn index_data(index: IndexCode, hhmmss: TimeOfDay, price: Price, cumulative: u64, change_centi: Option<i64>, received_at: KstTime) -> Option<MarketData> {
    let state = IndexState {
        at_ms: at_ms(received_at, hhmmss),
        level_centi: u32::try_from(price.centi()).unwrap_or(u32::MAX),
        change_centi: change_centi.map(|change| i32::try_from(change).unwrap_or(if change < 0 { i32::MIN } else { i32::MAX })),
        cumulative_volume: cumulative,
    };
    Some(MarketData::Index { symbol: symbol_code(Symbol::Index(index))?, state })
}

fn vi_data(alert: &ViAlert, received_at: KstTime) -> MarketData {
    let row = ViRow {
        code: alert.code.as_str().to_owned(),
        market: match alert.market {
            ViMarket::Krx => FeedViMarket::Krx,
            ViMarket::Nxt => FeedViMarket::Nxt,
        },
        active: alert.released.is_none(),
        direction: alert.direction.map(|direction| match direction {
            ViDirection::Up => FeedViDirection::Up,
            ViDirection::Down => FeedViDirection::Down,
        }),
        trigger_price: alert.trigger_price.map(won),
        base: alert.static_base.map(won),
        triggered_at_ms: Some(at_ms(received_at, alert.triggered)),
        released_at_ms: alert.released.map(|released| at_ms(received_at, released)),
    };
    MarketData::Vi { reset: false, rows: vec![row] }
}

fn book_data(book: &BookSnapshot, received_at: KstTime) -> Option<MarketData> {
    if book.venue != Venue::Combined {
        return None;
    }
    let state = BookState {
        at_ms: at_ms(received_at, book.hhmmss),
        asks: feed_levels(&book.asks),
        bids: feed_levels(&book.bids),
        total_ask_quantity: book.total_ask_qty.0,
        total_bid_quantity: book.total_bid_qty.0,
        expected: book.expected.map(|expected| ExpectedFill { price: won(expected.price), quantity: expected.qty.0 }),
    };
    Some(MarketData::Book { symbol: symbol_code(book.symbol)?, venue: FeedVenue::Combined, state })
}

fn program_data(trade: &RealProgramTrade, received_at: KstTime) -> Option<MarketData> {
    let Symbol::Stock(_) = trade.symbol else { return None };
    let row = ProgramRow {
        at_ms: at_ms(received_at, trade.hhmmss),
        price: trade.price.map(won),
        sell_qty: trade.sell_qty.0,
        sell_amount_mw: trade.sell_amount_million_won,
        buy_qty: trade.buy_qty.0,
        buy_amount_mw: trade.buy_amount_million_won,
        net_qty: trade.net_buy_qty,
        net_qty_change: trade.net_buy_qty_change,
        net_amount_mw: trade.net_buy_amount_million_won,
        net_amount_change_mw: trade.net_buy_amount_change_million_won,
    };
    Some(MarketData::Program { symbol: symbol_code(trade.symbol)?, rows: vec![row] })
}

fn brokers_data(snapshot: &BrokerSnapshot, received_at: KstTime) -> Option<MarketData> {
    let Symbol::Stock(_) = snapshot.symbol else { return None };
    let state = BrokersState {
        at_ms: received_at.unix().saturating_mul(1000),
        sells: broker_rows(&snapshot.sells),
        buys: broker_rows(&snapshot.buys),
        foreign_net: snapshot.foreign_est_net_qty,
        foreign_change: snapshot.foreign_est_net_change,
    };
    Some(MarketData::Brokers { symbol: symbol_code(snapshot.symbol)?, state })
}

pub fn to_market_data(item: &RealItem, received_at: KstTime) -> Vec<MarketData> {
    let data = match item {
        RealItem::Trade(tick) => trade_data(tick, received_at),
        RealItem::Book(book) => book_data(book, received_at),
        RealItem::Program(row) => program_data(row, received_at),
        RealItem::Broker(snapshot) => brokers_data(snapshot, received_at),
        RealItem::Index { index, hhmmss, price, cumulative, change_centi } => index_data(*index, *hhmmss, *price, *cumulative, *change_centi, received_at),
        RealItem::Vi(alert) => Some(vi_data(alert, received_at)),
        _ => None,
    };
    data.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use domain::KstDate;

    use super::*;

    fn trade_values(time: &str, price: i64, qty: i64, cumulative: i64, exchange: &str) -> Value {
        json!({"20": time, "10": price.to_string(), "15": qty.to_string(), "13": cumulative.to_string(), "9081": exchange, "11": "0"})
    }

    fn vi_frame(item: &str, overrides: &[(&str, &str)]) -> Value {
        let mut values = json!({"9001": "005930", "9068": "1", "9069": "1", "9075": "1", "1221": "881000", "1223": "093000", "1224": "000000", "1236": "800000", "1237": "0"});
        for (fid, value) in overrides {
            values[*fid] = json!(value);
        }
        json!({"type": "1h", "item": item, "values": values})
    }

    #[test]
    fn a_1h_frame_becomes_a_vi_event_and_other_codes_are_ignored() {
        let frame = json!({"trnm": "REAL", "data": [
            vi_frame("005930", &[]),
            vi_frame("005930_AL", &[]),
            vi_frame("005930_NX", &[]),
            vi_frame("005930", &[("9068", "4"), ("1236", "0"), ("1237", "0")]),
            vi_frame("005930", &[("9069", "9")]),
            vi_frame("005930", &[("9068", "")]),
            vi_frame("", &[]),
            vi_frame("005930", &[("9068", "2"), ("9069", "2"), ("1236", "0"), ("1224", "093214")]),
        ]});
        let WsFrame::Real(items) = parse_ws_frame(&frame.to_string()).unwrap() else { panic!("REAL이 아니다") };
        let alert = ViAlert {
            code: StockCode::parse("005930").unwrap(),
            market: ViMarket::Krx,
            direction: Some(ViDirection::Up),
            trigger_price: Price::from_centi(88_100_000),
            static_base: Price::from_centi(80_000_000),
            triggered: TimeOfDay::hms(9, 30, 0).unwrap(),
            released: None,
        };
        let nxt = ViAlert { market: ViMarket::Nxt, ..alert };
        let released = ViAlert { direction: Some(ViDirection::Down), static_base: None, released: TimeOfDay::hms(9, 32, 14), ..alert };
        let ignored = || Ok(RealItem::IgnoredVi);
        assert_eq!(items, [Ok(RealItem::Vi(alert)), ignored(), Ok(RealItem::Vi(nxt)), ignored(), ignored(), ignored(), ignored(), Ok(RealItem::Vi(released))]);
    }

    fn index_values(time: &str, centi: i64, cumulative: i64) -> Value {
        let sign = if centi < 0 { "-" } else { "+" };
        let magnitude = centi.unsigned_abs();
        json!({"20": time, "10": format!("{sign}{}.{:02}", magnitude / 100, magnitude % 100), "13": cumulative.to_string()})
    }

    #[test]
    fn real_0b_reads_values_padded_with_spaces() {
        let mut v = trade_values("093001", 71_200, 15, 100, "KRX");
        v["10"] = " 172500".into();
        v["11"] = " +8100".into();
        v["20"] = " 093001".into();
        v["9081"] = " KRX".into();
        match one("0B", "005930_AL", v) {
            Ok(RealItem::Trade(tick)) => assert_eq!((tick.price.centi(), tick.day.map(|d| d.change_centi), tick.exchange), (17_250_000, Some(810_000), Some(Exchange::Krx))),
            other => panic!("{other:?}"),
        }
    }

    fn ack(text: &str) -> Result<(), WsRejection> {
        match parse_ws_frame(text).unwrap() {
            WsFrame::Ack { result, .. } => result,
            other => panic!("{other:?}"),
        }
    }

    fn category(text: &str) -> crate::error::Category {
        ack(text).unwrap_err().category
    }

    #[test]
    fn ws_ack_return_code_is_an_int_or_a_numeric_string_and_nothing_else() {
        use crate::error::Category::*;
        assert_eq!(parse_ws_frame(r#"{"trnm":"LOGIN","return_code":0,"return_msg":"","sor_yn":"Y"}"#).unwrap(), WsFrame::Ack { control: WsControl::Login, result: Ok(()) });
        assert_eq!(ack(r#"{"trnm":"REG","return_code":"0","return_msg":""}"#), Ok(()));
        assert_eq!(ack(r#"{"trnm":"REMOVE","return_code":"0000"}"#), Ok(()));
        assert_eq!(category(r#"{"trnm":"REMOVE","return_code":105112,"return_msg":"실시간 항목 해지에 실패했습니다 (ERROR=서비스를 처리하는 중에 오류가 발생했습니다)"}"#), ControlRejected);
        assert_eq!(category(r#"{"trnm":"REG","return_code":"105118","return_msg":"등록 종목이 그룹번호에 등록할 수 있는 허용 개수(200)를 초과했습니다"}"#), RealtimeCapacity);
        assert_eq!(category(r#"{"trnm":"REG","return_code":105115}"#), RealtimeCapacity);
        for missing in [r#"{"trnm":"LOGIN"}"#, r#"{"trnm":"LOGIN","return_code":null}"#, r#"{"trnm":"LOGIN","return_code":""}"#, r#"{"trnm":"LOGIN","return_code":"ok"}"#, r#"{"trnm":"LOGIN","return_code":true}"#, r#"{"trnm":"LOGIN","return_code":0,"return_msg":5}"#] {
            assert_eq!(category(missing), Protocol, "{missing}: 성공이 아니다");
        }
        assert_eq!(category(r#"{"trnm":"LOGIN","return_code":-1}"#), Unknown);
    }

    #[test]
    fn ws_login_token_invalid_is_read_from_the_message() {
        use crate::error::Category::*;
        let code_eq = ack(r#"{"trnm":"LOGIN","return_code":3,"return_msg":"인증에 실패했습니다 (CODE=8005, Token이 유효하지 않습니다)"}"#).unwrap_err();
        assert_eq!((code_eq.category, code_eq.return_code, code_eq.detail), (TokenInvalid, Some(3), Some(8005)));
        assert_eq!(category(r#"{"trnm":"LOGIN","return_code":"3","return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}"#), TokenInvalid);
        assert_eq!(category(r#"{"trnm":"LOGIN","return_code":3,"return_msg":"(CODE=8103)"}"#), AuthBlocked);
        assert_eq!(category(r#"{"trnm":"LOGIN","return_code":3,"return_msg":"(CODE=80051)"}"#), Unknown, "네 자리가 아니면 상세가 아니다");
    }

    #[test]
    fn ws_frames_other_than_acks() {
        assert_eq!(parse_ws_frame(r#"{"trnm":"PING"}"#).unwrap(), WsFrame::Ping);
        assert_eq!(parse_ws_frame(r#"{"trnm":"SYSTEM","code":"x"}"#).unwrap(), WsFrame::Other("SYSTEM".into()));
        for bad in ["", "[]", "PING", r#"{"return_code":0}"#, r#"{"trnm":"REAL"}"#] {
            assert!(parse_ws_frame(bad).is_err(), "{bad:?}");
        }
    }

    fn real(kind: &str, item: &str, values: Value) -> Vec<Result<RealItem, WireError>> {
        let text = json!({"trnm": "REAL", "data": [{"type": kind, "name": "", "item": item, "values": values}]}).to_string();
        match parse_ws_frame(&text).unwrap() {
            WsFrame::Real(items) => items,
            other => panic!("{other:?}"),
        }
    }

    fn one(kind: &str, item: &str, values: Value) -> Result<RealItem, WireError> {
        real(kind, item, values).remove(0)
    }

    #[test]
    fn real_0b_is_a_combined_trade_with_abs_price_and_qty() {
        let code = StockCode::parse("005930").unwrap();
        let day = Some(DayTotals { change_centi: 0, cumulative: Volume(100), traded_million_won: None });
        let tick = |exchange| RealTick { symbol: Symbol::Stock(code), hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(), price: Price::from_centi(7_120_000).unwrap(), qty: Volume(15), exchange, day, strength_centi: None, same_time_ratio_centi: None, side: None };
        let sell = |exchange| RealTick { side: Some(TradeSide::Sell), ..tick(exchange) };
        assert_eq!(one("0B", "005930_AL", trade_values("093001", -71_200, -15, 100, "NXT")), Ok(RealItem::Trade(sell(Some(Exchange::Nxt)))));
        let mut buy = trade_values("093001", 71_200, 15, 100, "KRX");
        buy["15"] = "+15".into();
        assert_eq!(one("0B", "005930_AL", buy), Ok(RealItem::Trade(RealTick { side: Some(TradeSide::Buy), ..tick(Some(Exchange::Krx)) })));
        assert_eq!(one("0B", "005930_AL", trade_values("093001", 71_200, 15, 100, "KRX")), Ok(RealItem::Trade(tick(Some(Exchange::Krx)))));
        assert_eq!(one("0B", "005930_AL", trade_values("093001", 71_200, 15, 100, "1")), Ok(RealItem::Trade(tick(None))));
        assert_eq!(one("0B", "005930_AL", trade_values("093001", 71_200, 0, 100, "KRX")), Ok(RealItem::AuctionOnly));
    }

    #[test]
    fn real_0b_day_totals_are_the_signed_change_and_the_cumulative_volume() {
        let day = |values: Value| match one("0B", "005930_AL", values) {
            Ok(RealItem::Trade(tick)) => tick.day,
            other => panic!("{other:?}"),
        };
        let mut v = trade_values("093001", -193_400, 15, 56_147_847, "KRX");
        v["11"] = "-8100".into();
        assert_eq!(day(v.clone()), Some(DayTotals { change_centi: -810_000, cumulative: Volume(56_147_847), traded_million_won: None }));
        let mut with_value = v.clone();
        with_value["14"] = "123456".into();
        assert_eq!(day(with_value), Some(DayTotals { change_centi: -810_000, cumulative: Volume(56_147_847), traded_million_won: Some(123_456) }));
        for (fid, bad) in [("11", "x"), ("13", "")] {
            let mut broken = v.clone();
            broken[fid] = bad.into();
            assert_eq!(day(broken), None, "{fid}={bad:?}: 체결은 그대로 받고 그날 값만 없다");
        }
        v.as_object_mut().unwrap().remove("11");
        assert_eq!(day(v), None);
    }

    #[test]
    fn real_0b_that_cannot_be_read_is_an_error() {
        let ok = trade_values("093001", 71_200, 15, 100, "KRX");
        assert!(one("0B", "005930", ok.clone()).is_err(), "_AL만 등록한다");
        assert!(one("0B", "00593_AL", ok.clone()).is_err());
        for (fid, bad) in [("20", "093060"), ("20", "9301"), ("10", "0"), ("10", "x"), ("15", "")] {
            let mut v = ok.clone();
            v[fid] = bad.into();
            assert!(one("0B", "005930_AL", v).is_err(), "{fid}={bad:?}");
        }
        let mut no_time = ok.clone();
        no_time.as_object_mut().unwrap().remove("20");
        assert!(one("0B", "005930_AL", no_time).is_err());
    }

    #[test]
    fn real_0j_level_is_a_signed_decimal_and_volume_is_cumulative() {
        let index = IndexCode::KOSPI;
        let at = TimeOfDay::hms(10, 56, 2).unwrap();
        assert_eq!(one("0J", "001", index_values("105602", -505_969, 28_264)), Ok(RealItem::Index { index, hhmmss: at, price: Price::from_centi(505_969).unwrap(), cumulative: 28_264, change_centi: None }));
        let change = |s: &str| match one("0J", "150", json!({"20": "105602", "10": "-1327.93", "11": s, "13": "28264"})) {
            Ok(RealItem::Index { change_centi, .. }) => change_centi,
            other => panic!("{other:?}"),
        };
        assert_eq!((change("-43.69"), change("+0.5"), change("0.00"), change("x")), (Some(-4_369), Some(50), Some(0), None));
        let level = |s: &str| one("0J", "001", json!({"20": "105602", "10": s, "13": "1"})).map(|i| match i {
            RealItem::Index { price, .. } => price.centi(),
            other => panic!("{other:?}"),
        });
        assert_eq!(level("-1327.93"), Ok(132_793));
        assert_eq!(level("+1327.9"), Ok(132_790));
        assert_eq!(level("1327"), Ok(132_700));
        for bad in ["1327.931", "0.00", ".5", "+", "1,327.93", "13a7.93"] {
            assert!(level(bad).is_err(), "{bad:?}");
        }
        assert!(one("0J", "001_AL", index_values("105602", 1, 1)).is_err());
    }

    #[test]
    fn real_frames_keep_each_item_separately() {
        let text = json!({"trnm": "REAL", "data": [
            {"type": "0B", "item": "005930_AL", "values": trade_values("093001", 71_200, 15, 100, "KRX")},
            {"type": "0B", "item": "005930_AL", "values": {"20": "x"}},
            {"type": "0g", "item": "005930_AL", "values": {}},
        ]}).to_string();
        let WsFrame::Real(items) = parse_ws_frame(&text).unwrap() else { panic!() };
        assert!(matches!(items.as_slice(), [Ok(RealItem::Trade(_)), Err(_), Ok(RealItem::OtherType(k))] if k == "0g"));
    }

    #[test]
    fn reg_and_remove_messages() {
        let stock = Symbol::Stock(StockCode::parse("005930").unwrap());
        let both: Registrations = [(RealType::Trade, stock), (RealType::Index, Symbol::Index(IndexCode::KOSPI))].into();
        let v: Value = serde_json::from_str(&reg_message(&both)).unwrap();
        assert_eq!(v, json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [{"item": ["005930_AL"], "type": ["0B"]}, {"item": ["001"], "type": ["0J"]}]}));
        let v: Value = serde_json::from_str(&reg_message(&[(RealType::Index, Symbol::Index(IndexCode::KOSDAQ))].into())).unwrap();
        assert_eq!(v["data"], json!([{"item": ["101"], "type": ["0J"]}]), "빈 원소는 넣지 않는다");
        let v: Value = serde_json::from_str(&reg_message(&[(RealType::Book, stock), (RealType::Program, stock), (RealType::Broker, stock)].into())).unwrap();
        assert_eq!(v["data"], json!([{"item": ["005930_AL"], "type": ["0D"]}, {"item": ["005930_AL"], "type": ["0w"]}, {"item": ["005930_AL"], "type": ["0F"]}]));
        let v: Value = serde_json::from_str(&reg_message(&[(RealType::Book, stock), (RealType::AfterHours, stock)].into())).unwrap();
        assert!(v["data"].as_array().unwrap().contains(&json!({"item": ["005930_AL"], "type": ["0E"]})));
        assert_eq!(RealType::AfterHours.as_wire(), "0E");
        let v: Value = serde_json::from_str(&remove_message(RealType::Trade, &[stock].into())).unwrap();
        assert_eq!(v, json!({"trnm": "REMOVE", "grp_no": "1", "data": [{"item": ["005930_AL"], "type": ["0B"]}]}));
    }

    fn book_values() -> Value {
        let mut values = json!({"21": "093001", "23": "71150", "24": "300", "121": "5100", "125": "4200"});
        for depth in 1..=10_i64 {
            values[(40 + depth).to_string()] = json!(format!("+{}", 71_000 + depth * 100));
            values[(50 + depth).to_string()] = json!(format!("-{}", 71_000 - (depth - 1) * 100));
            values[(60 + depth).to_string()] = json!((100 * depth).to_string());
            values[(70 + depth).to_string()] = json!((10 * depth).to_string());
        }
        values
    }

    fn book(result: Result<RealItem, WireError>) -> BookSnapshot {
        match result {
            Ok(RealItem::Book(book)) => *book,
            other => panic!("호가가 아니다: {other:?}"),
        }
    }

    fn after_hours(result: Result<RealItem, WireError>) -> AfterHoursTotals {
        match result {
            Ok(RealItem::AfterHours(totals)) => totals,
            other => panic!("시간외 호가가 아니다: {other:?}"),
        }
    }

    #[test]
    fn parses_0e_into_after_hours_totals() {
        let totals = after_hours(one("0E", "005930_AL", json!({"21": "083512", "131": "13770", "132": "+500", "135": "0", "136": "0"})));
        assert_eq!(totals, AfterHoursTotals { symbol: Symbol::Stock(StockCode::parse("005930").unwrap()), hhmmss: TimeOfDay::hms(8, 35, 12).unwrap(), total_ask_qty: Volume(13_770), total_bid_qty: Volume(0) });
        let blank = after_hours(one("0E", "005930_AL", json!({"21": "083512", "131": "13770", "135": ""})));
        assert_eq!((blank.total_ask_qty, blank.total_bid_qty), (Volume(13_770), Volume(0)));
        assert!(one("0E", "005930_AL", json!({"131": "1", "135": "1"})).is_err(), "호가시간이 없다");
        assert!(one("0E", "005930_AL", json!({"21": "8:35", "131": "1", "135": "1"})).is_err(), "호가시간을 읽을 수 없다");
        assert!(one("0E", "005930", json!({"21": "083512", "131": "1", "135": "1"})).is_err(), "_AL이 아니다");
    }

    #[test]
    fn the_book_item_code_says_which_venue_it_is() {
        let samsung = Symbol::Stock(StockCode::parse("005930").unwrap());
        let venue_of = |item: &str| {
            let book = book(one("0D", item, book_values()));
            (book.symbol, book.venue)
        };
        assert_eq!(venue_of("005930_AL"), (samsung, Venue::Combined));
        assert_eq!(venue_of("005930"), (samsung, Venue::Krx));
        assert_eq!(venue_of("005930_NX"), (samsung, Venue::Nxt));
        assert!(one("0E", "005930_NX", json!({"21": "083512", "131": "1", "135": "1"})).is_err(), "0E는 통합 코드만 받는다");
    }

    #[test]
    fn venue_books_register_and_remove_their_own_item_code() {
        let stock = Symbol::Stock(StockCode::parse("005930").unwrap());
        let registrations: Registrations = [(RealType::Trade, stock), (RealType::BookKrx, stock), (RealType::BookNxt, stock), (RealType::AfterHours, stock)].into();
        let v: Value = serde_json::from_str(&reg_message(&registrations)).unwrap();
        assert_eq!(v["data"], json!([
            {"item": ["005930_AL"], "type": ["0B"]},
            {"item": ["005930_AL"], "type": ["0E"]},
            {"item": ["005930"], "type": ["0D"]},
            {"item": ["005930_NX"], "type": ["0D"]},
        ]));
        let v: Value = serde_json::from_str(&remove_message(RealType::BookNxt, &[stock].into())).unwrap();
        assert_eq!(v["data"], json!([{"item": ["005930_NX"], "type": ["0D"]}]));
        assert!(RealType::BookKrx.has_own_code() && RealType::BookNxt.has_own_code() && !RealType::Book.has_own_code());
        assert_eq!((RealType::BookKrx.companion(), RealType::Trade.companion()), (Some(RealType::AfterHours), None));
    }

    #[test]
    fn parses_book_frame_into_ten_levels() {
        let book = book(one("0D", "005930_AL", book_values()));
        let level = |won: u64, qty: u64| Some(BookLevel { price: Price::from_centi(won * 100).unwrap(), qty: Volume(qty) });
        assert_eq!((book.symbol, book.hhmmss), (Symbol::Stock(StockCode::parse("005930").unwrap()), TimeOfDay::hms(9, 30, 1).unwrap()));
        assert_eq!((book.asks[0], book.asks[9]), (level(71_100, 100), level(72_000, 1_000)));
        assert_eq!((book.bids[0], book.bids[9]), (level(71_000, 10), level(70_100, 100)));
        assert_eq!((book.total_ask_qty, book.total_bid_qty), (Volume(5_100), Volume(4_200)));
        assert_eq!(book.expected, Some(ExpectedTrade { price: Price::from_centi(7_115_000).unwrap(), qty: Volume(300) }));
    }

    #[test]
    fn a_crossed_book_is_read_as_it_comes() {
        let mut values = book_values();
        values["41"] = json!("+70900");
        values["51"] = json!("-71000");
        let book = book(one("0D", "005930_AL", values));
        assert!(book.bids[0].unwrap().price > book.asks[0].unwrap().price);
    }

    #[test]
    fn book_levels_without_a_price_are_absent_and_expected_values_may_be_zero() {
        let mut values = book_values();
        values["59"] = json!("0");
        values["60"] = json!("");
        values["23"] = json!("0");
        values["24"] = json!("0");
        let book = book(one("0D", "005930_AL", values));
        assert!(book.bids[8].is_none() && book.bids[9].is_none());
        assert!(book.bids[7].is_some() && book.asks.iter().all(Option::is_some));
        assert_eq!(book.expected, None);
    }

    #[test]
    fn a_book_frame_needs_a_time_a_stock_code_and_readable_numbers() {
        let mut no_time = book_values();
        no_time.as_object_mut().unwrap().remove("21");
        assert!(one("0D", "005930_AL", no_time).is_err());
        assert!(one("0D", "5930", book_values()).is_err());
        assert!(one("0D", "005930_XX", book_values()).is_err());
        let mut garbage = book_values();
        garbage["61"] = json!("x");
        assert!(one("0D", "005930_AL", garbage).is_err());
    }

    #[test]
    fn parses_program_frame() {
        let values = json!({"20": "093002", "10": "+71200", "202": "100", "204": "7", "206": "300", "208": "21", "210": "200", "211": "-5", "212": "14", "213": "-1"});
        let Ok(RealItem::Program(row)) = one("0w", "005930_AL", values) else { panic!() };
        assert_eq!(row, RealProgramTrade {
            symbol: Symbol::Stock(StockCode::parse("005930").unwrap()),
            hhmmss: TimeOfDay::hms(9, 30, 2).unwrap(),
            price: Price::from_centi(7_120_000),
            sell_qty: Volume(100),
            sell_amount_million_won: 7,
            buy_qty: Volume(300),
            buy_amount_million_won: 21,
            net_buy_qty: 200,
            net_buy_qty_change: -5,
            net_buy_amount_million_won: 14,
            net_buy_amount_change_million_won: -1,
        });
        assert!(one("0w", "005930_AL", json!({"10": "71200"})).is_err(), "시각이 없다");
    }

    #[test]
    fn parses_broker_frame_with_member_names() {
        let values = json!({
            "141": "미래에셋", "142": "키움", "146": "001", "147": "002", "161": "5000", "162": "4000", "166": "-30", "167": "+12",
            "151": "삼성", "156": "003", "171": "3000", "176": "9",
            "143": "이름만", "148": "",
        });
        let Ok(RealItem::Broker(snapshot)) = one("0F", "005930_AL", values) else { panic!() };
        let entry = |code: &str, name: &str, cumulative: u64, change: i64| BrokerEntry { member_code: code.into(), member_name: name.into(), cumulative_qty: Volume(cumulative), change_qty: change };
        assert_eq!(snapshot.sells, [entry("001", "미래에셋", 5_000, -30), entry("002", "키움", 4_000, 12)]);
        assert_eq!(snapshot.buys, [entry("003", "삼성", 3_000, 9)]);
        let Ok(RealItem::Broker(empty)) = one("0F", "005930_AL", json!({})) else { panic!() };
        assert!(empty.sells.is_empty() && empty.buys.is_empty());
    }

    #[test]
    fn a_book_frame_with_an_unreadable_expected_quantity_keeps_its_levels() {
        let mut values = book_values();
        values["24"] = json!("x");
        let book = book(one("0D", "005930_AL", values));
        assert_eq!(book.expected, None);
        assert!(book.asks.iter().all(Option::is_some));
    }

    #[test]
    fn a_book_price_sent_as_a_json_number_is_read_not_dropped() {
        let mut values = book_values();
        values["41"] = json!(71_100);
        let book = book(one("0D", "005930_AL", values));
        assert_eq!(book.asks[0].unwrap().price, Price::from_centi(7_110_000).unwrap());
    }

    #[test]
    fn a_book_frame_prefers_fid_291_and_292_over_23_and_24_when_present() {
        let mut values = book_values();
        values["291"] = json!("+71300");
        values["292"] = json!("450");
        let preferred = book(one("0D", "005930_NX", values));
        assert_eq!(preferred.expected, Some(ExpectedTrade { price: Price::from_centi(7_130_000).unwrap(), qty: Volume(450) }));
        let mut zero_291 = book_values();
        zero_291["291"] = json!(" 0");
        zero_291["292"] = json!("0");
        let fallback = book(one("0D", "005930_NX", zero_291));
        assert_eq!(fallback.expected, Some(ExpectedTrade { price: Price::from_centi(7_115_000).unwrap(), qty: Volume(300) }));
    }

    #[test]
    fn a_broker_frame_whose_values_are_not_an_object_is_rejected() {
        assert!(one("0F", "005930_AL", Value::Null).is_err());
        assert!(one("0F", "005930_AL", json!("x")).is_err());
    }

    fn at(date: &str, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::parse_yyyymmdd(date).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
    }

    #[test]
    fn a_trade_becomes_one_combined_print_with_the_exchange_kept_on_the_print() {
        let received = at("20261204", 9, 30, 2);
        let item = one("0B", "005930_AL", trade_values("093001", -71_200, -15, 100, "NXT")).unwrap();
        let data = to_market_data(&item, received);
        let [MarketData::Trades { symbol, venue, prints }] = data.as_slice() else { panic!("{data:?}") };
        assert_eq!((symbol.as_str(), *venue), ("005930", FeedVenue::Combined));
        assert_eq!(prints, &[TradePrint { at_ms: at("20261204", 9, 30, 1).unix() * 1000, price: 71_200, quantity: 15, side: FeedTradeSide::Sell, venue: PrintVenue::Nxt }]);
    }

    #[test]
    fn a_book_keeps_ten_levels_in_won_and_a_venue_book_is_left_out() {
        let received = at("20261204", 9, 30, 2);
        let item = one("0D", "005930_AL", book_values()).unwrap();
        let data = to_market_data(&item, received);
        let [MarketData::Book { venue: FeedVenue::Combined, state, .. }] = data.as_slice() else { panic!("{data:?}") };
        assert_eq!((state.asks.len(), state.bids.len()), (10, 10));
        assert_eq!(state.asks[0], FeedBookLevel { price: 71_100, quantity: 100 });
        assert_eq!(state.expected, Some(ExpectedFill { price: 71_150, quantity: 300 }));
        assert!(to_market_data(&one("0D", "005930", book_values()).unwrap(), received).is_empty());
        assert!(to_market_data(&one("0D", "005930_NX", book_values()).unwrap(), received).is_empty());
    }

    #[test]
    fn program_and_brokers_are_stock_rows_and_other_items_make_nothing() {
        let received = at("20261204", 9, 30, 2);
        let program = one("0w", "005930_AL", json!({"20": "093002", "10": "+71200", "202": "100", "204": "7", "206": "300", "208": "21", "210": "200", "211": "-5", "212": "14", "213": "-1"})).unwrap();
        let data = to_market_data(&program, received);
        let [MarketData::Program { rows, .. }] = data.as_slice() else { panic!() };
        assert_eq!((rows[0].price, rows[0].net_qty, rows[0].net_qty_change), (Some(71_200), 200, -5));
        let brokers = one("0F", "005930_AL", json!({"141": "미래에셋", "146": "001", "161": "5000", "166": "-30", "267": "1,200", "268": "-3"})).unwrap();
        let data = to_market_data(&brokers, received);
        let [MarketData::Brokers { state, .. }] = data.as_slice() else { panic!() };
        assert_eq!((state.sells.len(), state.sells[0].code.as_str(), state.foreign_net, state.foreign_change), (1, "001", Some(1_200), Some(-3)));
        assert_eq!(state.at_ms, received.unix() * 1000);
        assert!(to_market_data(&RealItem::AuctionOnly, received).is_empty());
        assert!(to_market_data(&one("0E", "005930_AL", json!({"21": "093001"})).unwrap(), received).is_empty());
    }

}
