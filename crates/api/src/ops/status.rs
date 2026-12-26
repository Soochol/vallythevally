use std::sync::Arc;
use std::time::Duration;

use contract::ops::{OpsAccounts, OpsAssist, OpsAssistUsage, OpsBacktestQueue, OpsBoard, OpsBoardKind, OpsCell, OpsHubHealth, OpsReadClass, OpsReads, OpsRejections, OpsScreenerCopy, OpsSourcePhase, OpsStatus, OpsUpstream, OpsVisitorConnections};
use broker_io::market_source::health::HealthPhase;
use shared_data::DataKind;
use shared_reads::Reads;
use url::Url;

use super::collector::CollectorViews;
use super::single_flight::SingleFlight;
use super::trading_secs::trading_secs_between;
use crate::app::AppState;
use crate::read_limit::ReadClass;

pub const OPS_STATUS_CACHE_MS: i64 = 5_000;
const READ_CLASSES: [(ReadClass, OpsReadClass); 5] = [
    (ReadClass::Operator, OpsReadClass::Source),
    (ReadClass::Shared, OpsReadClass::Shared),
    (ReadClass::PatternSearch, OpsReadClass::PatternSearch),
    (ReadClass::Backtest, OpsReadClass::Backtest),
    (ReadClass::BacktestSweep, OpsReadClass::BacktestSweep),
];
const BOARDS: [(DataKind, OpsBoardKind); 10] = [
    (DataKind::Symbols, OpsBoardKind::Symbols),
    (DataKind::SnapshotKrx, OpsBoardKind::SnapshotKrx),
    (DataKind::SnapshotCombined, OpsBoardKind::SnapshotCombined),
    (DataKind::SnapshotNxt, OpsBoardKind::SnapshotNxt),
    (DataKind::Rankings, OpsBoardKind::Rankings),
    (DataKind::KiwoomThemes, OpsBoardKind::SourceThemes),
    (DataKind::IntradayThemes, OpsBoardKind::IntradayThemes),
    (DataKind::ViEvents, OpsBoardKind::ViEvents),
    (DataKind::MarketOverview, OpsBoardKind::MarketOverview),
    (DataKind::LivePrice, OpsBoardKind::LivePrice),
];

pub(crate) struct StatusBoard {
    http: reqwest::Client,
    collector: Arc<CollectorViews>,
    cache: SingleFlight<OpsStatus>,
}

impl StatusBoard {
    pub(super) fn new(collector: Arc<CollectorViews>, hub_timeout: Duration) -> Self {
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(hub_timeout)
            .build()
            .expect("루프백 HTTP 클라이언트");
        Self { http, collector, cache: SingleFlight::new() }
    }

    pub(crate) async fn current(self: &Arc<Self>, state: Arc<AppState>) -> Option<OpsStatus> {
        let now_ms = state.clock.now_ms();
        let board = self.clone();
        let gathering = state.clone();
        let gather = async move { board.gather(&gathering, now_ms).await };
        let (_, mut status) = self.cache.get(now_ms, |_| OPS_STATUS_CACHE_MS, gather).await?;
        status.accounts.limit = account_limit(&state).await;
        Some(status)
    }

    async fn gather(&self, state: &AppState, now_ms: i64) -> OpsStatus {
        let reads = state.shared_reads();
        let (hub, assist, screener_copy, accounts, account_limit, query_lanes) = tokio::join!(
            self.hub(state.operator_config().feed_health_url.as_ref()),
            assist(state, now_ms),
            screener_copy(reads),
            account_count(state),
            account_limit(state),
            self.collector.query_lanes(state)
        );
        OpsStatus {
            accounts: OpsAccounts { count: accounts.into(), limit: account_limit },
            reads: OpsReads {
                rejections: READ_CLASSES
                    .iter()
                    .map(|(class, shown)| OpsRejections { class: *shown, count: state.rejected_reads(*class) })
                    .chain([OpsRejections { class: OpsReadClass::ClientIp, count: state.admission.refused_requests() }])
                    .collect(),
                query_lanes: query_lanes.into(),
                backtest: reads.map(backtest_queue).into(),
            },
            shared_data: reads.map(boards).into(),
            screener_copy: OpsCell::Known(screener_copy),
            upstream: reads.and_then(upstream).into(),
            assist,
            hub: hub.map(|health| health.stats).into(),
            visitors: hub.and_then(visitors).into(),
            generated_at: now_ms.div_euclid(1000),
        }
    }

    async fn hub(&self, url: Option<&Url>) -> Option<OpsHubHealth> {
        let health = match self.http.get(url?.clone()).send().await.and_then(reqwest::Response::error_for_status) {
            Ok(response) => response.json::<OpsHubHealth>().await,
            Err(error) => Err(error),
        };
        health.inspect_err(|error| tracing::warn!(%error, "시세 노드 상태를 읽지 못했습니다")).ok()
    }
}

fn visitors(health: OpsHubHealth) -> Option<OpsVisitorConnections> {
    Some(OpsVisitorConnections { connections: health.visitor_connections?, limit: health.max_visitor_connections? })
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
    BOARDS
        .iter()
        .map(|(kind, shown)| {
            let written_at = reads.shared().age_secs(*kind, now).map(|age| now.plus_secs(-age));
            let trading_secs_since = written_at.filter(|_| *kind == DataKind::LivePrice).map(|at| trading_secs_between(at, now, |day| reads.trading_hours(day)));
            OpsBoard { kind: *shown, as_of: written_at.map(|at| at.unix()), trading_secs_since }
        })
        .collect()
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
    let path = path.to_owned();
    let modified_at = tokio::task::spawn_blocking(move || {
        std::fs::metadata(path)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
            .and_then(|since| i64::try_from(since.as_secs()).ok())
    })
    .await
    .ok()
    .flatten();
    let enabled = screener.is_configured();
    let generation = if enabled { screener.store_generation().await.ok() } else { None };
    OpsScreenerCopy { enabled, generation, modified_at }
}

async fn account_count(state: &AppState) -> Option<u32> {
    let count = state.store.account_count().await.inspect_err(|error| tracing::warn!(%error, "계정 수를 읽지 못했습니다")).ok()?;
    u32::try_from(count).ok()
}

async fn account_limit(state: &AppState) -> u32 {
    let settings = state.store.signup_settings().await.inspect_err(|error| tracing::warn!(%error, "가입 설정을 읽지 못했습니다")).unwrap_or_default();
    state.effective_max_accounts(settings)
}

async fn assist(state: &AppState, now_ms: i64) -> OpsAssist {
    let enabled = state.assist.enabled();
    if !enabled {
        return OpsAssist { enabled, today: OpsCell::Unknown, month: OpsCell::Unknown };
    }
    let (today, month) = tokio::join!(state.store.ai_budget(now_ms), state.store.ai_budget_month(now_ms));
    let unread = |error: &sqlx::Error| tracing::warn!(%error, "AI 보조 원장을 읽지 못했습니다");
    let today = today.inspect_err(unread).ok().map(|budget| OpsAssistUsage { calls: budget.calls, cost_micros: budget.cost_micros, held_micros: budget.held_micros });
    OpsAssist { enabled, today: today.into(), month: month.inspect_err(unread).ok().into() }
}
