use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use domain::{IndexCode, Price, StockCode, Symbol, TimeOfDay, Venue, Volume};
use serde_json::{Value, json};

use crate::error::{WsRejection, judge_ws_ack};
use crate::secret::Secret;
use crate::wire::{AccountFill, AccountKind, WireError, WsControl, signed, stock_price, unsigned};

use super::{
    AccountEvent, AfterHoursTotals, BOOK_DEPTH, BookFrame, BookLevel, BookRange, BookSnapshot, BrokerEntry, BrokerSnapshot, DayTotals, Exchange, ExpectedQuote, ExpectedTrade, RealItem, RealProgramTrade, RealTick, RealType,
    Registrations, TradeSide, VI_REAL_TYPE, ViAlert, ViDirection, ViMarket, WsFrame, kiwoom_stock_code,
};

pub(crate) enum WsEnvelope {
    Ping,
    Ack { control: WsControl, result: Result<(), WsRejection> },
    Real(Vec<Value>),
    Other(String),
}

pub(crate) fn parse_ws_envelope(text: &str) -> Result<WsEnvelope, WireError> {
    let Ok(Value::Object(mut frame)) = serde_json::from_str::<Value>(text) else {
        return Err(WireError("WebSocket 메시지가 JSON 객체가 아닙니다".into()));
    };
    let trnm = frame.get("trnm").and_then(Value::as_str).ok_or_else(|| WireError("WebSocket 메시지에 trnm이 없습니다".into()))?;
    let control = match trnm {
        "PING" => return Ok(WsEnvelope::Ping),
        "REAL" => {
            let Some(Value::Array(data)) = frame.remove("data") else {
                return Err(WireError("REAL에 data 배열이 없습니다".into()));
            };
            return Ok(WsEnvelope::Real(data));
        }
        "LOGIN" => WsControl::Login,
        "REG" => WsControl::Reg,
        "REMOVE" => WsControl::Remove,
        other => return Ok(WsEnvelope::Other(other.to_owned())),
    };
    Ok(WsEnvelope::Ack { control, result: judge_ws_ack(&frame) })
}

pub fn parse_ws_frame(text: &str) -> Result<WsFrame, WireError> {
    match parse_ws_envelope(text)? {
        WsEnvelope::Ping => Ok(WsFrame::Ping),
        WsEnvelope::Ack { control, result } => Ok(WsFrame::Ack { control, result }),
        WsEnvelope::Real(data) => Ok(WsFrame::Real(data.iter().map(parse_real_item).collect())),
        WsEnvelope::Other(other) => Ok(WsFrame::Other(other)),
    }
}

fn account_kind(kind: &str) -> Option<AccountKind> {
    match kind {
        "00" => Some(AccountKind::OrderFill),
        "04" => Some(AccountKind::Balance),
        _ => None,
    }
}

fn positive_fid(values: &Value, fid: &str) -> Option<u64> {
    match values.get(fid)? {
        Value::String(text) => unsigned(text).ok().filter(|&qty| qty > 0),
        Value::Number(number) => number.as_u64().or_else(|| number.as_i64().map(i64::unsigned_abs)).filter(|&qty| qty > 0),
        _ => None,
    }
}

pub(crate) fn parse_account_fill(values: &Value) -> Option<AccountFill> {
    let status = values.get("913").and_then(Value::as_str).map(str::trim);
    let quantity = positive_fid(values, "915");
    let cumulative_quantity = positive_fid(values, "911");
    if status != Some("체결") && quantity.is_none() {
        return None;
    }
    let order_no = values.get("9203").and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned);
    Some(AccountFill { order_no, quantity, cumulative_quantity })
}

pub(crate) fn parse_account_event(entry: &Value) -> Option<AccountEvent> {
    let kind = account_kind(entry.get("type").and_then(Value::as_str)?)?;
    let values = entry.get("values")?;
    let account = values.get("9201").and_then(Value::as_str)?.trim().to_owned();
    let fill = (kind == AccountKind::OrderFill).then(|| parse_account_fill(values)).flatten();
    Some(AccountEvent { kind, account: Secret::new(account), fill })
}

pub trait FidText {
    fn fid(&self, fid: &str) -> Option<&str>;

    fn fid_text(&self, fid: &str) -> Option<Cow<'_, str>> {
        self.fid(fid).map(Cow::Borrowed)
    }

    fn is_fid_object(&self) -> bool {
        true
    }

    fn account_fill(&self) -> Option<AccountFill> {
        None
    }
}

impl FidText for Value {
    fn fid(&self, fid: &str) -> Option<&str> {
        self.get(fid).and_then(Value::as_str)
    }

    fn fid_text(&self, fid: &str) -> Option<Cow<'_, str>> {
        match self.get(fid)? {
            Value::String(text) => Some(Cow::Borrowed(text.as_str())),
            Value::Number(number) => Some(Cow::Owned(number.to_string())),
            _ => None,
        }
    }

    fn is_fid_object(&self) -> bool {
        self.is_object()
    }

    fn account_fill(&self) -> Option<AccountFill> {
        parse_account_fill(self)
    }
}

pub fn parse_real_item(entry: &Value) -> Result<RealItem, WireError> {
    let text = |k: &str| entry.get(k).and_then(Value::as_str).ok_or_else(|| WireError(format!("REAL 항목에 {k}가 없습니다")));
    let (kind, item) = (text("type")?, text("item")?);
    let values = entry.get("values").ok_or_else(|| WireError(format!("{kind} {item}: values가 없습니다")))?;
    parse_real_fields(kind, item, values)
}

pub fn parse_real_fields(kind: &str, item: &str, values: &dyn FidText) -> Result<RealItem, WireError> {
    let field = |fid: &str| values.fid(fid).ok_or_else(|| WireError(format!("{kind} {item}: FID {fid}가 없습니다")));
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
            let exchange = match values.fid("9081").map(str::trim) {
                Some("KRX") => Some(Exchange::Krx),
                Some("NXT") => Some(Exchange::Nxt),
                _ => None,
            };
            let day = (|| {
                let change_centi = signed(field("11").ok()?).ok()?.checked_mul(100)?;
                let traded_million_won = field("14").ok().and_then(|s| unsigned(s).ok());
                let open = field("16").ok().and_then(|s| stock_price(s).ok());
                let high = field("17").ok().and_then(|s| stock_price(s).ok());
                let low = field("18").ok().and_then(|s| stock_price(s).ok());
                Some(DayTotals { change_centi, cumulative: Volume(unsigned(field("13").ok()?).ok()?), traded_million_won, open, high, low })
            })();
            let strength_centi = field("228").ok().and_then(|s| level_centi(s.trim().trim_start_matches(['+', '-'])));
            let same_time_ratio_centi = values.fid("851").and_then(|s| {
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
        "0D" => parse_book(item, values).map(|frame| RealItem::Book(Box::new(frame))),
        "0w" => parse_program(item, values).map(RealItem::Program),
        "0F" => parse_broker(item, values).map(RealItem::Broker),
        "0E" => parse_after_hours(item, values).map(RealItem::AfterHours),
        VI_REAL_TYPE => parse_vi(item, values),
        "00" | "04" => {
            let kind = account_kind(kind).expect("계좌 실시간 구분");
            let fill = (kind == AccountKind::OrderFill).then(|| values.account_fill()).flatten();
            Ok(RealItem::Account(AccountEvent { kind, account: Secret::new(field("9201")?.trim().to_owned()), fill }))
        }
        other => Ok(RealItem::OtherType(other.to_owned())),
    }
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

fn fid_or<T: Default>(values: &dyn FidText, fid: impl fmt::Display, read: fn(&str) -> Result<T, WireError>) -> Result<T, WireError> {
    let text = values.fid_text(&fid.to_string());
    let trimmed = text.as_deref().map(str::trim).unwrap_or_default();
    if trimmed.is_empty() { Ok(T::default()) } else { read(trimmed) }
}

fn required_time(values: &dyn FidText, fid: &str, kind: &str, item: &str) -> Result<TimeOfDay, WireError> {
    hhmmss(values.fid(fid).ok_or_else(|| WireError(format!("{kind} {item}: FID {fid}가 없습니다")))?)
}

fn won_or_absent(values: &dyn FidText, fid: u32) -> Result<Option<Price>, WireError> {
    Ok(Price::from_centi(fid_or(values, fid, unsigned)?.checked_mul(100).ok_or_else(|| WireError(format!("FID {fid}: 가격이 너무 큽니다")))?))
}

fn book_side(values: &dyn FidText, price_base: u32, qty_base: u32) -> Result<[Option<BookLevel>; BOOK_DEPTH], WireError> {
    let mut levels = [None; BOOK_DEPTH];
    for (depth, level) in levels.iter_mut().enumerate() {
        let depth = depth as u32 + 1;
        let qty = Volume(fid_or(values, qty_base + depth, unsigned)?);
        *level = won_or_absent(values, price_base + depth)?.map(|price| BookLevel { price, qty });
    }
    Ok(levels)
}

fn previous_close(values: &dyn FidText, price: Price, change_fid: u32) -> Option<Price> {
    let change = signed(&values.fid_text(&change_fid.to_string())?).ok()?;
    let centi = i64::try_from(price.centi()).ok()?.checked_sub(change.checked_mul(100)?)?;
    Price::from_centi(u64::try_from(centi).ok()?)
}

fn book_expected(values: &dyn FidText) -> Option<(ExpectedTrade, Option<Price>)> {
    let read = |price_fid: u32, qty_fid: u32, change_fid: u32| -> Option<(ExpectedTrade, Option<Price>)> {
        let price = won_or_absent(values, price_fid).ok()??;
        let qty = fid_or(values, qty_fid, unsigned).ok()?;
        Some((ExpectedTrade { price, qty: Volume(qty) }, previous_close(values, price, change_fid)))
    };
    read(291, 292, 294).or_else(|| read(23, 24, 200))
}

struct ExchangeFids {
    venue: Venue,
    ask_qty_base: u32,
    bid_qty_base: u32,
    total_ask_qty: u32,
    total_bid_qty: u32,
}

const EXCHANGE_FIDS: [ExchangeFids; 2] = [
    ExchangeFids { venue: Venue::Krx, ask_qty_base: 6043, bid_qty_base: 6053, total_ask_qty: 6064, total_bid_qty: 6065 },
    ExchangeFids { venue: Venue::Nxt, ask_qty_base: 6065, bid_qty_base: 6075, total_ask_qty: 6086, total_bid_qty: 6087 },
];

fn exchange_side(values: &dyn FidText, combined: &[Option<BookLevel>; BOOK_DEPTH], qty_base: u32) -> Result<[Option<BookLevel>; BOOK_DEPTH], WireError> {
    let mut levels = [None; BOOK_DEPTH];
    let mut filled = 0;
    for (fid, level) in (qty_base + 1..).zip(combined) {
        let qty = Volume(fid_or(values, fid, unsigned)?);
        if let Some(BookLevel { price, .. }) = *level
            && qty.0 > 0
        {
            levels[filled] = Some(BookLevel { price, qty });
            filled += 1;
        }
    }
    Ok(levels)
}

fn exchange_book(values: &dyn FidText, combined: &BookSnapshot, fids: &ExchangeFids) -> Option<BookSnapshot> {
    values.fid_text(&(fids.ask_qty_base + 1).to_string())?;
    let max_ask = combined.asks[BOOK_DEPTH - 1].filter(|level| level.qty.0 > 0).map(|level| level.price);
    let min_bid = combined.bids[BOOK_DEPTH - 1].filter(|level| level.qty.0 > 0).map(|level| level.price);
    let extracted_range = (max_ask.is_some() || min_bid.is_some()).then_some(BookRange { max_ask, min_bid });
    Some(BookSnapshot {
        venue: fids.venue,
        asks: exchange_side(values, &combined.asks, fids.ask_qty_base).ok()?,
        bids: exchange_side(values, &combined.bids, fids.bid_qty_base).ok()?,
        total_ask_qty: Volume(fid_or(values, fids.total_ask_qty, unsigned).ok()?),
        total_bid_qty: Volume(fid_or(values, fids.total_bid_qty, unsigned).ok()?),
        expected: None,
        extracted_range,
        ..*combined
    })
}

fn exchange_books(values: &dyn FidText, combined: &BookSnapshot) -> [Option<BookSnapshot>; 2] {
    let mut books = EXCHANGE_FIDS.each_ref().map(|fids| exchange_book(values, combined, fids));
    if !combined.has_quantity() {
        return books.map(|book| book.map(|book| BookSnapshot { asks: combined.asks, bids: combined.bids, extracted_range: None, ..book }));
    }
    match books.each_ref().map(|book| book.as_ref().map(BookSnapshot::has_quantity)) {
        [Some(true), Some(false)] => books[0] = books[0].map(|book| BookSnapshot { expected: combined.expected, ..book }),
        [Some(false), Some(true)] => books[1] = books[1].map(|book| BookSnapshot { expected: combined.expected, ..book }),
        _ => {}
    }
    books.map(|book| book.filter(BookSnapshot::has_quantity))
}

fn parse_book(item: &str, values: &dyn FidText) -> Result<BookFrame, WireError> {
    let (registered, expected_previous_close) = parse_registered_book(item, values)?;
    let exchanges = if registered.venue == Venue::Combined { exchange_books(values, &registered) } else { [None; 2] };
    Ok(BookFrame { registered, exchanges, expected_previous_close })
}

fn parse_registered_book(item: &str, values: &dyn FidText) -> Result<(BookSnapshot, Option<Price>), WireError> {
    let (expected, expected_previous_close) = book_expected(values).unzip();
    let (symbol, venue) = book_item(item)?;
    let book = BookSnapshot {
        symbol,
        venue,
        hhmmss: required_time(values, "21", "0D", item)?,
        asks: book_side(values, 40, 60)?,
        bids: book_side(values, 50, 70)?,
        total_ask_qty: Volume(fid_or(values, 121, unsigned)?),
        total_bid_qty: Volume(fid_or(values, 125, unsigned)?),
        expected,
        extracted_range: None,
    };
    Ok((book, expected_previous_close.flatten()))
}

fn parse_after_hours(item: &str, values: &dyn FidText) -> Result<AfterHoursTotals, WireError> {
    Ok(AfterHoursTotals {
        symbol: combined_stock("0E", item)?,
        hhmmss: required_time(values, "21", "0E", item)?,
        total_ask_qty: Volume(fid_or(values, 131, unsigned)?),
        total_bid_qty: Volume(fid_or(values, 135, unsigned)?),
    })
}

fn vi_target(item: &str) -> Option<(StockCode, ViMarket)> {
    let trimmed = item.trim();
    let (raw, market) = match trimmed.strip_suffix("_NX") {
        Some(code) => (code, ViMarket::Nxt),
        None => (trimmed, ViMarket::Krx),
    };
    StockCode::parse(raw).ok().map(|code| (code, market))
}

fn parse_vi(item: &str, values: &dyn FidText) -> Result<RealItem, WireError> {
    let text = |fid: &str| values.fid(fid).map(str::trim).unwrap_or_default();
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

fn parse_program(item: &str, values: &dyn FidText) -> Result<RealProgramTrade, WireError> {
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

fn broker_side(values: &dyn FidText, code_base: u32, name_base: u32, qty_base: u32, change_base: u32) -> Result<Vec<BrokerEntry>, WireError> {
    let get = |fid: u32| values.fid_text(&fid.to_string());
    parse_broker_side(&get, code_base, name_base, qty_base, change_base)
}

fn parse_broker(item: &str, values: &dyn FidText) -> Result<BrokerSnapshot, WireError> {
    if !values.is_fid_object() {
        return Err(WireError(format!("0F {item}: values가 객체가 아닙니다")));
    }
    let parse_opt_i64 = |fid: &str| values.fid_text(fid).and_then(|text| text.trim().replace(',', "").parse::<i64>().ok());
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

pub fn remove_message(kind: RealType, symbols: &BTreeSet<Symbol>) -> String {
    json!({"trnm": "REMOVE", "grp_no": "1", "data": [real_entry(kind, symbols.iter().copied())]}).to_string()
}

pub fn vi_reg_message() -> String {
    json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [{"item": [""], "type": [VI_REAL_TYPE]}]}).to_string()
}
