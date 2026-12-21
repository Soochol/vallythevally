pub mod bars;
pub mod intraday;
pub mod investors;
pub mod news;
pub mod quotes;
pub mod rollup;
pub mod themes;

#[cfg(test)]
mod tests;

use domain::{KstDate, StockCode, TimeOfDay, Venue};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::api_id::ApiId;
use crate::wire::{WireError, signed};

pub trait MarketRequest: Serialize + Send + Sync {
    const API_ID: ApiId;
    type Response: DeserializeOwned;

    fn answers(&self, _: &Self::Response) -> bool {
        true
    }
}

pub const WON_PER_MILLION: i64 = 1_000_000;
pub const WON_PER_MILLION_U64: u64 = WON_PER_MILLION as u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct MillionWon(pub u64);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnreadableRow {
    pub dt: String,
    pub reason: WireError,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldError {
    pub field: &'static str,
    pub reason: WireError,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PageDays<T> {
    pub rows: Vec<(KstDate, Result<T, FieldError>)>,
    pub undated: Vec<UnreadableRow>,
}

impl<T> PageDays<T> {
    pub fn oldest(&self) -> Option<KstDate> {
        self.rows.iter().map(|(day, _)| *day).min()
    }
}

pub trait DayPage: PartialEq {
    type Day;
    fn days(&self) -> PageDays<Self::Day>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedRows<T> {
    pub rows: Vec<T>,
    pub skipped: u32,
}

pub const fn exchange_code(venue: Venue) -> &'static str {
    match venue {
        Venue::Krx => "1",
        Venue::Nxt => "2",
        Venue::Combined => "3",
    }
}

pub fn optional<T>(s: &str, parse: fn(&str) -> Result<T, WireError>) -> Result<Option<T>, WireError> {
    if s.trim().is_empty() { Ok(None) } else { parse(s.trim()).map(Some) }
}

pub fn decimal(s: &str) -> Result<f64, WireError> {
    s.trim().parse::<f64>().ok().filter(|x| x.is_finite()).ok_or_else(|| WireError(format!("소수가 아닙니다: {s:?}")))
}

pub fn without_commas(s: &str) -> String {
    s.chars().filter(|c| *c != ',').collect()
}

pub fn signed_decimal(s: &str) -> Result<f64, WireError> {
    let text = without_commas(s);
    let magnitude = decimal(text.trim().trim_start_matches(['+', '-']))?;
    Ok(if text.trim().starts_with('-') { -magnitude } else { magnitude })
}

pub fn signed_i32(s: &str) -> Result<i32, WireError> {
    i32::try_from(signed(s)?).map_err(|_| WireError(format!("값이 너무 큽니다: {s:?}")))
}

pub fn million_won(s: &str) -> Result<i64, WireError> {
    signed(s)?.checked_mul(WON_PER_MILLION).ok_or_else(|| WireError(format!("금액이 너무 큽니다: {s:?}")))
}

pub fn shares(s: &str) -> Result<u64, WireError> {
    s.trim().strip_prefix('+').unwrap_or(s.trim()).parse().map_err(|_| WireError(format!("주식 수가 아닙니다: {s:?}")))
}

pub fn clock_text(s: &str) -> Result<String, WireError> {
    let valid = s.len() == 6 && s.is_ascii() && s.bytes().all(|b| b.is_ascii_digit());
    let n = |r: std::ops::Range<usize>| s[r].parse::<u32>().unwrap_or(99);
    if valid && TimeOfDay::hms(n(0..2), n(2..4), n(4..6)).is_some() {
        Ok(format!("{}:{}:{}", &s[..2], &s[2..4], &s[4..]))
    } else {
        Err(WireError(format!("시각이 아닙니다: {s:?}")))
    }
}

pub fn strip_kiwoom_stock_code(raw: &str) -> Result<StockCode, WireError> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_suffix("_AL")
        .or_else(|| trimmed.strip_suffix("_NX"))
        .unwrap_or(trimmed);
    StockCode::parse(stripped).map_err(|e| WireError(format!("{e}: {raw:?}")))
}

pub fn field<T>(field: &'static str, kiwoom_field: &str, text: &str, parse: fn(&str) -> Result<T, WireError>) -> Result<T, FieldError> {
    parse(text).map_err(|e| FieldError { field, reason: WireError(format!("{kiwoom_field}: {e}")) })
}

pub fn optional_field<T: Default>(field: &'static str, kiwoom_field: &str, text: &str, parse: fn(&str) -> Result<T, WireError>) -> Result<T, FieldError> {
    optional(text, parse)
        .map(Option::unwrap_or_default)
        .map_err(|e| FieldError { field, reason: WireError(format!("{kiwoom_field}: {e}")) })
}

pub fn page_days<R, T>(rows: &[R], dt: impl Fn(&R) -> &str, read: impl Fn(KstDate, &R) -> Result<T, FieldError>) -> PageDays<T> {
    let (mut dated, mut undated) = (Vec::new(), Vec::new());
    for r in rows {
        match KstDate::parse_yyyymmdd(dt(r)) {
            Some(day) => dated.push((day, read(day, r))),
            None => undated.push(UnreadableRow { dt: dt(r).to_owned(), reason: WireError(format!("dt가 날짜가 아닙니다: {:?}", dt(r))) }),
        }
    }
    PageDays { rows: dated, undated }
}

pub fn collect_rows<R, T>(rows: &[R], read: impl Fn(&R) -> Result<T, WireError>) -> ParsedRows<T> {
    collect_rows_observing(rows, read, |_| {})
}

pub fn collect_rows_observing<R, T>(rows: &[R], read: impl Fn(&R) -> Result<T, WireError>, mut on_error: impl FnMut(&WireError)) -> ParsedRows<T> {
    let (mut parsed, mut skipped) = (Vec::new(), 0);
    for r in rows {
        match read(r) {
            Ok(row) => parsed.push(row),
            Err(reason) => {
                on_error(&reason);
                skipped += 1;
            }
        }
    }
    ParsedRows { rows: parsed, skipped }
}
