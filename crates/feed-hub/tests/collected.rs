use std::fs;
use std::path::{Path, PathBuf};

use contract::SymbolCode;
use feed_hub::collected::{CollectedReader, KeyStocks};

fn code(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn plan_dir(name: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join("collected").join(name);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_plan(dir: &Path, date: u32, body: serde_json::Value) {
    fs::write(dir.join(format!("{date}.json")), body.to_string()).unwrap();
}

fn plan(date: u32, keys: &[(&str, &[&str])]) -> serde_json::Value {
    let keys: Vec<_> = keys
        .iter()
        .map(|(name, stocks)| serde_json::json!({ "name": name, "role": "live", "app_key_hash": "ab", "stocks": stocks, "market_types": [], "rest_jobs": [], "load": 3 }))
        .collect();
    serde_json::json!({ "format_version": 1, "date": date, "created_at": "2026-12-05T07:40:00+09:00", "input": { "active_keys": 2, "universe_replaced": null }, "keys": keys, "excluded": [], "unregistered": [], "alerts": [] })
}

const TODAY: u32 = 20_261_205;

#[test]
fn todays_file_gives_the_collected_set_and_the_stocks_of_each_key() {
    let dir = plan_dir("today");
    write_plan(&dir, TODAY, plan(TODAY, &[("live-1", &["005930", "000660"]), ("live-2", &["035420"])]));
    let mut reader = CollectedReader::new(dir);
    assert!(reader.refresh(TODAY));
    let current = reader.current();
    assert_eq!(current.all.len(), 3);
    assert!(["005930", "000660", "035420"].iter().all(|text| current.all.contains(&code(text))));
    assert_eq!(
        current.by_key,
        vec![
            KeyStocks { name: "live-1".to_owned(), stocks: vec![code("005930"), code("000660")], market_types: vec![] },
            KeyStocks { name: "live-2".to_owned(), stocks: vec![code("035420")], market_types: vec![] },
        ]
    );
    assert!(!reader.refresh(TODAY));
}

#[test]
fn a_missing_file_keeps_the_previous_set_and_a_start_without_any_file_is_empty() {
    let dir = plan_dir("missing");
    let mut reader = CollectedReader::new(dir.clone());
    assert!(!reader.refresh(TODAY));
    assert!(reader.current().all.is_empty());
    write_plan(&dir, TODAY, plan(TODAY, &[("live-1", &["005930"])]));
    assert!(reader.refresh(TODAY));
    assert!(!reader.refresh(TODAY + 1));
    assert!(reader.current().all.contains(&code("005930")));
}

#[test]
fn a_new_days_file_replaces_the_set() {
    let dir = plan_dir("next_day");
    write_plan(&dir, TODAY, plan(TODAY, &[("live-1", &["005930"])]));
    let mut reader = CollectedReader::new(dir.clone());
    reader.refresh(TODAY);
    write_plan(&dir, TODAY + 1, plan(TODAY + 1, &[("live-1", &["000660"])]));
    assert!(reader.refresh(TODAY + 1));
    assert_eq!(reader.current().all.len(), 1);
    assert!(reader.current().all.contains(&code("000660")));
}

#[test]
fn a_file_with_another_format_version_is_ignored() {
    let dir = plan_dir("version");
    let mut reader = CollectedReader::new(dir.clone());
    write_plan(&dir, TODAY, plan(TODAY, &[("live-1", &["005930"])]));
    reader.refresh(TODAY);
    let mut next = plan(TODAY, &[("live-1", &["000660"])]);
    next["format_version"] = serde_json::json!(2);
    write_plan(&dir, TODAY, next);
    assert!(!reader.refresh(TODAY));
    assert!(reader.current().all.contains(&code("005930")));
    assert_eq!(reader.current().all.len(), 1);
}

#[test]
fn unreadable_and_mislabeled_files_are_ignored() {
    let dir = plan_dir("broken");
    let mut reader = CollectedReader::new(dir.clone());
    fs::write(dir.join(format!("{TODAY}.json")), "{ 깨진 json").unwrap();
    assert!(!reader.refresh(TODAY));
    write_plan(&dir, TODAY, plan(TODAY - 1, &[("live-1", &["005930"])]));
    assert!(!reader.refresh(TODAY));
    assert!(reader.current().all.is_empty());
}

#[test]
fn unknown_fields_are_tolerated_and_invalid_codes_are_skipped() {
    let dir = plan_dir("unknown");
    let mut body = plan(TODAY, &[("live-1", &["005930", "not a code", "000660"])]);
    body["future_field"] = serde_json::json!({ "anything": [1, 2, 3] });
    body["keys"][0]["another"] = serde_json::json!(true);
    write_plan(&dir, TODAY, body);
    let mut reader = CollectedReader::new(dir);
    assert!(reader.refresh(TODAY));
    assert_eq!(reader.current().by_key[0].stocks, vec![code("005930"), code("000660")]);
}

#[test]
fn the_tap_plan_names_the_keys_that_carry_the_index_and_vi_market_types() {
    let dir = plan_dir("tap_plan");
    let mut body = plan(TODAY, &[("live-1", &["005930"]), ("live-2", &["000660"]), ("spare-1", &[])]);
    body["keys"][0]["market_types"] = serde_json::json!(["0J", "0U", "0s"]);
    body["keys"][1]["market_types"] = serde_json::json!(["1h"]);
    write_plan(&dir, TODAY, body);
    let mut reader = CollectedReader::new(dir);
    assert!(reader.refresh(TODAY));
    let tap = reader.current().tap_plan();
    assert_eq!(tap.keys.iter().map(|key| (key.name.0.as_str(), key.stocks.len(), key.carries_index, key.carries_vi)).collect::<Vec<_>>(), vec![("live-1", 1, true, false), ("live-2", 1, false, true), ("spare-1", 0, false, false)]);
}
