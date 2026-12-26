use std::collections::BTreeMap;
use std::io::{Cursor, Write};
use std::sync::{Arc, Mutex, MutexGuard};

use axum::Router;
use axum::extract::{Query, State};
use axum::http::header::{COOKIE, SET_COOKIE};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use browser_contract::KstDate as ContractDate;
use browser_contract::market_overview::{MarketCalendarEvent, MarketCalendarImportance, MarketCalendarKind, MarketCalendarRegion, MarketCalendarTiming};
use market_time::kst;
use serde_json::{Value, json};
use shared_data::{ListedRow, SnapshotBody, SnapshotRow, SymbolsBody};

use super::zone::at;
use super::*;

#[derive(Default)]
struct World {
    filings: Vec<Value>,
    documents: BTreeMap<String, Vec<u8>>,
    dart_failure: Option<(StatusCode, &'static str)>,
    document_requests: Vec<String>,
    quotes: String,
    yahoo_failure: Option<(StatusCode, &'static str)>,
    yahoo_requests: BTreeMap<&'static str, usize>,
    ecb_day: &'static str,
}

type Shared = Arc<Mutex<World>>;

async fn list(State(world): State<Shared>, Query(params): Query<BTreeMap<String, String>>) -> Response {
    let world = world.lock().unwrap();
    if let Some((status, body)) = world.dart_failure {
        return (status, body).into_response();
    }
    let rows: Vec<&Value> = world.filings.iter().filter(|row| row["detail"] == params["pblntf_detail_ty"].as_str()).collect();
    if rows.is_empty() {
        return axum::Json(json!({"status": "013"})).into_response();
    }
    axum::Json(json!({"status": "000", "total_page": 1, "list": rows})).into_response()
}

async fn document(State(world): State<Shared>, Query(params): Query<BTreeMap<String, String>>) -> Response {
    let mut world = world.lock().unwrap();
    let receipt_no = params["rcept_no"].clone();
    world.document_requests.push(receipt_no.clone());
    let Some(markup) = world.documents.get(&receipt_no) else {
        return "<result><status>014</status><message>파일이 없습니다</message></result>".into_response();
    };
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(format!("{receipt_no}.xml"), zip::write::SimpleFileOptions::default()).unwrap();
    zip.write_all(markup).unwrap();
    zip.finish().unwrap().into_inner().into_response()
}

async fn cookie(State(world): State<Shared>) -> Response {
    *world.lock().unwrap().yahoo_requests.entry("cookie").or_default() += 1;
    (StatusCode::NOT_FOUND, [(SET_COOKIE, "A3=synthetic; Path=/; Secure")]).into_response()
}

async fn crumb(State(world): State<Shared>, headers: HeaderMap) -> Response {
    let mut world = world.lock().unwrap();
    *world.yahoo_requests.entry("crumb").or_default() += 1;
    if headers.get(COOKIE).is_none_or(|value| value != "A3=synthetic") {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    "made-up.crumb".into_response()
}

async fn quote(State(world): State<Shared>, Query(params): Query<BTreeMap<String, String>>) -> Response {
    let mut world = world.lock().unwrap();
    *world.yahoo_requests.entry("quote").or_default() += 1;
    if let Some((status, body)) = world.yahoo_failure {
        return (status, body).into_response();
    }
    if params["crumb"] != "made-up.crumb" || !params["symbols"].starts_with("AAPL,MSFT,") {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    world.quotes.clone().into_response()
}

async fn ecb(State(world): State<Shared>) -> String {
    format!("<dl><dt>{}</dt><dd>Governing Council of the ECB: monetary policy meeting, followed by press conference</dd></dl>", world.lock().unwrap().ecb_day)
}

struct Harness {
    world: Shared,
    url: String,
    dir: tempfile::TempDir,
}

impl Harness {
    async fn start() -> Harness {
        let world: Shared = Arc::new(Mutex::new(World { ecb_day: "04/02/2027", ..World::default() }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route("/api/list.json", get(list))
            .route("/api/document.xml", get(document))
            .route("/cookie", get(cookie))
            .route("/v1/test/getcrumb", get(crumb))
            .route("/v7/finance/quote", get(quote))
            .route("/ecb", get(ecb))
            .with_state(world.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Harness { world, url, dir: tempfile::tempdir().unwrap() }
    }

    fn world(&self) -> MutexGuard<'_, World> {
        self.world.lock().unwrap()
    }

    fn shared(&self) -> PathBuf {
        self.dir.path().join("shared")
    }

    fn calendar(&self) -> MarketCalendar {
        let pages = vec![Page { feed: MarketCalendarFeedId::Ecb, url: format!("{}/ecb", self.url), parse: pages::parse_ecb }];
        let dart = Client::with_spacing(Secret::new("synthetic-key".to_owned()), self.url.clone(), self.url.clone(), Duration::ZERO).unwrap();
        let yahoo = UsEarnings::new(format!("{}/cookie", self.url), self.url.clone(), Duration::ZERO).unwrap();
        MarketCalendar::new(self.dir.path().to_owned(), self.shared(), PageClient::new().unwrap(), pages, Some(dart), Some(yahoo))
    }

    fn body(&self) -> MarketCalendarBody {
        let path = newest_file(&self.shared(), DataKind::MarketCalendar, SNAPSHOT_EXTENSION).unwrap();
        read_snapshot::<MarketCalendarBody>(&path, DataKind::MarketCalendar).unwrap().body
    }

    fn feed(&self, id: MarketCalendarFeedId) -> MarketCalendarFeed {
        self.body().feeds.into_iter().find(|feed| feed.id == id).unwrap()
    }

    fn events(&self, id: MarketCalendarFeedId) -> Vec<MarketCalendarEvent> {
        self.feed(id).events
    }

    fn seen(&self, id: MarketCalendarFeedId) -> Vec<(String, KstDate, MarketCalendarTiming)> {
        let mut seen: Vec<_> = self.events(id).into_iter().map(|event| (event.name, event.day.0, event.timing)).collect();
        seen.sort_by(|a, b| (&a.0, a.1).cmp(&(&b.0, b.1)));
        seen
    }

    fn file(&self, company: &str, report: &str, receipt_no: &str, remark: &str, text: &str) {
        let kospi = report.contains("(안내공시)");
        let briefing = report.contains("기업설명회");
        let markup = format!("<html>\n <head>\n  <meta content=\"text/html; charset=euc-kr\" http-equiv=\"Content-Type\">\n  <STYLE>.xforms td {{ padding:0px; }}</STYLE>\n  <title>{company}/{report}</title>\n </head>\n <body><br><table><tr><td>{}</td></tr></table></body></html>", text.replace('&', "&amp;").replace(' ', "&nbsp;</td><td>"));
        let mut world = self.world();
        world.filings.push(json!({
            "detail": if briefing && kospi { "I003" } else { "I001" },
            "corp_code": format!("corp-{company}"), "corp_name": company, "stock_code": stock_code(company),
            "corp_cls": if kospi { "Y" } else { "K" }, "report_nm": format!("{report}              "),
            "rcept_no": receipt_no, "rcept_dt": &receipt_no[..8], "rm": remark,
        }));
        world.documents.insert(receipt_no.to_owned(), markup.into_bytes());
    }
}

const KOSPI_PREVIEW: &str = "결산실적공시예고(안내공시)";
const KOSDAQ_PREVIEW: &str = "결산실적공시예고";
const KOSPI_IR: &str = "기업설명회(IR)개최(안내공시)";
const KOSDAQ_IR: &str = "기업설명회(IR)개최";
const CALL: &str = "2027년 4분기 경영실적 발표";

fn stock_code(company: &str) -> String {
    format!("{:06}", company.bytes().map(u32::from).sum::<u32>())
}

fn d(month: u8, day: u8) -> KstDate {
    KstDate::new(2027, month, day).unwrap()
}

fn timed(month: u8, day: u8, hour: u32, minute: u32) -> MarketCalendarTiming {
    at(kst(d(month, day), hour, minute, 0))
}

fn now() -> KstTime {
    kst(d(1, 13), 9, 0, 0)
}

fn row(name: &str, day: KstDate, timing: MarketCalendarTiming) -> (String, KstDate, MarketCalendarTiming) {
    (name.to_owned(), day, timing)
}

fn preview(day: &str) -> String {
    format!("1. 회사명 합성 주식회사 2. 결산대상기간 시작일 2026-10-01 종료일 2026-12-31 3. 결산실적 공시예정일 {day} 4. 기타 투자판단과 관련한 중요사항 - 변경될 수 있습니다.")
}

fn kospi_ir(when: &str, purpose: &str, method: &str, host: &str, content: &str) -> String {
    format!("1. 일시 및 장소 일시 {when} 장소 - 2. 참가 대상자 국내외 기관투자자 3. 개최목적 {purpose} 4. 개최방법 {method} 5. 후원기관 {host} 6. 주요 설명회내용(요약) {content} 7. 결정일자 2027-01-05 8. 기타 1. 일시 및 장소와 관련하여 변경될 수 있습니다.")
}

fn kosdaq_ir(when: &str, purpose: &str, method: &str, host: &str, content: &str) -> String {
    format!("1. 일시 행사일 시간(현지시간) 시작일 종료일 시작시간 종료시간 {when} 2. 장소 - 3. 대상자 기관투자자 4. 실시목적 {purpose} 5. 실시방법 {method} 6. 주요내용 {content} 7. 후원기관 {host} 8. 개최확정일 2027-01-05")
}

fn call(when: &str) -> String {
    kospi_ir(when, CALL, "컨퍼런스콜 (사전 참가신청)", "-", "경영실적 및 질의응답")
}

fn quote_reply(quotes: Value) -> String {
    json!({"quoteResponse": {"result": quotes, "error": null}}).to_string()
}

fn us_quote(symbol: &str, start: KstTime, end: KstTime, estimate: bool) -> Value {
    json!({"symbol": symbol, "earningsTimestampStart": start.unix(), "earningsTimestampEnd": end.unix(), "isEarningsDateEstimate": estimate, "marketCap": 3_000_000_000_000u64})
}

fn one_quote(symbol: &str, day: u8) -> String {
    let start = kst(d(1, day), 6, 0, 0);
    quote_reply(json!([us_quote(symbol, start, start, false)]))
}

#[tokio::test]
async fn preview_filings_give_the_planned_day_not_the_settlement_period() {
    let h = Harness::start().await;
    h.file("가나전자", KOSPI_PREVIEW, "20270105800001", "유", &preview("2027-01-28"));
    h.file("다라소프트", KOSDAQ_PREVIEW, "20270105900001", "코", &preview("2027-02-04"));
    let corrected = format!("정정신고(보고) 정정사항 정정항목 정정전 정정후 결산실적 공시예정일 2027-01-20 2027-01-29 - {KOSDAQ_PREVIEW} {}", preview("2027-01-29"));
    h.file("마바화학", &format!("[기재정정]{KOSDAQ_PREVIEW}"), "20270106900001", "코", &corrected);

    h.world().quotes = one_quote("AAPL", 29);

    assert_eq!(h.calendar().refresh(now()).await.unwrap(), Round::Complete);

    assert_eq!(h.seen(MarketCalendarFeedId::EarningsKorea), [
        row("가나전자 실적", d(1, 28), MarketCalendarTiming::Undecided),
        row("다라소프트 실적", d(2, 4), MarketCalendarTiming::Undecided),
        row("마바화학 실적", d(1, 29), MarketCalendarTiming::Undecided),
    ]);
    let event = &h.events(MarketCalendarFeedId::EarningsKorea)[0];
    assert_eq!((event.region, event.kind, event.expected, event.source.as_str(), event.importance), (MarketCalendarRegion::Korea, MarketCalendarKind::Earnings, true, "DART", MarketCalendarImportance::Low));
}

#[tokio::test]
async fn only_earnings_briefings_are_listed() {
    let h = Harness::start().await;
    h.file("가나전자", KOSPI_IR, "20270105800001", "유", &call("2027-01-28 10:00"));
    h.file("다라소프트", KOSDAQ_IR, "20270105900001", "코", &kosdaq_ir("2027-01-29 2027-01-29 16 : 00 17 : 00", CALL, "온라인 컨퍼런스콜", "-", "실적 설명"));
    h.file("시각없음", KOSPI_IR, "20270105800002", "유", &call("2027-01-28 --:--"));
    h.file("사아증권", KOSPI_IR, "20270105800003", "유", &kospi_ir("2027-02-03 15:00", CALL, "컨퍼런스콜", "사아증권", "경영실적"));
    h.file("마바화학", KOSPI_IR, "20270105800004", "유", &kospi_ir("2027-01-21 09:00", "4분기 경영실적 설명", "NDR(Non-Deal Roadshow)", "-", "경영실적"));
    h.file("자차기계", KOSDAQ_IR, "20270105900002", "코", &kosdaq_ir("2027-01-22 2027-01-22 09:00 12:00", "4분기 실적 및 회사 소개", "컨퍼런스", "합성투자증권", "경영실적"));
    h.file("카타건설", KOSPI_IR, "20270105800005", "유", &kospi_ir("2027-01-22 09:00", "투자자 이해 증진", "온라인 설명회", "-", "1. 일시 및 장소와 관련하여 실적 문의"));
    h.file("파하통신", KOSPI_IR, "20270105800006", "유", &kospi_ir("2027-02-04 10:00", "4분기 경영실적 발표", "Zoom 미팅", "자사주관", "경영실적"));
    h.file("거너제약", KOSPI_IR, "20270105800007", "유", &kospi_ir("2027-02-05 11:00", "투자자 이해 증진", "비대면 소규모 그룹 미팅 (컨퍼런스 콜)", "자사주관", "4분기 영업(잠정)실적 설명"));
    h.file("더러상사", KOSPI_IR, "20270105800008", "유", &kospi_ir("2027-02-08 10:00", "4분기 경영실적 발표", "1:1 대면미팅", "자사 주관", "경영실적"));
    h.file("머버운수", KOSPI_IR, "20270105800009", "유", &kospi_ir("2027-02-09 10:00", "4분기 경영실적 발표", "그룹 미팅", "-", "경영실적"));

    h.calendar().refresh(now()).await.unwrap();

    assert_eq!(h.seen(MarketCalendarFeedId::EarningsKorea), [
        row("가나전자 실적", d(1, 28), timed(1, 28, 10, 0)),
        row("거너제약 실적", d(2, 5), timed(2, 5, 11, 0)),
        row("다라소프트 실적", d(1, 29), timed(1, 29, 16, 0)),
        row("사아증권 실적", d(2, 3), timed(2, 3, 15, 0)),
        row("시각없음 실적", d(1, 28), MarketCalendarTiming::Undecided),
        row("파하통신 실적", d(2, 4), timed(2, 4, 10, 0)),
    ]);
}

fn corrected_call(submitted: &str, when: &str) -> String {
    format!("정정신고(보고) 정정일자 2027-01-08 1. 정정관련 공시서류 기업설명회(IR) 개최(안내공시) 2. 정정관련 공시서류제출일 {submitted} 3. 정정사유 일정 변경 4. 정정사항 정정항목 정정전 정정후 {}", call(when))
}

#[tokio::test]
async fn corrections_of_different_briefings_do_not_replace_each_other() {
    let h = Harness::start().await;
    let correction = format!("[기재정정]{KOSPI_IR}");
    h.file("두번개최", KOSPI_IR, "20270104800001", "유정", &call("2027-01-27 14:00"));
    h.file("두번개최", KOSPI_IR, "20270105800001", "유정", &call("2027-02-02 14:00"));
    h.file("두번개최", &correction, "20270106800001", "유", &corrected_call("2027-01-04", "2027-01-28 14:00"));
    h.file("두번개최", &correction, "20270108800001", "유", &corrected_call("2027-01-05", "2027-02-03 14:00"));

    h.calendar().refresh(now()).await.unwrap();

    assert_eq!(h.seen(MarketCalendarFeedId::EarningsKorea), [row("두번개최 실적", d(1, 28), timed(1, 28, 14, 0))]);
}

#[tokio::test]
async fn the_later_correction_of_one_briefing_wins() {
    let h = Harness::start().await;
    let correction = format!("[기재정정]{KOSPI_IR}");
    h.file("거듭정정", KOSPI_IR, "20270104800001", "유정", &call("2027-01-20 14:00"));
    h.file("거듭정정", &correction, "20270108800001", "유", &corrected_call("2027-01-04", "2027-02-01 14:00"));
    h.file("거듭정정", &correction, "20270106800001", "유", &corrected_call("2027-01-04", "2027-01-25 14:00"));

    h.calendar().refresh(now()).await.unwrap();

    assert_eq!(h.seen(MarketCalendarFeedId::EarningsKorea), [row("거듭정정 실적", d(2, 1), timed(2, 1, 14, 0))]);
}

#[tokio::test]
async fn one_company_quarter_is_one_event() {
    let h = Harness::start().await;
    h.file("같은날", KOSPI_PREVIEW, "20270104800001", "유", &preview("2027-01-28"));
    h.file("같은날", KOSPI_IR, "20270106800001", "유", &call("2027-01-28 14:00"));
    h.file("다른날", KOSPI_PREVIEW, "20270104800002", "유", &preview("2027-01-27"));
    h.file("다른날", KOSPI_IR, "20270106800002", "유", &call("2027-02-02 14:00"));
    h.file("정정함", KOSPI_PREVIEW, "20270104800003", "유정", &preview("2027-01-20"));
    let correction = format!("[기재정정]{KOSPI_PREVIEW}");
    h.file("정정함", &correction, "20270108800003", "유", &preview("2027-02-01"));
    h.file("정정함", &correction, "20270106800003", "유", &preview("2027-01-25"));

    h.calendar().refresh(now()).await.unwrap();

    assert_eq!(h.seen(MarketCalendarFeedId::EarningsKorea), [
        row("같은날 실적", d(1, 28), timed(1, 28, 14, 0)),
        row("다른날 실적", d(1, 27), MarketCalendarTiming::Undecided),
        row("정정함 실적", d(2, 1), MarketCalendarTiming::Undecided),
    ]);
    assert!(!h.world().document_requests.contains(&"20270104800003".to_owned()));
}

#[tokio::test]
async fn documents_already_read_are_not_downloaded_again() {
    let h = Harness::start().await;
    h.file("가나전자", KOSPI_PREVIEW, "20270105800001", "유", &preview("2027-01-28"));
    h.file("다라소프트", KOSDAQ_IR, "20270105900001", "코", &kosdaq_ir("2027-01-22 2027-01-22 09:00 12:00", "회사 소개", "NDR", "-", "현황"));
    let mut calendar = h.calendar();

    for hours in [0, 3, 6] {
        calendar.refresh(now().plus_secs(hours * 3600)).await.unwrap();
    }

    assert_eq!(h.world().document_requests.len(), 2);
    assert_eq!(h.seen(MarketCalendarFeedId::EarningsKorea), [row("가나전자 실적", d(1, 28), MarketCalendarTiming::Undecided)]);
}

#[tokio::test]
async fn a_missing_document_keeps_that_companys_last_event() {
    let h = Harness::start().await;
    h.file("가나전자", KOSPI_PREVIEW, "20270105800001", "유", &preview("2027-01-28"));
    h.file("다라소프트", KOSDAQ_PREVIEW, "20270105900001", "코", &preview("2027-02-04"));
    h.calendar().refresh(now()).await.unwrap();
    h.world().documents.remove("20270105900001");

    h.calendar().refresh(now().plus_secs(3600)).await.unwrap();

    assert_eq!(h.seen(MarketCalendarFeedId::EarningsKorea), [
        row("가나전자 실적", d(1, 28), MarketCalendarTiming::Undecided),
        row("다라소프트 실적", d(2, 4), MarketCalendarTiming::Undecided),
    ]);
}

#[tokio::test]
async fn yahoo_is_asked_once_a_day_even_across_restarts() {
    let h = Harness::start().await;
    h.world().quotes = one_quote("AAPL", 29);
    let asked = |count| BTreeMap::from([("cookie", count), ("crumb", count), ("quote", count)]);
    let mut calendar = h.calendar();
    for hours in (0..24).step_by(3) {
        if hours == 12 {
            calendar = h.calendar();
        }
        calendar.refresh(now().plus_secs(hours * 3600)).await.unwrap();
    }
    assert_eq!(h.world().yahoo_requests, asked(1));
    assert_eq!(h.events(MarketCalendarFeedId::EarningsUs).len(), 1);

    h.world().yahoo_failure = Some((StatusCode::TOO_MANY_REQUESTS, ""));
    assert_eq!(calendar.refresh(now().plus_secs(24 * 3600)).await.unwrap(), Round::SomeFailed);
    assert_eq!(h.world().yahoo_requests, asked(2));
    for hours in [24, 27, 47] {
        h.calendar().refresh(now().plus_secs(hours * 3600 + 1800)).await.unwrap();
    }
    assert_eq!(h.world().yahoo_requests, asked(2));
    assert_eq!(h.events(MarketCalendarFeedId::EarningsUs).len(), 1);
}

#[tokio::test]
async fn american_dates_are_korean_time_and_estimates_are_marked() {
    let h = Harness::start().await;
    let evening = kst(d(1, 29), 6, 0, 0);
    assert_eq!(evening.unix(), 1_801_170_000);
    let past = now().plus_secs(-3600);
    h.world().quotes = quote_reply(json!([
        us_quote("AAPL", evening, evening, false),
        us_quote("MSFT", kst(d(2, 2), 6, 0, 0), kst(d(2, 5), 6, 0, 0), true),
        us_quote("NVDA", past, past, false),
        us_quote("ZZZZ", evening, evening, false),
        {"symbol": "TSLA", "earningsTimestampStart": "soon"},
        {"symbol": "JPM", "earningsTimestampStart": evening.unix()},
        us_quote("AMD", kst(d(1, 12), 6, 0, 0), kst(d(1, 15), 6, 0, 0), true),
        us_quote("ORCL", kst(d(1, 10), 6, 0, 0), kst(d(1, 12), 6, 0, 0), true),
        us_quote("KO", past, now().plus_secs(3600), true),
    ]));

    h.calendar().refresh(now()).await.unwrap();

    assert_eq!(h.seen(MarketCalendarFeedId::EarningsUs), [
        row("AMD 실적", d(1, 12), MarketCalendarTiming::Through { last_day: ContractDate(d(1, 15)) }),
        row("JP모건 실적", d(1, 29), timed(1, 29, 6, 0)),
        row("마이크로소프트 실적", d(2, 2), MarketCalendarTiming::Through { last_day: ContractDate(d(2, 5)) }),
        row("애플 실적", d(1, 29), timed(1, 29, 6, 0)),
    ]);
    let events = h.events(MarketCalendarFeedId::EarningsUs);
    let apple = events.iter().find(|event| event.name == "애플 실적").unwrap();
    assert_eq!((apple.expected, apple.market_cap_million_won, apple.source.as_str(), apple.region), (false, Some(4_200_000_000), "야후 파이낸스", MarketCalendarRegion::Us));
    assert!(events.iter().filter(|event| event.name != "애플 실적").all(|event| event.expected));
}

#[tokio::test]
async fn a_failing_source_keeps_its_earnings_while_the_others_move_on() {
    const BAD_GATEWAY: (StatusCode, &str) = (StatusCode::BAD_GATEWAY, "");
    const LIMITED: (StatusCode, &str) = (StatusCode::TOO_MANY_REQUESTS, "");
    const EXPIRED: (StatusCode, &str) = (StatusCode::UNAUTHORIZED, "");
    const BROKEN: (StatusCode, &str) = (StatusCode::OK, "{broken");
    let dart_failures = [LIMITED, BAD_GATEWAY, EXPIRED, BROKEN, (StatusCode::OK, r#"{"status":"010"}"#), (StatusCode::OK, r#"{"status":"020"}"#)];
    let yahoo_failures = [LIMITED, BAD_GATEWAY, EXPIRED, BROKEN, (StatusCode::OK, r#"{"quoteResponse":{"result":[]}}"#)];
    for (dart_failure, yahoo_failure) in dart_failures.map(|failure| (Some(failure), None)).into_iter().chain(yahoo_failures.map(|failure| (None, Some(failure)))) {
        let h = Harness::start().await;
        h.file("가나전자", KOSPI_PREVIEW, "20270105800001", "유", &preview("2027-01-28"));
        h.world().quotes = one_quote("AAPL", 29);
        h.calendar().refresh(now()).await.unwrap();
        let (korea, us) = (h.events(MarketCalendarFeedId::EarningsKorea), h.events(MarketCalendarFeedId::EarningsUs));
        assert_eq!((korea.len(), us.len()), (1, 1));

        h.file("다라소프트", KOSDAQ_PREVIEW, "20270106900001", "코", &preview("2027-02-04"));
        {
            let mut world = h.world();
            world.quotes = one_quote("MSFT", 30);
            world.ecb_day = "18/02/2027";
            world.dart_failure = dart_failure;
            world.yahoo_failure = yahoo_failure;
        }
        let later = now().plus_secs(25 * 3600);

        assert_eq!(h.calendar().refresh(later).await.unwrap(), Round::SomeFailed);

        assert_eq!(h.events(MarketCalendarFeedId::Ecb)[0].day.0, d(2, 18));
        if dart_failure.is_some() {
            assert_eq!(h.events(MarketCalendarFeedId::EarningsKorea), korea, "{dart_failure:?}");
            assert_eq!(h.events(MarketCalendarFeedId::EarningsUs)[0].name, "마이크로소프트 실적");
        } else {
            assert_eq!(h.events(MarketCalendarFeedId::EarningsUs), us, "{yahoo_failure:?}");
            assert_eq!(h.events(MarketCalendarFeedId::EarningsKorea).len(), 2);
        }
    }
}

#[tokio::test]
async fn market_caps_come_from_shared_data_when_it_is_there() {
    let h = Harness::start().await;
    h.file("가나전자", KOSPI_PREVIEW, "20270105800001", "유", &preview("2027-01-28"));
    h.calendar().refresh(now()).await.unwrap();
    assert_eq!(h.events(MarketCalendarFeedId::EarningsKorea)[0].market_cap_million_won, None);

    let header = |kind| Header::new(kind, now().kst_date(), now().unix(), now().unix(), Vec::new());
    let code = stock_code("가나전자");
    let listed = ListedRow { code: code.clone(), name: "가나전자".to_owned(), market_code: "0".to_owned(), company_class_name: String::new(), nxt_enable: "N".to_owned(), reg_day: String::new(), audit_info: String::new(), state: String::new(), list_count: "200000000".to_owned() };
    write_snapshot(&h.shared(), header(DataKind::Symbols), SymbolsBody { rows: vec![listed] }).unwrap();
    let price = SnapshotRow { code, day: now().kst_date().yyyymmdd(), current_won: 0, base_won: 70_000, open_won: 0, high_won: 0, low_won: 0, volume: 0, traded_million_won: 0, traded_at: None };
    write_snapshot(&h.shared(), header(DataKind::SnapshotKrx), SnapshotBody { closing: false, requested: 1, missing: 0, stocks: vec![price], indices: Vec::new() }).unwrap();
    h.calendar().refresh(now().plus_secs(3600)).await.unwrap();

    let event = &h.events(MarketCalendarFeedId::EarningsKorea)[0];
    assert_eq!((event.market_cap_million_won, event.importance), (Some(14_000_000), MarketCalendarImportance::Normal));
}
