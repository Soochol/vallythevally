use std::collections::HashMap;
use std::path::PathBuf;

use feed_hub::DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT;
use feed_hub::node::{NodeSettings, parse_env_file};
use contract::Broker;
use feed_ingest::KeyRole;

const APP_KEY: &str = "FAKE-feed-app-key";
const KIS_APP_KEY: &str = "FAKE-kis-feed-app-key";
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
    serde_json::json!({ "name": name, "broker": broker, "role": role, "capacity": capacity, "appKey": format!("{APP_KEY}-{name}"), "appSecret": APP_SECRET })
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
fn the_secondary_notice_is_off_unless_the_switch_is_one() {
    let base = values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]));
    assert!(!NodeSettings::from_values(&base).unwrap().secondary_notice);
    for (text, expected) in [("0", false), ("1", true)] {
        let mut custom = base.clone();
        custom.insert("TIKK_FEED_SECONDARY_NOTICE".to_owned(), text.to_owned());
        assert_eq!(NodeSettings::from_values(&custom).unwrap().secondary_notice, expected);
    }
    let mut bad = base;
    bad.insert("TIKK_FEED_SECONDARY_NOTICE".to_owned(), "yes".to_owned());
    assert!(error(&bad).contains("TIKK_FEED_SECONDARY_NOTICE"));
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
        (serde_json::json!([key("a", "kiwoom", "live", 100), key("k", "kis", "live", 40)]), "standby"),
        (serde_json::json!([key("a", "kiwoom", "live", 100), key("k", "kiwoom", "standby", 40)]), "live 또는 spare"),
        (serde_json::json!([key("a", "kiwoom", "live", 100), key("k", "toss", "standby", 40)]), "broker"),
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

fn with_kis_dir(keys: serde_json::Value) -> HashMap<String, String> {
    let mut custom = values(keys);
    custom.insert("TIKK_FEED_KIS_TOKEN_DIR".to_owned(), "/var/lib/tikk-feed/2".to_owned());
    custom
}

fn kis_key(name: &str, app_key: &str) -> serde_json::Value {
    serde_json::json!({ "name": name, "broker": "kis", "role": "standby", "capacity": 40, "appKey": app_key, "appSecret": APP_SECRET })
}

#[test]
fn a_kis_standby_key_is_read_with_its_token_directory() {
    let settings = NodeSettings::from_values(&with_kis_dir(serde_json::json!([key("live-1", "kiwoom", "live", 100), kis_key("kis-1", KIS_APP_KEY)]))).unwrap();
    assert_eq!(settings.keys.iter().map(|key| (key.spec.name.0.as_str(), key.spec.broker, key.spec.role)).collect::<Vec<_>>(), vec![("live-1", Broker::Kiwoom, KeyRole::Live), ("kis-1", Broker::Kis, KeyRole::Standby)]);
    let dir = settings.kis_token_dir.clone().unwrap();
    assert_eq!(dir, PathBuf::from("/var/lib/tikk-feed/2"));
    let path = settings.keys[1].kis_token_path(&dir);
    let name = path.file_name().unwrap().to_string_lossy().into_owned();
    assert!(path.starts_with(&dir) && name.starts_with("kis-token.") && name.ends_with(".json"), "{name}");
    assert!(!name.contains(KIS_APP_KEY), "{name}");
    let other = NodeSettings::from_values(&with_kis_dir(serde_json::json!([key("live-1", "kiwoom", "live", 100), kis_key("kis-2", "FAKE-kis-other-app-key")]))).unwrap();
    assert_ne!(other.keys[1].kis_token_path(&dir), path);
    assert_eq!(settings.keys[1].kis_token_path(&dir), path);
}

#[test]
fn kis_keys_need_an_absolute_token_directory() {
    let keys = serde_json::json!([key("live-1", "kiwoom", "live", 100), kis_key("kis-1", KIS_APP_KEY)]);
    assert!(error(&values(keys.clone())).contains("TIKK_FEED_KIS_TOKEN_DIR"));
    let mut relative = values(keys);
    relative.insert("TIKK_FEED_KIS_TOKEN_DIR".to_owned(), "state".to_owned());
    assert!(error(&relative).contains("TIKK_FEED_KIS_TOKEN_DIR"));
    let kiwoom_only = NodeSettings::from_values(&values(serde_json::json!([key("live-1", "kiwoom", "live", 100)]))).unwrap();
    assert_eq!(kiwoom_only.kis_token_dir, None);
}

#[test]
fn the_same_app_key_twice_is_refused_without_echoing_it() {
    let duplicated = serde_json::json!([
        { "name": "live-1", "broker": "kiwoom", "role": "live", "capacity": 100, "appKey": KIS_APP_KEY, "appSecret": APP_SECRET },
        kis_key("kis-1", KIS_APP_KEY),
    ]);
    let message = error(&with_kis_dir(duplicated));
    assert!(message.contains("live-1") && message.contains("kis-1") && message.contains("같은 앱키"), "{message}");
    assert!(!message.contains(KIS_APP_KEY) && !message.contains(APP_SECRET), "{message}");
}

#[test]
fn env_files_keep_json_values_whole() {
    let parsed = parse_env_file("# 노드\nTIKK_FEED_KEYS=[{\"a\":\"b=c\"}]\n");
    assert_eq!(parsed.get("TIKK_FEED_KEYS").map(String::as_str), Some("[{\"a\":\"b=c\"}]"));
}
