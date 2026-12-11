use std::collections::HashMap;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::num::NonZeroUsize;
use std::path::PathBuf;

use contract::device::DeviceKeyFingerprint;
use contract::feed::{FeedClientMessage, FeedChannel, FeedCloseReason, FeedServerMessage, FeedVenue};
use contract::serving::ServingPorts;
use contract::ticket::{AccountId, Audience, TicketClaims, TicketId, TicketSigner};
use feed_hub::node::{HealthRoute, NodeSettings, parse_env_file};
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use feed_hub::{DEFAULT_ACCOUNT_SYMBOLS, DEFAULT_MAX_CONNECTIONS, DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT};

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

#[test]
fn health_shares_the_feed_listener_unless_the_setting_moves_or_turns_it_off() {
    assert_eq!(NodeSettings::from_values(&values()).unwrap().health, HealthRoute::SharedWithFeed);
    assert_eq!(NodeSettings::from_values(&with("TIKK_FEED_HEALTH_BIND", "127.0.0.1:8793")).unwrap().health, HealthRoute::Separate("127.0.0.1:8793".parse().unwrap()));
    assert_eq!(NodeSettings::from_values(&with("TIKK_FEED_HEALTH_BIND", "off")).unwrap().health, HealthRoute::Off);
    assert!(error(&with("TIKK_FEED_HEALTH_BIND", "not-an-address")).contains("TIKK_FEED_HEALTH_BIND"));
}

fn empty_dir(name: &str) -> PathBuf {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("node").join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn free_address() -> std::net::SocketAddr {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap()
}

#[tokio::test]
async fn a_node_told_to_stop_tells_its_connections_why_and_then_ends_without_waiting_for_them() {
    let bind = free_address();
    let mut custom = values();
    custom.insert("TIKK_FEED_BIND".to_owned(), bind.to_string());
    custom.insert("TIKK_FEED_HEALTH_BIND".to_owned(), "off".to_owned());
    custom.insert("TIKK_FEED_TAP_DIR".to_owned(), empty_dir("tap").display().to_string());
    custom.insert("TIKK_FEED_COLLECTOR_PLAN_DIR".to_owned(), empty_dir("plan").display().to_string());
    let settings = NodeSettings::from_values(&custom).unwrap();
    let ports = ServingPorts::default();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let node = tokio::spawn(feed_hub::node::run(settings, ports.clone(), async move {
        let _ = stopped.await;
    }));

    let now = i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()).unwrap();
    let claims = TicketClaims::new(Audience::Rt, None, AccountId::from_bytes([1; 16]), DeviceKeyFingerprint::from_bytes([2; 32]), TicketId::from_bytes([3; 16]), now).unwrap();
    let ticket = TicketSigner::from_seed(&[3; 32]).unwrap().sign(&claims);
    let request = format!("ws://{bind}/v1/feed?ticket={ticket}").into_client_request().unwrap();
    let mut socket = loop {
        match tokio_tungstenite::connect_async(request.clone()).await {
            Ok((socket, _)) => break socket,
            Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
        }
    };
    let subscribe = FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: contract::SymbolCode::parse("005930").unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    let Message::Text(reply) = tokio::time::timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap() else { panic!("구독 응답이 문자가 아니다") };
    serde_json::from_str::<FeedServerMessage>(&reply).unwrap();
    assert!(ports.feed_stats.get().is_some() && ports.account_gate.get().is_some());

    stop.send(()).unwrap();

    let mut closing = None;
    let close = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match socket.next().await.unwrap().unwrap() {
                Message::Text(text) => closing = Some(serde_json::from_str::<FeedServerMessage>(&text).unwrap()),
                Message::Close(Some(frame)) => return (u16::from(frame.code), frame.reason.to_string()),
                _ => {}
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(closing, Some(FeedServerMessage::Closing { reason: FeedCloseReason::ServerShutdown }));
    assert_eq!(close, (1001, "server_shutdown".to_owned()));
    let ended = tokio::time::timeout(Duration::from_secs(5), node).await.expect("연결이 남아 있어도 노드가 멈춰야 한다").unwrap();
    assert_eq!(ended, Ok(()));
    assert!(ports.feed_stats.get().is_none() && ports.account_gate.get().is_none());
}
