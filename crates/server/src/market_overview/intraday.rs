use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstDate, KstTime};

use super::cards::{MILLION_WON_PER_EOK, Params};
use super::dto::*;
use super::samples::{Sample, SampleValue};
use super::session::{FUTURES_OPENS, FUTURES_TALLY_CLOSES, FUTURES_TRADING_ENDS, intraday_flow_window, is_futures_night_minute, observation_day, phase_at};
use super::shared;
use super::snapshot_store::{PersistParams, SnapshotMetric, SnapshotScope, load_snapshot, persist_snapshot};
use super::{OverviewHost, host_is_trading_day};
use crate::api::{self, Broker, Market};
use crate::http::{ApiFailure, AppState};
use crate::market_source::IndexFutures;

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

struct LatestFuturesPrice<'a> {
    order: (i64, i64),
    contract_code: &'a str,
    contract_month: &'a str,
    price: f64,
    base_price: f64,
}

fn update_latest_field<T: Copy>(slot: &mut Option<((i64, i64), T)>, order: (i64, i64), candidate: Option<T>) {
    if let Some(value) = candidate
        && slot.is_none_or(|(best, _)| order >= best)
    {
        *slot = Some((order, value));
    }
}

fn build_futures_quote_in(
    samples: &[Sample],
    in_session: impl Fn(KstTime) -> bool,
    include_basis: bool,
    mut on_point: impl FnMut(i64, i64, f64),
) -> Option<MarketOverviewFuturesQuote> {
    let mut latest: Option<LatestFuturesPrice<'_>> = None;
    let mut best_basis: Option<((i64, i64), f64)> = None;
    let mut best_open_interest: Option<((i64, i64), i64)> = None;
    let mut best_volume: Option<((i64, i64), i64)> = None;

    for sample in samples {
        let SampleValue::FuturesPrice { index, contract_code, contract_month, price, base_price, basis, open_interest, volume } = &sample.value else {
            continue;
        };
        if *index != IndexFutures::Kospi200 || !in_session(KstTime::from_unix(sample.at)) {
            continue;
        }
        on_point(sample.at, sample.received_at, *price);
        let order = (sample.at, sample.received_at);
        if latest.as_ref().is_none_or(|current| order >= current.order) {
            latest = Some(LatestFuturesPrice {
                order,
                contract_code: contract_code.as_str(),
                contract_month: contract_month.as_str(),
                price: *price,
                base_price: *base_price,
            });
        }
        if include_basis {
            update_latest_field(&mut best_basis, order, *basis);
        }
        update_latest_field(&mut best_open_interest, order, *open_interest);
        update_latest_field(&mut best_volume, order, *volume);
    }

    let latest = latest?;
    let change = latest.price - latest.base_price;
    let change_rate = if latest.base_price > 0.0 { change / latest.base_price * 100.0 } else { 0.0 };
    Some(MarketOverviewFuturesQuote {
        contract_code: latest.contract_code.to_owned(),
        contract_month: latest.contract_month.to_owned(),
        price: latest.price,
        base_price: latest.base_price,
        change,
        change_rate,
        basis: best_basis.map(|(_, value)| value),
        open_interest: best_open_interest.map(|(_, value)| value),
        volume: best_volume.map(|(_, value)| value),
    })
}

fn build_futures_quote(samples: &[Sample]) -> Option<MarketOverviewFuturesQuote> {
    build_futures_quote_in(samples, |at| (FUTURES_OPENS..=FUTURES_TRADING_ENDS).contains(&at.kst_time_of_day()), true, |_, _, _| {})
}

fn build_futures_night(samples: &[Sample], session_day: KstDate) -> Option<MarketOverviewFuturesNight> {
    let mut points_by_at: BTreeMap<i64, (i64, f64)> = BTreeMap::new();
    let quote = build_futures_quote_in(samples, is_futures_night_minute, false, |at, received_at, price| {
        if points_by_at.get(&at).is_none_or(|(prev_received, _)| received_at >= *prev_received) {
            points_by_at.insert(at, (received_at, price));
        }
    })?;
    let points = points_by_at
        .into_iter()
        .map(|(at, (_, price))| MarketOverviewFuturesNightPoint { at: api::UnixSeconds(at), price })
        .collect();
    Some(MarketOverviewFuturesNight { session_day: api::KstDate(session_day), quote, points })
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
    let is_trading_day = host_is_trading_day(host, now.kst_date()).await;
    let market_phase = phase_at(now, is_trading_day);
    let context = |latest: Option<KstTime>, source: Broker| MarketOverviewContext {
        market: params.market,
        phase: market_phase,
        received_at: latest.map(|t| api::UnixSeconds(t.unix())),
        source,
    };
    let obs_day = observation_day(now);
    let window = intraday_flow_window(now, is_trading_day);
    let (obs_samples, source) = shared::samples_with_broker(host, now, params.market);
    let obs_night = (params.market == Market::Kospi).then(|| build_futures_night(&obs_samples, obs_day)).flatten();
    let window_is_open = host_is_trading_day(host, window.day).await;
    let today_samples = if window.day == obs_day && window_is_open { obs_samples.as_slice() } else { &[] };
    let points = build_intraday_points(today_samples);
    let scope_key = SnapshotScope::from_market(params.market);

    let night_with = |previous: Option<&(KstDate, Vec<Sample>, Broker)>| {
        obs_night.clone().or_else(|| {
            (params.market == Market::Kospi)
                .then(|| previous.and_then(|(day, prev_samples, _)| build_futures_night(prev_samples, *day)))
                .flatten()
        })
    };

    if !points.is_empty() {
        persist_snapshot(
            host.overview_snapshots(),
            &host.overview_book().snapshot_throttle,
            PersistParams { metric: SnapshotMetric::IntradayFlow, scope: scope_key, trading_day: window.day, now, phase: market_phase, force: false },
            &points,
        )
        .await;
        let previous = (params.market == Market::Kospi && obs_night.is_none())
            .then(|| shared::previous_samples_with_broker(host, now, Market::Kospi))
            .flatten();
        return Ok(Json(MarketOverviewIntradayFlow {
            context: context(latest_received_at(today_samples), source),
            day: api::KstDate(window.day),
            points,
            snapshot_day: None,
            futures_quote: build_futures_quote(today_samples),
            futures_night: night_with(previous.as_ref()),
        }));
    }

    let previous_raw = (window.allow_fallback || (params.market == Market::Kospi && obs_night.is_none()))
        .then(|| shared::previous_samples_with_broker(host, now, params.market))
        .flatten();
    let futures_night = night_with(previous_raw.as_ref());
    let previous_is_open = match &previous_raw {
        Some((day, _, _)) => host_is_trading_day(host, *day).await,
        None => false,
    };
    let stored = load_snapshot::<Vec<MarketOverviewIntradayPoint>>(host.overview_snapshots(), SnapshotMetric::IntradayFlow, scope_key)
        .await
        .filter(|saved| !saved.value.is_empty() && (window.allow_fallback || saved.trading_day == window.day))
        .map(|saved| IntradayFallback {
            day: saved.trading_day,
            points: saved.value,
            latest: Some(KstTime::from_unix(saved.saved_at)),
            source,
            futures_quote: None,
        });
    let stored = match stored {
        Some(saved) if host_is_trading_day(host, saved.day).await => Some(saved),
        _ => None,
    };
    let previous = (window.allow_fallback && previous_is_open).then_some(previous_raw).flatten().and_then(|(day, prev_samples, prev_source)| {
        let prev_points = build_intraday_points(&prev_samples);
        (!prev_points.is_empty()).then(|| IntradayFallback {
            day,
            points: prev_points,
            latest: latest_received_at(&prev_samples),
            source: prev_source,
            futures_quote: build_futures_quote(&prev_samples),
        })
    });
    let previous_quote = previous.as_ref().and_then(|prev| prev.futures_quote.clone().map(|quote| (prev.day, quote)));
    if let Some(mut chosen) = [stored, previous].into_iter().flatten().max_by_key(|candidate| (candidate.day, candidate.points.len())) {
        if chosen.futures_quote.is_none()
            && let Some((prev_day, prev_quote)) = previous_quote
            && chosen.day == prev_day
        {
            chosen.futures_quote = Some(prev_quote);
        }
        return Ok(Json(MarketOverviewIntradayFlow {
            context: context(chosen.latest, chosen.source),
            day: api::KstDate(chosen.day),
            points: chosen.points,
            snapshot_day: Some(api::KstDate(chosen.day)),
            futures_quote: chosen.futures_quote,
            futures_night,
        }));
    }
    Ok(Json(MarketOverviewIntradayFlow {
        context: context(latest_received_at(today_samples), source),
        day: api::KstDate(window.day),
        points,
        snapshot_day: None,
        futures_quote: None,
        futures_night,
    }))
}

#[cfg(test)]
#[path = "intraday_tests.rs"]
mod futures_price_tests;
