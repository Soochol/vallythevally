use std::borrow::Cow;

use domain::StockCode;
use serde::Deserialize;
use server::shared_data::{WHALE_MIN_AMOUNT_WON, WhaleLogSide, WhaleLogVenue};

use crate::shared::live_tap::seconds_of_day;

const TRADE_TYPE: &str = "0B";
const COMBINED_SUFFIX: &str = "_AL";

pub fn mentions_whale_trade_type(text: &str) -> bool {
    text.contains("\"0B\"")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawWhaleTrade<'a> {
    pub symbol: &'a str,
    pub sec: u32,
    pub side: WhaleLogSide,
    pub price_won: i64,
    pub qty: u64,
    pub amount_won: i64,
    pub venue: WhaleLogVenue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseOutcome<'a> {
    Whale(RawWhaleTrade<'a>),
    BelowThreshold,
    Unsigned,
    Skipped,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Reading {
    pub whales: u64,
    pub below_threshold: u64,
    pub unsigned: u64,
    pub skipped: u64,
}

#[derive(Deserialize)]
struct Frame<'a> {
    #[serde(borrow, default)]
    data: Vec<Entry<'a>>,
}

#[derive(Deserialize)]
struct Entry<'a> {
    #[serde(rename = "type", borrow, default)]
    kind: Cow<'a, str>,
    #[serde(borrow, default)]
    item: Cow<'a, str>,
    #[serde(borrow, default)]
    values: Values<'a>,
}

#[derive(Deserialize, Default)]
struct Values<'a> {
    #[serde(rename = "20", borrow)]
    time: Option<Cow<'a, str>>,
    #[serde(rename = "10", borrow)]
    price: Option<Cow<'a, str>>,
    #[serde(rename = "15", borrow)]
    quantity: Option<Cow<'a, str>>,
    #[serde(rename = "9081", borrow)]
    exchange: Option<Cow<'a, str>>,
}

pub fn read_whales(text: &str, mut sink: impl FnMut(RawWhaleTrade<'_>)) -> Result<Reading, serde_json::Error> {
    let frame: Frame<'_> = serde_json::from_str(text)?;
    let mut reading = Reading::default();
    for entry in &frame.data {
        if entry.kind.as_ref() != TRADE_TYPE {
            continue;
        }
        match whale_from_fields(
            entry.item.as_ref(),
            entry.values.time.as_deref(),
            entry.values.price.as_deref(),
            entry.values.quantity.as_deref(),
            entry.values.exchange.as_deref(),
        ) {
            ParseOutcome::Whale(trade) => {
                reading.whales += 1;
                sink(trade);
            }
            ParseOutcome::BelowThreshold => reading.below_threshold += 1,
            ParseOutcome::Unsigned => reading.unsigned += 1,
            ParseOutcome::Skipped => reading.skipped += 1,
        }
    }
    Ok(reading)
}

pub(crate) fn whale_from_fields<'a>(
    item: &'a str,
    time: Option<&str>,
    price: Option<&str>,
    quantity: Option<&str>,
    exchange: Option<&str>,
) -> ParseOutcome<'a> {
    let Some(symbol) = item.strip_suffix(COMBINED_SUFFIX) else {
        return ParseOutcome::Skipped;
    };
    if StockCode::parse(symbol).is_err() {
        return ParseOutcome::Skipped;
    }
    let Some(sec) = time.and_then(seconds_of_day) else {
        return ParseOutcome::Skipped;
    };
    let Some(price_won) = price.and_then(price_of) else {
        return ParseOutcome::Skipped;
    };
    let (side, qty) = match quantity.map(signed_quantity) {
        Some(QuantityParse::Signed(side, qty)) => (side, qty),
        Some(QuantityParse::Unsigned) => return ParseOutcome::Unsigned,
        Some(QuantityParse::Invalid) | None => return ParseOutcome::Skipped,
    };
    let qty_i64 = i64::try_from(qty).unwrap_or(i64::MAX);
    let amount_won = price_won.saturating_mul(qty_i64);
    if amount_won < WHALE_MIN_AMOUNT_WON {
        return ParseOutcome::BelowThreshold;
    }
    let venue = match exchange.map(str::trim) {
        Some("KRX") => WhaleLogVenue::Krx,
        Some("NXT") => WhaleLogVenue::Nxt,
        _ => WhaleLogVenue::Combined,
    };
    ParseOutcome::Whale(RawWhaleTrade { symbol, sec, side, price_won, qty, amount_won, venue })
}

fn price_of(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    let magnitude = trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed);
    if magnitude.is_empty() || !magnitude.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let price = magnitude.parse::<i64>().ok()?;
    (price > 0).then_some(price)
}

enum QuantityParse {
    Signed(WhaleLogSide, u64),
    Unsigned,
    Invalid,
}

fn signed_quantity(text: &str) -> QuantityParse {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return QuantityParse::Invalid;
    }
    let (side, rest) = if let Some(rest) = trimmed.strip_prefix('+') {
        (Some(WhaleLogSide::Buy), rest)
    } else if let Some(rest) = trimmed.strip_prefix('-') {
        (Some(WhaleLogSide::Sell), rest)
    } else {
        (None, trimmed)
    };
    if rest.is_empty() || !rest.bytes().all(|byte| byte.is_ascii_digit()) {
        return QuantityParse::Invalid;
    }
    let Ok(qty) = rest.parse::<u64>() else {
        return QuantityParse::Invalid;
    };
    if qty == 0 {
        return QuantityParse::Invalid;
    }
    match side {
        Some(side) => QuantityParse::Signed(side, qty),
        None => QuantityParse::Unsigned,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_signed_whale_trades_and_excludes_unsigned_and_small_trades() {
        let frame = r#"{"trnm":"REAL","data":[
            {"type":"0B","item":"005930_AL","values":{"20":"090012","10":"+78200","15":"+1500","9081":"KRX"}},
            {"type":"0B","item":"000660_AL","values":{"20":"090013","10":"-200000","15":"-100","9081":"NXT"}},
            {"type":"0B","item":"005930_AL","values":{"20":"090014","10":"78200","15":"2000","9081":"KRX"}},
            {"type":"0B","item":"005930_AL","values":{"20":"090015","10":"+78200","15":"+50","9081":"KRX"}},
            {"type":"0B","item":"035420_AL","values":{"20":"090016","10":"250000","15":"+40"}},
            {"type":"0B","item":"005930","values":{"20":"090017","10":"+78200","15":"+500"}},
            {"type":"0D","item":"005930_AL","values":{"21":"090018"}}
        ]}"#;
        let mut seen = Vec::new();
        let reading = read_whales(frame, |trade| {
            seen.push((trade.symbol.to_owned(), trade.sec, trade.side, trade.price_won, trade.qty, trade.amount_won, trade.venue));
        })
        .unwrap();
        assert_eq!(
            seen,
            vec![
                ("005930".to_owned(), 32_412, WhaleLogSide::Buy, 78_200, 1_500, 117_300_000, WhaleLogVenue::Krx),
                ("000660".to_owned(), 32_413, WhaleLogSide::Sell, 200_000, 100, 20_000_000, WhaleLogVenue::Nxt),
                ("035420".to_owned(), 32_416, WhaleLogSide::Buy, 250_000, 40, 10_000_000, WhaleLogVenue::Combined),
            ]
        );
        assert_eq!(reading, Reading { whales: 3, below_threshold: 1, unsigned: 1, skipped: 1 });
    }

    #[test]
    fn cheap_prefilter_matches_only_trade_frames() {
        assert!(mentions_whale_trade_type(r#"{"data":[{"type":"0B"}]}"#));
        assert!(!mentions_whale_trade_type(r#"{"data":[{"type":"0D"}]}"#));
        assert!(!mentions_whale_trade_type(r#"{"data":[{"type":"0J"}]}"#));
    }
}
