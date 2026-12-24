use domain::StockCode;

use crate::shared::minute::read::Exchange;
use crate::shared::real_frame::{ItemVenue, TradeFields, seconds_of_day, split_item};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RawPrice<'a> {
    pub(crate) code: &'a str,
    pub(crate) sec: u32,
    pub(crate) current_won: u64,
    pub(crate) base_won: u64,
    pub(crate) day_volume: u64,
    pub(crate) open_won: Option<u64>,
    pub(crate) high_won: Option<u64>,
    pub(crate) low_won: Option<u64>,
    pub(crate) traded_million_won: Option<u64>,
    pub(crate) exchange: Exchange,
}

pub(crate) fn price_from_fields<'a>(item: &'a str, fields: &TradeFields<'_>) -> Option<RawPrice<'a>> {
    let (code, ItemVenue::Combined) = split_item(item) else {
        return None;
    };
    StockCode::parse(code).ok()?;
    magnitude(fields.quantity.as_deref()?).filter(|quantity| *quantity > 0)?;
    let sec = seconds_of_day(fields.time.as_deref()?)?;
    let current_won = magnitude(fields.price.as_deref()?).filter(|won| *won > 0)?;
    let base_won = previous_close(current_won, fields.change.as_deref()?)?;
    let day_volume = magnitude(fields.cumulative_volume.as_deref()?)?;
    let session_price = |text: Option<&str>| text.and_then(magnitude).filter(|won| *won > 0);
    let exchange = match fields.exchange.as_deref().map(str::trim) {
        Some("KRX") => Exchange::Krx,
        Some("NXT") => Exchange::Nxt,
        _ => Exchange::Unstated,
    };
    Some(RawPrice {
        code,
        sec,
        current_won,
        base_won,
        day_volume,
        open_won: session_price(fields.open.as_deref()),
        high_won: session_price(fields.high.as_deref()),
        low_won: session_price(fields.low.as_deref()),
        traded_million_won: fields.cumulative_value.as_deref().and_then(magnitude),
        exchange,
    })
}

fn magnitude(text: &str) -> Option<u64> {
    text.trim().trim_start_matches(['+', '-']).parse().ok()
}

fn previous_close(current_won: u64, change: &str) -> Option<u64> {
    let amount = magnitude(change)?;
    let base = if change.trim().starts_with('-') { current_won.checked_add(amount) } else { current_won.checked_sub(amount) };
    base.filter(|won| *won > 0)
}
