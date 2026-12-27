use std::num::NonZeroUsize;
use std::sync::Arc;

use contract::device::DeviceKeyFingerprint;
use contract::feed::*;
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use contract::ticket::{AccountId, Audience, TicketClaims, TicketHolder, TicketId, TicketSigner, VisitorAddress};
use contract::SymbolCode;
use domain::{KstDate, KstTime, TimeOfDay};
use feed_hub::collected::spawn_collected_watcher;
use feed_hub::{ConnectionLimits, HubConfig, HubHandle, KEEPALIVE_INTERVAL, Now, router, spawn_hub};
use feed_ingest::{IngestCommand, KeyName, TapConfig, TapKeyPlan, TapPlan, spawn_tap};
use futures_util::{SinkExt, StreamExt};
use market_time::Clock;
use tokio::sync::{mpsc, watch};
use tokio::time::{Duration, timeout};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use crate::tap_signal;

const NOW: i64 = 1_800_000_000;

struct Fixed;

impl Now for Fixed {
    fn unix_secs(&self) -> i64 {
        NOW
    }
}

fn signer() -> TicketSigner {
    TicketSigner::from_seed(&[5; 32]).unwrap()
}

fn ticket(audience: Audience, issued_at: i64) -> String {
    ticket_for(AccountId::from_bytes([1; 16]), audience, issued_at)
}

fn ticket_for(account: AccountId, audience: Audience, issued_at: i64) -> String {
    signed(TicketHolder::Account { account, device_key: DeviceKeyFingerprint::from_bytes([2; 32]) }, audience, issued_at)
}

fn visitor_ticket(address: u8) -> String {
    signed(TicketHolder::Visitor(VisitorAddress::from_bytes([address; 16])), Audience::Rt, NOW)
}

fn signed(holder: TicketHolder, audience: Audience, issued_at: i64) -> String {
    let claims = TicketClaims::new(audience, holder, TicketId::from_bytes([3; 16]), issued_at).unwrap();
    signer().sign(&claims)
}

struct Running {
    hub: HubHandle,
    base: String,
    ingest: mpsc::Sender<IngestEvent>,
    demand: mpsc::Receiver<HubDemand>,
}

fn nz(value: usize) -> NonZeroUsize {
    NonZeroUsize::new(value).unwrap()
}

async fn start() -> Running {
    start_with(HubConfig::default(), ConnectionLimits::default()).await
}

async fn start_with_limit(max_connections_per_account: usize) -> Running {
    start_with(HubConfig::default(), ConnectionLimits { max_connections_per_account: nz(max_connections_per_account), ..ConnectionLimits::default() }).await
}

async fn start_with(config: HubConfig, limits: ConnectionLimits) -> Running {
    let (ingest, ingest_rx) = mpsc::channel(64);
    let (demand_tx, demand) = mpsc::channel(64);
    let (handle, _task) = spawn_hub(HubId(7), config, ingest_rx, demand_tx);
    let app = router(handle.clone(), signer().public_key(), Fixed, limits);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Running { hub: handle, base, ingest, demand }
}

async fn ask(base: &str, method: &str, path: &str, body: &str) -> (u16, String) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let addr = base.strip_prefix("ws://").expect("ws:// base");
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let request = format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    timeout(Duration::from_secs(5), stream.read_to_end(&mut raw)).await.unwrap().unwrap();
    let text = String::from_utf8(raw).unwrap();
    let (head, body) = text.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_owned())
}

async fn fetch_health(base: &str) -> serde_json::Value {
    let (status, body) = ask(base, "GET", "/internal/v1/health", "").await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

async fn put_limits(base: &str, max_connections: u32, max_visitor_connections: u32) {
    let body = format!(r#"{{"maxConnections":{max_connections},"maxVisitorConnections":{max_visitor_connections}}}"#);
    let (status, applied) = ask(base, "PUT", "/internal/v1/limits", &body).await;
    assert_eq!((status, serde_json::from_str::<serde_json::Value>(&applied).unwrap()), (200, serde_json::from_str(&body).unwrap()), "{applied}");
}

async fn wait_for_connections(base: &str, connections: usize) {
    timeout(Duration::from_secs(5), async {
        while fetch_health(base).await["connections"] != serde_json::json!(connections) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("연결 수가 {connections}이 되지 않았다"));
}

async fn close(mut socket: Socket) {
    socket.close(None).await.unwrap();
}

async fn send_print(running: &Running, price: u32) -> TradePrint {
    let print = TradePrint { at_ms: i64::from(price), price, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Krx, strength_centi: None, same_time_ratio_centi: None };
    running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![print] } }).await.unwrap();
    print
}

async fn wait_for_print(socket: &mut Socket, print: TradePrint) {
    timeout(Duration::from_secs(5), async {
        loop {
            let Message::Binary(bytes) = socket.next().await.unwrap().unwrap() else { continue };
            if matches!(FeedFrame::decode(&bytes).unwrap().body, FeedBody::Trades(prints) if prints.contains(&print)) {
                return;
            }
        }
    })
    .await
    .unwrap();
}

async fn subscribed(running: &Running, ticket: &str) -> Socket {
    let mut socket = connect(running, ticket).await.unwrap();
    assert!(matches!(subscribe_trades(&mut socket).await, FeedServerMessage::Subscribed { .. }));
    socket
}

async fn assert_refused(running: &Running, ticket: &str) {
    assert_closed_for_connection_limit(&mut connect(running, ticket).await.unwrap()).await;
}

fn account_ticket(account: u8) -> String {
    ticket_for(AccountId::from_bytes([account; 16]), Audience::Rt, NOW)
}

#[tokio::test]
async fn raising_the_limit_admits_the_connection_that_was_just_refused() {
    let running = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(2), ..ConnectionLimits::default() }).await;
    let _first = subscribed(&running, &account_ticket(1)).await;
    let _second = subscribed(&running, &account_ticket(2)).await;
    assert_refused(&running, &account_ticket(3)).await;

    put_limits(&running.base, 3, 1).await;

    let _third = subscribed(&running, &account_ticket(3)).await;
    assert_health_counts(&running.base, 3, 3, 1).await;
}

#[tokio::test]
async fn lowering_the_limit_below_the_open_connections_keeps_them_receiving_and_refuses_only_new_ones() {
    let running = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(3), ..ConnectionLimits::default() }).await;
    let mut held = Vec::new();
    for account in 1..=3 {
        held.push(subscribed(&running, &account_ticket(account)).await);
    }

    put_limits(&running.base, 2, 1).await;

    let print = send_print(&running, 70_100).await;
    for socket in &mut held {
        assert_receives_print(socket, print).await;
    }
    assert_refused(&running, &account_ticket(4)).await;
    assert_health_counts(&running.base, 3, 2, 1).await;

    close(held.pop().unwrap()).await;
    wait_for_connections(&running.base, 2).await;
    assert_refused(&running, &account_ticket(4)).await;

    close(held.pop().unwrap()).await;
    wait_for_connections(&running.base, 1).await;
    let mut next = subscribed(&running, &account_ticket(4)).await;
    let print = send_print(&running, 70_200).await;
    for socket in &mut held {
        assert_receives_print(socket, print).await;
    }
    wait_for_print(&mut next, print).await;
    assert_health_counts(&running.base, 2, 2, 2).await;
}

#[tokio::test]
async fn the_visitor_share_is_raised_and_lowered_the_same_way() {
    let running = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(10), max_visitor_connections: Some(nz(1)), ..ConnectionLimits::default() }).await;
    let mut visitors = vec![subscribed(&running, &visitor_ticket(1)).await];
    assert_refused(&running, &visitor_ticket(2)).await;

    put_limits(&running.base, 10, 2).await;
    visitors.push(subscribed(&running, &visitor_ticket(2)).await);

    put_limits(&running.base, 10, 1).await;
    let print = send_print(&running, 70_100).await;
    for socket in &mut visitors {
        assert_receives_print(socket, print).await;
    }
    assert_refused(&running, &visitor_ticket(3)).await;
    let _account = subscribed(&running, &account_ticket(1)).await;
    let health = fetch_health(&running.base).await;
    assert_eq!((&health["visitorConnections"], &health["maxVisitorConnections"], &health["rejectedVisitorConnections"]), (&serde_json::json!(2), &serde_json::json!(1), &serde_json::json!(2)), "{health}");

    close(visitors.pop().unwrap()).await;
    wait_for_connections(&running.base, 2).await;
    assert_refused(&running, &visitor_ticket(3)).await;
    close(visitors.pop().unwrap()).await;
    wait_for_connections(&running.base, 1).await;
    let _next = subscribed(&running, &visitor_ticket(3)).await;
}

#[tokio::test]
async fn a_limit_outside_the_range_or_a_broken_body_is_refused_and_changes_nothing() {
    let running = start().await;
    let shown = |health: serde_json::Value| (health["maxConnections"].clone(), health["maxVisitorConnections"].clone());
    let before = shown(fetch_health(&running.base).await);
    for body in [
        r#"{"maxConnections":2,"maxVisitorConnections":2}"#,
        r#"{"maxConnections":2,"maxVisitorConnections":3}"#,
        r#"{"maxConnections":2,"maxVisitorConnections":0}"#,
        r#"{"maxConnections":1001,"maxVisitorConnections":1}"#,
        r#"{"maxConnections":20,"maxVisitorConnections":-1}"#,
        r#"{"maxConnections":20.5,"maxVisitorConnections":1}"#,
        r#"{"maxConnections":20}"#,
        r#"{"maxConnections":20,"maxVisitorConnections":1,"extra":1}"#,
        "[",
        "",
    ] {
        assert_eq!(ask(&running.base, "PUT", "/internal/v1/limits", body).await.0, 400, "{body}");
        assert_eq!(shown(fetch_health(&running.base).await), before, "{body}");
    }
    let oversized = format!(r#"{{"maxConnections":20,"maxVisitorConnections":1{}}}"#, " ".repeat(2_000));
    assert_eq!(ask(&running.base, "PUT", "/internal/v1/limits", &oversized).await.0, 413);
    for method in ["GET", "POST", "DELETE"] {
        assert_eq!(ask(&running.base, method, "/internal/v1/limits", r#"{"maxConnections":20,"maxVisitorConnections":1}"#).await.0, 405, "{method}");
    }
    assert_eq!(shown(fetch_health(&running.base).await), before);

    for (connections, visitors) in [(2, 1), (1000, 999)] {
        put_limits(&running.base, connections, visitors).await;
        assert_eq!(shown(fetch_health(&running.base).await), (serde_json::json!(connections), serde_json::json!(visitors)));
    }
}

async fn assert_health_counts(base: &str, connections: usize, max_connections: usize, rejected_connections: u64) {
    let body = fetch_health(base).await;
    assert_eq!(body["hub"], serde_json::json!(7), "{body}");
    assert_eq!(body["connections"], serde_json::json!(connections), "{body}");
    assert_eq!(body["maxConnections"], serde_json::json!(max_connections), "{body}");
    assert_eq!(body["rejectedConnections"], serde_json::json!(rejected_connections), "{body}");
    assert!(body["stats"].is_object(), "{body}");
}

async fn wait_demand<F: Fn(&[DemandKey]) -> bool>(demand: &mut mpsc::Receiver<HubDemand>, predicate: F) {
    timeout(Duration::from_secs(5), async {
        loop {
            let message = demand.recv().await.unwrap();
            if predicate(&message.keys) {
                return;
            }
        }
    })
    .await
    .unwrap();
}

async fn connect(running: &Running, ticket: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, u16> {
    connect_to(&running.base, ticket).await
}

async fn connect_to(base: &str, ticket: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, u16> {
    let request = format!("{base}/v1/feed?ticket={ticket}").into_client_request().unwrap();
    match tokio_tungstenite::connect_async(request).await {
        Ok((socket, _)) => Ok(socket),
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => Err(response.status().as_u16()),
        Err(error) => panic!("{error}"),
    }
}

#[tokio::test]
async fn the_feed_needs_a_fresh_rt_ticket() {
    let running = start().await;
    assert_eq!(connect(&running, "not-a-ticket").await.err(), Some(401));
    assert_eq!(connect(&running, &ticket(Audience::Rt, NOW - 60)).await.err(), Some(401));
    let forged = TicketSigner::from_seed(&[9; 32]).unwrap().sign(&TicketClaims::new(Audience::Rt, TicketHolder::Account { account: AccountId::from_bytes([1; 16]), device_key: DeviceKeyFingerprint::from_bytes([2; 32]) }, TicketId::from_bytes([3; 16]), NOW).unwrap());
    assert_eq!(connect(&running, &forged).await.err(), Some(401));
    assert!(connect(&running, &ticket(Audience::Rt, NOW - 59)).await.is_ok());
}

#[tokio::test]
async fn subscribing_reports_demand_and_delivers_snapshot_then_deltas() {
    let mut running = start().await;
    let mut socket = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    let subscribe = FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: SymbolCode::parse("005930").unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Text(text) = reply else { panic!("{reply:?}") };
    let FeedServerMessage::Subscribed { symbol_id, .. } = serde_json::from_str(&text).unwrap() else { panic!("{text}") };
    let demand = timeout(Duration::from_secs(5), running.demand.recv()).await.unwrap().unwrap();
    assert_eq!(demand, HubDemand { hub: HubId(7), keys: vec![DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Trades, venue: FeedVenue::Combined }] });

    let print = |n: u32| TradePrint { at_ms: 1, price: 70_000 + n, quantity: 1, side: TradeSide::Sell, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None };
    for n in 0..2 {
        running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![print(n)] } }).await.unwrap();
        let message = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
        let Message::Binary(bytes) = message else { panic!("{message:?}") };
        let frame = FeedFrame::decode(&bytes).unwrap();
        assert_eq!((frame.symbol, frame.sequence.0), (symbol_id, u64::from(n) + 1));
        assert_eq!(frame.kind, if n == 0 { FrameKind::Snapshot } else { FrameKind::Delta });
        assert!(matches!(&frame.body, FeedBody::Trades(prints) if prints.last() == Some(&print(n))));
    }
    timeout(Duration::from_secs(5), async {
        loop {
            let latency = running.hub.stats().status().queued_to_written;
            if latency.within_10_ms + latency.within_50_ms + latency.within_200_ms + latency.within_1000_ms + latency.slower == 3 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("구독 답 하나와 체결 둘을 쓴 시간이 모두 세어져야 한다");
}

#[tokio::test]
async fn a_malformed_client_message_ends_the_connection() {
    let running = start().await;
    let mut socket = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    socket.send(Message::Text(r#"{"type":"subscribe","accountId":"x"}"#.into())).await.unwrap();
    let ended = timeout(Duration::from_secs(5), async {
        while let Some(message) = socket.next().await {
            if matches!(message, Ok(Message::Close(_)) | Err(_)) {
                return;
            }
        }
    })
    .await;
    assert!(ended.is_ok());
}

async fn subscribe_trades(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>) -> FeedServerMessage {
    let subscribe = FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: SymbolCode::parse("005930").unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    next_control(socket).await
}

#[tokio::test]
async fn an_idle_connection_is_pinged_so_that_nothing_on_the_way_drops_it() {
    let running = start().await;
    let mut socket = connect(&running, &ticket_for(AccountId::from_bytes([1; 16]), Audience::Rt, NOW)).await.unwrap();
    assert!(matches!(subscribe_trades(&mut socket).await, FeedServerMessage::Subscribed { .. }));

    for _ in 0..2 {
        tokio::time::pause();
        tokio::time::advance(KEEPALIVE_INTERVAL).await;
        tokio::time::resume();
        let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
        assert!(matches!(reply, Message::Ping(_)), "{reply:?}");
    }
}

#[tokio::test]
async fn connections_over_the_account_limit_close_with_4029_without_dropping_existing_or_other_accounts() {
    let running = start_with_limit(2).await;
    let account_a = AccountId::from_bytes([1; 16]);
    let account_b = AccountId::from_bytes([2; 16]);
    let ticket_a = ticket_for(account_a, Audience::Rt, NOW);
    let ticket_b = ticket_for(account_b, Audience::Rt, NOW);

    let mut first = connect(&running, &ticket_a).await.unwrap();
    let mut second = connect(&running, &ticket_a).await.unwrap();
    assert!(matches!(subscribe_trades(&mut first).await, FeedServerMessage::Subscribed { .. }));
    assert!(matches!(subscribe_trades(&mut second).await, FeedServerMessage::Subscribed { .. }));

    let mut rejected = connect(&running, &ticket_a).await.unwrap();
    let reply = timeout(Duration::from_secs(5), rejected.next()).await.unwrap().unwrap().unwrap();
    let Message::Close(Some(frame)) = reply else { panic!("{reply:?}") };
    assert_eq!((u16::from(frame.code), frame.reason.as_str()), (4029, "connection_limit"));

    let mut other_account = connect(&running, &ticket_b).await.unwrap();
    assert!(matches!(subscribe_trades(&mut other_account).await, FeedServerMessage::Subscribed { .. }));

    let print = TradePrint { at_ms: 10, price: 70_000, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Krx, strength_centi: None, same_time_ratio_centi: None };
    running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![print] } }).await.unwrap();
    for socket in [&mut first, &mut second, &mut other_account] {
        let message = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
        let Message::Binary(bytes) = message else { panic!("{message:?}") };
        assert!(matches!(FeedFrame::decode(&bytes).unwrap().body, FeedBody::Trades(prints) if prints == vec![print]));
    }
}

#[tokio::test]
async fn closing_a_connection_returns_its_account_slot() {
    let mut running = start_with_limit(1).await;
    let ticket = ticket_for(AccountId::from_bytes([7; 16]), Audience::Rt, NOW);

    let mut first = connect(&running, &ticket).await.unwrap();
    assert!(matches!(subscribe_trades(&mut first).await, FeedServerMessage::Subscribed { .. }));
    let initial = timeout(Duration::from_secs(5), running.demand.recv()).await.unwrap().unwrap();
    assert_eq!(initial.keys.len(), 1);

    let mut over = connect(&running, &ticket).await.unwrap();
    let close = timeout(Duration::from_secs(5), over.next()).await.unwrap().unwrap().unwrap();
    assert!(matches!(close, Message::Close(Some(frame)) if u16::from(frame.code) == 4029 && frame.reason.as_str() == "connection_limit"));

    first.close(None).await.unwrap();
    drop(first);
    let cleared = timeout(Duration::from_secs(5), running.demand.recv()).await.unwrap().unwrap();
    assert!(cleared.keys.is_empty());

    let mut next = connect(&running, &ticket).await.unwrap();
    assert!(matches!(subscribe_trades(&mut next).await, FeedServerMessage::Subscribed { .. }));
}

async fn subscribe_to(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, symbol: &str) -> FeedServerMessage {
    let subscribe = FeedClientMessage::Subscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: SymbolCode::parse(symbol).unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    next_control(socket).await
}

async fn next_control(socket: &mut Socket) -> FeedServerMessage {
    loop {
        let message = raw_control(socket).await;
        if !matches!(message, FeedServerMessage::SymbolLimit { .. }) {
            return message;
        }
    }
}

async fn raw_control(socket: &mut Socket) -> FeedServerMessage {
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Text(text) = reply else { panic!("{reply:?}") };
    serde_json::from_str(&text).unwrap()
}

fn is_rejected(message: &FeedServerMessage, expected: FeedRejectReason) -> bool {
    matches!(message, FeedServerMessage::Rejected { reason, .. } if *reason == expected)
}

async fn until_demand(demand: &mut mpsc::Receiver<HubDemand>, symbol: &str, wanted: bool) {
    let reached = async {
        while demand.recv().await.unwrap().keys.iter().any(|key| key.symbol.as_str() == symbol) != wanted {}
    };
    timeout(Duration::from_secs(30), reached).await.unwrap_or_else(|_| panic!("{symbol} 구독 수요가 {wanted}에 이르지 않았다"));
}

#[tokio::test]
async fn an_accounts_symbol_quota_spans_all_its_connections() {
    let mut running = start_with(HubConfig { account_symbols: 2, ..HubConfig::default() }, ConnectionLimits::default()).await;
    let ticket_a = ticket_for(AccountId::from_bytes([1; 16]), Audience::Rt, NOW);
    let ticket_b = ticket_for(AccountId::from_bytes([2; 16]), Audience::Rt, NOW);
    let mut first = connect(&running, &ticket_a).await.unwrap();
    let mut second = connect(&running, &ticket_a).await.unwrap();
    let mut other = connect(&running, &ticket_b).await.unwrap();

    assert!(matches!(subscribe_to(&mut first, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert!(matches!(subscribe_to(&mut second, "000660").await, FeedServerMessage::Subscribed { .. }));
    assert!(matches!(subscribe_to(&mut second, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert!(is_rejected(&subscribe_to(&mut first, "035420").await, FeedRejectReason::SubscriptionLimit));
    assert!(matches!(subscribe_to(&mut other, "035420").await, FeedServerMessage::Subscribed { .. }));

    until_demand(&mut running.demand, "000660", true).await;
    second.close(None).await.unwrap();
    drop(second);
    until_demand(&mut running.demand, "000660", false).await;
    assert!(matches!(subscribe_to(&mut first, "035420").await, FeedServerMessage::Subscribed { .. }));
}

#[tokio::test]
async fn the_collector_plan_limits_stocks_and_a_changed_plan_rejects_the_dropped_ones() {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("collected-server");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let write = |stocks: &[&str]| {
        let body = serde_json::json!({ "format_version": 1, "date": 20_261_205, "keys": [{ "name": "live-1", "stocks": stocks }] });
        std::fs::write(dir.join("20261205.json.tmp"), body.to_string()).unwrap();
        std::fs::rename(dir.join("20261205.json.tmp"), dir.join("20261205.json")).unwrap();
    };
    write(&["005930", "000660"]);
    let running = start().await;
    let _watcher = spawn_collected_watcher(dir.clone(), || 20_261_205, running.hub.clone(), Duration::from_millis(50)).await;
    let mut socket = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();

    assert!(matches!(subscribe_to(&mut socket, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert!(is_rejected(&subscribe_to(&mut socket, "035420").await, FeedRejectReason::NotCollected));

    write(&["000660"]);
    let dropped = next_control(&mut socket).await;
    assert!(matches!(&dropped, FeedServerMessage::Rejected { symbol, reason: FeedRejectReason::NotCollected, .. } if symbol.as_str() == "005930"), "{dropped:?}");
}

fn tap_record(recv_ms: i64, kind: u8, payload: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&u32::try_from(9 + payload.len()).unwrap().to_le_bytes());
    bytes.extend_from_slice(&recv_ms.to_le_bytes());
    bytes.push(kind);
    bytes.extend_from_slice(payload.as_bytes());
    bytes
}

async fn next_source_state(socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>) -> contract::feed::SourceState {
    loop {
        let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
        let Message::Text(text) = reply else { continue };
        if let FeedServerMessage::Source { state, channel: FeedChannel::Trades, .. } = serde_json::from_str(&text).unwrap() {
            return state;
        }
    }
}

struct WorkDir(std::path::PathBuf);

impl WorkDir {
    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn socket_work_dir(name: &str) -> WorkDir {
    let dir = std::path::Path::new("/tmp").join(format!("fh{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("hub-tap-v1")).unwrap();
    assert!(dir.join("hub-tap-v1").join("live-1.sock").as_os_str().len() < 108, "소켓 경로가 너무 길다");
    WorkDir(dir)
}

#[tokio::test]
async fn a_frame_from_the_collector_socket_reaches_a_subscriber_and_link_state_reaches_late_subscribers() {
    use tokio::io::AsyncWriteExt;
    let dir = socket_work_dir("e2e");
    let listener = tokio::net::UnixListener::bind(dir.path().join("hub-tap-v1").join("live-1.sock")).unwrap();

    let (ingest_events, ingest_rx) = mpsc::channel(64);
    let (demand_tx, mut demand_rx) = mpsc::channel::<HubDemand>(64);
    let (hub, _hub_task) = spawn_hub(HubId(7), HubConfig::default(), ingest_rx, demand_tx);
    let plan = TapPlan { keys: vec![TapKeyPlan { name: KeyName("live-1".to_owned()), stocks: vec![SymbolCode::parse("005930").unwrap()], carries_index: true, carries_vi: true }] };
    let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan));
    let start = KstTime::from_kst_civil(KstDate::new(2026, 12, 7).unwrap(), TimeOfDay::hms(9, 30, 0).unwrap());
    let (commands, _tap, progress) = spawn_tap(TapConfig::new(dir.path().to_path_buf()), Clock::fake(start), plan_rx, ingest_events);
    tokio::spawn(async move {
        while let Some(demand) = demand_rx.recv().await {
            if commands.send(IngestCommand::Demand(demand)).await.is_err() {
                return;
            }
        }
    });
    let app = router(hub, signer().public_key(), Fixed, ConnectionLimits::default());
    let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", tcp.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(tcp, app).await.unwrap() });

    let (mut collector, _) = timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
    collector.write_all(&tap_record((start.unix()) * 1000, 1, "")).await.unwrap();
    tap_signal::link_up(&progress, "live-1").await;
    let mut first = connect_to(&base, &ticket(Audience::Rt, NOW)).await.unwrap();
    assert!(matches!(subscribe_to(&mut first, "005930").await, FeedServerMessage::Subscribed { .. }));
    let trades = DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Trades, venue: FeedVenue::Combined };
    tap_signal::demand_applied(&progress, "live-1", &[trades]).await;

    let at = (start.unix() + 1) * 1000;
    let frame = serde_json::json!({"trnm": "REAL", "data": [{"type": "0B", "item": "005930_AL", "values": {"20": "093001", "10": "71200", "15": "+5", "13": "100", "9081": "KRX", "11": "0"}}]}).to_string();
    collector.write_all(&tap_record(at, 0, &frame)).await.unwrap();
    let message = timeout(Duration::from_secs(5), first.next()).await.unwrap().unwrap().unwrap();
    let Message::Binary(bytes) = message else { panic!("{message:?}") };
    let decoded = FeedFrame::decode(&bytes).unwrap();
    assert!(matches!(&decoded.body, FeedBody::Trades(prints) if prints.len() == 1 && prints[0].price == 71_200 && prints[0].quantity == 5), "{decoded:?}");

    collector.write_all(&tap_record(at + 1000, 2, "")).await.unwrap();
    assert_eq!(next_source_state(&mut first).await, contract::feed::SourceState::Interrupted);
    let mut late = connect_to(&base, &ticket_for(AccountId::from_bytes([9; 16]), Audience::Rt, NOW)).await.unwrap();
    assert!(matches!(subscribe_to(&mut late, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert_eq!(next_source_state(&mut late).await, contract::feed::SourceState::Interrupted);

    collector.write_all(&tap_record(at + 2000, 1, "")).await.unwrap();
    assert_eq!(next_source_state(&mut first).await, contract::feed::SourceState::Restored);
    assert_eq!(next_source_state(&mut late).await, contract::feed::SourceState::Restored);
}

#[tokio::test]
async fn whale_producer_delivers_snapshot_delta_and_link_state_through_feed_hub() {
    let dir = std::env::temp_dir().join(format!("tikk-hub-whale-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let day_str = "20261203";
    let t0 = KstTime::from_kst_civil(KstDate::new(2026, 12, 3).unwrap(), TimeOfDay::hms(9, 10, 0).unwrap());
    let mut writer = shared_data::WhaleLogWriter::open(&shared_data::whale_log_path(&dir, day_str, "k1")).unwrap();
    writer
        .append_one(&shared_data::WhaleLogRecord {
            seq: 1,
            at_ms: t0.unix() * 1_000,
            sec: 33_000,
            symbol: "005930".to_owned(),
            side: shared_data::WhaleLogSide::Buy,
            price_won: 75_000,
            qty: 2_000,
            amount_won: 150_000_000,
            venue: shared_data::WhaleLogVenue::Krx,
        })
        .unwrap();
    let link_path = shared_data::flow_links_path(&dir, day_str, "k1");
    std::fs::create_dir_all(link_path.parent().unwrap()).unwrap();
    std::fs::write(&link_path, format!("{{\"t\":{},\"event\":\"live\"}}\n", t0.unix() * 1_000)).unwrap();

    let clock = Clock::frozen(t0);
    let (ingest_tx, ingest_rx) = mpsc::channel(64);
    let (demand_tx, _demand_rx) = mpsc::channel::<HubDemand>(64);
    let _producer = feed_ingest::spawn_whale_producer(dir.clone(), clock.clone(), ingest_tx, Duration::from_millis(10), Duration::from_secs(90));
    let (hub_handle, _hub_task) = spawn_hub(HubId(7), HubConfig { whales_enabled: true, ..HubConfig::default() }, ingest_rx, demand_tx);
    let app = router(hub_handle, signer().public_key(), Fixed, ConnectionLimits::default());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let request = format!("{base}/v1/feed?ticket={}", ticket(Audience::Rt, NOW)).into_client_request().unwrap();
    let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    let subscribe = FeedClientMessage::Subscribe {
        channel: FeedChannel::Whales,
        venue: FeedVenue::Combined,
        symbol: SymbolCode::parse(WHALE_STREAM_SYMBOL).unwrap(),
        resume_after: None,
        resume_epoch: None,
    };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    assert!(matches!(reply, Message::Text(text) if matches!(serde_json::from_str::<FeedServerMessage>(&text).unwrap(), FeedServerMessage::Subscribed { .. })));

    let snap: WhaleFrame = timeout(Duration::from_secs(5), async {
        loop {
            if let Message::Binary(bytes) = socket.next().await.unwrap().unwrap()
                && let FeedBody::Whales(frame) = FeedFrame::decode(&bytes).unwrap().body
            {
                return frame;
            }
        }
    })
    .await
    .unwrap();
    assert!(snap.reset);
    assert_eq!(snap.events.len(), 1);
    assert_eq!(snap.events[0].code, "005930");

    clock.jump(95);
    let interrupted = timeout(Duration::from_secs(5), async {
        loop {
            if let Message::Text(text) = socket.next().await.unwrap().unwrap()
                && let FeedServerMessage::Source { channel: FeedChannel::Whales, state, .. } = serde_json::from_str::<FeedServerMessage>(&text).unwrap()
            {
                return state;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(interrupted, SourceState::Interrupted);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn global_connection_cap_closes_excess_with_4029_and_releases_slots_on_disconnect() {
    let mut running = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(2), max_connections_per_account: nz(5), ..ConnectionLimits::default() }).await;
    assert_health_counts(&running.base, 0, 2, 0).await;

    let ticket_a = ticket_for(AccountId::from_bytes([1; 16]), Audience::Rt, NOW);
    let ticket_b = ticket_for(AccountId::from_bytes([2; 16]), Audience::Rt, NOW);
    let ticket_c = ticket_for(AccountId::from_bytes([3; 16]), Audience::Rt, NOW);

    let mut first = connect(&running, &ticket_a).await.unwrap();
    let mut second = connect(&running, &ticket_b).await.unwrap();
    assert!(matches!(subscribe_to(&mut first, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert!(matches!(subscribe_to(&mut second, "000660").await, FeedServerMessage::Subscribed { .. }));
    wait_demand(&mut running.demand, |keys| keys.len() == 2).await;
    assert_health_counts(&running.base, 2, 2, 0).await;

    assert_closed_for_connection_limit(&mut connect(&running, &ticket_c).await.unwrap()).await;
    assert_health_counts(&running.base, 2, 2, 1).await;

    let print_a = TradePrint { at_ms: 10, price: 70_100, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Krx, strength_centi: None, same_time_ratio_centi: None };
    let print_b = TradePrint { at_ms: 11, price: 190_100, quantity: 2, side: TradeSide::Sell, venue: PrintVenue::Krx, strength_centi: None, same_time_ratio_centi: None };
    running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![print_a] } }).await.unwrap();
    running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("000660").unwrap(), venue: FeedVenue::Combined, prints: vec![print_b] } }).await.unwrap();
    for (socket, expected) in [(&mut first, print_a), (&mut second, print_b)] {
        let message = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
        let Message::Binary(bytes) = message else { panic!("{message:?}") };
        assert!(matches!(FeedFrame::decode(&bytes).unwrap().body, FeedBody::Trades(prints) if prints == vec![expected]));
    }

    first.close(None).await.unwrap();
    drop(first);
    wait_demand(&mut running.demand, |keys| keys.len() == 1).await;
    assert_health_counts(&running.base, 1, 2, 1).await;

    let mut third = connect(&running, &ticket_c).await.unwrap();
    assert!(matches!(subscribe_to(&mut third, "005930").await, FeedServerMessage::Subscribed { .. }));
    assert_health_counts(&running.base, 2, 2, 1).await;

    second.close(None).await.unwrap();
    drop(second);
    third.close(None).await.unwrap();
    drop(third);
    wait_demand(&mut running.demand, |keys| keys.is_empty()).await;
    assert_health_counts(&running.base, 0, 2, 1).await;
}

#[tokio::test]
async fn concurrent_connects_never_exceed_global_cap_and_release_cleanly() {
    let mut running = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(2), max_connections_per_account: nz(5), ..ConnectionLimits::default() }).await;
    let tickets: Vec<String> = (10u8..18u8).map(|i| ticket_for(AccountId::from_bytes([i; 16]), Audience::Rt, NOW)).collect();
    let results = futures_util::future::join_all(tickets.iter().map(|ticket| connect(&running, ticket))).await;

    let mut sockets = Vec::new();
    let mut rejected = 0;
    for result in results {
        let mut socket = result.unwrap();
        match timeout(Duration::from_millis(500), socket.next()).await {
            Err(_) => sockets.push(socket),
            Ok(message) => {
                assert!(matches!(message, Some(Ok(Message::Close(Some(frame)))) if u16::from(frame.code) == 4029 && frame.reason.as_str() == "connection_limit"));
                rejected += 1;
            }
        }
    }
    assert_eq!((sockets.len(), rejected), (2, 6));
    assert_health_counts(&running.base, 2, 2, 6).await;

    for (socket, symbol) in sockets.iter_mut().zip(["005930", "000660"]) {
        assert!(matches!(subscribe_to(socket, symbol).await, FeedServerMessage::Subscribed { .. }));
    }
    wait_demand(&mut running.demand, |keys| keys.len() == 2).await;

    for mut socket in sockets {
        socket.close(None).await.unwrap();
        drop(socket);
    }
    wait_demand(&mut running.demand, |keys| keys.is_empty()).await;
    assert_health_counts(&running.base, 0, 2, 6).await;

    let next_a = connect(&running, &ticket_for(AccountId::from_bytes([30; 16]), Audience::Rt, NOW)).await;
    let next_b = connect(&running, &ticket_for(AccountId::from_bytes([31; 16]), Audience::Rt, NOW)).await;
    assert!(next_a.is_ok() && next_b.is_ok());
    assert_health_counts(&running.base, 2, 2, 6).await;
}

#[tokio::test]
async fn account_limit_4029_rejection_releases_its_global_slot() {
    let running = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(2), max_connections_per_account: nz(1), ..ConnectionLimits::default() }).await;
    let ticket_a = ticket_for(AccountId::from_bytes([1; 16]), Audience::Rt, NOW);
    let ticket_b = ticket_for(AccountId::from_bytes([2; 16]), Audience::Rt, NOW);
    let ticket_c = ticket_for(AccountId::from_bytes([3; 16]), Audience::Rt, NOW);

    let first_a = connect(&running, &ticket_a).await.unwrap();
    let mut second_a = connect(&running, &ticket_a).await.unwrap();
    let close = timeout(Duration::from_secs(5), second_a.next()).await.unwrap().unwrap().unwrap();
    assert!(matches!(close, Message::Close(Some(frame)) if u16::from(frame.code) == 4029 && frame.reason.as_str() == "connection_limit"));
    assert_health_counts(&running.base, 1, 2, 0).await;

    let mut first_b = connect(&running, &ticket_b).await.unwrap();
    assert!(matches!(subscribe_trades(&mut first_b).await, FeedServerMessage::Subscribed { .. }));
    assert_health_counts(&running.base, 2, 2, 0).await;

    assert_closed_for_connection_limit(&mut connect(&running, &ticket_c).await.unwrap()).await;
    assert_health_counts(&running.base, 2, 2, 1).await;
    drop(first_a);
    drop(first_b);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_4029_reconnect_burst_never_fills_the_node_for_other_accounts() {
    let mut running = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(2), max_connections_per_account: nz(1), ..ConnectionLimits::default() }).await;
    let ticket_a = ticket_for(AccountId::from_bytes([1; 16]), Audience::Rt, NOW);
    let ticket_b = ticket_for(AccountId::from_bytes([2; 16]), Audience::Rt, NOW);

    let first_a = connect(&running, &ticket_a).await.unwrap();

    for _ in 0..3 {
        let a_burst = futures_util::future::join_all((0..20).map(|_| connect(&running, &ticket_a)));
        let b_connect = connect(&running, &ticket_b);
        let (a_results, b_result) = tokio::join!(a_burst, b_connect);

        let mut b_socket = b_result.expect("여유 슬롯이 있어 다른 계정은 붙어야 한다");
        assert!(matches!(subscribe_to(&mut b_socket, "005930").await, FeedServerMessage::Subscribed { .. }));
        wait_demand(&mut running.demand, |keys| keys.len() == 1).await;
        for result in a_results {
            let mut sock = result.expect("계정 상한 초과는 업그레이드한 뒤 4029로 닫혀야 한다");
            let close = timeout(Duration::from_secs(5), sock.next()).await.unwrap().unwrap().unwrap();
            assert!(matches!(close, Message::Close(Some(frame)) if u16::from(frame.code) == 4029 && frame.reason.as_str() == "connection_limit"));
        }
        assert_health_counts(&running.base, 2, 2, 0).await;

        b_socket.close(None).await.unwrap();
        drop(b_socket);
        wait_demand(&mut running.demand, |keys| keys.is_empty()).await;
    }

    drop(first_a);
}

#[tokio::test]
async fn a_quote_only_subscription_through_collector_tap_delivers_snapshot_then_delta() {
    use std::collections::HashSet;
    use tokio::io::AsyncWriteExt;

    let dir = socket_work_dir("quote-e2e");
    let listener = tokio::net::UnixListener::bind(dir.path().join("hub-tap-v1").join("live-1.sock")).unwrap();

    let (ingest_events, ingest_rx) = mpsc::channel(64);
    let (demand_tx, mut demand_rx) = mpsc::channel::<HubDemand>(64);
    let (hub, _hub_task) = spawn_hub(HubId(7), HubConfig::default(), ingest_rx, demand_tx);
    assert!(hub.send_collected(Arc::new(HashSet::from([SymbolCode::parse("005930").unwrap()]))).await);

    let plan = TapPlan { keys: vec![TapKeyPlan { name: KeyName("live-1".to_owned()), stocks: vec![SymbolCode::parse("005930").unwrap()], carries_index: true, carries_vi: true }] };
    let (_plan_tx, plan_rx) = watch::channel(Arc::new(plan));
    let start = KstTime::from_kst_civil(KstDate::new(2026, 12, 7).unwrap(), TimeOfDay::hms(9, 30, 0).unwrap());
    let (commands, _tap, progress) = spawn_tap(TapConfig::new(dir.path().to_path_buf()), Clock::fake(start), plan_rx, ingest_events);
    tokio::spawn(async move {
        while let Some(demand) = demand_rx.recv().await {
            if commands.send(IngestCommand::Demand(demand)).await.is_err() {
                return;
            }
        }
    });
    let app = router(hub, signer().public_key(), Fixed, ConnectionLimits::default());
    let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", tcp.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(tcp, app).await.unwrap() });

    let (mut collector, _) = timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
    collector.write_all(&tap_record(start.unix() * 1000, 1, "")).await.unwrap();
    tap_signal::link_up(&progress, "live-1").await;

    let mut socket = connect_to(&base, &ticket(Audience::Rt, NOW)).await.unwrap();
    let send_sub = |channel: FeedChannel, venue: FeedVenue, symbol: &str| {
        serde_json::to_string(&FeedClientMessage::Subscribe { channel, venue, symbol: SymbolCode::parse(symbol).unwrap(), resume_after: None, resume_epoch: None }).unwrap()
    };

    for (venue, symbol, reason) in [
        (FeedVenue::Combined, "IDX:001", FeedRejectReason::UnsupportedStream),
        (FeedVenue::Krx, "IDX:001", FeedRejectReason::UnsupportedStream),
        (FeedVenue::Nxt, "IDX:001", FeedRejectReason::UnsupportedStream),
        (FeedVenue::Combined, "000660", FeedRejectReason::NotCollected),
        (FeedVenue::Krx, "000660", FeedRejectReason::NotCollected),
        (FeedVenue::Nxt, "000660", FeedRejectReason::NotCollected),
    ] {
        socket.send(Message::Text(send_sub(FeedChannel::Quote, venue, symbol).into())).await.unwrap();
        assert!(is_rejected(&next_control(&mut socket).await, reason));
    }

    socket.send(Message::Text(send_sub(FeedChannel::Quote, FeedVenue::Combined, "005930").into())).await.unwrap();
    let FeedServerMessage::Subscribed { channel: FeedChannel::Quote, venue: FeedVenue::Combined, symbol_id, .. } = next_control(&mut socket).await else {
        panic!("quote Subscribed를 기대했다")
    };
    let mut krx_socket = connect_to(&base, &ticket_for(AccountId::from_bytes([2; 16]), Audience::Rt, NOW)).await.unwrap();
    krx_socket.send(Message::Text(send_sub(FeedChannel::Quote, FeedVenue::Krx, "005930").into())).await.unwrap();
    let FeedServerMessage::Subscribed { channel: FeedChannel::Quote, venue: FeedVenue::Krx, symbol_id: krx_symbol_id, .. } = next_control(&mut krx_socket).await else {
        panic!("krx quote Subscribed를 기대했다")
    };
    let mut nxt_socket = connect_to(&base, &ticket_for(AccountId::from_bytes([3; 16]), Audience::Rt, NOW)).await.unwrap();
    nxt_socket.send(Message::Text(send_sub(FeedChannel::Quote, FeedVenue::Nxt, "005930").into())).await.unwrap();
    let FeedServerMessage::Subscribed { channel: FeedChannel::Quote, venue: FeedVenue::Nxt, symbol_id: nxt_symbol_id, .. } = next_control(&mut nxt_socket).await else {
        panic!("nxt quote Subscribed를 기대했다")
    };
    let quotes = FeedVenue::ALL.map(|venue| DemandKey { symbol: SymbolCode::parse("005930").unwrap(), channel: FeedChannel::Quote, venue });
    tap_signal::demand_applied(&progress, "live-1", &quotes).await;

    let first_at = (start.unix() + 1) * 1000;
    let first_frame = serde_json::json!({
        "trnm": "REAL",
        "data": [{
            "type": "0B",
            "item": "005930_AL",
            "values": {"20": "093001", "10": "+71200", "11": "+1200", "13": "10000", "14": "710", "15": "+5", "16": "+70500", "17": "+71500", "18": "-70100", "9081": "KRX"}
        }]
    })
    .to_string();
    collector.write_all(&tap_record(first_at, 0, &first_frame)).await.unwrap();

    let first_msg = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Binary(first_bytes) = first_msg else { panic!("{first_msg:?}") };
    let first_decoded = FeedFrame::decode(&first_bytes).unwrap();
    assert_eq!(first_decoded.kind, FrameKind::Snapshot);
    assert_eq!((first_decoded.venue, first_decoded.symbol, first_decoded.sequence), (FeedVenue::Combined, symbol_id, Sequence(1)));
    assert_eq!(
        first_decoded.body,
        FeedBody::Quote(QuoteState {
            at_ms: first_at,
            price: 71_200,
            previous_close: 70_000,
            open: 70_500,
            high: 71_500,
            low: 70_100,
            volume: 10_000,
            traded_won: 710_000_000,
        })
    );

    let krx_msg = timeout(Duration::from_secs(5), krx_socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Binary(krx_bytes) = krx_msg else { panic!("{krx_msg:?}") };
    let krx_decoded = FeedFrame::decode(&krx_bytes).unwrap();
    assert_eq!(krx_decoded.kind, FrameKind::Snapshot);
    assert_eq!((krx_decoded.venue, krx_decoded.symbol, krx_decoded.sequence), (FeedVenue::Krx, krx_symbol_id, Sequence(1)));
    assert_eq!(
        krx_decoded.body,
        FeedBody::Quote(QuoteState {
            at_ms: first_at,
            price: 71_200,
            previous_close: 70_000,
            open: 0,
            high: 0,
            low: 0,
            volume: 0,
            traded_won: 0,
        })
    );
    assert!(timeout(Duration::from_millis(150), nxt_socket.next()).await.is_err());

    let second_at = (start.unix() + 2) * 1000;
    let second_frame = serde_json::json!({
        "trnm": "REAL",
        "data": [{
            "type": "0B",
            "item": "005930_AL",
            "values": {"20": "093002", "10": "+71800", "11": "+1800", "13": "12500", "14": "890", "15": "+10", "16": "+70500", "17": "+71800", "18": "-70100", "9081": "NXT"}
        }]
    })
    .to_string();
    collector.write_all(&tap_record(second_at, 0, &second_frame)).await.unwrap();

    let second_msg = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Binary(second_bytes) = second_msg else { panic!("{second_msg:?}") };
    let second_decoded = FeedFrame::decode(&second_bytes).unwrap();
    assert_eq!(second_decoded.kind, FrameKind::Delta);
    assert_eq!((second_decoded.venue, second_decoded.symbol, second_decoded.sequence), (FeedVenue::Combined, symbol_id, Sequence(2)));
    assert_eq!(
        second_decoded.body,
        FeedBody::Quote(QuoteState {
            at_ms: second_at,
            price: 71_800,
            previous_close: 70_000,
            open: 70_500,
            high: 71_800,
            low: 70_100,
            volume: 12_500,
            traded_won: 890_000_000,
        })
    );

    let nxt_msg = timeout(Duration::from_secs(5), nxt_socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Binary(nxt_bytes) = nxt_msg else { panic!("{nxt_msg:?}") };
    let nxt_decoded = FeedFrame::decode(&nxt_bytes).unwrap();
    assert_eq!(nxt_decoded.kind, FrameKind::Snapshot);
    assert_eq!((nxt_decoded.venue, nxt_decoded.symbol, nxt_decoded.sequence), (FeedVenue::Nxt, nxt_symbol_id, Sequence(1)));
    assert_eq!(
        nxt_decoded.body,
        FeedBody::Quote(QuoteState {
            at_ms: second_at,
            price: 71_800,
            previous_close: 70_000,
            open: 0,
            high: 0,
            low: 0,
            volume: 0,
            traded_won: 0,
        })
    );
    assert!(timeout(Duration::from_millis(150), krx_socket.next()).await.is_err());
}

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn assert_closed_for_connection_limit(socket: &mut Socket) {
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Close(Some(frame)) = reply else { panic!("{reply:?}") };
    assert_eq!((u16::from(frame.code), frame.reason.as_str()), (4029, "connection_limit"));
}

async fn send_subscribe(socket: &mut Socket, channel: FeedChannel, symbol: &str) -> FeedServerMessage {
    let subscribe = FeedClientMessage::Subscribe { channel, venue: FeedVenue::Combined, symbol: SymbolCode::parse(symbol).unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    next_control(socket).await
}

async fn assert_receives_print(socket: &mut Socket, print: TradePrint) {
    let message = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Binary(bytes) = message else { panic!("{message:?}") };
    assert!(matches!(FeedFrame::decode(&bytes).unwrap().body, FeedBody::Trades(prints) if prints == vec![print]));
}

#[tokio::test]
async fn a_full_house_of_visitors_still_admits_accounts_and_keeps_every_visitor() {
    let running = start().await;
    let mut visitors = Vec::new();
    for address in 1..=15 {
        for _ in 0..10 {
            let mut socket = connect(&running, &visitor_ticket(address)).await.unwrap();
            assert!(matches!(subscribe_trades(&mut socket).await, FeedServerMessage::Subscribed { .. }));
            visitors.push(socket);
        }
    }

    let mut over = connect(&running, &visitor_ticket(16)).await.unwrap();
    assert_closed_for_connection_limit(&mut over).await;
    let mut account = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    assert!(matches!(subscribe_trades(&mut account).await, FeedServerMessage::Subscribed { .. }));

    let print = TradePrint { at_ms: 10, price: 70_000, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Krx, strength_centi: None, same_time_ratio_centi: None };
    running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![print] } }).await.unwrap();
    for socket in visitors.iter_mut().chain([&mut account]) {
        assert_receives_print(socket, print).await;
    }

    let health = fetch_health(&running.base).await;
    assert_eq!((&health["connections"], &health["maxConnections"], &health["rejectedConnections"]), (&serde_json::json!(151), &serde_json::json!(300), &serde_json::json!(0)), "{health}");
    assert_eq!((&health["visitorConnections"], &health["maxVisitorConnections"], &health["maxVisitorConnectionsPerAddress"], &health["rejectedVisitorConnections"]), (&serde_json::json!(150), &serde_json::json!(150), &serde_json::json!(10), &serde_json::json!(1)), "{health}");
}

#[tokio::test]
async fn one_address_holds_ten_visitor_connections_and_a_closed_one_returns_its_place() {
    let mut running = start().await;
    let mut held = Vec::new();
    for _ in 0..10 {
        held.push(connect(&running, &visitor_ticket(1)).await.unwrap());
    }
    let mut eleventh = connect(&running, &visitor_ticket(1)).await.unwrap();
    assert_closed_for_connection_limit(&mut eleventh).await;
    let mut elsewhere = connect(&running, &visitor_ticket(2)).await.unwrap();
    assert!(matches!(subscribe_trades(&mut elsewhere).await, FeedServerMessage::Subscribed { .. }));

    let mut first = held.remove(0);
    assert!(matches!(send_subscribe(&mut first, FeedChannel::Trades, "000660").await, FeedServerMessage::Subscribed { .. }));
    wait_demand(&mut running.demand, |keys| keys.iter().any(|key| key.symbol.as_str() == "000660")).await;
    first.close(None).await.unwrap();
    drop(first);
    wait_demand(&mut running.demand, |keys| keys.iter().all(|key| key.symbol.as_str() != "000660")).await;
    let mut next = connect(&running, &visitor_ticket(1)).await.unwrap();
    assert!(matches!(subscribe_trades(&mut next).await, FeedServerMessage::Subscribed { .. }));
}

#[tokio::test]
async fn the_visitor_caps_follow_the_configured_limits() {
    let limits = ConnectionLimits { max_visitor_connections_per_address: nz(1), max_visitor_connections: Some(nz(2)), ..ConnectionLimits::default() };
    let running = start_with(HubConfig::default(), limits).await;
    let mut first = connect(&running, &visitor_ticket(1)).await.unwrap();
    let mut same_address = connect(&running, &visitor_ticket(1)).await.unwrap();
    assert_closed_for_connection_limit(&mut same_address).await;
    let mut second = connect(&running, &visitor_ticket(2)).await.unwrap();
    let mut third = connect(&running, &visitor_ticket(3)).await.unwrap();
    assert_closed_for_connection_limit(&mut third).await;
    for socket in [&mut first, &mut second] {
        assert!(matches!(subscribe_trades(socket).await, FeedServerMessage::Subscribed { .. }));
    }
}

#[tokio::test]
async fn visitors_take_at_most_half_of_a_small_node_by_default_and_a_full_node_closes_them_with_4029() {
    let small = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(4), ..ConnectionLimits::default() }).await;
    let mut visitors = Vec::new();
    for address in 1..=2 {
        visitors.push(connect(&small, &visitor_ticket(address)).await.unwrap());
    }
    let mut third = connect(&small, &visitor_ticket(3)).await.unwrap();
    assert_closed_for_connection_limit(&mut third).await;
    let _first_account = connect(&small, &ticket(Audience::Rt, NOW)).await.unwrap();
    let _second_account = connect(&small, &ticket(Audience::Rt, NOW)).await.unwrap();

    let full = start_with(HubConfig::default(), ConnectionLimits { max_connections: nz(2), ..ConnectionLimits::default() }).await;
    let _first = connect(&full, &ticket(Audience::Rt, NOW)).await.unwrap();
    let _second = connect(&full, &ticket(Audience::Rt, NOW)).await.unwrap();
    let mut visitor = connect(&full, &visitor_ticket(1)).await.unwrap();
    assert_closed_for_connection_limit(&mut visitor).await;
    assert_closed_for_connection_limit(&mut connect(&full, &ticket(Audience::Rt, NOW)).await.unwrap()).await;
}

#[tokio::test]
async fn a_visitor_connection_holds_two_symbols_across_four_channels_while_an_account_keeps_a_hundred() {
    let running = start().await;
    let mut first = connect(&running, &visitor_ticket(1)).await.unwrap();
    let mut second = connect(&running, &visitor_ticket(1)).await.unwrap();
    for socket in [&mut first, &mut second] {
        assert_eq!(raw_control(socket).await, FeedServerMessage::SymbolLimit { symbols: 2 });
        for symbol in ["000001", "000002"] {
            for channel in [FeedChannel::Bars, FeedChannel::Book, FeedChannel::Trades, FeedChannel::Program] {
                let reply = send_subscribe(socket, channel, symbol).await;
                assert!(matches!(reply, FeedServerMessage::Subscribed { .. }), "{channel:?} {symbol}: {reply:?}");
            }
        }
        for channel in [FeedChannel::Bars, FeedChannel::Book, FeedChannel::Trades, FeedChannel::Program] {
            let over = send_subscribe(socket, channel, "000003").await;
            assert!(is_rejected(&over, FeedRejectReason::SubscriptionLimit), "{channel:?} {over:?}");
        }
    }

    let mut account = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    for n in 0..100 {
        send_expecting_subscribed(&mut account, FeedChannel::Trades, &format!("{n:06}")).await;
    }
    let over = send_subscribe(&mut account, FeedChannel::Trades, "000100").await;
    assert!(is_rejected(&over, FeedRejectReason::SubscriptionLimit), "{over:?}");
}

async fn send_expecting_subscribed(socket: &mut Socket, channel: FeedChannel, symbol: &str) {
    let subscribe = FeedClientMessage::Subscribe { channel, venue: FeedVenue::Combined, symbol: SymbolCode::parse(symbol).unwrap(), resume_after: None, resume_epoch: None };
    socket.send(Message::Text(serde_json::to_string(&subscribe).unwrap().into())).await.unwrap();
    let reply = raw_control(socket).await;
    assert!(matches!(reply, FeedServerMessage::Subscribed { .. }), "{channel:?} {symbol}: {reply:?}");
}

fn feed_limits(visitor_symbols: u32, visitor_connections_per_address: u32, connections_per_account: u32) -> String {
    format!(r#"{{"visitorSymbols":{visitor_symbols},"visitorConnectionsPerAddress":{visitor_connections_per_address},"connectionsPerAccount":{connections_per_account}}}"#)
}

async fn put_feed_limits(base: &str, body: &str) {
    let (status, applied) = ask(base, "PUT", "/internal/v1/feed-limits", body).await;
    assert_eq!((status, serde_json::from_str::<serde_json::Value>(&applied).unwrap()), (200, serde_json::from_str(body).unwrap()), "{applied}");
}

fn shown_feed_limits(health: &serde_json::Value) -> (u64, u64, u64) {
    let number = |name: &str| health[name].as_u64().unwrap();
    (number("maxVisitorSymbols"), number("maxVisitorConnectionsPerAddress"), number("maxConnectionsPerAccount"))
}

#[tokio::test]
async fn new_feed_limits_apply_to_the_next_connection_and_symbol_and_keep_what_is_already_held() {
    let limits = ConnectionLimits { max_connections_per_account: nz(1), max_visitor_connections_per_address: nz(1), ..ConnectionLimits::default() };
    let running = start_with(HubConfig::default(), limits).await;
    assert_eq!(shown_feed_limits(&fetch_health(&running.base).await), (2, 1, 1));
    let mut visitor = connect(&running, &visitor_ticket(1)).await.unwrap();
    assert_eq!(raw_control(&mut visitor).await, FeedServerMessage::SymbolLimit { symbols: 2 });
    send_expecting_subscribed(&mut visitor, FeedChannel::Trades, "005930").await;
    send_expecting_subscribed(&mut visitor, FeedChannel::Trades, "000002").await;
    assert!(is_rejected(&send_subscribe(&mut visitor, FeedChannel::Trades, "000003").await, FeedRejectReason::SubscriptionLimit));
    let mut account = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    send_expecting_subscribed(&mut account, FeedChannel::Trades, "005930").await;
    assert_refused(&running, &ticket(Audience::Rt, NOW)).await;
    assert_refused(&running, &visitor_ticket(1)).await;

    put_feed_limits(&running.base, &feed_limits(3, 2, 2)).await;

    assert_eq!(shown_feed_limits(&fetch_health(&running.base).await), (3, 2, 2));
    assert_eq!(raw_control(&mut visitor).await, FeedServerMessage::SymbolLimit { symbols: 3 });
    send_expecting_subscribed(&mut visitor, FeedChannel::Trades, "000003").await;
    let mut second_visitor = connect(&running, &visitor_ticket(1)).await.unwrap();
    assert_eq!(raw_control(&mut second_visitor).await, FeedServerMessage::SymbolLimit { symbols: 3 });
    let mut second_account = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    send_expecting_subscribed(&mut second_account, FeedChannel::Book, "000002").await;

    put_feed_limits(&running.base, &feed_limits(1, 1, 1)).await;

    assert_eq!(raw_control(&mut visitor).await, FeedServerMessage::SymbolLimit { symbols: 1 });
    assert_eq!(raw_control(&mut second_visitor).await, FeedServerMessage::SymbolLimit { symbols: 1 });
    send_expecting_subscribed(&mut visitor, FeedChannel::Book, "000003").await;
    assert!(is_rejected(&send_subscribe(&mut visitor, FeedChannel::Trades, "000004").await, FeedRejectReason::SubscriptionLimit));
    assert_refused(&running, &ticket(Audience::Rt, NOW)).await;
    assert_refused(&running, &visitor_ticket(1)).await;
    let print = send_print(&running, 70_100).await;
    for socket in [&mut visitor, &mut account] {
        wait_for_print(socket, print).await;
    }
    send_expecting_subscribed(&mut account, FeedChannel::Book, "005930").await;
    assert_eq!(fetch_health(&running.base).await["connections"], serde_json::json!(4));
}

#[tokio::test]
async fn an_unchanged_visitor_symbol_limit_is_not_announced_again() {
    let running = start().await;
    let mut visitor = connect(&running, &visitor_ticket(1)).await.unwrap();
    assert_eq!(raw_control(&mut visitor).await, FeedServerMessage::SymbolLimit { symbols: 2 });

    put_feed_limits(&running.base, &feed_limits(2, 3, 4)).await;

    send_expecting_subscribed(&mut visitor, FeedChannel::Trades, "005930").await;
}

#[tokio::test]
async fn feed_limits_outside_the_range_or_a_broken_body_are_refused_and_change_nothing() {
    let running = start().await;
    let before = shown_feed_limits(&fetch_health(&running.base).await);
    assert_eq!(before, (2, 10, 5));
    let broken = [feed_limits(0, 10, 5), feed_limits(101, 10, 5), feed_limits(2, 0, 5), feed_limits(2, 101, 5), feed_limits(2, 10, 0), feed_limits(2, 10, 51), r#"{"visitorSymbols":3}"#.to_owned(), feed_limits(3, 3, 3).replace('}', r#","extra":1}"#), "[".to_owned(), String::new()];
    for body in &broken {
        assert_eq!(ask(&running.base, "PUT", "/internal/v1/feed-limits", body).await.0, 400, "{body}");
        assert_eq!(shown_feed_limits(&fetch_health(&running.base).await), before, "{body}");
    }
    let oversized = feed_limits(3, 3, 3).replace('}', &format!("{}}}", " ".repeat(2_000)));
    assert_eq!(ask(&running.base, "PUT", "/internal/v1/feed-limits", &oversized).await.0, 413);
    for method in ["GET", "POST", "DELETE"] {
        assert_eq!(ask(&running.base, method, "/internal/v1/feed-limits", &feed_limits(3, 3, 3)).await.0, 405, "{method}");
    }
    assert_eq!(shown_feed_limits(&fetch_health(&running.base).await), before);
    put_feed_limits(&running.base, &feed_limits(100, 100, 50)).await;
}

#[tokio::test]
async fn feed_limits_are_not_accepted_once_the_hub_has_stopped() {
    let (_ingest, ingest_rx) = mpsc::channel(8);
    let (demand_tx, _demand) = mpsc::channel(8);
    let (handle, task) = spawn_hub(HubId(7), HubConfig::default(), ingest_rx, demand_tx);
    let app = router(handle, signer().public_key(), Fixed, ConnectionLimits::default());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());

    assert_eq!(ask(&base, "PUT", "/internal/v1/feed-limits", &feed_limits(3, 3, 3)).await.0, 503);

    assert_eq!(shown_feed_limits(&fetch_health(&base).await), (2, 10, 5));
}

#[tokio::test]
async fn visitors_watch_only_the_channels_of_the_chart_screen() {
    let channels = [
        (FeedChannel::Trades, "005930", true),
        (FeedChannel::Book, "005930", true),
        (FeedChannel::Quote, "005930", true),
        (FeedChannel::Bars, "005930", true),
        (FeedChannel::Index, "IDX:001", true),
        (FeedChannel::Program, "005930", true),
        (FeedChannel::Brokers, "005930", false),
        (FeedChannel::AfterHours, "005930", true),
        (FeedChannel::Vi, VI_STREAM_SYMBOL, true),
        (FeedChannel::Whales, WHALE_STREAM_SYMBOL, false),
        (FeedChannel::Expected, "005930", true),
    ];
    assert_eq!(channels.map(|(channel, ..)| channel), FeedChannel::ALL);
    let running = start_with(HubConfig { whales_enabled: true, ..HubConfig::default() }, ConnectionLimits::default()).await;
    let mut visitor = connect(&running, &visitor_ticket(1)).await.unwrap();
    let mut account = connect(&running, &ticket(Audience::Rt, NOW)).await.unwrap();
    for (channel, symbol, open) in channels {
        let watched = send_subscribe(&mut account, channel, symbol).await;
        assert!(matches!(watched, FeedServerMessage::Subscribed { .. }), "{channel:?} {watched:?}");
        let reply = send_subscribe(&mut visitor, channel, symbol).await;
        if open {
            assert!(matches!(reply, FeedServerMessage::Subscribed { .. }), "{channel:?} {reply:?}");
        } else {
            assert!(is_rejected(&reply, FeedRejectReason::UnsupportedStream), "{channel:?} {reply:?}");
        }
    }
}
