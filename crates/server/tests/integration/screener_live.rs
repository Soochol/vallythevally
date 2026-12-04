use crate::support;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use account_server::fake_idp::{ClientCredentials, FakeIdp};
use account_server::{AccountConfig, AccountOptions, Accounts, GoogleConfig, IdpUrl, NaverConfig, PublicUrl, Secret, SystemClock, open_database};
use axum::Router;
use domain::{KstDate, Market, StockCode, Symbol, SymbolInfo, SymbolKind};
use serde_json::{Value, json};
use server::app::{Adapters, StreamSource};
use server::clock::kst;
use server::config::Config;
use server::http::AppState;
use server::screener::minute::{ClosedPeriodEdition, ClosedStockBars, MemoryClosedProvider};
use server::screener::period::MinutePeriod;
use server::shared_data::{DataKind, Header, MICRO_LIVE_FORMAT_VERSION, MicroLiveRow, MicroLiveSnapshot, MinuteBar, MinuteInstrument, MinuteVenue, SnapshotBody, SnapshotRow, write_micro_live, write_snapshot};
use server::symbols::Directory;
use support::{APP_KEY, APP_SECRET, ScriptedTransport};
use tower::ServiceExt;

const GOOGLE_SECRET: &str = "google-secret-screener-live-1a2b";
const NAVER_SECRET: &str = "naver-secret-screener-live-3c4d";
const DAY: &str = "20261106";
const LISTED: [(&str, &str); 3] = [("005930", "삼성전자"), ("000660", "SK하이닉스"), ("200010", "가상200010")];

fn friday(hour: u32, minute: u32, second: u32) -> i64 {
    kst(KstDate::new(2026, 11, 6).unwrap(), hour, minute, second).unix()
}

fn open_public_listener() -> (std::net::TcpListener, u16) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    (listener, port)
}

fn operator_vars(work: &Path, clock_start: &str) -> BTreeMap<String, String> {
    let show = |p: PathBuf| p.display().to_string();
    [
        ("VALLY_LOCK_PATH", show(work.join("run/server.lock"))),
        ("VALLY_TOKEN_PATH", show(work.join("run/token.json"))),
        ("VALLY_KIWOOM_KEY_PATH", show(work.join("run/kiwoom-key.json"))),
        ("VALLY_ACCOUNT_STATE_PATH", show(work.join("run/account.json"))),
        ("VALLY_DB_PATH", show(work.join("data/vally.db"))),
        ("VALLY_SCREENER_DB_PATH", show(work.join("data/screener.duckdb"))),
        ("VALLY_STATIC_DIR", show(work.join("dist"))),
        ("VALLY_COLLECTOR_TELEGRAM", show(work.join("data/no-telegram.json"))),
        ("VALLY_BIND", "127.0.0.1:0".to_owned()),
        ("VALLY_LOG", "server=warn".to_owned()),
        ("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:1".to_owned()),
        ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:1".to_owned()),
        ("VALLY_PUBLIC_IP_URL", "http://127.0.0.1:1".to_owned()),
        ("VALLY_SCREENER_UPDATE_ON_START", "off".to_owned()),
        ("VALLY_CLOCK_START", clock_start.to_owned()),
        ("VALLY_KIWOOM_APP_KEY", APP_KEY.to_owned()),
        ("VALLY_KIWOOM_APP_SECRET", APP_SECRET.to_owned()),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v))
    .collect()
}

fn public_vars(idp: &FakeIdp, bind: &str, origin: &str) -> BTreeMap<String, String> {
    [
        ("VALLY_PUBLIC_BIND", bind.to_owned()),
        ("VALLY_PUBLIC_ORIGIN", origin.to_owned()),
        ("VALLY_PUBLIC_GOOGLE_CLIENT_ID", "google-id".to_owned()),
        ("VALLY_PUBLIC_GOOGLE_CLIENT_SECRET", GOOGLE_SECRET.to_owned()),
        ("VALLY_PUBLIC_GOOGLE_AUTHORIZE_URL", idp.url("/google/authorize")),
        ("VALLY_PUBLIC_GOOGLE_TOKEN_URL", idp.url("/google/token")),
        ("VALLY_PUBLIC_NAVER_CLIENT_ID", "naver-id".to_owned()),
        ("VALLY_PUBLIC_NAVER_CLIENT_SECRET", NAVER_SECRET.to_owned()),
        ("VALLY_PUBLIC_NAVER_AUTHORIZE_URL", idp.url("/naver/authorize")),
        ("VALLY_PUBLIC_NAVER_TOKEN_URL", idp.url("/naver/token")),
        ("VALLY_PUBLIC_NAVER_PROFILE_URL", idp.url("/naver/profile")),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v))
    .collect()
}

fn cookie_pairs(headers: &axum::http::HeaderMap) -> Vec<(String, String)> {
    headers
        .get_all("set-cookie")
        .iter()
        .filter_map(|line| line.to_str().ok()?.split(';').next()?.split_once('=').map(|(name, value)| (name.to_owned(), value.to_owned())))
        .collect()
}

struct Reply {
    status: u16,
    retry_after: Option<String>,
    body: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|e| panic!("JSON이 아니다({e}): {}", String::from_utf8_lossy(&self.body)))
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

#[derive(Clone)]
struct Session {
    cookie: String,
}

struct LiveSite {
    state: Arc<AppState>,
    fake: ScriptedTransport,
    idp: Arc<FakeIdp>,
    shared: PathBuf,
    operator_host: String,
    public: String,
    operator_router: Router,
    login_router: Router,
    http: reqwest::Client,
    tasks: Vec<tokio::task::JoinHandle<()>>,
    _work: tempfile::TempDir,
    _lock: server::instance::InstanceLock,
    _events: tokio::sync::mpsc::Sender<server::market_source::stream::StreamEvent>,
}

impl Drop for LiveSite {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

impl LiveSite {
    async fn start(clock_start: &str, extra_vars: &[(&str, &str)]) -> LiveSite {
        let fake = ScriptedTransport::new();
        let idp = Arc::new(
            FakeIdp::start(
                ClientCredentials { id: "google-id".into(), secret: GOOGLE_SECRET.into() },
                ClientCredentials { id: "naver-id".into(), secret: NAVER_SECRET.into() },
                Arc::new(SystemClock),
            )
            .await,
        );
        let work = tempfile::tempdir().unwrap();
        let dist = work.path().join("dist");
        std::fs::create_dir_all(&dist).unwrap();
        std::fs::write(dist.join("index.html"), "<!doctype html><title>vally</title>").unwrap();
        let shared = work.path().join("shared");
        std::fs::create_dir_all(&shared).unwrap();
        let (opened, public_port) = open_public_listener();
        let public_origin = format!("http://127.0.0.1:{public_port}");
        let mut vars = operator_vars(work.path(), clock_start);
        vars.extend(public_vars(&idp, &format!("127.0.0.1:{public_port}"), &public_origin));
        vars.insert("VALLY_SHARED_DATA_DIR".into(), shared.display().to_string());
        vars.insert("VALLY_SHARED_DATA_POLL_MILLIS".into(), "3600000".into());
        for (k, v) in extra_vars {
            vars.insert((*k).to_owned(), (*v).to_owned());
        }
        let (config, _) = Config::from_values(vars).unwrap_or_else(|e| panic!("설정 오류: {e}"));
        support::template_db::seed_vally_db(&config.db_path);
        support::template_db::seed_screener_duckdb(&config.screener_db_path);
        let lock = server::instance::InstanceLock::acquire(&config.lock_path).unwrap();
        let (events, stream_events) = tokio::sync::mpsc::channel(16);
        let adapters = Adapters { kiwoom: fake.transport(), kis: None, kis_feed: None, stream: StreamSource::Detached(stream_events), kiwoom_spacing: None };
        let started = server::app::start_with(&config, &lock, adapters, server::app::StartOptions { public_listener: Some(opened), frozen_clock: true })
            .await
            .unwrap_or_else(|_| panic!("서버가 시작하지 못했다"));
        let server::app::Started { state, router, listener, public } = started;
        let public = public.expect("공개 설정이 있다");
        let operator_host = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
        let mut tasks = Vec::new();
        let operator_router = router.clone();
        tasks.push(tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        }));
        let served = public.router();
        let public_listener = public.listener;
        tasks.push(tokio::spawn(async move {
            axum::serve(public_listener, served).await.unwrap();
        }));
        let endpoint = |path: &str| IdpUrl::parse(&idp.url(path)).unwrap();
        let account_config = AccountConfig {
            public_url: PublicUrl::parse(&public_origin).unwrap(),
            google: Some(GoogleConfig { client_id: "google-id".into(), client_secret: Secret::new(GOOGLE_SECRET), authorize_url: endpoint("/google/authorize"), token_url: endpoint("/google/token") }),
            naver: Some(NaverConfig { client_id: "naver-id".into(), client_secret: Secret::new(NAVER_SECRET), authorize_url: endpoint("/naver/authorize"), token_url: endpoint("/naver/token"), profile_url: endpoint("/naver/profile") }),
        };
        let accounts_db = work.path().join("data/public-accounts.db");
        support::template_db::seed_account_db(&accounts_db);
        let pool = open_database(&accounts_db).await.unwrap();
        let login_router = Accounts::new(account_config, AccountOptions::default(), pool, Arc::new(SystemClock)).browser_router();
        LiveSite {
            state,
            fake,
            idp,
            shared,
            operator_host,
            public: public_origin,
            operator_router,
            login_router,
            http: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().timeout(Duration::from_secs(15)).build().unwrap(),
            tasks,
            _work: work,
            _lock: lock,
            _events: events,
        }
    }

    fn load_symbols(&self) {
        let listed = |code: &str, name: &str| SymbolInfo { symbol: Symbol::parse(code).unwrap(), name: name.into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: false };
        self.state.symbols.replace(Directory::build(LISTED.iter().map(|(code, name)| listed(code, name)).collect()));
    }

    async fn poll(&self) {
        self.state.shared_data.poll_once(&self.shared).await;
    }

    async fn fill_screener_store(&self) {
        self.fake.set_krx_market(screener_market());
        self.state.link.connect(false).await;
        let request = axum::http::Request::post("/api/screener/update")
            .header("host", &self.operator_host)
            .header("content-type", "application/json")
            .body(axum::body::Body::from("{\"full\":false}"))
            .unwrap();
        assert_eq!(self.operator_router.clone().oneshot(request).await.unwrap().status(), 200);
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            let status = self.operator_get("/api/screener/status").await.json();
            if !status["lastDay"].is_null() && status["update"].is_null() {
                return;
            }
            assert!(std::time::Instant::now() < deadline, "스크리너 저장소가 채워지지 않았다: {status}");
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    async fn hop(&self, uri: &str, cookie: Option<String>) -> (u16, axum::http::HeaderMap) {
        let mut request = axum::http::Request::get(uri);
        if let Some(cookie) = cookie {
            request = request.header("cookie", cookie);
        }
        let response = self.login_router.clone().oneshot(request.body(axum::body::Body::empty()).unwrap()).await.unwrap();
        (response.status().as_u16(), response.headers().clone())
    }

    async fn login(&self, subject: &str) -> Session {
        self.idp.set_subject(subject);
        let (status, headers) = self.hop("/v1/session/google/start", None).await;
        assert_eq!(status, 302);
        let mut cookies: BTreeMap<String, String> = cookie_pairs(&headers).into_iter().collect();
        let authorize = headers["location"].to_str().unwrap().to_owned();
        let at_idp = self.http.get(&authorize).send().await.unwrap();
        assert_eq!(at_idp.status(), 302);
        let callback = at_idp.headers()["location"].to_str().unwrap().strip_prefix(&self.public).unwrap().to_owned();
        let header: Vec<String> = cookies.iter().map(|(name, value)| format!("{name}={value}")).collect();
        let (status, headers) = self.hop(&callback, Some(header.join("; "))).await;
        assert_eq!(status, 302);
        cookies.extend(cookie_pairs(&headers));
        let session = cookies.iter().find(|(name, value)| name.ends_with("vally_session") && !value.is_empty()).unwrap();
        Session { cookie: format!("{}={}", session.0, session.1) }
    }

    async fn post_live(&self, session: &Session, screen: &Value, known: Option<&str>) -> Reply {
        let body = json!({"screen": screen, "known": known});
        let response = self
            .http
            .post(format!("{}/api/screener/live", self.public))
            .header("cookie", &session.cookie)
            .header("origin", &self.public)
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .unwrap();
        let status = response.status().as_u16();
        let retry_after = response.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(str::to_owned);
        Reply { status, retry_after, body: response.bytes().await.unwrap().to_vec() }
    }

    async fn operator_get(&self, path: &str) -> Reply {
        let response = self.operator_router.clone().oneshot(axum::http::Request::get(path).header("host", &self.operator_host).body(axum::body::Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        Reply { status, retry_after: None, body: http_body_util::BodyExt::collect(response.into_body()).await.unwrap().to_bytes().to_vec() }
    }

    async fn operator_post_json(&self, path: &str, body: &Value) -> Reply {
        let request = axum::http::Request::post(path)
            .header("host", &self.operator_host)
            .header("content-type", "application/json")
            .body(axum::body::Body::from(body.to_string()))
            .unwrap();
        let response = self.operator_router.clone().oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        let retry_after = response.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(str::to_owned);
        Reply { status, retry_after, body: http_body_util::BodyExt::collect(response.into_body()).await.unwrap().to_bytes().to_vec() }
    }

    async fn write_micro_live_rows(&self, updated_at_ms: i64, samsung_won: i64, hynix_won: i64) {
        let mut rows = BTreeMap::new();
        rows.insert("005930".to_owned(), MicroLiveRow { program_net_won: samsung_won, program_recv_ms: updated_at_ms, whale_net_won: 0, vi_count: 0 });
        rows.insert("000660".to_owned(), MicroLiveRow { program_net_won: hynix_won, program_recv_ms: updated_at_ms, whale_net_won: 0, vi_count: 0 });
        let snapshot = MicroLiveSnapshot {
            format_version: MICRO_LIVE_FORMAT_VERSION,
            date: 20261106,
            key: "kiwoom-main".to_owned(),
            updated_at_ms,
            rows,
        };
        write_micro_live(&self.shared, &snapshot).unwrap();
    }

    async fn usage(&self) -> Value {
        let reply = self.operator_get("/api/public-usage").await;
        assert_eq!(reply.status, 200, "{}", reply.text());
        reply.json()
    }

    async fn write_krx_snapshot(&self, as_of: i64, written_at: i64, samsung_close: u64) {
        let day = KstDate::new(2026, 11, 6).unwrap();
        let rows = vec![
            SnapshotRow { code: "005930".into(), day: DAY.into(), current_won: samsung_close, base_won: 100, open_won: 100, high_won: samsung_close, low_won: 100, volume: 2_000, traded_million_won: 500, traded_at: Some(as_of) },
            SnapshotRow { code: "000660".into(), day: DAY.into(), current_won: 100, base_won: 100, open_won: 100, high_won: 100, low_won: 100, volume: 1_000, traded_million_won: 100, traded_at: Some(as_of) },
            SnapshotRow { code: "200010".into(), day: DAY.into(), current_won: 100, base_won: 100, open_won: 100, high_won: 100, low_won: 100, volume: 1_000, traded_million_won: 100, traded_at: Some(as_of) },
        ];
        let requested = rows.len() as u32;
        let header = Header::new(DataKind::SnapshotKrx, day, as_of, written_at, Vec::new());
        write_snapshot(&self.shared, header, SnapshotBody { closing: false, requested, missing: 0, stocks: rows, indices: Vec::new() }).unwrap();
        self.poll().await;
    }
}

fn open_days(from: KstDate, through: KstDate) -> Vec<KstDate> {
    std::iter::successors(Some(from), |d| Some(d.add_days(1))).take_while(|d| *d <= through).filter(|d| !matches!(d.weekday(), domain::Weekday::Sat | domain::Weekday::Sun)).collect()
}

fn screener_market() -> support::krx::KrxMarket {
    use support::krx::{DailyAnswer, KrxBar, KrxMarket, KrxStock};
    let days = open_days(KstDate::new(2026, 10, 19).unwrap(), KstDate::new(2026, 11, 6).unwrap());
    let bars: Vec<KrxBar> = days
        .iter()
        .map(|&day| KrxBar { day, open: 100, high: 100, low: 100, close: 100, volume: 1_000, traded_million_won: 0, base: 100, adjustment_rate: None })
        .collect();
    let stocks = LISTED
        .iter()
        .map(|(code, name)| KrxStock {
            code: (*code).to_owned(),
            name: (*name).to_owned(),
            market_code: "0".into(),
            company_class_name: String::new(),
            reg_day: days[0],
            audit_info: "정상".into(),
            listed_shares: Some(1_000_000),
            quoted: true,
            daily: DailyAnswer::Bars,
            bars: bars.clone(),
        })
        .collect();
    KrxMarket { days, stocks }
}

fn screen_with_min_close(id: &str, min_close: f64) -> Value {
    json!({
        "id": id,
        "name": id,
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": min_close, "max": null}]
    })
}

#[tokio::test]
async fn live_returns_unchanged_without_judging_then_rejudges_when_snapshot_updates() {
    let site = LiveSite::start("20261106100000", &[]).await;
    site.fill_screener_store().await;
    site.load_symbols();
    let t0 = friday(10, 0, 0);
    site.write_krx_snapshot(t0, t0 + 1, 120).await;
    let alice = site.login("alice").await;
    let screen = screen_with_min_close("S1", 110.0);

    let first = site.post_live(&alice, &screen, None).await;
    assert_eq!(first.status, 200, "{}", first.text());
    let first_body = first.json();
    let token1 = first_body["token"].as_str().unwrap().to_owned();
    assert_eq!(first_body["cadence"], "snapshot");
    assert_eq!(first_body["nextCheckAt"], json!(t0 + 31));
    assert_eq!(first_body["result"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(first_body["result"]["rows"][0]["symbol"], "005930");
    assert_eq!(first_body["result"]["rows"][0]["close"], json!(120.0));
    assert_eq!(site.usage().await["screenerResults"], json!({"hits": 0, "misses": 1}));

    let second = site.post_live(&alice, &screen, Some(&token1)).await;
    assert_eq!(second.status, 200, "{}", second.text());
    let second_body = second.json();
    assert_eq!(second_body["token"], json!(token1));
    assert!(second_body["result"].is_null());
    let usage = site.usage().await;
    assert_eq!(usage["screenerResults"], json!({"hits": 0, "misses": 1}));
    assert_eq!(usage["screenerLive"], json!({"unchanged": 1, "judged": 1, "shared": 0, "rejected": 0}));

    site.state.clock.jump(30);
    let t1 = friday(10, 0, 30);
    site.write_krx_snapshot(t1, t1 + 1, 120).await;
    let same_rows = site.post_live(&alice, &screen, Some(&token1)).await;
    assert_eq!(same_rows.status, 200, "{}", same_rows.text());
    let same_body = same_rows.json();
    let token2 = same_body["token"].as_str().unwrap().to_owned();
    assert_ne!(token2, token1);
    assert!(same_body["result"].is_null(), "같은 결과 행이면 본문을 생략한다: {same_body}");
    assert_eq!(site.usage().await["screenerResults"], json!({"hits": 0, "misses": 2}));

    site.state.clock.jump(30);
    let t2 = friday(10, 1, 0);
    site.write_krx_snapshot(t2, t2 + 1, 135).await;
    let changed = site.post_live(&alice, &screen, Some(&token2)).await;
    assert_eq!(changed.status, 200, "{}", changed.text());
    let changed_body = changed.json();
    assert_ne!(changed_body["token"], json!(token2));
    assert_eq!(changed_body["result"]["rows"][0]["close"], json!(135.0));
    assert_eq!(site.usage().await["screenerResults"], json!({"hits": 0, "misses": 3}));
}

#[tokio::test]
async fn concurrent_users_share_one_judgment_for_same_screen_and_data_version() {
    let site = Arc::new(LiveSite::start("20261106100000", &[]).await);
    site.fill_screener_store().await;
    site.load_symbols();
    let t0 = friday(10, 0, 0);
    site.write_krx_snapshot(t0, t0 + 1, 125).await;
    let screen = screen_with_min_close("SHARED", 110.0);
    let mut sessions = Vec::new();
    for i in 0..5 {
        sessions.push(site.login(&format!("user-{i}")).await);
    }
    let mut handles = Vec::new();
    for session in sessions {
        let site = site.clone();
        let screen = screen.clone();
        handles.push(tokio::spawn(async move { site.post_live(&session, &screen, None).await }));
    }
    let mut tokens = Vec::new();
    for handle in handles {
        let reply = handle.await.unwrap();
        assert_eq!(reply.status, 200, "{}", reply.text());
        let body = reply.json();
        assert_eq!(body["result"]["rows"].as_array().unwrap().len(), 1);
        tokens.push(body["token"].as_str().unwrap().to_owned());
    }
    assert!(tokens.iter().all(|t| t == &tokens[0]), "{tokens:?}");
    let usage = site.usage().await;
    assert_eq!(usage["screenerResults"], json!({"hits": 4, "misses": 1}), "{usage}");
    assert_eq!(usage["screenerLive"], json!({"unchanged": 0, "judged": 1, "shared": 4, "rejected": 0}), "{usage}");
}

#[tokio::test]
async fn closed_market_returns_closed_cadence_and_null_next_check_at() {
    let site = LiveSite::start("20261106203000", &[]).await;
    site.fill_screener_store().await;
    site.load_symbols();
    let t0 = friday(20, 0, 30);
    site.write_krx_snapshot(t0, t0 + 1, 120).await;
    let alice = site.login("alice").await;
    let screen = screen_with_min_close("CLOSED", 100.0);

    let first = site.post_live(&alice, &screen, None).await;
    assert_eq!(first.status, 200, "{}", first.text());
    let first_body = first.json();
    assert_eq!(first_body["cadence"], "closed");
    assert!(first_body["nextCheckAt"].is_null());
    assert_eq!(first_body["result"]["rows"].as_array().unwrap().len(), 3);

    let token = first_body["token"].as_str().unwrap();
    let second = site.post_live(&alice, &screen, Some(token)).await;
    assert_eq!(second.status, 200, "{}", second.text());
    let second_body = second.json();
    assert_eq!(second_body["cadence"], "closed");
    assert!(second_body["nextCheckAt"].is_null());
    assert!(second_body["result"].is_null());
}

#[tokio::test]
async fn public_live_allows_many_unchanged_polls_and_enforces_judge_and_screen_caps() {
    let site = LiveSite::start(
        "20261106100000",
        &[
            ("VALLY_PUBLIC_SCREENER_ACCOUNT_PER_MINUTE", "2"),
            ("VALLY_PUBLIC_SCREENER_LIVE_JUDGES_PER_MINUTE", "3"),
            ("VALLY_PUBLIC_SCREENER_LIVE_SCREENS_PER_ACCOUNT", "4"),
        ],
    )
    .await;
    site.fill_screener_store().await;
    site.load_symbols();
    let t0 = friday(10, 0, 0);
    site.write_krx_snapshot(t0, t0 + 1, 120).await;
    let alice = site.login("alice").await;

    let s1 = screen_with_min_close("S1", 110.0);
    let first = site.post_live(&alice, &s1, None).await;
    assert_eq!(first.status, 200, "{}", first.text());
    let token = first.json()["token"].as_str().unwrap().to_owned();
    for _ in 0..10 {
        let unchanged = site.post_live(&alice, &s1, Some(&token)).await;
        assert_eq!(unchanged.status, 200, "unchanged는 2/분 실행 한도에 걸리지 않는다: {}", unchanged.text());
        assert!(unchanged.json()["result"].is_null());
    }

    assert_eq!(site.post_live(&alice, &screen_with_min_close("S2", 111.0), None).await.status, 200);
    assert_eq!(site.post_live(&alice, &screen_with_min_close("S3", 112.0), None).await.status, 200);
    let over_judges = site.post_live(&alice, &screen_with_min_close("S4", 113.0), None).await;
    assert_eq!(over_judges.status, 429, "{}", over_judges.text());
    assert!(over_judges.retry_after.is_some());
    assert_eq!(over_judges.json()["error"]["reason"], "rate_limited");
    assert_eq!(over_judges.json()["error"]["retryAt"], json!(t0 + 60));

    let bob = site.login("bob").await;
    for (id, min_close) in [("B1", 110.0), ("B2", 111.0), ("B3", 112.0), ("B4", 114.0)] {
        let reply = site.post_live(&bob, &screen_with_min_close(id, min_close), None).await;
        assert_eq!(reply.status, 200, "{id}: {}", reply.text());
    }
    let fifth = site.post_live(&bob, &screen_with_min_close("B5", 115.0), None).await;
    assert_eq!(fifth.status, 429, "계정당 4개 조건식 상한: {}", fifth.text());
    assert_eq!(fifth.json()["error"]["retryAt"], json!(t0 + 60));

    site.state.clock.jump(60);
    let t1 = friday(10, 1, 0);
    site.write_krx_snapshot(t1, t1 + 1, 125).await;
    let recovered = site.post_live(&bob, &screen_with_min_close("B5", 115.0), None).await;
    assert_eq!(recovered.status, 200, "{}", recovered.text());

    let usage = site.usage().await;
    assert_eq!(usage["bundles"]["screener_live"]["tooManyRequests"], json!(2), "{usage}");
    assert_eq!(usage["screenerLive"]["unchanged"], json!(10), "{usage}");
    assert_eq!(usage["screenerLive"]["rejected"], json!(2), "{usage}");
}

#[tokio::test]
async fn micro_live_update_reuses_bar_stage_and_bar_only_screen_skips_micro_ticks() {
    let site = LiveSite::start("20261106100000", &[]).await;
    site.fill_screener_store().await;
    site.load_symbols();
    assert!(site.state.screener.judge_concurrency_limit() >= 1);
    let t0 = friday(10, 0, 0);
    site.write_krx_snapshot(t0, t0 + 1, 120).await;
    site.write_micro_live_rows(t0 * 1_000, 200_000_000, 50_000_000).await;
    let alice = site.login("alice").await;

    let bar_only = screen_with_min_close("BAR", 100.0);
    let micro_screen = json!({
        "id": "MICRO",
        "name": "MICRO",
        "markets": [],
        "exclude": [],
        "conditions": [
            {"kind": "value_range", "period": "D", "recentBars": 1, "field": "close", "min": 100.0, "max": null},
            {"kind": "program_net_buy", "days": 1, "minMillionWon": 100.0, "maxMillionWon": null}
        ]
    });

    let bar_first = site.post_live(&alice, &bar_only, None).await;
    assert_eq!(bar_first.status, 200, "{}", bar_first.text());
    let bar_first_body = bar_first.json();
    assert_eq!(bar_first_body["cadence"], "snapshot");
    let bar_token = bar_first_body["token"].as_str().unwrap().to_owned();

    let micro_first = site.post_live(&alice, &micro_screen, None).await;
    assert_eq!(micro_first.status, 200, "{}", micro_first.text());
    let micro_first_body = micro_first.json();
    assert_eq!(micro_first_body["cadence"], "micro_live");
    assert_eq!(micro_first_body["result"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(micro_first_body["result"]["rows"][0]["symbol"], "005930");
    let micro_token = micro_first_body["token"].as_str().unwrap().to_owned();
    let bar_counts_after_first = site.state.screener.bar_stage_reuse().unwrap();
    assert_eq!(bar_counts_after_first.misses, 1);
    assert_eq!(bar_counts_after_first.hits, 0);

    site.state.clock.jump(5);
    let t1 = friday(10, 0, 5);
    site.write_micro_live_rows(t1 * 1_000, 200_000_000, 300_000_000).await;

    let bar_second = site.post_live(&alice, &bar_only, Some(&bar_token)).await;
    assert_eq!(bar_second.status, 200, "{}", bar_second.text());
    assert!(bar_second.json()["result"].is_null(), "일봉 전용 조건식은 5초 미시 변화에 재판정하지 않는다");

    let micro_second = site.post_live(&alice, &micro_screen, Some(&micro_token)).await;
    assert_eq!(micro_second.status, 200, "{}", micro_second.text());
    let micro_second_body = micro_second.json();
    let rows = micro_second_body["result"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let bar_counts_after_second = site.state.screener.bar_stage_reuse().unwrap();
    assert_eq!(bar_counts_after_second.misses, 1, "5초 미시 갱신에서 봉 단계를 다시 판정하지 않는다");
    assert_eq!(bar_counts_after_second.hits, 1, "5초 미시 갱신에서 봉 단계 캐시를 재사용한다");

    let direct_run = site.operator_post_json("/api/screener/run", &micro_screen).await;
    assert_eq!(direct_run.status, 200, "{}", direct_run.text());
    assert_eq!(direct_run.json()["rows"], micro_second_body["result"]["rows"]);
}

#[tokio::test]
async fn local_live_reuses_summary_batch_within_60s_and_all_day_when_closed() {
    let fake = ScriptedTransport::new();
    fake.set_krx_market(screener_market());
    fake.respond_with("ka10051", 200, json!({"return_code": 0, "return_msg": "정상", "inds_netprps": []}));
    fake.respond_with("ka90005", 200, json!({"return_code": 0, "return_msg": "정상", "prm_trde_trnsn": []}));
    let work = tempfile::tempdir().unwrap();
    let dist = work.path().join("dist");
    std::fs::create_dir_all(&dist).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html><title>vally</title>").unwrap();
    let vars = operator_vars(work.path(), "20261106100000");
    let (config, _) = Config::from_values(vars).unwrap();
    support::template_db::seed_vally_db(&config.db_path);
    support::template_db::seed_screener_duckdb(&config.screener_db_path);
    let lock = server::instance::InstanceLock::acquire(&config.lock_path).unwrap();
    let (_events, stream_events) = tokio::sync::mpsc::channel(16);
    let adapters = Adapters { kiwoom: fake.transport(), kis: None, kis_feed: None, stream: StreamSource::Detached(stream_events), kiwoom_spacing: Some(Duration::from_millis(1)) };
    let started = server::app::start_with(&config, &lock, adapters, server::app::StartOptions { public_listener: None, frozen_clock: true })
        .await
        .unwrap();
    let server::app::Started { state, router, listener, .. } = started;
    let host = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
    state.link.connect(false).await;

    let post_op = |path: &'static str, body: Value| {
        let router = router.clone();
        let host = host.clone();
        async move {
            let req = axum::http::Request::post(path)
                .header("host", &host)
                .header("content-type", "application/json")
                .body(axum::body::Body::from(body.to_string()))
                .unwrap();
            let resp = router.oneshot(req).await.unwrap();
            let status = resp.status().as_u16();
            let bytes = http_body_util::BodyExt::collect(resp.into_body()).await.unwrap().to_bytes().to_vec();
            Reply { status, retry_after: None, body: bytes }
        }
    };

    assert_eq!(post_op("/api/screener/update", json!({"full": false})).await.status, 200);
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        let req = axum::http::Request::get("/api/screener/status").header("host", &host).body(axum::body::Body::empty()).unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        let status: Value = serde_json::from_slice(&http_body_util::BodyExt::collect(resp.into_body()).await.unwrap().to_bytes()).unwrap();
        if !status["lastDay"].is_null() && status["update"].is_null() {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "스크리너 저장소 준비 실패: {status}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let summary_calls = || fake.api_ids().iter().filter(|id| *id == "ka10095").count();
    let screen = screen_with_min_close("LOCAL", 100.0);
    let calls_before = summary_calls();

    let first = post_op("/api/screener/live", json!({"screen": screen, "known": null})).await;
    assert_eq!(first.status, 200, "{}", first.text());
    let first_body = first.json();
    assert_eq!(first_body["cadence"], "local_collect");
    assert_eq!(first_body["nextCheckAt"], json!(friday(10, 1, 0)));
    let calls_1 = summary_calls();
    assert_eq!(calls_1, calls_before + 1);

    state.clock.jump(30);
    let within_60_known = post_op("/api/screener/live", json!({"screen": screen, "known": first_body["token"]})).await;
    assert_eq!(within_60_known.status, 200, "{}", within_60_known.text());
    assert!(within_60_known.json()["result"].is_null());
    assert_eq!(summary_calls(), calls_1, "60초 이내 known 폴링은 요약을 다시 받지 않는다");

    let within_60_fresh = post_op("/api/screener/live", json!({"screen": screen, "known": null})).await;
    assert_eq!(within_60_fresh.status, 200, "{}", within_60_fresh.text());
    assert!(!within_60_fresh.json()["result"].is_null());
    assert_eq!(summary_calls(), calls_1, "60초 이내 신규 탭 폴링도 완료 묶음을 재사용한다");

    state.clock.jump(31);
    let after_60 = post_op("/api/screener/live", json!({"screen": screen, "known": null})).await;
    assert_eq!(after_60.status, 200, "{}", after_60.text());
    assert_eq!(summary_calls(), calls_1 + 1, "60초 경과 뒤에는 새로 수집한다");

    state.clock.jump(friday(20, 5, 0) - state.clock.now().unix());
    let closed_first = post_op("/api/screener/live", json!({"screen": screen, "known": null})).await;
    assert_eq!(closed_first.status, 200, "{}", closed_first.text());
    let closed_body = closed_first.json();
    assert_eq!(closed_body["cadence"], "closed");
    assert!(closed_body["nextCheckAt"].is_null());
    let calls_closed = summary_calls();

    state.clock.jump(300);
    let closed_later = post_op("/api/screener/live", json!({"screen": screen, "known": null})).await;
    assert_eq!(closed_later.status, 200, "{}", closed_later.text());
    assert_eq!(summary_calls(), calls_closed, "장 마감 뒤에는 완료 묶음을 그날 내내 재사용한다");

    let minute_screen = json!({
        "id": "LOCAL_MIN",
        "name": "LOCAL_MIN",
        "markets": [],
        "exclude": [],
        "conditions": [{"kind": "value_range", "period": "5m", "recentBars": 1, "field": "close", "min": 100.0, "max": null}]
    });
    let local_minute = post_op("/api/screener/live", json!({"screen": minute_screen, "known": null})).await;
    assert_eq!(local_minute.status, 409, "{}", local_minute.text());
    assert_eq!(local_minute.json()["error"]["reason"], "minute_unavailable");
}

#[tokio::test]
async fn minute_live_tracks_confirmed_and_current_modes_with_fold_cache_and_micro_stage() {
    let site = LiveSite::start("20261106100100", &[]).await;
    site.fill_screener_store().await;
    site.load_symbols();
    let day = KstDate::new(2026, 11, 6).unwrap();
    let prev = KstDate::new(2026, 11, 5).unwrap();
    let t0 = friday(10, 1, 0);
    site.write_krx_snapshot(t0, t0 + 1, 120).await;
    site.write_micro_live_rows(t0 * 1_000, 200_000_000, 50_000_000).await;

    let samsung = StockCode::parse("005930").unwrap();
    let hynix = StockCode::parse("000660").unwrap();
    let closed_starts: Vec<i64> = (0..10).map(|i| kst(prev, 14, i * 5, 0).unix()).collect();
    let closed_edition = ClosedPeriodEdition::from_stocks(
        MinutePeriod::M5,
        Some(prev),
        [
            ClosedStockBars {
                code: samsung,
                bar_starts: closed_starts.clone(),
                open_won: vec![100; 10],
                high_won: vec![100; 10],
                low_won: vec![100; 10],
                close_won: vec![100; 10],
                volume: vec![1_000; 10],
                value_won: vec![100_000; 10],
            },
            ClosedStockBars {
                code: hynix,
                bar_starts: closed_starts,
                open_won: vec![100; 10],
                high_won: vec![100; 10],
                low_won: vec![100; 10],
                close_won: vec![100; 10],
                volume: vec![1_000; 10],
                value_won: vec![100_000; 10],
            },
        ],
    );
    site.state.screener.set_closed_minute_provider(Arc::new(MemoryClosedProvider::default().with_edition(closed_edition)));

    let bar_1m = |symbol: &str, minute: u16, close: f64, last_sec: u32| MinuteBar {
        symbol: symbol.to_owned(),
        instrument: MinuteInstrument::Stock,
        venue: Some(MinuteVenue::Krx),
        minute,
        open: close,
        high: close,
        low: close,
        close,
        volume: 1_000,
        value: (close as i64) * 1_000,
        trades: 1,
        first_sec: u32::from(minute) * 60,
        last_sec,
    };

    let mut s_bars = BTreeMap::new();
    s_bars.insert(9 * 60 + 55, bar_1m("005930", 9 * 60 + 55, 110.0, 9 * 3600 + 55 * 60 + 30));
    s_bars.insert(10 * 60, bar_1m("005930", 10 * 60, 130.0, 10 * 3600 + 50));
    let mut h_bars = BTreeMap::new();
    h_bars.insert(9 * 60 + 55, bar_1m("000660", 9 * 60 + 55, 100.0, 9 * 3600 + 55 * 60 + 30));
    h_bars.insert(10 * 60, bar_1m("000660", 10 * 60, 100.0, 10 * 3600 + 50));
    site.state.shared_data.minutes.publish_krx_bars(day, [(samsung, s_bars.clone()), (hynix, h_bars.clone())]);

    let alice = site.login("alice").await;
    let confirmed_screen = json!({
        "id": "MIN_CONF",
        "name": "5분 확정 EMA",
        "markets": [],
        "exclude": [],
        "minuteBars": "confirmed",
        "conditions": [
            {"kind": "ma_position", "period": "5m", "recentBars": 1, "field": "close", "method": "ema", "length": 5, "side": "above"},
            {"kind": "value_range", "period": "5m", "recentBars": 1, "field": "close", "min": 120.0, "max": null}
        ]
    });
    let current_screen = json!({
        "id": "MIN_CURR",
        "name": "5분 현재 EMA",
        "markets": [],
        "exclude": [],
        "minuteBars": "current",
        "conditions": [
            {"kind": "ma_position", "period": "5m", "recentBars": 1, "field": "close", "method": "ema", "length": 5, "side": "above"},
            {"kind": "value_range", "period": "5m", "recentBars": 1, "field": "close", "min": 120.0, "max": null}
        ]
    });

    let conf1 = site.post_live(&alice, &confirmed_screen, None).await;
    assert_eq!(conf1.status, 200, "{}", conf1.text());
    let conf1_body = conf1.json();
    assert_eq!(conf1_body["cadence"], "minute_confirmed");
    assert_eq!(conf1_body["nextCheckAt"], json!(friday(10, 5, 10)));
    assert_eq!(conf1_body["result"]["rows"].as_array().unwrap().len(), 0);
    let conf_token1 = conf1_body["token"].as_str().unwrap().to_owned();

    let conf_same = site.post_live(&alice, &confirmed_screen, Some(&conf_token1)).await;
    assert_eq!(conf_same.status, 200, "{}", conf_same.text());
    assert!(conf_same.json()["result"].is_null());

    let curr1 = site.post_live(&alice, &current_screen, None).await;
    assert_eq!(curr1.status, 200, "{}", curr1.text());
    let curr1_body = curr1.json();
    assert_eq!(curr1_body["cadence"], "minute_current");
    assert_eq!(curr1_body["result"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(curr1_body["result"]["rows"][0]["symbol"], "005930");
    assert_eq!(curr1_body["result"]["rows"][0]["matchedAt"], json!(friday(10, 0, 0)));
    let curr_token1 = curr1_body["token"].as_str().unwrap().to_owned();

    let direct_curr = site.operator_post_json("/api/screener/run", &current_screen).await;
    assert_eq!(direct_curr.status, 200, "{}", direct_curr.text());
    assert_eq!(direct_curr.json()["rows"], curr1_body["result"]["rows"]);

    site.state.clock.jump(6);
    let t_cur2 = friday(10, 1, 6);
    h_bars.insert(10 * 60 + 1, bar_1m("000660", 10 * 60 + 1, 135.0, 10 * 3600 + 65));
    site.state.shared_data.minutes.publish_krx_bars(day, [(samsung, s_bars.clone()), (hynix, h_bars.clone())]);
    let curr2 = site.post_live(&alice, &current_screen, Some(&curr_token1)).await;
    assert_eq!(curr2.status, 200, "{}", curr2.text());
    let curr2_body = curr2.json();
    assert_eq!(curr2_body["result"]["rows"].as_array().unwrap().len(), 2);

    site.state.clock.jump(friday(10, 5, 10) - t_cur2);
    let t_conf2 = friday(10, 5, 10);
    site.write_krx_snapshot(t_conf2, t_conf2 + 1, 120).await;
    s_bars.insert(10 * 60 + 5, bar_1m("005930", 10 * 60 + 5, 130.0, 10 * 3600 + 5 * 60 + 5));
    site.state.shared_data.minutes.publish_krx_bars(day, [(samsung, s_bars), (hynix, h_bars)]);
    let conf2 = site.post_live(&alice, &confirmed_screen, Some(&conf_token1)).await;
    assert_eq!(conf2.status, 200, "{}", conf2.text());
    let conf2_body = conf2.json();
    assert_eq!(conf2_body["cadence"], "minute_confirmed");
    assert_eq!(conf2_body["nextCheckAt"], json!(friday(10, 10, 10)));
    assert_eq!(conf2_body["result"]["rows"].as_array().unwrap().len(), 2);
    assert_eq!(conf2_body["result"]["minuteBasis"]["periods"][0]["barStart"], json!(friday(10, 0, 0)));

    let minute_micro_screen = json!({
        "id": "MIN_MICRO",
        "name": "5분 확정 + 프로그램",
        "markets": [],
        "exclude": [],
        "minuteBars": "confirmed",
        "conditions": [
            {"kind": "value_range", "period": "5m", "recentBars": 1, "field": "close", "min": 120.0, "max": null},
            {"kind": "program_net_buy", "days": 1, "minMillionWon": 100.0, "maxMillionWon": null}
        ]
    });
    site.write_micro_live_rows(t_conf2 * 1_000, 200_000_000, 50_000_000).await;
    let mm1 = site.post_live(&alice, &minute_micro_screen, None).await;
    assert_eq!(mm1.status, 200, "{}", mm1.text());
    let mm1_body = mm1.json();
    assert_eq!(mm1_body["result"]["rows"].as_array().unwrap().len(), 1);
    assert!(!mm1_body["result"]["minuteBasis"].is_null());
    let mm_token1 = mm1_body["token"].as_str().unwrap().to_owned();
    let bar_counts1 = site.state.screener.bar_stage_reuse().unwrap();

    site.state.clock.jump(5);
    site.write_micro_live_rows((t_conf2 + 5) * 1_000, 200_000_000, 300_000_000).await;
    let mm2 = site.post_live(&alice, &minute_micro_screen, Some(&mm_token1)).await;
    assert_eq!(mm2.status, 200, "{}", mm2.text());
    let mm2_body = mm2.json();
    assert_eq!(mm2_body["result"]["rows"].as_array().unwrap().len(), 2);
    assert!(!mm2_body["result"]["minuteBasis"].is_null());
    let bar_counts2 = site.state.screener.bar_stage_reuse().unwrap();
    assert_eq!(bar_counts2.misses, bar_counts1.misses);
    assert_eq!(bar_counts2.hits, bar_counts1.hits + 1);
}

#[tokio::test]
async fn live_minute_quote_screen_waits_for_watermark_and_leaves_non_quote_screen_cached() {
    let site = LiveSite::start("20261106100515", &[]).await;
    site.fill_screener_store().await;
    site.load_symbols();
    let day = KstDate::new(2026, 11, 6).unwrap();
    let t0 = friday(10, 5, 15);
    site.write_krx_snapshot(t0, t0 + 1, 130).await;

    let samsung = StockCode::parse("005930").unwrap();
    let hynix = StockCode::parse("000660").unwrap();
    let bar_1m = |symbol: &str, minute: u16, open: f64, high: f64, low: f64, close: f64, last_sec: u32| MinuteBar {
        symbol: symbol.to_owned(),
        instrument: MinuteInstrument::Stock,
        venue: Some(MinuteVenue::Krx),
        minute,
        open,
        high,
        low,
        close,
        volume: 100,
        value: (close as i64) * 100,
        trades: 1,
        first_sec: u32::from(minute) * 60,
        last_sec,
    };

    let mut s_bars = BTreeMap::new();
    s_bars.insert(10 * 60, bar_1m("005930", 10 * 60, 10_000.0, 10_600.0, 9_900.0, 10_500.0, 10 * 3600 + 4 * 60 + 50));
    let mut h_bars = BTreeMap::new();
    h_bars.insert(10 * 60, bar_1m("000660", 10 * 60, 10_000.0, 10_100.0, 9_900.0, 10_050.0, 10 * 3600 + 4 * 60 + 50));
    site.state.shared_data.minutes.publish_krx_bars(day, [(samsung, s_bars), (hynix, h_bars)]);

    let mut s_quotes = BTreeMap::new();
    s_quotes.insert(
        10 * 60 + 3,
        server::shared_data::QuoteCell {
            ask_price_won: 10_500,
            ask_qty: 20_000,
            bid_price_won: 9_800,
            bid_qty: 20_000,
            tot_ask: 30_000,
            tot_bid: 90_000,
        },
    );
    site.state.shared_data.quote_cells.publish_cells(day, Some(10 * 60 + 4), [(samsung, s_quotes.clone())]);

    let alice = site.login("alice").await;
    let plain_minute = json!({
        "id": "PLAIN-5M",
        "name": "일반 5분봉",
        "markets": [],
        "exclude": [],
        "minuteBars": "confirmed",
        "conditions": [{"kind": "value_range", "period": "5m", "recentBars": 1, "field": "close", "min": 10_400.0, "max": null}]
    });
    let quote_wall = json!({
        "id": "QWALL-5M",
        "name": "호가벽 5분봉",
        "markets": [],
        "exclude": [],
        "minuteBars": "confirmed",
        "conditions": [{
            "kind": "quote_wall",
            "period": "5m",
            "recentBars": 1,
            "side": "ask",
            "basis": "same",
            "test": "fresh_reach",
            "minWallWon": 100_000_000
        }]
    });

    let p1 = site.post_live(&alice, &plain_minute, None).await;
    assert_eq!(p1.status, 200, "{}", p1.text());
    let p1_body = p1.json();
    assert_eq!(p1_body["result"]["rows"].as_array().unwrap().len(), 1);
    assert!(p1_body["result"]["minuteBasis"]["quoteWatermark"].is_null());
    let plain_token = p1_body["token"].as_str().unwrap().to_owned();

    let q1 = site.post_live(&alice, &quote_wall, None).await;
    assert_eq!(q1.status, 200, "{}", q1.text());
    let q1_body = q1.json();
    assert_eq!(q1_body["cadence"], "minute_confirmed");
    assert_eq!(q1_body["nextCheckAt"], json!(t0 + 2), "수위선 대기 중에는 2초 뒤 재확인한다");
    assert_eq!(q1_body["result"]["rows"].as_array().unwrap().len(), 0);
    let q_token = q1_body["token"].as_str().unwrap().to_owned();

    s_quotes.insert(
        10 * 60 + 4,
        server::shared_data::QuoteCell {
            ask_price_won: 10_500,
            ask_qty: 20_000,
            bid_price_won: 9_800,
            bid_qty: 20_000,
            tot_ask: 30_000,
            tot_bid: 90_000,
        },
    );
    site.state.shared_data.quote_cells.publish_cells(day, Some(10 * 60 + 5), [(samsung, s_quotes)]);

    let p2 = site.post_live(&alice, &plain_minute, Some(&plain_token)).await;
    assert_eq!(p2.status, 200, "{}", p2.text());
    assert!(p2.json()["result"].is_null(), "호가 수위선 갱신은 일반 분봉 조건식 캐시를 깨지 않는다");

    let q2 = site.post_live(&alice, &quote_wall, Some(&q_token)).await;
    assert_eq!(q2.status, 200, "{}", q2.text());
    let q2_body = q2.json();
    assert_eq!(q2_body["nextCheckAt"], json!(friday(10, 10, 10)));
    assert_eq!(q2_body["result"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(q2_body["result"]["rows"][0]["symbol"], "005930");
    assert_eq!(q2_body["result"]["minuteBasis"]["quoteWatermark"], json!(friday(10, 4, 0)));
}

#[tokio::test]
async fn late_arriving_quote_cell_in_same_confirmed_minute_does_not_reuse_stale_result_key() {
    let site = LiveSite::start("20261106100115", &[]).await;
    site.fill_screener_store().await;
    site.load_symbols();
    let day = KstDate::new(2026, 11, 6).unwrap();
    let date = day.yyyymmdd();
    let t0 = friday(10, 1, 15);
    site.write_krx_snapshot(t0, t0, 10_500).await;

    let samsung = StockCode::parse("005930").unwrap();
    let hynix = StockCode::parse("000660").unwrap();
    let bar_1m = |symbol: &str, minute: u16, close: f64| MinuteBar {
        symbol: symbol.to_owned(),
        instrument: MinuteInstrument::Stock,
        venue: Some(MinuteVenue::Krx),
        minute,
        open: close - 500.0,
        high: close + 100.0,
        low: close - 600.0,
        close,
        volume: 100,
        value: (close as i64) * 100,
        trades: 1,
        first_sec: u32::from(minute) * 60,
        last_sec: u32::from(minute) * 60 + 50,
    };
    let mut s_bars = BTreeMap::new();
    s_bars.insert(600, bar_1m("005930", 600, 10_500.0));
    let mut h_bars = BTreeMap::new();
    h_bars.insert(600, bar_1m("000660", 600, 10_500.0));
    site.state.shared_data.minutes.publish_krx_bars(day, [(samsung, s_bars), (hynix, h_bars)]);

    let mut qwriter = server::shared_data::LiveQuoteCellWriter::open(&site.shared, &date, "k1", t0).unwrap();
    qwriter
        .append_cell(
            "005930",
            600,
            600 * 60 + 50,
            server::shared_data::QuoteCell {
                ask_price_won: 10_500,
                ask_qty: 20_000,
                bid_price_won: 9_800,
                bid_qty: 20_000,
                tot_ask: 30_000,
                tot_bid: 90_000,
            },
        )
        .unwrap();
    site.state.shared_data.poll_once(&site.shared).await;

    let alice = site.login("alice").await;
    let quote_wall = json!({
        "id": "QWALL-1M",
        "name": "호가벽 1분봉",
        "markets": [],
        "exclude": [],
        "minuteBars": "confirmed",
        "conditions": [{
            "kind": "quote_wall",
            "period": "1m",
            "recentBars": 1,
            "side": "ask",
            "basis": "same",
            "test": "fresh_reach",
            "minWallWon": 100_000_000
        }]
    });

    let first = site.post_live(&alice, &quote_wall, None).await;
    assert_eq!(first.status, 200, "{}", first.text());
    let first_body = first.json();
    let first_rows = first_body["result"]["rows"].as_array().unwrap();
    assert_eq!(first_rows.len(), 1);
    assert_eq!(first_rows[0]["symbol"], "005930");
    let token_after_a = first_body["token"].as_str().unwrap().to_owned();

    qwriter
        .append_cell(
            "000660",
            600,
            600 * 60 + 55,
            server::shared_data::QuoteCell {
                ask_price_won: 10_500,
                ask_qty: 25_000,
                bid_price_won: 9_800,
                bid_qty: 20_000,
                tot_ask: 35_000,
                tot_bid: 80_000,
            },
        )
        .unwrap();
    site.state.shared_data.poll_once(&site.shared).await;

    let second = site.post_live(&alice, &quote_wall, Some(&token_after_a)).await;
    assert_eq!(second.status, 200, "{}", second.text());
    let second_body = second.json();
    assert!(!second_body["result"].is_null());
    let mut symbols: Vec<&str> = second_body["result"]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["symbol"].as_str().unwrap())
        .collect();
    symbols.sort_unstable();
    assert_eq!(symbols, vec!["000660", "005930"]);
}

#[tokio::test]
async fn run_screen_and_live_share_result_key_for_non_micro_screen_across_micro_ticks() {
    let site = LiveSite::start("20261106100000", &[]).await;
    site.fill_screener_store().await;
    site.load_symbols();
    let t0 = friday(10, 0, 0);
    site.write_krx_snapshot(t0, t0 + 1, 120).await;
    site.write_micro_live_rows(t0 * 1_000, 200_000_000, 50_000_000).await;
    let alice = site.login("alice").await;

    let bar_only = screen_with_min_close("BAR-SHARED", 100.0);
    let run1 = site.operator_post_json("/api/screener/run", &bar_only).await;
    assert_eq!(run1.status, 200, "{}", run1.text());
    let counts1 = site.state.screener.result_reuse().unwrap();
    assert_eq!(counts1.misses, 1);
    assert_eq!(counts1.hits, 0);

    let live1 = site.post_live(&alice, &bar_only, None).await;
    assert_eq!(live1.status, 200, "{}", live1.text());
    let counts2 = site.state.screener.result_reuse().unwrap();
    assert_eq!(counts2.misses, 1);
    assert_eq!(counts2.hits, 1);

    site.state.clock.jump(5);
    let t1 = friday(10, 0, 5);
    site.write_micro_live_rows(t1 * 1_000, 200_000_000, 300_000_000).await;

    let run2 = site.operator_post_json("/api/screener/run", &bar_only).await;
    assert_eq!(run2.status, 200, "{}", run2.text());
    let counts3 = site.state.screener.result_reuse().unwrap();
    assert_eq!(counts3.misses, 1);
    assert_eq!(counts3.hits, 2);
}

#[tokio::test]
async fn unsealed_minute_in_feed_is_held_until_sealed_minute_advances() {
    let site = LiveSite::start("20261106100115", &[]).await;
    site.fill_screener_store().await;
    site.load_symbols();
    let day = KstDate::new(2026, 11, 6).unwrap();
    let date = day.yyyymmdd();
    let t0 = friday(10, 1, 15);
    site.write_krx_snapshot(t0, t0, 10_500).await;

    let samsung = StockCode::parse("005930").unwrap();
    let hynix = StockCode::parse("000660").unwrap();
    let bar_1m = |symbol: &str, minute: u16, close: f64| MinuteBar {
        symbol: symbol.to_owned(),
        instrument: MinuteInstrument::Stock,
        venue: Some(MinuteVenue::Krx),
        minute,
        open: close - 500.0,
        high: close + 100.0,
        low: close - 600.0,
        close,
        volume: 100,
        value: (close as i64) * 100,
        trades: 1,
        first_sec: u32::from(minute) * 60,
        last_sec: u32::from(minute) * 60 + 50,
    };
    let mut s_bars = BTreeMap::new();
    s_bars.insert(600, bar_1m("005930", 600, 10_500.0));
    let mut h_bars = BTreeMap::new();
    h_bars.insert(600, bar_1m("000660", 600, 10_500.0));
    site.state.shared_data.minutes.publish_krx_bars(day, [(samsung, s_bars), (hynix, h_bars)]);

    let mut qwriter = server::shared_data::LiveQuoteCellWriter::open(&site.shared, &date, "k1", t0).unwrap();
    qwriter
        .append_cell(
            "005930",
            600,
            600 * 60 + 50,
            server::shared_data::QuoteCell {
                ask_price_won: 10_500,
                ask_qty: 20_000,
                bid_price_won: 9_800,
                bid_qty: 20_000,
                tot_ask: 30_000,
                tot_bid: 90_000,
            },
        )
        .unwrap();
    qwriter
        .write_current(
            &server::shared_data::CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(599) },
            t0,
        )
        .unwrap();
    site.state.shared_data.poll_once(&site.shared).await;

    let alice = site.login("alice").await;
    let quote_wall = json!({
        "id": "QWALL-SEAL",
        "name": "호가벽 봉인 확인",
        "markets": [],
        "exclude": [],
        "minuteBars": "confirmed",
        "conditions": [{
            "kind": "quote_wall",
            "period": "1m",
            "recentBars": 1,
            "side": "ask",
            "basis": "same",
            "test": "fresh_reach",
            "minWallWon": 100_000_000
        }]
    });

    let before = site.post_live(&alice, &quote_wall, None).await;
    assert_eq!(before.status, 200, "{}", before.text());
    let before_body = before.json();
    assert_eq!(before_body["result"]["rows"].as_array().unwrap().len(), 0);
    assert_eq!(before_body["nextCheckAt"], json!(t0 + 2));
    let token_before = before_body["token"].as_str().unwrap().to_owned();

    qwriter
        .append_cell(
            "000660",
            600,
            600 * 60 + 55,
            server::shared_data::QuoteCell {
                ask_price_won: 10_500,
                ask_qty: 25_000,
                bid_price_won: 9_800,
                bid_qty: 20_000,
                tot_ask: 35_000,
                tot_bid: 80_000,
            },
        )
        .unwrap();
    qwriter
        .write_current(
            &server::shared_data::CurrentQuoteCells { cells: BTreeMap::new(), sealed_minute: Some(600) },
            t0 + 2,
        )
        .unwrap();
    site.state.shared_data.poll_once(&site.shared).await;

    let after = site.post_live(&alice, &quote_wall, Some(&token_before)).await;
    assert_eq!(after.status, 200, "{}", after.text());
    let after_body = after.json();
    let mut symbols: Vec<&str> = after_body["result"]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["symbol"].as_str().unwrap())
        .collect();
    symbols.sort_unstable();
    assert_eq!(symbols, vec!["000660", "005930"]);
}
