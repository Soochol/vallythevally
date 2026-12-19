use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstTime, StockCode, Symbol};

use super::dto::{MarketNetLeaderRow, MarketNetLeaderSides, MarketNetLeaders};
use super::list_cache::ListCache;
use super::session::{board_matches_day, observation_day};
use super::stock_quotes::StockQuotes;
use super::{OverviewHost, host_trading_days, overview_source};
use crate::api::{ApiErrorCode, Broker, Market, RankingInvestor, SymbolCode, UnixSeconds};
use crate::bars::BarError;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::market_source::{NetLeader, NetLeaderSide, OverviewSource, Priority, SourceError};
use crate::shared_data::DataKind;

const NET_LEADER_ROWS: usize = 5;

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

pub(crate) type NetLeadersCache = ListCache<(Broker, RankingInvestor), NetLeaderBoard>;

fn parse_investor(query: &HashMap<String, String>) -> Result<RankingInvestor, ApiFailure> {
    let text = query.get("investor").ok_or_else(|| ApiFailure::bad_request("investor가 없습니다"))?;
    serde_json::from_value(serde_json::Value::String(text.clone())).map_err(|_| ApiFailure::bad_request(format!("investor를 알 수 없습니다: {text}")))
}

async fn fetch_board(source: &dyn OverviewSource, investor: RankingInvestor, priority: Priority) -> Result<NetLeaderBoard, SourceError> {
    let ask = |market: Market, side: NetLeaderSide| async move {
        let mut rows = source.net_leaders(investor, market, side, priority).await?;
        rows.truncate(NET_LEADER_ROWS);
        Ok::<_, SourceError>(rows)
    };
    let (kospi_buy, kospi_sell, kosdaq_buy, kosdaq_sell) = futures::try_join!(
        ask(Market::Kospi, NetLeaderSide::Buying),
        ask(Market::Kospi, NetLeaderSide::Selling),
        ask(Market::Kosdaq, NetLeaderSide::Buying),
        ask(Market::Kosdaq, NetLeaderSide::Selling),
    )?;
    Ok(NetLeaderBoard { kospi: SideBoard { net_buy: kospi_buy, net_sell: kospi_sell }, kosdaq: SideBoard { net_buy: kosdaq_buy, net_sell: kosdaq_sell } })
}

fn present_side(side: &SideBoard, quotes: Option<&StockQuotes>) -> MarketNetLeaderSides {
    let rows = |leaders: &[NetLeader]| {
        leaders
            .iter()
            .map(|leader| MarketNetLeaderRow {
                code: SymbolCode(Symbol::Stock(leader.code).as_wire()),
                name: leader.name.clone(),
                net_eok: leader.net_eok,
                change_rate: quotes.and_then(|q| q.get(leader.code)).map(|quote| quote.change_rate),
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
    investor: RankingInvestor,
    priority: Priority,
    now: KstTime,
) -> Result<MarketNetLeaders, SourceError> {
    let board = fetch_board(source, investor, priority).await?;
    Ok(MarketNetLeaders {
        investor,
        received_at: UnixSeconds(now.unix()),
        source: broker,
        kospi: present_side(&board.kospi, None),
        kosdaq: present_side(&board.kosdaq, None),
    })
}

pub(crate) async fn shared_net_leaders<H: OverviewHost + ?Sized>(host: &H, query: &HashMap<String, String>) -> Result<Json<MarketNetLeaders>, ApiFailure> {
    let investor = parse_investor(query)?;
    let now = host.overview_clock().now();
    let (_, obs_open) = host_trading_days(host, now).await;
    let expected_day = observation_day(now).yyyymmdd();
    let shared = host.overview_shared();
    let board = shared
        .is_ready(DataKind::MarketNetLeaders)
        .then(|| shared.market_net_leaders.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, !obs_open));
    let Some(mut card) = board.and_then(|loaded| loaded.body.find(investor).cloned()) else {
        return Err(ApiFailure::new(ApiErrorCode::NotPrepared, "수집기가 아직 순매수 상위 종목을 만들지 않았습니다"));
    };
    let quotes = StockQuotes::read(host, now).await;
    fill_rates(&mut card, &quotes);
    Ok(Json(card))
}

pub async fn net_leaders(State(st): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketNetLeaders>, ApiFailure> {
    match shared_net_leaders(st.as_ref(), &query).await {
        Ok(card) => return Ok(card),
        Err(err) if err.code() == ApiErrorCode::BadRequest => return Err(err),
        Err(_) => {}
    }
    let investor = parse_investor(&query)?;
    let picked = overview_source(&st);
    let book = &st.market_overview;
    let (fetched_at, board) = book
        .net_leaders_cache
        .get_or_fetch((picked.broker, investor), &st.clock, || book.ticket(), || fetch_board(picked.source.as_ref(), investor, Priority::Screen))
        .await
        .map_err(|e| Lookup::MarketOverview.failure(BarError::from(e), st.clock.now()))?;
    let quotes = StockQuotes::read(st.as_ref(), st.clock.now()).await;
    Ok(Json(MarketNetLeaders {
        investor,
        received_at: UnixSeconds(fetched_at.unix()),
        source: picked.broker,
        kospi: present_side(&board.kospi, Some(&quotes)),
        kosdaq: present_side(&board.kosdaq, Some(&quotes)),
    }))
}
