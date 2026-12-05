use std::collections::{BTreeSet, HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use contract::feed::{FeedChannel, FeedVenue, TradeSide};
use contract::ingest::{DemandKey, MarketData};
use contract::{Broker, SymbolCode};
use domain::{KstDate, KstTime, TimeOfDay};
use feed_ingest::expected::NxtListing;
use feed_ingest::kis_live::KisFactory;
use feed_ingest::live::{Factories, KiwoomFactory};
use feed_ingest::{BlockReason, KeyName, KeyRole, KeySpec, SessionEvent, SessionFactory};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use futures::future::BoxFuture;
use futures::{Sink, Stream, StreamExt};
use serde_json::Value;
use server::clock::{Clock, kst};
use server::config::{KisCredentials, Secret};
use server::kis::auth::KisAuth;
use server::kis::stream::{Connector, Socket};
use server::kis::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

const WAIT: Duration = Duration::from_secs(120);
const TOKEN: &str = r#"{"access_token":"FAKE-KIS-TOKEN-issued","access_token_token_expired":"2026-11-23 09:30:00","token_type":"Bearer","expires_in":86400}"#;
const APPROVAL: &str = r#"{"approval_key":"FAKE-KIS-APPROVAL-issued"}"#;
const IN_USE_ELSEWHERE: &str = r#"{"header":{"tr_id":null},"body":{"rt_cd":"9","msg_cd":"OPSP8996","msg1":"ALREADY IN USE appkey"}}"#;

fn now() -> KstTime {
    kst(KstDate::new(2026, 11, 22).unwrap(), 9, 30, 0)
}

struct TokenAndApproval {
    approvals: Mutex<usize>,
}

impl Transport for TokenAndApproval {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let body = if req.path == "/oauth2/Approval" {
            *self.approvals.lock().unwrap() += 1;
            APPROVAL
        } else {
            TOKEN
        };
        Box::pin(async move { Ok(HttpResponse { status: 200, tr_cont: None, body: body.to_owned() }) })
    }
}

struct ChannelSocket {
    incoming: UnboundedReceiver<Result<Message, WsError>>,
    outgoing: UnboundedSender<Message>,
}

impl Stream for ChannelSocket {
    type Item = Result<Message, WsError>;

    fn poll_next(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<Option<Self::Item>> {
        std::pin::Pin::new(&mut self.incoming).poll_next(cx)
    }
}

impl Sink<Message> for ChannelSocket {
    type Error = WsError;

    fn poll_ready(self: std::pin::Pin<&mut Self>, _: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), Self::Error>> {
        std::task::Poll::Ready(Ok(()))
    }

    fn start_send(self: std::pin::Pin<&mut Self>, message: Message) -> Result<(), Self::Error> {
        self.outgoing.unbounded_send(message).map_err(|_| WsError::ConnectionClosed)
    }

    fn poll_flush(self: std::pin::Pin<&mut Self>, _: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), Self::Error>> {
        std::task::Poll::Ready(Ok(()))
    }

    fn poll_close(self: std::pin::Pin<&mut Self>, _: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), Self::Error>> {
        self.outgoing.close_channel();
        std::task::Poll::Ready(Ok(()))
    }
}

struct Peer {
    to_client: UnboundedSender<Result<Message, WsError>>,
    from_client: UnboundedReceiver<Message>,
}

impl Peer {
    fn say(&self, text: &str) {
        self.to_client.unbounded_send(Ok(Message::Text(text.into()))).unwrap();
    }

    async fn heard(&mut self) -> (bool, String, String) {
        let message = tokio::time::timeout(WAIT, self.from_client.next()).await.expect("클라이언트가 보내지 않았다").expect("연결이 닫혔다");
        let Message::Text(text) = message else { panic!("글이 아니다: {message:?}") };
        let value: Value = serde_json::from_str(text.as_str()).unwrap();
        let input = &value["body"]["input"];
        (value["header"]["tr_type"] == "1", input["tr_id"].as_str().unwrap().to_owned(), input["tr_key"].as_str().unwrap().to_owned())
    }

    fn registered_so_far(&mut self) -> BTreeSet<(String, String)> {
        let mut registered = BTreeSet::new();
        while let Ok(Message::Text(text)) = self.from_client.try_recv() {
            let value: Value = serde_json::from_str(text.as_str()).unwrap();
            if value["header"]["tr_type"] == "1" {
                registered.insert((value["body"]["input"]["tr_id"].as_str().unwrap().to_owned(), value["body"]["input"]["tr_key"].as_str().unwrap().to_owned()));
            }
        }
        registered
    }
}

#[derive(Clone, Default)]
struct ScriptedConnector {
    sockets: Arc<Mutex<VecDeque<Socket>>>,
    attempts: Arc<Mutex<usize>>,
}

impl ScriptedConnector {
    fn queue_connection(&self) -> Peer {
        let (to_client, incoming) = unbounded();
        let (outgoing, from_client) = unbounded();
        self.sockets.lock().unwrap().push_back(Box::new(ChannelSocket { incoming, outgoing }));
        Peer { to_client, from_client }
    }

    fn attempts(&self) -> usize {
        *self.attempts.lock().unwrap()
    }
}

impl Connector for ScriptedConnector {
    fn connect(&self) -> BoxFuture<'_, Result<Socket, WsError>> {
        *self.attempts.lock().unwrap() += 1;
        let next = self.sockets.lock().unwrap().pop_front();
        Box::pin(async move { next.ok_or(WsError::ConnectionClosed) })
    }
}

fn frame(tr_id: &str, width: usize, fields: &[(usize, &str)]) -> String {
    let mut all = vec![String::new(); width];
    for (index, value) in fields {
        all[*index] = (*value).to_owned();
    }
    format!("0|{tr_id}|001|{}", all.join("^"))
}

fn standby() -> KeySpec {
    KeySpec { name: KeyName("kis-1".into()), broker: Broker::Kis, role: KeyRole::Standby, capacity: 40 }
}

struct Rig {
    factory: KisFactory,
    connector: ScriptedConnector,
    transport: Arc<TokenAndApproval>,
    _dir: tempfile::TempDir,
}

fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let transport = Arc::new(TokenAndApproval { approvals: Mutex::new(0) });
    let clock = Clock::fake(now());
    let credentials = KisCredentials { app_key: Secret::new("FAKE-KIS-APPKEY-feed".into()), app_secret: Secret::new("FAKE-KIS-SECRET-feed".into()) };
    let auth = KisAuth::new(credentials, dir.path().join("kis-token.test.json"), transport.clone(), clock.clone());
    let connector = ScriptedConnector::default();
    let shared = connector.clone();
    let factory = KisFactory::new(clock, HashMap::from([(standby().name, auth)]), Box::new(move || Box::new(shared.clone())));
    Rig { factory, connector, transport, _dir: dir }
}

fn demand(symbol: &str, channel: FeedChannel, venue: FeedVenue) -> DemandKey {
    DemandKey { symbol: SymbolCode::parse(symbol).unwrap(), channel, venue }
}

async fn next_data(events: &mut mpsc::Receiver<(KeyName, SessionEvent)>) -> MarketData {
    loop {
        let (name, event) = tokio::time::timeout(WAIT, events.recv()).await.expect("이벤트가 오지 않았다").expect("세션이 끝났다");
        assert_eq!(name, standby().name);
        match event {
            SessionEvent::Live => {}
            SessionEvent::Data(data) => return data,
            SessionEvent::Blocked(reason) => panic!("막혔다: {reason:?}"),
        }
    }
}

fn trade_fields() -> Vec<(usize, &'static str)> {
    vec![(0, "005930"), (1, "093001"), (2, "71200"), (3, "2"), (4, "300"), (5, "0.42"), (12, "15"), (13, "1200"), (18, "112.34"), (21, "1")]
}

#[tokio::test(start_paused = true)]
async fn synthetic_frames_become_trades_bars_books_and_index_levels_through_the_shared_normalizer() {
    let mut rig = rig();
    let mut peer = rig.connector.queue_connection();
    let (events, mut received) = mpsc::channel(64);
    let mut session = rig.factory.open(&standby(), events);
    let wanted = BTreeSet::from([
        demand("005930", FeedChannel::Trades, FeedVenue::Combined),
        demand("005930", FeedChannel::Bars, FeedVenue::Combined),
        demand("005930", FeedChannel::Book, FeedVenue::Combined),
        demand("IDX:001", FeedChannel::Index, FeedVenue::Combined),
    ]);
    session.set_desired(wanted);
    let mut registered = BTreeSet::new();
    for _ in 0..3 {
        let (register, tr_id, tr_key) = peer.heard().await;
        assert!(register);
        registered.insert((tr_id, tr_key));
    }
    assert_eq!(
        registered,
        BTreeSet::from([("H0UNASP0".to_owned(), "005930".to_owned()), ("H0UNCNT0".to_owned(), "005930".to_owned()), ("H0UPCNT0".to_owned(), "0001".to_owned())])
    );
    assert_eq!(*rig.transport.approvals.lock().unwrap(), 1);

    peer.say(&frame("H0UNCNT0", 47, &trade_fields()));
    let at_ms = KstTime::from_kst_civil(KstDate::new(2026, 11, 22).unwrap(), TimeOfDay::hms(9, 30, 1).unwrap()).unix() * 1000;
    let MarketData::Trades { symbol, venue, prints } = next_data(&mut received).await else { panic!("체결이 아니다") };
    assert_eq!((symbol.as_str(), venue, prints.len()), ("005930", FeedVenue::Combined, 1));
    assert_eq!((prints[0].at_ms, prints[0].price, prints[0].quantity, prints[0].side), (at_ms, 71_200, 15, TradeSide::Buy));
    let MarketData::Bars { bars, .. } = next_data(&mut received).await else { panic!("분봉이 아니다") };
    assert_eq!((bars.bars[0].open, bars.bars[0].close, bars.bars[0].volume), (71_200, 71_200, 15));

    let levels: Vec<(usize, String)> = (0..10).flat_map(|i| [(3 + i, (71_300 + 100 * i).to_string()), (13 + i, (71_200 - 100 * i).to_string()), (23 + i, (10 + i).to_string()), (33 + i, (20 + i).to_string())]).collect();
    let mut fields: Vec<(usize, &str)> = levels.iter().map(|(i, v)| (*i, v.as_str())).collect();
    fields.extend([(0, "005930"), (1, "093002"), (43, "1000"), (44, "2000")]);
    peer.say(&frame("H0UNASP0", 66, &fields));
    let MarketData::Book { venue, state, .. } = next_data(&mut received).await else { panic!("호가가 아니다") };
    assert_eq!((venue, state.asks[0].price, state.asks[0].quantity, state.bids[0].price, state.total_ask_quantity), (FeedVenue::Combined, 71_300, 10, 71_200, 1000));

    peer.say(&frame("H0UPCNT0", 30, &[(0, "0001"), (1, "093003"), (2, "2650.12")]));
    let MarketData::Index { symbol, state } = next_data(&mut received).await else { panic!("지수가 아니다") };
    assert_eq!((symbol.as_str(), state.level_centi), ("IDX:001", 265_012));
}

#[tokio::test(start_paused = true)]
async fn an_app_key_in_use_elsewhere_blocks_the_key_as_in_use_and_is_not_reconnected() {
    let mut rig = rig();
    let mut peer = rig.connector.queue_connection();
    let (events, mut received) = mpsc::channel(64);
    let mut session = rig.factory.open(&standby(), events);
    session.set_desired(BTreeSet::from([demand("005930", FeedChannel::Trades, FeedVenue::Combined)]));
    peer.heard().await;
    peer.say(IN_USE_ELSEWHERE);
    let blocked = loop {
        match tokio::time::timeout(WAIT, received.recv()).await.expect("이벤트가 오지 않았다").expect("세션이 끝났다").1 {
            SessionEvent::Blocked(reason) => break reason,
            SessionEvent::Live => {}
            SessionEvent::Data(data) => panic!("{data:?}"),
        }
    };
    assert_eq!(blocked, BlockReason::KeyInUse);
    tokio::time::sleep(Duration::from_secs(300)).await;
    assert_eq!(rig.connector.attempts(), 1, "다른 곳에서 쓰는 키는 다시 잇지 않는다");
}

#[tokio::test(start_paused = true)]
async fn a_session_never_registers_past_the_forty_seats_of_a_kis_key() {
    let mut rig = rig();
    let mut peer = rig.connector.queue_connection();
    let (events, _received) = mpsc::channel(64);
    let mut session = rig.factory.open(&standby(), events);
    session.set_desired((1..=50).map(|number| demand(&format!("{number:06}"), FeedChannel::Trades, FeedVenue::Combined)).collect());
    peer.heard().await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    let registered = peer.registered_so_far();
    assert_eq!(registered.len() + 1, 40, "41번째 등록은 한도 초과(OPSP0008)다");
}

#[tokio::test(start_paused = true)]
async fn the_factory_serves_only_the_keys_it_holds_and_only_what_kis_can_supply() {
    let rig = rig();
    let clock = Clock::fake(now());
    let kiwoom = KiwoomFactory::new("ws://127.0.0.1:1".to_owned(), clock, HashMap::new(), NxtListing::default());
    let factories = Factories::new(kiwoom, rig.factory);
    let trades = demand("005930", FeedChannel::Trades, FeedVenue::Combined);
    assert!(factories.serves(&standby(), &trades));
    assert!(factories.serves(&standby(), &demand("005930", FeedChannel::Book, FeedVenue::Krx)));
    assert!(factories.serves(&standby(), &demand("IDX:001", FeedChannel::Index, FeedVenue::Combined)));
    assert!(!factories.serves(&standby(), &demand("005930", FeedChannel::Program, FeedVenue::Combined)));
    assert!(!factories.serves(&standby(), &DemandKey::vi()));
    let stranger = KeySpec { name: KeyName("kis-2".into()), ..standby() };
    assert!(!factories.serves(&stranger, &trades));
    let kiwoom_key = KeySpec { name: KeyName("live-1".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 100 };
    assert!(!factories.serves(&kiwoom_key, &trades), "준비되지 않은 키움 키는 맡지 않는다");
}
