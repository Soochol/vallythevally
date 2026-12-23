use std::collections::HashSet;

use base64::Engine as _;
use broker_core::limit::Priority;
use broker_core::seats::KeyId;
use domain::{KstDate, KstTime, StockCode, Symbol, Venue, Weekday};
use kiwoom_core::market::MarketRequest;
use kiwoom_core::market::bars::{RegularDailyChart, RegularDailyChartResponse, parse_regular_close};
use kiwoom_core::market::intraday::{ProgramTradesCursor, StockOrderBook, StockOrderBookResponse, StockProgramTrades, StockProgramTradesResponse, StockTrades, StockTradesResponse};
use kiwoom_core::market::quotes::{DaySummaryRow, StockBasicInfo, StockBasicInfoResponse, StockQuotes, StockQuotesResponse, parse_day_summary, parse_fundamentals};
use serde::Serialize;

use crate::event::MarketQueryError;

use super::{JobStep, MarketAnswer, MarketHttpSpec, encode_json};

const DEFAULT_TRADE_LIMIT: usize = 200;
const MAX_TRADE_LIMIT: usize = 500;
const MAX_TRADE_PAGES: usize = 30;
const DEFAULT_PROGRAM_LIMIT: usize = 300;
const DEFAULT_PROGRAM_MAX_PAGES: usize = 3;
const FIRST_PROGRAM_PAGES: usize = 1;
const MAX_PAST_PROGRAM_DAYS: usize = 5;

pub(super) struct OrderBookJob {
    stock: StockCode,
    venue: Venue,
}

impl OrderBookJob {
    pub(super) fn start(symbol: &str, venue: browser_contract::Venue) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let stock = parse_stock(symbol)?;
        let venue = Venue::from(venue);
        let body = serde_json::to_string(&StockOrderBook::new(stock, venue)).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: StockOrderBook::API_ID, body, continue_key: None, priority: Priority::Screen, pin_key: None };
        Ok((OrderBookJob { stock, venue }, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        let Ok(response) = serde_json::from_str::<StockOrderBookResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        let book = response.into_order_book(self.stock);
        if self.venue == Venue::Nxt && is_empty_order_book(&book) {
            return JobStep::Done(Err(MarketQueryError::UnknownSymbol));
        }
        JobStep::Done(encode_json(&book))
    }
}

pub(super) struct DaySummaryJob {
    stock: StockCode,
    venue: Venue,
}

impl DaySummaryJob {
    pub(super) fn start(symbol: &str, venue: browser_contract::Venue) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let stock = parse_stock(symbol)?;
        let venue = Venue::from(venue);
        let request = StockQuotes::new(&[stock], venue).ok_or(MarketQueryError::InvalidRequest)?;
        let body = serde_json::to_string(&request).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: StockQuotes::API_ID, body, continue_key: None, priority: Priority::Screen, pin_key: None };
        Ok((DaySummaryJob { stock, venue }, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        let Ok(response) = serde_json::from_str::<StockQuotesResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        let row = parse_day_summary(&response, self.stock, self.venue);
        if self.venue == Venue::Nxt && is_empty_day_summary(&row) {
            return JobStep::Done(Err(MarketQueryError::UnknownSymbol));
        }
        let summary = row.into_symbol_day_summary(self.stock, self.venue);
        JobStep::Done(encode_json(&summary))
    }
}

pub(super) struct KrxCloseJob {
    stock: StockCode,
    base_dt: KstDate,
}

impl KrxCloseJob {
    pub(super) fn start(now_ms: i64, symbol: &str) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let stock = parse_stock(symbol)?;
        let base_dt = KstTime::from_unix(now_ms.div_euclid(1000)).kst_date();
        let body = serde_json::to_string(&RegularDailyChart::new(stock, domain::Venue::Krx, base_dt)).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: RegularDailyChart::API_ID, body, continue_key: None, priority: Priority::Screen, pin_key: None };
        Ok((KrxCloseJob { stock, base_dt }, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        let Ok(response) = serde_json::from_str::<RegularDailyChartResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        let close = match parse_regular_close(&response, self.base_dt) {
            Some(row) => row.into_symbol_krx_close(self.stock),
            None => browser_contract::SymbolKrxClose::empty(self.stock),
        };
        JobStep::Done(encode_json(&close))
    }
}

pub(super) struct FundamentalsJob {
    stock: StockCode,
    request: StockBasicInfo,
}

impl FundamentalsJob {
    pub(super) fn start(symbol: &str) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let stock = parse_stock(symbol)?;
        let request = StockBasicInfo::new(stock);
        let body = serde_json::to_string(&request).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: StockBasicInfo::API_ID, body, continue_key: None, priority: Priority::Screen, pin_key: None };
        Ok((FundamentalsJob { stock, request }, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        let Ok(response) = serde_json::from_str::<StockBasicInfoResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        if !self.request.answers(&response) {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        }
        match parse_fundamentals(self.stock, response) {
            Some(fundamentals) => JobStep::Done(encode_json(&fundamentals)),
            None => JobStep::Done(Err(MarketQueryError::UnknownSymbol)),
        }
    }
}

#[derive(Clone, Serialize)]
struct TradeCursor {
    #[serde(skip_serializing_if = "Option::is_none")]
    k: Option<String>,
    #[serde(skip_serializing_if = "is_zero")]
    s: usize,
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}

impl TradeCursor {
    fn at(key: Option<String>, raw_index: usize) -> Self {
        let s = if key.is_some() { raw_index } else { 0 };
        TradeCursor { k: key, s }
    }

    fn encode(&self) -> String {
        let json = serde_json::to_vec(self).unwrap_or_default();
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&json)
    }
}

pub(super) struct TradesJob {
    stock: StockCode,
    venue: Venue,
    body: String,
    limit: usize,
    max_pages: usize,
    min_amount: u64,
    page_index: usize,
    cont: Option<String>,
    seen_keys: HashSet<String>,
    trades: Vec<browser_contract::TradePrint>,
    skipped_rows: u32,
    last_raw_sec: Option<u32>,
    last_raw_sec_start: Option<TradeCursor>,
    last_kept_sec: Option<u32>,
    last_kept_sec_start: Option<TradeCursor>,
}

impl TradesJob {
    pub(super) fn start(symbol: &str, venue: browser_contract::Venue, limit: u32, pages: u32, min_amount: u64) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let stock = parse_stock(symbol)?;
        let venue = Venue::from(venue);
        let limit = if limit == 0 { DEFAULT_TRADE_LIMIT } else { (limit as usize).min(MAX_TRADE_LIMIT) };
        let max_pages = if pages == 0 { MAX_TRADE_PAGES } else { (pages as usize).min(MAX_TRADE_PAGES) };
        let body = serde_json::to_string(&StockTrades::new(stock, venue)).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: StockTrades::API_ID, body: body.clone(), continue_key: None, priority: Priority::Screen, pin_key: None };
        let job = TradesJob {
            stock,
            venue,
            body,
            limit,
            max_pages,
            min_amount,
            page_index: 0,
            cont: None,
            seen_keys: HashSet::new(),
            trades: Vec::new(),
            skipped_rows: 0,
            last_raw_sec: None,
            last_raw_sec_start: None,
            last_kept_sec: None,
            last_kept_sec_start: None,
        };
        Ok((job, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        let Ok(response) = serde_json::from_str::<StockTradesResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        let parsed = response.trades();
        let page_key = self.cont.clone();
        let page_next = answer.next_key;
        self.skipped_rows += parsed.skipped;
        for (raw_index, row) in parsed.rows.into_iter().enumerate() {
            let row_sec = parse_hms(&row.time);
            if row_sec != self.last_raw_sec {
                self.last_raw_sec = row_sec;
                self.last_raw_sec_start = Some(TradeCursor::at(page_key.clone(), raw_index));
            }
            if self.trades.len() >= self.limit {
                if row_sec == self.last_kept_sec && !passes_min_won(&row, self.min_amount) {
                    continue;
                }
                if row_sec == self.last_kept_sec {
                    let next_cursor = self.last_kept_sec_start.as_ref().map(TradeCursor::encode);
                    let next_until_sec = self.last_kept_sec;
                    return self.finish(next_cursor, next_until_sec);
                }
                let next_until_sec = self.last_kept_sec.and_then(|s| s.checked_sub(1)).or(row_sec);
                let next_cursor = next_until_sec.map(|_| TradeCursor::at(page_key, raw_index).encode());
                return self.finish(next_cursor, next_until_sec);
            }
            if passes_min_won(&row, self.min_amount) {
                if row_sec != self.last_kept_sec {
                    self.last_kept_sec = row_sec;
                    self.last_kept_sec_start = self.last_raw_sec_start.clone();
                }
                self.trades.push(row);
            }
        }
        if self.trades.len() >= self.limit {
            return match page_next {
                Some(next) => self.finish_at_page_boundary(next),
                None => self.finish(None, None),
            };
        }
        match page_next {
            Some(next) if self.page_index + 1 == self.max_pages => self.finish_at_page_boundary(next),
            Some(next) if self.seen_keys.insert(next.clone()) => {
                self.page_index += 1;
                self.cont = Some(next.clone());
                let spec = MarketHttpSpec {
                    api: StockTrades::API_ID,
                    body: self.body.clone(),
                    continue_key: Some(next),
                    priority: Priority::ScreenBulk,
                    pin_key: Some(answer.key),
                };
                JobStep::Call(spec)
            }
            _ => self.finish(None, None),
        }
    }

    fn finish_at_page_boundary(&mut self, next: String) -> JobStep {
        if self.last_kept_sec.is_some() && self.last_raw_sec == self.last_kept_sec {
            let next_cursor = self.last_kept_sec_start.as_ref().map(TradeCursor::encode);
            return self.finish(next_cursor, self.last_kept_sec);
        }
        let next_until_sec = self.last_kept_sec.and_then(|s| s.checked_sub(1)).or(self.last_raw_sec);
        let next_cursor = next_until_sec.map(|_| TradeCursor::at(Some(next), 0).encode());
        self.finish(next_cursor, next_until_sec)
    }

    fn finish(&mut self, next_cursor: Option<String>, next_until_sec: Option<u32>) -> JobStep {
        if self.venue == Venue::Nxt && self.trades.is_empty() {
            return JobStep::Done(Err(MarketQueryError::UnknownSymbol));
        }
        let tape = browser_contract::TradeTape {
            symbol: browser_contract::SymbolCode(Symbol::Stock(self.stock).as_wire()),
            venue: self.venue.into(),
            trades: std::mem::take(&mut self.trades),
            skipped_rows: self.skipped_rows,
            next_cursor,
            next_until_sec,
        };
        JobStep::Done(encode_json(&tape))
    }
}

pub(super) struct ProgramTradesJob {
    stock: StockCode,
    today: KstDate,
    active_date: KstDate,
    walks_past_days: bool,
    past_checked: usize,
    today_skipped: u32,
    max_pages: usize,
    target_rows: Option<usize>,
    body: String,
    page_index: usize,
    seen_keys: HashSet<String>,
    points: Vec<browser_contract::ProgramTradePoint>,
    skipped_rows: u32,
    truncated: bool,
    next_cursor: Option<String>,
}

impl ProgramTradesJob {
    pub(super) fn start(now_ms: i64, symbol: &str, pages: Option<u32>, cursor: Option<&str>) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let stock = parse_stock(symbol)?;
        if pages == Some(0) {
            return Err(MarketQueryError::InvalidRequest);
        }
        let cursor = cursor.map(|raw| ProgramTradesCursor::parse(raw).ok_or(MarketQueryError::InvalidRequest)).transpose()?;
        let pin_key = match cursor.as_ref().and_then(|c| c.pin.as_deref()) {
            Some(raw) => Some(KeyId::from_base64url(raw).map_err(|_| MarketQueryError::InvalidRequest)?),
            None => None,
        };
        let default_pages = if cursor.is_some() { DEFAULT_PROGRAM_MAX_PAGES } else { FIRST_PROGRAM_PAGES };
        let max_pages = pages.map_or(default_pages, |p| (p as usize).min(MAX_TRADE_PAGES));
        let target_rows = pages.is_none().then_some(DEFAULT_PROGRAM_LIMIT + 1);
        let today = KstTime::from_unix(now_ms.div_euclid(1000)).kst_date();
        let active_date = cursor.as_ref().map_or(today, |c| c.date);
        let continue_key = cursor.as_ref().map(|c| c.next_key.clone());
        let body = serde_json::to_string(&StockProgramTrades::new(stock, active_date)).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: StockProgramTrades::API_ID, body: body.clone(), continue_key: continue_key.clone(), priority: Priority::Screen, pin_key };
        let job = ProgramTradesJob {
            stock,
            today,
            active_date,
            walks_past_days: cursor.is_none(),
            past_checked: 0,
            today_skipped: 0,
            max_pages,
            target_rows,
            body,
            page_index: 0,
            seen_keys: continue_key.into_iter().collect(),
            points: Vec::new(),
            skipped_rows: 0,
            truncated: false,
            next_cursor: None,
        };
        Ok((job, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        let Ok(response) = serde_json::from_str::<StockProgramTradesResponse>(&answer.body) else {
            return JobStep::Done(self.on_day_error(MarketQueryError::BrokerUnavailable));
        };
        let parsed = response.points();
        self.points.extend(parsed.rows);
        self.skipped_rows += parsed.skipped;
        if self.target_rows.is_some_and(|limit| self.points.len() >= limit) {
            return self.finish_with_more(answer.next_key.map(|next| (answer.key, next)));
        }
        match answer.next_key {
            Some(next) if self.page_index + 1 == self.max_pages => self.finish_with_more(Some((answer.key, next))),
            Some(next) if self.seen_keys.insert(next.clone()) => {
                self.page_index += 1;
                let spec = MarketHttpSpec {
                    api: StockProgramTrades::API_ID,
                    body: self.body.clone(),
                    continue_key: Some(next),
                    priority: Priority::ScreenBulk,
                    pin_key: Some(answer.key),
                };
                JobStep::Call(spec)
            }
            Some(_) => {
                self.truncated = true;
                self.finish_day()
            }
            None => self.finish_day(),
        }
    }

    pub(super) fn on_day_error(&mut self, error: MarketQueryError) -> Result<String, MarketQueryError> {
        if self.past_checked > 0 {
            return self.finish_empty_today();
        }
        Err(error)
    }

    fn finish_with_more(&mut self, more: Option<(KeyId, String)>) -> JobStep {
        self.truncated = more.is_some();
        self.next_cursor = more
            .filter(|(_, next_key)| !next_key.is_empty())
            .map(|(key, next_key)| ProgramTradesCursor { date: self.active_date, pin: Some(key.to_base64url()), next_key }.encode());
        self.finish_day()
    }

    fn timeline(&mut self) -> browser_contract::ProgramTradeTimeline {
        browser_contract::ProgramTradeTimeline {
            symbol: browser_contract::SymbolCode(Symbol::Stock(self.stock).as_wire()),
            points: std::mem::take(&mut self.points),
            skipped_rows: self.skipped_rows,
            date: (self.active_date != self.today).then(|| self.active_date.yyyymmdd()),
            truncated: self.truncated.then_some(true),
            next_cursor: self.next_cursor.take(),
        }
    }

    fn finish_day(&mut self) -> JobStep {
        if !self.points.is_empty() || !self.walks_past_days {
            let timeline = self.timeline();
            return JobStep::Done(encode_json(&timeline));
        }
        if self.past_checked == 0 {
            self.today_skipped = self.skipped_rows;
        }
        if self.past_checked >= MAX_PAST_PROGRAM_DAYS {
            return JobStep::Done(self.finish_empty_today());
        }
        let mut candidate = self.active_date;
        loop {
            candidate = candidate.add_days(-1);
            if !matches!(candidate.weekday(), Weekday::Sat | Weekday::Sun) {
                break;
            }
        }
        self.past_checked += 1;
        self.active_date = candidate;
        self.page_index = 0;
        self.seen_keys.clear();
        self.points.clear();
        self.skipped_rows = 0;
        self.truncated = false;
        self.next_cursor = None;
        let Ok(body) = serde_json::to_string(&StockProgramTrades::new(self.stock, candidate)) else {
            return JobStep::Done(self.finish_empty_today());
        };
        self.body = body.clone();
        let spec = MarketHttpSpec {
            api: StockProgramTrades::API_ID,
            body,
            continue_key: None,
            priority: Priority::Screen,
            pin_key: None,
        };
        JobStep::Call(spec)
    }

    fn finish_empty_today(&mut self) -> Result<String, MarketQueryError> {
        let timeline = browser_contract::ProgramTradeTimeline {
            symbol: browser_contract::SymbolCode(Symbol::Stock(self.stock).as_wire()),
            points: Vec::new(),
            skipped_rows: self.today_skipped,
            date: None,
            truncated: None,
            next_cursor: None,
        };
        encode_json(&timeline)
    }
}

fn is_empty_day_summary(row: &DaySummaryRow) -> bool {
    let DaySummaryRow { price_won, base_won, open_won, high_won, low_won, volume, trade_value_won, at } = row;
    price_won.is_none()
        && base_won.is_none()
        && open_won.is_none()
        && high_won.is_none()
        && low_won.is_none()
        && volume.is_none()
        && trade_value_won.is_none()
        && at.is_none()
}

fn is_empty_order_book(book: &browser_contract::OrderBook) -> bool {
    book.asks.is_empty()
        && book.bids.is_empty()
        && book.total_ask_quantity == 0
        && book.total_bid_quantity == 0
        && book.after_hours_ask_quantity.unwrap_or(0) == 0
        && book.after_hours_bid_quantity.unwrap_or(0) == 0
        && book.expected.is_none()
}

pub(super) fn parse_stock(raw: &str) -> Result<StockCode, MarketQueryError> {
    match Symbol::parse(raw).map_err(|_| MarketQueryError::InvalidRequest)? {
        Symbol::Stock(stock) => Ok(stock),
        Symbol::Index(_) => Err(MarketQueryError::InvalidRequest),
    }
}

fn passes_min_won(row: &browser_contract::TradePrint, min_won: u64) -> bool {
    min_won == 0 || row.price.saturating_mul(row.quantity.unsigned_abs()) >= min_won
}

fn parse_hms(time: &str) -> Option<u32> {
    let bytes = time.as_bytes();
    if bytes.len() != 8 || bytes[2] != b':' || bytes[5] != b':' {
        return None;
    }
    let hour: u32 = time[0..2].parse().ok()?;
    let minute: u32 = time[3..5].parse().ok()?;
    let second: u32 = time[6..8].parse().ok()?;
    (hour < 24 && minute < 60 && second < 60).then_some(hour * 3600 + minute * 60 + second)
}
