use domain::StockCode;

use crate::shared::real_frame::{EntryValues, ItemVenue, TradeFields, for_each_real_entry, seconds_of_day, split_item, unsigned_magnitude};

const TRADE_TYPE: &str = "0B";

pub fn mentions_trade_type(text: &str) -> bool {
    text.contains("\"0B\"")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawTrade<'a> {
    pub code: &'a str,
    pub sec: u32,
    pub price: u64,
    pub quantity: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Reading {
    pub trades: u64,
    pub skipped: u64,
}

pub fn read_trades(text: &str, mut sink: impl FnMut(RawTrade<'_>)) -> Result<Reading, serde_json::Error> {
    let mut reading = Reading::default();
    let bad_entries = for_each_real_entry::<TradeFields<'_>, _, _>(
        text,
        |kind, _| kind == TRADE_TYPE,
        |_, item, entry_values| {
            let values = match entry_values {
                EntryValues::Parsed(values) => values,
                EntryValues::Missing => TradeFields::default(),
                EntryValues::Malformed => {
                    reading.skipped += 1;
                    return;
                }
            };
            match trade_from_fields(item, values.time.as_deref(), values.price.as_deref(), values.quantity.as_deref()) {
                Some(trade) => {
                    reading.trades += 1;
                    sink(trade);
                }
                None => reading.skipped += 1,
            }
        },
    )?;
    reading.skipped += bad_entries;
    Ok(reading)
}

pub(crate) fn trade_from_fields<'a>(
    item: &'a str,
    time: Option<&str>,
    price: Option<&str>,
    quantity: Option<&str>,
) -> Option<RawTrade<'a>> {
    let (code, ItemVenue::Combined) = split_item(item) else {
        return None;
    };
    if StockCode::parse(code).is_err() {
        return None;
    }
    let sec = seconds_of_day(time?)?;
    let price = price_of(price?)?;
    let quantity = quantity_of(quantity?)?;
    Some(RawTrade { code, sec, price, quantity })
}

fn price_of(text: &str) -> Option<u64> {
    let magnitude = unsigned_magnitude(text)?;
    if !magnitude.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let price = magnitude.parse::<u64>().ok()?;
    (price > 0).then_some(price)
}

fn quantity_of(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let quantity = trimmed.parse::<i64>().ok()?;
    (quantity != 0).then_some(quantity)
}
