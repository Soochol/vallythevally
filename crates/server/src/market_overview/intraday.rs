use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use domain::{KstDate, KstTime};

use super::cards::{MILLION_WON_PER_EOK, Params};
use super::dto::*;
use super::samples::{Sample, SampleValue};
use super::session::{FUTURES_OPENS, FUTURES_TALLY_CLOSES, FUTURES_TRADING_ENDS, is_futures_night_minute, observation_day, phase_at};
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

fn build_futures_quote(samples: &[Sample]) -> Option<MarketOverviewFuturesQuote> {
    let mut latest: Option<LatestFuturesPrice<'_>> = None;
    let mut best_basis: Option<((i64, i64), f64)> = None;
    let mut best_open_interest: Option<((i64, i64), i64)> = None;
    let mut best_volume: Option<((i64, i64), i64)> = None;

    for sample in samples {
        let SampleValue::FuturesPrice { index, contract_code, contract_month, price, base_price, basis, open_interest, volume } = &sample.value else {
            continue;
        };
        if *index != IndexFutures::Kospi200 || !(FUTURES_OPENS..=FUTURES_TRADING_ENDS).contains(&KstTime::from_unix(sample.at).kst_time_of_day()) {
            continue;
        }
        let order = (sample.at, sample.received_at);
        if latest.as_ref().is_none_or(|current| order > current.order) {
            latest = Some(LatestFuturesPrice {
                order,
                contract_code: contract_code.as_str(),
                contract_month: contract_month.as_str(),
                price: *price,
                base_price: *base_price,
            });
        }
        update_latest_field(&mut best_basis, order, *basis);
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

fn build_futures_night(samples: &[Sample], session_day: KstDate) -> Option<MarketOverviewFuturesNight> {
    let mut points_by_at: BTreeMap<i64, (i64, f64)> = BTreeMap::new();
    let mut latest: Option<LatestFuturesPrice<'_>> = None;
    let mut best_open_interest: Option<((i64, i64), i64)> = None;
    let mut best_volume: Option<((i64, i64), i64)> = None;

    for sample in samples {
        let SampleValue::FuturesPrice { index, contract_code, contract_month, price, base_price, open_interest, volume, .. } = &sample.value else {
            continue;
        };
        if *index != IndexFutures::Kospi200 || !is_futures_night_minute(KstTime::from_unix(sample.at)) {
            continue;
        }
        if points_by_at.get(&sample.at).is_none_or(|(prev_received, _)| sample.received_at >= *prev_received) {
            points_by_at.insert(sample.at, (sample.received_at, *price));
        }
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
        update_latest_field(&mut best_open_interest, order, *open_interest);
        update_latest_field(&mut best_volume, order, *volume);
    }

    let latest = latest?;
    let change = latest.price - latest.base_price;
    let change_rate = if latest.base_price > 0.0 { change / latest.base_price * 100.0 } else { 0.0 };
    let quote = MarketOverviewFuturesQuote {
        contract_code: latest.contract_code.to_owned(),
        contract_month: latest.contract_month.to_owned(),
        price: latest.price,
        base_price: latest.base_price,
        change,
        change_rate,
        basis: None,
        open_interest: best_open_interest.map(|(_, value)| value),
        volume: best_volume.map(|(_, value)| value),
    };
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
    let today_night = (params.market == Market::Kospi).then(|| build_futures_night(&samples, today)).flatten();
    let scope_key = SnapshotScope::from_market(params.market);
    if !points.is_empty() {
        persist_snapshot(
            host.overview_snapshots(),
            &host.overview_book().snapshot_throttle,
            PersistParams { metric: SnapshotMetric::IntradayFlow, scope: scope_key, trading_day: today, now, phase: market_phase, force: false },
            &points,
        )
        .await;
        let futures_night = today_night.or_else(|| {
            (params.market == Market::Kospi)
                .then(|| shared::previous_samples_with_broker(host, now, Market::Kospi))
                .flatten()
                .and_then(|(prev_day, prev_samples, _)| build_futures_night(&prev_samples, prev_day))
        });
        return Ok(Json(MarketOverviewIntradayFlow {
            context: context(latest_received_at(&samples), source),
            day: api::KstDate(today),
            points,
            snapshot_day: None,
            futures_quote: build_futures_quote(&samples),
            futures_night,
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
    let previous_raw = shared::previous_samples_with_broker(host, now, params.market);
    let futures_night = today_night.or_else(|| {
        (params.market == Market::Kospi)
            .then(|| previous_raw.as_ref().and_then(|(day, prev_samples, _)| build_futures_night(prev_samples, *day)))
            .flatten()
    });
    let previous = previous_raw.and_then(|(day, prev_samples, prev_source)| {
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
        context: context(latest_received_at(&samples), source),
        day: api::KstDate(today),
        points,
        snapshot_day: None,
        futures_quote: None,
        futures_night,
    }))
}

#[cfg(test)]
mod futures_price_tests {
    use futures::future::BoxFuture;

    use super::*;
    use crate::clock::Clock;
    use crate::kiwoom_themes::CatalogStore;
    use crate::market_overview::MarketOverview;
    use crate::market_overview::snapshot_store::{SnapshotMetric, SnapshotScope, SnapshotStore, StoredSnapshot};
    use crate::screener::Screener;
    use crate::shared_data::{SAMPLES_FOLDER, SharedData};
    use crate::symbols::SymbolDirectory;

    struct MemorySnapshots {
        stored: Option<StoredSnapshot<String>>,
    }

    impl SnapshotStore for MemorySnapshots {
        fn save(&self, _metric: SnapshotMetric, _scope: SnapshotScope, _trading_day: KstDate, _saved_at: i64, _payload: String) -> BoxFuture<'_, bool> {
            Box::pin(async { true })
        }

        fn load(&self, _metric: SnapshotMetric, _scope: SnapshotScope) -> BoxFuture<'_, Option<StoredSnapshot<String>>> {
            let stored = self.stored.clone();
            Box::pin(async move { stored })
        }
    }

    struct FakeHost {
        clock: Clock,
        shared: Arc<SharedData>,
        symbols: SymbolDirectory,
        book: MarketOverview,
        catalog: CatalogStore,
        snapshots: MemorySnapshots,
    }

    impl FakeHost {
        async fn with_shared_samples(now: KstTime, files: &[(KstDate, Vec<Sample>)]) -> (Self, tempfile::TempDir) {
            Self::with_shared_samples_and_snapshot(now, files, None).await
        }

        async fn with_shared_samples_and_snapshot(
            now: KstTime,
            files: &[(KstDate, Vec<Sample>)],
            stored: Option<StoredSnapshot<String>>,
        ) -> (Self, tempfile::TempDir) {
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
                snapshots: MemorySnapshots { stored },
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

    #[tokio::test]
    async fn stored_snapshot_fallback_fills_futures_quote_from_same_day_previous_samples() {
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
        let stored_points = vec![
            MarketOverviewIntradayPoint {
                at: api::UnixSeconds(time(prev_day, 9, 0).unix()),
                individual_eok: Some(-10),
                foreign_eok: Some(20),
                institution_eok: Some(-10),
                program_eok: Some(5.0),
                futures_individual_eok: None,
                futures_foreign_eok: None,
                futures_institution_eok: None,
                futures_individual_contracts: None,
                futures_foreign_contracts: None,
                futures_institution_contracts: None,
                institution_detail_eok: None,
                program_arbitrage_eok: None,
                program_non_arbitrage_eok: None,
                futures_price: Some(365.0),
            },
            MarketOverviewIntradayPoint {
                at: api::UnixSeconds(time(prev_day, 15, 45).unix()),
                individual_eok: Some(-20),
                foreign_eok: Some(30),
                institution_eok: Some(-10),
                program_eok: Some(8.0),
                futures_individual_eok: None,
                futures_foreign_eok: None,
                futures_institution_eok: None,
                futures_individual_contracts: None,
                futures_foreign_contracts: None,
                futures_institution_contracts: None,
                institution_detail_eok: None,
                program_arbitrage_eok: None,
                program_non_arbitrage_eok: None,
                futures_price: Some(368.0),
            },
        ];
        let stored = StoredSnapshot {
            trading_day: prev_day,
            saved_at: time(prev_day, 15, 45).unix(),
            value: serde_json::to_string(&stored_points).unwrap(),
        };

        let (host, _dir) = FakeHost::with_shared_samples_and_snapshot(time(next_day, 8, 30), &[(prev_day, prev_samples)], Some(stored)).await;
        let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();

        assert_eq!(card.day, api::KstDate(prev_day));
        assert_eq!(card.points.len(), 2);
        let quote = card.futures_quote.expect("같은 날 스냅샷 선택 시 전일 표본의 선물 시세 요약을 채워야 한다");
        assert_eq!(quote.contract_code, "A01612");
        assert_eq!(quote.price, 368.0);
        assert_eq!(quote.basis, Some(0.30));
    }

    fn futures_price_sample(at: KstTime, received_at: i64, price: f64, base_price: f64, basis: Option<f64>, open_interest: Option<i64>, volume: Option<i64>) -> Sample {
        Sample {
            at: at.unix(),
            received_at,
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price,
                base_price,
                basis,
                open_interest,
                volume,
            },
        }
    }

    fn kosdaq_query() -> HashMap<String, String> {
        HashMap::from([("market".to_owned(), "kosdaq".to_owned())])
    }

    #[tokio::test]
    async fn night_samples_assemble_futures_night_using_settlement_base_without_touching_daytime() {
        let day = KstDate::new(2026, 12, 9).unwrap();
        let next = day.add_days(1);
        let samples = vec![
            futures_price_sample(time(day, 15, 45), time(day, 15, 45).unix(), 563.10, 560.00, Some(0.35), Some(310_000), Some(140_000)),
            futures_price_sample(time(day, 18, 0), time(day, 18, 0).unix() + 5, 563.40, 562.80, None, Some(310_100), Some(1_200)),
            futures_price_sample(time(next, 0, 15), time(next, 0, 15).unix() + 10, 564.00, 562.80, None, None, Some(5_600)),
        ];

        let (host, _dir) = FakeHost::with_shared_samples(time(next, 0, 20), &[(day, samples)]).await;
        let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();

        assert_eq!(card.day, api::KstDate(day));
        assert_eq!(card.points.len(), 1);
        assert_eq!(card.points[0].futures_price, Some(563.10));
        let day_quote = card.futures_quote.expect("주간 선물 시세가 유지되어야 한다");
        assert_eq!(day_quote.price, 563.10);
        assert_eq!(day_quote.base_price, 560.00);
        assert_eq!(day_quote.basis, Some(0.35));

        let night = card.futures_night.expect("야간 선물 데이터가 있어야 한다");
        assert_eq!(night.session_day, api::KstDate(day));
        assert_eq!(night.points.len(), 2);
        assert_eq!(night.points[0], MarketOverviewFuturesNightPoint { at: api::UnixSeconds(time(day, 18, 0).unix()), price: 563.40 });
        assert_eq!(night.points[1], MarketOverviewFuturesNightPoint { at: api::UnixSeconds(time(next, 0, 15).unix()), price: 564.00 });
        assert_eq!(night.quote.contract_code, "A01612");
        assert_eq!(night.quote.contract_month, "202612");
        assert_eq!(night.quote.price, 564.00);
        assert_eq!(night.quote.base_price, 562.80);
        assert!((night.quote.change - 1.20).abs() < 1e-9);
        assert!((night.quote.change_rate - (1.20 / 562.80 * 100.0)).abs() < 1e-9);
        assert_eq!(night.quote.basis, None);
        assert_eq!(night.quote.open_interest, Some(310_100));
        assert_eq!(night.quote.volume, Some(5_600));
    }

    #[tokio::test]
    async fn daytime_reads_previous_observation_day_night_and_rollover_fallback_preserves_both() {
        let prev_day = KstDate::new(2026, 12, 9).unwrap();
        let next_day = KstDate::new(2026, 12, 10).unwrap();
        let prev_samples = vec![
            futures_price_sample(time(prev_day, 15, 45), time(prev_day, 15, 45).unix(), 563.10, 560.00, Some(0.25), Some(310_000), Some(150_000)),
            futures_price_sample(time(prev_day, 18, 0), time(prev_day, 18, 0).unix(), 563.50, 562.80, None, Some(310_200), Some(1_100)),
            futures_price_sample(time(next_day, 5, 59), time(next_day, 5, 59).unix(), 564.50, 562.80, None, Some(310_900), Some(8_500)),
        ];

        let (rollover_host, _rollover_dir) = FakeHost::with_shared_samples(time(next_day, 8, 15), &[(prev_day, prev_samples.clone())]).await;
        let Json(rollover_card) = intraday_flow_card(&rollover_host, &kospi_query()).await.unwrap();
        assert_eq!(rollover_card.day, api::KstDate(prev_day));
        assert_eq!(rollover_card.snapshot_day, Some(api::KstDate(prev_day)));
        assert_eq!(rollover_card.points.len(), 1);
        assert_eq!(rollover_card.futures_quote.as_ref().map(|q| q.price), Some(563.10));
        let rollover_night = rollover_card.futures_night.expect("롤오버 직후 폴백에도 전일 야간이 남아야 한다");
        assert_eq!(rollover_night.session_day, api::KstDate(prev_day));
        assert_eq!(rollover_night.quote.price, 564.50);
        assert_eq!(rollover_night.points.len(), 2);

        let today_samples = vec![futures_price_sample(time(next_day, 9, 5), time(next_day, 9, 5).unix(), 566.00, 562.80, Some(0.40), Some(311_500), Some(20_000))];
        let (daytime_host, _daytime_dir) = FakeHost::with_shared_samples(time(next_day, 9, 10), &[(prev_day, prev_samples), (next_day, today_samples)]).await;
        let Json(daytime_card) = intraday_flow_card(&daytime_host, &kospi_query()).await.unwrap();
        assert_eq!(daytime_card.day, api::KstDate(next_day));
        assert_eq!(daytime_card.snapshot_day, None);
        assert_eq!(daytime_card.futures_quote.as_ref().map(|q| q.price), Some(566.00));
        let daytime_night = daytime_card.futures_night.expect("주간 중에는 직전 관측일 야간 데이터를 보여야 한다");
        assert_eq!(daytime_night.session_day, api::KstDate(prev_day));
        assert_eq!(daytime_night.quote.price, 564.50);
    }

    #[tokio::test]
    async fn repeated_night_minute_lines_keep_latest_received_at_and_night_only_day_returns_night() {
        let day = KstDate::new(2026, 12, 9).unwrap();
        let m1805 = time(day, 18, 5);
        let samples = vec![
            futures_price_sample(m1805, m1805.unix() + 40, 564.25, 562.80, None, Some(311_200), Some(2_400)),
            futures_price_sample(m1805, m1805.unix() + 5, 563.50, 562.80, None, Some(311_000), Some(1_000)),
            futures_price_sample(m1805, m1805.unix() + 55, 564.80, 562.80, None, Some(311_400), Some(2_900)),
        ];

        let (host, _dir) = FakeHost::with_shared_samples(time(day, 18, 6), &[(day, samples)]).await;
        let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();
        assert!(card.points.is_empty());
        assert_eq!(card.futures_quote, None);
        let night = card.futures_night.expect("야간 표본만 있어도 futures_night가 내려와야 한다");
        assert_eq!(night.session_day, api::KstDate(day));
        assert_eq!(night.points, vec![MarketOverviewFuturesNightPoint { at: api::UnixSeconds(m1805.unix()), price: 564.80 }]);
        assert_eq!(night.quote.price, 564.80);
        assert_eq!(night.quote.open_interest, Some(311_400));
        assert_eq!(night.quote.volume, Some(2_900));
    }

    #[tokio::test]
    async fn kosdaq_card_always_omits_futures_night() {
        let day = KstDate::new(2026, 12, 9).unwrap();
        let samples = vec![
            Sample {
                at: time(day, 10, 0).unix(),
                received_at: time(day, 10, 0).unix(),
                market: Market::Kosdaq,
                value: SampleValue::Investors { individual_eok: 10, foreign_eok: -5, institution_eok: -5, institution_detail: None },
            },
            futures_price_sample(time(day, 18, 10), time(day, 18, 10).unix(), 564.00, 562.80, None, Some(311_000), Some(3_000)),
        ];

        let (host, _dir) = FakeHost::with_shared_samples(time(day, 18, 15), &[(day, samples)]).await;
        let Json(card) = intraday_flow_card(&host, &kosdaq_query()).await.unwrap();
        assert_eq!(card.context.market, Market::Kosdaq);
        assert_eq!(card.futures_night, None);
    }
}
