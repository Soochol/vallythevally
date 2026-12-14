use std::fmt;

use serde::Deserializer;
use serde::de::{IgnoredAny, MapAccess, Visitor};
use server::shared_data::{BOOK_DEPTH, BookLevel, BookRow};

use crate::shared::real_frame::{
    BorrowedKey, EntryValues, ItemVenue, LenientFieldStr, LenientMapVisitor, RealValues, for_each_real_entry, seconds_of_day, split_item, unsigned_quantity,
};

const QUOTE_TYPE: &str = "0D";

pub fn mentions_quote_type(text: &str) -> bool {
    text.contains("\"0D\"")
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Reading {
    pub books: u64,
    pub skipped: u64,
}

#[derive(Default)]
struct BookValues {
    sec: Option<u32>,
    asks: [BookLevel; BOOK_DEPTH],
    bids: [BookLevel; BOOK_DEPTH],
}

#[derive(Clone, Copy)]
enum LevelField {
    Price,
    Combined,
    Krx,
    Nxt,
}

fn classify_fid(key: &str) -> Option<(bool, usize, LevelField)> {
    let fid = match key.len() {
        2 | 4 if key.bytes().all(|byte| byte.is_ascii_digit()) => key.parse::<u16>().ok()?,
        _ => return None,
    };
    match fid {
        41..=50 => Some((true, usize::from(fid - 41), LevelField::Price)),
        51..=60 => Some((false, usize::from(fid - 51), LevelField::Price)),
        61..=70 => Some((true, usize::from(fid - 61), LevelField::Combined)),
        71..=80 => Some((false, usize::from(fid - 71), LevelField::Combined)),
        6044..=6053 => Some((true, usize::from(fid - 6044), LevelField::Krx)),
        6054..=6063 => Some((false, usize::from(fid - 6054), LevelField::Krx)),
        6066..=6075 => Some((true, usize::from(fid - 6066), LevelField::Nxt)),
        6076..=6085 => Some((false, usize::from(fid - 6076), LevelField::Nxt)),
        _ => None,
    }
}

impl<'de> RealValues<'de> for BookValues {
    fn deserialize_values<D: Deserializer<'de>>(deserializer: D) -> Result<EntryValues<Self>, D::Error> {
        struct ValuesVisitor;

        impl<'de> Visitor<'de> for ValuesVisitor {
            type Value = Option<BookValues>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a map of Kiwoom quote fields")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Option<BookValues>, A::Error> {
                let mut sec = None;
                let mut asks = [BookLevel::default(); BOOK_DEPTH];
                let mut bids = [BookLevel::default(); BOOK_DEPTH];
                let mut wrong_type = false;
                while let Some(BorrowedKey(key)) = map.next_key::<BorrowedKey<'de>>()? {
                    if key.as_ref() == "21" {
                        match map.next_value::<LenientFieldStr<'de>>()? {
                            LenientFieldStr::Str(value) => sec = seconds_of_day(value.as_ref()),
                            LenientFieldStr::Absent => {}
                            LenientFieldStr::WrongType => wrong_type = true,
                        }
                    } else if let Some((is_ask, index, field)) = classify_fid(key.as_ref()) {
                        let parsed = match map.next_value::<LenientFieldStr<'de>>()? {
                            LenientFieldStr::Str(value) => unsigned_quantity(value.as_ref()).unwrap_or(0),
                            LenientFieldStr::Absent => 0,
                            LenientFieldStr::WrongType => {
                                wrong_type = true;
                                0
                            }
                        };
                        let level = if is_ask { &mut asks[index] } else { &mut bids[index] };
                        match field {
                            LevelField::Price => level.price = parsed,
                            LevelField::Combined => level.combined = parsed,
                            LevelField::Krx => level.krx = parsed,
                            LevelField::Nxt => level.nxt = parsed,
                        }
                    } else {
                        let _: IgnoredAny = map.next_value()?;
                    }
                }
                Ok(if wrong_type { None } else { Some(BookValues { sec, asks, bids }) })
            }
        }

        match deserializer.deserialize_any(LenientMapVisitor(ValuesVisitor))? {
            EntryValues::Parsed(Some(values)) => Ok(EntryValues::Parsed(values)),
            EntryValues::Parsed(None) | EntryValues::Malformed => Ok(EntryValues::Malformed),
            EntryValues::Missing => Ok(EntryValues::Missing),
        }
    }
}

pub fn read_books(text: &str, mut sink: impl FnMut(&str, &BookRow)) -> Result<Reading, serde_json::Error> {
    let mut reading = Reading::default();
    let bad_entries = for_each_real_entry::<BookValues, _, _>(
        text,
        |kind, _| kind == QUOTE_TYPE,
        |_, item, entry_values| {
            let values = match entry_values {
                EntryValues::Parsed(values) => values,
                EntryValues::Missing => BookValues::default(),
                EntryValues::Malformed => {
                    reading.skipped += 1;
                    return;
                }
            };
            match book_of(item, &values) {
                Some((code, row)) => {
                    reading.books += 1;
                    sink(code, &row);
                }
                None => reading.skipped += 1,
            }
        },
    )?;
    reading.skipped += bad_entries;
    Ok(reading)
}

fn book_of<'a>(item: &'a str, values: &BookValues) -> Option<(&'a str, BookRow)> {
    let (code, ItemVenue::Combined) = split_item(item) else {
        return None;
    };
    domain::StockCode::parse(code).ok()?;
    let sec = values.sec?;
    Some((code, BookRow { sec, asks: values.asks, bids: values.bids }))
}

#[cfg(test)]
mod tests {
    use std::borrow::Cow;

    use serde::Deserialize;

    use super::*;

    #[derive(Deserialize)]
    #[serde(transparent)]
    struct BorrowedStr<'a>(#[serde(borrow)] Cow<'a, str>);

    #[test]
    fn the_cheap_check_passes_only_order_book_frames() {
        assert!(mentions_quote_type(r#"{"data":[{"type":"0D"}]}"#));
        assert!(!mentions_quote_type(r#"{"data":[{"type":"0B"}]}"#));
        assert!(!mentions_quote_type(r#"{"data":[{"type":"0J"}]}"#));
    }

    #[test]
    fn rejects_empty_code_with_combined_suffix_and_invalid_clock() {
        let frame = r#"{"trnm":"REAL","data":[
            {"type":"0D","item":"_AL","values":{"21":"090000"}},
            {"type":"0D","item":"005930_AL","values":{"21":"240000"}},
            {"type":"0D","item":"005930_AL","values":{"21":"096000"}}
        ]}"#;
        let reading = read_books(frame, |_, _| panic!("유효한 호가가 없다")).unwrap();
        assert_eq!(reading, Reading { books: 0, skipped: 3 });
    }

    #[test]
    fn borrows_unescaped_strings_and_still_reads_escaped_values() {
        let borrowed: BorrowedStr<'_> = serde_json::from_str(r#""+10100""#).unwrap();
        assert!(matches!(borrowed.0, Cow::Borrowed("+10100")));
        let escaped: BorrowedStr<'_> = serde_json::from_str(r#""\u002b10100""#).unwrap();
        assert!(matches!(escaped.0, Cow::Owned(ref text) if text == "+10100"));

        let frame = r#"{"trnm":"REAL","data":[{"type":"0D","item":"005930_AL","values":{"21":"\u003090159","41":"\u002b10100","61":"12"}}]}"#;
        let mut seen = Vec::new();
        let reading = read_books(frame, |code, row| seen.push((code.to_owned(), *row))).unwrap();
        assert_eq!(reading, Reading { books: 1, skipped: 0 });
        assert_eq!(seen[0].0, "005930");
        assert_eq!(seen[0].1.sec, 9 * 3600 + 60 + 59);
        assert_eq!(seen[0].1.asks[0].price, 10_100);
        assert_eq!(seen[0].1.asks[0].combined, 12);
    }
}
