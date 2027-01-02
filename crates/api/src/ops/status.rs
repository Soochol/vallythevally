use std::sync::Arc;

use contract::ops::{OpsAccounts, OpsAssist, OpsAssistUsage, OpsBacktestQueue, OpsBoard, OpsBoardKind, OpsCell, OpsConnectionUse, OpsHubHealth, OpsReadClass, OpsReads, OpsRejections, OpsScreenerCopy, OpsSourcePhase, OpsStatus, OpsStoryUse, OpsUpstream};
use broker_io::market_source::health::HealthPhase;
use shared_data::DataKind;
use shared_reads::Reads;

use super::collector::CollectorViews;
use super::single_flight::SingleFlight;
use super::trading_secs::trading_secs_between;
use crate::app::AppState;
use crate::read_limit::ReadClass;

pub const OPS_STATUS_CACHE_MS: i64 = 5_000;
const STORY_USE_DAYS: i64 = 30;
const MICROS_PER_DOLLAR: f64 = 1_000_000.0;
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
    collector: Arc<CollectorViews>,
    cache: SingleFlight<OpsStatus>,
}

impl StatusBoard {
    pub(super) fn new(collector: Arc<CollectorViews>) -> Self {
        Self { collector, cache: SingleFlight::new() }
    }

    pub(super) fn forget(&self) {
        self.cache.forget();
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
        let (hub, assist, screener_copy, accounts, account_limit, query_lanes, story_use) = tokio::join!(
            hub_health(state),
            assist(state, now_ms),
            screener_copy(reads),
            account_count(state),
            account_limit(state),
            self.collector.query_lanes(state),
            story_use(reads)
        );
        OpsStatus {
            accounts: OpsAccounts { count: accounts.into(), limit: account_limit },
            reads: OpsReads {
                rejections: read_rejections(state),
                query_lanes: query_lanes.into(),
                backtest: reads.map(backtest_queue).into(),
            },
            shared_data: reads.map(boards).into(),
            screener_copy: OpsCell::Known(screener_copy),
            upstream: reads.and_then(upstream).into(),
            assist,
            story_use: story_use.into(),
            hub: hub.map(|health| health.stats).into(),
            connections: hub.and_then(connections).into(),
            visitors: hub.and_then(visitors).into(),
            generated_at: now_ms.div_euclid(1000),
        }
    }
}

pub(super) fn read_rejections(state: &AppState) -> Vec<OpsRejections> {
    READ_CLASSES
        .iter()
        .map(|(class, shown)| OpsRejections { class: *shown, count: state.rejected_reads(*class) })
        .chain([OpsRejections { class: OpsReadClass::ClientIp, count: state.admission.refused_requests() }])
        .collect()
}

pub(super) async fn hub_health(state: &AppState) -> Option<OpsHubHealth> {
    state.hub_link.as_ref()?.health().await
}

pub(super) fn connections(health: OpsHubHealth) -> Option<OpsConnectionUse> {
    let rejected = health.rejected_connections?.saturating_add(health.rejected_visitor_connections?);
    Some(OpsConnectionUse { connections: health.connections?, limit: health.max_connections?, rejected })
}

pub(super) fn visitors(health: OpsHubHealth) -> Option<OpsConnectionUse> {
    Some(OpsConnectionUse { connections: health.visitor_connections?, limit: health.max_visitor_connections?, rejected: health.rejected_visitor_connections? })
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

async fn story_use(reads: Option<&Reads>) -> Option<Vec<OpsStoryUse>> {
    let reads = reads?;
    let first = reads.clock_now().plus_secs(-STORY_USE_DAYS * 86_400).kst_date();
    let calls = server::stock_stories::story_calls_since(reads.shared_dir(), first).await.inspect_err(|error| tracing::warn!(%error, "종목 이야기 사용량을 읽지 못했습니다")).ok()?;
    Some(
        calls
            .into_iter()
            .map(|day| OpsStoryUse { date: day.date, task: day.task, model: day.model, calls: day.calls, input_tokens: day.input_tokens, output_tokens: day.output_tokens, cost_micros: (day.usd * MICROS_PER_DOLLAR).round() as i64 })
            .collect(),
    )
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
    let (settings, today, month) = tokio::join!(state.assist.settings(&state.store), state.store.ai_budget(now_ms), state.store.ai_budget_month(now_ms));
    let settings = settings.inspect_err(|error| tracing::warn!(%error, "AI 보조 설정을 읽지 못했습니다")).ok();
    let unread = |error: &sqlx::Error| tracing::warn!(%error, "AI 보조 원장을 읽지 못했습니다");
    let today = today.inspect_err(unread).ok().map(|budget| OpsAssistUsage { calls: budget.calls, cost_micros: budget.cost_micros, held_micros: budget.held_micros });
    OpsAssist {
        enabled: settings.is_some_and(|settings| settings.enabled),
        daily_budget_micros: settings.map(|settings| settings.daily_budget_micros).into(),
        today: today.into(),
        month: month.inspect_err(unread).ok().into(),
    }
}
