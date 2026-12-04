use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use domain::{KstDate, KstTime};
use futures::future::BoxFuture;
use serde_json::json;
use server::clock::{Clock, kst};
use server::config::{KisCredentials, Secret};
use server::kis::api::KisApiId;
use server::kis::auth::KisAuth;
use server::kis::futures_flow::KisFuturesFlow;
use server::kis::rest::KisRest;
use server::kis::token_file::{Saved, SavedToken, TokenFile, credential_id};
use server::kis::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::market_source::{FuturesFlowSource, FuturesNet, IndexFutures, Priority};

const APP_KEY: &str = "FAKE-KIS-APPKEY-futures-1";
const APP_SECRET: &str = "FAKE-KIS-SECRET-futures-1";
const TOKEN: &str = "FAKE-KIS-TOKEN-futures";

fn fixture(path: &str) -> String {
    std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/kis").join(path)).unwrap().trim().to_owned()
}

fn at(h: u32, m: u32, s: u32) -> KstTime {
    kst(KstDate::new(2026, 11, 9).unwrap(), h, m, s)
}

#[derive(Clone)]
struct Sent {
    path: &'static str,
    tr_id: Option<String>,
    query: Vec<(String, String)>,
}

impl Sent {
    fn get(&self, name: &str) -> &str {
        self.query.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str()).unwrap_or_else(|| panic!("{name}이 없다: {:?}", self.query))
    }
}

struct FakeKis {
    sent: Mutex<Vec<Sent>>,
    handler: Box<dyn Fn(&Sent) -> HttpResponse + Send + Sync>,
}

impl FakeKis {
    fn new(handler: impl Fn(&Sent) -> HttpResponse + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(FakeKis { sent: Mutex::default(), handler: Box::new(handler) })
    }

    fn sent(&self) -> Vec<Sent> {
        self.sent.lock().unwrap().clone()
    }
}

impl Transport for FakeKis {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let sent = Sent {
            path: req.path,
            tr_id: req.header("tr_id").map(str::to_owned),
            query: req.query.iter().map(|(n, v)| (n.to_string(), v.clone())).collect(),
        };
        let response = (self.handler)(&sent);
        self.sent.lock().unwrap().push(sent);
        Box::pin(async move { Ok(response) })
    }
}

fn ok(body: impl Into<String>) -> HttpResponse {
    HttpResponse { status: 200, tr_cont: None, body: body.into() }
}

fn build_source(now: KstTime, transport: Arc<FakeKis>) -> (KisFuturesFlow, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let token_path: PathBuf = dir.path().join("state/vallythevally/kis-token.json");
    TokenFile::new(token_path.clone())
        .save(&Saved {
            credential: Some(credential_id(APP_KEY)),
            token: Some(SavedToken { value: TOKEN.into(), expires_at: now.unix() + 86_400, issued_at: now.unix() - 3600 }),
            last_request_at: now.unix() - 3600,
            disconnected: None,
        })
        .unwrap();
    let credentials = KisCredentials { app_key: Secret::new(APP_KEY.into()), app_secret: Secret::new(APP_SECRET.into()) };
    let auth = KisAuth::new(credentials, token_path, transport.clone(), Clock::fake(now));
    (KisFuturesFlow::new(KisRest::new(transport, auth)), dir)
}

#[tokio::test]
async fn kospi200_futures_sends_k2i_f001_and_parses_fixture() {
    let transport = FakeKis::new(|_| ok(fixture("futures/investor_time_k2i.json")));
    let (source, _dir) = build_source(at(10, 0, 0), transport.clone());
    assert!(source.is_open());

    let net = source.intraday_futures(IndexFutures::Kospi200, Priority::Background).await.unwrap().unwrap();
    assert_eq!(
        net,
        FuturesNet {
            individual_million_won: -243_000,
            foreign_million_won: 385_000,
            institution_million_won: -142_000,
            individual_contracts: Some(-2271),
            foreign_contracts: Some(3598),
            institution_contracts: Some(-1327),
        }
    );

    let sent = transport.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].path, KisApiId::InvestorTimeByMarket.path());
    assert_eq!(sent[0].tr_id.as_deref(), Some("FHPTJ04030000"));
    assert_eq!((sent[0].get("FID_INPUT_ISCD"), sent[0].get("FID_INPUT_ISCD_2")), ("K2I", "F001"));

    let _ = source.intraday_futures(IndexFutures::Kosdaq150, Priority::Background).await.unwrap();
    let sent = transport.sent();
    assert_eq!((sent[1].get("FID_INPUT_ISCD"), sent[1].get("FID_INPUT_ISCD_2")), ("KQI", "F002"));
}

#[tokio::test]
async fn double_minus_signs_parse_as_negative_and_blank_contracts_become_none() {
    let transport = FakeKis::new(|_| {
        ok(json!({
            "rt_cd": "0",
            "msg_cd": "MCA00000",
            "msg1": "정상처리 되었습니다.",
            "output": [{
                "prsn_ntby_tr_pbmn": "--125000",
                "frgn_ntby_tr_pbmn": "+200000",
                "orgn_ntby_tr_pbmn": "-75000",
                "prsn_ntby_qty": "--1100",
                "frgn_ntby_qty": "",
                "orgn_ntby_qty": "--"
            }]
        })
        .to_string())
    });
    let (source, _dir) = build_source(at(10, 0, 0), transport);

    let net = source.intraday_futures(IndexFutures::Kospi200, Priority::Background).await.unwrap().unwrap();
    assert_eq!(
        net,
        FuturesNet {
            individual_million_won: -125_000,
            foreign_million_won: 200_000,
            institution_million_won: -75_000,
            individual_contracts: Some(-1100),
            foreign_contracts: None,
            institution_contracts: None,
        }
    );
}

#[tokio::test]
async fn empty_output_returns_none() {
    let transport = FakeKis::new(|_| ok(json!({"rt_cd": "0", "msg_cd": "MCA00000", "msg1": "정상처리 되었습니다.", "output": []}).to_string()));
    let (source, _dir) = build_source(at(10, 0, 0), transport);
    assert_eq!(source.intraday_futures(IndexFutures::Kospi200, Priority::Background).await.unwrap(), None);
}

#[tokio::test]
async fn rate_limit_egw00201_retries_after_window_and_succeeds() {
    tokio::time::pause();
    let attempts = Arc::new(AtomicUsize::new(0));
    let attempts_in_handler = attempts.clone();
    let transport = FakeKis::new(move |_| {
        if attempts_in_handler.fetch_add(1, Ordering::SeqCst) == 0 {
            ok(fixture("rate_limited.json"))
        } else {
            ok(fixture("futures/investor_time_k2i.json"))
        }
    });
    let (source, _dir) = build_source(at(10, 0, 0), transport.clone());

    let net = source.intraday_futures(IndexFutures::Kospi200, Priority::Background).await.unwrap().unwrap();
    assert_eq!(net.foreign_million_won, 385_000);
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    assert_eq!(transport.sent().len(), 2);
}
