use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use domain::Symbol;

use super::dto::{MarketNetLeaderRow, MarketNetLeaderSides, MarketNetLeaders};
use super::list_cache::ListCache;
use super::overview_source;
use super::stock_quotes::StockQuotes;
use crate::api::{Broker, Market, RankingInvestor, SymbolCode, UnixSeconds};
use crate::bars::BarError;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::market_source::{NetLeader, NetLeaderSide, OverviewSource, Priority, SourceError};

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

async fn fetch_board(source: &dyn OverviewSource, investor: RankingInvestor) -> Result<NetLeaderBoard, SourceError> {
    let ask = |market: Market, side: NetLeaderSide| async move {
        let mut rows = source.net_leaders(investor, market, side, Priority::Screen).await?;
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

fn present_side(side: &SideBoard, quotes: &StockQuotes) -> MarketNetLeaderSides {
    let rows = |leaders: &[NetLeader]| {
        leaders
            .iter()
            .map(|leader| MarketNetLeaderRow {
                code: SymbolCode(Symbol::Stock(leader.code).as_wire()),
                name: leader.name.clone(),
                net_eok: leader.net_eok,
                change_rate: quotes.get(leader.code).map(|quote| quote.change_rate),
            })
            .collect()
    };
    MarketNetLeaderSides { net_buy: rows(&side.net_buy), net_sell: rows(&side.net_sell) }
}

pub async fn net_leaders(State(st): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketNetLeaders>, ApiFailure> {
    let investor = parse_investor(&query)?;
    let picked = overview_source(&st);
    let book = &st.market_overview;
    let (fetched_at, board) = book
        .net_leaders_cache
        .get_or_fetch((picked.broker, investor), &st.clock, || book.ticket(), || fetch_board(picked.source.as_ref(), investor))
        .await
        .map_err(|e| Lookup::MarketOverview.failure(BarError::from(e), st.clock.now()))?;
    let quotes = StockQuotes::read(st.as_ref(), st.clock.now()).await;
    Ok(Json(MarketNetLeaders {
        investor,
        received_at: UnixSeconds(fetched_at.unix()),
        source: picked.broker,
        kospi: present_side(&board.kospi, &quotes),
        kosdaq: present_side(&board.kosdaq, &quotes),
    }))
}
