use std::time::Duration;

use contract::ops::{OpsAccounts, OpsAssist, OpsAssistUsage, OpsBacktestQueue, OpsBoard, OpsBoardKind, OpsCell, OpsHubHealth, OpsHubStatus, OpsReadClass, OpsReads, OpsRejections, OpsScreenerCopy, OpsSourcePhase, OpsStatus, OpsUpstream};
use server::market_source::health::HealthPhase;
use server::shared_data::DataKind;
use shared_reads::Reads;
use tokio::sync::Mutex;
use url::Url;

use crate::app::AppState;
use crate::read_limit::ReadClass;

pub const OPS_STATUS_CACHE_MS: i64 = 5_000;
const HUB_TIMEOUT: Duration = Duration::from_secs(2);
const READ_CLASSES: [(ReadClass, OpsReadClass); 5] = [
    (ReadClass::Operator, OpsReadClass::Source),
    (ReadClass::Shared, OpsReadClass::Shared),
    (ReadClass::PatternSearch, OpsReadClass::PatternSearch),
    (ReadClass::Backtest, OpsReadClass::Backtest),
    (ReadClass::BacktestSweep, OpsReadClass::BacktestSweep),
];
const BOARDS: [(DataKind, OpsBoardKind); 9] = [
    (DataKind::Symbols, OpsBoardKind::Symbols),
    (DataKind::SnapshotKrx, OpsBoardKind::SnapshotKrx),
    (DataKind::SnapshotCombined, OpsBoardKind::SnapshotCombined),
    (DataKind::SnapshotNxt, OpsBoardKind::SnapshotNxt),
    (DataKind::Rankings, OpsBoardKind::Rankings),
    (DataKind::KiwoomThemes, OpsBoardKind::SourceThemes),
    (DataKind::IntradayThemes, OpsBoardKind::IntradayThemes),
    (DataKind::ViEvents, OpsBoardKind::ViEvents),
    (DataKind::MarketOverview, OpsBoardKind::MarketOverview),
];

pub(crate) struct StatusBoard {
    http: reqwest::Client,
    cached: Mutex<Option<(i64, OpsStatus)>>,
}

impl StatusBoard {
    pub(crate) fn new() -> Self {
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(HUB_TIMEOUT)
            .build()
            .expect("루프백 HTTP 클라이언트");
        Self { http, cached: Mutex::new(None) }
    }

    pub(crate) async fn current(&self, state: &AppState) -> OpsStatus {
        let mut cached = self.cached.lock().await;
        let now_ms = state.clock.now_ms();
        if let Some((at_ms, status)) = cached.as_ref()
            && (0..OPS_STATUS_CACHE_MS).contains(&(now_ms - at_ms))
        {
            return status.clone();
        }
        let status = self.gather(state, now_ms).await;
        *cached = Some((now_ms, status.clone()));
        status
    }

    async fn gather(&self, state: &AppState, now_ms: i64) -> OpsStatus {
        let reads = state.shared_reads();
        let (hub, assist, screener_copy) = tokio::join!(self.hub(state.operator_config().feed_health_url.as_ref()), assist(state, now_ms), screener_copy(reads));
        OpsStatus {
            accounts: OpsAccounts { count: OpsCell::Unknown, limit: state.max_accounts() },
            reads: OpsReads {
                rejections: READ_CLASSES.iter().map(|(class, shown)| OpsRejections { class: *shown, count: state.rejected_reads(*class) }).collect(),
                query_lanes: OpsCell::Unknown,
                backtest: reads.map(backtest_queue).into(),
            },
            shared_data: reads.map(boards).into(),
            screener_copy: OpsCell::Known(screener_copy),
            upstream: reads.and_then(upstream).into(),
            assist,
            hub: hub.into(),
            generated_at: now_ms.div_euclid(1000),
        }
    }

    async fn hub(&self, url: Option<&Url>) -> Option<OpsHubStatus> {
        let health = match self.http.get(url?.clone()).send().await.and_then(reqwest::Response::error_for_status) {
            Ok(response) => response.json::<OpsHubHealth>().await,
            Err(error) => Err(error),
        };
        health.inspect_err(|error| tracing::warn!(%error, "시세 노드 상태를 읽지 못했습니다")).ok().map(|health| health.stats)
    }
}

fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

fn backtest_queue(reads: &Reads) -> OpsBacktestQueue {
    let service = reads.backtest_service();
    OpsBacktestQueue { running: count(service.running_count()), waiting: count(service.waiting_count()) }
}

fn boards(reads: &Reads) -> Vec<OpsBoard> {
    let now = reads.clock_now();
    BOARDS.iter().map(|(kind, shown)| OpsBoard { kind: *shown, as_of: reads.shared().age_secs(*kind, now).map(|age| now.unix() - age) }).collect()
}

fn upstream(reads: &Reads) -> Option<OpsUpstream> {
    let (phase, observed_at) = reads.source_phase()?;
    let phase = match phase {
        HealthPhase::Up => OpsSourcePhase::Up,
        HealthPhase::Suspect => OpsSourcePhase::Suspect,
        HealthPhase::Outage => OpsSourcePhase::Outage,
        HealthPhase::Probing => OpsSourcePhase::Probing,
        HealthPhase::Recovering => OpsSourcePhase::Recovering,
    };
    Some(OpsUpstream { phase, observed_at })
}

async fn screener_copy(reads: Option<&Reads>) -> OpsScreenerCopy {
    let Some((screener, path)) = reads.and_then(Reads::screener_copy) else {
        return OpsScreenerCopy { enabled: false, generation: None, modified_at: None };
    };
    let modified_at = std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|since| i64::try_from(since.as_secs()).ok());
    let enabled = screener.is_configured();
    let generation = if enabled { screener.store_generation().await.ok() } else { None };
    OpsScreenerCopy { enabled, generation, modified_at }
}

async fn assist(state: &AppState, now_ms: i64) -> OpsAssist {
    let enabled = state.assist.enabled();
    let today = if enabled {
        state
            .store
            .ai_budget(now_ms)
            .await
            .inspect_err(|error| tracing::warn!(%error, "AI 보조 원장을 읽지 못했습니다"))
            .ok()
            .map(|budget| OpsAssistUsage { calls: budget.calls, cost_micros: budget.cost_micros, held_micros: budget.held_micros })
    } else {
        None
    };
    OpsAssist { enabled, today: today.into(), month: OpsCell::Unknown }
}
