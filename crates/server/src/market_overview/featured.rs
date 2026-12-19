use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use domain::{KstTime, Symbol};

use super::dto::{MarketFeatured, MarketFeaturedList, MarketFeaturedNote, MarketFeaturedStock, MarketOverviewPart};
use super::list_cache::ListCache;
use super::overview_source;
use super::stock_quotes::StockQuotes;
use crate::api::{ApiErrorReason, Broker, SymbolCode, UnixSeconds};
use crate::bars::BarError;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::market_source::{FeaturedKind, FeaturedList, FeaturedNote, Priority, SourceError};

const FEATURED_SHOWN: usize = 5;

pub(crate) type FeaturedCache = ListCache<(Broker, FeaturedKind), FeaturedList>;

fn present_note(note: &FeaturedNote, today: KstTime) -> MarketFeaturedNote {
    match note {
        FeaturedNote::LimitStreak { days } => MarketFeaturedNote::LimitStreak { days: *days },
        FeaturedNote::NewExtreme { days } => MarketFeaturedNote::NewExtreme { days: *days },
        FeaturedNote::VolumeSurge { surge_rate } => MarketFeaturedNote::VolumeSurge { surge_rate: *surge_rate },
        FeaturedNote::Vi { vi_kind, at, count } => MarketFeaturedNote::Vi { vi_kind: *vi_kind, at: Some(UnixSeconds(KstTime::from_kst_civil(today.kst_date(), *at).unix())), count: *count },
    }
}

fn present_list(list: &FeaturedList, quotes: &StockQuotes, fetched_at: KstTime) -> MarketFeaturedList {
    let shown = list
        .stocks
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
    MarketFeaturedList { total: u32::try_from(list.stocks.len()).unwrap_or(u32::MAX), truncated: list.truncated, stocks: shown }
}

pub async fn featured(State(st): State<Arc<AppState>>) -> Result<Json<MarketFeatured>, ApiFailure> {
    let picked = overview_source(&st);
    let book = &st.market_overview;
    let source = picked.source.as_ref();
    let fetch = |kind: FeaturedKind| book.featured_cache.get_or_fetch((picked.broker, kind), &st.clock, || book.ticket(), move || source.featured_list(kind, Priority::Screen));
    let (limit_up, limit_down, new_high, new_low, volume_surge, vi) = tokio::join!(
        fetch(FeaturedKind::LimitUp),
        fetch(FeaturedKind::LimitDown),
        fetch(FeaturedKind::NewHigh),
        fetch(FeaturedKind::NewLow),
        fetch(FeaturedKind::VolumeSurge),
        fetch(FeaturedKind::Vi),
    );
    let is_unsupported = |result: &Result<(KstTime, FeaturedList), SourceError>| matches!(result, Err(SourceError::Failed(failure)) if failure.reason == ApiErrorReason::UnsupportedBySource);
    if [&limit_up, &limit_down, &new_high, &new_low, &volume_surge, &vi].into_iter().all(is_unsupported) {
        let error = limit_up.unwrap_err();
        return Err(Lookup::MarketOverview.failure(BarError::from(error), st.clock.now()));
    }
    let received_at = [&limit_up, &limit_down, &new_high, &new_low, &volume_surge, &vi]
        .into_iter()
        .filter_map(|result| result.as_ref().ok().map(|(fetched_at, _)| fetched_at.unix()))
        .max()
        .map(UnixSeconds);
    let now = st.clock.now();
    let quotes = StockQuotes::read(st.as_ref(), now).await;
    let present_part = |result: Result<(KstTime, FeaturedList), SourceError>| match result {
        Ok((fetched_at, list)) => MarketOverviewPart::Ok { value: present_list(&list, &quotes, fetched_at) },
        Err(error) => MarketOverviewPart::Failed { error: Lookup::MarketOverview.failure(BarError::from(error), now).into_body() },
    };
    Ok(Json(MarketFeatured {
        received_at,
        source: picked.broker,
        limit_up: present_part(limit_up),
        limit_down: present_part(limit_down),
        new_high: present_part(new_high),
        new_low: present_part(new_low),
        volume_surge: present_part(volume_surge),
        vi: present_part(vi),
    }))
}
