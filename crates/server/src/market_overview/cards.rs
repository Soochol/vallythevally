use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstDate, KstTime, StockCode, Symbol, SymbolKind};

use super::dto::*;
use super::futures_days::FuturesDayRecord;
use crate::shared_data::flow_days::FlowDayRecord;
use super::samples::{Sample, SampleValue};
use super::sector_taxonomy::filter_sectors_card;
use super::session::{FUTURES_OPENS, FUTURES_TALLY_CLOSES, FUTURES_TRADING_ENDS, observation_day, phase_at};
use super::shared;
use super::snapshot_store::{PersistParams, SnapshotMetric, SnapshotScope, load_snapshot, persist_snapshot};
use super::{IndexInvestorEntry, IndexQuoteSnapshot, MarketOverview, OverviewHost, futures_flow_source, host_is_trading_day, overview_source};
use crate::api::{self, ApiErrorBody, ApiErrorCode, ApiErrorReason, Broker, LinkClosure, Market};
use crate::bars::BarError;
use crate::clock::Clock;
use crate::http::{ApiFailure, AppState, Lookup, feature_symbol_list};
use crate::market_source::{GenerationTicket, IndexFutures, IndexLevel, MarketIndexSnapshot, OverviewSource, Priority, SectorFlow, SourceError, StreakColumn, StreakRow, StreakSide, TradingDay, protocol};
use crate::shared_data::{DataKind, SharedData};
use crate::symbols::Directory;

const DEFAULT_PERIOD: MarketOverviewPeriod = MarketOverviewPeriod::Days20;

pub struct CardEnv<'a> {
    pub source: &'a dyn OverviewSource,
    pub broker: Broker,
    pub clock: &'a Clock,
    pub priority: Priority,
    pub book: &'a MarketOverview,
    pub futures_days: Option<&'a [FuturesDayRecord]>,
    pub is_trading_day: bool,
}

pub type StreakFilter<'a> = Result<&'a (dyn Fn(&StreakRow) -> bool + Sync), ApiErrorBody>;

pub struct Params {
    pub(crate) market: Market,
    pub(crate) period: MarketOverviewPeriod,
}

impl Params {
    pub(crate) fn parse(query: &HashMap<String, String>) -> Result<Params, ApiFailure> {
        let market = match query.get("market").map(String::as_str) {
            Some("kospi") => Market::Kospi,
            Some("kosdaq") => Market::Kosdaq,
            Some(other) => return Err(ApiFailure::bad_request(format!("market은 kospi나 kosdaq입니다: {other}"))),
            None => return Err(ApiFailure::bad_request("market이 없습니다")),
        };
        let period = match query.get("period").map(String::as_str) {
            None => DEFAULT_PERIOD,
            Some("5") => MarketOverviewPeriod::Days5,
            Some("20") => MarketOverviewPeriod::Days20,
            Some("60") => MarketOverviewPeriod::Days60,
            Some("120") => MarketOverviewPeriod::Days120,
            Some("1y") => MarketOverviewPeriod::Year1,
            Some("3y") => MarketOverviewPeriod::Year3,
            Some("5y") => MarketOverviewPeriod::Year5,
            Some(other) => return Err(ApiFailure::bad_request(format!("period는 5, 20, 60, 120, 1y, 3y, 5y입니다: {other}"))),
        };
        Ok(Params { market, period })
    }
}

struct Answers {
    latest: Option<KstTime>,
    source: Broker,
}

impl Answers {
    fn new(source: Broker) -> Answers {
        Answers { latest: None, source }
    }

    async fn ask<T>(&mut self, env: &CardEnv<'_>, call: impl Future<Output = Result<T, SourceError>>) -> Result<T, ApiErrorBody> {
        match call.await {
            Ok(value) => {
                self.latest = Some(env.clock.now());
                Ok(value)
            }
            Err(e) => Err(failed(env.clock, e)),
        }
    }

    fn context(&self, env: &CardEnv<'_>, market: Market) -> MarketOverviewContext {
        self.context_with_phase(market, phase_at(env.clock.now(), env.is_trading_day))
    }

    fn context_with_phase(&self, market: Market, current_phase: MarketOverviewPhase) -> MarketOverviewContext {
        MarketOverviewContext { market, phase: current_phase, received_at: self.latest.map(|t| api::UnixSeconds(t.unix())), source: self.source }
    }
}

fn failed(clock: &Clock, error: SourceError) -> ApiErrorBody {
    Lookup::MarketOverview.failure(BarError::from(error), clock.now()).into_body()
}

fn part<T>(result: Result<T, ApiErrorBody>) -> MarketOverviewPart<T> {
    match result {
        Ok(value) => MarketOverviewPart::Ok { value },
        Err(error) => MarketOverviewPart::Failed { error },
    }
}

fn env_of<'a>(
    st: &'a AppState,
    picked: &'a crate::market_source::route::Picked<dyn OverviewSource>,
    futures_days: Option<&'a [FuturesDayRecord]>,
    is_trading_day: bool,
) -> CardEnv<'a> {
    CardEnv { source: picked.source.as_ref(), broker: picked.broker, clock: &st.clock, priority: Priority::Screen, book: &st.market_overview, futures_days, is_trading_day }
}

fn unsupported_futures_error() -> ApiErrorBody {
    ApiErrorBody {
        code: ApiErrorCode::BadRequest,
        message: "지수선물 자료를 준비 중입니다".to_owned(),
        reason: Some(ApiErrorReason::UnsupportedBySource),
        retry_at: None,
        manual_action_required: false,
        link_closure: LinkClosure::NotClosed,
    }
}

async fn local_futures_days(st: &AppState) -> Option<Arc<Vec<FuturesDayRecord>>> {
    let collected = st.shared_data.futures_days.current();
    if st.shared_data.is_enabled() || collected.is_some() {
        return collected;
    }
    futures_flow_source(st)?;
    let root = st.market_overview.futures_days_root()?;
    let board = st.market_overview.local_futures_days();
    if let Err(e) = tokio::task::spawn_blocking(move || board.poll(&root)).await {
        tracing::error!(error = %e, "지수선물 일별 원장 읽기 작업이 멈췄습니다");
    }
    st.market_overview.local_futures_days().current()
}

struct NxtPreMarketSummary {
    as_of: i64,
    trade_value_eok: f64,
    breadth: MarketOverviewBreadth,
}

fn matches_market(market: domain::Market, wanted: Market) -> bool {
    matches!((market, wanted), (domain::Market::Kospi, Market::Kospi) | (domain::Market::Kosdaq, Market::Kosdaq))
}

fn nxt_premarket_summary(shared: &SharedData, directory: Option<&Directory>, now: KstTime, market: Market) -> Option<NxtPreMarketSummary> {
    let directory = directory?;
    let nxt = shared.is_ready(DataKind::SnapshotNxt).then(|| shared.snapshot_nxt.current()).flatten()?;
    let expected_day = observation_day(now).yyyymmdd();
    if nxt.header.observation_date != expected_day {
        return None;
    }
    let mut trade_million_won: u128 = 0;
    let mut rising = 0u32;
    let mut flat = 0u32;
    let mut falling = 0u32;
    for row in &nxt.body.stocks {
        let Ok(code) = StockCode::parse(&row.code) else { continue };
        let Some(info) = directory.get(Symbol::Stock(code)) else { continue };
        if !matches_market(info.market, market) {
            continue;
        }
        trade_million_won = trade_million_won.saturating_add(u128::from(row.traded_million_won));
        if matches!(info.kind, SymbolKind::Etf | SymbolKind::Etn) || row.base_won == 0 || row.current_won == 0 {
            continue;
        }
        match row.current_won.cmp(&row.base_won) {
            std::cmp::Ordering::Greater => rising += 1,
            std::cmp::Ordering::Equal => flat += 1,
            std::cmp::Ordering::Less => falling += 1,
        }
    }
    let breadth_stocks = rising + flat + falling;
    if breadth_stocks == 0 && trade_million_won == 0 {
        return None;
    }
    let breadth = if breadth_stocks > 0 {
        MarketOverviewBreadth { rising: Some(rising), flat: Some(flat), falling: Some(falling), upper_limit: None, lower_limit: None }
    } else {
        MarketOverviewBreadth { rising: None, flat: None, falling: None, upper_limit: None, lower_limit: None }
    };
    Some(NxtPreMarketSummary {
        as_of: nxt.header.as_of,
        trade_value_eok: trade_million_won as f64 / MILLION_WON_PER_EOK,
        breadth,
    })
}

fn max_received_at(current: Option<api::UnixSeconds>, candidate: i64) -> Option<api::UnixSeconds> {
    Some(match current {
        Some(existing) => api::UnixSeconds(existing.0.max(candidate)),
        None => api::UnixSeconds(candidate),
    })
}

fn clear_stale_premarket_investors(card: &mut MarketOverviewIndexCard) {
    if matches!(card.investors, Some(MarketOverviewPart::Ok { value: Some(_) })) {
        card.investors = Some(MarketOverviewPart::Ok { value: None });
    }
}

pub(crate) fn apply_premarket_index(card: &mut MarketOverviewIndexCard, shared: &SharedData, directory: Option<&Directory>, now: KstTime) {
    if card.context.phase != MarketOverviewPhase::PreMarket {
        return;
    }
    clear_stale_premarket_investors(card);
    let MarketOverviewPart::Ok { value } = &mut card.index else {
        return;
    };
    let Some(summary) = nxt_premarket_summary(shared, directory, now, card.context.market) else {
        return;
    };
    value.trade_value_eok = summary.trade_value_eok;
    value.breadth = summary.breadth;
    value.basis = Some(MarketOverviewBasis::NxtPreMarket);
    card.context.received_at = max_received_at(card.context.received_at, summary.as_of);
}

pub(crate) fn apply_premarket_nxt_turnover(card: &mut MarketOverviewTurnoverCard, shared: &SharedData, directory: Option<&Directory>, now: KstTime) {
    if card.context.phase != MarketOverviewPhase::PreMarket {
        return;
    }
    let MarketOverviewPart::Ok { value: days } = &mut card.days else {
        return;
    };
    let Some(summary) = nxt_premarket_summary(shared, directory, now, card.context.market) else {
        return;
    };
    if summary.trade_value_eok <= 0.0 {
        return;
    }
    let today = observation_day(now);
    if let Some(last) = days.last_mut().filter(|last| last.date.0 == today) {
        last.trade_value_eok = summary.trade_value_eok;
    } else if days.last().is_none_or(|last| last.date.0 < today) {
        days.push(MarketOverviewTurnoverDay { date: api::KstDate(today), trade_value_eok: summary.trade_value_eok });
        if days.len() > card.period.days() {
            days.remove(0);
        }
    }
    card.basis = Some(MarketOverviewBasis::NxtPreMarket);
    card.context.received_at = max_received_at(card.context.received_at, summary.as_of);
}

pub async fn index(State(st): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketOverviewIndexCard>, ApiFailure> {
    let params = Params::parse(&query)?;
    let mut card = match shared::answer(&st, params.market, "지수 칸", |cards| cards.index.as_ref(), |card| &mut card.context).await {
        Some(Json(card)) => card,
        None => {
            let picked = overview_source(&st);
            let is_trading_day = host_is_trading_day(st.as_ref(), st.clock.now().kst_date()).await;
            index_card(&env_of(&st, &picked, None, is_trading_day), params.market).await
        }
    };
    let directory = st.symbols.updates().borrow().clone();
    apply_premarket_index(&mut card, &st.shared_data, directory.as_deref(), st.clock.now());
    Ok(Json(card))
}

pub async fn index_card(env: &CardEnv<'_>, market: Market) -> MarketOverviewIndexCard {
    let started = env.book.ticket();
    let requested_at = env.clock.now();
    let requested_phase = phase_at(requested_at, env.is_trading_day);
    let (mut index_answers, mut investor_answers) = (Answers::new(env.broker), Answers::new(env.broker));
    let (index_result, investors_result) = tokio::join!(
        index_answers.ask(env, env.source.index(market, env.priority)),
        index_investors(env, market, started, &mut investor_answers),
    );
    if let Ok(snapshot) = &index_result {
        let completed_at = env.clock.now();
        let completed_phase = phase_at(completed_at, env.is_trading_day);
        if requested_phase == completed_phase {
            env.book.cache_index_quote(
                completed_at,
                completed_phase,
                env.broker,
                market,
                IndexQuoteSnapshot {
                    level: snapshot.whole.level,
                    change_rate: snapshot.whole.change_rate,
                    trade_value_eok: snapshot.whole.trade_value_eok,
                },
                started,
            );
        }
    }
    let index = part(index_result.map(index_dto));
    let investors = Some(part(investors_result));
    let latest = index_answers.latest.max(investor_answers.latest);
    MarketOverviewIndexCard { context: Answers { latest, source: env.broker }.context(env, market), index, investors }
}

async fn index_investors(
    env: &CardEnv<'_>,
    market: Market,
    started: GenerationTicket,
    answers: &mut Answers,
) -> Result<Option<MarketOverviewInvestorFlow>, ApiErrorBody> {
    let now = env.clock.now();
    let requested_phase = phase_at(now, env.is_trading_day);
    if requested_phase == MarketOverviewPhase::PreMarket {
        return Ok(None);
    }
    if let Some((flow, fetched_at)) = env.book.cached_index_investors(now, requested_phase, env.broker, market) {
        answers.latest = Some(fetched_at);
        return Ok(Some(flow));
    }
    let net = answers.ask(env, env.source.intraday_investors(market, now, env.priority)).await?;
    let flow = net.map(|row| MarketOverviewInvestorFlow {
        individual_eok: row.individual,
        foreign_eok: row.foreign,
        institution_eok: row.institution,
    });
    if let Some(flow) = flow {
        let completed_at = env.clock.now();
        let completed_phase = phase_at(completed_at, env.is_trading_day);
        if requested_phase == completed_phase {
            env.book.cache_index_investors(IndexInvestorEntry {
                requested_at: now,
                completed_at,
                phase: completed_phase,
                broker: env.broker,
                market,
                flow,
                started,
            });
        }
    }
    Ok(flow)
}

fn index_dto(snapshot: MarketIndexSnapshot) -> MarketOverviewIndex {
    let (whole, breadth) = (snapshot.whole, snapshot.breadth);
    MarketOverviewIndex {
        code: whole.code,
        name: whole.name,
        level: whole.level,
        change_rate: whole.change_rate,
        breadth: MarketOverviewBreadth { rising: breadth.rising, flat: breadth.flat, falling: breadth.falling, upper_limit: breadth.upper_limit, lower_limit: breadth.lower_limit },
        trade_value_eok: whole.trade_value_eok,
        volatility: snapshot.volatility.map(|v| MarketOverviewVolatility { level: v.level, change_rate: v.change_rate }),
        basis: None,
    }
}

pub async fn sectors(State(st): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketOverviewSectorsCard>, ApiFailure> {
    let params = Params::parse(&query)?;
    if let Some(shared) = shared::answer(&st, params.market, "업종 칸", |cards| cards.sectors.as_ref(), |card| &mut card.context).await {
        return Ok(Json(filter_sectors_card(shared.0)));
    }
    let picked = overview_source(&st);
    let is_trading_day = host_is_trading_day(st.as_ref(), st.clock.now().kst_date()).await;
    Ok(Json(sectors_card(&env_of(&st, &picked, None, is_trading_day), params.market).await))
}

pub async fn sectors_card(env: &CardEnv<'_>, market: Market) -> MarketOverviewSectorsCard {
    let today = env.clock.now().kst_date();
    let (mut level_answers, mut flow_answers) = (Answers::new(env.broker), Answers::new(env.broker));
    let (levels, flows) = tokio::join!(level_answers.ask(env, env.source.sector_levels(market, env.priority)), flow_answers.ask(env, env.source.sector_flows(market, today, env.priority)));
    let sectors = part(levels.map(|rows| rows.into_iter().map(sector_dto).collect()));
    let flows = part(flows.map(|rows| rows.into_iter().map(sector_flow_dto).collect()));
    let latest = level_answers.latest.max(flow_answers.latest);
    filter_sectors_card(MarketOverviewSectorsCard { context: Answers { latest, source: env.broker }.context(env, market), sectors, flows })
}

fn sector_dto(row: IndexLevel) -> MarketOverviewSector {
    MarketOverviewSector { code: row.code, name: row.name, level: row.level, change_rate: row.change_rate, trade_value_eok: row.trade_value_eok, part_of: None }
}

fn sector_flow_dto(row: SectorFlow) -> MarketOverviewSectorFlow {
    MarketOverviewSectorFlow { code: row.code, name: row.name, whole_market: row.whole_market, individual_eok: row.net.individual, foreign_eok: row.net.foreign, institution_eok: row.net.institution }
}

async fn trading_days(env: &CardEnv<'_>, market: Market, period: MarketOverviewPeriod, answers: &mut Answers) -> Result<Vec<TradingDay>, ApiErrorBody> {
    let mut days = answers.ask(env, env.source.trading_days(market, env.clock.now().kst_date(), env.priority)).await?;
    let keep = days.len().saturating_sub(period.days());
    days.drain(..keep);
    Ok(days)
}

pub(crate) fn live_period_of(period: MarketOverviewPeriod) -> MarketOverviewPeriod {
    if period.reads_ledger() { MarketOverviewPeriod::LONGEST_LIVE } else { period }
}

fn ledger_of(st: &AppState) -> Arc<Vec<FlowDayRecord>> {
    st.shared_data.flow_days.current().unwrap_or_default()
}

fn keep_last<T>(mut rows: Vec<T>, count: usize) -> Vec<T> {
    let cut = rows.len().saturating_sub(count);
    rows.split_off(cut)
}

fn prepend_older<T>(rows: &mut Vec<T>, older: impl Iterator<Item = T>, period: MarketOverviewPeriod) {
    let mut days: Vec<T> = older.collect();
    days.append(rows);
    *rows = keep_last(days, period.days());
}

fn ledger_before(ledger: &[FlowDayRecord], market: Market, first: Option<KstDate>) -> impl Iterator<Item = &FlowDayRecord> {
    ledger.iter().filter(move |record| record.market == market && first.is_none_or(|first| record.day.0 < first))
}

pub(crate) fn lengthen_turnover(card: &mut MarketOverviewTurnoverCard, ledger: &[FlowDayRecord], period: MarketOverviewPeriod) {
    if let MarketOverviewPart::Ok { value: days } = &mut card.days {
        let first = days.first().map(|day| day.date.0);
        let older = ledger_before(ledger, card.context.market, first).filter_map(|record| record.trade_value_eok.map(|trade_value_eok| MarketOverviewTurnoverDay { date: record.day, trade_value_eok }));
        prepend_older(days, older, period);
    }
    card.period = period;
}

pub(crate) fn lengthen_flow(card: &mut MarketOverviewFlowCard, ledger: &[FlowDayRecord], period: MarketOverviewPeriod, futures_days: Option<&[FuturesDayRecord]>) {
    let market = card.context.market;
    if let MarketOverviewPart::Ok { value: rows } = &mut card.investors {
        let first = rows.first().map(|row| row.date.0);
        let older = ledger_before(ledger, market, first).filter_map(|record| {
            record.investors.map(|net| MarketOverviewInvestorDay { date: record.day, individual_eok: net.individual_eok, foreign_eok: net.foreign_eok, institution_eok: net.institution_eok })
        });
        prepend_older(rows, older, period);
    }
    if let MarketOverviewPart::Ok { value: rows } = &mut card.program {
        let first = rows.first().map(|row| row.date.0);
        let older = ledger_before(ledger, market, first).filter_map(|record| {
            record.program.map(|net| MarketOverviewProgramDay { date: record.day, arbitrage_eok: net.arbitrage_eok, non_arbitrage_eok: net.non_arbitrage_eok, total_eok: net.total_eok })
        });
        prepend_older(rows, older, period);
    }
    card.futures = Some(build_futures_flow(futures_days, trading_dates_of(&card.investors, &card.program).as_deref(), period));
    card.period = period;
}

fn trading_dates_of(investors: &MarketOverviewPart<Vec<MarketOverviewInvestorDay>>, program: &MarketOverviewPart<Vec<MarketOverviewProgramDay>>) -> Option<Vec<KstDate>> {
    match (investors, program) {
        (MarketOverviewPart::Ok { value: rows }, _) => Some(rows.iter().map(|r| r.date.0).collect()),
        (_, MarketOverviewPart::Ok { value: rows }) => Some(rows.iter().map(|r| r.date.0).collect()),
        _ => None,
    }
}

pub async fn turnover(State(st): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketOverviewTurnoverCard>, ApiFailure> {
    let params = Params::parse(&query)?;
    let live_period = live_period_of(params.period);
    let mut card = match shared::answer(&st, params.market, "거래대금 칸", |cards| cards.turnover.iter().find(|card| card.period == live_period), |card| &mut card.context).await {
        Some(Json(card)) => card,
        None => {
            let picked = overview_source(&st);
            let is_trading_day = host_is_trading_day(st.as_ref(), st.clock.now().kst_date()).await;
            turnover_card(&env_of(&st, &picked, None, is_trading_day), params.market, live_period).await
        }
    };
    if params.period.reads_ledger() {
        lengthen_turnover(&mut card, &ledger_of(&st), params.period);
    }
    let directory = st.symbols.updates().borrow().clone();
    apply_premarket_nxt_turnover(&mut card, &st.shared_data, directory.as_deref(), st.clock.now());
    Ok(Json(card))
}

pub async fn turnover_card(env: &CardEnv<'_>, market: Market, period: MarketOverviewPeriod) -> MarketOverviewTurnoverCard {
    let mut answers = Answers::new(env.broker);
    let days = part(trading_days(env, market, period, &mut answers).await.map(|days| days.iter().map(|d| MarketOverviewTurnoverDay { date: api::KstDate(d.date), trade_value_eok: d.trade_value_eok }).collect()));
    MarketOverviewTurnoverCard { context: answers.context(env, market), period, days, basis: None }
}

pub async fn flow(State(st): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketOverviewFlowCard>, ApiFailure> {
    let params = Params::parse(&query)?;
    let live_period = live_period_of(params.period);
    let shared_card = shared::answer(&st, params.market, "수급 칸", |cards| cards.flow.iter().find(|card| card.period == live_period), |card| &mut card.context).await;
    if !params.period.reads_ledger()
        && let Some(shared) = shared_card
    {
        return Ok(shared);
    }
    let loaded_futures = local_futures_days(&st).await;
    let mut card = match shared_card {
        Some(Json(card)) => card,
        None => {
            let picked = overview_source(&st);
            let is_trading_day = host_is_trading_day(st.as_ref(), st.clock.now().kst_date()).await;
            flow_card(&env_of(&st, &picked, loaded_futures.as_deref().map(Vec::as_slice), is_trading_day), params.market, live_period).await
        }
    };
    if params.period.reads_ledger() {
        lengthen_flow(&mut card, &ledger_of(&st), params.period, loaded_futures.as_deref().map(Vec::as_slice));
    }
    Ok(Json(card))
}

fn build_futures_flow(records: Option<&[FuturesDayRecord]>, trading_dates: Option<&[KstDate]>, period: MarketOverviewPeriod) -> MarketOverviewPart<MarketOverviewFuturesFlow> {
    let Some(records) = records else {
        return MarketOverviewPart::Failed { error: unsupported_futures_error() };
    };
    let kospi_records: Vec<&FuturesDayRecord> = records.iter().filter(|r| r.index == IndexFutures::Kospi200).collect();
    let matched: Vec<MarketOverviewFuturesDay> = match trading_dates {
        Some(dates) => dates
            .iter()
            .filter_map(|date| kospi_records.iter().find(|r| r.day.0 == *date))
            .map(|r| futures_day_dto(r))
            .collect(),
        None => {
            let keep = kospi_records.len().saturating_sub(period.days());
            kospi_records[keep..].iter().map(|r| futures_day_dto(r)).collect()
        }
    };
    let coverage_days = matched.len() as u32;
    MarketOverviewPart::Ok { value: MarketOverviewFuturesFlow { index: IndexFutures::Kospi200, days: matched, coverage_days } }
}

fn futures_day_dto(r: &FuturesDayRecord) -> MarketOverviewFuturesDay {
    MarketOverviewFuturesDay {
        date: r.day,
        individual_eok: r.individual_million_won as f64 / MILLION_WON_PER_EOK,
        foreign_eok: r.foreign_million_won as f64 / MILLION_WON_PER_EOK,
        institution_eok: r.institution_million_won as f64 / MILLION_WON_PER_EOK,
        individual_contracts: r.individual_contracts,
        foreign_contracts: r.foreign_contracts,
        institution_contracts: r.institution_contracts,
    }
}

pub async fn flow_card(env: &CardEnv<'_>, market: Market, period: MarketOverviewPeriod) -> MarketOverviewFlowCard {
    let (mut investor_answers, mut program_answers) = (Answers::new(env.broker), Answers::new(env.broker));
    let (investors, program) = tokio::join!(investor_days(env, market, period, &mut investor_answers), program_days(env, market, period, &mut program_answers));
    let (investors, program) = (part(investors), part(program));
    let futures = Some(build_futures_flow(env.futures_days, trading_dates_of(&investors, &program).as_deref(), period));
    let latest = investor_answers.latest.max(program_answers.latest);
    MarketOverviewFlowCard { context: Answers { latest, source: env.broker }.context(env, market), period, investors, program, futures }
}

async fn investor_days(env: &CardEnv<'_>, market: Market, period: MarketOverviewPeriod, answers: &mut Answers) -> Result<Vec<MarketOverviewInvestorDay>, ApiErrorBody> {
    let started = env.book.ticket();
    let initial_now = env.clock.now();
    let obs_day = observation_day(initial_now);
    let mut days = answers.ask(env, env.source.trading_days(market, initial_now.kst_date(), env.priority)).await?;
    if phase_at(initial_now, env.is_trading_day) == MarketOverviewPhase::PreMarket {
        days.retain(|d| d.date < obs_day);
    }
    let keep = days.len().saturating_sub(period.days());
    days.drain(..keep);
    let mut rows = Vec::with_capacity(days.len());
    for day in days.iter().map(|d| d.date) {
        let now = env.clock.now();
        if let Some(cached) = env.book.cached_investor_day(now, env.broker, market, day) {
            rows.push(cached);
            continue;
        }
        let Some(net) = answers.ask(env, env.source.investor_day(market, day, env.priority)).await? else {
            if day >= observation_day(now) {
                continue;
            }
            return Err(failed(env.clock, protocol(format!("투자자 순매수 응답에 {day} 종합 행이 없습니다"))));
        };
        let row = MarketOverviewInvestorDay { date: api::KstDate(day), individual_eok: net.individual, foreign_eok: net.foreign, institution_eok: net.institution };
        if day < observation_day(now) {
            env.book.cache_investor_day(now, env.broker, market, row.clone(), started);
        }
        rows.push(row);
    }
    Ok(rows)
}

async fn program_days(env: &CardEnv<'_>, market: Market, period: MarketOverviewPeriod, answers: &mut Answers) -> Result<Vec<MarketOverviewProgramDay>, ApiErrorBody> {
    let mut rows = answers.ask(env, env.source.program_days(market, env.clock.now().kst_date(), env.priority)).await?;
    let keep = rows.len().saturating_sub(period.days());
    Ok(rows.split_off(keep).into_iter().map(|r| MarketOverviewProgramDay { date: api::KstDate(r.date), arbitrage_eok: r.arbitrage_eok, non_arbitrage_eok: r.non_arbitrage_eok, total_eok: r.total_eok }).collect())
}

fn build_intraday_points(samples: &[Sample]) -> Vec<MarketOverviewIntradayPoint> {
    let mut points: BTreeMap<i64, MarketOverviewIntradayPoint> = BTreeMap::new();
    for sample in samples {
        match &sample.value {
            SampleValue::Futures { index, .. } => {
                let time = KstTime::from_unix(sample.at).kst_time_of_day();
                if *index != IndexFutures::Kospi200 || !(FUTURES_OPENS..=FUTURES_TALLY_CLOSES).contains(&time) {
                    continue;
                }
            }
            SampleValue::FuturesPrice { index, .. } => {
                let time = KstTime::from_unix(sample.at).kst_time_of_day();
                if *index != IndexFutures::Kospi200 || !(FUTURES_OPENS..=FUTURES_TRADING_ENDS).contains(&time) {
                    continue;
                }
            }
            SampleValue::Investors { .. } | SampleValue::Program { .. } => {}
        }
        let point = points.entry(sample.at).or_insert(MarketOverviewIntradayPoint {
            at: api::UnixSeconds(sample.at),
            individual_eok: None,
            foreign_eok: None,
            institution_eok: None,
            program_eok: None,
            futures_individual_eok: None,
            futures_foreign_eok: None,
            futures_institution_eok: None,
            futures_individual_contracts: None,
            futures_foreign_contracts: None,
            futures_institution_contracts: None,
            institution_detail_eok: None,
            program_arbitrage_eok: None,
            program_non_arbitrage_eok: None,
            futures_price: None,
        });
        match &sample.value {
            SampleValue::Investors { individual_eok, foreign_eok, institution_eok, institution_detail } => {
                (point.individual_eok, point.foreign_eok, point.institution_eok) = (Some(*individual_eok), Some(*foreign_eok), Some(*institution_eok));
                point.institution_detail_eok = *institution_detail;
            }
            SampleValue::Program { total_million_won, arbitrage_million_won, non_arbitrage_million_won } => {
                point.program_eok = Some(*total_million_won as f64 / MILLION_WON_PER_EOK);
                point.program_arbitrage_eok = arbitrage_million_won.map(|won| won as f64 / MILLION_WON_PER_EOK);
                point.program_non_arbitrage_eok = non_arbitrage_million_won.map(|won| won as f64 / MILLION_WON_PER_EOK);
            }
            SampleValue::Futures {
                individual_million_won,
                foreign_million_won,
                institution_million_won,
                individual_contracts,
                foreign_contracts,
                institution_contracts,
                ..
            } => {
                point.futures_individual_eok = Some(*individual_million_won as f64 / MILLION_WON_PER_EOK);
                point.futures_foreign_eok = Some(*foreign_million_won as f64 / MILLION_WON_PER_EOK);
                point.futures_institution_eok = Some(*institution_million_won as f64 / MILLION_WON_PER_EOK);
                point.futures_individual_contracts = *individual_contracts;
                point.futures_foreign_contracts = *foreign_contracts;
                point.futures_institution_contracts = *institution_contracts;
            }
            SampleValue::FuturesPrice { price, .. } => {
                point.futures_price = Some(*price);
            }
        }
    }
    points.into_values().collect()
}

struct FuturesPriceEntry<'a> {
    at: i64,
    received_at: i64,
    contract_code: &'a str,
    contract_month: &'a str,
    price: f64,
    base_price: f64,
    basis: Option<f64>,
    open_interest: Option<i64>,
    volume: Option<i64>,
}

fn build_futures_quote(samples: &[Sample]) -> Option<MarketOverviewFuturesQuote> {
    let mut entries: Vec<FuturesPriceEntry<'_>> = samples
        .iter()
        .filter_map(|sample| match &sample.value {
            SampleValue::FuturesPrice { index, contract_code, contract_month, price, base_price, basis, open_interest, volume }
                if *index == IndexFutures::Kospi200 && (FUTURES_OPENS..=FUTURES_TRADING_ENDS).contains(&KstTime::from_unix(sample.at).kst_time_of_day()) =>
            {
                Some(FuturesPriceEntry {
                    at: sample.at,
                    received_at: sample.received_at,
                    contract_code: contract_code.as_str(),
                    contract_month: contract_month.as_str(),
                    price: *price,
                    base_price: *base_price,
                    basis: *basis,
                    open_interest: *open_interest,
                    volume: *volume,
                })
            }
            _ => None,
        })
        .collect();
    entries.sort_by(|left, right| right.at.cmp(&left.at).then_with(|| right.received_at.cmp(&left.received_at)));
    let latest = entries.first()?;
    let change = latest.price - latest.base_price;
    let change_rate = if latest.base_price > 0.0 { change / latest.base_price * 100.0 } else { 0.0 };
    Some(MarketOverviewFuturesQuote {
        contract_code: latest.contract_code.to_owned(),
        contract_month: latest.contract_month.to_owned(),
        price: latest.price,
        base_price: latest.base_price,
        change,
        change_rate,
        basis: entries.iter().find_map(|entry| entry.basis),
        open_interest: entries.iter().find_map(|entry| entry.open_interest),
        volume: entries.iter().find_map(|entry| entry.volume),
    })
}

pub(crate) async fn capture_intraday_flow_snapshots(st: &AppState, now: KstTime, force: bool) {
    let today = observation_day(now);
    let market_phase = phase_at(now, host_is_trading_day(st, now.kst_date()).await);
    for market in [Market::Kospi, Market::Kosdaq] {
        let (samples, _) = shared::samples_with_broker(st, now, market);
        if samples.is_empty() {
            continue;
        }
        let points = build_intraday_points(&samples);
        if !points.is_empty() {
            persist_snapshot(
                &st.db,
                &st.market_overview.snapshot_throttle,
                PersistParams { metric: SnapshotMetric::IntradayFlow, scope: SnapshotScope::from_market(market), trading_day: today, now, phase: market_phase, force },
                &points,
            )
            .await;
        }
    }
}

pub async fn intraday_flow<H: OverviewHost>(State(host): State<Arc<H>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketOverviewIntradayFlow>, ApiFailure> {
    intraday_flow_card(host.as_ref(), &query).await
}

struct IntradayFallback {
    day: KstDate,
    points: Vec<MarketOverviewIntradayPoint>,
    latest: Option<KstTime>,
    source: Broker,
    futures_quote: Option<MarketOverviewFuturesQuote>,
}

fn latest_received_at(samples: &[Sample]) -> Option<KstTime> {
    samples.iter().map(|s| s.received_at).max().map(KstTime::from_unix)
}

pub async fn intraday_flow_card<H: OverviewHost + ?Sized>(host: &H, query: &HashMap<String, String>) -> Result<Json<MarketOverviewIntradayFlow>, ApiFailure> {
    let params = Params::parse(query)?;
    let clock = host.overview_clock();
    let now = clock.now();
    let today = observation_day(now);
    let market_phase = phase_at(now, host_is_trading_day(host, now.kst_date()).await);
    let context = |latest: Option<KstTime>, source: Broker| MarketOverviewContext {
        market: params.market,
        phase: market_phase,
        received_at: latest.map(|t| api::UnixSeconds(t.unix())),
        source,
    };
    let (samples, source) = shared::samples_with_broker(host, now, params.market);
    let points = build_intraday_points(&samples);
    let scope_key = SnapshotScope::from_market(params.market);
    if !points.is_empty() {
        persist_snapshot(
            host.overview_snapshots(),
            &host.overview_book().snapshot_throttle,
            PersistParams { metric: SnapshotMetric::IntradayFlow, scope: scope_key, trading_day: today, now, phase: market_phase, force: false },
            &points,
        )
        .await;
        return Ok(Json(MarketOverviewIntradayFlow {
            context: context(latest_received_at(&samples), source),
            day: api::KstDate(today),
            points,
            snapshot_day: None,
            futures_quote: build_futures_quote(&samples),
        }));
    }
    let stored = load_snapshot::<Vec<MarketOverviewIntradayPoint>>(host.overview_snapshots(), SnapshotMetric::IntradayFlow, scope_key)
        .await
        .filter(|saved| !saved.value.is_empty())
        .map(|saved| IntradayFallback {
            day: saved.trading_day,
            points: saved.value,
            latest: Some(KstTime::from_unix(saved.saved_at)),
            source,
            futures_quote: None,
        });
    let previous = shared::previous_samples_with_broker(host, now, params.market).and_then(|(day, prev_samples, prev_source)| {
        let prev_points = build_intraday_points(&prev_samples);
        (!prev_points.is_empty()).then(|| IntradayFallback {
            day,
            points: prev_points,
            latest: latest_received_at(&prev_samples),
            source: prev_source,
            futures_quote: build_futures_quote(&prev_samples),
        })
    });
    if let Some(chosen) = [stored, previous].into_iter().flatten().max_by_key(|candidate| (candidate.day, candidate.points.len())) {
        return Ok(Json(MarketOverviewIntradayFlow {
            context: context(chosen.latest, chosen.source),
            day: api::KstDate(chosen.day),
            points: chosen.points,
            snapshot_day: Some(api::KstDate(chosen.day)),
            futures_quote: chosen.futures_quote,
        }));
    }
    Ok(Json(MarketOverviewIntradayFlow { context: context(None, source), day: api::KstDate(today), points, snapshot_day: None, futures_quote: None }))
}

const MILLION_WON_PER_EOK: f64 = 100.0;

pub async fn streaks(State(st): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketOverviewStreaksCard>, ApiFailure> {
    let params = Params::parse(&query)?;
    if let Some(shared) = shared::answer(&st, params.market, "연속 매매 칸", |cards| cards.streaks.as_ref(), |card| &mut card.context).await {
        return Ok(shared);
    }
    let picked = overview_source(&st);
    let directory = feature_symbol_list(&st).await.map_err(ApiFailure::into_body);
    let shown = |row: &StreakRow| !directory.as_ref().ok().and_then(|directory| directory.get(Symbol::Stock(row.code))).is_some_and(|info| matches!(info.kind, SymbolKind::Etf | SymbolKind::Etn));
    let filter: StreakFilter<'_> = match &directory {
        Ok(_) => Ok(&shown),
        Err(error) => Err(error.clone()),
    };
    let is_trading_day = host_is_trading_day(st.as_ref(), st.clock.now().kst_date()).await;
    Ok(Json(streaks_card(&env_of(&st, &picked, None, is_trading_day), params.market, filter).await))
}

pub async fn streaks_card(env: &CardEnv<'_>, market: Market, shown: StreakFilter<'_>) -> MarketOverviewStreaksCard {
    let (mut buy_answers, mut sell_answers) = (Answers::new(env.broker), Answers::new(env.broker));
    let (buying, selling) = tokio::join!(buy_answers.ask(env, env.source.streaks(StreakSide::Buying, market, env.priority)), sell_answers.ask(env, env.source.streaks(StreakSide::Selling, market, env.priority)));
    let board = |result: Result<Vec<StreakRow>, ApiErrorBody>, direction: i64| match (&shown, result) {
        (Err(error), _) => MarketOverviewPart::Failed { error: error.clone() },
        (Ok(shown), result) => part(result.map(|rows| streak_board(&rows, direction, *shown))),
    };
    let latest = buy_answers.latest.max(sell_answers.latest);
    MarketOverviewStreaksCard { context: Answers { latest, source: env.broker }.context(env, market), buying: board(buying, 1), selling: board(selling, -1) }
}

fn streak_board(rows: &[StreakRow], direction: i64, shown: &(dyn Fn(&StreakRow) -> bool + Sync)) -> MarketOverviewStreakBoard {
    let pick = |columns: fn(&StreakRow) -> StreakColumn| -> Vec<MarketOverviewStreak> {
        rows.iter().filter(|row| shown(row)).filter(|row| columns(row).days.signum() == direction).map(|row| {
            let c = columns(row);
            MarketOverviewStreak { code: api::SymbolCode(Symbol::Stock(row.code).as_wire()), name: row.name.clone(), days: c.days, net_eok: c.net_eok, net_shares: c.net_shares, period_change_rate: row.period_change_rate }
        }).collect()
    };
    MarketOverviewStreakBoard { foreign: pick(|row| row.foreign), institution: pick(|row| row.institution) }
}

#[cfg(test)]
mod ledger_tests {
    use super::*;
    use crate::shared_data::flow_days::{FlowInvestors, FlowProgram};

    fn day(offset: i64) -> KstDate {
        KstDate::new(2026, 1, 1).unwrap().add_days(offset)
    }

    fn context() -> MarketOverviewContext {
        MarketOverviewContext { market: Market::Kospi, phase: MarketOverviewPhase::Closed, received_at: None, source: Broker::Kiwoom }
    }

    fn investor_day(offset: i64, foreign_eok: i64) -> MarketOverviewInvestorDay {
        MarketOverviewInvestorDay { date: api::KstDate(day(offset)), individual_eok: -foreign_eok, foreign_eok, institution_eok: 0 }
    }

    fn ledger_day(market: Market, offset: i64, foreign_eok: i64) -> FlowDayRecord {
        FlowDayRecord {
            investors: Some(FlowInvestors { individual_eok: -foreign_eok, foreign_eok, institution_eok: 0 }),
            program: Some(FlowProgram { arbitrage_eok: 0.0, non_arbitrage_eok: 1.0, total_eok: 1.0 }),
            trade_value_eok: Some(100.0 + offset as f64),
            ..FlowDayRecord::blank(market, day(offset))
        }
    }

    #[test]
    fn long_flow_puts_older_ledger_days_before_the_live_days_and_keeps_the_period() {
        let mut card = MarketOverviewFlowCard {
            context: context(),
            period: MarketOverviewPeriod::Days60,
            investors: MarketOverviewPart::Ok { value: vec![investor_day(10, 7), investor_day(11, 8)] },
            program: MarketOverviewPart::Failed { error: unsupported_futures_error() },
            futures: None,
        };
        let mut ledger: Vec<FlowDayRecord> = (0..12).map(|offset| ledger_day(Market::Kospi, offset, 1)).collect();
        ledger.push(ledger_day(Market::Kosdaq, 5, 99));
        ledger[3].investors = None;

        lengthen_flow(&mut card, &ledger, MarketOverviewPeriod::Days120, None);

        let MarketOverviewPart::Ok { value: rows } = &card.investors else { panic!("투자자 칸이 있어야 한다") };
        assert_eq!(rows.len(), 11);
        assert_eq!(rows.first().unwrap().date.0, day(0));
        assert_eq!(rows.iter().rev().take(2).map(|row| row.foreign_eok).collect::<Vec<_>>(), vec![8, 7]);
        assert!(rows.iter().all(|row| row.foreign_eok != 99));
        assert!(matches!(card.program, MarketOverviewPart::Failed { .. }));
        assert_eq!(card.period, MarketOverviewPeriod::Days120);
        assert!(matches!(card.futures, Some(MarketOverviewPart::Failed { .. })));
    }

    #[test]
    fn long_turnover_keeps_only_the_newest_days_of_the_period() {
        let live: Vec<MarketOverviewTurnoverDay> = (300..360).map(|offset| MarketOverviewTurnoverDay { date: api::KstDate(day(offset)), trade_value_eok: 1.0 }).collect();
        let mut card = MarketOverviewTurnoverCard { context: context(), period: MarketOverviewPeriod::Days60, days: MarketOverviewPart::Ok { value: live }, basis: None };
        let ledger: Vec<FlowDayRecord> = (0..330).map(|offset| ledger_day(Market::Kospi, offset, 1)).collect();

        lengthen_turnover(&mut card, &ledger, MarketOverviewPeriod::Year1);

        let MarketOverviewPart::Ok { value: days } = &card.days else { panic!("거래대금 칸이 있어야 한다") };
        assert_eq!(days.len(), MarketOverviewPeriod::Year1.days());
        assert_eq!(days.first().unwrap().date.0, day(110));
        assert_eq!(days[189].trade_value_eok, 399.0);
        assert_eq!(days[190].trade_value_eok, 1.0);
        assert_eq!(card.period, MarketOverviewPeriod::Year1);
    }
}

#[cfg(test)]
mod futures_price_tests {
    use futures::future::BoxFuture;

    use super::*;
    use crate::kiwoom_themes::CatalogStore;
    use crate::market_overview::snapshot_store::{SnapshotMetric, SnapshotScope, SnapshotStore, StoredSnapshot};
    use crate::screener::Screener;
    use crate::shared_data::SAMPLES_FOLDER;
    use crate::symbols::SymbolDirectory;

    struct EmptySnapshots;

    impl SnapshotStore for EmptySnapshots {
        fn save(&self, _metric: SnapshotMetric, _scope: SnapshotScope, _trading_day: KstDate, _saved_at: i64, _payload: String) -> BoxFuture<'_, bool> {
            Box::pin(async { true })
        }

        fn load(&self, _metric: SnapshotMetric, _scope: SnapshotScope) -> BoxFuture<'_, Option<StoredSnapshot<String>>> {
            Box::pin(async { None })
        }
    }

    struct FakeHost {
        clock: Clock,
        shared: Arc<SharedData>,
        symbols: SymbolDirectory,
        book: MarketOverview,
        catalog: CatalogStore,
        snapshots: EmptySnapshots,
    }

    impl FakeHost {
        async fn with_shared_samples(now: KstTime, files: &[(KstDate, Vec<Sample>)]) -> (Self, tempfile::TempDir) {
            let dir = tempfile::tempdir().unwrap();
            let samples_dir = dir.path().join(SAMPLES_FOLDER);
            std::fs::create_dir_all(&samples_dir).unwrap();
            for (day, samples) in files {
                let mut text = String::new();
                for sample in samples {
                    text.push_str(&serde_json::to_string(sample).unwrap());
                    text.push('\n');
                }
                std::fs::write(samples_dir.join(format!("{}.jsonl", day.yyyymmdd())), text).unwrap();
            }
            let shared = SharedData::new();
            shared.enable(dir.path().to_path_buf());
            shared.poll_once(dir.path()).await;
            let host = FakeHost {
                clock: Clock::fake(now),
                shared,
                symbols: SymbolDirectory::default(),
                book: MarketOverview::default(),
                catalog: CatalogStore::default(),
                snapshots: EmptySnapshots,
            };
            (host, dir)
        }
    }

    impl OverviewHost for FakeHost {
        fn overview_clock(&self) -> &Clock {
            &self.clock
        }

        fn overview_shared(&self) -> &SharedData {
            &self.shared
        }

        fn overview_symbols(&self) -> &SymbolDirectory {
            &self.symbols
        }

        fn overview_screener(&self) -> Option<&Screener> {
            None
        }

        fn overview_book(&self) -> &MarketOverview {
            &self.book
        }

        fn overview_catalog(&self) -> &CatalogStore {
            &self.catalog
        }

        fn overview_snapshots(&self) -> &dyn SnapshotStore {
            &self.snapshots
        }

        fn overview_broker(&self) -> Broker {
            Broker::Kis
        }
    }

    fn time(day: KstDate, h: u32, m: u32) -> KstTime {
        KstTime::from_kst_civil(day, domain::TimeOfDay::hms(h, m, 0).unwrap())
    }

    fn kospi_query() -> HashMap<String, String> {
        HashMap::from([("market".to_owned(), "kospi".to_owned())])
    }

    #[tokio::test]
    async fn intraday_flow_card_assembles_futures_quote_and_daytime_prices() {
        let day = KstDate::new(2026, 12, 9).unwrap();
        let samples = vec![
            Sample {
                at: time(day, 8, 44).unix(),
                received_at: time(day, 8, 44).unix(),
                market: Market::Kospi,
                value: SampleValue::FuturesPrice {
                    index: IndexFutures::Kospi200,
                    contract_code: "A01612".into(),
                    contract_month: "202612".into(),
                    price: 360.0,
                    base_price: 362.0,
                    basis: Some(0.1),
                    open_interest: Some(100),
                    volume: Some(10),
                },
            },
            Sample {
                at: time(day, 8, 45).unix(),
                received_at: time(day, 8, 45).unix(),
                market: Market::Kospi,
                value: SampleValue::FuturesPrice {
                    index: IndexFutures::Kospi200,
                    contract_code: "A01612".into(),
                    contract_month: "202612".into(),
                    price: 365.0,
                    base_price: 362.0,
                    basis: Some(0.45),
                    open_interest: Some(312_000),
                    volume: Some(15_000),
                },
            },
            Sample {
                at: time(day, 15, 45).unix(),
                received_at: time(day, 15, 45).unix(),
                market: Market::Kospi,
                value: SampleValue::FuturesPrice {
                    index: IndexFutures::Kospi200,
                    contract_code: "A01612".into(),
                    contract_month: "202612".into(),
                    price: 366.5,
                    base_price: 362.0,
                    basis: None,
                    open_interest: None,
                    volume: Some(128_900),
                },
            },
            Sample {
                at: time(day, 15, 46).unix(),
                received_at: time(day, 15, 46).unix(),
                market: Market::Kospi,
                value: SampleValue::FuturesPrice {
                    index: IndexFutures::Kospi200,
                    contract_code: "A01612".into(),
                    contract_month: "202612".into(),
                    price: 999.0,
                    base_price: 362.0,
                    basis: Some(9.9),
                    open_interest: Some(999_999),
                    volume: Some(999_999),
                },
            },
        ];

        let (host, _dir) = FakeHost::with_shared_samples(time(day, 15, 46), &[(day, samples)]).await;
        let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();

        assert_eq!(card.points.len(), 2);
        assert_eq!(card.points[0].at, api::UnixSeconds(time(day, 8, 45).unix()));
        assert_eq!(card.points[0].futures_price, Some(365.0));
        assert_eq!(card.points[1].at, api::UnixSeconds(time(day, 15, 45).unix()));
        assert_eq!(card.points[1].futures_price, Some(366.5));

        let quote = card.futures_quote.expect("선물 시세 요약이 있어야 한다");
        assert_eq!(quote.contract_code, "A01612");
        assert_eq!(quote.contract_month, "202612");
        assert_eq!(quote.price, 366.5);
        assert_eq!(quote.base_price, 362.0);
        assert!((quote.change - 4.5).abs() < 1e-9);
        assert!((quote.change_rate - (4.5 / 362.0 * 100.0)).abs() < 1e-9);
        assert_eq!(quote.basis, Some(0.45));
        assert_eq!(quote.open_interest, Some(312_000));
        assert_eq!(quote.volume, Some(128_900));
    }

    #[tokio::test]
    async fn intraday_flow_card_keeps_futures_flow_when_price_samples_are_absent() {
        let day = KstDate::new(2026, 12, 9).unwrap();
        let samples = vec![Sample {
            at: time(day, 10, 0).unix(),
            received_at: time(day, 10, 0).unix(),
            market: Market::Kospi,
            value: SampleValue::Futures {
                index: IndexFutures::Kospi200,
                individual_million_won: -243_000,
                foreign_million_won: 385_000,
                institution_million_won: -142_000,
                individual_contracts: Some(-2271),
                foreign_contracts: Some(3598),
                institution_contracts: Some(-1327),
            },
        }];

        let (host, _dir) = FakeHost::with_shared_samples(time(day, 10, 0), &[(day, samples)]).await;
        let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();

        assert_eq!(card.futures_quote, None);
        assert_eq!(card.points.len(), 1);
        assert_eq!(card.points[0].futures_price, None);
        assert_eq!(card.points[0].futures_foreign_eok, Some(3850.0));
        assert_eq!(card.points[0].futures_institution_eok, Some(-1420.0));
        assert_eq!(card.points[0].futures_individual_eok, Some(-2430.0));
        assert_eq!(card.points[0].futures_foreign_contracts, Some(3598));
        assert_eq!(card.points[0].futures_institution_contracts, Some(-1327));
        assert_eq!(card.points[0].futures_individual_contracts, Some(-2271));
    }

    #[tokio::test]
    async fn previous_day_fallback_from_sample_board_preserves_futures_quote() {
        let prev_day = KstDate::new(2026, 12, 9).unwrap();
        let next_day = KstDate::new(2026, 12, 10).unwrap();
        let prev_samples = vec![Sample {
            at: time(prev_day, 15, 45).unix(),
            received_at: time(prev_day, 15, 45).unix(),
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price: 368.0,
                base_price: 364.0,
                basis: Some(0.30),
                open_interest: Some(310_000),
                volume: Some(150_000),
            },
        }];

        let (host, _dir) = FakeHost::with_shared_samples(time(next_day, 8, 30), &[(prev_day, prev_samples)]).await;
        let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();

        assert_eq!(card.day, api::KstDate(prev_day));
        assert_eq!(card.snapshot_day, Some(api::KstDate(prev_day)));
        assert_eq!(card.points.len(), 1);
        assert_eq!(card.points[0].futures_price, Some(368.0));
        let quote = card.futures_quote.expect("전일 폴백에서도 선물 시세 요약이 유지되어야 한다");
        assert_eq!(quote.contract_code, "A01612");
        assert_eq!(quote.price, 368.0);
        assert_eq!(quote.basis, Some(0.30));
    }
}
