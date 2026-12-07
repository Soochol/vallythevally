use crate::support;

use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::{Extension, Router, body::Body, http::Request};
use domain::{KstDate, KstTime, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::api::{
    BalanceSort, ExcludeKind, Excludes, Market, NetDirection, Percent, Ranking, RankingFigures, RankingInvestor, RankingMarket, Shares, SymbolCode,
    TradeUnit, Venue, Won,
};
use server::app::{ApplicationInputs, application};
use server::clock::Clock;
use server::config::Secret;
use server::http::{AppState, PublicRoute};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::wire::ScreenerListing;
use server::market_overview::{Sample, SampleValue};
use server::market_source::rankings::condition_key;
use server::shared_data::{
    Broker, ConditionEntry, ConditionState, DataKind, Header, IndexRow, RankingsPartBody, ReceivedRanking, SAMPLES_FOLDER, SharedRankingRow,
    SnapshotBody, SnapshotRow, SourceKey, part_path, write_snapshot, write_snapshot_at,
};
use server::symbols::{Directory, SymbolDirectory};
use support::ScriptedTransport;
use tower::ServiceExt;

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(d: KstDate, h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(d, TimeOfDay::hms(h, m, s).unwrap())
}

fn listing(code: &str, name: &str, market: Market, shares: u64) -> ScreenerListing {
    ScreenerListing {
        code: StockCode::parse(code).unwrap(),
        name: name.to_owned(),
        listed_on: Some(day(2020, 1, 2)),
        excludable_as: vec![],
        market,
        listed_shares: NonZeroU64::new(shares),
    }
}

fn snap_row(code: &str, obs_day: KstDate, current_won: u64, base_won: u64, traded_million_won: u64, as_of: i64) -> SnapshotRow {
    SnapshotRow {
        code: code.to_owned(),
        day: obs_day.yyyymmdd(),
        current_won,
        base_won,
        open_won: base_won,
        high_won: current_won.max(base_won),
        low_won: current_won.min(base_won),
        volume: 10_000,
        traded_million_won,
        traded_at: Some(as_of),
    }
}

fn write_snap(dir: &Path, kind: DataKind, obs_day: KstDate, as_of: i64, stocks: Vec<SnapshotRow>, indices: Vec<IndexRow>) {
    let requested = stocks.len() as u32;
    let header = Header::new(kind, obs_day, as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot(dir, header, SnapshotBody { closing: false, requested, missing: 0, stocks, indices }).unwrap();
}

fn write_samples_file(dir: &Path, obs_day: KstDate, samples: &[Sample]) {
    let folder = dir.join(SAMPLES_FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    let mut text = String::new();
    for sample in samples {
        text.push_str(&serde_json::to_string(sample).unwrap());
        text.push('\n');
    }
    std::fs::write(folder.join(format!("{}.jsonl", obs_day.yyyymmdd())), text).unwrap();
}

fn write_rankings_part(dir: &Path, obs_day: KstDate, as_of: i64, entries: Vec<ConditionEntry>) {
    let header = Header::new(DataKind::Rankings, obs_day, as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    let path = part_path(dir, &obs_day.yyyymmdd(), "rest-01");
    write_snapshot_at(path, header, RankingsPartBody { period_secs: 10, pages: 1, conditions: entries }).unwrap();
}

fn ranking_entry(ranking: &Ranking, as_of: i64, rows: Vec<SharedRankingRow>) -> ConditionEntry {
    ConditionEntry {
        key: condition_key(ranking),
        state: ConditionState::Ready,
        last: Some(ReceivedRanking {
            rows,
            pages: 1,
            end: true,
            limited: false,
            received_at: as_of,
            broker: Broker::Kiwoom,
            page_rows: vec![],
        }),
    }
}

struct Harness {
    fake: ScriptedTransport,
    state: Arc<AppState>,
    app: Router,
    app_operator: Router,
    clock: Clock,
    shared: PathBuf,
    _run_dir: tempfile::TempDir,
}

impl Harness {
    async fn boot(db_path: &Path, clock_at: KstTime, listed: &[ScreenerListing]) -> Harness {
        let fake = ScriptedTransport::new();
        let clock = Clock::frozen(clock_at);
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let symbol_infos: Vec<SymbolInfo> = listed
            .iter()
            .map(|item| SymbolInfo {
                symbol: Symbol::Stock(item.code),
                name: item.name.clone(),
                kind: if item.excludable_as.contains(&ExcludeKind::Etf) {
                    SymbolKind::Etf
                } else {
                    SymbolKind::Common
                },
                market: match item.market {
                    Market::Kospi => domain::Market::Kospi,
                    Market::Kosdaq => domain::Market::Kosdaq,
                },
                nxt_enabled: true,
            })
            .collect();
        symbols.replace(Directory::build(symbol_infos).with_screener_listing(listed.to_vec()));
        let db = crate::support::template_db::open_app_db(db_path).await;
        let run_dir = tempfile::tempdir().unwrap();
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&run_dir.path().join("screener.duckdb"));
        if !listed.is_empty() {
            store.replace_listing(listed).unwrap();
        }
        let state = application(ApplicationInputs {
            rest: rest.clone(),
            clock: clock.clone(),
            symbols,
            db,
            screener_store: store,
            stream: (stream, events),
            static_dir: run_dir.path().to_owned(),
            screener_update_on_connect: false,
        });
        rest.set_access(Access::Open);
        let shared = run_dir.path().join("shared");
        state.shared_data.enable(shared.clone());
        let app = server::market_overview::routes().layer(Extension(PublicRoute)).with_state(state.clone());
        let app_operator = server::market_overview::routes().with_state(state.clone());
        Harness { fake, state, app, app_operator, clock, shared, _run_dir: run_dir }
    }

    async fn poll(&self) {
        self.state.shared_data.poll_once(&self.shared).await;
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        (status, body)
    }

    async fn get_operator(&self, path: &str) -> (u16, Value) {
        let response = self.app_operator.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        (status, body)
    }

    fn broker_calls(&self) -> usize {
        self.fake.calls().len()
    }
}

struct LiveDayInput {
    obs_day: KstDate,
    as_of: i64,
    krx_samsung_million: u64,
    nxt_samsung_million: u64,
    samsung_current: u64,
    kospi_bid: i64,
    foreign_eok: i64,
}

fn write_live_day(dir: &Path, input: LiveDayInput) {
    let LiveDayInput { obs_day, as_of, krx_samsung_million, nxt_samsung_million, samsung_current, kospi_bid, foreign_eok } = input;
    let indices = vec![
        IndexRow { code: "001".into(), name: "코스피".into(), level: 2_650.0, change_rate: 2.0, trade_million_won: 0 },
        IndexRow { code: "101".into(), name: "코스닥".into(), level: 840.0, change_rate: 1.5, trade_million_won: 0 },
    ];
    write_snap(
        dir,
        DataKind::SnapshotCombined,
        obs_day,
        as_of,
        vec![
            snap_row("005930", obs_day, samsung_current, 100, krx_samsung_million + nxt_samsung_million, as_of),
            snap_row("247540", obs_day, 105, 100, 3_000, as_of),
        ],
        indices,
    );
    write_snap(
        dir,
        DataKind::SnapshotKrx,
        obs_day,
        as_of,
        vec![
            snap_row("005930", obs_day, samsung_current, 100, krx_samsung_million, as_of),
            snap_row("247540", obs_day, 105, 100, 2_000, as_of),
        ],
        vec![],
    );
    write_snap(
        dir,
        DataKind::SnapshotNxt,
        obs_day,
        as_of,
        vec![
            snap_row("005930", obs_day, samsung_current, 100, nxt_samsung_million, as_of),
            snap_row("247540", obs_day, 105, 100, 500, as_of),
        ],
        vec![],
    );
    write_samples_file(
        dir,
        obs_day,
        &[
            Sample {
                at: at(obs_day, 9, 15, 0).unix(),
                received_at: as_of,
                market: Market::Kospi,
                value: SampleValue::Investors { individual_eok: -foreign_eok, foreign_eok, institution_eok: 20 },
            },
            Sample {
                at: at(obs_day, 15, 20, 0).unix(),
                received_at: as_of,
                market: Market::Kosdaq,
                value: SampleValue::Investors { individual_eok: -30, foreign_eok: 15, institution_eok: 15 },
            },
        ],
    );
    let excludes = Excludes { etf_etn: false, preferred: false };
    let bid_ask_kospi = Ranking::BidAskBalance { market: Market::Kospi, venue: Venue::Combined, sort: BalanceSort::NetBuyRemaining, excludes, exclude_managed: false };
    let bid_ask_kosdaq = Ranking::BidAskBalance { market: Market::Kosdaq, venue: Venue::Combined, sort: BalanceSort::NetBuyRemaining, excludes, exclude_managed: false };
    let foreign_all = Ranking::InvestorNetBuy { market: RankingMarket::All, investor: RankingInvestor::Foreign, direction: NetDirection::NetBuy, unit: TradeUnit::Amount, excludes };
    write_rankings_part(
        dir,
        obs_day,
        as_of,
        vec![
            ranking_entry(
                &bid_ask_kospi,
                as_of,
                vec![SharedRankingRow {
                    code: SymbolCode("005930".into()),
                    name: "삼성전자".into(),
                    price: Some(Won(samsung_current as i64)),
                    change_rate: Some(Percent(5.0)),
                    figures: RankingFigures::BidAskBalance {
                        total_sell_remaining: Shares(100_000),
                        total_buy_remaining: Shares(kospi_bid),
                        net_buy_remaining: Shares(kospi_bid - 100_000),
                        buy_ratio: Percent(200.0),
                    },
                }],
            ),
            ranking_entry(
                &bid_ask_kosdaq,
                as_of,
                vec![SharedRankingRow {
                    code: SymbolCode("247540".into()),
                    name: "에코프로비엠".into(),
                    price: Some(Won(105)),
                    change_rate: Some(Percent(5.0)),
                    figures: RankingFigures::BidAskBalance {
                        total_sell_remaining: Shares(40_000),
                        total_buy_remaining: Shares(120_000),
                        net_buy_remaining: Shares(80_000),
                        buy_ratio: Percent(300.0),
                    },
                }],
            ),
            ranking_entry(
                &foreign_all,
                as_of,
                vec![SharedRankingRow {
                    code: SymbolCode("005930".into()),
                    name: "삼성전자".into(),
                    price: Some(Won(samsung_current as i64)),
                    change_rate: Some(Percent(5.0)),
                    figures: RankingFigures::NetAmounts { net: Won(50_000_000_000), buy: Won(80_000_000_000), sell: Won(30_000_000_000) },
                }],
            ),
        ],
    );
}

#[tokio::test]
async fn fresh_db_without_saved_snapshots_keeps_not_prepared_and_empty_points() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let saturday = day(2026, 11, 7);
    let h = Harness::boot(&db_path, at(saturday, 12, 0, 0), &[]).await;

    let (s1, derived) = h.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(s1, 200);
    assert_eq!(derived["venueShare"]["status"], "failed");
    assert_eq!(derived["venueShare"]["error"]["code"], "not_prepared");
    assert_eq!(derived["attribution"]["status"], "failed");
    assert_eq!(derived["attribution"]["error"]["code"], "not_prepared");

    let (s2, pro) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(s2, 200);
    assert_eq!(pro["sessionDna"]["status"], "failed");
    assert_eq!(pro["brokerBook"]["status"], "failed");

    let (s3, flow) = h.get("/api/market-overview/flow/intraday?market=kospi").await;
    assert_eq!(s3, 200);
    assert_eq!(flow["points"], json!([]));
    assert!(flow.get("snapshotDay").is_none());
}

#[tokio::test]
async fn all_five_metrics_persist_fall_back_after_restart_on_holiday_and_switch_back_to_live() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000),
    ];
    let friday = day(2026, 11, 6);
    let saturday = day(2026, 11, 7);
    let monday = day(2026, 11, 9);

    {
        let h_fri = Harness::boot(&db_path, at(friday, 15, 25, 0), &listed).await;
        write_live_day(
            &h_fri.shared,
            LiveDayInput {
                obs_day: friday,
                as_of: at(friday, 15, 25, 0).unix(),
                krx_samsung_million: 5_000,
                nxt_samsung_million: 1_500,
                samsung_current: 110,
                kospi_bid: 300_000,
                foreign_eok: 420,
            },
        );
        h_fri.poll().await;

        let (_, derived) = h_fri.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(derived["venueShare"]["status"], "ok");
        assert!(derived["venueShare"]["value"].get("snapshotDay").is_none());
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert_eq!(derived["attribution"]["status"], "ok");
        assert!(derived["attribution"]["value"].get("snapshotDay").is_none());
        assert_eq!(derived["attribution"]["value"]["topPositive"][0]["code"], "005930");

        let (_, pro) = h_fri.get("/api/market-overview/pro?scope=all").await;
        assert_eq!(pro["sessionDna"]["status"], "ok");
        assert!(pro["sessionDna"]["value"].get("snapshotDay").is_none());
        assert_eq!(pro["sessionDna"]["value"]["activeWindow"], "krxClose");
        assert_eq!(pro["brokerBook"]["status"], "ok");
        assert!(pro["brokerBook"]["value"].get("snapshotDay").is_none());
        assert_eq!(pro["brokerBook"]["value"]["totalBidRemaining"], 420_000);

        let (_, flow) = h_fri.get("/api/market-overview/flow/intraday?market=kospi").await;
        assert_eq!(flow["day"], "2026-11-06");
        assert!(flow.get("snapshotDay").is_none());
        assert_eq!(flow["points"].as_array().unwrap().len(), 1);
        assert_eq!(flow["points"][0]["foreignEok"], 420);
    }

    {
        let h_sat = Harness::boot(&db_path, at(saturday, 12, 0, 0), &listed).await;
        let (s1, derived) = h_sat.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(s1, 200);
        assert_eq!(derived["venueShare"]["status"], "ok");
        assert_eq!(derived["venueShare"]["value"]["snapshotDay"], "2026-11-06");
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert_eq!(derived["attribution"]["status"], "ok");
        assert_eq!(derived["attribution"]["value"]["snapshotDay"], "2026-11-06");
        assert_eq!(derived["attribution"]["value"]["topPositive"][0]["code"], "005930");
        assert!(derived["receivedAt"].is_i64());

        let (s2, pro) = h_sat.get("/api/market-overview/pro?scope=all").await;
        assert_eq!(s2, 200);
        assert_eq!(pro["sessionDna"]["status"], "ok");
        assert_eq!(pro["sessionDna"]["value"]["snapshotDay"], "2026-11-06");
        assert_eq!(pro["sessionDna"]["value"]["day"], "2026-11-06");
        assert!(pro["sessionDna"]["value"]["activeWindow"].is_null());
        assert_eq!(pro["brokerBook"]["status"], "ok");
        assert_eq!(pro["brokerBook"]["value"]["snapshotDay"], "2026-11-06");
        assert_eq!(pro["brokerBook"]["value"]["totalBidRemaining"], 420_000);

        let (s3, flow) = h_sat.get("/api/market-overview/flow/intraday?market=kospi").await;
        assert_eq!(s3, 200);
        assert_eq!(flow["day"], "2026-11-06");
        assert_eq!(flow["snapshotDay"], "2026-11-06");
        assert_eq!(flow["points"].as_array().unwrap().len(), 1);
        assert_eq!(flow["points"][0]["foreignEok"], 420);
        assert!(flow["context"]["receivedAt"].is_i64());
        assert_eq!(h_sat.broker_calls(), 0);
    }

    {
        let h_mon = Harness::boot(&db_path, at(monday, 9, 10, 0), &listed).await;
        let (_, pre_open_derived) = h_mon.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(pre_open_derived["venueShare"]["value"]["snapshotDay"], "2026-11-06");

        write_live_day(
            &h_mon.shared,
            LiveDayInput {
                obs_day: monday,
                as_of: at(monday, 9, 10, 0).unix(),
                krx_samsung_million: 9_000,
                nxt_samsung_million: 3_000,
                samsung_current: 115,
                kospi_bid: 500_000,
                foreign_eok: 777,
            },
        );
        h_mon.poll().await;

        let (_, derived) = h_mon.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(derived["venueShare"]["status"], "ok");
        assert!(derived["venueShare"]["value"].get("snapshotDay").is_none());
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 110.0).abs() < 1e-9);
        assert_eq!(derived["attribution"]["status"], "ok");
        assert!(derived["attribution"]["value"].get("snapshotDay").is_none());

        let (_, pro) = h_mon.get("/api/market-overview/pro?scope=all").await;
        assert_eq!(pro["sessionDna"]["status"], "ok");
        assert!(pro["sessionDna"]["value"].get("snapshotDay").is_none());
        assert_eq!(pro["sessionDna"]["value"]["day"], "2026-11-09");
        assert_eq!(pro["sessionDna"]["value"]["activeWindow"], "krxOpen");
        assert_eq!(pro["brokerBook"]["status"], "ok");
        assert!(pro["brokerBook"]["value"].get("snapshotDay").is_none());
        assert_eq!(pro["brokerBook"]["value"]["totalBidRemaining"], 620_000);

        let (_, flow) = h_mon.get("/api/market-overview/flow/intraday?market=kospi").await;
        assert_eq!(flow["day"], "2026-11-09");
        assert!(flow.get("snapshotDay").is_none());
        assert_eq!(flow["points"][0]["foreignEok"], 777);
    }

    {
        let h_mon_restart = Harness::boot(&db_path, at(monday, 9, 20, 0), &listed).await;
        let (_, derived) = h_mon_restart.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(derived["venueShare"]["value"]["snapshotDay"], "2026-11-09");
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 110.0).abs() < 1e-9);
        let (_, flow) = h_mon_restart.get("/api/market-overview/flow/intraday?market=kospi").await;
        assert_eq!(flow["snapshotDay"], "2026-11-09");
        assert_eq!(flow["points"][0]["foreignEok"], 777);
    }
}

#[tokio::test]
async fn background_snapshot_saver_persists_all_scopes_at_market_close_without_http_requests() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000),
    ];
    let friday = day(2026, 11, 6);
    let saturday = day(2026, 11, 7);

    {
        let h_fri = Harness::boot(&db_path, at(friday, 15, 28, 0), &listed).await;
        write_live_day(
            &h_fri.shared,
            LiveDayInput {
                obs_day: friday,
                as_of: at(friday, 15, 28, 0).unix(),
                krx_samsung_million: 6_000,
                nxt_samsung_million: 2_000,
                samsung_current: 112,
                kospi_bid: 350_000,
                foreign_eok: 510,
            },
        );
        h_fri.poll().await;
        let next_tick = server::market_overview::next_snapshot_save_at(h_fri.clock.now());
        assert_eq!(next_tick, at(friday, 15, 30, 0));
        h_fri.clock.jump(next_tick.unix() - h_fri.clock.now().unix());
        assert!(server::market_overview::run_snapshot_saver_step(&h_fri.state).await);
        assert_eq!(h_fri.broker_calls(), 0);
    }

    {
        let h_sat = Harness::boot(&db_path, at(saturday, 10, 0, 0), &listed).await;
        let (_, derived_kosdaq) = h_sat.get("/api/market-overview/derived?scope=kosdaq").await;
        assert_eq!(derived_kosdaq["venueShare"]["status"], "ok");
        assert_eq!(derived_kosdaq["venueShare"]["value"]["snapshotDay"], "2026-11-06");
        assert!((derived_kosdaq["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
        assert_eq!(derived_kosdaq["attribution"]["status"], "ok");
        assert_eq!(derived_kosdaq["attribution"]["value"]["snapshotDay"], "2026-11-06");
        assert_eq!(derived_kosdaq["attribution"]["value"]["topPositive"][0]["code"], "247540");

        let (_, pro_kospi) = h_sat.get("/api/market-overview/pro?scope=kospi").await;
        assert_eq!(pro_kospi["sessionDna"]["status"], "ok");
        assert_eq!(pro_kospi["sessionDna"]["value"]["snapshotDay"], "2026-11-06");
        assert_eq!(pro_kospi["brokerBook"]["status"], "ok");
        assert_eq!(pro_kospi["brokerBook"]["value"]["snapshotDay"], "2026-11-06");
        assert_eq!(pro_kospi["brokerBook"]["value"]["totalBidRemaining"], 350_000);

        let (_, flow_kosdaq) = h_sat.get("/api/market-overview/flow/intraday?market=kosdaq").await;
        assert_eq!(flow_kosdaq["day"], "2026-11-06");
        assert_eq!(flow_kosdaq["snapshotDay"], "2026-11-06");
        assert_eq!(flow_kosdaq["points"].as_array().unwrap().len(), 1);
        assert_eq!(flow_kosdaq["points"][0]["foreignEok"], 15);
    }
}

#[tokio::test]
async fn nxt_premarket_with_stale_krx_snapshot_falls_back_without_polluting_today_sqlite() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000),
    ];
    let friday = day(2026, 11, 6);
    let monday = day(2026, 11, 9);

    {
        let h_fri = Harness::boot(&db_path, at(friday, 15, 25, 0), &listed).await;
        write_live_day(
            &h_fri.shared,
            LiveDayInput {
                obs_day: friday,
                as_of: at(friday, 15, 25, 0).unix(),
                krx_samsung_million: 5_000,
                nxt_samsung_million: 1_500,
                samsung_current: 110,
                kospi_bid: 300_000,
                foreign_eok: 420,
            },
        );
        h_fri.poll().await;
        let (_, derived) = h_fri.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(derived["venueShare"]["status"], "ok");
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert!((derived["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    }

    {
        let h_mon = Harness::boot(&db_path, at(monday, 8, 15, 0), &listed).await;
        let fri_as_of = at(friday, 15, 30, 0).unix();
        let mon_as_of = at(monday, 8, 15, 0).unix();
        write_snap(
            &h_mon.shared,
            DataKind::SnapshotKrx,
            friday,
            fri_as_of,
            vec![
                snap_row("005930", friday, 110, 100, 5_000, fri_as_of),
                snap_row("247540", friday, 105, 100, 2_000, fri_as_of),
            ],
            vec![],
        );
        write_snap(
            &h_mon.shared,
            DataKind::SnapshotNxt,
            monday,
            mon_as_of,
            vec![
                snap_row("005930", monday, 112, 110, 300, mon_as_of),
                snap_row("247540", monday, 106, 105, 100, mon_as_of),
            ],
            vec![],
        );
        h_mon.poll().await;

        let (status, derived) = h_mon.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{derived}");
        assert_eq!(derived["venueShare"]["status"], "ok");
        assert_eq!(derived["venueShare"]["value"]["snapshotDay"], "2026-11-06");
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert!((derived["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);

        let next_tick = server::market_overview::next_snapshot_save_at(h_mon.clock.now());
        assert_eq!(next_tick, at(monday, 8, 20, 0));
        h_mon.clock.jump(next_tick.unix() - h_mon.clock.now().unix());
        assert!(server::market_overview::run_snapshot_saver_step(&h_mon.state).await);
    }

    {
        let h_verify = Harness::boot(&db_path, at(monday, 8, 30, 0), &listed).await;
        let (status, derived) = h_verify.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{derived}");
        assert_eq!(derived["venueShare"]["status"], "ok");
        assert_eq!(derived["venueShare"]["value"]["snapshotDay"], "2026-11-06");
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert!((derived["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    }
}

#[tokio::test]
async fn premarket_nxt_attribution_does_not_overwrite_prior_close_snapshot_and_fallback_clears_basis() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000),
    ];
    let friday = day(2026, 11, 6);
    let monday = day(2026, 11, 9);

    {
        let h_fri = Harness::boot(&db_path, at(friday, 15, 25, 0), &listed).await;
        write_live_day(
            &h_fri.shared,
            LiveDayInput {
                obs_day: friday,
                as_of: at(friday, 15, 25, 0).unix(),
                krx_samsung_million: 5_000,
                nxt_samsung_million: 1_500,
                samsung_current: 110,
                kospi_bid: 300_000,
                foreign_eok: 420,
            },
        );
        h_fri.poll().await;
        let (status, derived) = h_fri.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{derived}");
        assert_eq!(derived["attribution"]["status"], "ok");
        assert!(derived["attribution"]["value"]["indexChangePoints"].as_f64().unwrap() > 10.0);
    }

    {
        let h_mon = Harness::boot(&db_path, at(monday, 8, 30, 0), &listed).await;
        let mon_as_of = at(monday, 8, 30, 0).unix();
        write_snap(
            &h_mon.shared,
            DataKind::SnapshotCombined,
            monday,
            mon_as_of,
            vec![
                snap_row("005930", monday, 115, 110, 400, mon_as_of),
                snap_row("247540", monday, 102, 105, 100, mon_as_of),
            ],
            vec![IndexRow { code: "001".into(), name: "코스피".into(), level: 2650.0, change_rate: 1.5, trade_million_won: 0 }],
        );
        write_snap(
            &h_mon.shared,
            DataKind::SnapshotKrx,
            monday,
            mon_as_of,
            vec![
                snap_row("005930", monday, 110, 110, 0, mon_as_of),
                snap_row("247540", monday, 105, 105, 0, mon_as_of),
            ],
            vec![],
        );
        write_snap(
            &h_mon.shared,
            DataKind::SnapshotNxt,
            monday,
            mon_as_of,
            vec![
                snap_row("005930", monday, 115, 110, 400, mon_as_of),
                snap_row("247540", monday, 102, 105, 100, mon_as_of),
            ],
            vec![],
        );
        h_mon.poll().await;

        let (status, live_pre) = h_mon.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{live_pre}");
        assert_eq!(live_pre["attribution"]["value"]["basis"], "nxtPreMarket");
        assert_eq!(live_pre["attribution"]["value"]["indexChangePoints"], 0.0);
        assert!(live_pre["attribution"]["value"].get("snapshotDay").is_none());

        let next_tick = server::market_overview::next_snapshot_save_at(h_mon.clock.now());
        assert_eq!(next_tick, at(monday, 8, 35, 0));
        h_mon.clock.jump(next_tick.unix() - h_mon.clock.now().unix());
        assert!(server::market_overview::run_snapshot_saver_step(&h_mon.state).await);
    }

    {
        let h_fallback = Harness::boot(&db_path, at(monday, 8, 35, 0), &listed).await;
        let (status, fallback) = h_fallback.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{fallback}");
        assert_eq!(fallback["attribution"]["status"], "ok", "{fallback}");
        assert_eq!(fallback["attribution"]["value"]["snapshotDay"], "2026-11-06", "장전 임시 기여도가 전일 마감 스냅샷을 덮어쓰면 안 된다: {fallback}");
        assert!(fallback["attribution"]["value"].get("basis").is_none(), "스냅샷 폴백에는 NXT 장전 basis를 섞지 않는다: {fallback}");
        assert!(fallback["attribution"]["value"]["indexChangePoints"].as_f64().unwrap() > 10.0);
    }

    {
        let db = crate::support::template_db::open_app_db(&db_path).await;
        let mut tx = db.begin_write().await.unwrap();
        let legacy_premarket = json!({
            "market": "kospi",
            "indexChangePoints": 0.0,
            "topPositive": [],
            "topNegative": [],
            "topTwoConcentrationPct": 0.0,
            "basis": "nxtPreMarket"
        })
        .to_string();
        sqlx::query("UPDATE market_overview_snapshots SET payload = ? WHERE metric = 'attribution' AND scope_key = 'all'")
            .bind(legacy_premarket)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        drop(db);

        let h_legacy = Harness::boot(&db_path, at(monday, 8, 40, 0), &listed).await;
        let (status, legacy) = h_legacy.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{legacy}");
        assert_eq!(legacy["attribution"]["value"]["snapshotDay"], "2026-11-06");
        assert!(legacy["attribution"]["value"].get("basis").is_none(), "load_snapshot 폴백은 저장돼 있던 basis를 비워야 한다: {legacy}");
    }
}

#[tokio::test]
async fn premarket_venue_share_does_not_overwrite_prior_close_snapshot_via_shared_saver_or_operator_live() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000),
    ];
    let friday = day(2026, 11, 6);
    let monday = day(2026, 11, 9);

    {
        let h_fri = Harness::boot(&db_path, at(friday, 15, 25, 0), &listed).await;
        write_live_day(
            &h_fri.shared,
            LiveDayInput {
                obs_day: friday,
                as_of: at(friday, 15, 25, 0).unix(),
                krx_samsung_million: 5_000,
                nxt_samsung_million: 1_500,
                samsung_current: 110,
                kospi_bid: 300_000,
                foreign_eok: 420,
            },
        );
        h_fri.poll().await;
        let (status, derived) = h_fri.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{derived}");
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert!((derived["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    }

    {
        let h_mon = Harness::boot(&db_path, at(monday, 8, 30, 0), &listed).await;
        let mon_as_of = at(monday, 8, 30, 0).unix();
        write_snap(
            &h_mon.shared,
            DataKind::SnapshotKrx,
            monday,
            mon_as_of,
            vec![
                snap_row("005930", monday, 110, 110, 0, mon_as_of),
                snap_row("247540", monday, 105, 105, 0, mon_as_of),
            ],
            vec![],
        );
        write_snap(
            &h_mon.shared,
            DataKind::SnapshotNxt,
            monday,
            mon_as_of,
            vec![
                snap_row("005930", monday, 115, 110, 400, mon_as_of),
                snap_row("247540", monday, 102, 105, 100, mon_as_of),
            ],
            vec![],
        );
        h_mon.poll().await;

        let (status, live_pre) = h_mon.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{live_pre}");
        assert_eq!(live_pre["venueShare"]["status"], "ok");
        assert!((live_pre["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 0.0).abs() < 1e-9);
        assert!((live_pre["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 5.0).abs() < 1e-9);

        h_mon.clock.jump(300);
        assert!(server::market_overview::run_snapshot_saver_step(&h_mon.state).await);
    }

    {
        let h_fallback = Harness::boot(&db_path, at(monday, 8, 36, 0), &listed).await;
        let (status, fallback) = h_fallback.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{fallback}");
        assert_eq!(fallback["venueShare"]["value"]["snapshotDay"], "2026-11-06", "{fallback}");
        assert!((fallback["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert!((fallback["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    }

    {
        let h_op = Harness::boot(&db_path, at(monday, 8, 40, 0), &listed).await;
        h_op.fake.respond_with(
            "ka20003",
            200,
            json!({
                "all_inds_idex": [
                    {"stk_cd": "001", "stk_nm": "종합(KOSPI)", "cur_prc": "2650.00", "flu_rt": "+0.00", "rising": "0", "stdns": "0", "fall": "0", "upl": "0", "lst": "0", "trde_prica": "0"},
                    {"stk_cd": "101", "stk_nm": "종합(KOSDAQ)", "cur_prc": "840.00", "flu_rt": "+0.00", "rising": "0", "stdns": "0", "fall": "0", "upl": "0", "lst": "0", "trde_prica": "0"}
                ],
                "return_code": 0,
                "return_msg": "정상"
            }),
        );
        h_op.fake.respond_with(
            "ka10095",
            200,
            json!({
                "atn_stk_infr": [
                    {"stk_cd": "005930_NX", "dt": "20261109", "cntr_tm": "084000", "cur_prc": "115", "base_pric": "110", "open_pric": "110", "high_pric": "115", "low_pric": "110", "trde_qty": "1000", "trde_prica": "400"},
                    {"stk_cd": "247540_NX", "dt": "20261109", "cntr_tm": "084000", "cur_prc": "102", "base_pric": "105", "open_pric": "105", "high_pric": "105", "low_pric": "102", "trde_qty": "500", "trde_prica": "100"}
                ],
                "return_code": 0,
                "return_msg": "정상"
            }),
        );
        let (status, op_live) = h_op.get_operator("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{op_live}");
        assert_eq!(op_live["venueShare"]["status"], "ok");
        assert!((op_live["venueShare"]["value"]["nxtRatioPct"].as_f64().unwrap() - 100.0).abs() < 1e-9);
    }

    {
        let h_verify = Harness::boot(&db_path, at(monday, 8, 42, 0), &listed).await;
        let (status, fallback) = h_verify.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{fallback}");
        assert_eq!(fallback["venueShare"]["value"]["snapshotDay"], "2026-11-06", "{fallback}");
        assert!((fallback["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert!((fallback["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    }
}

#[tokio::test]
async fn regular_open_at_0900_ignores_0859_premarket_boards_and_flushes_first_regular_board_immediately() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000),
    ];
    let friday = day(2026, 11, 6);
    let monday = day(2026, 11, 9);

    {
        let h_fri = Harness::boot(&db_path, at(friday, 15, 25, 0), &listed).await;
        write_live_day(
            &h_fri.shared,
            LiveDayInput {
                obs_day: friday,
                as_of: at(friday, 15, 25, 0).unix(),
                krx_samsung_million: 5_000,
                nxt_samsung_million: 1_500,
                samsung_current: 110,
                kospi_bid: 300_000,
                foreign_eok: 420,
            },
        );
        h_fri.poll().await;
        let (status, derived) = h_fri.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{derived}");
        assert!(derived["attribution"]["value"]["indexChangePoints"].as_f64().unwrap() > 10.0);
    }

    let h_mon = Harness::boot(&db_path, at(monday, 8, 59, 30), &listed).await;
    let pre_as_of = at(monday, 8, 59, 30).unix();
    write_snap(
        &h_mon.shared,
        DataKind::SnapshotCombined,
        monday,
        pre_as_of,
        vec![
            snap_row("005930", monday, 115, 110, 400, pre_as_of),
            snap_row("247540", monday, 102, 105, 100, pre_as_of),
        ],
        vec![IndexRow { code: "001".into(), name: "코스피".into(), level: 2650.0, change_rate: 1.5, trade_million_won: 0 }],
    );
    write_snap(
        &h_mon.shared,
        DataKind::SnapshotKrx,
        monday,
        pre_as_of,
        vec![
            snap_row("005930", monday, 110, 110, 0, pre_as_of),
            snap_row("247540", monday, 105, 105, 0, pre_as_of),
        ],
        vec![],
    );
    write_snap(
        &h_mon.shared,
        DataKind::SnapshotNxt,
        monday,
        pre_as_of,
        vec![
            snap_row("005930", monday, 115, 110, 400, pre_as_of),
            snap_row("247540", monday, 102, 105, 100, pre_as_of),
        ],
        vec![],
    );
    h_mon.poll().await;

    let next_tick = server::market_overview::next_snapshot_save_at(h_mon.clock.now());
    assert_eq!(next_tick, at(monday, 9, 0, 0));
    h_mon.clock.jump(next_tick.unix() - h_mon.clock.now().unix());
    assert!(server::market_overview::run_snapshot_saver_step(&h_mon.state).await);

    {
        let h_after_0900 = Harness::boot(&db_path, at(monday, 9, 0, 2), &listed).await;
        let (status, fallback) = h_after_0900.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{fallback}");
        assert_eq!(fallback["attribution"]["value"]["snapshotDay"], "2026-11-06", "{fallback}");
        assert_eq!(fallback["venueShare"]["value"]["snapshotDay"], "2026-11-06", "{fallback}");
        assert!((fallback["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
    }

    h_mon.clock.jump(10);
    let reg_as_of = at(monday, 9, 0, 10).unix();
    write_live_day(
        &h_mon.shared,
        LiveDayInput {
            obs_day: monday,
            as_of: reg_as_of,
            krx_samsung_million: 10_000,
            nxt_samsung_million: 2_500,
            samsung_current: 118,
            kospi_bid: 310_000,
            foreign_eok: 500,
        },
    );
    h_mon.poll().await;
    let (status, live_reg) = h_mon.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{live_reg}");
    assert_eq!(live_reg["phase"], "regular");

    {
        let h_verify = Harness::boot(&db_path, at(monday, 9, 0, 20), &listed).await;
        let (status, fallback) = h_verify.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{fallback}");
        assert_eq!(fallback["attribution"]["value"]["snapshotDay"], "2026-11-09", "{fallback}");
        assert_eq!(fallback["venueShare"]["value"]["snapshotDay"], "2026-11-09", "{fallback}");
        assert!((fallback["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 120.0).abs() < 1e-9);
        assert!((fallback["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 30.0).abs() < 1e-9);
    }
}

#[tokio::test]
async fn premarket_operator_index_quote_cache_does_not_leak_into_0900_live_venue_share_or_block_regular_flush() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000),
    ];
    let friday = day(2026, 11, 6);
    let monday = day(2026, 11, 9);

    {
        let h_fri = Harness::boot(&db_path, at(friday, 15, 25, 0), &listed).await;
        write_live_day(
            &h_fri.shared,
            LiveDayInput {
                obs_day: friday,
                as_of: at(friday, 15, 25, 0).unix(),
                krx_samsung_million: 5_000,
                nxt_samsung_million: 1_500,
                samsung_current: 110,
                kospi_bid: 300_000,
                foreign_eok: 420,
            },
        );
        h_fri.poll().await;
        let (status, derived) = h_fri.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{derived}");
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
    }

    let h_mon = Harness::boot(&db_path, at(monday, 8, 59, 30), &listed).await;
    h_mon.fake.respond_with(
        "ka20003",
        200,
        json!({
            "all_inds_idex": [
                {"stk_cd": "001", "stk_nm": "종합(KOSPI)", "cur_prc": "2650.00", "flu_rt": "-0.67", "rising": "410", "stdns": "52", "fall": "498", "upl": "3", "lst": "0", "trde_prica": "13485976"},
                {"stk_cd": "101", "stk_nm": "종합(KOSDAQ)", "cur_prc": "840.00", "flu_rt": "-0.30", "rising": "300", "stdns": "40", "fall": "400", "upl": "1", "lst": "0", "trde_prica": "5000000"}
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );
    h_mon.fake.respond_with(
        "ka10095",
        200,
        json!({
            "atn_stk_infr": [
                {"stk_cd": "005930_NX", "dt": "20261109", "cntr_tm": "085930", "cur_prc": "115", "base_pric": "110", "open_pric": "110", "high_pric": "115", "low_pric": "110", "trde_qty": "1000", "trde_prica": "400"},
                {"stk_cd": "247540_NX", "dt": "20261109", "cntr_tm": "085930", "cur_prc": "102", "base_pric": "105", "open_pric": "105", "high_pric": "105", "low_pric": "102", "trde_qty": "500", "trde_prica": "100"}
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );

    let (status, idx_kospi) = h_mon.get_operator("/api/market-overview/index?market=kospi").await;
    assert_eq!(status, 200, "{idx_kospi}");
    assert_eq!(idx_kospi["context"]["phase"], "preMarket");
    let (status, idx_kosdaq) = h_mon.get_operator("/api/market-overview/index?market=kosdaq").await;
    assert_eq!(status, 200, "{idx_kosdaq}");
    let (status, pre_derived) = h_mon.get_operator("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{pre_derived}");
    let calls_before_open = h_mon.broker_calls();

    h_mon.clock.jump(40);
    h_mon.fake.respond_with(
        "ka20003",
        200,
        json!({
            "all_inds_idex": [
                {"stk_cd": "001", "stk_nm": "종합(KOSPI)", "cur_prc": "2650.00", "flu_rt": "+0.00", "rising": "0", "stdns": "0", "fall": "0", "upl": "0", "lst": "0", "trde_prica": "0"},
                {"stk_cd": "101", "stk_nm": "종합(KOSDAQ)", "cur_prc": "840.00", "flu_rt": "+0.00", "rising": "0", "stdns": "0", "fall": "0", "upl": "0", "lst": "0", "trde_prica": "0"}
            ],
            "return_code": 0,
            "return_msg": "정상"
        }),
    );
    let (status, at_090010) = h_mon.get_operator("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{at_090010}");
    assert_eq!(at_090010["phase"], "regular");
    assert!(h_mon.broker_calls() > calls_before_open + 1, "PreMarket->Regular 전환 시 index_quotes와 live_nxt_trade 캐시를 모두 무효화해 재조회해야 한다");
    assert!((at_090010["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 0.0).abs() < 1e-9, "{at_090010}");

    {
        let h_after_090010 = Harness::boot(&db_path, at(monday, 9, 0, 12), &listed).await;
        let (status, fallback) = h_after_090010.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{fallback}");
        assert_eq!(fallback["venueShare"]["value"]["snapshotDay"], "2026-11-06", "{fallback}");
        assert!((fallback["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
        assert!((fallback["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    }

    h_mon.clock.jump(5);
    write_live_day(
        &h_mon.shared,
        LiveDayInput {
            obs_day: monday,
            as_of: at(monday, 9, 0, 15).unix(),
            krx_samsung_million: 10_000,
            nxt_samsung_million: 2_500,
            samsung_current: 118,
            kospi_bid: 310_000,
            foreign_eok: 500,
        },
    );
    h_mon.poll().await;
    let (status, at_090015) = h_mon.get_operator("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{at_090015}");
    assert!((at_090015["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 120.0).abs() < 1e-9);

    {
        let h_verify = Harness::boot(&db_path, at(monday, 9, 0, 20), &listed).await;
        let (status, fallback) = h_verify.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{fallback}");
        assert_eq!(fallback["venueShare"]["value"]["snapshotDay"], "2026-11-09", "{fallback}");
        assert!((fallback["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 120.0).abs() < 1e-9);
        assert!((fallback["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 30.0).abs() < 1e-9);
    }
}

#[tokio::test]
async fn regular_derived_http_response_filters_0859_premarket_boards_and_falls_back_to_prior_close() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("vally.db");
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000),
    ];
    let friday = day(2026, 11, 6);
    let monday = day(2026, 11, 9);

    {
        let h_fri = Harness::boot(&db_path, at(friday, 15, 25, 0), &listed).await;
        write_live_day(
            &h_fri.shared,
            LiveDayInput {
                obs_day: friday,
                as_of: at(friday, 15, 25, 0).unix(),
                krx_samsung_million: 5_000,
                nxt_samsung_million: 1_500,
                samsung_current: 110,
                kospi_bid: 300_000,
                foreign_eok: 420,
            },
        );
        h_fri.poll().await;
        let (status, derived) = h_fri.get("/api/market-overview/derived?scope=all").await;
        assert_eq!(status, 200, "{derived}");
        assert!((derived["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
    }

    let h_mon = Harness::boot(&db_path, at(monday, 9, 0, 2), &listed).await;
    let pre_as_of = at(monday, 8, 59, 30).unix();
    write_snap(
        &h_mon.shared,
        DataKind::SnapshotCombined,
        monday,
        pre_as_of,
        vec![
            snap_row("005930", monday, 115, 110, 400, pre_as_of),
            snap_row("247540", monday, 102, 105, 100, pre_as_of),
        ],
        vec![IndexRow { code: "001".into(), name: "코스피".into(), level: 2650.0, change_rate: 1.5, trade_million_won: 0 }],
    );
    write_snap(
        &h_mon.shared,
        DataKind::SnapshotKrx,
        monday,
        pre_as_of,
        vec![
            snap_row("005930", monday, 110, 110, 0, pre_as_of),
            snap_row("247540", monday, 105, 105, 0, pre_as_of),
        ],
        vec![],
    );
    write_snap(
        &h_mon.shared,
        DataKind::SnapshotNxt,
        monday,
        pre_as_of,
        vec![
            snap_row("005930", monday, 115, 110, 400, pre_as_of),
            snap_row("247540", monday, 102, 105, 100, pre_as_of),
        ],
        vec![],
    );
    h_mon.poll().await;

    let (status, body) = h_mon.get("/api/market-overview/derived?scope=all").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["phase"], "regular");
    assert_eq!(body["venueShare"]["value"]["snapshotDay"], "2026-11-06", "{body}");
    assert!((body["venueShare"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
    assert!((body["venueShare"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 20.0).abs() < 1e-9);
    assert_eq!(body["attribution"]["value"]["snapshotDay"], "2026-11-06", "{body}");
    assert!(body["attribution"]["value"].get("basis").is_none());
    assert_eq!(body["histogram"]["status"], "failed", "{body}");
}
