use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use account_server::SystemClock;
use account_server::fake_idp::{ClientCredentials, FakeIdp};
use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use axum::middleware::from_fn_with_state;
use axum::routing::get;
use futures::{SinkExt, StreamExt};
use server::app::{Adapters, ApplicationInputs, StartOptions, Started, StreamSource, application, start_with};
use server::clock::Clock;
use server::config::{Config, Secret};
use server::db::AppDb;
use server::http::{AppState, router};
use server::http_log::{HttpLogConfig, observe};
use server::instance::InstanceLock;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::link::LinkState;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use server::market_source::stream::StreamEvent;
use server::screener::store::Store;
use server::symbols::SymbolDirectory;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio_tungstenite::tungstenite::Message;
use tower::ServiceExt;
use tracing_subscriber::Layer;
use tracing_subscriber::layer::SubscriberExt;

use crate::common;
use crate::support;

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    fn text(&self) -> String {
        String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
    }

    fn http_log_warns(&self) -> Vec<String> {
        self.text()
            .lines()
            .filter(|line| line.contains("WARN") && line.contains("server::http_log"))
            .map(str::to_owned)
            .collect()
    }
}

impl Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn capture_http_log() -> (Captured, tracing::subscriber::DefaultGuard) {
    let out = Captured::default();
    let writer = out.clone();
    let subscriber = tracing_subscriber::registry().with(
        tracing_subscriber::fmt::layer()
            .with_writer(move || writer.clone())
            .with_ansi(false)
            .with_filter(tracing_subscriber::EnvFilter::new("server::http_log=warn")),
    );
    let guard = tracing::subscriber::set_default(subscriber);
    (out, guard)
}

struct RouterFixture {
    state: Arc<AppState>,
    _events: tokio::sync::mpsc::Sender<StreamEvent>,
    _dir: tempfile::TempDir,
}

async fn setup_router_fixture() -> RouterFixture {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("vally.db");
    let screener_path = dir.path().join("screener.duckdb");
    support::template_db::seed_vally_db(&db_path);
    support::template_db::seed_screener_duckdb(&screener_path);
    let db = AppDb::open(&db_path).await.unwrap();
    let screener_store = Store::open(&screener_path).unwrap();
    let transport = support::ScriptedTransport::new();
    let clock = Clock::system();
    let rest = KiwoomRest::new(
        transport.transport(),
        KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None),
        clock.clone(),
    );
    let symbols = Arc::new(SymbolDirectory::default());
    let (stream, _desired) = KiwoomStream::detached();
    let (events, receiver) = tokio::sync::mpsc::channel(16);
    let state = application(ApplicationInputs {
        rest,
        clock,
        symbols,
        db,
        screener_store,
        stream: (stream, receiver),
        static_dir: dir.path().to_path_buf(),
        screener_update_on_connect: false,
    });
    RouterFixture { state, _events: events, _dir: dir }
}

#[tokio::test]
async fn router_5xx_logs_warn_with_path_and_without_secrets() {
    let fixture = setup_router_fixture().await;

    let (captured, _guard) = capture_http_log();
    let app = router(fixture.state.clone());
    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/symbols/005930?token=ROUTER_QUERY_SECRET")
                .header(header::AUTHORIZATION, "Bearer ROUTER_AUTH_SECRET")
                .header(header::COOKIE, "vally_session=ROUTER_COOKIE_SECRET")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert!(response.status().is_server_error(), "status: {}", response.status());
    let warns = captured.http_log_warns();
    assert_eq!(warns.len(), 1, "{}", captured.text());
    let line = &warns[0];
    assert!(line.contains("method=GET"), "{line}");
    assert!(line.contains("path=\"/api/symbols/005930\""), "{line}");
    assert!(line.contains("reason=\"5xx\""), "{line}");
    for secret in ["ROUTER_QUERY_SECRET", "ROUTER_AUTH_SECRET", "ROUTER_COOKIE_SECRET", "?token="] {
        assert!(!line.contains(secret), "{secret} leaked in {line}");
    }
}

#[tokio::test]
async fn websocket_connection_over_axum_serve_emits_no_http_log_warn() {
    let fixture = setup_router_fixture().await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let (captured, _guard) = capture_http_log();
    let app = router(fixture.state.clone());
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let url = format!("ws://{addr}/api/ws");
    let (mut socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let initial = tokio::time::timeout(Duration::from_secs(2), socket.next()).await.unwrap();
    assert!(matches!(initial, Some(Ok(Message::Text(_)))), "unexpected initial frame: {initial:?}");
    let _ = socket.send(Message::Close(None)).await;
    drop(socket);
    fixture.state.wait_for_ws_drain(Duration::from_secs(2)).await;
    server.abort();

    assert!(captured.http_log_warns().is_empty(), "{}", captured.text());
}

#[tokio::test]
async fn tcp_disconnect_mid_flight_over_axum_serve_logs_cancelled_warn() {
    let (captured, _guard) = capture_http_log();
    let entered = Arc::new(Notify::new());
    let entered_handler = entered.clone();
    let config = HttpLogConfig::new(Duration::from_millis(30)).unwrap();
    let app = Router::new()
        .route(
            "/api/slow-disconnect",
            get(move || {
                let entered = entered_handler.clone();
                async move {
                    entered.notify_one();
                    std::future::pending::<StatusCode>().await
                }
            }),
        )
        .layer(from_fn_with_state(config, observe));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream
        .write_all(
            b"GET /api/slow-disconnect?token=TCP_QUERY_SECRET HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer TCP_AUTH_SECRET\r\n\r\n",
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(2), entered.notified()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    drop(stream);

    tokio::time::timeout(Duration::from_secs(2), async {
        while captured.http_log_warns().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("cancelled warn must be logged after mid-flight disconnect");
    server.abort();

    let warns = captured.http_log_warns();
    assert_eq!(warns.len(), 1, "{}", captured.text());
    let line = &warns[0];
    assert!(line.contains("method=GET"), "{line}");
    assert!(line.contains("path=\"/api/slow-disconnect\""), "{line}");
    assert!(line.contains("cancelled=true"), "{line}");
    for secret in ["TCP_QUERY_SECRET", "TCP_AUTH_SECRET", "?token="] {
        assert!(!line.contains(secret), "{secret} leaked in {line}");
    }
}

#[tokio::test]
async fn app_start_with_custom_slow_threshold_logs_once_per_request_including_financials() {
    let tmp = tempfile::tempdir().unwrap();
    let lock = tmp.path().join("run/server.lock");
    let dist = tmp.path().join("dist");
    std::fs::create_dir_all(&dist).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html>").unwrap();

    let fake = common::ScriptedTransport::new();
    fake.respond_with("ka10004", 200, support::fixture("ka10004_005930_AL"));
    fake.delay("ka10004", Duration::from_millis(200));
    let overrides = [
        ("VALLY_CLOCK_START", OsStr::new("20261109180000")),
        ("VALLY_KIWOOM_CONNECT", OsStr::new("off")),
        ("VALLY_HTTP_SLOW_MS", OsStr::new("150")),
    ];
    let server = common::Server::spawn_with(&fake, &lock, &dist, &overrides);
    let base = format!("http://{}", server.addr().await);
    let client = reqwest::Client::new();

    let financial_resp = client
        .get(format!("{base}/api/symbols/005930/financial-source?token=FIN_QUERY_SECRET"))
        .header(header::AUTHORIZATION, "Bearer FIN_AUTH_SECRET")
        .send()
        .await
        .unwrap();
    assert_eq!(financial_resp.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);

    assert_eq!(server.connect(false).await, LinkState::Connected);
    let slow_resp = client
        .get(format!("{base}/api/symbols/005930/order-book?venue=krx&token=OB_QUERY_SECRET"))
        .header(header::AUTHORIZATION, "Bearer OB_AUTH_SECRET")
        .send()
        .await
        .unwrap();
    assert_eq!(slow_resp.status(), reqwest::StatusCode::OK);

    let logs = server.stop().await;
    let http_warns: Vec<&str> = logs
        .lines()
        .filter(|line| line.contains("WARN") && line.contains("server::http_log"))
        .collect();

    let financial_warns: Vec<&&str> = http_warns
        .iter()
        .filter(|line| line.contains("/api/symbols/005930/financial-source"))
        .collect();
    assert_eq!(financial_warns.len(), 1, "{logs}");
    assert!(financial_warns[0].contains("method=GET"), "{}", financial_warns[0]);
    assert!(financial_warns[0].contains("status=503"), "{}", financial_warns[0]);
    assert!(financial_warns[0].contains("elapsed_ms="), "{}", financial_warns[0]);

    let slow_warns: Vec<&&str> = http_warns
        .iter()
        .filter(|line| line.contains("/api/symbols/005930/order-book"))
        .collect();
    assert_eq!(slow_warns.len(), 1, "{logs}");
    assert!(slow_warns[0].contains("method=GET"), "{}", slow_warns[0]);
    assert!(slow_warns[0].contains("status=200"), "{}", slow_warns[0]);
    assert!(slow_warns[0].contains("reason=\"slow\""), "{}", slow_warns[0]);

    for line in &http_warns {
        for secret in ["FIN_QUERY_SECRET", "FIN_AUTH_SECRET", "OB_QUERY_SECRET", "OB_AUTH_SECRET"] {
            assert!(!line.contains(secret), "{secret} leaked in {line}");
        }
    }
}

#[tokio::test]
async fn handler_panic_over_axum_serve_logs_panicked_not_cancelled() {
    let (captured, _guard) = capture_http_log();
    let config = HttpLogConfig::new(Duration::from_millis(80)).unwrap();
    async fn panic_fast() -> StatusCode {
        panic!("serve fast panic")
    }
    async fn panic_slow() -> StatusCode {
        tokio::time::sleep(Duration::from_millis(120)).await;
        panic!("serve slow panic")
    }
    let app = Router::new()
        .route("/api/panic-fast", get(panic_fast))
        .route("/api/panic-slow", get(panic_slow))
        .layer(from_fn_with_state(config, observe));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let fast_err = client
        .get(format!("http://{addr}/api/panic-fast?token=SERVE_PANIC_QUERY_SECRET"))
        .header(header::AUTHORIZATION, "Bearer SERVE_PANIC_AUTH_SECRET")
        .send()
        .await;
    assert!(fast_err.is_err());

    let slow_err = client.get(format!("http://{addr}/api/panic-slow")).send().await;
    assert!(slow_err.is_err());

    tokio::time::timeout(Duration::from_secs(2), async {
        while captured.http_log_warns().len() < 2 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("both fast and slow panics must be logged");
    server.abort();

    let warns = captured.http_log_warns();
    assert_eq!(warns.len(), 2, "{}", captured.text());

    let fast_warn = warns.iter().find(|line| line.contains("path=\"/api/panic-fast\"")).unwrap();
    assert!(fast_warn.contains("method=GET"), "{fast_warn}");
    assert!(fast_warn.contains("panicked=true"), "{fast_warn}");
    assert!(!fast_warn.contains("cancelled=true"), "{fast_warn}");
    for secret in ["SERVE_PANIC_QUERY_SECRET", "SERVE_PANIC_AUTH_SECRET", "?token="] {
        assert!(!fast_warn.contains(secret), "{secret} leaked in {fast_warn}");
    }

    let slow_warn = warns.iter().find(|line| line.contains("path=\"/api/panic-slow\"")).unwrap();
    assert!(slow_warn.contains("method=GET"), "{slow_warn}");
    assert!(slow_warn.contains("panicked=true"), "{slow_warn}");
    assert!(!slow_warn.contains("cancelled=true"), "{slow_warn}");
}

fn set_cookie_pairs(headers: &reqwest::header::HeaderMap) -> Vec<(String, String)> {
    headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|line| line.to_str().ok()?.split(';').next()?.split_once('=').map(|(name, value)| (name.to_owned(), value.to_owned())))
        .collect()
}

#[tokio::test]
async fn public_listener_observes_slow_caught_panic_and_timeout_without_leaking_secrets() {
    let work = tempfile::tempdir().unwrap();
    let dist = work.path().join("dist");
    let shared = work.path().join("shared");
    std::fs::create_dir_all(&dist).unwrap();
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html><title>vally</title>").unwrap();

    let google_secret = "google-secret-http-log-test";
    let naver_secret = "naver-secret-http-log-test";
    let idp = FakeIdp::start(
        ClientCredentials { id: "google-id".into(), secret: google_secret.into() },
        ClientCredentials { id: "naver-id".into(), secret: naver_secret.into() },
        Arc::new(SystemClock),
    )
    .await;

    let opened = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let public_port = opened.local_addr().unwrap().port();
    let public_origin = format!("http://127.0.0.1:{public_port}");
    let show = |p: PathBuf| p.display().to_string();
    let vars: BTreeMap<String, String> = [
        ("VALLY_LOCK_PATH", show(work.path().join("run/server.lock"))),
        ("VALLY_TOKEN_PATH", show(work.path().join("run/token.json"))),
        ("VALLY_KIWOOM_KEY_PATH", show(work.path().join("run/kiwoom-key.json"))),
        ("VALLY_ACCOUNT_STATE_PATH", show(work.path().join("run/account.json"))),
        ("VALLY_DB_PATH", show(work.path().join("data/vally.db"))),
        ("VALLY_SCREENER_DB_PATH", show(work.path().join("data/screener.duckdb"))),
        ("VALLY_STATIC_DIR", show(dist)),
        ("VALLY_COLLECTOR_TELEGRAM", show(work.path().join("data/no-telegram.json"))),
        ("VALLY_BIND", "127.0.0.1:0".to_owned()),
        ("VALLY_LOG", "server=warn".to_owned()),
        ("VALLY_KIWOOM_BASE_URL", "http://127.0.0.1:1".to_owned()),
        ("VALLY_KIWOOM_WS_URL", "ws://127.0.0.1:1".to_owned()),
        ("VALLY_PUBLIC_IP_URL", "http://127.0.0.1:1".to_owned()),
        ("VALLY_SCREENER_UPDATE_ON_START", "off".to_owned()),
        ("VALLY_CLOCK_START", "20261106203000".to_owned()),
        ("VALLY_KIWOOM_APP_KEY", support::APP_KEY.to_owned()),
        ("VALLY_KIWOOM_APP_SECRET", support::APP_SECRET.to_owned()),
        ("VALLY_SHARED_DATA_DIR", show(shared)),
        ("VALLY_PUBLIC_BIND", format!("127.0.0.1:{public_port}")),
        ("VALLY_PUBLIC_ORIGIN", public_origin.clone()),
        ("VALLY_PUBLIC_GOOGLE_CLIENT_ID", "google-id".to_owned()),
        ("VALLY_PUBLIC_GOOGLE_CLIENT_SECRET", google_secret.to_owned()),
        ("VALLY_PUBLIC_GOOGLE_AUTHORIZE_URL", idp.url("/google/authorize")),
        ("VALLY_PUBLIC_GOOGLE_TOKEN_URL", idp.url("/google/token")),
        ("VALLY_PUBLIC_NAVER_CLIENT_ID", "naver-id".to_owned()),
        ("VALLY_PUBLIC_NAVER_CLIENT_SECRET", naver_secret.to_owned()),
        ("VALLY_PUBLIC_NAVER_AUTHORIZE_URL", idp.url("/naver/authorize")),
        ("VALLY_PUBLIC_NAVER_TOKEN_URL", idp.url("/naver/token")),
        ("VALLY_PUBLIC_NAVER_PROFILE_URL", idp.url("/naver/profile")),
        ("VALLY_HTTP_SLOW_MS", "100".to_owned()),
        ("VALLY_PUBLIC_REQUEST_TIMEOUT_SECS", "1".to_owned()),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v))
    .collect();

    let (config, _) = Config::from_values(vars).unwrap();
    support::template_db::seed_vally_db(&config.db_path);
    support::template_db::seed_screener_duckdb(&config.screener_db_path);
    support::template_db::seed_account_db(&work.path().join("data/public-accounts.db"));

    let fake = support::ScriptedTransport::new();
    let lock = InstanceLock::acquire(&config.lock_path).unwrap();
    let (_events, stream_events) = tokio::sync::mpsc::channel(16);
    let adapters = Adapters {
        kiwoom: fake.transport(),
        kis: None,
        kis_feed: None,
        stream: StreamSource::Detached(stream_events),
        kiwoom_spacing: None,
    };
    let options = StartOptions { public_listener: Some(opened), frozen_clock: false };

    let (captured, _guard) = capture_http_log();
    let Started { router: operator_router, listener: operator_listener, public, .. } =
        start_with(&config, &lock, adapters, options).await.unwrap();
    let public = public.expect("public listener must start");

    async fn public_panic() -> StatusCode {
        panic!("public listener test panic")
    }
    let extra: Router<Arc<AppState>> = Router::new()
        .route(
            "/api/test/slow",
            get(|| async {
                tokio::time::sleep(Duration::from_millis(150)).await;
                StatusCode::OK
            }),
        )
        .route("/api/test/panic", get(public_panic))
        .route(
            "/api/test/timeout",
            get(|| async { std::future::pending::<StatusCode>().await }),
        );

    let public_router = public.router_with(extra);
    let public_listener = public.listener;
    let operator_task = tokio::spawn(async move {
        let _ = axum::serve(operator_listener, operator_router).await;
    });
    let public_task = tokio::spawn(async move {
        let _ = axum::serve(
            public_listener,
            public_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await;
    });

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap();

    idp.set_subject("public-http-log-user");
    let login_start = client.get(format!("{public_origin}/v1/session/google/start")).send().await.unwrap();
    assert_eq!(login_start.status(), reqwest::StatusCode::FOUND);
    let mut cookies: BTreeMap<String, String> = set_cookie_pairs(login_start.headers()).into_iter().collect();
    let authorize = login_start.headers()[header::LOCATION].to_str().unwrap().to_owned();
    let idp_resp = client.get(&authorize).send().await.unwrap();
    assert_eq!(idp_resp.status(), reqwest::StatusCode::FOUND);
    let callback = idp_resp.headers()[header::LOCATION].to_str().unwrap().to_owned();
    let cookie_header = cookies.iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>().join("; ");
    let callback_resp = client.get(&callback).header(header::COOKIE, cookie_header).send().await.unwrap();
    assert_eq!(callback_resp.status(), reqwest::StatusCode::FOUND);
    cookies.extend(set_cookie_pairs(callback_resp.headers()));
    let (cookie_name, session_token) = cookies
        .iter()
        .find(|(name, value)| name.ends_with("vally_session") && !value.is_empty())
        .expect("public session cookie");
    let session_cookie = format!("{cookie_name}={session_token}");

    let slow_resp = client
        .get(format!("{public_origin}/api/test/slow?token=PUBLIC_QUERY_SECRET"))
        .header(header::COOKIE, &session_cookie)
        .header(header::AUTHORIZATION, "Bearer PUBLIC_AUTH_SECRET")
        .header(header::UPGRADE, "websocket")
        .send()
        .await
        .unwrap();
    assert_eq!(slow_resp.status(), reqwest::StatusCode::OK);

    let panic_resp = client
        .get(format!("{public_origin}/api/test/panic?token=PUBLIC_QUERY_SECRET"))
        .header(header::COOKIE, &session_cookie)
        .header(header::AUTHORIZATION, "Bearer PUBLIC_AUTH_SECRET")
        .send()
        .await
        .unwrap();
    assert_eq!(panic_resp.status(), reqwest::StatusCode::INTERNAL_SERVER_ERROR);

    let timeout_resp = client
        .get(format!("{public_origin}/api/test/timeout?token=PUBLIC_QUERY_SECRET"))
        .header(header::COOKIE, &session_cookie)
        .header(header::AUTHORIZATION, "Bearer PUBLIC_AUTH_SECRET")
        .send()
        .await
        .unwrap();
    assert_eq!(timeout_resp.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);

    operator_task.abort();
    public_task.abort();

    let warns = captured.http_log_warns();
    assert_eq!(warns.len(), 3, "{}", captured.text());

    let slow_warns: Vec<&String> = warns.iter().filter(|line| line.contains("path=\"/api/test/slow\"")).collect();
    assert_eq!(slow_warns.len(), 1, "{}", captured.text());
    assert!(slow_warns[0].contains("method=GET"), "{}", slow_warns[0]);
    assert!(slow_warns[0].contains("status=200"), "{}", slow_warns[0]);
    assert!(slow_warns[0].contains("reason=\"slow\""), "{}", slow_warns[0]);
    assert!(!slow_warns[0].contains("cancelled=true"), "{}", slow_warns[0]);
    assert!(!slow_warns[0].contains("panicked=true"), "{}", slow_warns[0]);

    let panic_warns: Vec<&String> = warns.iter().filter(|line| line.contains("path=\"/api/test/panic\"")).collect();
    assert_eq!(panic_warns.len(), 1, "{}", captured.text());
    assert!(panic_warns[0].contains("method=GET"), "{}", panic_warns[0]);
    assert!(panic_warns[0].contains("status=500"), "{}", panic_warns[0]);
    assert!(!panic_warns[0].contains("panicked=true"), "{}", panic_warns[0]);
    assert!(!panic_warns[0].contains("cancelled=true"), "{}", panic_warns[0]);

    let timeout_warns: Vec<&String> = warns.iter().filter(|line| line.contains("path=\"/api/test/timeout\"")).collect();
    assert_eq!(timeout_warns.len(), 1, "{}", captured.text());
    assert!(timeout_warns[0].contains("method=GET"), "{}", timeout_warns[0]);
    assert!(timeout_warns[0].contains("status=503"), "{}", timeout_warns[0]);
    assert!(timeout_warns[0].contains("reason=\"slow_5xx\""), "{}", timeout_warns[0]);
    assert!(!timeout_warns[0].contains("cancelled=true"), "{}", timeout_warns[0]);
    assert!(!timeout_warns[0].contains("panicked=true"), "{}", timeout_warns[0]);

    for line in &warns {
        for secret in [session_token.as_str(), "PUBLIC_AUTH_SECRET", "PUBLIC_QUERY_SECRET", "?token="] {
            assert!(!line.contains(secret), "{secret} leaked in {line}");
        }
    }
}
