use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use collector::collect::link::{Events, Incoming};
use collector::protocol::{Command as QueryCommand, KeyName, QueryLane};
use collector::query::{Answer, QueryParts, run_query};
use collector::screener::config::{RunConfig, SOCKET_FILE_NAME};
use collector::screener::run::{DaemonRuntime, run_daemon};
use collector::screener::wire::{Command as ScreenerCommand, Reply};
use domain::{KstDate, KstTime, TimeOfDay};
use futures::future::BoxFuture;
use http_body_util::BodyExt;
use rest_pool::PoolSettings;
use serde_json::{Value, json};
use market_time::Clock;
use broker_io::instance::InstanceLock;
use broker_io::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::screener::status_file::{CopyStatusFile, DaemonRunState, read_status_file};
use shared_data::{DataKind, Header, ListedRow, SnapshotBody, SnapshotRow, SymbolsBody, write_snapshot};
use shared_reads::{Reads, ReadsConfig};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::sync::{mpsc, watch};
use tower::ServiceExt;

use crate::query_events::QueryEvents;

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

struct SyntheticKiwoom {
    calls: Mutex<Vec<String>>,
}

impl SyntheticKiwoom {
    fn new() -> Arc<Self> {
        Arc::new(Self { calls: Mutex::new(Vec::new()) })
    }
}

impl Transport for SyntheticKiwoom {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api_id = request.api_id.as_str().to_owned();
        let body = request.body.expose().clone();
        self.calls.lock().unwrap().push(api_id.clone());
        let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let response = match api_id.as_str() {
            "ka20006" => {
                let code = parsed["inds_cd"].as_str().unwrap_or("001");
                let base = if code == "101" { "82000" } else { "255000" };
                let prev = if code == "101" { "81000" } else { "253000" };
                HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({
                        "return_code": 0,
                        "return_msg": "정상적으로 처리되었습니다",
                        "inds_cd": code,
                        "inds_dt_pole_qry": [
                            {"dt": "20261106", "open_pric": base, "high_pric": base, "low_pric": base, "cur_prc": base, "trde_qty": "1000"},
                            {"dt": "20261105", "open_pric": prev, "high_pric": prev, "low_pric": prev, "cur_prc": prev, "trde_qty": "1000"}
                        ]
                    })
                    .to_string(),
                }
            }
            "ka10081" => {
                let code = parsed["stk_cd"].as_str().unwrap_or("005930");
                HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({
                        "return_code": 0,
                        "return_msg": "정상적으로 처리되었습니다",
                        "stk_cd": code,
                        "stk_dt_pole_chart_qry": [
                            {"dt": "20261106", "open_pric": "+72000", "high_pric": "+73500", "low_pric": "+71500", "cur_prc": "+73000", "trde_qty": "1000000", "trde_prica": "73000"},
                            {"dt": "20261105", "open_pric": "+70000", "high_pric": "+71500", "low_pric": "+69500", "cur_prc": "+71000", "trde_qty": "900000", "trde_prica": "63900"}
                        ]
                    })
                    .to_string(),
                }
            }
            "ka10095" => HttpResponse {
                status: 200,
                next_key: None,
                body: json!({
                    "return_code": 0,
                    "return_msg": "정상적으로 처리되었습니다",
                    "atn_stk_infr": [
                        {"stk_cd": "005930", "dt": "20261106", "cur_prc": "+73000", "base_pric": "71000", "open_pric": "+72000", "high_pric": "+73500", "low_pric": "+71500", "trde_qty": "1000000", "trde_prica": "73000", "cntr_tm": "153000"}
                    ]
                })
                .to_string(),
            },
            other => panic!("unexpected api_id: {other}"),
        };
        Box::pin(async move { Ok(response) })
    }
}

fn write_shared_symbols(shared_dir: &Path, obs: KstDate) {
    let header = Header::new(DataKind::Symbols, obs, 1_793_977_200, 1_793_977_200, vec![]);
    let body = SymbolsBody {
        rows: vec![ListedRow {
            code: "005930".into(),
            name: "삼성전자".into(),
            market_code: "0".into(),
            company_class_name: String::new(),
            nxt_enable: "N".into(),
            reg_day: "19750611".into(),
            audit_info: "정상".into(),
            state: String::new(),
            list_count: "5969782".into(),
        }],
    };
    write_snapshot(shared_dir, header, body).unwrap();
}

fn write_closing_snapshot(shared_dir: &Path, obs: KstDate, as_of: i64) {
    let header = Header::new(DataKind::SnapshotKrx, obs, as_of, as_of, vec![]);
    let body = SnapshotBody {
        closing: true,
        requested: 1,
        missing: 0,
        stocks: vec![SnapshotRow {
            code: "005930".into(),
            day: obs.yyyymmdd(),
            current_won: 73_000,
            base_won: 71_000,
            open_won: 72_000,
            high_won: 73_500,
            low_won: 71_500,
            volume: 1_000_000,
            traded_million_won: 73_000,
            traded_at: Some(as_of),
        }],
        indices: vec![],
    };
    write_snapshot(shared_dir, header, body).unwrap();
}

async fn start_query_pool(root: &Path, shared_dir: &Path, clock: Clock) -> (PathBuf, watch::Sender<bool>, tokio::task::JoinHandle<Result<(), String>>, mpsc::UnboundedSender<Incoming>) {
    let socket = root.join("query.sock");
    let token_path = root.join("lane-1/token.json");
    let lock = InstanceLock::acquire(&root.join("token-writer.lock")).unwrap();
    let token_file = TokenFile::held(token_path.clone(), lock.held());
    token_file
        .save(&Saved {
            credential: Some(credential_id("FAKE-APPKEY-lane-1")),
            token: Some(SavedToken { value: "FAKE-TOKEN-1".into(), expires_dt: "20991231000000".into(), issued_at: 1_793_970_000 }),
            last_request_at: 1_793_970_000,
            ..Saved::default()
        })
        .unwrap();
    drop(lock);

    let lane = QueryLane { name: KeyName::parse("lane-1").unwrap(), token_path, credential: credential_id("FAKE-APPKEY-lane-1") };
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (event_tx, event_rx) = std::sync::mpsc::channel();
    let (stop_tx, stop_rx) = watch::channel(false);
    let parts = QueryParts {
        transport: SyntheticKiwoom::new(),
        clock,
        settings: PoolSettings { total_per_second: None, ..PoolSettings::default() },
        shared_dir: shared_dir.to_path_buf(),
        answer: Some(Answer { socket: socket.clone(), hoga_dir: None }),
        commands: cmd_rx,
        events: Events::to(event_tx),
        shutdown: stop_rx,
    };
    let handle = tokio::spawn(run_query(parts));
    cmd_tx.send(Ok(QueryCommand::Lanes { lanes: vec![lane] })).unwrap();
    QueryEvents::new(event_rx).until_answering().await;
    assert!(socket.exists(), "query.sock did not bind");
    (socket, stop_tx, handle, cmd_tx)
}

async fn ask_screener(socket: &Path, command: ScreenerCommand) -> Reply {
    let mut stream = UnixStream::connect(socket).await.unwrap();
    let req = serde_json::to_string(&collector::screener::wire::Request { v: 1, command }).unwrap();
    stream.write_all(format!("{req}\n").as_bytes()).await.unwrap();
    let mut line = String::new();
    BufReader::new(&mut stream).read_line(&mut line).await.unwrap();
    serde_json::from_str(&line).unwrap()
}

async fn published_status(published: &mut watch::Receiver<Option<CopyStatusFile>>, what: &str, reached: impl Fn(&CopyStatusFile) -> bool) {
    let waited = tokio::time::timeout(Duration::from_secs(60), published.wait_for(|status| status.as_ref().is_some_and(&reached))).await.map(|status| status.map(drop));
    match waited {
        Ok(status) => status.expect("데몬이 상태를 알리지 않고 끝났습니다"),
        Err(_) => panic!("데몬이 {what}에 이르지 못했습니다: {:?}", *published.borrow()),
    }
}

fn socket_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("sd").tempdir_in("/tmp").unwrap()
}

#[tokio::test]
async fn daemon_updates_exports_copy_serves_shared_reads_and_blocks_second_writer() {
    let root = tempfile::tempdir().unwrap();
    let sockets = socket_dir();
    let shared_dir = root.path().join("shared");
    let state_dir = sockets.path().join("state");
    let db_path = root.path().join("server/screener.duckdb");
    let copy_path = root.path().join("server/screener-copy.duckdb");
    let obs = day(2026, 11, 6);
    let now = KstTime::from_kst_civil(obs, TimeOfDay::hms(20, 30, 0).unwrap());
    let clock = Clock::frozen(now);

    write_shared_symbols(&shared_dir, obs);
    write_closing_snapshot(&shared_dir, obs, now.unix());

    let (query_socket, query_stop, query_task, _query_cmds) = start_query_pool(sockets.path(), &shared_dir, clock.clone()).await;

    let config = RunConfig {
        database: db_path.clone(),
        copy_path: copy_path.clone(),
        shared_dir: shared_dir.clone(),
        state_folder: state_dir.clone(),
        query_socket: query_socket.clone(),
        telegram: None,
        duckdb_threads: 2,
    };
    let (stop_tx, stop_rx) = watch::channel(false);
    let (status, mut published) = watch::channel(None);
    let daemon_task = tokio::spawn(run_daemon(
        DaemonRuntime {
            config,
            clock: clock.clone(),
            poll_interval: Duration::from_millis(50),
            heartbeat_interval: Duration::from_millis(100),
            status,
        },
        stop_rx,
    ));

    let screener_socket = state_dir.join(SOCKET_FILE_NAME);
    published_status(&mut published, "첫 상태", |_| true).await;
    assert!(screener_socket.exists(), "screener.sock did not bind");
    let mode = std::fs::metadata(&screener_socket).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "screener.sock 권한은 600이어야 한다");

    published_status(&mut published, "목표일 갱신과 사본 내보내기", |status| {
        matches!(status.state, DaemonRunState::Idle) && status.last_export.is_some() && status.last_day.map(|d| d.0) == Some(obs)
    })
    .await;
    let settled = ask_screener(&screener_socket, ScreenerCommand::Status).await;
    assert_eq!(settled.status.state, DaemonRunState::Idle);
    assert_eq!(settled.status.last_day.map(|d| d.0), Some(obs));
    assert!(settled.status.last_export.unwrap().bytes > 0);
    assert!(copy_path.is_file());

    let status_file = read_status_file(&copy_path).expect("screener-copy.status.json이 원자적으로 기록되어야 한다");
    assert_eq!(status_file.last_day.map(|d| d.0), Some(obs));
    assert_eq!(status_file.state, DaemonRunState::Idle);

    let second_code = run_daemon(
        DaemonRuntime {
            config: RunConfig {
                database: db_path.clone(),
                copy_path: copy_path.clone(),
                shared_dir: shared_dir.clone(),
                state_folder: root.path().join("state-2"),
                query_socket: query_socket.clone(),
                telegram: None,
                duckdb_threads: 2,
            },
            clock: clock.clone(),
            poll_interval: Duration::from_millis(50),
            heartbeat_interval: Duration::from_millis(100),
            status: watch::Sender::default(),
        },
        watch::channel(false).1,
    )
    .await;
    assert_eq!(second_code, ExitCode::from(2), "두 번째 쓰는 프로세스는 종료 코드 2로 거절된다");

    let paused = ask_screener(&screener_socket, ScreenerCommand::Pause).await;
    assert_eq!(paused.status.state, DaemonRunState::Paused);
    let resumed = ask_screener(&screener_socket, ScreenerCommand::Resume).await;
    assert_eq!(resumed.status.state, DaemonRunState::Idle);

    let reads_config = ReadsConfig {
        shared_dir: shared_dir.clone(),
        poll: Duration::from_secs(1),
        financial_db: None,
        screener_db: Some(copy_path.clone()),
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: None,
        archive_dir: None,
        query: None,
        latest_reuse: Duration::ZERO,
    };
    let reads = Reads::new(&reads_config, clock.clone()).unwrap();
    reads.refresh(&shared_dir).await;
    let router = reads.router(None);
    let resp = router.oneshot(Request::get("/api/screener/status").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(resp.status().as_u16(), 200);
    let body: Value = serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["lastDay"].as_str(), Some("2026-11-06"), "{body}");
    assert_eq!(body["writer"]["state"].as_str(), Some("ready"), "{body}");
    assert!(body["writer"]["at"].as_i64().is_some(), "{body}");

    let _ = stop_tx.send(true);
    assert_eq!(daemon_task.await.unwrap(), ExitCode::SUCCESS);
    let _ = query_stop.send(true);
    query_task.await.unwrap().unwrap();
}

#[tokio::test]
async fn daemon_starts_in_feed_unavailable_when_query_socket_is_absent() {
    let root = tempfile::tempdir().unwrap();
    let sockets = socket_dir();
    let shared_dir = root.path().join("shared");
    let state_dir = sockets.path().join("state");
    let db_path = root.path().join("server/screener.duckdb");
    let copy_path = root.path().join("server/screener-copy.duckdb");
    let now = KstTime::from_kst_civil(day(2026, 11, 6), TimeOfDay::hms(12, 0, 0).unwrap());
    let clock = Clock::frozen(now);

    let (stop_tx, stop_rx) = watch::channel(false);
    let (status, mut published) = watch::channel(None);
    let daemon_task = tokio::spawn(run_daemon(
        DaemonRuntime {
            config: RunConfig {
                database: db_path,
                copy_path: copy_path.clone(),
                shared_dir,
                state_folder: state_dir.clone(),
                query_socket: sockets.path().join("absent-query.sock"),
                telegram: None,
                duckdb_threads: 2,
            },
            clock,
            poll_interval: Duration::from_millis(50),
            heartbeat_interval: Duration::from_millis(100),
            status,
        },
        stop_rx,
    ));

    let screener_socket = state_dir.join(SOCKET_FILE_NAME);
    published_status(&mut published, "첫 상태", |_| true).await;
    let reply = ask_screener(&screener_socket, ScreenerCommand::Status).await;
    assert!(matches!(reply.status.state, DaemonRunState::FeedUnavailable { .. }), "{reply:?}");
    let status_file = read_status_file(&copy_path).expect("feed_unavailable 상태 파일이 기록되어야 한다");
    assert!(matches!(status_file.state, DaemonRunState::FeedUnavailable { .. }));

    let _ = stop_tx.send(true);
    assert_eq!(daemon_task.await.unwrap(), ExitCode::SUCCESS);
}

#[tokio::test]
async fn daemon_stops_with_failure_and_preserves_store_when_schema_version_is_newer() {
    let root = tempfile::tempdir().unwrap();
    let sockets = socket_dir();
    let shared_dir = root.path().join("shared");
    let state_dir = sockets.path().join("state");
    let db_path = root.path().join("server/screener.duckdb");
    let copy_path = root.path().join("server/screener-copy.duckdb");

    {
        let _store = server::screener::store::Store::open(&db_path).unwrap();
    }
    let newer_version = {
        let conn = duckdb::Connection::open(&db_path).unwrap();
        let current: i32 = conn.query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
        let newer = current + 1;
        conn.execute_batch(&format!(
            "UPDATE store_meta SET schema_version = {newer};
             INSERT INTO daily VALUES ('005930', '2026-11-06', 7000000, 7100000, 6950000, 7050000, 100000, 7050);"
        ))
        .unwrap();
        newer
    };

    let code = run_daemon(
        DaemonRuntime {
            config: RunConfig {
                database: db_path.clone(),
                copy_path: copy_path.clone(),
                shared_dir,
                state_folder: state_dir.clone(),
                query_socket: sockets.path().join("absent-query.sock"),
                telegram: None,
                duckdb_threads: 2,
            },
            clock: Clock::frozen(KstTime::from_kst_civil(day(2026, 11, 6), TimeOfDay::hms(12, 0, 0).unwrap())),
            poll_interval: Duration::from_millis(50),
            heartbeat_interval: Duration::from_millis(100),
            status: watch::Sender::default(),
        },
        watch::channel(false).1,
    )
    .await;
    assert_eq!(code, ExitCode::FAILURE);
    assert!(db_path.is_file());
    assert!(!copy_path.exists());
    assert!(!state_dir.join(SOCKET_FILE_NAME).exists());

    let conn = duckdb::Connection::open(&db_path).unwrap();
    let version_after: i32 = conn.query_row("SELECT schema_version FROM store_meta", [], |row| row.get(0)).unwrap();
    let rows_after: i64 = conn.query_row("SELECT count(*) FROM daily WHERE code = '005930'", [], |row| row.get(0)).unwrap();
    assert_eq!(version_after, newer_version);
    assert_eq!(rows_after, 1);
}
