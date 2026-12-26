use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::path::PathBuf;

use feed_hub::node::{NodeSettings, parse_env_file};
use feed_hub::{DEFAULT_ACCOUNT_SYMBOLS, DEFAULT_VISITOR_SYMBOLS, DEFAULT_MAX_CONNECTIONS, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT, DEFAULT_MAX_VISITOR_CONNECTIONS_PER_ADDRESS};

const APP_KEY: &str = "FAKE-feed-app-key";

fn values() -> HashMap<String, String> {
    [
        ("TIKK_FEED_HUB", "2".to_owned()),
        ("TIKK_FEED_TICKET_PUBLIC_KEY", contract::ticket::TicketSigner::from_seed(&[3; 32]).unwrap().public_key().to_base64url()),
        ("TIKK_FEED_TAP_DIR", "/run/tikk/hub".to_owned()),
        ("TIKK_FEED_COLLECTOR_PLAN_DIR", "/srv/tikk/collector/plan".to_owned()),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value))
    .collect()
}

fn error(values: &HashMap<String, String>) -> String {
    match NodeSettings::from_values(values) {
        Ok(_) => panic!("설정이 받아들여졌다"),
        Err(error) => error.0,
    }
}

fn with(name: &str, value: &str) -> HashMap<String, String> {
    let mut custom = values();
    custom.insert(name.to_owned(), value.to_owned());
    custom
}

fn without(name: &str) -> HashMap<String, String> {
    let mut custom = values();
    custom.remove(name);
    custom
}

#[test]
fn a_node_reads_its_hub_ticket_key_and_collector_folders() {
    let settings = NodeSettings::from_values(&values()).unwrap();
    assert_eq!((settings.hub.0, settings.bind.to_string(), settings.max_connections, settings.max_connections_per_account), (2, "127.0.0.1:8792".to_owned(), DEFAULT_MAX_CONNECTIONS, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT));
    assert_eq!((settings.tap_dir, settings.collector_plan_dir), (PathBuf::from("/run/tikk/hub"), PathBuf::from("/srv/tikk/collector/plan")));
    assert_eq!((settings.account_symbols, settings.shared_dir), (DEFAULT_ACCOUNT_SYMBOLS, None));
    assert_eq!((settings.max_visitor_connections_per_address, settings.max_visitor_connections), (DEFAULT_MAX_VISITOR_CONNECTIONS_PER_ADDRESS, None));
}

#[test]
fn the_visitor_caps_are_read_and_a_visitor_total_that_would_take_every_seat_is_refused() {
    let mut custom = with("TIKK_FEED_MAX_VISITOR_CONNECTIONS_PER_ADDRESS", "3");
    custom.insert("TIKK_FEED_MAX_VISITOR_CONNECTIONS".to_owned(), "299".to_owned());
    let parsed = NodeSettings::from_values(&custom).unwrap();
    assert_eq!((parsed.max_visitor_connections_per_address, parsed.max_visitor_connections), (NonZeroUsize::new(3).unwrap(), NonZeroUsize::new(299)));
    for value in ["300", "301", "0", "many"] {
        assert!(error(&with("TIKK_FEED_MAX_VISITOR_CONNECTIONS", value)).contains("TIKK_FEED_MAX_VISITOR_CONNECTIONS"), "{value}");
    }
    assert!(error(&with("TIKK_FEED_MAX_VISITOR_CONNECTIONS_PER_ADDRESS", "0")).contains("TIKK_FEED_MAX_VISITOR_CONNECTIONS_PER_ADDRESS"));
}

#[test]
fn a_visitor_holds_two_symbols_unless_the_environment_says_otherwise() {
    assert_eq!((DEFAULT_VISITOR_SYMBOLS, NodeSettings::from_values(&values()).unwrap().visitor_symbols), (2, 2));
    assert_eq!(NodeSettings::from_values(&with("TIKK_FEED_VISITOR_SYMBOLS", "7")).unwrap().visitor_symbols, 7);
    for value in ["0", "-1", "1.5", "many"] {
        assert!(error(&with("TIKK_FEED_VISITOR_SYMBOLS", value)).contains("TIKK_FEED_VISITOR_SYMBOLS"), "{value}");
    }
}

#[test]
fn optional_settings_override_their_defaults() {
    let mut custom = values();
    custom.insert("TIKK_FEED_MAX_CONNECTIONS".to_owned(), "420".to_owned());
    custom.insert("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT".to_owned(), "12".to_owned());
    custom.insert("TIKK_FEED_SHARED_DIR".to_owned(), "/srv/tikk/shared".to_owned());
    custom.insert("TIKK_FEED_ACCOUNT_SYMBOLS".to_owned(), "30".to_owned());
    let parsed = NodeSettings::from_values(&custom).unwrap();
    assert_eq!((parsed.max_connections, parsed.max_connections_per_account, parsed.account_symbols), (NonZeroUsize::new(420).unwrap(), NonZeroUsize::new(12).unwrap(), 30));
    assert_eq!(parsed.shared_dir, Some(PathBuf::from("/srv/tikk/shared")));
}

#[test]
fn both_collector_folders_are_required() {
    for name in ["TIKK_FEED_TAP_DIR", "TIKK_FEED_COLLECTOR_PLAN_DIR"] {
        assert!(error(&without(name)).contains(name), "{name}");
    }
    let mut blank = values();
    blank.insert("TIKK_FEED_TAP_DIR".to_owned(), "  ".to_owned());
    assert!(error(&blank).contains("TIKK_FEED_TAP_DIR"));
    for name in ["TIKK_FEED_HUB", "TIKK_FEED_TICKET_PUBLIC_KEY"] {
        assert!(error(&without(name)).contains(name), "{name}");
    }
}

#[test]
fn relative_folders_are_refused() {
    for name in ["TIKK_FEED_TAP_DIR", "TIKK_FEED_COLLECTOR_PLAN_DIR", "TIKK_FEED_SHARED_DIR"] {
        assert!(error(&with(name, "relative/dir")).contains(name), "{name}");
    }
}

#[test]
fn invalid_counts_are_refused() {
    for bad in ["0", "-1", "abc"] {
        assert!(error(&with("TIKK_FEED_ACCOUNT_SYMBOLS", bad)).contains("TIKK_FEED_ACCOUNT_SYMBOLS"), "{bad}");
        assert!(error(&with("TIKK_FEED_MAX_CONNECTIONS", bad)).contains("TIKK_FEED_MAX_CONNECTIONS"), "{bad}");
        assert!(error(&with("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT", bad)).contains("TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT"), "{bad}");
    }
}

#[test]
fn removed_settings_stop_the_start_without_echoing_their_values() {
    for (name, value) in [("TIKK_FEED_KEYS", format!("[{{\"appKey\":\"{APP_KEY}\"}}]")), ("TIKK_FEED_SOURCE", "tap".to_owned()), ("TIKK_FEED_SOURCE", String::new()), ("TIKK_FEED_KEYS", String::new())] {
        let message = error(&with(name, &value));
        assert!(message.contains(name) && message.contains("relay-3"), "{message}");
        assert!(!message.contains(APP_KEY) && (value.is_empty() || !message.contains(&value)), "{message}");
    }
}

#[test]
fn env_files_keep_json_values_whole() {
    let parsed = parse_env_file("# 노드\nTIKK_FEED_X=[{\"a\":\"b=c\"}]\n");
    assert_eq!(parsed.get("TIKK_FEED_X").map(String::as_str), Some("[{\"a\":\"b=c\"}]"));
}
