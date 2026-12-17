//! 브라우저 WebSocket `/api/ws`(backend.md §8.3, §8.4). 읽기는 이 태스크가, 쓰기는 연결마다의 쓰기 태스크가 한다.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::Response;
use domain::{BarSession, Feed, SeriesKey, Symbol};
use futures::{Sink, SinkExt, Stream, StreamExt};

use crate::api::{ClientMessage, FeedKind, ServerMessage, SubErrorCode, SymbolCode};
use crate::collector::DaemonNotice;
use crate::http::{AppState, WsConnectionGuard};
use crate::market::hub::HubHandle;
use crate::market::outbox::Outbox;
use crate::system_routes::kiwoom_status;
use crate::market::{ConnId, SubId};

/// 구독 하나에 `bar`는 초당 10회까지다.
pub const BAR_FLUSH: Duration = Duration::from_millis(100);
const WS_CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
const WS_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const WS_PING_INTERVAL: Duration = Duration::from_secs(15);
const WS_IDLE_TIMEOUT: Duration = Duration::from_secs(45);
pub(crate) const WS_PEER_CLOSE_TIMEOUT: Duration = Duration::from_millis(250);
pub(crate) const WS_DRAIN_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone)]
pub struct WsSeams {
    pub(crate) peer_close_timeout: Duration,
    pub(crate) write_hook: Option<testing::WsWriteHook>,
}

impl Default for WsSeams {
    fn default() -> Self {
        Self { peer_close_timeout: WS_PEER_CLOSE_TIMEOUT, write_hook: None }
    }
}

pub mod testing {
    use std::sync::Arc;
    use std::time::Duration;

    use crate::api::ServerMessage;
    use broker_io::pause_gate::{Pause, PauseGate};
    use crate::system_routes::SystemStartup;

    #[derive(Clone)]
    pub struct WsWriteHook {
        matches: Arc<dyn Fn(&ServerMessage) -> bool + Send + Sync>,
        gate: Arc<PauseGate>,
    }

    impl WsWriteHook {
        pub(super) async fn after_send(&self, msg: &ServerMessage) {
            if !self.gate.is_released() && (self.matches)(msg) {
                self.gate.arrive();
                self.gate.wait_for_release().await;
            }
        }
    }

    pub fn pause_writes_after(matches: impl Fn(&ServerMessage) -> bool + Send + Sync + 'static) -> (WsWriteHook, Pause) {
        let (gate, pause) = PauseGate::new();
        (WsWriteHook { matches: Arc::new(matches), gate }, pause)
    }

    pub trait WsStartupSeams {
        fn with_ws_peer_close_timeout(self, timeout: Duration) -> Self;
        fn with_ws_write_hook(self, hook: WsWriteHook) -> Self;
    }

    impl WsStartupSeams for SystemStartup {
        fn with_ws_peer_close_timeout(mut self, timeout: Duration) -> Self {
            self.ws_seams.peer_close_timeout = timeout;
            self
        }

        fn with_ws_write_hook(mut self, hook: WsWriteHook) -> Self {
            self.ws_seams.write_hook = Some(hook);
            self
        }
    }
}

enum LoopExit {
    DrainPeer,
    CloseWriterOnly,
    WriterExited,
}

pub async fn upgrade(State(st): State<Arc<AppState>>, ws: WebSocketUpgrade) -> Response {
    let hub = st.hub.clone();
    let guard = st.track_ws();
    ws.on_upgrade(move |socket| serve(socket, st, hub, guard))
}

async fn serve(mut socket: WebSocket, st: Arc<AppState>, hub: HubHandle, guard: WsConnectionGuard) {
    let mut shutdown = st.subscribe_shutdown();
    if *shutdown.borrow_and_update() {
        let _ = tokio::time::timeout(WS_CLOSE_TIMEOUT, socket.close()).await;
        return;
    }
    let (sink, incoming) = socket.split();
    serve_stream(sink, incoming, st, hub, guard).await;
}

async fn serve_stream<Si, St, E>(sink: Si, mut incoming: St, st: Arc<AppState>, hub: HubHandle, _guard: WsConnectionGuard)
where
    Si: Sink<Message> + Unpin + Send + 'static,
    <Si as Sink<Message>>::Error: Send + 'static,
    St: Stream<Item = Result<Message, E>> + Unpin,
{
    let mut shutdown = st.subscribe_shutdown();
    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    let mut writer = tokio::spawn(write(sink, outbox.clone(), st.ws_write_hook()));
    let mut link_changes = st.link.subscribe();
    let mut collector_notices = st.system.collector().map(|board| board.subscribe_notices());
    hub.send_to(conn, ServerMessage::KiwoomLink { status: kiwoom_status(&st) });
    let mut market_source_changes = st.market_control.subscribe();
    let mut market_source_sent = st.market_control.snapshot();
    hub.send_to(conn, ServerMessage::MarketSource { status: market_source_sent.clone() });
    let idle = tokio::time::sleep(WS_IDLE_TIMEOUT);
    tokio::pin!(idle);
    let exit = loop {
        tokio::select! {
            _ = wait_for_shutdown(&mut shutdown) => break LoopExit::DrainPeer,
            notice = next_collector_notice(&mut collector_notices) => match notice {
                Ok(notice) => send_collector_notice(&st, &hub, conn, notice),
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => collector_notices = None,
            },
            changed = link_changes.changed() => {
                if changed.is_err() {
                    break LoopExit::DrainPeer;
                }
                hub.send_to(conn, ServerMessage::KiwoomLink { status: kiwoom_status(&st) });
            }
            changed = market_source_changes.changed() => {
                if changed.is_err() {
                    break LoopExit::DrainPeer;
                }
                let status = market_source_changes.borrow_and_update().clone();
                if status != market_source_sent {
                    market_source_sent = status.clone();
                    hub.send_to(conn, ServerMessage::MarketSource { status });
                }
            }
            msg = incoming.next() => match msg {
                Some(Ok(Message::Text(text))) => {
                    idle.as_mut().reset(tokio::time::Instant::now() + WS_IDLE_TIMEOUT);
                    on_text(&hub, &outbox, conn, text.as_str());
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break LoopExit::CloseWriterOnly,
                Some(Ok(_)) => idle.as_mut().reset(tokio::time::Instant::now() + WS_IDLE_TIMEOUT),
            },
            _ = &mut idle => break LoopExit::CloseWriterOnly,
            _ = &mut writer => break LoopExit::WriterExited,
        }
    };
    hub.disconnect(conn);
    outbox.close();
    match exit {
        LoopExit::DrainPeer => {
            if tokio::time::timeout(WS_CLOSE_TIMEOUT, &mut writer).await.is_err() {
                writer.abort();
            } else {
                let _ = tokio::time::timeout(st.ws_peer_close_timeout(), drain_incoming(&mut incoming)).await;
            }
        }
        LoopExit::CloseWriterOnly => {
            if tokio::time::timeout(WS_CLOSE_TIMEOUT, &mut writer).await.is_err() {
                writer.abort();
            }
        }
        LoopExit::WriterExited => {}
    }
}

async fn drain_incoming<St, E>(incoming: &mut St)
where
    St: Stream<Item = Result<Message, E>> + Unpin,
{
    while let Some(Ok(msg)) = incoming.next().await {
        if matches!(msg, Message::Close(_)) {
            break;
        }
    }
}

async fn wait_for_shutdown(shutdown: &mut tokio::sync::watch::Receiver<bool>) {
    let _ = shutdown.wait_for(|stop| *stop).await;
}

async fn next_collector_notice(notices: &mut Option<tokio::sync::broadcast::Receiver<DaemonNotice>>) -> Result<DaemonNotice, tokio::sync::broadcast::error::RecvError> {
    match notices {
        Some(notices) => notices.recv().await,
        None => std::future::pending().await,
    }
}

fn send_collector_notice(st: &AppState, hub: &HubHandle, conn: ConnId, notice: DaemonNotice) {
    if st.system.collector().is_some() {
        hub.send_to(conn, ServerMessage::CollectorDaemon { judgment: notice.judgment, at: notice.at });
    }
}

async fn send_timed<S>(sink: &mut S, msg: Message) -> bool
where
    S: Sink<Message> + Unpin,
{
    matches!(tokio::time::timeout(WS_WRITE_TIMEOUT, sink.send(msg)).await, Ok(Ok(())))
}

async fn write<S>(mut sink: S, outbox: Arc<Outbox>, write_hook: Option<testing::WsWriteHook>)
where
    S: Sink<Message> + Unpin,
{
    let mut tick = tokio::time::interval(BAR_FLUSH);
    let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + WS_PING_INTERVAL, WS_PING_INTERVAL);
    ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let with_bars = tokio::select! {
            _ = outbox.notified() => false,
            _ = tick.tick() => true,
            _ = ping.tick() => {
                if !send_timed(&mut sink, Message::Ping(Vec::new().into())).await {
                    return;
                }
                continue;
            }
        };
        let batch = outbox.take(with_bars);
        for m in &batch.messages {
            let text = serde_json::to_string(m).expect("ServerMessage는 언제나 직렬화된다");
            if !send_timed(&mut sink, Message::Text(text.into())).await {
                return;
            }
            if let Some(hook) = &write_hook {
                hook.after_send(m).await;
            }
        }
        if batch.closed {
            let _ = tokio::time::timeout(WS_CLOSE_TIMEOUT, sink.send(Message::Close(None))).await;
            let _ = tokio::time::timeout(WS_CLOSE_TIMEOUT, sink.close()).await;
            return;
        }
    }
}

fn on_text(hub: &HubHandle, outbox: &Outbox, conn: ConnId, text: &str) {
    match serde_json::from_str::<ClientMessage>(text) {
        Ok(ClientMessage::Subscribe { sub, symbol, venue, period, regular_hours }) => {
            let key = Symbol::parse(&symbol.0)
                .ok()
                .and_then(|s| Feed::new(s, venue.map(Into::into)))
                .map(|feed| SeriesKey { feed, period: period.into(), session: BarSession::for_feed(feed, regular_hours) });
            match key {
                Some(key) => hub.subscribe(conn, SubId(sub), key),
                None => {
                    let _ = outbox.push(ServerMessage::SubError { sub, code: SubErrorCode::BadRequest });
                }
            }
        }
        Ok(ClientMessage::SubscribeFeed { sub, symbol, kind, venue }) => match Symbol::parse(&symbol.0) {
            Ok(symbol) => {
                let venue = if matches!(kind, FeedKind::Trades | FeedKind::Book | FeedKind::Micro) { venue.map_or(domain::Venue::Combined, Into::into) } else { domain::Venue::Combined };
                hub.subscribe_feed(conn, SubId(sub), symbol, kind, venue);
            }
            Err(_) => {
                let _ = outbox.push(ServerMessage::SubError { sub, code: SubErrorCode::BadRequest });
            }
        },
        Ok(ClientMessage::Unsubscribe { sub }) => hub.unsubscribe(conn, SubId(sub)),
        Ok(ClientMessage::Watch { symbols, venue }) => hub.watch(conn, watch_symbols(&symbols), venue.map_or(domain::Venue::Combined, Into::into)),
        Ok(ClientMessage::SubscribeWhales) => hub.subscribe_whales(conn),
        Ok(ClientMessage::UnsubscribeWhales) => hub.unsubscribe_whales(conn),
        Err(e) => tracing::debug!(error = %e, "읽을 수 없는 브라우저 메시지를 버립니다"),
    }
}

fn watch_symbols(codes: &[SymbolCode]) -> Vec<Symbol> {
    let mut out: Vec<Symbol> = Vec::with_capacity(codes.len());
    for code in codes {
        match Symbol::parse(&code.0) {
            Ok(s) if !out.contains(&s) => out.push(s),
            Ok(_) => {}
            Err(e) => tracing::debug!(error = %e, code = %code.0, "관심종목의 읽을 수 없는 코드를 뺍니다"),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::pin::Pin;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::task::{Context, Poll};

    use tokio::sync::mpsc;

    use super::*;
    use crate::app::{ApplicationInputs, application_with_system};
    use crate::clock::Clock;
    use crate::config::Secret;
    use crate::db::AppDb;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::stream::KiwoomStream;
    use crate::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
    use crate::market_source::stream::StreamEvent;
    use crate::screener::store::Store;
    use crate::symbols::SymbolDirectory;
    use crate::system_routes::{SystemStartup, SystemState};

    struct NeverAnswers;

    impl Transport for NeverAnswers {
        fn send(&self, _: HttpRequest) -> futures::future::BoxFuture<'static, Result<HttpResponse, TransportError>> {
            Box::pin(std::future::pending())
        }
    }

    struct ControllableSink {
        stalled: Arc<AtomicBool>,
        sent: Arc<Mutex<Vec<Message>>>,
    }

    impl Sink<Message> for ControllableSink {
        type Error = std::io::Error;

        fn poll_ready(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            if self.stalled.load(Ordering::SeqCst) {
                Poll::Pending
            } else {
                Poll::Ready(Ok(()))
            }
        }

        fn start_send(self: Pin<&mut Self>, item: Message) -> Result<(), Self::Error> {
            self.sent.lock().unwrap().push(item);
            Ok(())
        }

        fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            if self.stalled.load(Ordering::SeqCst) {
                Poll::Pending
            } else {
                Poll::Ready(Ok(()))
            }
        }

        fn poll_close(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }
    }

    async fn test_state() -> (Arc<AppState>, tokio::sync::mpsc::Sender<StreamEvent>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::test_at(&dir.path().join("vally.db")).await;
        let screener_store = Store::pending_read_only(std::path::PathBuf::new(), 1);
        let clock = Clock::system();
        let rest = KiwoomRest::new(
            Arc::new(NeverAnswers),
            KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None),
            clock.clone(),
        );
        let symbols = Arc::new(SymbolDirectory::default());
        let (stream, _desired) = KiwoomStream::detached();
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
            SystemStartup::from(SystemState::unconfigured()),
        );
        (state, events, dir)
    }

    async fn run_until_timeout(task: &mut tokio::task::JoinHandle<()>, limit: Duration) -> bool {
        let sleep = tokio::time::sleep(limit);
        tokio::pin!(sleep);
        tokio::select! {
            res = task => {
                res.unwrap();
                true
            }
            () = &mut sleep => false,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn stalled_write_exits_after_write_timeout() {
        let outbox = Outbox::new();
        let stalled = Arc::new(AtomicBool::new(true));
        let sent = Arc::new(Mutex::new(Vec::new()));
        let sink = ControllableSink { stalled, sent };
        let mut task = tokio::spawn(write(sink, outbox.clone(), None));
        assert!(outbox.push(ServerMessage::SubError { sub: "1".into(), code: SubErrorCode::BadRequest }).is_ok());
        let exited = run_until_timeout(&mut task, Duration::from_secs(6)).await;
        if !exited {
            task.abort();
        }
        assert!(exited, "막힌 WS 쓰기는 시한 뒤 종료해야 한다");
    }

    #[tokio::test(start_paused = true)]
    async fn write_sends_periodic_pings_and_exits_when_ping_stalls() {
        let outbox = Outbox::new();
        let stalled = Arc::new(AtomicBool::new(false));
        let sent = Arc::new(Mutex::new(Vec::new()));
        let sink = ControllableSink { stalled: stalled.clone(), sent: sent.clone() };
        let mut task = tokio::spawn(write(sink, outbox, None));
        tokio::time::sleep(Duration::from_secs(16)).await;
        assert!(sent.lock().unwrap().iter().any(|m| matches!(m, Message::Ping(_))), "유휴 연결에 주기적으로 Ping을 보내야 한다");

        stalled.store(true, Ordering::SeqCst);
        let exited = run_until_timeout(&mut task, Duration::from_secs(21)).await;
        if !exited {
            task.abort();
        }
        assert!(exited, "Ping 쓰기가 막히면 시한 뒤 종료해야 한다");
    }

    #[tokio::test]
    async fn idle_peer_closes_after_idle_timeout_while_pong_keeps_connection_open() {
        let (st, _events, _dir) = test_state().await;
        tokio::time::pause();
        let hub = st.hub.clone();
        let guard = st.track_ws();
        let stalled = Arc::new(AtomicBool::new(false));
        let sent = Arc::new(Mutex::new(Vec::new()));
        let sink = ControllableSink { stalled, sent };
        let (tx, mut rx) = mpsc::channel::<Result<Message, std::io::Error>>(8);
        let incoming = futures::stream::poll_fn(move |cx| rx.poll_recv(cx));
        let mut task = tokio::spawn(serve_stream(sink, incoming, st, hub, guard));

        for _ in 0..2 {
            assert!(!run_until_timeout(&mut task, Duration::from_secs(30)).await, "Pong으로 응답하는 동안 유휴 종료되면 안 된다");
            tx.send(Ok(Message::Pong(Vec::new().into()))).await.unwrap();
        }

        let closed = run_until_timeout(&mut task, Duration::from_secs(46)).await;
        if !closed {
            task.abort();
        }
        assert!(closed, "피어 응답이 유휴 시한 동안 없으면 연결을 닫아야 한다");
    }
}
