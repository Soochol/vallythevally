use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use domain::{KstTime, Symbol};

use super::dto::{MarketFeatured, MarketFeaturedList, MarketFeaturedNote, MarketFeaturedStock};
use super::list_cache::ListCache;
use super::overview_source;
use super::stock_quotes::StockQuotes;
use crate::api::{Broker, SymbolCode, UnixSeconds};
use crate::bars::BarError;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::market_source::{FeaturedBoard, FeaturedNote, FeaturedStock, Priority};

const FEATURED_SHOWN: usize = 5;

pub(crate) type FeaturedCache = ListCache<Broker, FeaturedBoard>;

fn present_note(note: &FeaturedNote, today: KstTime) -> MarketFeaturedNote {
    match note {
        FeaturedNote::LimitStreak { days } => MarketFeaturedNote::LimitStreak { days: *days },
        FeaturedNote::NewExtreme { days } => MarketFeaturedNote::NewExtreme { days: *days },
        FeaturedNote::VolumeSurge { surge_rate } => MarketFeaturedNote::VolumeSurge { surge_rate: *surge_rate },
        FeaturedNote::Vi { vi_kind, at, count } => MarketFeaturedNote::Vi { vi_kind: *vi_kind, at: Some(UnixSeconds(KstTime::from_kst_civil(today.kst_date(), *at).unix())), count: *count },
    }
}

fn present_list(stocks: &[FeaturedStock], quotes: &StockQuotes, fetched_at: KstTime) -> MarketFeaturedList {
    let shown = stocks
        .iter()
        .take(FEATURED_SHOWN)
        .map(|stock| {
            let quote = quotes.get(stock.code);
            MarketFeaturedStock {
                code: SymbolCode(Symbol::Stock(stock.code).as_wire()),
                name: stock.name.clone(),
                price: stock.price.or(quote.map(|quote| quote.price)),
                change_rate: stock.change_rate.or(quote.map(|quote| quote.change_rate)),
                note: present_note(&stock.note, fetched_at),
            }
        })
        .collect();
    MarketFeaturedList { total: u32::try_from(stocks.len()).unwrap_or(u32::MAX), stocks: shown }
}

pub async fn featured(State(st): State<Arc<AppState>>) -> Result<Json<MarketFeatured>, ApiFailure> {
    let picked = overview_source(&st);
    let book = &st.market_overview;
    let (fetched_at, board) = book
        .featured_cache
        .get_or_fetch(picked.broker, &st.clock, || book.ticket(), || picked.source.featured(Priority::Screen))
        .await
        .map_err(|e| Lookup::MarketOverview.failure(BarError::from(e), st.clock.now()))?;
    let quotes = StockQuotes::read(st.as_ref(), st.clock.now()).await;
    Ok(Json(MarketFeatured {
        received_at: UnixSeconds(fetched_at.unix()),
        source: picked.broker,
        limit_up: present_list(&board.limit_up, &quotes, fetched_at),
        limit_down: present_list(&board.limit_down, &quotes, fetched_at),
        new_high: present_list(&board.new_high, &quotes, fetched_at),
        new_low: present_list(&board.new_low, &quotes, fetched_at),
        volume_surge: present_list(&board.volume_surge, &quotes, fetched_at),
        vi: present_list(&board.vi, &quotes, fetched_at),
    }))
}
