use std::borrow::Cow;

use serde::Deserialize;
use serde_json::value::RawValue;

pub(crate) struct RealFrame<'a> {
    pub(crate) entries: Vec<RealEntry<'a>>,
    pub(crate) bad_entries: u64,
}

pub(crate) struct RealEntry<'a> {
    pub(crate) kind: Cow<'a, str>,
    pub(crate) item: Cow<'a, str>,
    values: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct RawFrame<'a> {
    #[serde(borrow, default)]
    data: Option<Vec<&'a RawValue>>,
}

#[derive(Deserialize)]
struct RawEntry<'a> {
    #[serde(rename = "type", borrow)]
    kind: Cow<'a, str>,
    #[serde(borrow)]
    item: Cow<'a, str>,
    #[serde(borrow, default)]
    values: Option<&'a RawValue>,
}

#[derive(Deserialize, Default)]
pub(crate) struct TradeFields<'a> {
    #[serde(rename = "20", borrow)]
    pub(crate) time: Option<Cow<'a, str>>,
    #[serde(rename = "10", borrow)]
    pub(crate) price: Option<Cow<'a, str>>,
    #[serde(rename = "15", borrow)]
    pub(crate) quantity: Option<Cow<'a, str>>,
    #[serde(rename = "14", borrow)]
    pub(crate) cumulative_value: Option<Cow<'a, str>>,
    #[serde(rename = "9081", borrow)]
    pub(crate) exchange: Option<Cow<'a, str>>,
}

impl<'a> RealEntry<'a> {
    pub(crate) fn trade_fields(&self) -> Option<TradeFields<'a>> {
        match self.values {
            Some(raw) => serde_json::from_str(raw.get()).ok(),
            None => Some(TradeFields::default()),
        }
    }

    pub(crate) fn values_text(&self) -> Option<&'a str> {
        self.values.map(RawValue::get)
    }
}

pub(crate) fn read_real_frame(text: &str) -> Result<RealFrame<'_>, serde_json::Error> {
    let raw: RawFrame<'_> = serde_json::from_str(text)?;
    let Some(data) = raw.data else {
        return Ok(RealFrame { entries: Vec::new(), bad_entries: 0 });
    };
    let mut entries = Vec::with_capacity(data.len());
    let mut bad_entries = 0u64;
    for raw_entry in data {
        match serde_json::from_str::<RawEntry<'_>>(raw_entry.get()) {
            Ok(entry) => entries.push(RealEntry { kind: entry.kind, item: entry.item, values: entry.values }),
            Err(_) => bad_entries += 1,
        }
    }
    Ok(RealFrame { entries, bad_entries })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ItemVenue {
    Combined,
    Nxt,
    Plain,
}

pub(crate) fn split_item(item: &str) -> (&str, ItemVenue) {
    if let Some(code) = item.strip_suffix("_AL") {
        (code, ItemVenue::Combined)
    } else if let Some(code) = item.strip_suffix("_NX") {
        (code, ItemVenue::Nxt)
    } else {
        (item, ItemVenue::Plain)
    }
}

pub(crate) fn unsigned_magnitude(text: &str) -> Option<&str> {
    let trimmed = text.trim();
    let magnitude = trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed);
    (!magnitude.is_empty()).then_some(magnitude)
}

pub(crate) fn seconds_of_day(text: &str) -> Option<u32> {
    let text = text.trim();
    if text.len() != 6 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let part = |range: std::ops::Range<usize>| text[range].parse::<u32>().ok();
    let (hour, minute, second) = (part(0..2)?, part(2..4)?, part(4..6)?);
    (hour < 24 && minute < 60 && second < 60).then_some(hour * 3600 + minute * 60 + second)
}

pub(crate) fn unsigned_quantity(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Some(0);
    }
    let magnitude = unsigned_magnitude(trimmed)?;
    if !magnitude.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    magnitude.parse().ok()
}
