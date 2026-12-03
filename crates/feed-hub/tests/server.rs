use contract::SymbolCode;
use contract::device::DeviceKeyFingerprint;
use contract::feed::*;
use contract::ingest::{DemandKey, HubDemand, HubId, IngestEvent, MarketData};
use contract::ticket::{AccountId, Audience, CellId, TicketClaims, TicketId, TicketSigner};
use feed_hub::{DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT, HubConfig, Now, router, spawn_hub};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio::time::{Duration, timeout};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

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
    let cell = (audience == Audience::Gw).then_some(CellId(0));
    let claims = TicketClaims::new(audience, cell, account, DeviceKeyFingerprint::from_bytes([2; 32]), TicketId::from_bytes([3; 16]), issued_at).unwrap();
    signer().sign(&claims)
}

struct Running {
    base: String,
    ingest: mpsc::Sender<IngestEvent>,
    demand: mpsc::Receiver<HubDemand>,
}

async fn start() -> Running {
    start_with_limit(DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT).await
}

async fn start_with_limit(max_connections_per_account: usize) -> Running {
    let (ingest, ingest_rx) = mpsc::channel(64);
    let (demand_tx, demand) = mpsc::channel(64);
    let (handle, _task) = spawn_hub(HubId(7), HubConfig::default(), ingest_rx, demand_tx);
    let app = router(handle, signer().public_key(), Fixed, max_connections_per_account);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("ws://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Running { base, ingest, demand }
}

async fn connect(running: &Running, ticket: &str) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, u16> {
    let request = format!("{}/v1/feed?ticket={ticket}", running.base).into_client_request().unwrap();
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
    assert_eq!(connect(&running, &ticket(Audience::Gw, NOW)).await.err(), Some(401));
    assert_eq!(connect(&running, &ticket(Audience::Rt, NOW - 60)).await.err(), Some(401));
    let forged = TicketSigner::from_seed(&[9; 32]).unwrap().sign(&TicketClaims::new(Audience::Rt, None, AccountId::from_bytes([1; 16]), DeviceKeyFingerprint::from_bytes([2; 32]), TicketId::from_bytes([3; 16]), NOW).unwrap());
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

    let print = |n: u32| TradePrint { at_ms: 1, price: 70_000 + n, quantity: 1, side: TradeSide::Sell, venue: PrintVenue::Unknown };
    for n in 0..2 {
        running.ingest.send(IngestEvent::Data { data: MarketData::Trades { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Combined, prints: vec![print(n)] } }).await.unwrap();
        let message = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
        let Message::Binary(bytes) = message else { panic!("{message:?}") };
        let frame = FeedFrame::decode(&bytes).unwrap();
        assert_eq!((frame.symbol, frame.sequence.0), (symbol_id, u64::from(n) + 1));
        assert_eq!(frame.kind, if n == 0 { FrameKind::Snapshot } else { FrameKind::Delta });
        assert!(matches!(&frame.body, FeedBody::Trades(prints) if prints.last() == Some(&print(n))));
    }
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
    let reply = timeout(Duration::from_secs(5), socket.next()).await.unwrap().unwrap().unwrap();
    let Message::Text(text) = reply else { panic!("{reply:?}") };
    serde_json::from_str(&text).unwrap()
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

    let print = TradePrint { at_ms: 10, price: 70_000, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Krx };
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
