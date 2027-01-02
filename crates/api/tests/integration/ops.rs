use crate::common;

use api::clock::ManualClock;
use api::ops::{OPS_CONCURRENCY, OpsSlots, within_slots};
use api::settings::Settings;
use api::store::Store;
use axum::Router;
use axum::middleware::from_fn_with_state;
use axum::routing::get;
use common::{Browser, Device, Harness, START_SECS};
use contract::audit::{AuditEvent, AuditPage};
use contract::heatmap_catalog::{CatalogTheme, HeatmapCatalogPublish};
use contract::ops::{OpsAccounts, OpsAssist, OpsAssistUsage, OpsBacktestQueue, OpsBoard, OpsBoardKind, OpsCell, OpsFeedLatency, OpsHubHealth, OpsHubStatus, OpsScreenerCopy, OpsSourcePhase, OpsStatus, OpsSurface, OpsTapStatus, OpsUpstream, OpsConnectionUse, Role};
use contract::session::SessionView;
use contract::ticket::{AccountId, TicketSigner};
use contract::SymbolCode;
use domain::{KstDate, KstTime, TimeOfDay};
use futures_util::future::BoxFuture;
use reqwest::Method;
use serde_json::json;
use server::script_assist::provider::{Provider, ProviderFailure, Reply};
use server::shared_reads::{CollectorCoverage, CollectorDisk, CollectorStatusPage, DaemonJudgment};
use shared_data::{Broker, DataKind, Header, ListedRow, LivePricesBody, SourceKey, SymbolsBody, data_path, live_price_path, write_snapshot_at};
use shared_reads::{QuerySettings, Reads, ReadsConfig};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{Semaphore, mpsc};

const WHOAMI: &str = "/v1/ops/whoami";
const MINUTE_MS: i64 = 60_000;

struct Staff {
    harness: Harness,
    base: String,
    operator: Browser,
    editor: Browser,
    plain: Browser,
    operator_account: AccountId,
}

async fn account_of(harness: &Harness, browser: &mut Browser) -> AccountId {
    session_of(browser, &harness.base).await.account
}

async fn session_of(browser: &mut Browser, base: &str) -> SessionView {
    browser.get(&format!("{base}/v1/session")).await.json().await.unwrap()
}

async fn staff() -> Staff {
    let harness = Harness::start().await;
    let mut operator = harness.login("google", "operator").await;
    let mut editor = harness.login("google", "editor").await;
    let plain = harness.login("naver", "plain").await;
    let operator_account = account_of(&harness, &mut operator).await;
    let editor_account = account_of(&harness, &mut editor).await;
    let base = harness
        .second_instance_with(|config| {
            config.operator.accounts.insert(operator_account);
            config.catalog_editors.insert(editor_account);
        })
        .await;
    Staff { operator: operator.on(base.clone()), editor: editor.on(base.clone()), plain: plain.on(base.clone()), operator_account, base, harness }
}

async fn answer(browser: &mut Browser, method: Method, path: &str) -> (u16, String, String) {
    let response = browser.send(method, path, "{}").await;
    let status = response.status().as_u16();
    let content_type = response.headers().get("content-type").and_then(|value| value.to_str().ok()).unwrap_or_default().to_owned();
    (status, content_type, response.text().await.unwrap())
}

#[tokio::test]
async fn the_gate_asks_for_a_session_then_hides_ops_paths_from_everyone_but_operators() {
    let mut staff = staff().await;
    let mut anonymous = staff.harness.browser().on(staff.base.clone());
    assert_eq!(answer(&mut anonymous, Method::GET, WHOAMI).await.0, 401);

    let missing = answer(&mut staff.plain, Method::GET, "/v1/ops/nothing-here").await;
    assert_eq!(missing.0, 404);
    assert_eq!(answer(&mut staff.plain, Method::GET, WHOAMI).await, missing);
    assert_eq!(answer(&mut staff.editor, Method::GET, WHOAMI).await, missing);

    let operator = answer(&mut staff.operator, Method::GET, WHOAMI).await;
    assert_eq!(operator.0, 200);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&operator.2).unwrap(), json!({ "roles": ["operator", "catalog_editor"] }));
}

#[tokio::test]
async fn ops_routes_take_only_reads_and_do_not_reveal_themselves_through_other_methods() {
    let mut staff = staff().await;
    let mut anonymous = staff.harness.browser().on(staff.base.clone());
    for method in [Method::POST, Method::PUT, Method::DELETE, Method::PATCH] {
        assert_eq!(answer(&mut staff.operator, method.clone(), WHOAMI).await.0, 405, "{method}");
        assert_eq!(answer(&mut staff.plain, method.clone(), WHOAMI).await.0, 404, "{method}");
        assert_eq!(answer(&mut anonymous, method.clone(), WHOAMI).await.0, 401, "{method}");
    }
}

#[tokio::test]
async fn an_operator_can_publish_the_catalog_while_an_editor_cannot_open_ops() {
    let mut staff = staff().await;
    let device = Device::new();
    assert_eq!(staff.operator.post("/v1/device-key", &device.binding(staff.harness.now_ms())).await.status(), 200);
    let theme = CatalogTheme { id: "t-1".to_owned(), name: "반도체".to_owned(), symbols: vec![SymbolCode::parse("005930").unwrap()] };
    let body = serde_json::to_string(&HeatmapCatalogPublish { base_version: 0, themes: vec![theme], note: None, reasons: Vec::new() }).unwrap();
    assert_eq!(staff.operator.send(Method::PUT, "/v1/heatmap/catalog", &body).await.status(), 200);
    assert_eq!(staff.plain.send(Method::PUT, "/v1/heatmap/catalog", &body).await.status(), 403);
    assert_eq!(answer(&mut staff.editor, Method::GET, WHOAMI).await.0, 404);
}

#[tokio::test]
async fn the_session_view_lists_roles_and_keeps_the_editor_flag() {
    let mut staff = staff().await;
    let operator = session_of(&mut staff.operator, &staff.base).await;
    assert_eq!((operator.roles, operator.catalog_editor), (vec![Role::Operator, Role::CatalogEditor], true));
    let editor = session_of(&mut staff.editor, &staff.base).await;
    assert_eq!((editor.roles, editor.catalog_editor), (vec![Role::CatalogEditor], true));
    let plain = session_of(&mut staff.plain, &staff.base).await;
    assert_eq!((plain.roles, plain.catalog_editor), (Vec::new(), false));
}

async fn ops_views(browser: &mut Browser) -> Vec<(i64, OpsSurface)> {
    let url = format!("{}/v1/audit", browser.base);
    let page: AuditPage = browser.get(&url).await.json().await.unwrap();
    page.records
        .iter()
        .filter_map(|record| {
            let entry = record.entry().unwrap();
            match entry.event {
                AuditEvent::OpsViewed { surface } => Some((entry.at_ms, surface)),
                _ => None,
            }
        })
        .collect()
}

async fn settled_views(store: &Store, browser: &mut Browser) -> Vec<(i64, OpsSurface)> {
    let mut pending = store.watch_pending_view_audits();
    let settled = pending.wait_for(|pending| *pending == 0);
    tokio::time::timeout(Duration::from_secs(30), settled).await.expect("운영 조회 감사가 끝나지 않았다").unwrap();
    ops_views(browser).await
}

#[tokio::test]
async fn a_view_is_audited_once_an_hour_for_each_session() {
    let mut staff = staff().await;
    let mut other_session = staff.harness.login("google", "operator").await;
    assert_eq!(account_of(&staff.harness, &mut other_session).await, staff.operator_account);
    let mut other_session = other_session.on(staff.base.clone());
    let first_at = staff.harness.now_ms();
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    assert_eq!(settled_views(&staff.harness.store, &mut staff.operator).await, vec![(first_at, OpsSurface::Status)]);

    staff.harness.clock.advance_ms(59 * MINUTE_MS);
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    assert_eq!(settled_views(&staff.harness.store, &mut staff.operator).await, vec![(first_at, OpsSurface::Status)]);

    staff.harness.clock.advance_ms(2 * MINUTE_MS);
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    let later = first_at + 61 * MINUTE_MS;
    assert_eq!(settled_views(&staff.harness.store, &mut staff.operator).await, vec![(first_at, OpsSurface::Status), (later, OpsSurface::Status)]);

    assert_eq!(answer(&mut other_session, Method::GET, WHOAMI).await.0, 200);
    assert_eq!(settled_views(&staff.harness.store, &mut staff.operator).await.len(), 3);
}

#[tokio::test]
async fn ops_reads_have_their_own_account_limit() {
    let mut staff = staff().await;
    for _ in 0..api::read_limit::OPS_READ_BURST {
        assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    }
    let refused = answer(&mut staff.operator, Method::GET, WHOAMI).await;
    assert_eq!(refused.0, 429);
    let body: serde_json::Value = serde_json::from_str(&refused.2).unwrap();
    assert_eq!(body["code"], json!("rate_limited"));
    assert!(body["retryAt"].as_i64().unwrap() > START_SECS);
    staff.harness.clock.advance_ms(500);
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
}

#[tokio::test]
async fn disallowed_methods_do_not_consume_ops_read_burst_tokens() {
    let mut staff = staff().await;
    for _ in 0..(api::read_limit::OPS_READ_BURST + 5) {
        assert_eq!(answer(&mut staff.operator, Method::POST, WHOAMI).await.0, 405);
    }
    for _ in 0..api::read_limit::OPS_READ_BURST {
        assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 200);
    }
    assert_eq!(answer(&mut staff.operator, Method::GET, WHOAMI).await.0, 429);
}

#[tokio::test]
async fn a_request_past_the_concurrency_limit_is_refused_at_once() {
    let (entered, mut arrivals) = mpsc::unbounded_channel();
    let release = Arc::new(Semaphore::new(0));
    let handler_release = release.clone();
    let slow = move || {
        let entered = entered.clone();
        let release = handler_release.clone();
        async move {
            entered.send(()).unwrap();
            release.acquire().await.unwrap().forget();
            "done"
        }
    };
    let slots = OpsSlots::new(Arc::new(ManualClock::new(START_SECS * 1000)));
    let app = Router::new().route("/slow", get(slow)).layer(from_fn_with_state(slots, within_slots));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/slow", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let held: Vec<_> = (0..OPS_CONCURRENCY).map(|_| tokio::spawn(reqwest::get(url.clone()))).collect();
    for _ in 0..OPS_CONCURRENCY {
        arrivals.recv().await.unwrap();
    }
    let refused = tokio::time::timeout(Duration::from_secs(5), reqwest::get(url.clone())).await.unwrap().unwrap();
    assert_eq!(refused.status(), 503);
    assert_eq!(refused.headers()["retry-after"], "1");
    let body: serde_json::Value = refused.json().await.unwrap();
    assert_eq!(body["code"], json!("rate_limited"));
    assert_eq!(body["retryAt"], json!(START_SECS + 1));

    release.add_permits(OPS_CONCURRENCY);
    for request in held {
        assert_eq!(request.await.unwrap().unwrap().status(), 200);
    }
    release.add_permits(1);
    assert_eq!(reqwest::get(url).await.unwrap().status(), 200);
}

#[test]
fn a_broken_operator_list_refuses_to_start() {
    let values = |operators: &str| -> HashMap<String, String> {
        [
            ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example"),
            ("TIKK_API_DB_PATH", "/var/lib/tikk-api/api.db"),
            ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
            ("TIKK_API_GOOGLE_CLIENT_ID", "client"),
            ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret"),
            ("TIKK_API_OPERATORS", operators),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect()
    };
    let account = AccountId::from_bytes([3; 16]);
    let settings = Settings::from_values(&values(&account.to_base64url())).unwrap();
    assert!(settings.config.operator.accounts.contains(&account));
    assert!(Settings::from_values(&values("")).unwrap().config.operator.accounts.is_empty());
    for broken in ["not-an-account".to_owned(), format!("{},", account.to_base64url())] {
        let refusal = Settings::from_values(&values(&broken)).err().expect("기동을 거절해야 한다").to_string();
        assert!(refusal.starts_with("TIKK_API_OPERATORS의 계정 ID 형식이 맞지 않습니다"), "{refusal}");
    }
}

const STATUS: &str = "/v1/ops/status";
const DAY: &str = "20260720";

const HUB: OpsHubStatus = OpsHubStatus {
    connections: 3,
    batches: 10,
    frames_sent: 42,
    frames_dropped: 1,
    tap: OpsTapStatus { plan_loaded: true, collected_symbols: 7, interrupted_streams: 0 },
    whale_source: true,
    received_to_queued: OpsFeedLatency { within_10_ms: 40, within_50_ms: 1, within_200_ms: 1, within_1000_ms: 0, slower: 0 },
    queued_to_written: OpsFeedLatency { within_10_ms: 42, within_50_ms: 0, within_200_ms: 0, within_1000_ms: 0, slower: 0 },
};

const CONNECTIONS: OpsConnectionUse = OpsConnectionUse { connections: 9, limit: 300, rejected: 7 };
const VISITORS: OpsConnectionUse = OpsConnectionUse { connections: 4, limit: 150, rejected: 2 };

struct FakeHub {
    url: String,
    calls: Arc<AtomicUsize>,
}

async fn fake_hub(delay: Duration, gate: Option<Arc<Semaphore>>) -> FakeHub {
    let calls = Arc::new(AtomicUsize::new(0));
    let counted = calls.clone();
    let health = move || {
        let calls = counted.clone();
        let gate = gate.clone();
        async move {
            calls.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(delay).await;
            if let Some(gate) = gate {
                gate.acquire().await.unwrap().forget();
            }
            axum::Json(OpsHubHealth {
                hub: 1,
                connections: Some(CONNECTIONS.connections),
                max_connections: Some(CONNECTIONS.limit),
                rejected_connections: Some(CONNECTIONS.rejected - VISITORS.rejected),
                visitor_connections: Some(VISITORS.connections),
                max_visitor_connections: Some(VISITORS.limit),
                rejected_visitor_connections: Some(VISITORS.rejected),
                max_visitor_symbols: None,
                max_visitor_connections_per_address: None,
                max_connections_per_account: None,
                stats: HUB,
            })
        }
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().route("/internal/v1/health", get(health));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    FakeHub { url, calls }
}

struct SilentProvider;

impl Provider for SilentProvider {
    fn ask<'a>(&'a self, _body: &'a serde_json::Value) -> BoxFuture<'a, Result<Reply, ProviderFailure>> {
        Box::pin(std::future::pending())
    }
}

struct Front {
    harness: Harness,
    base: String,
    operator: Browser,
    plain: Browser,
}

async fn front(hub: &FakeHub, reads: Option<Arc<Reads>>, provider: Option<Arc<dyn Provider>>) -> Front {
    let url = api::config::parse_feed_internal_url(&hub.url).unwrap();
    front_with(reads, provider, move |operator| operator.feed_internal_url = Some(url)).await
}

async fn front_with(reads: Option<Arc<Reads>>, provider: Option<Arc<dyn Provider>>, configure: impl FnOnce(&mut api::config::OperatorConfig)) -> Front {
    let harness = Harness::start().await;
    let mut operator = harness.login("google", "operator").await;
    let plain = harness.login("naver", "plain").await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut config = harness.config.clone();
    config.public_url = api::config::PublicUrl::parse(&base).unwrap();
    config.operator.accounts.insert(account_of(&harness, &mut operator).await);
    config.operator.traffic_poll_interval = Duration::from_secs(3600);
    configure(&mut config.operator);
    let assist = match provider {
        Some(provider) => api::script_assist::Assist::with_provider(Default::default(), Some(provider), harness.clock.clone()),
        None => api::script_assist::Assist::disabled(),
    };
    let extras = api::Extras { reads, shutdown: tokio::sync::watch::channel(false).1, assist, connector: None, mail: None };
    let app = api::router_with_assist(config, harness.store.clone(), TicketSigner::from_seed(&common::TICKET_SEED).unwrap(), harness.clock.clone(), extras);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Front { operator: operator.on(base.clone()), plain: plain.on(base.clone()), base, harness }
}

async fn status_of(browser: &mut Browser) -> OpsStatus {
    let (status, _, body) = answer(browser, Method::GET, STATUS).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

fn idle_status(hub: OpsCell<OpsHubStatus>, generated_at: i64) -> OpsStatus {
    let rejections = ["source", "shared", "pattern_search", "backtest", "backtest_sweep", "client_ip"].map(|class| serde_json::from_value(json!({ "class": class, "count": 0 })).unwrap());
    OpsStatus {
        accounts: OpsAccounts { count: OpsCell::Known(2), limit: 100 },
        reads: contract::ops::OpsReads { rejections: rejections.to_vec(), query_lanes: OpsCell::Unknown, backtest: OpsCell::Unknown },
        shared_data: OpsCell::Unknown,
        screener_copy: OpsCell::Known(OpsScreenerCopy { enabled: false, generation: None, modified_at: None }),
        upstream: OpsCell::Unknown,
        connections: match hub {
            OpsCell::Known(_) => OpsCell::Known(CONNECTIONS),
            OpsCell::Unknown => OpsCell::Unknown,
        },
        visitors: match hub {
            OpsCell::Known(_) => OpsCell::Known(VISITORS),
            OpsCell::Unknown => OpsCell::Unknown,
        },
        assist: OpsAssist { enabled: false, daily_budget_micros: OpsCell::Known(10_000_000), today: OpsCell::Known(OpsAssistUsage { calls: 0, cost_micros: 0, held_micros: 0 }), month: OpsCell::Known(OpsAssistUsage { calls: 0, cost_micros: 0, held_micros: 0 }) },
        story_use: OpsCell::Unknown,
        hub,
        generated_at,
    }
}

#[tokio::test]
async fn status_gathers_what_the_api_holds_and_shows_switched_off_parts_as_off() {
    let hub = fake_hub(Duration::ZERO, None).await;
    let mut front = front(&hub, None, None).await;
    let mut anonymous = front.harness.browser().on(front.base.clone());
    assert_eq!(answer(&mut anonymous, Method::GET, STATUS).await.0, 401);
    assert_eq!(answer(&mut front.plain, Method::GET, STATUS).await.0, 404);
    assert_eq!(hub.calls.load(Ordering::SeqCst), 0);
    assert_eq!(status_of(&mut front.operator).await, idle_status(OpsCell::Known(HUB), START_SECS));
}

#[tokio::test]
async fn status_shows_a_connection_cell_only_when_the_hub_reports_all_its_numbers() {
    let stats = serde_json::to_value(HUB).unwrap();
    let total = |rejected| OpsCell::Known(OpsConnectionUse { connections: 9, limit: 300, rejected });
    let visitors = OpsCell::Known(OpsConnectionUse { connections: 7, limit: 150, rejected: 2 });
    for (extra, expected_total, expected_visitors) in [
        (json!({ "connections": 9, "maxConnections": 300, "rejectedConnections": 5, "visitorConnections": 7, "maxVisitorConnections": 150, "rejectedVisitorConnections": 2 }), total(7), visitors.clone()),
        (json!({ "connections": 9, "maxConnections": 300, "rejectedConnections": 5 }), OpsCell::Unknown, OpsCell::Unknown),
        (json!({ "visitorConnections": 7, "maxVisitorConnections": 150, "rejectedVisitorConnections": 2 }), OpsCell::Unknown, visitors.clone()),
        (json!({ "maxConnections": 300, "rejectedConnections": 5, "maxVisitorConnections": 150, "rejectedVisitorConnections": 2 }), OpsCell::Unknown, OpsCell::Unknown),
        (json!({ "connections": 9, "maxConnections": 300, "visitorConnections": 7, "maxVisitorConnections": 150, "rejectedVisitorConnections": 2 }), OpsCell::Unknown, visitors.clone()),
        (json!({}), OpsCell::Unknown, OpsCell::Unknown),
    ] {
        let mut body = json!({ "hub": 1, "stats": stats });
        body.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();
        let health = move || {
            counted.fetch_add(1, Ordering::SeqCst);
            std::future::ready(axum::Json(body.clone()))
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/internal/v1/health", get(health));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut front = front(&FakeHub { url, calls: calls.clone() }, None, None).await;
        let status = status_of(&mut front.operator).await;
        assert_eq!((status.hub, status.connections, status.visitors), (OpsCell::Known(HUB), expected_total, expected_visitors), "{extra}");
        assert_eq!(calls.load(Ordering::SeqCst), 1, "{extra}");
    }
}

#[tokio::test]
async fn status_shows_the_stored_account_cap_over_the_configured_one() {
    let hub = fake_hub(Duration::ZERO, None).await;
    let mut front = front(&hub, None, None).await;
    front.harness.store.set_signup_settings(api::store::SignupSettings { gate: api::store::SignupGate::Open, max_accounts: Some(42) }, START_SECS).await.unwrap();
    assert_eq!(status_of(&mut front.operator).await.accounts, OpsAccounts { count: OpsCell::Known(2), limit: 42 });
}

#[tokio::test]
async fn a_new_account_cap_shows_in_the_status_that_is_being_reused() {
    let hub = fake_hub(Duration::ZERO, None).await;
    let mut front = front(&hub, None, None).await;
    let first = status_of(&mut front.operator).await;
    front.harness.store.set_signup_settings(api::store::SignupSettings { gate: api::store::SignupGate::Open, max_accounts: Some(42) }, START_SECS).await.unwrap();
    let second = status_of(&mut front.operator).await;
    assert_eq!((second.accounts.limit, second.generated_at), (42, first.generated_at));
    assert_eq!(hub.calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn status_is_reused_for_five_seconds_without_asking_the_hub_again() {
    let hub = fake_hub(Duration::ZERO, None).await;
    let mut front = front(&hub, None, None).await;
    let first = status_of(&mut front.operator).await;
    front.harness.clock.advance_ms(4_000);
    assert_eq!(status_of(&mut front.operator).await, first);
    assert_eq!(hub.calls.load(Ordering::SeqCst), 1);
    front.harness.clock.advance_ms(2_000);
    assert_eq!(status_of(&mut front.operator).await.generated_at, START_SECS + 6);
    assert_eq!(hub.calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn a_hub_that_does_not_answer_in_time_leaves_only_its_own_cell_unknown() {
    assert_eq!(api::config::DEFAULT_OPS_HUB_TIMEOUT, Duration::from_secs(2));
    let hub = fake_hub(Duration::from_millis(300), None).await;
    let url = api::config::parse_feed_internal_url(&hub.url).unwrap();
    let mut front = front_with(None, None, move |operator| {
        operator.feed_internal_url = Some(url);
        operator.hub_timeout = Duration::from_millis(100);
    })
    .await;
    let status = tokio::time::timeout(Duration::from_millis(900), status_of(&mut front.operator)).await.expect("시간 초과 뒤에는 답해야 한다");
    assert_eq!(status, idle_status(OpsCell::Unknown, START_SECS));
}

#[tokio::test]
async fn the_real_status_route_refuses_a_third_concurrent_view() {
    let gate = Arc::new(Semaphore::new(0));
    let hub = fake_hub(Duration::ZERO, Some(gate.clone())).await;
    let front = front(&hub, None, None).await;
    let mut views = tokio::task::JoinSet::new();
    for _ in 0..=OPS_CONCURRENCY {
        let mut operator = front.operator.on(front.base.clone());
        views.spawn(async move { answer(&mut operator, Method::GET, STATUS).await.0 });
    }
    assert_eq!(views.join_next().await.unwrap().unwrap(), 503);
    gate.add_permits(1);
    assert_eq!(views.join_all().await, vec![200; OPS_CONCURRENCY]);
    assert_eq!(hub.calls.load(Ordering::SeqCst), 1);
}

async fn fake_query_pool(socket: &std::path::Path) {
    let listener = tokio::net::UnixListener::bind(socket).unwrap();
    let app = Router::new().fallback(|| async { ([("x-tikk-source-health", "kiwoom=outage")], axum::Json(json!([]))) });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
}

#[tokio::test]
async fn status_reports_reads_boards_upstream_and_assist_without_broker_names() {
    let shared = tempfile::Builder::new().prefix("api-ops").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let sockets = tempfile::Builder::new().prefix("ops").tempdir_in("/tmp").unwrap();
    let socket = sockets.path().join("q.sock");
    fake_query_pool(&socket).await;
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let header = Header::new(DataKind::Symbols, day, 1_700_000_000, 1_700_000_000, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    let row = ListedRow { code: "005930".into(), name: "삼성전자".into(), market_code: "0".into(), company_class_name: String::new(), nxt_enable: "Y".into(), reg_day: "19750611".into(), audit_info: "정상".into(), state: String::new(), list_count: "1000".into() };
    write_snapshot_at(data_path(shared.path(), DataKind::Symbols, DAY, "json"), header, SymbolsBody { rows: vec![row] }).unwrap();
    let query = QuerySettings { socket, per_second: api::settings::DEFAULT_QUERY_PER_SECOND, burst: api::settings::DEFAULT_QUERY_BURST };
    let config = ReadsConfig { shared_dir: shared.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: Some(query), latest_reuse: Duration::ZERO };
    let now = KstTime::from_kst_civil(day, TimeOfDay::hms(10, 0, 0).unwrap());
    let reads = Reads::new(&config, market_time::Clock::frozen(now)).unwrap();
    reads.refresh(shared.path()).await;
    let hub = fake_hub(Duration::ZERO, None).await;
    let mut front = front(&hub, Some(reads), Some(Arc::new(SilentProvider))).await;

    let quotes = format!("{}/api/quotes?symbols=005930", front.base);
    for _ in 0..api::read_limit::OPERATOR_READ_BURST {
        assert_eq!(front.plain.get(&quotes).await.status(), 200);
    }
    assert_eq!(front.plain.get(&quotes).await.status(), 429);

    let body = answer(&mut front.operator, Method::GET, STATUS).await.2;
    let status: OpsStatus = serde_json::from_str(&body).unwrap();
    assert_eq!(status.reads.rejections.iter().map(|row| row.count).collect::<Vec<_>>(), [1, 0, 0, 0, 0, 0]);
    assert_eq!(status.reads.backtest, OpsCell::Known(OpsBacktestQueue { running: 0, waiting: 0 }));
    assert_eq!(status.upstream, OpsCell::Known(OpsUpstream { phase: OpsSourcePhase::Outage, observed_at: now.unix() }));
    let unused = OpsCell::Known(OpsAssistUsage { calls: 0, cost_micros: 0, held_micros: 0 });
    assert_eq!(status.assist, OpsAssist { enabled: true, daily_budget_micros: OpsCell::Known(10_000_000), today: unused.clone(), month: unused });
    let OpsCell::Known(boards) = status.shared_data else { panic!("{body}") };
    assert_eq!(boards.len(), 10);
    assert_eq!(boards[0], OpsBoard { kind: OpsBoardKind::Symbols, as_of: Some(1_700_000_000), trading_secs_since: None });
    assert!(boards[1..].iter().all(|board| board.as_of.is_none()));

    let shown = body.to_lowercase();
    for word in ["kiwoom", "키움", "kis", "한투", "한국투자", "koreainvestment"] {
        assert!(!shown.contains(word), "{word}: {body}");
    }
    assert!(!shown.contains(&shared.path().to_string_lossy().to_lowercase()), "{body}");
}

#[tokio::test]
async fn status_tells_a_live_price_stopped_during_trading_from_one_resting_after_the_close() {
    let shared = tempfile::Builder::new().prefix("api-ops").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let day = KstDate::parse_yyyymmdd(DAY).unwrap();
    let at = |hour, minute, second| KstTime::from_kst_civil(day, TimeOfDay::hms(hour, minute, second).unwrap());
    let write = |key: &str, written_at: KstTime| {
        let header = Header::new(DataKind::LivePrice, day, written_at.unix(), written_at.unix(), vec![SourceKey { key_name: key.into(), broker: Broker::Kiwoom }]);
        write_snapshot_at(live_price_path(shared.path(), DAY, key), header, LivePricesBody { stocks: Vec::new() }).unwrap();
    };
    write("collect-01", at(9, 30, 0));
    write("collect-02", at(10, 0, 0));
    let config = ReadsConfig { shared_dir: shared.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: None, snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let clock = market_time::Clock::frozen(at(10, 0, 2));
    let reads = Reads::new(&config, clock.clone()).unwrap();
    reads.refresh(shared.path()).await;
    let hub = fake_hub(Duration::ZERO, None).await;
    let mut front = front(&hub, Some(reads.clone()), None).await;

    let written_at_ten = |trading_secs| OpsBoard { kind: OpsBoardKind::LivePrice, as_of: Some(at(10, 0, 0).unix()), trading_secs_since: Some(trading_secs) };
    assert_eq!(live_price_of(&mut front).await, written_at_ten(2));
    clock.jump(300);
    assert_eq!(live_price_of(&mut front).await, written_at_ten(302), "장중에 멈춤");

    write("collect-03", at(19, 59, 58));
    reads.refresh(shared.path()).await;
    clock.jump(at(23, 0, 0).unix() - clock.now().unix());
    assert_eq!(live_price_of(&mut front).await, OpsBoard { kind: OpsBoardKind::LivePrice, as_of: Some(at(19, 59, 58).unix()), trading_secs_since: Some(2) }, "장이 끝나 쓰지 않음");
}

async fn live_price_of(front: &mut Front) -> OpsBoard {
    front.harness.clock.advance_ms(api::ops::OPS_STATUS_CACHE_MS + 1);
    let OpsCell::Known(boards) = status_of(&mut front.operator).await.shared_data else { panic!("공용 자료") };
    boards.into_iter().find(|board| board.kind == OpsBoardKind::LivePrice).expect("실시간 가격")
}

#[tokio::test]
async fn status_reports_an_opened_screener_copy() {
    let shared = tempfile::Builder::new().prefix("api-ops").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let copy = shared.path().join("screener-copy.duckdb");
    server::shared_reads::ScreenerStore::open(&shared.path().join("operator.duckdb")).unwrap().export_copy(&copy).unwrap();
    let modified = std::fs::metadata(&copy).unwrap().modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let config = ReadsConfig { shared_dir: shared.path().to_owned(), poll: Duration::from_secs(1), financial_db: None, screener_db: Some(copy), snapshot_stale_limit: Duration::from_secs(120), etf: None, hoga_dir: None, archive_dir: None, query: None, latest_reuse: Duration::ZERO };
    let reads = Reads::new(&config, market_time::Clock::system()).unwrap();
    let hub = fake_hub(Duration::ZERO, None).await;
    let mut front = front(&hub, Some(reads), None).await;
    let status = status_of(&mut front.operator).await;
    let OpsCell::Known(copy) = status.screener_copy else { panic!("{status:?}") };
    assert!(copy.enabled && copy.generation.is_some(), "{copy:?}");
    assert_eq!(copy.modified_at, i64::try_from(modified).ok());
}

#[test]
fn the_hub_address_must_be_a_bare_loopback_http_url() {
    assert_eq!(api::config::parse_feed_internal_url("http://127.0.0.1:8792").unwrap().as_str(), "http://127.0.0.1:8792/internal/v1/");
    for refused in ["https://127.0.0.1:8792", "http://10.0.0.5:8792", "http://localhost.example:8792", "http://127.0.0.1:8792/internal", "http://user@127.0.0.1:8792", "127.0.0.1:8792"] {
        assert!(api::config::parse_feed_internal_url(refused).is_err(), "{refused}");
    }
}

const COLLECTOR: [(&str, &str); 3] = [("/v1/ops/collector/status", "status"), ("/v1/ops/collector/coverage", "coverage"), ("/v1/ops/collector/disk", "disk")];

fn reply_of(kind: &str) -> serde_json::Value {
    let path = format!("{}/../collector/tests/fixtures/status/reply-{kind}.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

struct Daemon {
    folder: tempfile::TempDir,
    asked: Arc<std::sync::Mutex<Vec<String>>>,
    serving: tokio::task::JoinHandle<()>,
}

impl Daemon {
    fn start(delay: Duration, gate: Option<Arc<Semaphore>>) -> Daemon {
        let folder = tempfile::Builder::new().prefix("ops").tempdir_in("/tmp").unwrap();
        let listener = tokio::net::UnixListener::bind(folder.path().join("c.sock")).unwrap();
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = asked.clone();
        let serving = tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let (seen, gate) = (seen.clone(), gate.clone());
                tokio::spawn(async move {
                    let mut stream = BufReader::new(stream);
                    let mut request = String::new();
                    stream.read_line(&mut request).await.unwrap();
                    let kind = serde_json::from_str::<serde_json::Value>(&request).unwrap()["type"].as_str().unwrap().to_owned();
                    seen.lock().unwrap().push(kind.clone());
                    tokio::time::sleep(delay).await;
                    if let Some(gate) = gate {
                        gate.acquire().await.unwrap().forget();
                    }
                    let _ = stream.get_mut().write_all(format!("{}\n", reply_of(&kind)).as_bytes()).await;
                });
            }
        });
        Daemon { folder, asked, serving }
    }

    fn socket(&self) -> std::path::PathBuf {
        self.folder.path().join("c.sock")
    }

    fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }

    async fn stop(&mut self) {
        self.serving.abort();
        let _ = (&mut self.serving).await;
        std::fs::remove_file(self.socket()).unwrap();
    }
}

async fn board_front(socket: Option<std::path::PathBuf>) -> Front {
    front_with(None, None, move |operator| operator.collector_socket = socket).await
}

async fn json_of(browser: &mut Browser, path: &str) -> (u16, serde_json::Value) {
    let (status, _, body) = answer(browser, Method::GET, path).await;
    (status, serde_json::from_str(&body).unwrap())
}

fn board_reply(kind: &str) -> serde_json::Value {
    let line = reply_of(kind);
    match kind {
        "status" => serde_json::to_value(CollectorStatusPage {
            judgment: DaemonJudgment::Healthy,
            status: Some(serde_json::from_value(line["status"].clone()).unwrap()),
            sent_at: Some(line["sent_at"].as_str().unwrap().to_owned()),
            received_at: Some(browser_contract::UnixSeconds(START_SECS)),
        }),
        "coverage" => serde_json::to_value(serde_json::from_value::<CollectorCoverage>(line).unwrap()),
        _ => serde_json::to_value(serde_json::from_value::<CollectorDisk>(line).unwrap()),
    }
    .unwrap()
}

#[tokio::test]
async fn the_collector_routes_answer_with_the_board_types_of_the_operator_listener() {
    let daemon = Daemon::start(Duration::ZERO, None);
    let mut front = board_front(Some(daemon.socket())).await;
    for (path, kind) in COLLECTOR {
        assert_eq!(json_of(&mut front.operator, path).await, (200, board_reply(kind)), "{path}");
        assert_eq!(answer(&mut front.plain, Method::GET, path).await.0, 404, "{path}");
        assert_eq!(answer(&mut front.operator, Method::POST, path).await.0, 405, "{path}");
    }
    assert_eq!(daemon.asked(), ["status", "coverage", "disk"]);
    let views = settled_views(&front.harness.store, &mut front.operator).await;
    assert_eq!(views.iter().map(|(_, surface)| *surface).collect::<Vec<_>>(), [OpsSurface::Collector]);
}

#[tokio::test]
async fn without_a_collector_socket_the_board_is_not_prepared() {
    let mut front = board_front(None).await;
    for (path, _) in COLLECTOR {
        let (status, body) = json_of(&mut front.operator, path).await;
        assert_eq!((status, body["code"].as_str()), (404, Some("not_prepared")), "{path}: {body}");
    }
}

#[tokio::test]
async fn a_silent_daemon_is_given_up_after_two_seconds_with_a_time_to_ask_again() {
    assert_eq!(api::config::DEFAULT_OPS_SOCKET_TIMEOUT, Duration::from_secs(2));
    let daemon = Daemon::start(Duration::from_millis(300), None);
    let socket = Some(daemon.socket());
    let mut front = front_with(None, None, move |operator| {
        operator.collector_socket = socket;
        operator.socket_timeout = Duration::from_millis(100);
    })
    .await;
    let (status, body) = tokio::time::timeout(Duration::from_millis(900), json_of(&mut front.operator, COLLECTOR[0].0)).await.expect("시간 초과 뒤에는 답해야 한다");
    assert_eq!((status, body["code"].as_str(), body["retryAt"].as_i64()), (503, Some("collector_unavailable"), Some(START_SECS + 5)), "{body}");
    assert_eq!(json_of(&mut front.operator, COLLECTOR[0].0).await.0, 503);
    assert_eq!(daemon.asked(), ["status"]);
}

#[tokio::test]
async fn board_answers_are_reused_so_the_daemon_is_asked_once_a_period() {
    let daemon = Daemon::start(Duration::ZERO, None);
    let mut front = board_front(Some(daemon.socket())).await;
    for (path, _) in COLLECTOR {
        assert_eq!(json_of(&mut front.operator, path).await.0, 200);
    }
    front.harness.clock.advance_ms(4_000);
    for (path, _) in COLLECTOR {
        assert_eq!(json_of(&mut front.operator, path).await.0, 200);
    }
    assert_eq!(daemon.asked(), ["status", "coverage", "disk"]);
    front.harness.clock.advance_ms(2_000);
    for (path, _) in COLLECTOR {
        assert_eq!(json_of(&mut front.operator, path).await.0, 200);
    }
    assert_eq!(daemon.asked(), ["status", "coverage", "disk", "status"]);
    front.harness.clock.advance_ms(25_000);
    assert_eq!(json_of(&mut front.operator, COLLECTOR[1].0).await.0, 200);
    assert_eq!(daemon.asked().last().map(String::as_str), Some("coverage"));
}

#[tokio::test]
async fn two_overlapping_coverage_reads_ask_the_daemon_once() {
    let gate = Arc::new(Semaphore::new(0));
    let daemon = Daemon::start(Duration::ZERO, Some(gate.clone()));
    let front = board_front(Some(daemon.socket())).await;
    let mut views = tokio::task::JoinSet::new();
    for _ in 0..2 {
        let mut operator = front.operator.on(front.base.clone());
        views.spawn(async move { json_of(&mut operator, COLLECTOR[1].0).await });
    }
    while daemon.asked().is_empty() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    test_features::idle::until_idle_while(|| front.harness.store.is_reading()).await;
    assert_eq!(views.len(), 2);
    assert!(views.try_join_next().is_none(), "둘 다 붙잡힌 답을 기다린다");
    gate.add_permits(2);
    assert_eq!(views.join_all().await, vec![(200, board_reply("coverage")); 2]);
    assert_eq!(daemon.asked(), ["coverage"]);
}

#[tokio::test]
async fn a_stopped_daemon_is_reported_down_with_the_last_status_kept() {
    let mut daemon = Daemon::start(Duration::ZERO, None);
    let mut front = board_front(Some(daemon.socket())).await;
    assert_eq!(json_of(&mut front.operator, COLLECTOR[0].0).await.0, 200);
    daemon.stop().await;
    front.harness.clock.advance_ms(6_000);
    let mut down = board_reply("status");
    down["judgment"] = json!("down");
    assert_eq!(json_of(&mut front.operator, COLLECTOR[0].0).await, (200, down));
    let (status, body) = json_of(&mut front.operator, COLLECTOR[1].0).await;
    assert_eq!((status, body["code"].as_str()), (503, Some("collector_unavailable")), "{body}");
}

#[tokio::test]
async fn collector_status_sanitizes_broker_names_and_filesystem_paths_in_alerts() {
    let folder = tempfile::Builder::new().prefix("ops").tempdir_in("/tmp").unwrap();
    let socket = folder.path().join("c.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let _serving = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { break };
            tokio::spawn(async move {
                let mut stream = BufReader::new(stream);
                let mut request = String::new();
                if stream.read_line(&mut request).await.is_err() {
                    return;
                }
                let mut reply = reply_of("status");
                reply["status"]["alerts"] = json!([
                    {
                        "at": "2026-11-18T09:10:00+09:00",
                        "kind": "stage_failed",
                        "message": "한투 REST 실패 (/home/dev/vally-data/hoga/raw/20261118.bin) · 키움 점검"
                    },
                    {
                        "at": "2026-11-18T09:11:00+09:00",
                        "kind": "plan_note",
                        "message": "kiwoom/kis 토큰 ~/secret/token.json 읽기 실패"
                    },
                    {
                        "at": "2026-11-18T09:12:00+09:00",
                        "kind": "plan_note",
                        "message": "게이트웨이 장애: 8005 · 8050을 받았습니다 [8050:지정단말기] 1904"
                    }
                ]);
                let _ = stream.get_mut().write_all(format!("{reply}\n").as_bytes()).await;
            });
        }
    });

    let mut front = board_front(Some(socket)).await;
    let (status, body) = json_of(&mut front.operator, COLLECTOR[0].0).await;
    assert_eq!(status, 200, "{body}");
    let shown = body.to_string().to_lowercase();
    let terms: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../../../web/src/lib/forbiddenPublicCopy.json")).unwrap();
    for needed in ["8005", "8050", "1904", "장애"] {
        assert!(terms.iter().any(|entry| entry["term"] == needed), "웹 정본에 {needed}가 없음");
    }
    let listed = terms.iter().map(|entry| entry["term"].as_str().unwrap().to_owned());
    for forbidden in listed.chain(["kiwoom", "kis", "/home/dev", "~/secret"].map(str::to_owned)) {
        assert!(!shown.contains(&forbidden), "금지어 '{forbidden}'가 운영 응답에 남음: {body}");
    }
    assert!(shown.contains("(경로 생략)"), "{body}");
}

#[tokio::test]
async fn cancelling_an_in_flight_collector_request_does_not_poison_cache_or_following_callers() {
    let gate = Arc::new(Semaphore::new(0));
    let daemon = Daemon::start(Duration::ZERO, Some(gate.clone()));
    let front = board_front(Some(daemon.socket())).await;

    let mut first = front.operator.on(front.base.clone());
    let first_task = tokio::spawn(async move { json_of(&mut first, COLLECTOR[1].0).await });
    while daemon.asked().is_empty() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    first_task.abort();
    let _ = first_task.await;

    let mut second = front.operator.on(front.base.clone());
    let second_task = tokio::spawn(async move { json_of(&mut second, COLLECTOR[1].0).await });
    gate.add_permits(2);
    assert_eq!(second_task.await.unwrap(), (200, board_reply("coverage")));
    assert_eq!(daemon.asked(), ["coverage"]);
}

#[tokio::test]
async fn status_counts_open_and_cooling_query_lanes_from_the_collector_daemon() {
    let folder = tempfile::Builder::new().prefix("ops").tempdir_in("/tmp").unwrap();
    let socket = folder.path().join("c.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let _serving = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { break };
            tokio::spawn(async move {
                let mut stream = BufReader::new(stream);
                let mut request = String::new();
                if stream.read_line(&mut request).await.is_err() {
                    return;
                }
                let lane = |name: &str, health: serde_json::Value| json!({ "name": name, "health": health, "in_flight": 0 });
                let mut reply = reply_of("status");
                reply["status"]["query_pool"] = json!({ "state": "serving", "restarts": 0, "lanes": [
                    lane("query-01", json!({ "state": "open" })),
                    lane("query-02", json!({ "state": "open" })),
                    lane("query-03", json!({ "state": "cooling", "until": 0 })),
                    lane("query-04", json!({ "state": "halted" })),
                ] });
                let _ = stream.get_mut().write_all(format!("{reply}\n").as_bytes()).await;
            });
        }
    });

    let mut front = board_front(Some(socket)).await;
    assert_eq!(status_of(&mut front.operator).await.reads.query_lanes, OpsCell::Known(contract::ops::OpsQueryLanes { open: 2, cooling: 1 }));
}
