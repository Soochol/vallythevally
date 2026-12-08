use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use server::app::{ApplicationInputs, application_with_system};
use server::clock::Clock;
use server::config::Secret;
use server::db::AppDb;
use server::http::{AppState, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use server::market_source::stream::{DesiredFeeds, StreamEvent};
use server::screener::store::Store;
use server::symbols::SymbolDirectory;
use server::system_routes::{SystemStartup, SystemState};
use server::ws::testing::{WsStartupSeams, pause_writes_after};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

use crate::support;

struct WsFixture {
    state: Arc<AppState>,
    listener: TcpListener,
    desired: tokio::sync::watch::Receiver<DesiredFeeds>,
    _events: tokio::sync::mpsc::Sender<StreamEvent>,
    _dir: tempfile::TempDir,
}

async fn setup_ws_fixture() -> WsFixture {
    setup_ws_fixture_with(SystemStartup::from(SystemState::unconfigured())).await
}

async fn setup_ws_fixture_with(startup: SystemStartup) -> WsFixture {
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
    let (stream, desired) = KiwoomStream::detached();
    let (events, receiver) = tokio::sync::mpsc::channel(16);
    let state = application_with_system(
        ApplicationInputs {
            rest,
            clock,
            symbols,
            db,
            screener_store,
            stream: (stream, receiver),
            static_dir: dir.path().to_path_buf(),
            screener_update_on_connect: false,
        },
        startup,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    WsFixture { state, listener, desired, _events: events, _dir: dir }
}

#[tokio::test]
async fn graceful_shutdown_closes_open_websocket_connections_and_completes_promptly() {
    let fixture = setup_ws_fixture().await;
    let addr = fixture.listener.local_addr().unwrap();
    let app = router(fixture.state.clone());
    let mut stopped = fixture.state.subscribe_shutdown();
    let server = tokio::spawn(async move {
        axum::serve(fixture.listener, app)
            .with_graceful_shutdown(async move {
                let _ = stopped.wait_for(|stop| *stop).await;
            })
            .await
    });

    let url = format!("ws://{addr}/api/ws");
    let (mut socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let initial = tokio::time::timeout(Duration::from_secs(2), socket.next()).await.unwrap();
    assert!(matches!(initial, Some(Ok(Message::Text(_)))), "unexpected initial frame: {initial:?}");

    fixture.state.begin_shutdown();

    let closed = tokio::time::timeout(Duration::from_secs(2), async {
        while let Some(item) = socket.next().await {
            if matches!(item, Ok(Message::Close(_))) {
                return true;
            }
        }
        false
    })
    .await
    .expect("client must observe close promptly");
    assert!(closed, "expected websocket Close frame on graceful shutdown");

    let serve_result = tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .expect("axum::serve must finish promptly after shutdown")
        .unwrap();
    serve_result.unwrap();
}

#[tokio::test]
async fn websocket_connecting_after_shutdown_started_closes_immediately() {
    let fixture = setup_ws_fixture().await;
    let addr = fixture.listener.local_addr().unwrap();
    let app = router(fixture.state.clone());
    let server = tokio::spawn(async move {
        let _ = axum::serve(fixture.listener, app).await;
    });

    fixture.state.begin_shutdown();

    let url = format!("ws://{addr}/api/ws");
    let (mut socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let first = tokio::time::timeout(Duration::from_secs(2), socket.next())
        .await
        .expect("post-shutdown websocket must close promptly");
    assert!(
        matches!(first, Some(Ok(Message::Close(_))) | None),
        "expected immediate close without normal traffic, got: {first:?}"
    );

    server.abort();
}

#[tokio::test]
async fn shutdown_waits_for_active_websocket_drain_before_returning() {
    const QUEUED_AFTER_FIRST: usize = 19;
    let (write_hook, write_pause) = pause_writes_after(|msg| {
        matches!(msg, server::api::ServerMessage::SubError { sub, .. } if sub == "bad-0")
    });
    let (ready_tx, ready_rx) =
        std::sync::mpsc::sync_channel::<(std::net::SocketAddr, Arc<AppState>, tokio::sync::watch::Receiver<DesiredFeeds>)>(1);
    let (axum_done_tx, axum_done_rx) = std::sync::mpsc::sync_channel::<()>(1);
    let (drain_done_tx, drain_done_rx) = std::sync::mpsc::sync_channel::<()>(1);
    let server_thread = std::thread::Builder::new()
        .name("ws-shutdown-server".to_owned())
        .spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            let result = runtime.block_on(async move {
                let startup = SystemStartup::from(SystemState::unconfigured())
                    .with_ws_peer_close_timeout(Duration::from_secs(5))
                    .with_ws_write_hook(write_hook);
                let WsFixture { state, listener, desired, _events, _dir } = setup_ws_fixture_with(startup).await;
                let addr = listener.local_addr().unwrap();
                let app = router(state.clone());
                let mut stopped = state.subscribe_shutdown();
                ready_tx.send((addr, state.clone(), desired)).unwrap();
                let result = axum::serve(listener, app)
                    .with_graceful_shutdown(async move {
                        let _ = stopped.wait_for(|stop| *stop).await;
                    })
                    .await;
                let _ = axum_done_tx.send(());
                state.wait_for_ws_drain(Duration::from_secs(10)).await;
                let _ = drain_done_tx.send(());
                drop((state, _events, _dir));
                result
            });
            drop(runtime);
            result
        })
        .unwrap();

    let (addr, state, mut desired) = tokio::task::spawn_blocking(move || ready_rx.recv().unwrap())
        .await
        .unwrap();

    let url = format!("ws://{addr}/api/ws");
    let (mut socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let drained_initial = tokio::time::timeout(Duration::from_secs(2), async {
        while let Some(item) = socket.next().await {
            if let Ok(Message::Text(text)) = item
                && matches!(
                    serde_json::from_str::<server::api::ServerMessage>(text.as_str()),
                    Ok(server::api::ServerMessage::MarketSource { .. })
                )
            {
                return true;
            }
        }
        false
    })
    .await
    .expect("client must receive initial frames promptly");
    assert!(drained_initial, "expected initial MarketSource frame on /api/ws");

    let drain_state = state.clone();
    let drain_probe = tokio::spawn(async move {
        drain_state.wait_for_ws_drain(Duration::from_secs(10)).await;
    });
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert!(!drain_probe.is_finished(), "wait_for_ws_drain must block while /api/ws is open");

    let invalid_subscribe = |idx: usize| {
        serde_json::to_string(&server::api::ClientMessage::Subscribe {
            sub: format!("bad-{idx}"),
            symbol: server::api::SymbolCode("INVALID".into()),
            venue: None,
            period: server::api::Period::Day,
        })
        .unwrap()
    };

    socket.send(Message::Text(invalid_subscribe(0).into())).await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), write_pause.arrived())
        .await
        .expect("writer must pause after sending bad-0");
    let saw_first_sub_error = tokio::time::timeout(Duration::from_secs(2), async {
        while let Some(item) = socket.next().await {
            if let Ok(Message::Text(text)) = item
                && matches!(
                    serde_json::from_str::<server::api::ServerMessage>(text.as_str()),
                    Ok(server::api::ServerMessage::SubError { sub, .. }) if sub == "bad-0"
                )
            {
                return true;
            }
        }
        false
    })
    .await
    .expect("client must receive bad-0 SubError before shutdown");
    assert!(saw_first_sub_error, "expected bad-0 SubError before shutdown");

    for idx in 1..=QUEUED_AFTER_FIRST {
        socket.send(Message::Text(invalid_subscribe(idx).into())).await.unwrap();
    }
    let barrier = serde_json::to_string(&server::api::ClientMessage::Subscribe {
        sub: "barrier".into(),
        symbol: server::api::SymbolCode("005930".into()),
        venue: None,
        period: server::api::Period::Day,
    })
    .unwrap();
    socket.send(Message::Text(barrier.into())).await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), desired.wait_for(|feeds| !feeds.is_empty()))
        .await
        .expect("server must queue remaining SubErrors into outbox before shutdown")
        .unwrap();

    state.begin_shutdown();
    drop(state);

    tokio::task::spawn_blocking(move || axum_done_rx.recv_timeout(Duration::from_secs(1)))
        .await
        .unwrap()
        .expect("axum::serve must finish promptly after shutdown");
    assert_eq!(
        drain_done_rx.try_recv(),
        Err(std::sync::mpsc::TryRecvError::Empty),
        "wait_for_ws_drain must block while writer has not finished flushing outbox"
    );

    write_pause.release();

    let mut post_shutdown_sub_errors = 0usize;
    let closed = tokio::time::timeout(Duration::from_secs(3), async {
        while let Some(item) = socket.next().await {
            match item {
                Ok(Message::Close(_)) => return Ok(true),
                Ok(Message::Text(text)) => {
                    if let Ok(server::api::ServerMessage::SubError { sub, .. }) =
                        serde_json::from_str::<server::api::ServerMessage>(text.as_str())
                        && sub.starts_with("bad-")
                    {
                        post_shutdown_sub_errors += 1;
                    }
                }
                Ok(_) => {}
                Err(err) => return Err(err),
            }
        }
        Ok(false)
    })
    .await
    .expect("client must finish reading before timeout")
    .expect("client must receive Close without connection reset");
    assert!(closed, "expected websocket Close frame after draining queued responses");
    assert_eq!(
        post_shutdown_sub_errors, QUEUED_AFTER_FIRST,
        "expected all outbox SubError frames flushed after shutdown started",
    );

    let (drain_before_close, drain_done_rx) = tokio::task::spawn_blocking(move || {
        let status = drain_done_rx.recv_timeout(Duration::from_millis(80));
        (status, drain_done_rx)
    })
    .await
    .unwrap();
    assert_eq!(
        drain_before_close,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout),
        "wait_for_ws_drain must block server teardown after writer closes until client closes"
    );

    let close_sent = std::time::Instant::now();
    SinkExt::close(&mut socket).await.unwrap();

    tokio::task::spawn_blocking(move || drain_done_rx.recv_timeout(Duration::from_secs(2)))
        .await
        .unwrap()
        .expect("wait_for_ws_drain must finish promptly after client sends Close");

    let server_result = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::task::spawn_blocking(move || server_thread.join()),
    )
    .await
    .expect("server shutdown and websocket drain must finish promptly")
    .unwrap()
    .unwrap();
    server_result.unwrap();
    let elapsed = close_sent.elapsed();

    tokio::time::timeout(Duration::from_secs(1), drain_probe)
        .await
        .expect("wait_for_ws_drain must finish after websocket closes")
        .unwrap();
    assert!(elapsed < Duration::from_secs(2), "drain after client close took too long: {elapsed:?}");
}

#[tokio::test]
async fn peer_initiated_close_skips_extra_drain_delay() {
    let fixture = setup_ws_fixture().await;
    let addr = fixture.listener.local_addr().unwrap();
    let app = router(fixture.state.clone());
    let server = tokio::spawn(async move {
        let _ = axum::serve(fixture.listener, app).await;
    });

    let url = format!("ws://{addr}/api/ws");
    let (mut socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    let initial = tokio::time::timeout(Duration::from_secs(2), socket.next()).await.unwrap();
    assert!(matches!(initial, Some(Ok(Message::Text(_)))), "unexpected initial frame: {initial:?}");

    let started = std::time::Instant::now();
    socket.send(Message::Close(None)).await.unwrap();
    fixture.state.wait_for_ws_drain(Duration::from_secs(2)).await;
    let elapsed = started.elapsed();
    assert!(
        elapsed < Duration::from_millis(150),
        "peer-initiated close must skip WS_PEER_CLOSE_TIMEOUT, took {elapsed:?}"
    );

    drop(socket);
    server.abort();
}
