use std::collections::{BTreeMap, HashMap};
use std::num::NonZeroU64;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::{Path as RoutePath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use domain::{KstDate, KstTime, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay};
use serde_json::{Value, json};
use server::api::Market;
use market_time::Clock;
use server::config::Secret;
use server::financials::Financials;
use server::financials::announcements::Reading;
use server::financials::client::{Client, MARKET_DISCLOSURE_TYPES};
use server::financials::market_disclosures::{
    MARKET_DISCLOSURE_INTRADAY_INTERVAL_SECS, MARKET_DISCLOSURE_OFFHOURS_INTERVAL_SECS, MarketDisclosureSchedule, is_intraday, next_poll_at, sync_once, sync_window,
};
use server::financials::model::{Company, Failure, Security};
use server::financials::store::{MARKET_DISCLOSURE_RETENTION_DAYS, MarketDisclosure, MarketDisclosuresMeta, Store};
use server::market_overview::derived::StockCatalog;
use server::market_overview::disclosures::build_disclosure_radar;
use server::market_overview::{MarketOverviewDisclosureCategory, MarketOverviewScope};
use server::screener::store::ListedMeta;
use sqlx::{Connection, sqlite::SqliteConnectOptions};
use tokio::sync::watch;

const TEST_KEY: &str = "synthetic-market-disclosures-key";

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(d: KstDate, h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(d, TimeOfDay::hms(h, m, s).unwrap())
}

#[derive(Default)]
struct FakeOpenDartState {
    requests: Vec<(String, BTreeMap<String, String>)>,
    pages: BTreeMap<(String, u64), Value>,
    fail_once_key: Option<(String, u64)>,
    force_status: Option<StatusCode>,
    force_dart_status: Option<String>,
    documents: BTreeMap<String, String>,
}

struct FakeOpenDart {
    url: String,
    state: Arc<Mutex<FakeOpenDartState>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for FakeOpenDart {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl FakeOpenDart {
    async fn start() -> Self {
        let state = Arc::new(Mutex::new(FakeOpenDartState::default()));
        let router = Router::new().route("/api/{endpoint}", get(handle_dart)).with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Self { url, state, task }
    }

    fn client(&self) -> Client {
        Client::with_spacing(Secret::new(TEST_KEY.into()), self.url.clone(), self.url.clone(), Duration::from_millis(1)).unwrap()
    }

    fn set_page(&self, pblntf_ty: &str, page_no: u64, body: Value) {
        self.state.lock().unwrap().pages.insert((pblntf_ty.to_owned(), page_no), body);
    }

    fn clear_pages(&self) {
        self.state.lock().unwrap().pages.clear();
    }

    fn requests(&self) -> Vec<(String, BTreeMap<String, String>)> {
        self.state.lock().unwrap().requests.clone()
    }
}

async fn handle_dart(
    State(state): State<Arc<Mutex<FakeOpenDartState>>>,
    RoutePath(endpoint): RoutePath<String>,
    Query(params): Query<BTreeMap<String, String>>,
) -> Response {
    let mut guard = state.lock().unwrap();
    guard.requests.push((endpoint.clone(), params.clone()));
    if params.get("crtfc_key").map(String::as_str) != Some(TEST_KEY) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if let Some(status) = guard.force_status {
        return status.into_response();
    }
    if let Some(dart_status) = guard.force_dart_status.clone() {
        return axum::Json(json!({"status": dart_status, "message": "forced"})).into_response();
    }
    if endpoint == "document.xml" {
        let Some(markup) = guard.documents.get(&params["rcept_no"]) else { return "<result><status>014</status></result>".into_response(); };
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("filing.xml", zip::write::SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(&mut zip, markup.as_bytes()).unwrap();
        return zip.finish().unwrap().into_inner().into_response();
    }
    if endpoint != "list.json" {
        return StatusCode::NOT_FOUND.into_response();
    }
    let ty = params.get("pblntf_ty").cloned().unwrap_or_default();
    let page = params.get("page_no").and_then(|v| v.parse::<u64>().ok()).unwrap_or(1);
    if guard.fail_once_key.as_ref() == Some(&(ty.clone(), page)) {
        guard.fail_once_key = None;
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let body = guard
        .pages
        .get(&(ty, page))
        .cloned()
        .unwrap_or_else(|| json!({"status": "013", "message": "조회된 데이타가 없습니다."}));
    axum::Json(body).into_response()
}

fn dart_item(rcept_no: &str, rcept_dt: &str, corp_code: &str, stock_code: &str, corp_name: &str, report_nm: &str, rm: &str) -> Value {
    json!({
        "rcept_no": rcept_no,
        "rcept_dt": rcept_dt,
        "corp_code": corp_code,
        "stock_code": stock_code,
        "corp_name": corp_name,
        "report_nm": report_nm,
        "flr_nm": corp_name,
        "rm": rm
    })
}

#[tokio::test]
async fn market_disclosures_client_paginates_b_i_c_e_handles_013_filters_unlisted_and_retries() {
    let dart = FakeOpenDart::start().await;
    dart.set_page(
        "B",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 2,
            "list": [
                dart_item("20261109000001", "20261109", "00126380", "005930", "삼성전자", "자기주식취득결정", "유"),
                dart_item("20261109000002", "20261109", "00999999", " ", "비상장법인", "유상증자결정", "")
            ]
        }),
    );
    dart.set_page(
        "B",
        2,
        json!({
            "status": "000",
            "page_no": 2,
            "total_page": 2,
            "list": [
                dart_item("20261109000003", "20261109", "01139266", "247540", "에코프로비엠", "전환사채권발행결정", "코")
            ]
        }),
    );
    dart.set_page(
        "I",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 1,
            "list": [
                dart_item("20261109000004", "20261109", "00126380", "005930", "삼성전자", "단일판매ㆍ공급계약체결", "유")
            ]
        }),
    );
    dart.set_page(
        "E",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 1,
            "list": [
                dart_item("20261109000005", "20261109", "00164779", "000660", "SK하이닉스", "연결재무제표기준영업(잠정)실적", "유"),
                dart_item("20261109000006", "20261109", "00888888", "", "비상장기타", "단일판매ㆍ공급계약체결", "")
            ]
        }),
    );
    dart.state.lock().unwrap().fail_once_key = Some(("I".into(), 1));

    let client = dart.client();
    let rows = client.market_disclosures("20261026", "20261109", 1_794_186_000).await.unwrap();
    assert_eq!(rows.len(), 4);
    assert!(rows.iter().all(|row| !row.stock_code.is_empty()));
    let by_receipt: HashMap<&str, &MarketDisclosure> = rows.iter().map(|row| (row.rcept_no.as_str(), row)).collect();
    assert_eq!(by_receipt["20261109000001"].pblntf_ty, "B");
    assert_eq!(by_receipt["20261109000001"].stock_code, "005930");
    assert_eq!(by_receipt["20261109000003"].pblntf_ty, "B");
    assert_eq!(by_receipt["20261109000003"].stock_code, "247540");
    assert_eq!(by_receipt["20261109000004"].pblntf_ty, "I");
    assert_eq!(by_receipt["20261109000005"].pblntf_ty, "E");

    let requests = dart.requests();
    assert!(requests.iter().all(|(endpoint, params)| {
        endpoint == "list.json"
            && !params.contains_key("corp_code")
            && params.get("bgn_de").map(String::as_str) == Some("20261026")
            && params.get("end_de").map(String::as_str) == Some("20261109")
            && params.get("page_count").map(String::as_str) == Some("100")
    }));
    let queried_types: Vec<&str> = requests.iter().filter_map(|(_, p)| p.get("pblntf_ty").map(String::as_str)).collect();
    for expected in MARKET_DISCLOSURE_TYPES {
        assert!(queried_types.contains(&expected), "missing type {expected} in {queried_types:?}");
    }

    dart.state.lock().unwrap().force_dart_status = Some("020".into());
    assert_eq!(client.market_disclosures("20261109", "20261109", 1_794_186_000).await, Err(Failure::RateLimited));
    dart.state.lock().unwrap().force_dart_status = Some("010".into());
    assert_eq!(client.market_disclosures("20261109", "20261109", 1_794_186_000).await, Err(Failure::Authentication));
    dart.state.lock().unwrap().force_dart_status = None;
    dart.state.lock().unwrap().force_status = Some(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(client.market_disclosures("20261109", "20261109", 1_794_186_000).await, Err(Failure::RateLimited));
    dart.state.lock().unwrap().force_status = Some(StatusCode::UNAUTHORIZED);
    assert_eq!(client.market_disclosures("20261109", "20261109", 1_794_186_000).await, Err(Failure::Authentication));
}

#[tokio::test]
async fn backfill_incremental_idempotency_and_30_day_rolling_prune_work_with_fake_clock() {
    let dart = FakeOpenDart::start().await;
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("financials.db");
    let store = Store::open_for_collection(&db_path).await.unwrap();
    let client = dart.client();
    let today = day(2026, 11, 9);
    let clock = Clock::frozen(at(today, 9, 0, 0));
    let schedule = MarketDisclosureSchedule::default();

    dart.set_page(
        "I",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 1,
            "list": [
                dart_item("20261028000010", "20261028", "00126380", "005930", "삼성전자", "단일판매ㆍ공급계약체결", "유"),
                dart_item("20261109000020", "20261109", "01139266", "247540", "에코프로비엠", "자기주식취득결정", "코")
            ]
        }),
    );

    dart.state.lock().unwrap().force_status = Some(StatusCode::UNAUTHORIZED);
    assert_eq!(sync_once(&client, &store, &clock, schedule).await, Err(Failure::Authentication));
    assert_eq!(store.market_disclosures_meta().await.unwrap().unwrap().backfilled_through, None);
    dart.state.lock().unwrap().force_status = None;

    let first = sync_once(&client, &store, &clock, schedule).await.unwrap();
    assert!(first.is_backfill);
    assert_eq!(first.bgn_de, "20261026");
    assert_eq!(first.end_de, "20261109");
    assert_eq!(first.upserted, 2);
    assert_eq!(first.pruned, 0);
    let meta1 = store.market_disclosures_meta().await.unwrap().unwrap();
    assert_eq!(meta1.backfilled_through.as_deref(), Some("20261109"));
    assert_eq!(meta1.revision, 1);

    clock.jump(MARKET_DISCLOSURE_INTRADAY_INTERVAL_SECS);
    let second = sync_once(&client, &store, &clock, schedule).await.unwrap();
    assert!(!second.is_backfill);
    assert_eq!(second.bgn_de, "20261108");
    assert_eq!(second.end_de, "20261109");
    assert_eq!(second.upserted, 0);
    assert_eq!(second.pruned, 0);
    let meta2 = store.market_disclosures_meta().await.unwrap().unwrap();
    assert_eq!(meta2.revision, 1);
    assert_eq!(store.market_disclosures().await.unwrap().len(), 2);

    clock.jump(20 * 86_400);
    dart.clear_pages();
    dart.set_page(
        "B",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 1,
            "list": [
                dart_item("20261129000030", "20261129", "00164779", "000660", "SK하이닉스", "유상증자결정", "유")
            ]
        }),
    );
    let third = sync_once(&client, &store, &clock, schedule).await.unwrap();
    assert!(!third.is_backfill);
    assert_eq!(third.bgn_de, "20261108");
    assert_eq!(third.end_de, "20261129");
    assert_eq!(third.upserted, 1);
    assert_eq!(third.pruned, 1);
    let remaining = store.market_disclosures().await.unwrap();
    let receipts: Vec<&str> = remaining.iter().map(|r| r.rcept_no.as_str()).collect();
    assert_eq!(receipts, vec!["20261129000030", "20261109000020"]);
    assert_eq!(store.market_disclosures_meta().await.unwrap().unwrap().revision, 2);
}

#[tokio::test]
async fn schedule_and_polling_loop_follow_intraday_offhours_intervals_with_fake_clock() {
    let today = day(2026, 11, 9);
    let schedule = MarketDisclosureSchedule::default();

    assert!(is_intraday(at(today, 7, 0, 0)));
    assert!(is_intraday(at(today, 19, 59, 59)));
    assert!(!is_intraday(at(today, 6, 59, 59)));
    assert!(!is_intraday(at(today, 20, 0, 0)));
    assert_eq!(
        next_poll_at(at(today, 9, 0, 0), schedule),
        at(today, 9, 0, 0).plus_secs(MARKET_DISCLOSURE_INTRADAY_INTERVAL_SECS)
    );
    assert_eq!(
        next_poll_at(at(today, 20, 0, 0), schedule),
        at(today, 20, 0, 0).plus_secs(MARKET_DISCLOSURE_OFFHOURS_INTERVAL_SECS)
    );
    assert_eq!(next_poll_at(at(today, 6, 45, 0), schedule), at(today, 7, 0, 0));

    let dart = FakeOpenDart::start().await;
    dart.set_page(
        "I",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 1,
            "list": [
                dart_item("20261109000001", "20261109", "00126380", "005930", "삼성전자", "단일판매ㆍ공급계약체결", "유")
            ]
        }),
    );
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("financials.db");
    let store = Store::open_for_collection(&db_path).await.unwrap();
    let clock = Clock::frozen(at(today, 19, 58, 0));
    let service = Financials::new(Some(dart.client()), store.clone(), clock.clone());
    let (tx, rx) = watch::channel(Some(vec![SymbolInfo {
        symbol: Symbol::Stock(StockCode::parse("005930").unwrap()),
        name: "삼성전자".into(),
        kind: SymbolKind::Common,
        market: domain::Market::Kospi,
        nxt_enabled: false,
    }]));
    let task = service.start_market_disclosures_with_schedule(rx, schedule);

    let wait_polled_at = |polled_at: KstTime| {
        let (store, clock) = (store.clone(), clock.clone());
        let expected_ts = polled_at.unix();
        async move {
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if store.market_disclosures_meta().await.unwrap().and_then(|m| m.last_polled_at) == Some(expected_ts) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            let next_poll = next_poll_at(polled_at, schedule);
            tokio::time::timeout(Duration::from_secs(5), clock.until_someone_sleeps_until(next_poll)).await.expect("다음 확인 시각까지 자지 않았다");
        }
    };

    wait_polled_at(at(today, 19, 58, 0)).await;
    assert_eq!(dart.requests().len(), 4);
    assert_eq!(store.market_disclosures().await.unwrap().len(), 1);

    let still_waiting_after = |polled_at: KstTime| {
        let clock = clock.clone();
        async move {
            test_features::idle::until_idle().await;
            tokio::time::timeout(Duration::from_secs(5), clock.until_someone_sleeps_until(next_poll_at(polled_at, schedule))).await.expect("다음 확인 시각 전에 깨어 일했다");
        }
    };

    clock.jump(MARKET_DISCLOSURE_INTRADAY_INTERVAL_SECS - 1);
    still_waiting_after(at(today, 19, 58, 0)).await;
    assert_eq!(dart.requests().len(), 4);

    clock.jump(1);
    wait_polled_at(at(today, 20, 3, 0)).await;
    assert_eq!(dart.requests().len(), 8);

    clock.jump(MARKET_DISCLOSURE_INTRADAY_INTERVAL_SECS);
    still_waiting_after(at(today, 20, 3, 0)).await;
    assert_eq!(dart.requests().len(), 8);

    clock.jump(MARKET_DISCLOSURE_OFFHOURS_INTERVAL_SECS - MARKET_DISCLOSURE_INTRADAY_INTERVAL_SECS);
    wait_polled_at(at(today, 20, 33, 0)).await;
    assert_eq!(dart.requests().len(), 12);

    drop(tx);
    task.abort();
}

#[tokio::test]
async fn end_to_end_radar_classifies_four_categories_dedupes_preferred_filters_scope_and_30_days() {
    let dart = FakeOpenDart::start().await;
    let today = day(2026, 11, 9);
    let inside_30d = today.add_days(-MARKET_DISCLOSURE_RETENTION_DAYS).yyyymmdd();
    let outside_30d = today.add_days(-(MARKET_DISCLOSURE_RETENTION_DAYS + 1)).yyyymmdd();

    dart.set_page(
        "I",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 1,
            "list": [
                dart_item("20261109000101", "20261109", "00126380", "005930", "삼성전자", "단일판매ㆍ공급계약체결", "유")
            ]
        }),
    );
    dart.set_page(
        "B",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 1,
            "list": [
                dart_item("20261108000102", "20261108", "00126380", "005930", "삼성전자", "자기주식취득결정", "유"),
                dart_item("20261107000103", "20261107", "01139266", "247540", "에코프로비엠", "전환사채권발행결정", "코")
            ]
        }),
    );
    dart.set_page(
        "E",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 1,
            "list": [
                dart_item("20261010000104", &inside_30d, "00164779", "000660", "SK하이닉스", "연결재무제표기준영업(잠정)실적", "유"),
                dart_item("20261009000105", &outside_30d, "00164779", "000660", "SK하이닉스", "단일판매ㆍ공급계약체결", "유")
            ]
        }),
    );

    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("financials.db");
    let store = Store::open_for_collection(&db_path).await.unwrap();
    for (stock, name) in [("005930", "삼성전자"), ("005935", "삼성전자우")] {
        store
            .save_security(&Security {
                stock_code: stock.into(),
                company: Company { corp_code: "00126380".into(), name: name.into(), fiscal_month: Some(12) },
                share_class: None,
                share_class_reason: None,
                evidence: "test".into(),
            })
            .await
            .unwrap();
    }

    let clock = Clock::frozen(at(today, 10, 0, 0));
    sync_once(&dart.client(), &store, &clock, MarketDisclosureSchedule::default()).await.unwrap();

    let mut rows = store.market_disclosures().await.unwrap();
    assert_eq!(rows.len(), 4);
    rows.push(MarketDisclosure {
        rcept_no: "20261009000999".into(),
        rcept_dt: outside_30d,
        corp_code: "00164779".into(),
        stock_code: "000660".into(),
        corp_name: "SK하이닉스".into(),
        report_nm: "단일판매ㆍ공급계약체결".into(),
        pblntf_ty: "I".into(),
        flr_nm: "SK하이닉스".into(),
        rm: "유".into(),
        fetched_at: clock.now().unix(),
    });

    let catalog = StockCatalog::from_listed(&[
        ListedMeta {
            code: StockCode::parse("005930").unwrap(),
            name: "삼성전자".into(),
            market: Market::Kospi,
            listed_shares: NonZeroU64::new(1_000_000),
            is_etf_etn: false,
        },
        ListedMeta {
            code: StockCode::parse("005935").unwrap(),
            name: "삼성전자우".into(),
            market: Market::Kospi,
            listed_shares: NonZeroU64::new(500_000),
            is_etf_etn: false,
        },
        ListedMeta {
            code: StockCode::parse("000660").unwrap(),
            name: "SK하이닉스".into(),
            market: Market::Kospi,
            listed_shares: NonZeroU64::new(1_000_000),
            is_etf_etn: false,
        },
        ListedMeta {
            code: StockCode::parse("247540").unwrap(),
            name: "에코프로비엠".into(),
            market: Market::Kosdaq,
            listed_shares: NonZeroU64::new(1_000_000),
            is_etf_etn: false,
        },
    ]);
    let rates = HashMap::from([(StockCode::parse("005930").unwrap(), 2.5)]);

    let all = build_disclosure_radar(Some(&rows), today, MarketOverviewScope::All, &catalog, &rates).unwrap();
    assert_eq!(all.total_matched, 4);
    assert_eq!(all.counts.contract, 1);
    assert_eq!(all.counts.shareholder, 1);
    assert_eq!(all.counts.earnings, 1);
    assert_eq!(all.counts.capital, 1);
    assert!(all.items.iter().all(|item| item.code.0 != "005935"));
    assert!(all.items.iter().all(|item| item.receipt_no != "20261009000999"));
    assert_eq!(all.items[0].category, MarketOverviewDisclosureCategory::Contract);
    assert_eq!(all.items[0].change_rate, Some(2.5));

    let corrections = (0..40).map(|n| MarketDisclosure { rcept_no: format!("202611091{n:05}"), rcept_dt: rows[0].rcept_dt.clone(), report_nm: "[기재정정]단일판매ㆍ공급계약체결".into(), ..rows[4].clone() });
    let crowded: Vec<_> = rows.iter().cloned().chain(corrections).collect();
    let crowded = build_disclosure_radar(Some(&crowded), today, MarketOverviewScope::All, &catalog, &rates).unwrap();
    assert_eq!(crowded.total_matched, 44);
    assert_eq!(crowded.items.iter().filter(|item| item.report_name.starts_with("[기재정정]")).count(), 15);
    assert_eq!(crowded.items.len(), 19);

    let kospi = build_disclosure_radar(Some(&rows), today, MarketOverviewScope::Kospi, &catalog, &rates).unwrap();
    assert_eq!(kospi.total_matched, 3);
    assert_eq!(kospi.counts.capital, 0);

    let kosdaq = build_disclosure_radar(Some(&rows), today, MarketOverviewScope::Kosdaq, &catalog, &rates).unwrap();
    assert_eq!(kosdaq.total_matched, 1);
    assert_eq!(kosdaq.counts.capital, 1);
    assert_eq!(kosdaq.items[0].code.0, "247540");
}

#[tokio::test]
async fn legacy_read_only_financials_db_without_market_disclosures_table_degrades_gracefully() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("legacy-financials.db");
    let mut conn = sqlx::SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&db_path).create_if_missing(true))
        .await
        .unwrap();
    sqlx::query("CREATE TABLE securities (stock_code TEXT PRIMARY KEY, body TEXT NOT NULL)")
        .execute(&mut conn)
        .await
        .unwrap();
    sqlx::query("CREATE TABLE companies (corp_code TEXT PRIMARY KEY, body TEXT NOT NULL)")
        .execute(&mut conn)
        .await
        .unwrap();
    drop(conn);

    let ro = Store::open_read_only(&db_path).await.unwrap().unwrap();
    assert_eq!(ro.market_disclosures_revision().await.unwrap(), None);
    assert_eq!(ro.market_disclosures_meta().await.unwrap(), None);
    let (rows, rev) = ro.market_disclosures_with_meta().await.unwrap();
    assert!(rows.is_empty());
    assert_eq!(rev, None);

    let radar = build_disclosure_radar(Some(&rows), day(2026, 11, 9), MarketOverviewScope::All, &StockCatalog::default(), &HashMap::new());
    assert!(radar.is_none());
}

#[tokio::test]
async fn page_2_status_013_fails_with_invalid_response_and_does_not_seal_backfill() {
    let dart = FakeOpenDart::start().await;
    dart.set_page(
        "B",
        1,
        json!({
            "status": "000",
            "page_no": 1,
            "total_page": 2,
            "list": [
                dart_item("20261109000001", "20261109", "00126380", "005930", "삼성전자", "자기주식취득결정", "유")
            ]
        }),
    );

    let dir = tempfile::tempdir().unwrap();
    let store = Store::open_for_collection(&dir.path().join("financials.db")).await.unwrap();
    let clock = Clock::frozen(at(day(2026, 11, 9), 9, 0, 0));
    let client = dart.client();

    assert_eq!(
        client.market_disclosures("20261026", "20261109", clock.now().unix()).await,
        Err(Failure::InvalidResponse),
    );
    assert_eq!(
        sync_once(&client, &store, &clock, MarketDisclosureSchedule::default()).await,
        Err(Failure::InvalidResponse),
    );
    assert_eq!(store.market_disclosures_meta().await.unwrap().unwrap().backfilled_through, None);
    assert!(store.market_disclosures().await.unwrap().is_empty());
}

#[test]
fn catchup_window_covers_outages_past_14_days_and_clamps_to_30_day_retention() {
    let today = day(2026, 11, 30);
    let schedule = MarketDisclosureSchedule::default();

    let outage_20d = MarketDisclosuresMeta {
        backfilled_through: Some("20261110".into()),
        last_polled_at: Some(at(day(2026, 11, 10), 12, 0, 0).unix()),
        revision: 3,
    };
    let (is_backfill, bgn_de, end_de, prune_before) = sync_window(today, Some(&outage_20d), schedule);
    assert_eq!((is_backfill, bgn_de.as_str(), end_de.as_str(), prune_before.as_str()), (false, "20261109", "20261130", "20261031"));

    let outage_40d = MarketDisclosuresMeta {
        backfilled_through: Some("20261021".into()),
        last_polled_at: Some(at(day(2026, 10, 21), 12, 0, 0).unix()),
        revision: 3,
    };
    let (is_backfill, bgn_de, end_de, prune_before) = sync_window(today, Some(&outage_40d), schedule);
    assert_eq!((is_backfill, bgn_de.as_str(), end_de.as_str(), prune_before.as_str()), (false, "20261031", "20261130", "20261031"));
}

#[tokio::test]
async fn past_earnings_announcements_are_read_once_a_quarter_and_new_ones_come_with_the_market_disclosures() {
    let dart = FakeOpenDart::start().await;
    let earnings = |receipt: &str, day: &str, title: &str| dart_item(receipt, day, "00126380", "005930", "삼성전자", title, "유");
    dart.set_page("I", 1, json!({"status": "000", "page_no": 1, "total_page": 1, "list": [
        earnings("20261008000001", "20261008", "연결재무제표기준영업(잠정)실적(공정공시)"),
        earnings("20261029000001", "20261029", "[기재정정]연결재무제표기준영업(잠정)실적(공정공시)"),
        earnings("20261030000001", "20261030", "영업(잠정)실적(공정공시)(자회사의 주요경영사항)"),
        earnings("20261031000001", "20261031", "수시공시의무관련사항(공정공시)")
    ]}));
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open_for_collection(&dir.path().join("financials.db")).await.unwrap();
    let clock = Clock::frozen(at(day(2026, 11, 9), 9, 0, 0));
    let service = Financials::new(Some(dart.client()), store.clone(), clock.clone());
    service.read_announcements().await.unwrap();
    assert_eq!(store.announcements("00126380").await.unwrap().iter().map(|one| (one.announced_on, one.is_correction)).collect::<Vec<_>>(), [(day(2026, 10, 8), false), (day(2026, 10, 29), true)]);

    let asked = dart.requests();
    let windows: Vec<_> = asked.iter().map(|(_, params)| (params["bgn_de"].as_str(), params["end_de"].as_str())).collect();
    assert!(asked.iter().all(|(_, params)| params["pblntf_detail_ty"] == "I002"));
    assert_eq!((windows.len(), &windows[..3], windows[20]), (21, &[("20261001", "20261109"), ("20260701", "20260930"), ("20260401", "20260630")][..], ("20211001", "20211231")));
    assert_eq!(service.read_announcements().await, Ok(0));
    assert_eq!(dart.requests().len(), asked.len());

    dart.set_page("I", 1, json!({"status": "000", "page_no": 1, "total_page": 1, "list": [earnings("20261109000001", "20261109", "영업(잠정)실적(공정공시)")]}));
    sync_once(&dart.client(), &store, &clock, MarketDisclosureSchedule::default()).await.unwrap();
    assert_eq!(store.announcements("00126380").await.unwrap().iter().map(|one| one.announced_on).collect::<Vec<_>>(), [day(2026, 10, 8), day(2026, 10, 29), day(2026, 11, 9)]);
    let filings = store.filings("00126380").await.unwrap();
    assert_eq!(filings.iter().map(|filing| (filing.filed_on, filing.name.as_str())).collect::<Vec<_>>(), [(day(2026, 11, 9), "잠정실적 발표")]);
}

#[tokio::test]
async fn a_daily_limit_leaves_the_quarter_to_be_read_again() {
    let dart = FakeOpenDart::start().await;
    dart.state.lock().unwrap().force_dart_status = Some("020".into());
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open_for_collection(&dir.path().join("financials.db")).await.unwrap();
    let service = Financials::new(Some(dart.client()), store, Clock::frozen(at(day(2026, 11, 9), 9, 0, 0)));
    assert_eq!(service.read_announcements().await, Err(Failure::RateLimited));
    dart.state.lock().unwrap().force_dart_status = None;
    let asked = dart.requests().len();
    assert_eq!(service.read_announcements().await, Ok(0));
    assert_eq!(dart.requests().len(), asked + 21);
}

#[tokio::test]
async fn notable_filing_bodies_are_read_once_as_plain_text() {
    let dart = FakeOpenDart::start().await;
    let filing = |receipt: &str, stock: &str, title: &str| dart_item(receipt, "20261109", "00126380", stock, "삼성전자", title, "유");
    dart.set_page("I", 1, json!({"status": "000", "page_no": 1, "total_page": 1, "list": [
        filing("20261109000001", "005930", "[기재정정]단일판매ㆍ공급계약체결"),
        filing("20261109000002", "005930", "주주총회소집결의"),
    ]}));
    dart.state.lock().unwrap().documents.insert("20261109000001".into(), "<style>p{}</style><p>계약금액 <b>1,200억원</b></p>".into());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("financials.db");
    let store = Store::open_for_collection(&path).await.unwrap();
    let clock = Clock::frozen(at(day(2026, 11, 9), 9, 0, 0));
    sync_once(&dart.client(), &store, &clock, MarketDisclosureSchedule::default()).await.unwrap();
    let service = Financials::new(Some(dart.client()), store.clone(), clock);
    assert_eq!(service.read_bodies(Reading::Filing).await, Ok(1));
    assert_eq!(service.read_bodies(Reading::Filing).await, Ok(0));
    let mut reader = <sqlx::SqliteConnection as sqlx::Connection>::connect(&format!("sqlite:{}", path.display())).await.unwrap();
    let saved: Vec<(String, String, bool)> = sqlx::query_as("SELECT stock_code, body, correction FROM notable_filings").fetch_all(&mut reader).await.unwrap();
    assert_eq!(saved, [("005930".to_owned(), "계약금액 1,200억원".to_owned(), true)]);
}

#[tokio::test]
async fn filings_without_a_body_are_tried_five_times_and_never_hold_back_the_others() {
    let dart = FakeOpenDart::start().await;
    let filing = |receipt: &str| dart_item(receipt, "20261109", "00126380", "005930", "삼성전자", "유상증자결정", "유");
    dart.set_page("I", 1, json!({"status": "000", "page_no": 1, "total_page": 1, "list": [filing("20261109000001"), filing("20261109000002"), filing("20261109000003"), filing("20261109000004"), filing("20261109000005")]}));
    dart.state.lock().unwrap().documents.insert("20261109000001".into(), "<p>본문</p>".into());
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open_for_collection(&dir.path().join("financials.db")).await.unwrap();
    let service_at = |hours: i64| Financials::new(Some(dart.client()), store.clone(), Clock::frozen(at(day(2026, 11, 9), 9, 0, 0).plus_secs(hours * 3600)));
    sync_once(&dart.client(), &store, &Clock::frozen(at(day(2026, 11, 9), 9, 0, 0)), MarketDisclosureSchedule::default()).await.unwrap();
    assert_eq!(store.filings("00126380").await.unwrap().len(), 5);
    assert_eq!(service_at(0).read_bodies(Reading::Filing).await, Ok(1));
    for hours in [24, 48, 72, 168] { assert_eq!(service_at(hours).read_bodies(Reading::Filing).await, Ok(0)); }
    let asked = dart.requests().len();
    assert_eq!(service_at(200).read_bodies(Reading::Filing).await, Ok(0));
    assert_eq!(dart.requests().len(), asked);
}
