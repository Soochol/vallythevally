use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstTime, StockCode, Symbol, SymbolKind, TimeOfDay};

use super::dto::{MarketNetLeaderRow, MarketNetLeaderSides, MarketNetLeaders, NetLeaderInvestor, NetLeaderPeriod};
use super::list_cache::ListCache;
use super::shared::{self, Answer, shared_or_broker};
use super::stock_quotes::StockQuotes;
use super::{OverviewHost, overview_source};
use crate::api::{ApiErrorCode, Broker, Market, RankingInvestor, SymbolCode, UnixSeconds};
use crate::bars::BarError;
use crate::calendar::recent_trading_days_async;
use crate::clock::Clock;
use crate::http::{ApiFailure, Lookup, feature_symbol_list};
use crate::market_source::{DayRange, NetLeader, NetLeaderSide, OverviewSource, Priority, SourceError};
use crate::shared_data::{CollectorPaths, DataKind};

const NET_LEADER_ROWS: usize = 5;
const TODAY_COUNTS_FROM: TimeOfDay = match TimeOfDay::hms(9, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};

#[derive(Clone)]
struct SideBoard {
    net_buy: Vec<NetLeader>,
    net_sell: Vec<NetLeader>,
}

#[derive(Clone)]
pub(crate) struct NetLeaderBoard {
    kospi: SideBoard,
    kosdaq: SideBoard,
}

impl NetLeaderBoard {
    fn is_empty(&self) -> bool {
        [&self.kospi, &self.kosdaq].iter().all(|side| side.net_buy.is_empty() && side.net_sell.is_empty())
    }
}

pub(crate) type NetLeadersCache = ListCache<(Broker, NetLeaderInvestor, NetLeaderPeriod), NetLeaderBoard>;

fn parse_investor(query: &HashMap<String, String>) -> Result<NetLeaderInvestor, ApiFailure> {
    let text = query.get("investor").ok_or_else(|| ApiFailure::bad_request("investor가 없습니다"))?;
    serde_json::from_value(serde_json::Value::String(text.clone())).map_err(|_| ApiFailure::bad_request(format!("investor를 알 수 없습니다: {text}")))
}

fn parse_period(query: &HashMap<String, String>) -> Result<NetLeaderPeriod, ApiFailure> {
    let Some(text) = query.get("period") else { return Ok(NetLeaderPeriod::default()) };
    serde_json::from_value(serde_json::Value::String(text.clone())).map_err(|_| ApiFailure::bad_request(format!("period를 알 수 없습니다: {text}")))
}

fn same_day_ranking(investor: NetLeaderInvestor) -> Option<RankingInvestor> {
    match investor {
        NetLeaderInvestor::Foreign => Some(RankingInvestor::Foreign),
        NetLeaderInvestor::Institution => Some(RankingInvestor::Institution),
        NetLeaderInvestor::InvestmentTrust => Some(RankingInvestor::InvestmentTrust),
        NetLeaderInvestor::PensionFund => Some(RankingInvestor::PensionFund),
        NetLeaderInvestor::Insurance => Some(RankingInvestor::Insurance),
        NetLeaderInvestor::Bank => Some(RankingInvestor::Bank),
        NetLeaderInvestor::FinancialInvestment | NetLeaderInvestor::PrivateFund | NetLeaderInvestor::OtherFinancial | NetLeaderInvestor::State => None,
    }
}

pub async fn net_leader_range(paths: CollectorPaths, now: KstTime, period: NetLeaderPeriod) -> Option<DayRange> {
    let today = now.kst_date();
    let until = if now.kst_time_of_day() < TODAY_COUNTS_FROM { today.add_days(-1) } else { today };
    let days = recent_trading_days_async(paths, until, period.days()).await;
    DayRange::new(*days.last()?, *days.first()?)
}

pub struct NetLeaderAsk<'a> {
    pub investor: NetLeaderInvestor,
    pub period: NetLeaderPeriod,
    pub range: DayRange,
    pub priority: Priority,
    pub shown: &'a (dyn Fn(StockCode) -> bool + Sync),
}

#[derive(Clone, Copy)]
enum LeaderList {
    Confirmed(NetLeaderInvestor, DayRange),
    Provisional(RankingInvestor),
}

async fn fetch_lists(source: &dyn OverviewSource, list: LeaderList, ask: &NetLeaderAsk<'_>) -> Result<NetLeaderBoard, SourceError> {
    let (priority, shown) = (ask.priority, ask.shown);
    let side_of = |market: Market, side: NetLeaderSide| async move {
        let mut rows = match list {
            LeaderList::Confirmed(investor, range) => source.net_leaders_between(investor, market, side, range, priority).await?,
            LeaderList::Provisional(investor) => source.net_leaders(investor, market, side, priority).await?,
        };
        rows.retain(|row| shown(row.code));
        rows.truncate(NET_LEADER_ROWS);
        Ok::<_, SourceError>(rows)
    };
    let (kospi_buy, kospi_sell, kosdaq_buy, kosdaq_sell) = futures::try_join!(
        side_of(Market::Kospi, NetLeaderSide::Buying),
        side_of(Market::Kospi, NetLeaderSide::Selling),
        side_of(Market::Kosdaq, NetLeaderSide::Buying),
        side_of(Market::Kosdaq, NetLeaderSide::Selling),
    )?;
    Ok(NetLeaderBoard { kospi: SideBoard { net_buy: kospi_buy, net_sell: kospi_sell }, kosdaq: SideBoard { net_buy: kosdaq_buy, net_sell: kosdaq_sell } })
}

async fn fetch_board(source: &dyn OverviewSource, ask: &NetLeaderAsk<'_>) -> Result<NetLeaderBoard, SourceError> {
    let confirmed = fetch_lists(source, LeaderList::Confirmed(ask.investor, ask.range), ask).await?;
    match same_day_ranking(ask.investor).filter(|_| ask.period == NetLeaderPeriod::Days1 && confirmed.is_empty()) {
        Some(investor) => fetch_lists(source, LeaderList::Provisional(investor), ask).await,
        None => Ok(confirmed),
    }
}

fn present_side(side: &SideBoard) -> MarketNetLeaderSides {
    let rows = |leaders: &[NetLeader]| {
        leaders
            .iter()
            .map(|leader| MarketNetLeaderRow {
                code: SymbolCode(Symbol::Stock(leader.code).as_wire()),
                name: leader.name.clone(),
                net_eok: leader.net_eok,
                change_rate: None,
            })
            .collect()
    };
    MarketNetLeaderSides { net_buy: rows(&side.net_buy), net_sell: rows(&side.net_sell) }
}

fn fill_rates(card: &mut MarketNetLeaders, quotes: &StockQuotes) {
    for rows in [&mut card.kospi.net_buy, &mut card.kospi.net_sell, &mut card.kosdaq.net_buy, &mut card.kosdaq.net_sell] {
        for row in rows {
            row.change_rate = row.change_rate.or_else(|| StockCode::parse(&row.code.0).ok().and_then(|code| quotes.get(code)).map(|quote| quote.change_rate));
        }
    }
}

pub async fn fetch_net_leaders(
    source: &dyn OverviewSource,
    broker: Broker,
    ask: NetLeaderAsk<'_>,
    clock: &Clock,
) -> Result<MarketNetLeaders, SourceError> {
    let board = fetch_board(source, &ask).await?;
    Ok(MarketNetLeaders {
        investor: ask.investor,
        period: ask.period,
        received_at: UnixSeconds(clock.now().unix()),
        source: broker,
        kospi: present_side(&board.kospi),
        kosdaq: present_side(&board.kosdaq),
    })
}

async fn shared_net_leaders_for<H: OverviewHost + ?Sized>(host: &H, investor: NetLeaderInvestor, period: NetLeaderPeriod) -> Option<MarketNetLeaders> {
    let now = host.overview_clock().now();
    let (loaded, today_open, obs_open) = shared::fresh_board(host, DataKind::MarketNetLeaders, &host.overview_shared().market_net_leaders, now).await?;
    let mut card = loaded.body.find(investor, period).cloned()?;
    let quotes = StockQuotes::read_with_days(host.overview_shared(), now, today_open, obs_open);
    fill_rates(&mut card, &quotes);
    Some(card)
}

pub async fn net_leaders<H: OverviewHost>(State(host): State<Arc<H>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketNetLeaders>, ApiFailure> {
    let investor = parse_investor(&query)?;
    let period = parse_period(&query)?;
    let shared = shared_net_leaders_for(host.as_ref(), investor, period).await.ok_or_else(|| ApiFailure::new(ApiErrorCode::NotPrepared, "순매수 상위 종목이 아직 준비되지 않았습니다"));
    let st = match shared_or_broker(host.as_ref(), shared)? {
        Answer::Shared(card) => return Ok(Json(card)),
        Answer::AskBroker(st) => st,
    };
    let picked = overview_source(st);
    let book = &st.market_overview;
    let range = net_leader_range(host.overview_calendar_paths(), st.clock.now(), period).await.ok_or_else(|| ApiFailure::new(ApiErrorCode::NotPrepared, "거래일을 확인하지 못했습니다"))?;
    let directory = feature_symbol_list(st).await.ok();
    let shown = |code: StockCode| !directory.as_ref().and_then(|directory| directory.get(Symbol::Stock(code))).is_some_and(|info| matches!(info.kind, SymbolKind::Etf | SymbolKind::Etn));
    let ask = NetLeaderAsk { investor, period, range, priority: Priority::Screen, shown: &shown };
    let (fetched_at, board) = book
        .net_leaders_cache
        .get_or_fetch((picked.broker, investor, period), &st.clock, || book.ticket(), || fetch_board(picked.source.as_ref(), &ask))
        .await
        .map_err(|e| Lookup::MarketOverview.failure(BarError::from(e), st.clock.now()))?;
    let mut card = MarketNetLeaders {
        investor,
        period,
        received_at: UnixSeconds(fetched_at.unix()),
        source: picked.broker,
        kospi: present_side(&board.kospi),
        kosdaq: present_side(&board.kosdaq),
    };
    let quotes = StockQuotes::read(st, st.clock.now()).await;
    fill_rates(&mut card, &quotes);
    Ok(Json(card))
}
