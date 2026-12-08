mod watch;
pub mod telegram;
pub mod wire;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::Extension;
use axum::extract::State;
use axum::http::{Method, Uri, header};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{any, get};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use ts_rs::TS;

pub use self::watch::{ASK_TIMEOUT, CONNECT_TIMEOUT, DaemonJudgment, DaemonNotice, HEARTBEAT_EVERY, MAX_LINE_BYTES, MISSED_HEARTBEATS, RECONNECT_BACKOFF};
pub use self::watch::AskFailure;
use self::watch::{Answer, DaemonView, Question, Watcher};
use self::telegram::Telegram;
use self::wire::{CollectorCoverage, CollectorDisk, CollectorStatus, Line, Reply};
use crate::account::ProviderSubject;
use crate::alert::{AlertCode, AlertEvent, AlertPipeline, AlertRouter, AlertSource, MarketContext, MarketObservation, MarketPhase, StateStore, TelegramSink};
use crate::api::{ApiErrorCode, UnixSeconds};
use crate::clock::Clock;
use crate::http::{ApiFailure, AppState};

pub const SUBJECT_RETRY: Duration = Duration::from_secs(30);
const STATUS_REQUEST: &[u8] = b"{\"v\":1,\"type\":\"status\"}\n";

pub struct CollectorBoard {
    admins: Vec<ProviderSubject>,
    socket: PathBuf,
    watcher: Watcher,
    telegram: Option<Arc<Telegram>>,
    alert_state_dir: Option<PathBuf>,
}

impl CollectorBoard {
    pub fn configured(admins: Vec<ProviderSubject>, socket: Option<PathBuf>, account_linked: bool) -> Option<CollectorBoard> {
        if admins.is_empty() || !account_linked {
            return None;
        }
        Some(CollectorBoard { admins, socket: socket?, watcher: Watcher::new(), telegram: None, alert_state_dir: None })
    }

    pub fn with_telegram(mut self, telegram: Option<Telegram>) -> CollectorBoard {
        self.telegram = telegram.map(Arc::new);
        self
    }

    pub fn with_telegram_arc(mut self, telegram: Option<Arc<Telegram>>) -> CollectorBoard {
        self.telegram = telegram;
        self
    }

    pub fn with_alert_state_dir(mut self, dir: Option<PathBuf>) -> CollectorBoard {
        self.alert_state_dir = dir;
        self
    }

    pub fn allows(&self, identity: Option<&ProviderSubject>) -> bool {
        identity.is_some_and(|identity| self.admins.contains(identity))
    }

    pub fn subscribe_judgment(&self) -> tokio::sync::watch::Receiver<DaemonJudgment> {
        self.watcher.subscribe_judgment()
    }

    pub fn subscribe_notices(&self) -> tokio::sync::broadcast::Receiver<DaemonNotice> {
        self.watcher.subscribe()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum CollectorAccessState {
    Off,
    Denied,
    Allowed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CollectorAccess {
    pub access: CollectorAccessState,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CollectorStatusPage {
    pub judgment: DaemonJudgment,
    pub status: Option<CollectorStatus>,
    pub sent_at: Option<String>,
    pub received_at: Option<UnixSeconds>,
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/collector/access", get(access))
        .route("/api/collector/status", any(other_method).get(status))
        .route("/api/collector/coverage", any(other_method).get(coverage))
        .route("/api/collector/disk", any(other_method).get(disk))
}

#[derive(Debug, Clone)]
pub struct SessionIdentity(pub ProviderSubject);

fn identity_of(st: &AppState, session: Option<Extension<SessionIdentity>>) -> Option<ProviderSubject> {
    match session {
        Some(Extension(SessionIdentity(identity))) => Some(identity),
        None => st.system.account().signed_in_identity(),
    }
}

async fn other_method(State(st): State<Arc<AppState>>, session: Option<Extension<SessionIdentity>>, method: Method, uri: Uri) -> Response {
    match allowed_board(&st, session) {
        Ok(_) => ([(header::ALLOW, "GET,HEAD")], ApiFailure::new(ApiErrorCode::MethodNotAllowed, format!("{}에는 {method}를 쓸 수 없습니다", uri.path()))).into_response(),
        Err(failure) => failure.into_response(),
    }
}

fn allowed_board(st: &AppState, session: Option<Extension<SessionIdentity>>) -> Result<&CollectorBoard, ApiFailure> {
    let board = st.system.collector().ok_or_else(|| ApiFailure::new(ApiErrorCode::NotFound, "없는 경로입니다"))?;
    if board.allows(identity_of(st, session).as_ref()) {
        Ok(board)
    } else {
        Err(ApiFailure::new(ApiErrorCode::Forbidden, "수집 현황판을 볼 수 있는 계정이 아닙니다"))
    }
}

async fn access(State(st): State<Arc<AppState>>, session: Option<Extension<SessionIdentity>>) -> Json<CollectorAccess> {
    let access = match st.system.collector() {
        None => CollectorAccessState::Off,
        Some(board) if board.allows(identity_of(&st, session).as_ref()) => CollectorAccessState::Allowed,
        Some(_) => CollectorAccessState::Denied,
    };
    Json(CollectorAccess { access })
}

async fn status(State(st): State<Arc<AppState>>, session: Option<Extension<SessionIdentity>>) -> Result<Json<CollectorStatusPage>, ApiFailure> {
    Ok(Json(page_of(allowed_board(&st, session)?.watcher.view())))
}

fn page_of(view: DaemonView) -> CollectorStatusPage {
    let (status, sent_at, received_at) = match view.last_status {
        Some(received) => (Some(received.status), Some(received.sent_at), Some(received.received_at)),
        None => (None, None, None),
    };
    CollectorStatusPage { judgment: view.judgment, status, sent_at, received_at }
}

pub async fn read_status(socket: &Path, received_at: UnixSeconds) -> Result<CollectorStatusPage, AskFailure> {
    let exchange = async {
        let mut stream = BufReader::new(UnixStream::connect(socket).await.map_err(|_| AskFailure::Down)?);
        stream.get_mut().write_all(STATUS_REQUEST).await.map_err(|_| AskFailure::Down)?;
        let mut line = Vec::new();
        (&mut stream).take(MAX_LINE_BYTES as u64 + 1).read_until(b'\n', &mut line).await.map_err(|_| AskFailure::Down)?;
        if line.pop() != Some(b'\n') {
            return Err(AskFailure::Down);
        }
        match Line::parse(&line) {
            Line::Reply(Reply::Status(reply)) => Ok(CollectorStatusPage { judgment: DaemonJudgment::Healthy, status: Some(reply.status), sent_at: Some(reply.sent_at), received_at: Some(received_at) }),
            Line::Incompatible => Err(AskFailure::VersionMismatch),
            Line::Reply(Reply::Error(error)) if error.code == "unsupported_version" => Err(AskFailure::VersionMismatch),
            _ => Err(AskFailure::Refused),
        }
    };
    tokio::time::timeout(ASK_TIMEOUT, exchange).await.map_err(|_| AskFailure::Silent)?
}

pub async fn read_coverage(socket: &Path) -> Result<CollectorCoverage, AskFailure> {
    match watch::ask(socket, Question::Coverage).await? {
        Answer::Coverage(coverage) => Ok(coverage),
        Answer::Disk(_) => unreachable!("커버리지 질문에는 커버리지 답만 돌려준다"),
    }
}

pub async fn read_disk(socket: &Path) -> Result<CollectorDisk, AskFailure> {
    match watch::ask(socket, Question::Disk).await? {
        Answer::Disk(disk) => Ok(disk),
        Answer::Coverage(_) => unreachable!("디스크 질문에는 디스크 답만 돌려준다"),
    }
}

pub fn failure_message(failure: AskFailure) -> &'static str {
    match failure {
        AskFailure::Down => "감독 데몬이 꺼져 있습니다",
        AskFailure::Silent => "감독 데몬이 응답하지 않습니다",
        AskFailure::VersionMismatch => "감독 데몬과 형식 버전이 맞지 않습니다",
        AskFailure::Refused => "감독 데몬이 요청을 거절했습니다",
    }
}

fn unavailable(failure: AskFailure) -> ApiFailure {
    ApiFailure::new(ApiErrorCode::CollectorUnavailable, failure_message(failure))
}

async fn coverage(State(st): State<Arc<AppState>>, session: Option<Extension<SessionIdentity>>) -> Result<Json<CollectorCoverage>, ApiFailure> {
    read_coverage(&allowed_board(&st, session)?.socket).await.map(Json).map_err(unavailable)
}

async fn disk(State(st): State<Arc<AppState>>, session: Option<Extension<SessionIdentity>>) -> Result<Json<CollectorDisk>, ApiFailure> {
    read_disk(&allowed_board(&st, session)?.socket).await.map(Json).map_err(unavailable)
}

pub async fn run(st: Arc<AppState>) {
    let Some(board) = st.system.collector() else { return };
    let announced = board.telegram.clone().map(|telegram| (telegram, board.subscribe_judgment(), board.alert_state_dir.clone()));
    tokio::join!(watch::watch_forever(&board.socket, &board.watcher, &st.clock), fill_missing_subject(st.system.account()), announce_to_telegram(announced, st.clock.clone()));
}

fn server_market_context(clock: &Clock) -> MarketContext {
    let now = clock.now();
    let date: u32 = now.kst_date().yyyymmdd().parse().unwrap_or(0);
    let secs = now.kst_time_of_day().secs();
    let phase = if secs < 7 * 3600 + 20 * 60 {
        MarketPhase::OffHours
    } else if secs < 7 * 3600 + 55 * 60 {
        MarketPhase::MorningPrep
    } else if secs < 20 * 3600 + 5 * 60 {
        MarketPhase::Collecting
    } else if secs < 21 * 3600 + 30 * 60 {
        MarketPhase::AfterClose
    } else {
        MarketPhase::OffHours
    };
    MarketContext::new(date, phase, MarketObservation::Observed)
}

fn apply_judgment(pipeline: &AlertPipeline, judgment: DaemonJudgment, ctx: MarketContext) {
    let down_fp = crate::alert::Fingerprint::new(AlertSource::ServerWatch, AlertCode::DaemonDown, "supervise");
    let silent_fp = crate::alert::Fingerprint::new(AlertSource::ServerWatch, AlertCode::DaemonUnresponsive, "supervise");
    match judgment {
        DaemonJudgment::Down => {
            let event = AlertEvent::active(AlertSource::ServerWatch, AlertCode::DaemonDown, "supervise", "감독 데몬이 꺼져 있습니다", "상태 소켓(supervise.sock) 연결이 45초 이상 실패했습니다")
                .with_impact("실시간 수집 및 마감 정리가 중단됐을 수 있습니다")
                .with_action("systemctl --user status vally-collector && journalctl --user -u vally-collector -n 50");
            pipeline.emit(event, ctx);
        }
        DaemonJudgment::Unresponsive => {
            pipeline.retire_silently(&down_fp);
            let event = AlertEvent::active(AlertSource::ServerWatch, AlertCode::DaemonUnresponsive, "supervise", "감독 데몬이 응답하지 않습니다", "소켓 연결은 열려 있으나 하트비트가 15초 이상 끊겼습니다")
                .with_impact("감독 데몬이 멈췄거나 과부하 상태일 수 있습니다")
                .with_action("collector status --state ~/.local/state/vallythevally/collector");
            pipeline.emit(event, ctx);
        }
        DaemonJudgment::VersionMismatch => {
            pipeline.retire_silently(&down_fp);
            pipeline.retire_silently(&silent_fp);
        }
        DaemonJudgment::Healthy => {
            let down_ok = AlertEvent::resolved(AlertSource::ServerWatch, AlertCode::DaemonDown, "supervise", "감독 데몬 연결 복구", "상태 소켓이 다시 연결됐습니다");
            let silent_ok = AlertEvent::resolved(AlertSource::ServerWatch, AlertCode::DaemonUnresponsive, "supervise", "감독 데몬 응답 복구", "상태 소켓이 다시 응답하고 있습니다");
            pipeline.emit(down_ok, ctx);
            pipeline.emit(silent_ok, ctx);
        }
        DaemonJudgment::Checking => {}
    }
}

async fn announce_to_telegram(announced: Option<(Arc<Telegram>, tokio::sync::watch::Receiver<DaemonJudgment>, Option<PathBuf>)>, clock: Clock) {
    let Some((telegram, mut judgments, state_dir)) = announced else { return };
    let router = AlertRouter::single(Arc::new(TelegramSink::from_arc(telegram)));
    let store = state_dir.as_deref().map(|dir| StateStore::in_folder(dir, "server"));
    let pipeline = AlertPipeline::spawn(router, store, clock.clone());
    let mut tick = tokio::time::interval(Duration::from_secs(5));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let initial = *judgments.borrow_and_update();
    apply_judgment(&pipeline, initial, server_market_context(&clock));
    loop {
        tokio::select! {
            changed = judgments.changed() => {
                if changed.is_err() {
                    return;
                }
                let current = *judgments.borrow_and_update();
                apply_judgment(&pipeline, current, server_market_context(&clock));
            }
            _ = tick.tick() => {
                pipeline.tick(server_market_context(&clock));
            }
        }
    }
}

async fn fill_missing_subject(account: &crate::account::AccountState) {
    let mut sessions = account.subscribe_sessions();
    loop {
        sessions.borrow_and_update();
        let retry = account.is_signed_in_without_subject() && account.refresh().await.is_err();
        if retry {
            tokio::select! {
                _ = tokio::time::sleep(SUBJECT_RETRY) => {}
                changed = sessions.changed() => if changed.is_err() { return },
            }
        } else if sessions.changed().await.is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::watch::DaemonJudgment;
    use super::*;
    use crate::alert::MemorySink;
    use crate::clock::kst;

    async fn answering_daemon(socket: PathBuf) {
        const REPLIES: [&str; 2] = [include_str!("../../../collector/tests/fixtures/status/reply-status.json"), include_str!("../../../collector/tests/fixtures/status/reply-heartbeat.json")];
        let listener = tokio::net::UnixListener::bind(socket).unwrap();
        tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                tokio::spawn(async move {
                    let mut stream = BufReader::new(stream);
                    let mut request = String::new();
                    stream.read_line(&mut request).await.unwrap();
                    let replies = if request.contains("watch") { &REPLIES[..] } else { &REPLIES[..1] };
                    for reply in replies {
                        let line: serde_json::Value = serde_json::from_str(reply).unwrap();
                        stream.get_mut().write_all(format!("{line}\n").as_bytes()).await.unwrap();
                    }
                    std::future::pending::<()>().await;
                });
            }
        });
    }

    #[tokio::test]
    async fn a_single_status_question_gives_the_page_the_watching_connection_gives() {
        let dir = tempfile::Builder::new().prefix("cb").tempdir_in("/tmp").unwrap();
        let socket = dir.path().join("s.sock");
        answering_daemon(socket.clone()).await;
        let clock = Clock::fake(kst(domain::KstDate::new(2026, 11, 18).unwrap(), 9, 0, 0));
        let watcher = Arc::new(Watcher::new());
        let mut judgments = watcher.subscribe_judgment();
        let (watched, watching_socket, watching_clock) = (watcher.clone(), socket.clone(), clock.clone());
        let watching = tokio::spawn(async move { watch::watch_forever(&watching_socket, &watched, &watching_clock).await });
        judgments.wait_for(|judgment| *judgment == DaemonJudgment::Healthy).await.unwrap();
        let asked = read_status(&socket, UnixSeconds(clock.now().unix())).await.unwrap();
        assert_eq!(asked, page_of(watcher.view()));
        watching.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn brief_down_under_hysteresis_sends_nothing_and_sustained_down_recovers_with_duration() {
        let sink = Arc::new(MemorySink::new());
        let clock = Clock::fake(kst(domain::KstDate::new(2026, 11, 26).unwrap(), 9, 0, 0));
        let pipeline = AlertPipeline::spawn(AlertRouter::single(sink.clone()), None, clock.clone());
        let ctx = server_market_context(&clock);

        apply_judgment(&pipeline, DaemonJudgment::Down, ctx);
        tokio::time::sleep(Duration::from_secs(30)).await;
        pipeline.tick(server_market_context(&clock));
        apply_judgment(&pipeline, DaemonJudgment::Healthy, server_market_context(&clock));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(sink.messages().is_empty());

        apply_judgment(&pipeline, DaemonJudgment::Down, server_market_context(&clock));
        tokio::time::sleep(Duration::from_secs(45)).await;
        pipeline.tick(server_market_context(&clock));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(sink.messages().len(), 1);
        assert!(sink.messages()[0].html.contains("감독 데몬이 꺼져 있습니다"));

        tokio::time::sleep(Duration::from_secs(60)).await;
        apply_judgment(&pipeline, DaemonJudgment::Healthy, server_market_context(&clock));
        tokio::time::sleep(Duration::from_millis(50)).await;
        let sent = sink.messages();
        assert_eq!(sent.len(), 2);
        assert!(sent[1].html.contains("복구 완료") && sent[1].silent);
    }

    #[tokio::test(start_paused = true)]
    async fn brief_down_followed_by_version_mismatch_or_unresponsive_does_not_fire_false_daemon_down() {
        let sink = Arc::new(MemorySink::new());
        let clock = Clock::fake(kst(domain::KstDate::new(2026, 11, 26).unwrap(), 9, 0, 0));
        let pipeline = AlertPipeline::spawn(AlertRouter::single(sink.clone()), None, clock.clone());

        apply_judgment(&pipeline, DaemonJudgment::Down, server_market_context(&clock));
        tokio::time::sleep(Duration::from_secs(2)).await;
        apply_judgment(&pipeline, DaemonJudgment::VersionMismatch, server_market_context(&clock));
        tokio::time::sleep(Duration::from_secs(60)).await;
        pipeline.tick(server_market_context(&clock));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(sink.messages().is_empty(), "{:?}", sink.messages());

        apply_judgment(&pipeline, DaemonJudgment::Down, server_market_context(&clock));
        tokio::time::sleep(Duration::from_secs(2)).await;
        apply_judgment(&pipeline, DaemonJudgment::Unresponsive, server_market_context(&clock));
        tokio::time::sleep(Duration::from_secs(60)).await;
        pipeline.tick(server_market_context(&clock));
        tokio::time::sleep(Duration::from_millis(50)).await;
        let sent = sink.messages();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].html.contains("감독 데몬이 응답하지 않습니다") && !sent[0].html.contains("꺼져 있습니다"));
    }
}
