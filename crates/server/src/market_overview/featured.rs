use std::collections::HashSet;
use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use domain::{KstTime, StockCode, Symbol};

use super::derived::StockCatalog;
use super::dto::{MarketFeatured, MarketFeaturedList, MarketFeaturedNote, MarketFeaturedStock, MarketOverviewPart};
use super::list_cache::ListCache;
use super::shared::{self, Answer, shared_or_broker};
use super::stock_quotes::StockQuotes;
use super::{OverviewHost, overview_source};
use crate::api::{ApiErrorCode, ApiErrorReason, Broker, SymbolCode, UnixSeconds};
use crate::bars::BarError;
use crate::clock::Clock;
use crate::http::{ApiFailure, Lookup};
use crate::market_source::{FeaturedKind, FeaturedList, FeaturedNote, OverviewSource, Priority, SourceError};
use crate::shared_data::DataKind;

const FEATURED_SHOWN: usize = 30;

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

fn present_list(list: &FeaturedList, fetched_at: KstTime, hidden: &HashSet<StockCode>) -> MarketFeaturedList {
    let stocks: Vec<_> = list.stocks.iter().filter(|stock| !hidden.contains(&stock.code)).collect();
    let shown = stocks
        .iter()
        .take(FEATURED_SHOWN)
        .map(|stock| MarketFeaturedStock {
            code: SymbolCode(Symbol::Stock(stock.code).as_wire()),
            name: stock.name.clone(),
            price: stock.price,
            change_rate: stock.change_rate,
            note: present_note(&stock.note, fetched_at),
        })
        .collect();
    MarketFeaturedList { total: u32::try_from(stocks.len()).unwrap_or(u32::MAX), truncated: list.truncated, stocks: shown }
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

fn sanitize_failed_parts(card: &mut MarketFeatured, now: KstTime) {
    for part in [&mut card.limit_up, &mut card.limit_down, &mut card.new_high, &mut card.new_low, &mut card.volume_surge, &mut card.vi] {
        if let MarketOverviewPart::Failed { error } = part {
            *error = crate::http::sanitize_shared_error(error.clone(), now);
        }
    }
}

fn build_featured_card(parts: [Result<(KstTime, FeaturedList), SourceError>; 6], broker: Broker, now: KstTime, hidden: &HashSet<StockCode>) -> FetchedFeatured {
    let received_at = parts
        .iter()
        .filter_map(|result| result.as_ref().ok().map(|(fetched_at, _)| fetched_at.unix()))
        .max()
        .map(UnixSeconds);
    let [limit_up, limit_down, new_high, new_low, volume_surge, vi] = parts;
    let mut ok_count = 0usize;
    let mut failed_count = 0usize;
    let mut present_part = |result: Result<(KstTime, FeaturedList), SourceError>| match result {
        Ok((fetched_at, list)) => {
            ok_count += 1;
            MarketOverviewPart::Ok { value: present_list(&list, fetched_at, hidden) }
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

pub async fn fetch_featured(source: &dyn OverviewSource, broker: Broker, priority: Priority, clock: &Clock, hidden: &HashSet<StockCode>) -> FetchedFeatured {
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
    build_featured_card([limit_up, limit_down, new_high, new_low, volume_surge, vi], broker, clock.now(), hidden)
}

async fn shared_featured_card<H: OverviewHost + ?Sized>(host: &H) -> Option<MarketFeatured> {
    let now = host.overview_clock().now();
    let (loaded, today_open, obs_open) = shared::fresh_board(host, DataKind::MarketFeatured, &host.overview_shared().market_featured, now).await?;
    let mut card = loaded.body.card.clone();
    let quotes = StockQuotes::read_with_days(host.overview_shared(), now, today_open, obs_open);
    fill_quotes(&mut card, &quotes);
    if host.operator_sources().is_none() {
        sanitize_failed_parts(&mut card, now);
    }
    Some(card)
}

pub async fn featured<H: OverviewHost>(State(host): State<Arc<H>>) -> Result<Json<MarketFeatured>, ApiFailure> {
    let shared = shared_featured_card(host.as_ref()).await.ok_or_else(|| ApiFailure::new(ApiErrorCode::NotPrepared, "특징 종목 목록이 아직 준비되지 않았습니다"));
    let st = match shared_or_broker(host.as_ref(), shared)? {
        Answer::Shared(card) => return Ok(Json(card)),
        Answer::AskBroker(st) => st,
    };
    let picked = overview_source(st);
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
    let parts = [limit_up, limit_down, new_high, new_low, volume_surge, vi];
    let is_unsupported = |result: &Result<(KstTime, FeaturedList), SourceError>| matches!(result, Err(SourceError::Failed(failure)) if failure.reason == ApiErrorReason::UnsupportedBySource);
    if parts.iter().all(is_unsupported) {
        let [first, ..] = parts;
        return Err(Lookup::MarketOverview.failure(BarError::from(first.unwrap_err()), st.clock.now()));
    }
    let now = st.clock.now();
    let hidden = st.symbols.updates().borrow().as_deref().map(StockCatalog::from_directory).unwrap_or_default().excluded;
    let mut card = build_featured_card(parts, picked.broker, now, &hidden).card;
    let quotes = StockQuotes::read(st, now).await;
    fill_quotes(&mut card, &quotes);
    Ok(Json(card))
}
