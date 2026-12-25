use futures::future::BoxFuture;

use super::*;
use crate::clock::Clock;
use crate::kiwoom_themes::CatalogStore;
use crate::market_overview::MarketOverview;
use crate::market_overview::snapshot_store::{SnapshotMetric, SnapshotScope, SnapshotStore, StoredSnapshot};
use crate::screener::Screener;
use crate::shared_data::{CollectorPaths, SAMPLES_FOLDER, SharedData};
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
    calendar_paths: CollectorPaths,
}

impl FakeHost {
    async fn with_shared_samples(now: KstTime, files: &[(KstDate, Vec<Sample>)]) -> (Self, tempfile::TempDir) {
        Self::with_shared_samples_snapshot_and_holidays(now, files, None, &[]).await
    }

    async fn with_shared_samples_and_snapshot(
        now: KstTime,
        files: &[(KstDate, Vec<Sample>)],
        stored: Option<StoredSnapshot<String>>,
    ) -> (Self, tempfile::TempDir) {
        Self::with_shared_samples_snapshot_and_holidays(now, files, stored, &[]).await
    }

    async fn with_shared_samples_snapshot_and_holidays(
        now: KstTime,
        files: &[(KstDate, Vec<Sample>)],
        stored: Option<StoredSnapshot<String>>,
        holidays: &[KstDate],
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
        let calendar_paths = if holidays.is_empty() {
            CollectorPaths::default()
        } else {
            let cal_dir = dir.path().join("calendar");
            std::fs::create_dir_all(&cal_dir).unwrap();
            let entries: Vec<serde_json::Value> = holidays.iter().map(|d| serde_json::json!({"date": d.yyyymmdd().parse::<u32>().unwrap()})).collect();
            let year = holidays[0].year();
            std::fs::write(
                cal_dir.join(format!("holidays-{year}.json")),
                serde_json::json!({"version": 1, "year": year, "holidays": entries}).to_string(),
            )
            .unwrap();
            CollectorPaths::shared_only(dir.path().to_path_buf())
        };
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
            calendar_paths,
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

    fn overview_calendar_paths(&self) -> CollectorPaths {
        self.calendar_paths.clone()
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
    let prev_day = KstDate::new(2026, 12, 11).unwrap();
    let holiday = KstDate::new(2026, 12, 12).unwrap();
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

    let (host, _dir) = FakeHost::with_shared_samples(time(holiday, 10, 0), &[(prev_day, prev_samples)]).await;
    let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();

    assert_eq!(card.day, api::KstDate(prev_day));
    assert_eq!(card.snapshot_day, Some(api::KstDate(prev_day)));
    assert_eq!(card.points.len(), 1);
    assert_eq!(card.points[0].futures_price, Some(368.0));
    let quote = card.futures_quote.expect("휴장일 전일 폴백에서도 선물 시세 요약이 유지되어야 한다");
    assert_eq!(quote.contract_code, "A01612");
    assert_eq!(quote.price, 368.0);
    assert_eq!(quote.basis, Some(0.30));
}

#[tokio::test]
async fn stored_snapshot_fallback_fills_futures_quote_from_same_day_previous_samples() {
    let prev_day = KstDate::new(2026, 12, 11).unwrap();
    let holiday = KstDate::new(2026, 12, 12).unwrap();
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

    let (host, _dir) = FakeHost::with_shared_samples_and_snapshot(time(holiday, 10, 0), &[(prev_day, prev_samples)], Some(stored)).await;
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
async fn daytime_reads_previous_observation_day_night_and_trading_day_reset_preserves_night() {
    let prev_day = KstDate::new(2026, 12, 9).unwrap();
    let next_day = KstDate::new(2026, 12, 10).unwrap();
    let prev_samples = vec![
        futures_price_sample(time(prev_day, 15, 45), time(prev_day, 15, 45).unix(), 563.10, 560.00, Some(0.25), Some(310_000), Some(150_000)),
        futures_price_sample(time(prev_day, 18, 0), time(prev_day, 18, 0).unix(), 563.50, 562.80, None, Some(310_200), Some(1_100)),
        futures_price_sample(time(next_day, 5, 59), time(next_day, 5, 59).unix(), 564.50, 562.80, None, Some(310_900), Some(8_500)),
    ];

    let (rollover_host, _rollover_dir) = FakeHost::with_shared_samples(time(next_day, 8, 15), &[(prev_day, prev_samples.clone())]).await;
    let Json(rollover_card) = intraday_flow_card(&rollover_host, &kospi_query()).await.unwrap();
    assert_eq!(rollover_card.day, api::KstDate(next_day));
    assert_eq!(rollover_card.snapshot_day, None);
    assert!(rollover_card.points.is_empty());
    assert_eq!(rollover_card.futures_quote, None);
    let rollover_night = rollover_card.futures_night.expect("거래일 리셋 뒤에도 전일 야간이 남아야 한다");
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

fn investor_sample(at: KstTime, market: Market, foreign_eok: i64) -> Sample {
    Sample {
        at: at.unix(),
        received_at: at.unix(),
        market,
        value: SampleValue::Investors { individual_eok: -foreign_eok, foreign_eok, institution_eok: 0, institution_detail: None },
    }
}

fn stored_point_snapshot(day: KstDate, foreign_eok: i64) -> StoredSnapshot<String> {
    let points = vec![MarketOverviewIntradayPoint {
        at: api::UnixSeconds(time(day, 15, 30).unix()),
        individual_eok: Some(-foreign_eok),
        foreign_eok: Some(foreign_eok),
        institution_eok: Some(0),
        program_eok: Some(12.5),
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
    }];
    StoredSnapshot {
        trading_day: day,
        saved_at: time(day, 15, 30).unix(),
        value: serde_json::to_string(&points).unwrap(),
    }
}

#[tokio::test]
async fn trading_day_0559_preserves_previous_trading_day_points_and_night() {
    let fri = KstDate::new(2026, 11, 6).unwrap();
    let mon = KstDate::new(2026, 11, 9).unwrap();
    let tue = KstDate::new(2026, 11, 10).unwrap();

    let fri_samples = vec![investor_sample(time(fri, 15, 30), Market::Kospi, 300)];
    let (mon_host, _mon_dir) = FakeHost::with_shared_samples(time(mon, 5, 59), &[(fri, fri_samples)]).await;
    let Json(mon_card) = intraday_flow_card(&mon_host, &kospi_query()).await.unwrap();
    assert_eq!(mon_card.day, api::KstDate(fri));
    assert_eq!(mon_card.snapshot_day, Some(api::KstDate(fri)));
    assert_eq!(mon_card.points.len(), 1);
    assert_eq!(mon_card.points[0].foreign_eok, Some(300));

    let mon_samples = vec![
        investor_sample(time(mon, 15, 30), Market::Kospi, 450),
        futures_price_sample(time(mon, 18, 5), time(mon, 18, 5).unix(), 564.20, 562.80, None, Some(310_000), Some(2_000)),
        futures_price_sample(time(tue, 5, 55), time(tue, 5, 55).unix(), 565.10, 562.80, None, Some(310_500), Some(7_500)),
    ];
    let (tue_host, _tue_dir) = FakeHost::with_shared_samples(time(tue, 5, 59), &[(mon, mon_samples)]).await;
    let Json(tue_card) = intraday_flow_card(&tue_host, &kospi_query()).await.unwrap();
    assert_eq!(tue_card.day, api::KstDate(mon));
    assert_eq!(tue_card.snapshot_day, None);
    assert_eq!(tue_card.points.len(), 1);
    assert_eq!(tue_card.points[0].foreign_eok, Some(450));
    let night = tue_card.futures_night.expect("05:59에는 야간 선물이 유지되어야 한다");
    assert_eq!(night.session_day, api::KstDate(mon));
    assert_eq!(night.quote.price, 565.10);
    assert_eq!(night.points.len(), 2);
}

#[tokio::test]
async fn trading_day_0600_and_0750_reset_without_previous_fallback_while_keeping_futures_night() {
    let mon = KstDate::new(2026, 11, 9).unwrap();
    let tue = KstDate::new(2026, 11, 10).unwrap();
    let mon_samples = vec![
        investor_sample(time(mon, 15, 30), Market::Kospi, 450),
        futures_price_sample(time(mon, 15, 45), time(mon, 15, 45).unix(), 563.10, 560.00, Some(0.25), Some(310_000), Some(150_000)),
        futures_price_sample(time(mon, 18, 0), time(mon, 18, 0).unix(), 563.50, 562.80, None, Some(310_200), Some(1_100)),
        futures_price_sample(time(tue, 5, 59), time(tue, 5, 59).unix(), 564.50, 562.80, None, Some(310_900), Some(8_500)),
    ];

    for check_at in [time(tue, 6, 0), time(tue, 7, 50)] {
        let (host, _dir) = FakeHost::with_shared_samples_and_snapshot(check_at, &[(mon, mon_samples.clone())], Some(stored_point_snapshot(mon, 450))).await;
        let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();
        assert_eq!(card.day, api::KstDate(tue));
        assert_eq!(card.snapshot_day, None);
        assert!(card.points.is_empty());
        assert_eq!(card.futures_quote, None);
        let night = card.futures_night.expect("06:00 리셋 뒤에도 코스피 야간 선물은 유지되어야 한다");
        assert_eq!(night.session_day, api::KstDate(mon));
        assert_eq!(night.quote.price, 564.50);
        assert_eq!(night.points.len(), 2);
    }
}

#[tokio::test]
async fn trading_day_0805_stays_empty_without_today_samples_and_returns_live_when_present() {
    let mon = KstDate::new(2026, 11, 9).unwrap();
    let tue = KstDate::new(2026, 11, 10).unwrap();
    let mon_samples = vec![
        investor_sample(time(mon, 15, 30), Market::Kospi, 450),
        futures_price_sample(time(mon, 18, 0), time(mon, 18, 0).unix(), 563.50, 562.80, None, Some(310_200), Some(1_100)),
    ];

    let (empty_host, _empty_dir) = FakeHost::with_shared_samples_and_snapshot(time(tue, 8, 5), &[(mon, mon_samples.clone())], Some(stored_point_snapshot(mon, 450))).await;
    let Json(empty_card) = intraday_flow_card(&empty_host, &kospi_query()).await.unwrap();
    assert_eq!(empty_card.day, api::KstDate(tue));
    assert_eq!(empty_card.snapshot_day, None);
    assert!(empty_card.points.is_empty());
    assert_eq!(empty_card.futures_quote, None);
    assert_eq!(empty_card.futures_night.as_ref().map(|n| n.session_day), Some(api::KstDate(mon)));

    let tue_samples = vec![investor_sample(time(tue, 8, 5), Market::Kospi, 120)];
    let (live_host, _live_dir) = FakeHost::with_shared_samples_and_snapshot(time(tue, 8, 5), &[(mon, mon_samples), (tue, tue_samples)], Some(stored_point_snapshot(mon, 450))).await;
    let Json(live_card) = intraday_flow_card(&live_host, &kospi_query()).await.unwrap();
    assert_eq!(live_card.day, api::KstDate(tue));
    assert_eq!(live_card.snapshot_day, None);
    assert_eq!(live_card.points.len(), 1);
    assert_eq!(live_card.points[0].at, api::UnixSeconds(time(tue, 8, 5).unix()));
    assert_eq!(live_card.points[0].foreign_eok, Some(120));
}

#[tokio::test]
async fn trading_day_same_day_stored_snapshot_recovers_after_restart_without_previous_day_fallback() {
    let mon = KstDate::new(2026, 11, 9).unwrap();
    let tue = KstDate::new(2026, 11, 10).unwrap();
    let mon_samples = vec![
        investor_sample(time(mon, 15, 30), Market::Kospi, 450),
        futures_price_sample(time(mon, 18, 0), time(mon, 18, 0).unix(), 563.50, 562.80, None, Some(310_200), Some(1_100)),
    ];

    let (same_day_host, _same_day_dir) = FakeHost::with_shared_samples_and_snapshot(
        time(tue, 9, 20),
        &[(mon, mon_samples)],
        Some(stored_point_snapshot(tue, 240)),
    )
    .await;
    let Json(card) = intraday_flow_card(&same_day_host, &kospi_query()).await.unwrap();
    assert_eq!(card.day, api::KstDate(tue));
    assert_eq!(card.snapshot_day, Some(api::KstDate(tue)));
    assert_eq!(card.points.len(), 1);
    assert_eq!(card.points[0].foreign_eok, Some(240));
    assert_eq!(card.futures_quote, None);
    assert_eq!(card.futures_night.as_ref().map(|n| n.session_day), Some(api::KstDate(mon)));
}

#[tokio::test]
async fn holiday_1000_falls_back_to_previous_trading_day_for_weekend_and_weekday_holiday() {
    let fri = KstDate::new(2026, 11, 6).unwrap();
    let sat = KstDate::new(2026, 11, 7).unwrap();
    let fri_samples = vec![investor_sample(time(fri, 15, 30), Market::Kospi, 310)];
    let (sat_host, _sat_dir) = FakeHost::with_shared_samples(time(sat, 10, 0), &[(fri, fri_samples)]).await;
    let Json(sat_card) = intraday_flow_card(&sat_host, &kospi_query()).await.unwrap();
    assert_eq!(sat_card.day, api::KstDate(fri));
    assert_eq!(sat_card.snapshot_day, Some(api::KstDate(fri)));
    assert_eq!(sat_card.points.len(), 1);
    assert_eq!(sat_card.points[0].foreign_eok, Some(310));

    let mon = KstDate::new(2026, 11, 9).unwrap();
    let tue_holiday = KstDate::new(2026, 11, 10).unwrap();
    let mon_samples = vec![investor_sample(time(mon, 15, 30), Market::Kospi, 520)];
    let (holiday_host, _holiday_dir) = FakeHost::with_shared_samples_snapshot_and_holidays(time(tue_holiday, 10, 0), &[(mon, mon_samples)], None, &[tue_holiday]).await;
    let Json(holiday_card) = intraday_flow_card(&holiday_host, &kospi_query()).await.unwrap();
    assert_eq!(holiday_card.day, api::KstDate(mon));
    assert_eq!(holiday_card.snapshot_day, Some(api::KstDate(mon)));
    assert_eq!(holiday_card.points.len(), 1);
    assert_eq!(holiday_card.points[0].foreign_eok, Some(520));
}

#[tokio::test]
async fn samples_and_snapshots_dated_on_a_holiday_never_replace_the_previous_trading_day() {
    let mon = KstDate::new(2026, 11, 9).unwrap();
    let holiday = KstDate::new(2026, 11, 10).unwrap();
    let mon_samples = vec![investor_sample(time(mon, 15, 30), Market::Kospi, 520)];
    let holiday_samples = vec![investor_sample(time(holiday, 9, 0), Market::Kospi, 999), investor_sample(time(holiday, 9, 1), Market::Kospi, 999)];
    let (host, _dir) = FakeHost::with_shared_samples_snapshot_and_holidays(time(holiday, 10, 0), &[(mon, mon_samples), (holiday, holiday_samples)], None, &[holiday]).await;
    let Json(card) = intraday_flow_card(&host, &kospi_query()).await.unwrap();
    assert_eq!(card.day, api::KstDate(mon));
    assert_eq!(card.points.iter().map(|point| point.foreign_eok).collect::<Vec<_>>(), [Some(520)]);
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
