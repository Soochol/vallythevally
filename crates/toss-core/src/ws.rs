use broker_core::account::stock_code;
use contract::SymbolCode;
use contract::feed::{BookLevel, BookState, FeedVenue, MAX_BOOK_LEVELS, PrintVenue, QuoteState, TradePrint, TradeSide};
use contract::gateway::{AccountUpdate, AccountUpdateOrder, AccountUpdateOrderState, OrderNo, OrderPrice, OrderSide};
use contract::ingest::MarketData;
use domain::Symbol;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::error::{TossError, classify_ws_error};
use crate::parse::{parse_decimal_u32, parse_decimal_u64, parse_iso8601_ms};

pub fn build_declare_message(account_seq: Option<i64>, trade_symbols: &[SymbolCode], orderbook_symbols: &[SymbolCode]) -> String {
    let mut entries: Vec<Value> = Vec::new();
    if let Some(seq) = account_seq {
        entries.push(json!({"type": "personal:order", "codes": [seq.to_string()]}));
    }
    if !trade_symbols.is_empty() {
        let codes: Vec<&str> = trade_symbols.iter().map(SymbolCode::as_str).collect();
        entries.push(json!({"type": "trade:kr", "codes": codes}));
    }
    if !orderbook_symbols.is_empty() {
        let codes: Vec<&str> = orderbook_symbols.iter().map(SymbolCode::as_str).collect();
        entries.push(json!({"type": "orderbook:kr", "codes": codes}));
    }
    serde_json::to_string(&entries).expect("구독 선언 배열은 JSON으로 직렬화된다")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TossRejectedTopic {
    pub target: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TossOrderEvent {
    pub event: String,
    pub account_seq: String,
    pub order_id: OrderNo,
    pub symbol: SymbolCode,
    pub side: OrderSide,
    pub price: OrderPrice,
    pub quantity: u32,
    pub filled_quantity: u32,
    pub remaining_quantity: u32,
    pub average_filled_price: Option<u32>,
    pub status: String,
    pub ordered_at_ms: i64,
}

impl TossOrderEvent {
    pub fn order_state(&self) -> AccountUpdateOrderState {
        match self.event.as_str() {
            "PENDING" => AccountUpdateOrderState::Accepted,
            "PARTIAL_FILL" | "FILL" => AccountUpdateOrderState::Filled,
            "CANCELING" | "REPLACING" => AccountUpdateOrderState::ChangeRequested,
            "CANCELED" => AccountUpdateOrderState::Cancelled,
            "REPLACED" => AccountUpdateOrderState::Amended,
            "REJECTED" | "CANCEL_REJECTED" | "REPLACE_REJECTED" => AccountUpdateOrderState::Rejected,
            _ => match self.status.as_str() {
                "PARTIAL_FILLED" | "FILLED" => AccountUpdateOrderState::Filled,
                "PENDING_CANCEL" | "PENDING_REPLACE" => AccountUpdateOrderState::ChangeRequested,
                "CANCELED" => AccountUpdateOrderState::Cancelled,
                "REPLACED" => AccountUpdateOrderState::Amended,
                "REJECTED" | "CANCEL_REJECTED" | "REPLACE_REJECTED" => AccountUpdateOrderState::Rejected,
                _ => AccountUpdateOrderState::Accepted,
            },
        }
    }

    pub fn to_account_update(&self) -> AccountUpdate {
        AccountUpdate::OrderChanged {
            order_no: Some(self.order_id.clone()),
            filled_quantity: (self.filled_quantity > 0).then_some(u64::from(self.filled_quantity)),
            order: Some(AccountUpdateOrder {
                order_no: self.order_id.clone(),
                original_order_no: None,
                symbol: self.symbol.clone(),
                side: self.side,
                price: self.price,
                quantity: self.quantity,
                remaining_quantity: self.remaining_quantity,
                state: self.order_state(),
                fill_price: self.average_filled_price,
                fill_no: None,
                credit: false,
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TossTradeTick {
    pub symbol: SymbolCode,
    pub price: u32,
    pub volume: u32,
    pub timestamp_ms: i64,
}

impl TossTradeTick {
    pub fn to_market_data(&self, previous_close: u32) -> Vec<MarketData> {
        let print = TradePrint {
            at_ms: self.timestamp_ms,
            price: self.price,
            quantity: self.volume,
            side: TradeSide::Unknown,
            venue: PrintVenue::Unknown,
            strength_centi: None,
            same_time_ratio_centi: None,
        };
        let quote = QuoteState {
            at_ms: self.timestamp_ms,
            price: self.price,
            previous_close,
            open: 0,
            high: 0,
            low: 0,
            volume: 0,
            traded_won: 0,
        };
        vec![
            MarketData::Trades { symbol: self.symbol.clone(), venue: FeedVenue::Combined, prints: vec![print] },
            MarketData::Quote { symbol: self.symbol.clone(), venue: FeedVenue::Combined, state: quote },
        ]
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TossOrderBook {
    pub symbol: SymbolCode,
    pub timestamp_ms: Option<i64>,
    pub asks: Vec<BookLevel>,
    pub bids: Vec<BookLevel>,
}

impl TossOrderBook {
    pub fn to_market_data(&self, fallback_at_ms: i64) -> MarketData {
        let mut asks = self.asks.clone();
        asks.sort_by_key(|level| level.price);
        asks.truncate(MAX_BOOK_LEVELS);
        let mut bids = self.bids.clone();
        bids.sort_by_key(|level| std::cmp::Reverse(level.price));
        bids.truncate(MAX_BOOK_LEVELS);
        let total_ask_quantity = asks.iter().map(|level| level.quantity).sum();
        let total_bid_quantity = bids.iter().map(|level| level.quantity).sum();
        MarketData::Book {
            symbol: self.symbol.clone(),
            venue: FeedVenue::Combined,
            state: BookState {
                at_ms: self.timestamp_ms.unwrap_or(fallback_at_ms),
                asks,
                bids,
                total_ask_quantity,
                total_bid_quantity,
                expected: None,
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TossWsFrame {
    Pong,
    Subscriptions { subscribed: Vec<String>, rejected: Vec<TossRejectedTopic> },
    Error { code: String, message: String },
    PersonalOrder(TossOrderEvent),
    Trade(TossTradeTick),
    OrderBook(TossOrderBook),
    Other,
}

impl TossWsFrame {
    pub fn parse(text: &str) -> TossWsFrame {
        parse_ws_frame(text)
    }

    pub fn classified_error(&self) -> Option<TossError> {
        match self {
            TossWsFrame::Error { code, message } => Some(classify_ws_error(code, message)),
            _ => None,
        }
    }
}

#[derive(Deserialize)]
struct RawEnvelope {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    topic: Option<String>,
    #[serde(default)]
    data: Option<Value>,
    #[serde(default)]
    subscribed: Option<Vec<String>>,
    #[serde(default)]
    rejected: Option<Vec<RawRejected>>,
    #[serde(default)]
    error: Option<RawError>,
}

#[derive(Deserialize)]
struct RawRejected {
    target: String,
    code: String,
    #[serde(default)]
    message: String,
}

#[derive(Deserialize)]
struct RawError {
    code: String,
    #[serde(default)]
    message: String,
}

#[derive(Deserialize)]
struct RawTradeData {
    price: String,
    volume: String,
    timestamp: String,
    currency: String,
}

#[derive(Deserialize)]
struct RawBookLevel {
    price: String,
    volume: String,
}

#[derive(Deserialize)]
struct RawOrderBookData {
    #[serde(default)]
    timestamp: Option<String>,
    currency: String,
    #[serde(default)]
    asks: Vec<RawBookLevel>,
    #[serde(default)]
    bids: Vec<RawBookLevel>,
}

#[derive(Deserialize)]
struct RawOrderExecution {
    #[serde(rename = "filledQuantity")]
    filled_quantity: String,
    #[serde(default, rename = "averageFilledPrice")]
    average_filled_price: Option<String>,
}

#[derive(Deserialize)]
struct RawOrderSnapshot {
    #[serde(rename = "orderId")]
    order_id: String,
    symbol: String,
    side: String,
    #[serde(rename = "orderType")]
    order_type: String,
    status: String,
    #[serde(default)]
    price: Option<String>,
    quantity: String,
    currency: String,
    #[serde(rename = "orderedAt")]
    ordered_at: String,
    execution: RawOrderExecution,
}

#[derive(Deserialize)]
struct RawOrderEventData {
    event: String,
    #[serde(rename = "accountSeq")]
    account_seq: String,
    order: RawOrderSnapshot,
}

fn is_kr_stock(symbol: &SymbolCode) -> bool {
    matches!(Symbol::parse(symbol.as_str()), Ok(Symbol::Stock(_)))
}

fn parse_trade_message(symbol_text: &str, data: Value) -> Option<TossTradeTick> {
    let symbol = stock_code(symbol_text).ok()?;
    if !is_kr_stock(&symbol) {
        return None;
    }
    let raw: RawTradeData = serde_json::from_value(data).ok()?;
    if raw.currency != "KRW" {
        return None;
    }
    Some(TossTradeTick {
        symbol,
        price: parse_decimal_u32(&raw.price)?,
        volume: parse_decimal_u32(&raw.volume)?,
        timestamp_ms: parse_iso8601_ms(&raw.timestamp)?,
    })
}

fn parse_book_levels(levels: Vec<RawBookLevel>) -> Vec<BookLevel> {
    levels
        .into_iter()
        .filter_map(|level| {
            let price = parse_decimal_u32(&level.price)?;
            if price == 0 {
                return None;
            }
            let quantity = parse_decimal_u64(&level.volume)?;
            Some(BookLevel { price, quantity })
        })
        .collect()
}

fn parse_orderbook_message(symbol_text: &str, data: Value) -> Option<TossOrderBook> {
    let symbol = stock_code(symbol_text).ok()?;
    if !is_kr_stock(&symbol) {
        return None;
    }
    let raw: RawOrderBookData = serde_json::from_value(data).ok()?;
    if raw.currency != "KRW" {
        return None;
    }
    let timestamp_ms = raw.timestamp.as_deref().and_then(parse_iso8601_ms);
    let mut asks = parse_book_levels(raw.asks);
    asks.sort_by_key(|level| level.price);
    asks.truncate(MAX_BOOK_LEVELS);
    let mut bids = parse_book_levels(raw.bids);
    bids.sort_by_key(|level| std::cmp::Reverse(level.price));
    bids.truncate(MAX_BOOK_LEVELS);
    Some(TossOrderBook { symbol, timestamp_ms, asks, bids })
}

fn parse_order_message(data: Value) -> Option<TossOrderEvent> {
    let raw: RawOrderEventData = serde_json::from_value(data).ok()?;
    if raw.order.currency != "KRW" {
        return None;
    }
    let symbol = stock_code(&raw.order.symbol).ok()?;
    if !is_kr_stock(&symbol) {
        return None;
    }
    let order_id = OrderNo::parse(raw.order.order_id.trim()).ok()?;
    let side = match raw.order.side.as_str() {
        "BUY" => OrderSide::Buy,
        "SELL" => OrderSide::Sell,
        _ => return None,
    };
    let price = match raw.order.order_type.as_str() {
        "MARKET" => OrderPrice::Market,
        "LIMIT" => OrderPrice::Limit { price: parse_decimal_u32(raw.order.price.as_deref()?)? },
        _ => return None,
    };
    let quantity = parse_decimal_u32(&raw.order.quantity)?;
    let filled_quantity = parse_decimal_u32(&raw.order.execution.filled_quantity)?;
    let remaining_quantity = quantity.saturating_sub(filled_quantity);
    let average_filled_price = raw.order.execution.average_filled_price.as_deref().and_then(parse_decimal_u32);
    let ordered_at_ms = parse_iso8601_ms(&raw.order.ordered_at)?;
    Some(TossOrderEvent {
        event: raw.event,
        account_seq: raw.account_seq,
        order_id,
        symbol,
        side,
        price,
        quantity,
        filled_quantity,
        remaining_quantity,
        average_filled_price,
        status: raw.order.status,
        ordered_at_ms,
    })
}

pub fn parse_ws_frame(text: &str) -> TossWsFrame {
    let Ok(envelope) = serde_json::from_str::<RawEnvelope>(text) else {
        return TossWsFrame::Other;
    };
    match envelope.kind.as_str() {
        "pong" => TossWsFrame::Pong,
        "subscriptions" => TossWsFrame::Subscriptions {
            subscribed: envelope.subscribed.unwrap_or_default(),
            rejected: envelope
                .rejected
                .unwrap_or_default()
                .into_iter()
                .map(|item| TossRejectedTopic { target: item.target, code: item.code, message: item.message })
                .collect(),
        },
        "error" => match envelope.error {
            Some(err) => TossWsFrame::Error { code: err.code, message: err.message },
            None => TossWsFrame::Other,
        },
        "message" => {
            let (Some(topic), Some(data)) = (envelope.topic.as_deref(), envelope.data) else {
                return TossWsFrame::Other;
            };
            if let Some(symbol) = topic.strip_prefix("trade:kr:") {
                parse_trade_message(symbol, data).map_or(TossWsFrame::Other, TossWsFrame::Trade)
            } else if let Some(symbol) = topic.strip_prefix("orderbook:kr:") {
                parse_orderbook_message(symbol, data).map_or(TossWsFrame::Other, TossWsFrame::OrderBook)
            } else if topic.starts_with("personal:order:") {
                parse_order_message(data).map_or(TossWsFrame::Other, TossWsFrame::PersonalOrder)
            } else {
                TossWsFrame::Other
            }
        }
        _ => TossWsFrame::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::TossErrorCategory;

    fn sym(code: &str) -> SymbolCode {
        SymbolCode::parse(code).unwrap()
    }

    #[test]
    fn build_declare_message_omits_empty_groups_and_serializes_empty_array() {
        assert_eq!(build_declare_message(None, &[], &[]), "[]");

        let full: Value = serde_json::from_str(&build_declare_message(Some(3), &[sym("005930"), sym("000660")], &[sym("005930")])).unwrap();
        assert_eq!(full, json!([
            {"type": "personal:order", "codes": ["3"]},
            {"type": "trade:kr", "codes": ["005930", "000660"]},
            {"type": "orderbook:kr", "codes": ["005930"]}
        ]));

        let order_only: Value = serde_json::from_str(&build_declare_message(Some(7), &[], &[])).unwrap();
        assert_eq!(order_only, json!([{"type": "personal:order", "codes": ["7"]}]));
    }

    #[test]
    fn pong_subscriptions_and_error_frames_parse_and_classify_cleanly() {
        assert_eq!(parse_ws_frame(r#"{"type":"pong"}"#), TossWsFrame::Pong);

        let ack = parse_ws_frame(r#"{"type":"subscriptions","id":"req-2","subscribed":["trade:kr:005930","personal:order:3"],"rejected":[{"target":"trade:kr:999999","code":"stock-not-found","message":"없는 종목"}]}"#);
        assert_eq!(
            ack,
            TossWsFrame::Subscriptions {
                subscribed: vec!["trade:kr:005930".into(), "personal:order:3".into()],
                rejected: vec![TossRejectedTopic { target: "trade:kr:999999".into(), code: "stock-not-found".into(), message: "없는 종목".into() }],
            }
        );

        let revoked = parse_ws_frame(r#"{"type":"error","error":{"code":"auth-revoked","message":"token is no longer valid"}}"#);
        assert_eq!(revoked.classified_error().unwrap().category, TossErrorCategory::AuthRevoked);

        let shutdown = parse_ws_frame(r#"{"type":"error","error":{"code":"server-shutdown","message":"restarting"}}"#);
        assert_eq!(shutdown.classified_error().unwrap().category, TossErrorCategory::Transient);

        let limited = parse_ws_frame(r#"{"type":"error","error":{"code":"rate-limit-exceeded","message":"too fast"}}"#);
        assert_eq!(limited.classified_error().unwrap().category, TossErrorCategory::RateLimited);

        let too_many = parse_ws_frame(r#"{"type":"error","error":{"code":"too-many-topics","message":"over 100"}}"#);
        assert_eq!(too_many.classified_error().unwrap().category, TossErrorCategory::BusinessRejected);
    }

    #[test]
    fn trade_frame_emits_combined_trades_and_quote_with_unknown_side_and_venue() {
        let frame = parse_ws_frame(r#"{"type":"message","topic":"trade:kr:005930","data":{"price":"72000","volume":"120","timestamp":"2026-03-25T09:30:42.500+09:00","currency":"KRW"}}"#);
        let TossWsFrame::Trade(tick) = frame else { panic!("expected trade frame") };
        let items = tick.to_market_data(71_000);
        assert_eq!(items.len(), 2);
        let expected_ms = parse_iso8601_ms("2026-03-25T09:30:42.500+09:00").unwrap();
        assert_eq!(
            items[0],
            MarketData::Trades {
                symbol: sym("005930"),
                venue: FeedVenue::Combined,
                prints: vec![TradePrint { at_ms: expected_ms, price: 72_000, quantity: 120, side: TradeSide::Unknown, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None }],
            }
        );
        assert_eq!(
            items[1],
            MarketData::Quote {
                symbol: sym("005930"),
                venue: FeedVenue::Combined,
                state: QuoteState { at_ms: expected_ms, price: 72_000, previous_close: 71_000, open: 0, high: 0, low: 0, volume: 0, traded_won: 0 },
            }
        );
    }

    #[test]
    fn orderbook_frame_always_sorts_asks_ascending_and_bids_descending() {
        let descending_asks = r#"{"type":"message","topic":"orderbook:kr:005930","data":{"timestamp":"2026-03-25T09:30:00.123+09:00","currency":"KRW","asks":[{"price":"72300","volume":"30"},{"price":"72100","volume":"10"},{"price":"72200","volume":"20"}],"bids":[{"price":"71800","volume":"8"},{"price":"72000","volume":"15"},{"price":"71900","volume":"12"}]}}"#;
        let ascending_asks = r#"{"type":"message","topic":"orderbook:kr:005930","data":{"timestamp":null,"currency":"KRW","asks":[{"price":"72100","volume":"10"},{"price":"72200","volume":"20"},{"price":"72300","volume":"30"}],"bids":[{"price":"72000","volume":"15"},{"price":"71900","volume":"12"},{"price":"71800","volume":"8"}]}}"#;

        for (raw, fallback_ms, expect_ms) in [
            (descending_asks, 999, parse_iso8601_ms("2026-03-25T09:30:00.123+09:00").unwrap()),
            (ascending_asks, 999, 999),
        ] {
            let TossWsFrame::OrderBook(book) = parse_ws_frame(raw) else { panic!("expected orderbook") };
            let MarketData::Book { symbol, venue, state } = book.to_market_data(fallback_ms) else { panic!("expected book data") };
            assert_eq!((symbol, venue, state.at_ms), (sym("005930"), FeedVenue::Combined, expect_ms));
            assert_eq!(state.asks.iter().map(|l| l.price).collect::<Vec<_>>(), vec![72_100, 72_200, 72_300]);
            assert_eq!(state.bids.iter().map(|l| l.price).collect::<Vec<_>>(), vec![72_000, 71_900, 71_800]);
            assert_eq!((state.total_ask_quantity, state.total_bid_quantity), (60, 35));
        }
    }

    #[test]
    fn personal_order_events_map_every_lifecycle_state_to_account_update() {
        let cases = [
            ("PENDING", "PENDING", "0", None, AccountUpdateOrderState::Accepted, 10),
            ("PARTIAL_FILL", "PARTIAL_FILLED", "4", Some("70000"), AccountUpdateOrderState::Filled, 6),
            ("FILL", "FILLED", "10", Some("70100"), AccountUpdateOrderState::Filled, 0),
            ("CANCELED", "CANCELED", "0", None, AccountUpdateOrderState::Cancelled, 10),
            ("REPLACED", "REPLACED", "0", None, AccountUpdateOrderState::Amended, 10),
            ("REJECTED", "REJECTED", "0", None, AccountUpdateOrderState::Rejected, 10),
        ];
        for (event, status, filled, avg, expected_state, expected_remaining) in cases {
            let avg_json = avg.map_or_else(|| "null".to_owned(), |value| format!("\"{value}\""));
            let raw = format!(
                r#"{{"type":"message","topic":"personal:order:3","data":{{"event":"{event}","accountSeq":"3","order":{{"orderId":"ord_long_id_001","symbol":"005930","side":"BUY","orderType":"LIMIT","timeInForce":"DAY","status":"{status}","price":"70000","quantity":"10","orderAmount":null,"currency":"KRW","orderedAt":"2026-06-23T09:30:00.000+09:00","canceledAt":null,"execution":{{"filledQuantity":"{filled}","averageFilledPrice":{avg_json},"filledAmount":"0","commission":"0","tax":"0","settlementDate":null}}}}}}}}"#
            );
            let TossWsFrame::PersonalOrder(order_event) = parse_ws_frame(&raw) else { panic!("expected order event for {event}") };
            let AccountUpdate::OrderChanged { order_no, filled_quantity, order } = order_event.to_account_update() else { panic!("expected OrderChanged") };
            let order = order.unwrap();
            assert_eq!(order_no.unwrap().as_str(), "ord_long_id_001");
            assert_eq!(order.state, expected_state, "{event}");
            assert_eq!(order.remaining_quantity, expected_remaining, "{event}");
            assert_eq!(filled_quantity, (order_event.filled_quantity > 0).then_some(u64::from(order_event.filled_quantity)), "{event}");
            assert_eq!(order.fill_price, avg.map(|v| v.parse::<u32>().unwrap()), "{event}");
        }
    }
}
