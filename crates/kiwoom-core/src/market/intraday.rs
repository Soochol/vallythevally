use std::collections::HashMap;

use domain::{KstDate, StockCode, Symbol, Venue};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api_id::ApiId;
use crate::market::{MarketRequest, ParsedRows, clock_text, collect_rows, collect_rows_observing, million_won, optional, without_commas};
use crate::realtime::{kiwoom_stock_code, level_centi};
use crate::wire::{WireError, signed, unsigned};

const ORDER_BOOK_LEVELS: usize = 10;
const PROGRAM_QUANTITY: &str = "2";

#[derive(Serialize)]
pub struct StockOrderBook {
    stk_cd: String,
}

impl StockOrderBook {
    pub fn new(code: StockCode, venue: Venue) -> Self {
        StockOrderBook { stk_cd: kiwoom_stock_code(code, venue) }
    }
}

impl MarketRequest for StockOrderBook {
    const API_ID: ApiId = ApiId::Ka10004;
    type Response = StockOrderBookResponse;
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(try_from = "HashMap<String, Value>")]
pub struct StockOrderBookResponse {
    pub asks: Vec<browser_contract::OrderBookLevel>,
    pub bids: Vec<browser_contract::OrderBookLevel>,
    pub total_ask_quantity: u64,
    pub total_bid_quantity: u64,
    pub after_hours_ask_quantity: Option<u64>,
    pub after_hours_bid_quantity: Option<u64>,
    pub book_time: Option<String>,
    pub expected: Option<browser_contract::FeedExpected>,
}

impl TryFrom<HashMap<String, Value>> for StockOrderBookResponse {
    type Error = WireError;

    fn try_from(fields: HashMap<String, Value>) -> Result<Self, WireError> {
        Self::read(|name| fields.get(name))
    }
}

impl StockOrderBookResponse {
    pub fn read<'a>(field: impl Fn(&str) -> Option<&'a Value>) -> Result<Self, WireError> {
        let text = |name: &str| match field(name) {
            Some(Value::String(s)) => Ok(s.as_str()),
            Some(other) => Err(WireError(format!("{name}가 문자열이 아닙니다: {other}"))),
            None => Err(WireError(format!("{name}가 없습니다"))),
        };
        let quantity = |name: &str| text(name).and_then(|s| optional(s, unsigned).map(Option::unwrap_or_default));
        let side = |prefix: &str| -> Result<Vec<browser_contract::OrderBookLevel>, WireError> {
            let mut levels = Vec::new();
            for rank in 1..=ORDER_BOOK_LEVELS {
                let (price, size) = if rank == 1 { (format!("{prefix}_fpr_bid"), format!("{prefix}_fpr_req")) } else { (format!("{prefix}_{rank}th_pre_bid"), format!("{prefix}_{rank}th_pre_req")) };
                let price = optional(text(&price)?, unsigned)?.unwrap_or_default();
                if price != 0 {
                    levels.push(browser_contract::OrderBookLevel { price, quantity: quantity(&size)? });
                }
            }
            Ok(levels)
        };
        let optional_unsigned = |name: &str| field(name).and_then(Value::as_str).and_then(|s| optional(s, unsigned).ok().flatten());
        let expected = optional_unsigned("exp_cntr_pric")
            .filter(|price| *price > 0)
            .map(|price| browser_contract::FeedExpected { price: price as f64, qty: optional_unsigned("exp_cntr_qty").unwrap_or(0) });
        let clock = text("bid_req_base_tm")?.trim();
        Ok(StockOrderBookResponse {
            asks: side("sel")?,
            bids: side("buy")?,
            total_ask_quantity: quantity("tot_sel_req")?,
            total_bid_quantity: quantity("tot_buy_req")?,
            after_hours_ask_quantity: optional_unsigned("ovt_sel_req"),
            after_hours_bid_quantity: optional_unsigned("ovt_buy_req"),
            book_time: if clock.is_empty() { None } else { Some(clock_text(clock)?) },
            expected,
        })
    }

    pub fn into_order_book(self, code: StockCode) -> browser_contract::OrderBook {
        browser_contract::OrderBook {
            symbol: browser_contract::SymbolCode(Symbol::Stock(code).as_wire()),
            asks: self.asks,
            bids: self.bids,
            total_ask_quantity: self.total_ask_quantity,
            total_bid_quantity: self.total_bid_quantity,
            after_hours_ask_quantity: self.after_hours_ask_quantity,
            after_hours_bid_quantity: self.after_hours_bid_quantity,
            book_time: self.book_time,
            expected: self.expected,
        }
    }
}

#[derive(Serialize)]
pub struct StockTrades {
    stk_cd: String,
}

impl StockTrades {
    pub fn new(code: StockCode, venue: Venue) -> Self {
        StockTrades { stk_cd: kiwoom_stock_code(code, venue) }
    }
}

impl MarketRequest for StockTrades {
    const API_ID: ApiId = ApiId::Ka10003;
    type Response = StockTradesResponse;
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct StockTradesResponse {
    cntr_infr: Vec<TradeRow>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct TradeRow {
    tm: String,
    cur_prc: String,
    cntr_trde_qty: String,
    cntr_str: String,
    stex_tp: String,
}

pub fn trade_strength(raw: &str) -> Option<f64> {
    let normalized = without_commas(raw);
    let trimmed = normalized.trim();
    level_centi(trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed)).map(|centi| centi as f64 / 100.0)
}

impl StockTradesResponse {
    pub fn trades(&self) -> ParsedRows<browser_contract::TradePrint> {
        collect_rows(&self.cntr_infr, parse_trade_row)
    }

    pub fn trades_observing(&self, on_error: impl FnMut(&WireError)) -> ParsedRows<browser_contract::TradePrint> {
        collect_rows_observing(&self.cntr_infr, parse_trade_row, on_error)
    }
}

fn parse_trade_row(r: &TradeRow) -> Result<browser_contract::TradePrint, WireError> {
    let exchange = match r.stex_tp.trim() {
        "KRX" => Some(browser_contract::Venue::Krx),
        "NXT" => Some(browser_contract::Venue::Nxt),
        _ => None,
    };
    Ok(browser_contract::TradePrint {
        time: clock_text(r.tm.trim())?,
        price: unsigned(&r.cur_prc)?,
        quantity: signed(&r.cntr_trde_qty)?,
        exchange,
        strength: trade_strength(&r.cntr_str),
    })
}

#[derive(Serialize)]
pub struct StockProgramTrades {
    stk_cd: String,
    date: String,
    amt_qty_tp: &'static str,
}

impl StockProgramTrades {
    pub fn new(code: StockCode, today: KstDate) -> Self {
        StockProgramTrades { stk_cd: kiwoom_stock_code(code, Venue::Combined), date: today.yyyymmdd(), amt_qty_tp: PROGRAM_QUANTITY }
    }
}

impl MarketRequest for StockProgramTrades {
    const API_ID: ApiId = ApiId::Ka90008;
    type Response = StockProgramTradesResponse;
}

const MAX_PROGRAM_CURSOR_PIN_BYTES: usize = 64;
const MAX_PROGRAM_CURSOR_NEXT_KEY_BYTES: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramTradesCursor {
    pub date: KstDate,
    pub pin: Option<String>,
    pub next_key: String,
}

impl ProgramTradesCursor {
    pub fn parse(raw: &str) -> Option<Self> {
        let (date, rest) = raw.split_once(':')?;
        let (pin, next_key) = rest.split_once(':')?;
        let date = KstDate::parse_yyyymmdd(date)?;
        if pin.len() > MAX_PROGRAM_CURSOR_PIN_BYTES || !pin.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return None;
        }
        if next_key.is_empty() || next_key.len() > MAX_PROGRAM_CURSOR_NEXT_KEY_BYTES || next_key.chars().any(char::is_control) {
            return None;
        }
        Some(ProgramTradesCursor { date, pin: (!pin.is_empty()).then(|| pin.to_owned()), next_key: next_key.to_owned() })
    }

    pub fn encode(&self) -> String {
        format!("{}:{}:{}", self.date.yyyymmdd(), self.pin.as_deref().unwrap_or(""), self.next_key)
    }
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct StockProgramTradesResponse {
    stk_tm_prm_trde_trnsn: Vec<ProgramTradeRow>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct ProgramTradeRow {
    tm: String,
    cur_prc: String,
    prm_sell_qty: String,
    prm_buy_qty: String,
    prm_netprps_qty: String,
    prm_sell_amt: String,
    prm_buy_amt: String,
    prm_netprps_amt: String,
}

impl StockProgramTradesResponse {
    pub fn points(&self) -> ParsedRows<browser_contract::ProgramTradePoint> {
        collect_rows(&self.stk_tm_prm_trde_trnsn, parse_program_trade_row)
    }

    pub fn points_observing(&self, on_error: impl FnMut(&WireError)) -> ParsedRows<browser_contract::ProgramTradePoint> {
        collect_rows_observing(&self.stk_tm_prm_trde_trnsn, parse_program_trade_row, on_error)
    }
}

fn parse_program_trade_row(r: &ProgramTradeRow) -> Result<browser_contract::ProgramTradePoint, WireError> {
    Ok(browser_contract::ProgramTradePoint {
        time: clock_text(r.tm.trim())?,
        price: optional(&r.cur_prc, unsigned)?,
        sell_quantity: unsigned(&r.prm_sell_qty)?,
        buy_quantity: unsigned(&r.prm_buy_qty)?,
        net_quantity: signed(&r.prm_netprps_qty)?,
        sell_amount: million_won(&r.prm_sell_amt)?.abs(),
        buy_amount: million_won(&r.prm_buy_amt)?.abs(),
        net_amount: million_won(&r.prm_netprps_amt)?,
    })
}
