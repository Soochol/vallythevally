use std::borrow::Cow;
use std::collections::HashMap;

use serde_json::value::RawValue;
use server::shared_data::FlowRow;

use crate::shared::real_frame::{EntryValues, ItemVenue, for_each_real_entry, split_item};
use super::FlowKindSpec;

const NXT_SUFFIX: &str = "_NX";
const VI_TYPE_CODE: &str = "1h";
const VI_SYMBOL_FID: u32 = 9001;
const MAX_SYMBOL_LEN: usize = 32;

pub(crate) struct CompiledKind {
    pub(super) spec: FlowKindSpec,
    pub(super) fid_keys: Vec<String>,
}

impl CompiledKind {
    pub(crate) fn compile_all(kinds: &'static [FlowKindSpec]) -> Vec<CompiledKind> {
        kinds
            .iter()
            .copied()
            .map(|spec| CompiledKind {
                spec,
                fid_keys: spec.fids.iter().map(u32::to_string).collect(),
            })
            .collect()
    }
}

pub(crate) struct Extracted<'a> {
    pub(crate) type_code: &'static str,
    pub(crate) fids: &'static [u32],
    pub(crate) raw_item: &'a str,
    pub(crate) symbol: &'a str,
    pub(crate) row: FlowRow,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Reading {
    pub(crate) rows: u64,
    pub(crate) skipped: u64,
}

fn value_text(raw: &RawValue) -> Option<String> {
    let text = raw.get().trim();
    match text.as_bytes().first().copied()? {
        b'"' => serde_json::from_str::<String>(text).ok(),
        b'-' | b'0'..=b'9' => Some(text.to_owned()),
        _ => None,
    }
}

pub(crate) fn read_rows(
    text: &str,
    recv_ms: i64,
    kinds: &[CompiledKind],
    mut sink: impl FnMut(Extracted<'_>),
) -> Result<Reading, serde_json::Error> {
    let mut reading = Reading::default();
    let bad_entries = for_each_real_entry::<HashMap<Cow<'_, str>, &RawValue>, _, _>(
        text,
        |kind, _| kinds.iter().any(|candidate| candidate.spec.type_code == kind),
        |kind, item, entry_values| {
            let Some(compiled) = kinds.iter().find(|candidate| candidate.spec.type_code == kind) else {
                return;
            };
            let (symbol, is_nxt_vi) = if compiled.spec.type_code == VI_TYPE_CODE {
                match split_item(item) {
                    (_, ItemVenue::Combined) => return,
                    (base, ItemVenue::Nxt) => (base, true),
                    (base, ItemVenue::Plain) => (base, false),
                }
            } else {
                let symbol = match split_item(item) {
                    (code, ItemVenue::Combined) => code,
                    _ => item,
                };
                (symbol, false)
            };
            if symbol.len() > MAX_SYMBOL_LEN || !crate::build::day::is_path_safe_symbol(symbol) {
                reading.skipped += 1;
                return;
            }
            let values_map = match entry_values {
                EntryValues::Parsed(map) => map,
                EntryValues::Missing => HashMap::new(),
                EntryValues::Malformed => {
                    reading.skipped += 1;
                    return;
                }
            };
            let values = compiled
                .spec
                .fids
                .iter()
                .zip(compiled.fid_keys.iter())
                .map(|(&fid, fid_key)| {
                    if is_nxt_vi && fid == VI_SYMBOL_FID {
                        Some(format!("{symbol}{NXT_SUFFIX}"))
                    } else {
                        values_map.get(fid_key.as_str()).and_then(|raw| value_text(raw))
                    }
                })
                .collect();
            reading.rows += 1;
            sink(Extracted {
                type_code: compiled.spec.type_code,
                fids: compiled.spec.fids,
                raw_item: item,
                symbol,
                row: FlowRow { recv_ms, values },
            });
        },
    )?;
    reading.skipped += bad_entries;
    Ok(reading)
}
