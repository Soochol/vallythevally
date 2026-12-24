use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt;
use std::marker::PhantomData;

use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::value::RawValue;

pub(crate) enum EntryValues<V> {
    Missing,
    Parsed(V),
    Malformed,
}

pub(crate) enum LenientFieldStr<'a> {
    Absent,
    Str(Cow<'a, str>),
    WrongType,
}

impl<'de> Deserialize<'de> for LenientFieldStr<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct StrVisitor;

        impl<'de> Visitor<'de> for StrVisitor {
            type Value = LenientFieldStr<'de>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a string, null, or ignored value")
            }

            fn visit_borrowed_str<E: serde::de::Error>(self, v: &'de str) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::Str(Cow::Borrowed(v)))
            }

            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::Str(Cow::Owned(v.to_owned())))
            }

            fn visit_string<E: serde::de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::Str(Cow::Owned(v)))
            }

            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::Absent)
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::Absent)
            }

            fn visit_some<D2: Deserializer<'de>>(self, deserializer: D2) -> Result<Self::Value, D2::Error> {
                deserializer.deserialize_any(self)
            }

            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::WrongType)
            }

            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::WrongType)
            }

            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::WrongType)
            }

            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(LenientFieldStr::WrongType)
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(LenientFieldStr::WrongType)
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(LenientFieldStr::WrongType)
            }
        }

        deserializer.deserialize_any(StrVisitor)
    }
}

#[derive(Deserialize)]
#[serde(transparent)]
pub(crate) struct BorrowedKey<'a>(#[serde(borrow)] pub(crate) Cow<'a, str>);

pub(crate) trait RealValues<'de>: Sized {
    fn deserialize_values<D: Deserializer<'de>>(deserializer: D) -> Result<EntryValues<Self>, D::Error>;
}

pub(crate) struct LenientMapVisitor<V>(pub(crate) V);

impl<'de, V: Visitor<'de>> Visitor<'de> for LenientMapVisitor<V> {
    type Value = EntryValues<V::Value>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.expecting(formatter)
    }

    fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
        self.0.visit_map(map).map(EntryValues::Parsed)
    }

    fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(EntryValues::Malformed)
    }

    fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(EntryValues::Malformed)
    }

    fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(EntryValues::Malformed)
    }

    fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(EntryValues::Malformed)
    }

    fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(EntryValues::Malformed)
    }

    fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
        Ok(EntryValues::Malformed)
    }

    fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
        Ok(EntryValues::Malformed)
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_any(self)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(EntryValues::Malformed)
    }
}

#[derive(Default)]
pub(crate) struct TradeFields<'a> {
    pub(crate) time: Option<Cow<'a, str>>,
    pub(crate) price: Option<Cow<'a, str>>,
    pub(crate) quantity: Option<Cow<'a, str>>,
    pub(crate) cumulative_value: Option<Cow<'a, str>>,
    pub(crate) exchange: Option<Cow<'a, str>>,
    pub(crate) change: Option<Cow<'a, str>>,
    pub(crate) cumulative_volume: Option<Cow<'a, str>>,
    pub(crate) open: Option<Cow<'a, str>>,
    pub(crate) high: Option<Cow<'a, str>>,
    pub(crate) low: Option<Cow<'a, str>>,
}

impl<'de> RealValues<'de> for TradeFields<'de> {
    fn deserialize_values<D: Deserializer<'de>>(deserializer: D) -> Result<EntryValues<Self>, D::Error> {
        struct FieldsVisitor;

        impl<'de> Visitor<'de> for FieldsVisitor {
            type Value = Option<TradeFields<'de>>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a map of Kiwoom trade fields")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut fields = TradeFields::default();
                let mut wrong_type = false;
                while let Some(BorrowedKey(key)) = map.next_key::<BorrowedKey<'de>>()? {
                    let price_only = match key.as_ref() {
                        "11" => Some(&mut fields.change),
                        "13" => Some(&mut fields.cumulative_volume),
                        "16" => Some(&mut fields.open),
                        "17" => Some(&mut fields.high),
                        "18" => Some(&mut fields.low),
                        _ => None,
                    };
                    if let Some(target) = price_only {
                        *target = match map.next_value::<LenientFieldStr<'de>>()? {
                            LenientFieldStr::Str(text) => Some(text),
                            LenientFieldStr::Absent | LenientFieldStr::WrongType => None,
                        };
                        continue;
                    }
                    let target = match key.as_ref() {
                        "20" => &mut fields.time,
                        "10" => &mut fields.price,
                        "15" => &mut fields.quantity,
                        "14" => &mut fields.cumulative_value,
                        "9081" => &mut fields.exchange,
                        _ => {
                            let _: IgnoredAny = map.next_value()?;
                            continue;
                        }
                    };
                    match map.next_value::<LenientFieldStr<'de>>()? {
                        LenientFieldStr::Absent => *target = None,
                        LenientFieldStr::Str(text) => *target = Some(text),
                        LenientFieldStr::WrongType => wrong_type = true,
                    }
                }
                Ok(if wrong_type { None } else { Some(fields) })
            }
        }

        match deserializer.deserialize_any(LenientMapVisitor(FieldsVisitor))? {
            EntryValues::Parsed(Some(fields)) => Ok(EntryValues::Parsed(fields)),
            EntryValues::Parsed(None) | EntryValues::Malformed => Ok(EntryValues::Malformed),
            EntryValues::Missing => Ok(EntryValues::Missing),
        }
    }
}

impl<'de> RealValues<'de> for HashMap<Cow<'de, str>, &'de RawValue> {
    fn deserialize_values<D: Deserializer<'de>>(deserializer: D) -> Result<EntryValues<Self>, D::Error> {
        struct RawMapVisitor;

        impl<'de> Visitor<'de> for RawMapVisitor {
            type Value = HashMap<Cow<'de, str>, &'de RawValue>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a map of Kiwoom flow values")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut out = HashMap::with_capacity(map.size_hint().unwrap_or(0));
                while let Some((BorrowedKey(key), value)) = map.next_entry::<BorrowedKey<'de>, &'de RawValue>()? {
                    out.insert(key, value);
                }
                Ok(out)
            }
        }

        deserializer.deserialize_any(LenientMapVisitor(RawMapVisitor))
    }
}

struct ValuesDeserSeed<V>(PhantomData<V>);

impl<V> Default for ValuesDeserSeed<V> {
    fn default() -> Self {
        Self(PhantomData)
    }
}

impl<'de, V: RealValues<'de>> DeserializeSeed<'de> for ValuesDeserSeed<V> {
    type Value = EntryValues<V>;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        V::deserialize_values(deserializer)
    }
}

struct EntrySeed<'s, V, W, H> {
    wants: &'s mut W,
    on_entry: &'s mut H,
    bad_entries: &'s mut u64,
    _marker: PhantomData<V>,
}

impl<'de, V, W, H> DeserializeSeed<'de> for EntrySeed<'_, V, W, H>
where
    V: RealValues<'de>,
    W: FnMut(&str, &str) -> bool,
    H: FnMut(&str, &str, EntryValues<V>),
{
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        struct EntryVisitor<'s, V, W, H> {
            wants: &'s mut W,
            on_entry: &'s mut H,
            bad_entries: &'s mut u64,
            _marker: PhantomData<V>,
        }

        impl<'de, V, W, H> Visitor<'de> for EntryVisitor<'_, V, W, H>
        where
            V: RealValues<'de>,
            W: FnMut(&str, &str) -> bool,
            H: FnMut(&str, &str, EntryValues<V>),
        {
            type Value = ();

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a Kiwoom REAL entry")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
                let mut kind: Option<Cow<'de, str>> = None;
                let mut item: Option<Cow<'de, str>> = None;
                let mut bad = false;
                let mut values: Option<EntryValues<V>> = None;
                let mut deferred_values: Option<&'de RawValue> = None;

                while let Some(BorrowedKey(key)) = map.next_key::<BorrowedKey<'de>>()? {
                    match key.as_ref() {
                        "type" => match map.next_value::<LenientFieldStr<'de>>()? {
                            LenientFieldStr::Str(text) => kind = Some(text),
                            LenientFieldStr::Absent | LenientFieldStr::WrongType => bad = true,
                        },
                        "item" => match map.next_value::<LenientFieldStr<'de>>()? {
                            LenientFieldStr::Str(text) => item = Some(text),
                            LenientFieldStr::Absent | LenientFieldStr::WrongType => bad = true,
                        },
                        "values" => {
                            if bad {
                                let _: IgnoredAny = map.next_value()?;
                            } else if let (Some(k), Some(i)) = (kind.as_deref(), item.as_deref()) {
                                if (self.wants)(k, i) {
                                    values = Some(map.next_value_seed(ValuesDeserSeed::<V>::default())?);
                                } else {
                                    let _: IgnoredAny = map.next_value()?;
                                }
                            } else {
                                deferred_values = Some(map.next_value::<&'de RawValue>()?);
                            }
                        }
                        _ => {
                            let _: IgnoredAny = map.next_value()?;
                        }
                    }
                }

                if bad {
                    *self.bad_entries += 1;
                    return Ok(());
                }
                let (Some(kind), Some(item)) = (kind, item) else {
                    *self.bad_entries += 1;
                    return Ok(());
                };
                if !(self.wants)(kind.as_ref(), item.as_ref()) {
                    return Ok(());
                }
                let resolved = match values {
                    Some(parsed) => parsed,
                    None => match deferred_values {
                        Some(raw) => match serde_json::from_str::<DeferredValues<V>>(raw.get()) {
                            Ok(DeferredValues(entry_values)) => entry_values,
                            Err(_) => EntryValues::Malformed,
                        },
                        None => EntryValues::Missing,
                    },
                };
                (self.on_entry)(kind.as_ref(), item.as_ref(), resolved);
                Ok(())
            }

            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<(), E> {
                *self.bad_entries += 1;
                Ok(())
            }

            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<(), E> {
                *self.bad_entries += 1;
                Ok(())
            }

            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<(), E> {
                *self.bad_entries += 1;
                Ok(())
            }

            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<(), E> {
                *self.bad_entries += 1;
                Ok(())
            }

            fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<(), E> {
                *self.bad_entries += 1;
                Ok(())
            }

            fn visit_none<E: serde::de::Error>(self) -> Result<(), E> {
                *self.bad_entries += 1;
                Ok(())
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<(), E> {
                *self.bad_entries += 1;
                Ok(())
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                *self.bad_entries += 1;
                Ok(())
            }
        }

        deserializer.deserialize_any(EntryVisitor {
            wants: self.wants,
            on_entry: self.on_entry,
            bad_entries: self.bad_entries,
            _marker: PhantomData,
        })
    }
}

struct DeferredValues<V>(EntryValues<V>);

impl<'de, V: RealValues<'de>> Deserialize<'de> for DeferredValues<V> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        V::deserialize_values(deserializer).map(DeferredValues)
    }
}

struct DataSeqSeed<'s, V, W, H> {
    wants: &'s mut W,
    on_entry: &'s mut H,
    bad_entries: &'s mut u64,
    _marker: PhantomData<V>,
}

impl<'de, V, W, H> DeserializeSeed<'de> for DataSeqSeed<'_, V, W, H>
where
    V: RealValues<'de>,
    W: FnMut(&str, &str) -> bool,
    H: FnMut(&str, &str, EntryValues<V>),
{
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        struct SeqVisitor<'s, V, W, H> {
            wants: &'s mut W,
            on_entry: &'s mut H,
            bad_entries: &'s mut u64,
            _marker: PhantomData<V>,
        }

        impl<'de, V, W, H> Visitor<'de> for SeqVisitor<'_, V, W, H>
        where
            V: RealValues<'de>,
            W: FnMut(&str, &str) -> bool,
            H: FnMut(&str, &str, EntryValues<V>),
        {
            type Value = ();

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a sequence of Kiwoom REAL entries")
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
                while seq
                    .next_element_seed(EntrySeed::<V, W, H> {
                        wants: self.wants,
                        on_entry: self.on_entry,
                        bad_entries: self.bad_entries,
                        _marker: PhantomData,
                    })?
                    .is_some()
                {}
                Ok(())
            }
        }

        deserializer.deserialize_seq(SeqVisitor {
            wants: self.wants,
            on_entry: self.on_entry,
            bad_entries: self.bad_entries,
            _marker: PhantomData,
        })
    }
}

pub(crate) fn for_each_real_entry<'a, V, W, H>(
    text: &'a str,
    mut wants: W,
    mut on_entry: H,
) -> Result<u64, serde_json::Error>
where
    V: RealValues<'a>,
    W: FnMut(&str, &str) -> bool,
    H: FnMut(&str, &str, EntryValues<V>),
{
    struct FrameVisitor<'s, V, W, H> {
        wants: &'s mut W,
        on_entry: &'s mut H,
        bad_entries: &'s mut u64,
        _marker: PhantomData<V>,
    }

    impl<'de, V, W, H> Visitor<'de> for FrameVisitor<'_, V, W, H>
    where
        V: RealValues<'de>,
        W: FnMut(&str, &str) -> bool,
        H: FnMut(&str, &str, EntryValues<V>),
    {
        type Value = ();

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("a Kiwoom REAL frame")
        }

        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
            while let Some(BorrowedKey(key)) = map.next_key::<BorrowedKey<'de>>()? {
                if key.as_ref() == "data" {
                    map.next_value_seed(DataSeqSeed::<V, W, H> {
                        wants: self.wants,
                        on_entry: self.on_entry,
                        bad_entries: self.bad_entries,
                        _marker: PhantomData,
                    })?;
                } else {
                    let _: IgnoredAny = map.next_value()?;
                }
            }
            Ok(())
        }
    }

    let mut bad_entries = 0u64;
    let mut deserializer = serde_json::Deserializer::from_str(text);
    deserializer.deserialize_map(FrameVisitor {
        wants: &mut wants,
        on_entry: &mut on_entry,
        bad_entries: &mut bad_entries,
        _marker: PhantomData,
    })?;
    deserializer.end()?;
    Ok(bad_entries)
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
