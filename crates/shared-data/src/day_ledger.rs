use std::collections::BTreeMap;
use std::path::Path;

use browser_contract::{self as api, Market};
use serde::Serialize;
use serde::de::DeserializeOwned;

pub(crate) trait DayRow: Serialize + DeserializeOwned + Clone + PartialEq {
    fn market(&self) -> Market;
    fn day(&self) -> api::KstDate;
    fn absorb(&mut self, newer: &Self);
}

type Key = (u8, api::KstDate);

const fn market_order(market: Market) -> u8 {
    match market {
        Market::Kospi => 0,
        Market::Kosdaq => 1,
    }
}

fn key_of<R: DayRow>(row: &R) -> Key {
    (market_order(row.market()), row.day())
}

fn fold<R: DayRow>(rows: impl IntoIterator<Item = R>, into: &mut BTreeMap<Key, R>) {
    for row in rows {
        into.entry(key_of(&row)).and_modify(|kept| kept.absorb(&row)).or_insert(row);
    }
}

pub(crate) fn parse_rows<R: DayRow>(text: &str) -> (Vec<R>, u64) {
    let (finished, mut errors) = super::jsonl::finished_lines(text);
    let mut parsed = Vec::new();
    for line in finished.lines().filter(|line| !line.trim().is_empty()) {
        match serde_json::from_str::<R>(line) {
            Ok(row) => parsed.push(row),
            Err(_) => errors += 1,
        }
    }
    let mut by_key = BTreeMap::new();
    fold(parsed, &mut by_key);
    (by_key.into_values().collect(), errors)
}

pub(crate) fn read_rows<R: DayRow>(path: &Path) -> std::io::Result<Option<(Vec<R>, u64)>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(parse_rows(&text))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub(crate) fn merge_rows<R: DayRow>(path: &Path, incoming: impl IntoIterator<Item = R>, kept_per_market: usize) -> std::io::Result<usize> {
    let existing = read_rows::<R>(path)?.map(|(rows, _)| rows).unwrap_or_default();
    let mut by_key = BTreeMap::new();
    fold(existing, &mut by_key);
    let before = by_key.clone();
    fold(incoming, &mut by_key);
    let changed = by_key.iter().filter(|(key, row)| before.get(key) != Some(row)).count();
    if changed == 0 {
        return Ok(0);
    }
    super::jsonl::write_atomic(path, &retain_latest(by_key, kept_per_market))?;
    Ok(changed)
}

fn retain_latest<R: DayRow>(by_key: BTreeMap<Key, R>, kept_per_market: usize) -> Vec<R> {
    let mut per_market: BTreeMap<u8, Vec<R>> = BTreeMap::new();
    for ((order, _), row) in by_key {
        per_market.entry(order).or_default().push(row);
    }
    let mut kept: Vec<R> = per_market.into_values().flat_map(|rows| {
        let drop = rows.len().saturating_sub(kept_per_market);
        rows.into_iter().skip(drop)
    }).collect();
    kept.sort_by_key(|row| (row.day(), market_order(row.market())));
    kept
}
