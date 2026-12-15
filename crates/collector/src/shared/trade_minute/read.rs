use domain::StockCode;

use crate::shared::real_frame::{ItemVenue, seconds_of_day, split_item, unsigned_magnitude};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawTrade<'a> {
    pub code: &'a str,
    pub sec: u32,
    pub price: u64,
    pub quantity: i64,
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
