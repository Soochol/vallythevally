use crate::support;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use account_server::fake_idp::{ClientCredentials, FakeIdp};
use account_server::{AccountConfig, AccountOptions, Accounts, GoogleConfig, IdpUrl, NaverConfig, PublicUrl, Secret, SystemClock, open_database};
use axum::Router;
use domain::{KstDate, Market, Symbol, SymbolInfo, SymbolKind};
use serde_json::{Value, json};
use server::app::{Adapters, StreamSource};
use server::clock::kst;
use server::config::Config;
use server::http::AppState;
use server::kiwoom::rest::Access;
use server::shared_data::{DataKind, Header, SnapshotBody, SnapshotRow, write_snapshot};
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
        state.rest.set_access(Access::Open);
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
