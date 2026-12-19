use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use domain::{KstTime, StockCode, Symbol};

use super::dto::{MarketFeatured, MarketFeaturedList, MarketFeaturedNote, MarketFeaturedStock, MarketOverviewPart};
use super::list_cache::ListCache;
use super::session::{board_matches_day, observation_day};
use super::stock_quotes::StockQuotes;
use super::{OverviewHost, host_trading_days, overview_source};
use crate::api::{ApiErrorCode, ApiErrorReason, Broker, SymbolCode, UnixSeconds};
use crate::bars::BarError;
use crate::clock::Clock;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::market_source::{FeaturedKind, FeaturedList, FeaturedNote, OverviewSource, Priority, SourceError};
use crate::shared_data::DataKind;

const FEATURED_SHOWN: usize = 5;

pub(crate) type FeaturedCache = ListCache<(Broker, FeaturedKind), FeaturedList>;

pub struct FetchedFeatured {
    pub card: MarketFeatured,
    pub ok_count: usize,
    pub failed_count: usize,
}

fn present_note(note: &FeaturedNote, today: KstTime) -> MarketFeaturedNote {
    match note {
        FeaturedNote::LimitStreak { days } => MarketFeaturedNote::LimitStreak { days: *days },
        FeaturedNote::NewExtreme { days } => MarketFeaturedNote::NewExtreme { days: *days },
        FeaturedNote::VolumeSurge { surge_rate } => MarketFeaturedNote::VolumeSurge { surge_rate: *surge_rate },
        FeaturedNote::Vi { vi_kind, at, count } => MarketFeaturedNote::Vi { vi_kind: *vi_kind, at: Some(UnixSeconds(KstTime::from_kst_civil(today.kst_date(), *at).unix())), count: *count },
    }
}

fn present_list(list: &FeaturedList, quotes: Option<&StockQuotes>, fetched_at: KstTime) -> MarketFeaturedList {
    let shown = list
        .stocks
        .iter()
        .take(FEATURED_SHOWN)
        .map(|stock| {
            let quote = quotes.and_then(|q| q.get(stock.code));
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

fn fill_quotes(card: &mut MarketFeatured, quotes: &StockQuotes) {
    for part in [&mut card.limit_up, &mut card.limit_down, &mut card.new_high, &mut card.new_low, &mut card.volume_surge, &mut card.vi] {
        if let MarketOverviewPart::Ok { value } = part {
            for stock in &mut value.stocks {
                if (stock.price.is_none() || stock.change_rate.is_none())
                    && let Some(quote) = StockCode::parse(&stock.code.0).ok().and_then(|code| quotes.get(code))
                {
                    stock.price = stock.price.or(Some(quote.price));
                    stock.change_rate = stock.change_rate.or(Some(quote.change_rate));
                }
            }
        }
    }
}

pub async fn fetch_featured(source: &dyn OverviewSource, broker: Broker, priority: Priority, clock: &Clock) -> FetchedFeatured {
    let ask = |kind: FeaturedKind| async move {
        let result = source.featured_list(kind, priority).await;
        let at = clock.now();
        result.map(|list| (at, list))
    };
    let (limit_up, limit_down, new_high, new_low, volume_surge, vi) = tokio::join!(
        ask(FeaturedKind::LimitUp),
        ask(FeaturedKind::LimitDown),
        ask(FeaturedKind::NewHigh),
        ask(FeaturedKind::NewLow),
        ask(FeaturedKind::VolumeSurge),
        ask(FeaturedKind::Vi),
    );
    let received_at = [&limit_up, &limit_down, &new_high, &new_low, &volume_surge, &vi]
        .into_iter()
        .filter_map(|result| result.as_ref().ok().map(|(fetched_at, _)| fetched_at.unix()))
        .max()
        .map(UnixSeconds);
    let now = clock.now();
    let mut ok_count = 0usize;
    let mut failed_count = 0usize;
    let mut present_part = |result: Result<(KstTime, FeaturedList), SourceError>| match result {
        Ok((fetched_at, list)) => {
            ok_count += 1;
            MarketOverviewPart::Ok { value: present_list(&list, None, fetched_at) }
        }
        Err(error) => {
            failed_count += 1;
            MarketOverviewPart::Failed { error: Lookup::MarketOverview.failure(BarError::from(error), now).into_body() }
        }
    };
    let card = MarketFeatured {
        received_at,
        source: broker,
        limit_up: present_part(limit_up),
        limit_down: present_part(limit_down),
        new_high: present_part(new_high),
        new_low: present_part(new_low),
        volume_surge: present_part(volume_surge),
        vi: present_part(vi),
    };
    FetchedFeatured { card, ok_count, failed_count }
}

pub(crate) async fn shared_featured<H: OverviewHost + ?Sized>(host: &H) -> Result<Json<MarketFeatured>, ApiFailure> {
    let now = host.overview_clock().now();
    let (_, obs_open) = host_trading_days(host, now).await;
    let expected_day = observation_day(now).yyyymmdd();
    let shared = host.overview_shared();
    let board = shared
        .is_ready(DataKind::MarketFeatured)
        .then(|| shared.market_featured.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, !obs_open));
    let Some(loaded) = board else {
        return Err(ApiFailure::new(ApiErrorCode::NotPrepared, "수집기가 아직 특징 종목 목록을 만들지 않았습니다"));
    };
    let mut card = loaded.body.card.clone();
    let quotes = StockQuotes::read(host, now).await;
    fill_quotes(&mut card, &quotes);
    Ok(Json(card))
}

pub async fn featured(State(st): State<Arc<AppState>>) -> Result<Json<MarketFeatured>, ApiFailure> {
    if let Ok(card) = shared_featured(st.as_ref()).await {
        return Ok(card);
    }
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
        Ok((fetched_at, list)) => MarketOverviewPart::Ok { value: present_list(&list, Some(&quotes), fetched_at) },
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
