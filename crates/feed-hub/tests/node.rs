use std::collections::HashMap;
use std::path::PathBuf;

use feed_hub::{DEFAULT_ACCOUNT_SYMBOLS, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT};
use feed_hub::node::{FeedSource, NodeSettings, parse_env_file};
use feed_ingest::KeyRole;

const APP_KEY: &str = "FAKE-feed-app-key";
const APP_SECRET: &str = "FAKE-feed-app-secret";

fn values(keys: serde_json::Value) -> HashMap<String, String> {
    [
        ("TIKK_FEED_HUB", "2".to_owned()),
        ("TIKK_FEED_TICKET_PUBLIC_KEY", contract::ticket::TicketSigner::from_seed(&[3; 32]).unwrap().public_key().to_base64url()),
        ("TIKK_FEED_KEYS", keys.to_string()),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value))
    .collect()
}

fn key(name: &str, broker: &str, role: &str, capacity: usize) -> serde_json::Value {
    serde_json::json!({ "name": name, "broker": broker, "role": role, "capacity": capacity, "appKey": APP_KEY, "appSecret": APP_SECRET })
}

fn error(values: &HashMap<String, String>) -> String {
    match NodeSettings::from_values(values) {
        Ok(_) => panic!("설정이 받아들여졌다"),
        Err(error) => error.0,
    }
}

#[test]
fn a_node_reads_its_hub_ticket_key_and_kiwoom_key_pool() {
    let settings = NodeSettings::from_values(&values(serde_json::json!([key("live-1", "kiwoom", "live", 100), key("spare-1", "kiwoom", "spare", 100)]))).unwrap();
    assert_eq!((settings.hub.0, settings.bind.to_string(), settings.max_connections_per_account), (2, "127.0.0.1:8792".to_owned(), DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT));
    assert_eq!(settings.keys.iter().map(|key| (key.spec.name.0.as_str(), key.spec.role)).collect::<Vec<_>>(), vec![("live-1", KeyRole::Live), ("spare-1", KeyRole::Spare)]);
    assert_eq!(settings.keys[0].app_secret.expose(), APP_SECRET);

    let mut custom = values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]));
    custom.insert("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT".to_owned(), "12".to_owned());
    custom.insert("TIKK_FEED_SHARED_DIR".to_owned(), "/srv/tikk/shared".to_owned());
    let parsed = NodeSettings::from_values(&custom).unwrap();
    assert_eq!(parsed.max_connections_per_account, 12);
    assert_eq!(parsed.shared_dir, Some(PathBuf::from("/srv/tikk/shared")));
    assert_eq!(settings.shared_dir, None);
}

#[test]
fn account_symbols_and_collector_plan_dir_are_optional_settings() {
    let settings = NodeSettings::from_values(&values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]))).unwrap();
    assert_eq!((settings.account_symbols, settings.collector_plan_dir), (DEFAULT_ACCOUNT_SYMBOLS, None));

    let mut custom = values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]));
    custom.insert("TIKK_FEED_ACCOUNT_SYMBOLS".to_owned(), "30".to_owned());
    custom.insert("TIKK_FEED_COLLECTOR_PLAN_DIR".to_owned(), "/srv/tikk/collector/plan".to_owned());
    let parsed = NodeSettings::from_values(&custom).unwrap();
    assert_eq!((parsed.account_symbols, parsed.collector_plan_dir), (30, Some(PathBuf::from("/srv/tikk/collector/plan"))));
}

#[test]
fn invalid_account_symbols_and_relative_plan_dirs_are_refused() {
    for bad in ["0", "-1", "abc"] {
        let mut custom = values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]));
        custom.insert("TIKK_FEED_ACCOUNT_SYMBOLS".to_owned(), bad.to_owned());
        assert!(error(&custom).contains("TIKK_FEED_ACCOUNT_SYMBOLS"), "{bad}");
    }
    let mut custom = values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]));
    custom.insert("TIKK_FEED_COLLECTOR_PLAN_DIR".to_owned(), "plan".to_owned());
    assert!(error(&custom).contains("TIKK_FEED_COLLECTOR_PLAN_DIR"));
}

#[test]
fn relative_shared_dir_is_refused() {
    let mut custom = values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]));
    custom.insert("TIKK_FEED_SHARED_DIR".to_owned(), "relative/shared".to_owned());
    assert!(error(&custom).contains("TIKK_FEED_SHARED_DIR"));
}

#[test]
fn invalid_account_connection_limits_are_refused() {
    for bad in ["0", "-1", "abc"] {
        let mut custom = values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]));
        custom.insert("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT".to_owned(), bad.to_owned());
        assert!(error(&custom).contains("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT"), "{bad}");
    }
}

#[test]
fn bad_key_pools_are_refused_without_echoing_the_secrets() {
    for (keys, expected) in [
        (serde_json::json!([key("spare-1", "kiwoom", "spare", 100)]), "live"),
        (serde_json::json!([key("a", "kiwoom", "live", 100), key("a", "kiwoom", "spare", 100)]), "두 번"),
        (serde_json::json!([key("k", "kis", "live", 100)]), "한투"),
        (serde_json::json!([key("k", "kiwoom", "live", 0)]), "capacity"),
        (serde_json::json!([key("k k", "kiwoom", "live", 10)]), "키 이름"),
        (serde_json::json!([{ "name": "k", "broker": "kiwoom", "role": "live", "capacity": 1, "appKey": APP_KEY, "appSecret": APP_SECRET, "extra": 1 }]), "JSON"),
    ] {
        let message = error(&values(keys));
        assert!(message.contains(expected), "{message}");
        assert!(!message.contains(APP_KEY) && !message.contains(APP_SECRET), "{message}");
    }
    let mut missing = values(serde_json::json!([key("k", "kiwoom", "live", 10)]));
    missing.remove("TIKK_FEED_TICKET_PUBLIC_KEY");
    assert!(error(&missing).contains("TIKK_FEED_TICKET_PUBLIC_KEY"));
}

#[test]
fn env_files_keep_json_values_whole() {
    let parsed = parse_env_file("# 노드\nTIKK_FEED_KEYS=[{\"a\":\"b=c\"}]\n");
    assert_eq!(parsed.get("TIKK_FEED_KEYS").map(String::as_str), Some("[{\"a\":\"b=c\"}]"));
}

fn tap_values() -> HashMap<String, String> {
    let mut custom = values(serde_json::json!([]));
    custom.remove("TIKK_FEED_KEYS");
    custom.insert("TIKK_FEED_SOURCE".to_owned(), "tap".to_owned());
    custom.insert("TIKK_FEED_TAP_DIR".to_owned(), "/run/tikk/hub".to_owned());
    custom.insert("TIKK_FEED_COLLECTOR_PLAN_DIR".to_owned(), "/srv/tikk/collector/plan".to_owned());
    custom
}

#[test]
fn the_source_defaults_to_keys_and_tap_needs_no_keys() {
    let keys = NodeSettings::from_values(&values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]))).unwrap();
    assert_eq!((keys.source, keys.tap_dir), (FeedSource::Keys, None));

    let tap = NodeSettings::from_values(&tap_values()).unwrap();
    assert_eq!((tap.source, tap.tap_dir, tap.keys.len()), (FeedSource::Tap, Some(PathBuf::from("/run/tikk/hub")), 0));
    assert_eq!(tap.collector_plan_dir, Some(PathBuf::from("/srv/tikk/collector/plan")));
}

#[test]
fn the_tap_source_needs_both_folders_and_a_known_name() {
    for (missing, expected) in [("TIKK_FEED_TAP_DIR", "TIKK_FEED_TAP_DIR"), ("TIKK_FEED_COLLECTOR_PLAN_DIR", "TIKK_FEED_COLLECTOR_PLAN_DIR")] {
        let mut custom = tap_values();
        custom.remove(missing);
        assert!(error(&custom).contains(expected), "{missing}");
    }
    let mut relative = tap_values();
    relative.insert("TIKK_FEED_TAP_DIR".to_owned(), "hub".to_owned());
    assert!(error(&relative).contains("TIKK_FEED_TAP_DIR"));
    let mut unknown = tap_values();
    unknown.insert("TIKK_FEED_SOURCE".to_owned(), "both".to_owned());
    assert!(error(&unknown).contains("TIKK_FEED_SOURCE"));
    let mut keys_without_keys = tap_values();
    keys_without_keys.insert("TIKK_FEED_SOURCE".to_owned(), "keys".to_owned());
    assert!(error(&keys_without_keys).contains("TIKK_FEED_KEYS"));
}
