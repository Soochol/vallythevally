use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstDate, KstTime, Price, StockCode, Symbol};
use futures::future::join_all;

use super::broker_book::{build_broker_book, build_broker_book_from_live, live_queries_for};
use super::derived::{StockCatalog, host_store_snapshot, not_prepared, parse_scope};
use super::disclosures::build_disclosure_radar;
use super::dto::{MarketOverviewBrokerBook, MarketOverviewPart, MarketOverviewPhase, MarketOverviewProCard, MarketOverviewScope};
use super::rrg::{RrgInputs, build_rrg};
use super::sector_rrg::SectorDailyCloses;
use super::session::{board_matches_day, observation_day, phase_at};
use super::{OverviewHost, host_trading_days};
use super::snapshot_store::{PersistParams, SnapshotMetric, SnapshotScope, load_snapshot, persist_snapshot};
use crate::api::{self, ApiErrorCode, SymbolCode, UnixSeconds};
use crate::financials::store::MarketDisclosure;
use crate::http::{ApiFailure, AppState};
use crate::kiwoom_themes::{StoredCatalog, StoredTheme};
use crate::market_source::Priority;
use crate::market_source::rankings::condition_key;
use crate::shared_data::{DataKind, IntradayThemesBody, Loaded, MergedRankings, OverviewBody, SharedRankingRow, SnapshotBody};

pub struct ProInputs<'a> {
    pub now: KstTime,
    pub scope: MarketOverviewScope,
    pub phase: MarketOverviewPhase,
    pub combined: Option<&'a Loaded<SnapshotBody>>,
    pub overview_board: Option<&'a Loaded<OverviewBody>>,
    pub intraday_themes: Option<&'a Loaded<IntradayThemesBody>>,
    pub themes_catalog: Option<&'a StoredCatalog>,
    pub rankings: Option<&'a MergedRankings>,
    pub disclosures: Option<&'a [MarketDisclosure]>,
    pub catalog: &'a StockCatalog,
    pub closes: &'a HashMap<StockCode, Vec<(KstDate, Price)>>,
    pub sector_closes: &'a SectorDailyCloses,
    pub latest_day: Option<KstDate>,
    pub trading_days: &'a [KstDate],
}

fn live_rates_of(combined: Option<&Loaded<SnapshotBody>>, latest_day: Option<KstDate>) -> HashMap<StockCode, f64> {
    let Some(loaded) = combined else {
        return HashMap::new();
    };
    if let (Some(snapshot_day), Some(last)) = (KstDate::parse_yyyymmdd(&loaded.header.observation_date), latest_day)
        && snapshot_day < last
    {
        return HashMap::new();
    }
    let mut rates = HashMap::with_capacity(loaded.body.stocks.len());
    for row in &loaded.body.stocks {
        if row.base_won == 0 || row.current_won == 0 {
            continue;
        }
        if let Ok(code) = StockCode::parse(&row.code) {
            let rate = (row.current_won as f64 - row.base_won as f64) / row.base_won as f64 * 100.0;
            if rate.is_finite() {
                rates.insert(code, rate);
            }
        }
    }
    rates
}

fn latest_received_at(inputs: &ProInputs<'_>) -> Option<UnixSeconds> {
    let combined_ts = inputs.combined.map(|loaded| loaded.header.as_of);
    let overview_ts = inputs.overview_board.map(|loaded| loaded.header.as_of);
    let themes_ts = inputs.intraday_themes.map(|loaded| loaded.header.as_of);
    let rankings_ts = inputs
        .rankings
        .and_then(|merged| merged.parts.iter().map(|part| part.as_of).max());
    [combined_ts, overview_ts, themes_ts, rankings_ts]
        .into_iter()
        .flatten()
        .max()
        .map(UnixSeconds)
}

pub fn derive_pro_card(inputs: &ProInputs<'_>) -> MarketOverviewProCard {
    let live_rates = live_rates_of(inputs.combined, inputs.latest_day);
    let rrg = match build_rrg(&RrgInputs {
        scope: inputs.scope,
        catalog: inputs.catalog,
        closes: inputs.closes,
        latest_day: inputs.latest_day,
        trading_days: inputs.trading_days,
        combined: inputs.combined,
        live_rates: &live_rates,
        themes_catalog: inputs.themes_catalog,
        intraday_themes: inputs.intraday_themes,
        overview_board: inputs.overview_board,
        sector_closes: inputs.sector_closes,
    }) {
        Some(value) => MarketOverviewPart::Ok { value },
        None => not_prepared("테마 구성종목과 일봉 자료가 없어 RRG 궤적을 계산할 수 없습니다"),
    };
    let broker_book = match build_broker_book(inputs.rankings, inputs.scope, &live_rates) {
        Some(value) => MarketOverviewPart::Ok { value },
        None => not_prepared("공용 순위 자료가 없어 호가 압력과 외국인·프로그램 집중도를 계산할 수 없습니다"),
    };
    let disclosures = match build_disclosure_radar(inputs.disclosures, inputs.now.kst_date(), inputs.scope, inputs.catalog, &live_rates) {
        Some(value) => MarketOverviewPart::Ok { value },
        None => not_prepared("재무 DB에 공시 자료가 없어 핵심 공시 레이더를 만들 수 없습니다"),
    };
    MarketOverviewProCard {
        scope: inputs.scope,
        phase: inputs.phase,
        received_at: latest_received_at(inputs),
        rrg,
        broker_book,
        disclosures,
    }
}

fn max_unix(a: Option<UnixSeconds>, b: Option<UnixSeconds>) -> Option<UnixSeconds> {
    match (a, b) {
        (Some(x), Some(y)) => Some(UnixSeconds(x.0.max(y.0))),
        (Some(x), None) => Some(x),
        (None, Some(y)) => Some(y),
        (None, None) => None,
    }
}

fn broker_book_source_day(rankings: Option<&MergedRankings>, fallback: KstDate) -> KstDate {
    rankings
        .and_then(|merged| KstDate::parse_yyyymmdd(&merged.observation_date))
        .unwrap_or(fallback)
}

struct ProSnapshotSync<'a> {
    scope: MarketOverviewScope,
    now: KstTime,
    market_phase: MarketOverviewPhase,
    rankings: Option<&'a MergedRankings>,
}

async fn apply_pro_snapshots<H: OverviewHost + ?Sized>(host: &H, ctx: &ProSnapshotSync<'_>, card: &mut MarketOverviewProCard) {
    let ProSnapshotSync { scope, now, market_phase, rankings } = *ctx;
    let today = observation_day(now);
    let scope_key = SnapshotScope::from_scope(scope);
    match &mut card.broker_book {
        MarketOverviewPart::Ok { value } => {
            let source_day = broker_book_source_day(rankings, today);
            let mut to_save = value.clone();
            to_save.snapshot_day = None;
            persist_snapshot(
                host.overview_snapshots(),
                &host.overview_book().snapshot_throttle,
                PersistParams { metric: SnapshotMetric::BrokerBook, scope: scope_key, trading_day: source_day, now, phase: market_phase, force: false },
                &to_save,
            )
            .await;
            if source_day < today {
                value.snapshot_day = Some(api::KstDate(source_day));
            }
        }
        MarketOverviewPart::Failed { error } if error.code == ApiErrorCode::NotPrepared => {
            if let Some(stored) = load_snapshot::<MarketOverviewBrokerBook>(host.overview_snapshots(), SnapshotMetric::BrokerBook, scope_key).await {
                let mut value = stored.value;
                value.snapshot_day = Some(api::KstDate(stored.trading_day));
                card.broker_book = MarketOverviewPart::Ok { value };
                card.received_at = max_unix(card.received_at, Some(UnixSeconds(stored.saved_at)));
            }
        }
        MarketOverviewPart::Failed { .. } => {}
    }
}

async fn fetch_live_broker_book(
    st: &AppState,
    scope: MarketOverviewScope,
    live_rates: &HashMap<StockCode, f64>,
    priority: Priority,
) -> Option<(MarketOverviewBrokerBook, i64)> {
    let picked = st.route.rankings();
    let queries = live_queries_for(scope);
    let calls = queries.into_iter().map(|query| {
        let source = picked.source.clone();
        let rankings = &st.rankings;
        let clock = &st.clock;
        async move {
            let key = condition_key(&query);
            let served = rankings.serve(source, query, 1, priority, clock).await.ok()?;
            let rows: Vec<SharedRankingRow> = served
                .pages
                .first()
                .map(|page| {
                    page.iter()
                        .map(|row| SharedRankingRow {
                            code: SymbolCode(Symbol::Stock(row.code).as_wire()),
                            name: row.name.clone(),
                            price: row.price,
                            change_rate: row.change_rate,
                            figures: row.figures.clone(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some((key, rows, served.fetched_at.unix()))
        }
    });
    let results = join_all(calls).await;
    let mut by_key: HashMap<String, Vec<SharedRankingRow>> = HashMap::new();
    let mut latest_ts: Option<i64> = None;
    for (key, rows, fetched_at) in results.into_iter().flatten() {
        latest_ts = Some(latest_ts.map_or(fetched_at, |prev| prev.max(fetched_at)));
        by_key.insert(key, rows);
    }
    let book = build_broker_book_from_live(&by_key, scope, live_rates)?;
    Some((book, latest_ts.unwrap_or_else(|| st.clock.now().unix())))
}

pub(crate) async fn capture_pro_snapshots(st: &AppState, now: KstTime, force: bool) {
    let today = observation_day(now);
    let expected_day = today.yyyymmdd();
    let (today_open, obs_open) = host_trading_days(st, now).await;
    let allow_previous_day = !obs_open;
    let rankings = st
        .shared_data
        .is_ready(DataKind::Rankings)
        .then(|| st.shared_data.rankings.current())
        .flatten()
        .filter(|merged| board_matches_day(&merged.observation_date, &expected_day, allow_previous_day));
    if rankings.is_none() {
        return;
    }
    let combined = st
        .shared_data
        .is_ready(DataKind::SnapshotCombined)
        .then(|| st.shared_data.snapshot_combined.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, allow_previous_day));
    let live_rates = live_rates_of(combined.as_deref(), None);
    let market_phase = phase_at(now, today_open);
    for scope in [MarketOverviewScope::All, MarketOverviewScope::Kospi, MarketOverviewScope::Kosdaq] {
        let scope_key = SnapshotScope::from_scope(scope);
        if let Some(book) = build_broker_book(rankings.as_deref(), scope, &live_rates) {
            let source_day = broker_book_source_day(rankings.as_deref(), today);
            persist_snapshot(
                &st.db,
                &st.market_overview.snapshot_throttle,
                PersistParams { metric: SnapshotMetric::BrokerBook, scope: scope_key, trading_day: source_day, now, phase: market_phase, force },
                &book,
            )
            .await;
        }
    }
}

pub async fn pro<H: OverviewHost>(
    State(host): State<Arc<H>>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<MarketOverviewProCard>, ApiFailure> {
    pro_card(host.as_ref(), &query).await
}

pub async fn pro_card<H: OverviewHost + ?Sized>(
    host: &H,
    query: &HashMap<String, String>,
) -> Result<Json<MarketOverviewProCard>, ApiFailure> {
    let scope = parse_scope(query)?;
    let now = host.overview_clock().now();
    let (today_open, obs_open) = host_trading_days(host, now).await;
    let market_phase = phase_at(now, today_open);
    let shared_data = host.overview_shared();
    let store_snapshot = host_store_snapshot(host).await;
    let directory = host.overview_symbols().updates().borrow().clone();
    let fallback_catalog;
    let catalog = if !store_snapshot.catalog.is_empty() {
        &store_snapshot.catalog
    } else if let Some(directory) = directory.as_deref() {
        fallback_catalog = StockCatalog::from_directory(directory);
        &fallback_catalog
    } else {
        &store_snapshot.catalog
    };
    let expected_day = observation_day(now).yyyymmdd();
    let allow_previous_day = !obs_open;
    let combined = shared_data
        .is_ready(DataKind::SnapshotCombined)
        .then(|| shared_data.snapshot_combined.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, allow_previous_day));
    let overview_board = shared_data
        .is_ready(DataKind::MarketOverview)
        .then(|| shared_data.market_overview.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, allow_previous_day));
    let intraday_themes = shared_data
        .is_ready(DataKind::IntradayThemes)
        .then(|| shared_data.intraday_themes.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, allow_previous_day));
    let themes_catalog = host.overview_catalog().latest().or_else(|| {
        shared_data.is_ready(DataKind::KiwoomThemes).then(|| shared_data.kiwoom_themes.current()).flatten().map(|loaded| {
            Arc::new(StoredCatalog {
                date: loaded.header.observation_date.clone(),
                collected_at: loaded.header.as_of,
                themes: loaded
                    .body
                    .themes
                    .iter()
                    .map(|theme| StoredTheme { code: theme.code.clone(), name: theme.name.clone(), members: theme.members.clone() })
                    .collect(),
            })
        })
    });
    let rankings = shared_data
        .is_ready(DataKind::Rankings)
        .then(|| shared_data.rankings.current())
        .flatten()
        .filter(|merged| board_matches_day(&merged.observation_date, &expected_day, allow_previous_day));
    let disclosures = host.overview_book().load_market_disclosures().await;
    let sector_closes = host.overview_book().load_sector_daily_closes(shared_data.dir()).await;
    let mut card = derive_pro_card(&ProInputs {
        now,
        scope,
        phase: market_phase,
        combined: combined.as_deref(),
        overview_board: overview_board.as_deref(),
        intraday_themes: intraday_themes.as_deref(),
        themes_catalog: themes_catalog.as_deref(),
        rankings: rankings.as_deref(),
        disclosures: disclosures.as_deref().map(Vec::as_slice),
        catalog,
        closes: &store_snapshot.closes,
        sector_closes: sector_closes.as_ref(),
        latest_day: store_snapshot.latest_day,
        trading_days: &store_snapshot.trading_days,
    });
    if matches!(&card.broker_book, MarketOverviewPart::Failed { error } if error.code == ApiErrorCode::NotPrepared)
        && let Some(st) = host.operator_sources()
    {
        let live_rates = live_rates_of(combined.as_deref(), store_snapshot.latest_day);
        if let Some((book, fetched_at)) = fetch_live_broker_book(st, scope, &live_rates, Priority::Screen).await {
            card.broker_book = MarketOverviewPart::Ok { value: book };
            card.received_at = max_unix(card.received_at, Some(UnixSeconds(fetched_at)));
        }
    }
    apply_pro_snapshots(
        host,
        &ProSnapshotSync {
            scope,
            now,
            market_phase,
            rankings: rankings.as_deref(),
        },
        &mut card,
    )
    .await;
    Ok(Json(card))
}
