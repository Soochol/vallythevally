use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use domain::{KstDate, KstTime, TimeOfDay};
use market_time::Clock;
use serde_json::{Value, json};
use shared_data::{Broker, DataKind, Header, SourceKey, data_path, write_snapshot_at};
use shared_reads::{Reads, ReadsConfig};
use tower::ServiceExt;

const DAY: &str = "20261109";
const RECEIVED_AT: i64 = 1_792_000_000;

struct Harness {
    reads: Arc<Reads>,
    app: Router,
    dir: tempfile::TempDir,
}

fn config(dir: &Path) -> ReadsConfig {
    ReadsConfig {
        shared_dir: dir.to_owned(),
        poll: Duration::from_secs(1),
        financial_db: None,
        screener_db: None,
        snapshot_stale_limit: Duration::from_secs(120),
        etf: None,
        hoga_dir: None,
        archive_dir: None,
        query: None,
        latest_reuse: Duration::ZERO,
    }
}

fn at(day: &str, hour: u32, minute: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::parse_yyyymmdd(day).unwrap(), TimeOfDay::hms(hour, minute, 0).unwrap())
}

fn clock() -> Clock {
    Clock::frozen(at(DAY, 10, 0))
}

fn work_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("shared-reads").tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

impl Harness {
    fn start() -> Harness {
        let dir = work_dir();
        let reads = Reads::new(&config(dir.path()), clock()).unwrap();
        let app = reads.router(None);
        Harness { reads, app, dir }
    }

    fn shared(&self) -> &Path {
        self.dir.path()
    }

    async fn refresh(&self) {
        self.reads.refresh(self.dir.path()).await;
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
}

fn not_prepared(answer: &(u16, Value)) -> bool {
    answer.0 == 404 && answer.1["error"]["code"] == "not_prepared"
}

fn header_on(kind: DataKind, day: &str, as_of: i64) -> Header {
    Header::new(kind, KstDate::parse_yyyymmdd(day).unwrap(), as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }])
}

fn snapshot_row(code: &str, current: u64, base: u64) -> shared_data::SnapshotRow {
    shared_data::SnapshotRow {
        code: code.into(),
        day: DAY.into(),
        current_won: current,
        base_won: base,
        open_won: base,
        high_won: current.max(base),
        low_won: current.min(base),
        volume: 100,
        traded_million_won: 500,
        traded_at: Some(RECEIVED_AT),
    }
}

fn net_leader_row(code: &str, name: &str, net_eok: f64) -> browser_contract::market_overview::MarketNetLeaderRow {
    browser_contract::market_overview::MarketNetLeaderRow { code: browser_contract::SymbolCode(code.into()), name: name.into(), net_eok, change_rate: None }
}

fn sample_net_leaders_body(received_at: i64) -> shared_data::MarketNetLeadersBody {
    use browser_contract::market_overview::{MarketNetLeaderSides, MarketNetLeaders, NetLeaderInvestor, NetLeaderPeriod};
    shared_data::MarketNetLeadersBody {
        boards: vec![
            MarketNetLeaders {
                investor: NetLeaderInvestor::Foreign,
                period: NetLeaderPeriod::Days1,
                received_at: browser_contract::UnixSeconds(received_at),
                source: browser_contract::Broker::Kiwoom,
                kospi: MarketNetLeaderSides {
                    net_buy: vec![net_leader_row("005930", "삼성전자", 420.5), net_leader_row("999001", "미수집종목", 12.0)],
                    net_sell: vec![net_leader_row("000660", "SK하이닉스", -180.0)],
                },
                kosdaq: MarketNetLeaderSides {
                    net_buy: vec![net_leader_row("247540", "에코프로비엠", 95.5)],
                    net_sell: vec![net_leader_row("086520", "에코프로", -44.2)],
                },
            },
            MarketNetLeaders {
                investor: NetLeaderInvestor::PensionFund,
                period: NetLeaderPeriod::Days1,
                received_at: browser_contract::UnixSeconds(received_at),
                source: browser_contract::Broker::Kiwoom,
                kospi: MarketNetLeaderSides { net_buy: vec![net_leader_row("005930", "삼성전자", 80.0)], net_sell: Vec::new() },
                kosdaq: MarketNetLeaderSides { net_buy: Vec::new(), net_sell: Vec::new() },
            },
        ],
    }
}

fn sample_featured_body(received_at: i64) -> shared_data::MarketFeaturedBody {
    use browser_contract::market_overview::{MarketFeatured, MarketFeaturedList, MarketFeaturedNote, MarketFeaturedStock, MarketOverviewPart, MarketViKind};
    use browser_contract::{ApiErrorBody, ApiErrorCode, ApiErrorReason, LinkClosure, SymbolCode, UnixSeconds};
    shared_data::MarketFeaturedBody {
        card: MarketFeatured {
            received_at: Some(UnixSeconds(received_at)),
            source: browser_contract::Broker::Kiwoom,
            limit_up: MarketOverviewPart::Ok {
                value: MarketFeaturedList {
                    total: 12,
                    truncated: true,
                    stocks: vec![MarketFeaturedStock {
                        code: SymbolCode("005930".into()),
                        name: "삼성전자".into(),
                        price: Some(91_000),
                        change_rate: Some(29.98),
                        note: MarketFeaturedNote::LimitStreak { days: 2 },
                    }],
                },
            },
            limit_down: MarketOverviewPart::Ok { value: MarketFeaturedList { total: 0, truncated: false, stocks: Vec::new() } },
            new_high: MarketOverviewPart::Ok {
                value: MarketFeaturedList {
                    total: 1,
                    truncated: false,
                    stocks: vec![MarketFeaturedStock {
                        code: SymbolCode("000660".into()),
                        name: "SK하이닉스".into(),
                        price: Some(125_000),
                        change_rate: Some(4.5),
                        note: MarketFeaturedNote::NewExtreme { days: 52 },
                    }],
                },
            },
            new_low: MarketOverviewPart::Failed {
                error: ApiErrorBody {
                    code: ApiErrorCode::KiwoomAuthFailed,
                    message: "운영자 키움 인증이 거절됐습니다".into(),
                    reason: Some(ApiErrorReason::AuthBlocked),
                    retry_at: Some(UnixSeconds(received_at + 10)),
                    manual_action_required: true,
                    link_closure: LinkClosure::NotClosed,
                },
            },
            volume_surge: MarketOverviewPart::Ok {
                value: MarketFeaturedList {
                    total: 1,
                    truncated: false,
                    stocks: vec![MarketFeaturedStock {
                        code: SymbolCode("247540".into()),
                        name: "에코프로비엠".into(),
                        price: Some(150_000),
                        change_rate: Some(8.25),
                        note: MarketFeaturedNote::VolumeSurge { surge_rate: 420.5 },
                    }],
                },
            },
            vi: MarketOverviewPart::Ok {
                value: MarketFeaturedList {
                    total: 2,
                    truncated: false,
                    stocks: vec![
                        MarketFeaturedStock {
                            code: SymbolCode("005930".into()),
                            name: "삼성전자".into(),
                            price: None,
                            change_rate: None,
                            note: MarketFeaturedNote::Vi { vi_kind: MarketViKind::Dynamic, at: Some(UnixSeconds(received_at)), count: 2 },
                        },
                        MarketFeaturedStock {
                            code: SymbolCode("999002".into()),
                            name: "스냅샷없음".into(),
                            price: None,
                            change_rate: None,
                            note: MarketFeaturedNote::Vi { vi_kind: MarketViKind::Static, at: Some(UnixSeconds(received_at)), count: 1 },
                        },
                    ],
                },
            },
        },
    }
}

fn write_net_leaders(dir: &Path, day: &str, as_of: i64) {
    write_snapshot_at(data_path(dir, DataKind::MarketNetLeaders, day, "json"), header_on(DataKind::MarketNetLeaders, day, as_of), sample_net_leaders_body(as_of)).unwrap();
}

fn write_featured(dir: &Path, day: &str, as_of: i64) {
    write_snapshot_at(data_path(dir, DataKind::MarketFeatured, day, "json"), header_on(DataKind::MarketFeatured, day, as_of), sample_featured_body(as_of)).unwrap();
}

fn write_snapshot_on(dir: &Path, day: &str, as_of: i64, rows: Vec<shared_data::SnapshotRow>) {
    let body = shared_data::SnapshotBody { closing: false, requested: u32::try_from(rows.len()).unwrap(), missing: 0, stocks: rows, indices: Vec::new() };
    write_snapshot_at(data_path(dir, DataKind::SnapshotCombined, day, "json"), header_on(DataKind::SnapshotCombined, day, as_of), body).unwrap();
}

fn harness_at(now: KstTime, holiday_20261109: bool) -> Harness {
    let dir = work_dir();
    let mut cfg = config(dir.path());
    if holiday_20261109 {
        let hoga = dir.path().join("hoga");
        let cal = hoga.join("calendar");
        std::fs::create_dir_all(&cal).unwrap();
        std::fs::write(cal.join("holidays-2026.json"), r#"{"version":1,"year":2026,"holidays":[{"date":20261109}]}"#).unwrap();
        cfg.hoga_dir = Some(hoga);
    }
    let reads = Reads::new(&cfg, Clock::frozen(now)).unwrap();
    let app = reads.router(None);
    Harness { reads, app, dir }
}

#[tokio::test]
async fn net_leaders_reads_shared_board_enriches_rates_and_respects_trading_day_freshness() {
    let h = Harness::start();
    h.refresh().await;

    for path in [
        "/api/market-overview/net-leaders",
        "/api/market-overview/net-leaders?investor=unknown",
        "/api/market-overview/net-leaders?investor=foreignFirm",
        "/api/market-overview/net-leaders?investor=foreign&period=7",
    ] {
        let (status, body) = h.get(path).await;
        assert_eq!((status, body["error"]["code"].as_str()), (400, Some("bad_request")), "{path}: {body}");
    }

    assert!(not_prepared(&h.get("/api/market-overview/net-leaders?investor=foreign").await));

    let board_at = at(DAY, 9, 55).unix();
    write_net_leaders(h.shared(), DAY, board_at);
    h.refresh().await;

    let (status, before_snap) = h.get("/api/market-overview/net-leaders?investor=foreign").await;
    assert_eq!(status, 200, "{before_snap}");
    assert_eq!(before_snap["investor"], "foreign");
    assert_eq!(before_snap["receivedAt"], board_at);
    assert_eq!(before_snap["source"], "kiwoom");
    assert_eq!(
        before_snap["kospi"]["netBuy"],
        json!([
            {"code": "005930", "name": "삼성전자", "netEok": 420.5, "changeRate": null},
            {"code": "999001", "name": "미수집종목", "netEok": 12.0, "changeRate": null}
        ]),
        "{before_snap}"
    );
    assert_eq!(
        before_snap["kospi"]["netSell"],
        json!([{"code": "000660", "name": "SK하이닉스", "netEok": -180.0, "changeRate": null}]),
        "{before_snap}"
    );
    assert_eq!(
        before_snap["kosdaq"]["netBuy"],
        json!([{"code": "247540", "name": "에코프로비엠", "netEok": 95.5, "changeRate": null}]),
        "{before_snap}"
    );
    assert_eq!(
        before_snap["kosdaq"]["netSell"],
        json!([{"code": "086520", "name": "에코프로", "netEok": -44.2, "changeRate": null}]),
        "{before_snap}"
    );

    assert!(not_prepared(&h.get("/api/market-overview/net-leaders?investor=foreign&period=5").await));
    assert!(not_prepared(&h.get("/api/market-overview/net-leaders?investor=institution").await));

    write_snapshot_on(
        h.shared(),
        DAY,
        board_at,
        vec![snapshot_row("005930", 77_000, 70_000), snapshot_row("000660", 95_000, 100_000), snapshot_row("247540", 110_000, 100_000)],
    );
    h.refresh().await;

    let (status, enriched) = h.get("/api/market-overview/net-leaders?investor=foreign").await;
    assert_eq!(status, 200, "{enriched}");
    assert_eq!(enriched["kospi"]["netBuy"][0]["changeRate"], 10.0, "{enriched}");
    assert_eq!(enriched["kospi"]["netBuy"][1]["changeRate"], Value::Null, "{enriched}");
    assert_eq!(enriched["kospi"]["netSell"][0]["changeRate"], -5.0, "{enriched}");
    assert_eq!(enriched["kosdaq"]["netBuy"][0]["changeRate"], 10.0, "{enriched}");
    assert_eq!(enriched["kosdaq"]["netSell"][0]["changeRate"], Value::Null, "{enriched}");

    let friday_at = at("20261106", 15, 25).unix();
    let open_day = harness_at(at("20261109", 10, 0), false);
    write_net_leaders(open_day.shared(), "20261106", friday_at);
    open_day.refresh().await;
    assert!(not_prepared(&open_day.get("/api/market-overview/net-leaders?investor=foreign").await));

    let weekend = harness_at(at("20261107", 10, 0), false);
    write_net_leaders(weekend.shared(), "20261106", friday_at);
    weekend.refresh().await;
    let (status, sat_card) = weekend.get("/api/market-overview/net-leaders?investor=foreign").await;
    assert_eq!((status, sat_card["receivedAt"].as_i64()), (200, Some(friday_at)), "{sat_card}");

    let holiday = harness_at(at("20261109", 10, 0), true);
    write_net_leaders(holiday.shared(), "20261106", friday_at);
    holiday.refresh().await;
    let (status, holiday_card) = holiday.get("/api/market-overview/net-leaders?investor=foreign").await;
    assert_eq!((status, holiday_card["receivedAt"].as_i64()), (200, Some(friday_at)), "{holiday_card}");
}

#[tokio::test]
async fn featured_reads_shared_board_preserves_parts_sanitizes_errors_enriches_vi_and_respects_trading_day_freshness() {
    let h = Harness::start();
    h.refresh().await;
    assert!(not_prepared(&h.get("/api/market-overview/featured").await));

    let board_at = at(DAY, 9, 55).unix();
    let now_unix = at(DAY, 10, 0).unix();
    write_featured(h.shared(), DAY, board_at);
    h.refresh().await;

    let (status, before_snap) = h.get("/api/market-overview/featured").await;
    assert_eq!(status, 200, "{before_snap}");
    assert_eq!(before_snap["receivedAt"], board_at);
    assert_eq!(before_snap["source"], "kiwoom");
    assert_eq!(before_snap["limitUp"]["status"], "ok");
    assert_eq!(before_snap["limitUp"]["value"]["total"], 12);
    assert_eq!(before_snap["limitUp"]["value"]["truncated"], true);
    assert_eq!(before_snap["limitUp"]["value"]["stocks"][0]["price"], 91_000);
    assert_eq!(before_snap["limitUp"]["value"]["stocks"][0]["changeRate"], 29.98);
    assert_eq!(before_snap["limitDown"], json!({"status": "ok", "value": {"total": 0, "truncated": false, "stocks": []}}));
    assert_eq!(before_snap["newHigh"]["value"]["stocks"][0]["price"], 125_000);
    assert_eq!(before_snap["newHigh"]["value"]["stocks"][0]["changeRate"], 4.5);
    assert_eq!(before_snap["newLow"]["status"], "failed", "{before_snap}");
    assert_eq!(before_snap["newLow"]["error"]["code"], "kiwoom_unavailable", "{before_snap}");
    assert_eq!(before_snap["newLow"]["error"]["message"], server::http::SHARED_SOURCE_FAILURE, "{before_snap}");
    assert_eq!(before_snap["newLow"]["error"]["reason"], Value::Null, "{before_snap}");
    assert_eq!(before_snap["newLow"]["error"]["manualActionRequired"], false, "{before_snap}");
    let retry_at = before_snap["newLow"]["error"]["retryAt"].as_i64().unwrap();
    assert!((now_unix + server::http::SHARED_RETRY_MIN_SECS..=now_unix + server::http::SHARED_RETRY_SECS).contains(&retry_at), "{before_snap}");
    assert_eq!(before_snap["volumeSurge"]["value"]["stocks"][0]["price"], 150_000);
    assert_eq!(before_snap["volumeSurge"]["value"]["stocks"][0]["changeRate"], 8.25);
    assert_eq!(before_snap["vi"]["status"], "ok");
    assert_eq!(before_snap["vi"]["value"]["total"], 2);
    assert_eq!(before_snap["vi"]["value"]["truncated"], false);
    assert_eq!(before_snap["vi"]["value"]["stocks"][0]["price"], Value::Null);
    assert_eq!(before_snap["vi"]["value"]["stocks"][0]["changeRate"], Value::Null);
    assert_eq!(before_snap["vi"]["value"]["stocks"][1]["price"], Value::Null);
    assert_eq!(before_snap["vi"]["value"]["stocks"][1]["changeRate"], Value::Null);

    write_snapshot_on(
        h.shared(),
        DAY,
        board_at,
        vec![snapshot_row("005930", 77_000, 70_000), snapshot_row("000660", 105_000, 100_000), snapshot_row("247540", 160_000, 100_000)],
    );
    h.refresh().await;

    let (status, enriched) = h.get("/api/market-overview/featured").await;
    assert_eq!(status, 200, "{enriched}");
    assert_eq!(enriched["vi"]["value"]["stocks"][0]["price"], 77_000, "{enriched}");
    assert_eq!(enriched["vi"]["value"]["stocks"][0]["changeRate"], 10.0, "{enriched}");
    assert_eq!(enriched["vi"]["value"]["stocks"][1]["price"], Value::Null, "{enriched}");
    assert_eq!(enriched["vi"]["value"]["stocks"][1]["changeRate"], Value::Null, "{enriched}");
    assert_eq!(enriched["limitUp"]["value"]["stocks"][0]["price"], 91_000, "{enriched}");
    assert_eq!(enriched["limitUp"]["value"]["stocks"][0]["changeRate"], 29.98, "{enriched}");
    assert_eq!(enriched["newHigh"]["value"]["stocks"][0]["price"], 125_000, "{enriched}");
    assert_eq!(enriched["newHigh"]["value"]["stocks"][0]["changeRate"], 4.5, "{enriched}");
    assert_eq!(enriched["volumeSurge"]["value"]["stocks"][0]["price"], 150_000, "{enriched}");
    assert_eq!(enriched["volumeSurge"]["value"]["stocks"][0]["changeRate"], 8.25, "{enriched}");

    let friday_at = at("20261106", 15, 25).unix();
    let open_day = harness_at(at("20261109", 10, 0), false);
    write_featured(open_day.shared(), "20261106", friday_at);
    open_day.refresh().await;
    assert!(not_prepared(&open_day.get("/api/market-overview/featured").await));

    let weekend = harness_at(at("20261107", 10, 0), false);
    write_featured(weekend.shared(), "20261106", friday_at);
    weekend.refresh().await;
    let (status, sat_card) = weekend.get("/api/market-overview/featured").await;
    assert_eq!((status, sat_card["receivedAt"].as_i64()), (200, Some(friday_at)), "{sat_card}");

    let holiday = harness_at(at("20261109", 10, 0), true);
    write_featured(holiday.shared(), "20261106", friday_at);
    holiday.refresh().await;
    let (status, holiday_card) = holiday.get("/api/market-overview/featured").await;
    assert_eq!((status, holiday_card["receivedAt"].as_i64()), (200, Some(friday_at)), "{holiday_card}");
}

struct PanickingMarket;

impl broker_io::market_source::MarketSource for PanickingMarket {
    fn features(&self) -> broker_io::market_source::MarketFeatures {
        broker_io::market_source::MarketFeatures::NONE
    }

    fn outage(&self) -> Option<broker_io::market_source::SourceError> {
        None
    }

    fn list_outage(&self) -> Option<broker_io::market_source::SourceError> {
        None
    }

    fn until_outage(&self) -> futures::future::BoxFuture<'_, broker_io::market_source::SourceError> {
        Box::pin(std::future::pending())
    }

    fn until_list_outage(&self) -> futures::future::BoxFuture<'_, broker_io::market_source::SourceError> {
        Box::pin(std::future::pending())
    }

    fn directory(&self, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::Directory, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::directory를 부르지 않는다")
    }

    fn fundamentals(&self, _: domain::StockCode, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::StockFundamentals>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::fundamentals를 부르지 않는다")
    }

    fn quotes(&self, _: Vec<(domain::StockCode, domain::Venue)>, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::QuoteRow>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::quotes를 부르지 않는다")
    }

    fn day_summary(&self, _: domain::StockCode, _: domain::Venue, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::DaySummary, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::day_summary를 부르지 않는다")
    }

    fn regular_close(&self, _: domain::StockCode, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::RegularClose>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::regular_close를 부르지 않는다")
    }

    fn chart_page(&self, _: domain::SeriesKey, _: KstDate, _: Option<broker_io::market_source::Cursor>, _: broker_io::market_source::Priority, _: broker_io::market_source::MergeScope) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::ChartPage, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::chart_page를 부르지 않는다")
    }

    fn order_book(&self, _: domain::StockCode, _: domain::Venue, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::OrderBookSnapshot, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::order_book를 부르지 않는다")
    }

    fn trades_page(&self, _: domain::StockCode, _: domain::Venue, _: Option<broker_io::market_source::Cursor>, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::TapePage<browser_contract::TradePrint>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::trades_page를 부르지 않는다")
    }

    fn program_trades_page(&self, _: domain::StockCode, _: KstDate, _: Option<broker_io::market_source::Cursor>, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::TapePage<browser_contract::ProgramTradePoint>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 MarketSource::program_trades_page를 부르지 않는다")
    }
}

struct PanickingOverview;

impl broker_io::market_source::OverviewSource for PanickingOverview {
    fn broker(&self) -> browser_contract::Broker {
        browser_contract::Broker::Kiwoom
    }

    fn features(&self) -> broker_io::market_source::OverviewFeatures {
        broker_io::market_source::OverviewFeatures::of(broker_io::market_source::OverviewFeature::ALL)
    }

    fn is_open(&self) -> bool {
        true
    }

    fn index(&self, _: browser_contract::Market, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::MarketIndexSnapshot, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::index를 부르지 않는다")
    }

    fn sector_levels(&self, _: browser_contract::Market, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::IndexLevel>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::sector_levels를 부르지 않는다")
    }

    fn sector_flows(&self, _: browser_contract::Market, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::SectorFlow>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::sector_flows를 부르지 않는다")
    }

    fn trading_days(&self, _: browser_contract::Market, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::TradingDay>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::trading_days를 부르지 않는다")
    }

    fn investor_day(&self, _: browser_contract::Market, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::InvestorNetEok>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::investor_day를 부르지 않는다")
    }

    fn program_days(&self, _: browser_contract::Market, _: KstDate, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::ProgramDay>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::program_days를 부르지 않는다")
    }

    fn intraday_investors(&self, _: browser_contract::Market, _: KstTime, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::InvestorNetEok>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::intraday_investors를 부르지 않는다")
    }

    fn intraday_program(&self, _: browser_contract::Market, _: KstTime, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Option<broker_io::market_source::IntradayProgram>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::intraday_program을 부르지 않는다")
    }

    fn streaks(&self, _: broker_io::market_source::StreakSide, _: browser_contract::Market, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::StreakRow>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::streaks를 부르지 않는다")
    }

    fn net_leaders(&self, _: browser_contract::rankings::RankingInvestor, _: browser_contract::Market, _: broker_io::market_source::NetLeaderSide, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<Vec<broker_io::market_source::NetLeader>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::net_leaders를 부르지 않는다")
    }

    fn featured_list(&self, _: broker_io::market_source::FeaturedKind, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<broker_io::market_source::FeaturedList, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::featured_list를 부르지 않는다")
    }

    fn stock_investor_days(&self, _: domain::StockCode, _: server::investor_days::InvestorUnit, _: broker_io::market_source::DayRange, _: KstTime, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<browser_contract::DayHistory<server::investor_days::InvestorDay>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::stock_investor_days를 부르지 않는다")
    }

    fn foreign_holdings(&self, _: domain::StockCode, _: broker_io::market_source::DayRange, _: KstTime, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<browser_contract::DayHistory<browser_contract::ForeignHoldingDay>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::foreign_holdings를 부르지 않는다")
    }

    fn stock_program_daily(&self, _: domain::StockCode, _: broker_io::market_source::DayRange, _: KstTime, _: broker_io::market_source::Priority) -> futures::future::BoxFuture<'_, Result<browser_contract::DayHistory<browser_contract::StockProgramDailyDay>, broker_io::market_source::SourceError>> {
        panic!("공용 읽기는 OverviewSource::stock_program_daily를 부르지 않는다")
    }
}

#[tokio::test]
async fn net_leaders_and_featured_never_call_operator_market_overview_or_query_forward() {
    for with_query in [false, true] {
        let dir = work_dir();
        let mut cfg = config(dir.path());
        if with_query {
            cfg.query = Some(shared_reads::QuerySettings { socket: dir.path().join("absent-query.sock"), per_second: 1, burst: 1 });
        }
        let market = server::shared_reads::OperatorMarket::Sources { market: Arc::new(PanickingMarket), overview: Arc::new(PanickingOverview), themes: None, news: None, rankings: None };
        let reads = Reads::with_market(&cfg, clock(), Some(market)).unwrap();
        let h = Harness { app: reads.router(None), reads, dir };
        h.refresh().await;

        assert!(not_prepared(&h.get("/api/market-overview/net-leaders?investor=foreign").await));
        assert!(not_prepared(&h.get("/api/market-overview/featured").await));

        let board_at = at(DAY, 9, 55).unix();
        write_net_leaders(h.shared(), DAY, board_at);
        write_featured(h.shared(), DAY, board_at);
        write_snapshot_on(h.shared(), DAY, board_at, vec![snapshot_row("005930", 77_000, 70_000)]);
        h.refresh().await;

        let (nl_status, nl) = h.get("/api/market-overview/net-leaders?investor=foreign").await;
        assert_eq!(nl_status, 200, "with_query={with_query}: {nl}");
        assert_eq!(nl["kospi"]["netBuy"][0]["changeRate"], 10.0, "with_query={with_query}: {nl}");
        assert!(not_prepared(&h.get("/api/market-overview/net-leaders?investor=foreign&period=5").await));

        let (feat_status, feat) = h.get("/api/market-overview/featured").await;
        assert_eq!(feat_status, 200, "with_query={with_query}: {feat}");
        assert_eq!(feat["vi"]["value"]["stocks"][0]["price"], 77_000, "with_query={with_query}: {feat}");
    }
    assert!(!shared_reads::reaches_operator_key("/api/market-overview/net-leaders"));
    assert!(!shared_reads::reaches_operator_key("/api/market-overview/featured"));
}
