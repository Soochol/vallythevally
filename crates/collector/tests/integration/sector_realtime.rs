use std::collections::{BTreeMap, BTreeSet};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use collector::collect::link::{ChildLink, Events, LoopProgress};
use collector::collect::output::Output;
use collector::collect::registry::Registry;
use collector::collect::session::{Finish, Session, SessionParts, Timings, Tokens, WallClock};
use collector::collect::ws::{Connector, Socket};
use collector::finalize::{DEFAULT_SPILL_BUDGET_BYTES, Options, VERIFY_FILE_NAME, verify_store, write_store};
use collector::keys::{KeyIdentity, KeyRole};
use collector::kst::KstTime;
use collector::plan::{KEY_CAPACITY, KeyShare, MARKET_TYPES, PlanInput, SECTOR_TYPES, Violation, build_plan, check_plan};
use collector::protocol::{Command, KeyName, REGISTER_BATCH_SIZE, RealType, Registration, SessionState};
use collector::sectors::{MorningSectors, SectorEntry, SectorFile, collect_morning_sectors, read_sectors, write_sectors};
use collector::supervise::{effective_plan, registrations_of};
use collector::universe::{Diff, Entry, MarketName, ReplaceReason, StockKind, UniverseFile};
use domain::KstDate;
use futures::future::BoxFuture;
use futures::{Sink, Stream};
use serde_json::{Value, json};
use market_time::{Clock, kst};
use server::config::Secret;
use broker_io::kiwoom::api::ApiId;
use broker_io::kiwoom::auth::KiwoomAuth;
use broker_io::kiwoom::rest::KiwoomRest;
use broker_io::kiwoom::token_file::credential_id;
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use tokio::sync::{mpsc, watch};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

const DATE: u32 = 20261207;
const PREVIOUS_DATE: u32 = 20261204;
const NINE_AM_KST_MS: i64 = 1_796_569_200_000 + 9 * 3_600_000;

struct FixedWallClock(i64);

impl WallClock for FixedWallClock {
    fn now_ms(&self) -> i64 {
        self.0
    }
}

type SectorResponder = Box<dyn Fn(&str, Option<&str>) -> Result<HttpResponse, TransportError> + Send + Sync>;

struct FakeRestTransport {
    requests: Mutex<Vec<(String, Option<String>)>>,
    responder: SectorResponder,
}

impl FakeRestTransport {
    fn new(responder: impl Fn(&str, Option<&str>) -> Result<HttpResponse, TransportError> + Send + Sync + 'static) -> Arc<FakeRestTransport> {
        Arc::new(FakeRestTransport { requests: Mutex::default(), responder: Box::new(responder) })
    }

    fn calls(&self) -> Vec<(String, Option<String>)> {
        self.requests.lock().unwrap().clone()
    }
}

impl Transport for FakeRestTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        if request.api_id == ApiId::Au10001 {
            let reply = json!({"token": "FAKE-SECTOR-TOKEN", "expires_dt": "20991231000000", "return_code": 0, "return_msg": "정상"});
            return Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body: reply.to_string() }) });
        }
        assert_eq!(request.api_id, ApiId::Ka10101);
        let body: Value = serde_json::from_str(request.body.expose()).unwrap();
        let market = body["mrkt_tp"].as_str().unwrap().to_owned();
        let next_key = request.cont.map(|key| key.as_str().to_owned());
        self.requests.lock().unwrap().push((market.clone(), next_key.clone()));
        let reply = (self.responder)(&market, next_key.as_deref());
        Box::pin(async move { reply })
    }
}

fn rest_client(transport: Arc<FakeRestTransport>) -> KiwoomRest {
    let clock = Clock::fake(kst(KstDate::new(2026, 12, 7).unwrap(), 7, 20, 0));
    let auth = KiwoomAuth::new(Secret::new("FAKE-APPKEY".to_owned()), Secret::new("FAKE-SECRET".to_owned()), None);
    KiwoomRest::new(transport, auth, clock)
}

fn ok_response(rows: Vec<Value>, next_key: Option<&str>) -> Result<HttpResponse, TransportError> {
    Ok(HttpResponse {
        status: 200,
        next_key: next_key.map(str::to_owned),
        body: json!({"list": rows, "return_code": 0, "return_msg": "정상"}).to_string(),
    })
}

fn sector_row(market_code: &str, code: &str, name: &str) -> Value {
    json!({"marketCode": market_code, "code": code, "name": name, "group": "1"})
}

struct SyntheticSocket {
    outbound: mpsc::UnboundedSender<String>,
    inbound: mpsc::UnboundedReceiver<Message>,
}

impl Stream for SyntheticSocket {
    type Item = Result<Message, WsError>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match self.inbound.poll_recv(context) {
            Poll::Ready(Some(message)) => Poll::Ready(Some(Ok(message))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

impl Sink<Message> for SyntheticSocket {
    type Error = WsError;

    fn poll_ready(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn start_send(self: Pin<&mut Self>, item: Message) -> Result<(), Self::Error> {
        if let Message::Text(text) = item {
            let _ = self.outbound.send(text.to_string());
        }
        Ok(())
    }

    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn poll_close(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }
}

fn count_regs(messages: &[Value]) -> usize {
    messages.iter().filter(|message| message["trnm"] == "REG").count()
}

struct SyntheticWsPeer {
    sent: Arc<watch::Sender<Vec<Value>>>,
    inbound_sender: Mutex<Option<mpsc::UnboundedSender<Message>>>,
}

impl SyntheticWsPeer {
    fn new() -> Arc<SyntheticWsPeer> {
        Arc::new(SyntheticWsPeer { sent: Arc::new(watch::Sender::new(Vec::new())), inbound_sender: Mutex::default() })
    }

    fn push_real(&self, frame: Value) {
        let sender = self.inbound_sender.lock().unwrap().clone().expect("합성 연결이 열려 있다");
        sender.send(Message::Text(frame.to_string().into())).unwrap();
    }

    fn sent_messages(&self) -> Vec<Value> {
        self.sent.borrow().clone()
    }

    fn reg_count(&self) -> usize {
        count_regs(&self.sent.borrow())
    }

    async fn until_regs(&self, expected: usize) {
        let mut sent = self.sent.subscribe();
        let arrived = sent.wait_for(|messages| count_regs(messages) >= expected);
        timeout(Duration::from_secs(60), arrived).await.expect("REG가 다 오지 않았다").unwrap();
    }
}

impl Connector for SyntheticWsPeer {
    fn connect(&self) -> BoxFuture<'_, Result<Socket, WsError>> {
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
        let (in_tx, in_rx) = mpsc::unbounded_channel::<Message>();
        *self.inbound_sender.lock().unwrap() = Some(in_tx.clone());
        let sent = self.sent.clone();
        tokio::spawn(async move {
            while let Some(text) = out_rx.recv().await {
                let parsed: Value = serde_json::from_str(&text).unwrap();
                let trnm = parsed["trnm"].as_str().unwrap_or("").to_owned();
                sent.send_modify(|messages| messages.push(parsed));
                if matches!(trnm.as_str(), "LOGIN" | "REG" | "REMOVE") {
                    let ack = json!({"trnm": trnm, "return_code": 0, "return_msg": ""});
                    let _ = in_tx.send(Message::Text(ack.to_string().into()));
                }
            }
        });
        Box::pin(async move { Ok(Box::new(SyntheticSocket { outbound: out_tx, inbound: in_rx }) as Socket) })
    }
}

fn identity(name: &str, role: KeyRole) -> KeyIdentity {
    KeyIdentity { name: KeyName::parse(name).unwrap(), role, app_key_hash: credential_id(&format!("FAKE-APPKEY-{name}")) }
}

fn identities(collecting: usize) -> Vec<KeyIdentity> {
    let mut keys: Vec<KeyIdentity> = (1..=collecting).map(|number| identity(&format!("collect-{number:02}"), KeyRole::Collecting)).collect();
    keys.push(identity("spare-01", KeyRole::Spare));
    keys
}

fn universe_of(count: usize) -> UniverseFile {
    let stocks = (0..count)
        .map(|number| Entry {
            code: format!("{:06}", number + 1),
            name: format!("종목{number:04}"),
            market: MarketName::Kospi,
            kind: StockKind::Common,
            status: Vec::new(),
            registered: true,
        })
        .collect();
    UniverseFile {
        format_version: 1,
        date: DATE,
        fetched_at: "2026-12-07T07:20:00+09:00".to_owned(),
        stocks,
        warnings: Vec::new(),
        diff: Diff::default(),
        replaced: None,
    }
}

fn morning_kst() -> KstTime {
    KstTime { date: DATE, ms_of_day: 7 * 3_600_000 + 20 * 60_000 }
}

fn synthetic_sector_codes() -> Vec<(String, String)> {
    let mut rows = Vec::new();
    for code in 1..=45 {
        rows.push(("0".to_owned(), format!("{code:03}")));
    }
    for code in 101..=155 {
        rows.push(("1".to_owned(), format!("{code:03}")));
    }
    for code in 201..=215 {
        rows.push(("2".to_owned(), format!("{code:03}")));
    }
    rows
}

#[tokio::test(start_paused = true)]
async fn ka10101_fetches_all_three_markets_with_pagination_dedups_and_writes_sector_file() {
    let transport = FakeRestTransport::new(|market, next_key| match (market, next_key) {
        ("0", None) => ok_response(
            vec![
                sector_row("0", " 001 ", "종합(KOSPI)"),
                sector_row("0", "", "빈코드"),
                sector_row("0", "005", "음식료업"),
            ],
            Some("p2"),
        ),
        ("0", Some("p2")) => ok_response(vec![sector_row("0", "005", "음식료업"), sector_row("0", "008", "화학")], None),
        ("1", None) => ok_response(vec![sector_row("1", "101", "종합(KOSDAQ)"), sector_row("1", "104", "제조")], None),
        ("2", None) => ok_response(vec![sector_row("2", "201", "KOSPI200"), sector_row("2", "207", "에너지/화학")], None),
        other => panic!("뜻밖의 요청: {other:?}"),
    });
    let rest = rest_client(transport.clone());
    let data = tempfile::tempdir().unwrap();

    let result = collect_morning_sectors(&rest, data.path(), DATE, morning_kst()).await;
    let MorningSectors::Fresh(file) = result else { panic!("성공해야 한다: {result:?}") };
    assert_eq!(
        transport.calls(),
        [
            ("0".to_owned(), None),
            ("0".to_owned(), Some("p2".to_owned())),
            ("1".to_owned(), None),
            ("2".to_owned(), None),
        ]
    );
    assert_eq!(file.codes, ["001", "005", "008", "101", "104", "201", "207"]);
    assert_eq!(file.replaced, None);
    let saved = read_sectors(data.path(), DATE).unwrap();
    assert_eq!(saved, file);
}

#[tokio::test(start_paused = true)]
async fn registration_batches_sector_codes_by_fifty_and_stores_0j_0u_frames_through_verify_non_empty() {
    let all_rows = synthetic_sector_codes();
    let expected_codes: Vec<String> = all_rows.iter().map(|(_, code)| code.clone()).collect();
    let rows_for_transport = all_rows.clone();
    let transport = FakeRestTransport::new(move |market, _| {
        let list: Vec<Value> = rows_for_transport
            .iter()
            .filter(|(m, _)| m == market)
            .map(|(m, code)| sector_row(m, code, &format!("업종{code}")))
            .collect();
        ok_response(list, None)
    });
    let rest = rest_client(transport);
    let data = tempfile::tempdir().unwrap();

    let fetched = collect_morning_sectors(&rest, data.path(), DATE, morning_kst()).await;
    assert_eq!(fetched.codes(), expected_codes.as_slice());

    let plan = build_plan(&PlanInput {
        date: DATE,
        created_at: morning_kst(),
        keys: &identities(2),
        universe: &universe_of(10),
        previous_messages: &BTreeMap::new(),
        turnover: None,
        sector_codes: fetched.codes(),
    })
    .unwrap();
    check_plan(&plan).unwrap();

    let sector_holder = plan.keys.iter().find(|share| !share.sector_codes.is_empty()).unwrap();
    assert_eq!(sector_holder.sector_codes, expected_codes);
    assert_eq!(sector_holder.market_types, MARKET_TYPES);
    assert!(sector_holder.stocks.len() + sector_holder.sector_codes.len() <= KEY_CAPACITY);

    let registrations = registrations_of(sector_holder, sector_holder.name.as_str()).unwrap();
    let peer = SyntheticWsPeer::new();
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (event_tx, _event_rx) = std::sync::mpsc::channel();
    let (state_tx, _state_rx) = watch::channel(SessionState::WaitingForToken);
    let (stop_tx, stop_rx) = watch::channel(false);

    let session = Session::new(SessionParts {
        tokens: Tokens::supplied(),
        registry: Registry::default(),
        output: Output::for_key(data.path(), sector_holder.name.clone()),
        connector: peer.clone(),
        wall_clock: Arc::new(FixedWallClock(NINE_AM_KST_MS)),
        timings: Timings::default(),
        shutdown: stop_rx,
        child: Some(ChildLink { commands: cmd_rx, events: Events::to(event_tx), state: state_tx, progress: Arc::new(LoopProgress::new()) }),
        tap: None,
    });
    let task = tokio::spawn(session.run());

    cmd_tx
        .send(Ok(Command::Token {
            token: Secret::new("FAKE-WS-TOKEN".to_owned()),
            generation: 1,
            expires_at: None,
            app_key: None,
            app_secret: None,
        }))
        .unwrap();
    for registration in registrations {
        cmd_tx.send(Ok(Command::Register(registration))).unwrap();
    }

    let expected_sector_batches = expected_codes.len().div_ceil(REGISTER_BATCH_SIZE);
    let expected_regs = 1 + expected_sector_batches * 2 + 2;
    peer.until_regs(expected_regs).await;
    assert_eq!(peer.reg_count(), expected_regs);

    let regs: Vec<Value> = peer.sent_messages().into_iter().filter(|message| message["trnm"] == "REG").collect();
    let mut registered_0j: Vec<String> = Vec::new();
    let mut registered_0u: Vec<String> = Vec::new();
    let mut batches_0j: Vec<usize> = Vec::new();
    let mut batches_0u: Vec<usize> = Vec::new();
    let mut registered_0s: Vec<String> = Vec::new();
    let mut registered_1h: Vec<String> = Vec::new();
    for reg in &regs {
        let entry = &reg["data"][0];
        let items: Vec<String> = entry["item"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_owned()).collect();
        let types: Vec<&str> = entry["type"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert!(items.len() <= REGISTER_BATCH_SIZE, "한 REG 요청이 {REGISTER_BATCH_SIZE}건을 넘었다: {}", items.len());
        match types.as_slice() {
            ["0J"] => {
                assert!(items.iter().all(|item| !item.is_empty()), "0J에 빈 항목이 들어갔다: {items:?}");
                batches_0j.push(items.len());
                registered_0j.extend(items);
            }
            ["0U"] => {
                assert!(items.iter().all(|item| !item.is_empty()), "0U에 빈 항목이 들어갔다: {items:?}");
                batches_0u.push(items.len());
                registered_0u.extend(items);
            }
            ["0s"] => registered_0s.extend(items),
            ["1h"] => registered_1h.extend(items),
            _ => {}
        }
    }
    assert_eq!(batches_0j, [50, 50, 15]);
    assert_eq!(batches_0u, [50, 50, 15]);
    assert_eq!(registered_0j, expected_codes);
    assert_eq!(registered_0u, expected_codes);
    assert_eq!(registered_0s, [""]);
    assert_eq!(registered_1h, [""]);

    for (code, price) in [("001", "+2650.35"), ("101", "-842.10"), ("201", "+354.20")] {
        peer.push_real(json!({
            "trnm": "REAL",
            "data": [{
                "type": "0J",
                "name": "업종지수",
                "item": code,
                "values": {
                    "20": "090005",
                    "10": price,
                    "11": "+12.30",
                    "12": "+0.47",
                    "15": "100",
                    "13": "123456",
                    "14": "987654",
                    "16": "+2640.00",
                    "17": "+2655.00",
                    "18": "+2638.00",
                    "25": "2",
                    "26": "5000"
                }
            }]
        }));
        peer.push_real(json!({
            "trnm": "REAL",
            "data": [{
                "type": "0U",
                "name": "업종등락",
                "item": code,
                "values": {
                    "20": "090006",
                    "252": "400",
                    "251": "5",
                    "253": "100",
                    "255": "300",
                    "254": "2",
                    "13": "123456",
                    "14": "987654",
                    "10": price,
                    "11": "+12.30",
                    "12": "+0.47",
                    "256": "800",
                    "257": "85.50",
                    "25": "2"
                }
            }]
        }));
    }
    peer.push_real(json!({
        "trnm": "REAL",
        "data": [{
            "type": "0s",
            "name": "장시작시간",
            "item": "",
            "values": {"215": "3", "20": "090000", "214": "000000"}
        }]
    }));
    sleep(Duration::from_millis(50)).await;
    stop_tx.send(true).unwrap();
    let finish = task.await.unwrap();
    assert!(matches!(finish, Finish::Shutdown), "{finish:?}");

    let options = Options {
        data_dir: data.path().to_path_buf(),
        date: DATE,
        threads: 2,
        buckets: 8,
        verify_only: false,
        spill_budget_bytes: DEFAULT_SPILL_BUDGET_BYTES,
    };
    let written = write_store(&options).unwrap();
    let report = verify_store(&written.store_dir, DATE, options.buckets, options.threads, &written.tally).unwrap();
    assert!(report.passed, "대조 실패: {:?}", report.mismatches);
    assert_eq!(report.lines.unfinalized.total, 0, "정리 못 한 줄: {:?}", report.lines.unfinalized.kinds);

    let verify_json: Value = serde_json::from_slice(&std::fs::read(written.store_dir.join(VERIFY_FILE_NAME)).unwrap()).unwrap();
    assert_eq!(verify_json["passed"], true);
    let rows_0j = verify_json["rows"]["0J"].as_object().unwrap();
    let rows_0u = verify_json["rows"]["0U"].as_object().unwrap();
    assert!(!rows_0j.is_empty(), "verify.json 0J가 비어 있다");
    assert!(!rows_0u.is_empty(), "verify.json 0U가 비어 있다");
    for code in ["001", "101", "201"] {
        assert_eq!(rows_0j[code]["rows"], 1, "0J {code}");
        assert_eq!(rows_0u[code]["rows"], 1, "0U {code}");
    }
    assert_eq!(verify_json["rows"]["0s"][""]["rows"], 1);
}

#[test]
fn crowded_keys_split_sector_codes_across_connections_within_key_capacity_and_handoff_preserves_them() {
    let sectors: Vec<String> = (1..=120).map(|number| format!("{number:03}")).collect();
    let plan = build_plan(&PlanInput {
        date: DATE,
        created_at: morning_kst(),
        keys: &identities(4),
        universe: &universe_of(800),
        previous_messages: &BTreeMap::new(),
        turnover: None,
        sector_codes: &sectors,
    })
    .unwrap();
    check_plan(&plan).unwrap();

    let mut seen_sectors: BTreeSet<String> = BTreeSet::new();
    let mut sector_holders = 0;
    let mut total_stocks = 0;
    for share in plan.keys.iter().filter(|share| share.role == KeyRole::Collecting) {
        let items = share.stocks.len() + share.sector_codes.len();
        assert!(items <= KEY_CAPACITY, "{}의 등록 항목 {}개가 한도 {KEY_CAPACITY}를 넘는다", share.name, items);
        total_stocks += share.stocks.len();
        if !share.sector_codes.is_empty() {
            sector_holders += 1;
            assert!(SECTOR_TYPES.iter().all(|kind| share.market_types.contains(kind)));
            for code in &share.sector_codes {
                assert!(seen_sectors.insert(code.clone()), "업종 코드 {code}가 중복 배정됐다");
            }
        }
    }
    assert!(sector_holders >= 2, "한 키에 못 들어가면 여러 수신 키로 나눠야 한다");
    assert_eq!(seen_sectors.into_iter().collect::<Vec<_>>(), sectors);
    assert_eq!(total_stocks, 4 * KEY_CAPACITY - sectors.len());
    assert_eq!(plan.excluded.len(), 800 - total_stocks);

    let giver = plan.keys.iter().find(|share| !share.sector_codes.is_empty()).unwrap();
    let spare = KeyName::parse("spare-01").unwrap();
    let handed = effective_plan(&plan, Some((&giver.name, &spare)));
    check_plan(&handed).unwrap();
    let receiver = handed.keys.iter().find(|share| share.name == spare).unwrap();
    assert_eq!(receiver.sector_codes, giver.sector_codes);
    let handoff_regs = registrations_of(giver, &format!("handoff-{}", giver.name)).unwrap();
    let reg_0j = handoff_regs.iter().find(|reg| reg.types() == [RealType::SectorIndex]).unwrap();
    let reg_0u = handoff_regs.iter().find(|reg| reg.types() == [RealType::SectorBreadth]).unwrap();
    assert_eq!(reg_0j.wire_items(), giver.sector_codes);
    assert_eq!(reg_0u.wire_items(), giver.sector_codes);
}

#[tokio::test(start_paused = true)]
async fn sector_fetch_failure_falls_back_to_previous_day_and_without_previous_skips_0j_0u_without_empty_item() {
    let data = tempfile::tempdir().unwrap();
    let previous = SectorFile {
        format_version: 1,
        date: PREVIOUS_DATE,
        fetched_at: "2026-12-04T07:20:00+09:00".to_owned(),
        codes: vec!["001".to_owned(), "101".to_owned(), "201".to_owned()],
        entries: vec![
            SectorEntry { market_code: "0".to_owned(), code: "001".to_owned(), name: "종합(KOSPI)".to_owned(), group: "1".to_owned() },
            SectorEntry { market_code: "1".to_owned(), code: "101".to_owned(), name: "종합(KOSDAQ)".to_owned(), group: "1".to_owned() },
            SectorEntry { market_code: "2".to_owned(), code: "201".to_owned(), name: "KOSPI200".to_owned(), group: "1".to_owned() },
        ],
        replaced: None,
    };
    write_sectors(data.path(), &previous).unwrap();

    let partial_failure = FakeRestTransport::new(|market, _| match market {
        "0" => ok_response(vec![sector_row("0", "001", "종합(KOSPI)")], None),
        "1" => Err(TransportError::refused()),
        _ => ok_response(vec![], None),
    });
    let fallback = collect_morning_sectors(&rest_client(partial_failure), data.path(), DATE, morning_kst()).await;
    let MorningSectors::Fallback { file, reason, .. } = fallback else { panic!("이전 목록으로 대체해야 한다: {fallback:?}") };
    assert_eq!(reason, ReplaceReason::FetchFailed);
    assert_eq!(file.codes, ["001", "101", "201"]);
    assert_eq!(file.replaced.as_ref().map(|replaced| replaced.source_date), Some(PREVIOUS_DATE));

    let cold_data = tempfile::tempdir().unwrap();
    let empty_market = FakeRestTransport::new(|market, _| match market {
        "0" => ok_response(vec![sector_row("0", "001", "종합(KOSPI)")], None),
        "1" => ok_response(vec![], None),
        "2" => ok_response(vec![sector_row("2", "201", "KOSPI200")], None),
        _ => unreachable!(),
    });
    let unavailable = collect_morning_sectors(&rest_client(empty_market), cold_data.path(), DATE, morning_kst()).await;
    assert!(matches!(unavailable, MorningSectors::Unavailable { reason: ReplaceReason::Empty, .. }), "{unavailable:?}");

    let plan = build_plan(&PlanInput {
        date: DATE,
        created_at: morning_kst(),
        keys: &identities(2),
        universe: &universe_of(6),
        previous_messages: &BTreeMap::new(),
        turnover: None,
        sector_codes: unavailable.codes(),
    })
    .unwrap();
    check_plan(&plan).unwrap();
    let holder = plan.keys.iter().find(|share| !share.market_types.is_empty()).unwrap();
    assert_eq!(holder.market_types, [RealType::MarketHours, RealType::VolatilityInterruption]);
    let registrations = registrations_of(holder, holder.name.as_str()).unwrap();
    assert!(registrations.iter().all(|reg| !reg.types().contains(&RealType::SectorIndex) && !reg.types().contains(&RealType::SectorBreadth)));
    assert_eq!(
        registrations.iter().find(|reg| reg.types() == [RealType::MarketHours]).map(Registration::wire_items),
        Some(vec![String::new()])
    );

    let legacy_share = KeyShare {
        name: KeyName::parse("collect-01").unwrap(),
        role: KeyRole::Collecting,
        app_key_hash: credential_id("FAKE-APPKEY-collect-01"),
        stocks: vec!["005930".to_owned()],
        sector_codes: Vec::new(),
        market_types: MARKET_TYPES.to_vec(),
        rest_jobs: Vec::new(),
        load: 0,
    };
    let legacy_regs = registrations_of(&legacy_share, "collect-01").unwrap();
    assert!(legacy_regs.iter().all(|reg| !reg.types().contains(&RealType::SectorIndex) && !reg.types().contains(&RealType::SectorBreadth)));
    assert!(legacy_regs.iter().any(|reg| reg.types() == [RealType::MarketHours] && reg.wire_items() == [""]));
}

#[test]
fn check_plan_rejects_duplicate_sector_codes_empty_sector_codes_and_combined_over_capacity() {
    let sectors: Vec<String> = ["001", "101", "201"].map(str::to_owned).to_vec();
    let base = build_plan(&PlanInput {
        date: DATE,
        created_at: morning_kst(),
        keys: &identities(2),
        universe: &universe_of(10),
        previous_messages: &BTreeMap::new(),
        turnover: None,
        sector_codes: &sectors,
    })
    .unwrap();

    let mut dup = base.clone();
    dup.keys[1].sector_codes.push("001".to_owned());
    dup.keys[1].market_types.extend_from_slice(&SECTOR_TYPES);
    assert!(matches!(check_plan(&dup), Err(Violation::SectorOnTwoKeys { code, .. }) if code == "001"));

    let mut empty = base.clone();
    empty.keys[0].sector_codes.push(String::new());
    assert!(matches!(check_plan(&empty), Err(Violation::EmptySectorCode(_))));

    let mut over = base.clone();
    over.keys[0].stocks = (0..188).map(|n| format!("{:06}", n + 1000)).collect();
    assert!(matches!(check_plan(&over), Err(Violation::KeyOverCapacity { stocks: 191, .. })));
}
