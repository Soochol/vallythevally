use crate::support;

use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;

use axum::{Router, body::Body, http::Request};
use domain::{KstDate, Market, Symbol, SymbolInfo, SymbolKind};
use http_body_util::BodyExt;
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::app::{ApplicationInputs, application};
use server::config::Secret;
use server::http::router;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use server::shared_data::{
    Broker, CollectorPaths, DataKind, Header, SnapshotBody, SnapshotRow, SourceKey, data_path, write_snapshot_at,
};
use server::symbols::{Directory, SymbolDirectory};
use support::ScriptedTransport;
use tower::ServiceExt;

const DAY: &str = "20261124";

fn today() -> KstDate {
    KstDate::parse_yyyymmdd(DAY).unwrap()
}

fn at_sec(hour: u32, minute: u32, second: u32) -> i64 {
    kst(today(), hour, minute, second).unix()
}

struct Harness {
    app: Router,
    state: Arc<server::http::AppState>,
    shared: PathBuf,
    _tmp: tempfile::TempDir,
}

impl Harness {
    async fn start(enable_shared: bool, stock_names: &[(&str, &str)]) -> Harness {
        let clock = Clock::fake(kst(today(), 10, 30, 0));
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(ScriptedTransport::new().transport(), auth, clock.clone());
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
        let symbols = Arc::new(SymbolDirectory::default());
        let infos: Vec<SymbolInfo> = stock_names
            .iter()
            .map(|(code, name)| SymbolInfo {
                symbol: Symbol::parse(code).unwrap(),
                name: (*name).to_owned(),
                kind: SymbolKind::Common,
                market: Market::Kospi,
                nxt_enabled: true,
            })
            .collect();
        symbols.replace(Directory::build(infos));
        let state = application(ApplicationInputs {
            rest,
            clock,
            symbols,
            db,
            screener_store: store,
            stream: (stream, events),
            static_dir: tmp.path().join("static"),
            screener_update_on_connect: false,
        });
        let shared = tmp.path().join("shared");
        std::fs::create_dir_all(&shared).unwrap();
        if enable_shared {
            state.collector_paths.configure(CollectorPaths::shared_only(shared.clone()));
            state.shared_data.enable(shared.clone());
        }
        let app = router(state.clone());
        Harness { app, state, shared, _tmp: tmp }
    }

    fn events_file(&self) -> PathBuf {
        self.shared.join("move-reasons").join(format!("{DAY}.jsonl"))
    }

    fn write_events(&self, lines: &[Value]) {
        let path = self.events_file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let body = if lines.is_empty() {
            String::new()
        } else {
            format!("{}\n", lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n"))
        };
        std::fs::write(path, body).unwrap();
    }

    fn append_event(&self, line: &Value) {
        let mut file = std::fs::OpenOptions::new().append(true).open(self.events_file()).unwrap();
        writeln!(file, "{line}").unwrap();
    }

    async fn write_snapshot(&self, kind: DataKind, as_of: i64, rows: Vec<SnapshotRow>) {
        let header = Header::new(kind, today(), as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
        let body = SnapshotBody { closing: false, requested: u32::try_from(rows.len()).unwrap(), missing: 0, stocks: rows, indices: Vec::new() };
        write_snapshot_at(data_path(&self.shared, kind, DAY, "json"), header, body).unwrap();
        self.state.shared_data.poll_once(&self.shared).await;
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
}

fn news_opened(at: i64, (code, name): (&str, &str), direction: &str, change_pct: f64, reason: &str, press: &str, article_time: &str) -> Value {
    json!({
        "event": "reason_opened",
        "at": at,
        "code": code,
        "name": name,
        "direction": direction,
        "kind": "news",
        "change_pct": change_pct,
        "traded_million_won": 2500,
        "detail": {
            "detail_type": "news",
            "reason": reason,
            "press": press,
            "article_time": article_time,
            "article_id": format!("id-{code}-{at}"),
            "article_title": format!("[특징주] {name}, {reason}"),
            "source_kind": "featured_article",
        },
    })
}

fn theme_opened(at: i64, (code, name): (&str, &str), direction: &str, source: &str, theme_name: &str, same_dir_count: usize, change_pct: f64) -> Value {
    let kind = if source == "recommended" { "recommended_theme" } else { "kiwoom_theme" };
    json!({
        "event": "reason_opened",
        "at": at,
        "code": code,
        "name": name,
        "direction": direction,
        "kind": kind,
        "change_pct": change_pct,
        "traded_million_won": 1800,
        "detail": {
            "detail_type": "theme",
            "source": source,
            "theme_name": theme_name,
            "peer_count": same_dir_count + 2,
            "same_dir_count": same_dir_count,
            "avg_change_pct": change_pct,
            "peers": [{"code": "000660", "name": "SK하이닉스", "change_pct": change_pct}],
        },
    })
}

fn reason_closed(at: i64, code: &str, direction: &str, kind: &str, cause: &str) -> Value {
    json!({
        "event": "reason_closed",
        "at": at,
        "code": code,
        "direction": direction,
        "kind": kind,
        "cause": cause,
    })
}

fn move_observed(at: i64, code: &str, name: &str, direction: &str, change_pct: f64) -> Value {
    json!({
        "event": "move_observed",
        "at": at,
        "code": code,
        "name": name,
        "direction": direction,
        "change_pct": change_pct,
        "traded_million_won": 3000,
    })
}

fn snapshot_row(code: &str, current_won: u64, base_won: u64, traded_at: Option<i64>) -> SnapshotRow {
    SnapshotRow {
        code: code.to_owned(),
        day: DAY.to_owned(),
        current_won,
        base_won,
        open_won: base_won,
        high_won: current_won.max(base_won),
        low_won: current_won.min(base_won),
        volume: 10_000,
        traded_million_won: 500,
        traded_at,
    }
}

#[tokio::test]
async fn list_endpoint_returns_open_items_sorted_deduplicated_truncated_and_with_primary_priority() {
    let h = Harness::start(true, &[("005930", "삼성전자"), ("035420", "NAVER")]).await;
    let t1 = at_sec(9, 10, 0);
    let t2 = at_sec(9, 12, 0);
    let t3 = at_sec(9, 15, 0);
    let t4 = at_sec(9, 20, 0);
    let t5 = at_sec(9, 25, 0);

    h.write_events(&[
        theme_opened(t1, ("005930", "삼성전자"), "up", "recommended", "반도체", 10, 5.0),
        news_opened(t2, ("005930", "삼성전자"), "up", 5.5, "HBM 공급 계약", "이데일리", "09:11:00"),
        move_observed(t4, "005930", "삼성전자", "up", 6.2),
        theme_opened(t2, ("000660", "SK하이닉스"), "up", "kiwoom", "AI 반도체", 8, 9.4),
        news_opened(t3, ("035420", ""), "up", 4.0, "클라우드 수주", "연합뉴스", "09:14:00"),
        news_opened(t1, ("051910", "LG화학"), "up", 7.1, "배터리 신공장", "매경", "09:09:00"),
        theme_opened(t2, ("005380", "현대차"), "up", "recommended", "자동차", 6, 3.8),
        news_opened(t3, ("000270", "기아"), "up", 2.5, "수출 호조", "한경", "09:13:00"),
        news_opened(t1, ("035720", "카카오"), "down", -4.2, "실적 부진", "연합뉴스", "09:08:00"),
        theme_opened(t2, ("068270", "셀트리온"), "down", "recommended", "바이오", 9, -7.5),
        news_opened(t1, ("028260", "삼성물산"), "up", 11.0, "임시 호재", "이데일리", "09:05:00"),
        reason_closed(t5, "028260", "up", "news", "below_threshold"),
    ]);

    let (status, up) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!(status, 200, "{up}");
    assert_eq!(up["direction"], "up");
    let up_items = up["items"].as_array().unwrap();
    assert_eq!(up_items.len(), 5, "{up}");
    let up_codes: Vec<&str> = up_items.iter().map(|item| item["symbol"].as_str().unwrap()).collect();
    assert_eq!(up_codes, vec!["000660", "051910", "005930", "035420", "005380"]);

    assert_eq!(
        up_items[0],
        json!({
            "symbol": "000660",
            "name": "SK하이닉스",
            "direction": "up",
            "changePct": 9.4,
            "changePctAt": t2,
            "since": t2,
            "tradedMillionWon": 1800,
            "primary": {"kind": "theme", "source": "kiwoom", "themeName": "AI 반도체", "sameDirectionCount": 8},
        })
    );
    assert_eq!(
        up_items[2],
        json!({
            "symbol": "005930",
            "name": "삼성전자",
            "direction": "up",
            "changePct": 6.2,
            "changePctAt": t4,
            "since": t1,
            "tradedMillionWon": 3000,
            "primary": {"kind": "news", "reason": "HBM 공급 계약", "press": "이데일리", "articleTime": "09:11:00", "articleTitle": "[특징주] 삼성전자, HBM 공급 계약"},
        })
    );
    assert_eq!(up_items[3]["name"], "NAVER");

    let (status, down) = h.get("/api/move-reasons?direction=down&limit=5").await;
    assert_eq!(status, 200, "{down}");
    assert_eq!(down["direction"], "down");
    let down_items = down["items"].as_array().unwrap();
    assert_eq!(down_items.len(), 2, "{down}");
    let down_codes: Vec<&str> = down_items.iter().map(|item| item["symbol"].as_str().unwrap()).collect();
    assert_eq!(down_codes, vec!["068270", "035720"]);
    assert_eq!(
        down_items[0]["primary"],
        json!({"kind": "theme", "source": "recommended", "themeName": "바이오", "sameDirectionCount": 9})
    );
    assert_eq!(
        down_items[1]["primary"],
        json!({"kind": "news", "reason": "실적 부진", "press": "연합뉴스", "articleTime": "09:08:00", "articleTitle": "[특징주] 카카오, 실적 부진"})
    );
}

#[tokio::test]
async fn shared_snapshot_overrides_newer_quotes_falls_back_to_krx_and_drops_flipped_stocks() {
    let h = Harness::start(true, &[]).await;
    let t_open = at_sec(9, 10, 0);
    let t_stale_combined = at_sec(9, 5, 0);
    let t_snap_as_of = at_sec(9, 30, 0);
    let t_trade_combined = at_sec(9, 29, 50);
    let t_trade_krx = at_sec(9, 29, 40);

    h.write_events(&[
        news_opened(t_open, ("005930", "삼성전자"), "up", 4.0, "실적 상향", "이데일리", "09:09:00"),
        news_opened(t_open, ("000660", "SK하이닉스"), "up", 3.5, "수주 확대", "연합뉴스", "09:09:00"),
        news_opened(t_open, ("035720", "카카오"), "up", 5.0, "장초반 급등", "한경", "09:08:00"),
    ]);

    h.write_snapshot(
        DataKind::SnapshotCombined,
        t_stale_combined,
        vec![snapshot_row("000660", 102_000, 100_000, Some(t_stale_combined))],
    )
    .await;
    h.write_snapshot(
        DataKind::SnapshotKrx,
        t_snap_as_of,
        vec![snapshot_row("000660", 108_000, 100_000, Some(t_trade_krx))],
    )
    .await;

    let (status, fresher_krx) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!(status, 200, "{fresher_krx}");
    let krx_items = fresher_krx["items"].as_array().unwrap();
    assert_eq!(krx_items[0]["symbol"], "000660");
    assert!((krx_items[0]["changePct"].as_f64().unwrap() - 8.0).abs() < 1e-9);
    assert_eq!(krx_items[0]["changePctAt"], t_trade_krx);

    h.write_snapshot(
        DataKind::SnapshotCombined,
        t_snap_as_of,
        vec![
            snapshot_row("005930", 110_000, 100_000, Some(t_trade_combined)),
            snapshot_row("035720", 98_000, 100_000, Some(t_trade_combined)),
        ],
    )
    .await;

    let (status, body) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!(status, 200, "{body}");
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{body}");
    assert_eq!(items[0]["symbol"], "005930");
    assert!((items[0]["changePct"].as_f64().unwrap() - 10.0).abs() < 1e-9);
    assert_eq!(items[0]["changePctAt"], t_trade_combined);
    assert_eq!(items[1]["symbol"], "000660");
    assert!((items[1]["changePct"].as_f64().unwrap() - 8.0).abs() < 1e-9);
    assert_eq!(items[1]["changePctAt"], t_trade_krx);
}

#[tokio::test]
async fn direction_reversal_and_closing_remove_symbol_from_old_direction() {
    let h = Harness::start(true, &[]).await;
    let t1 = at_sec(9, 10, 0);
    let t2 = at_sec(9, 20, 0);
    let t3 = at_sec(9, 25, 0);

    h.write_events(&[
        news_opened(t1, ("005930", "삼성전자"), "up", 4.5, "오전 강세", "이데일리", "09:09:00"),
        theme_opened(t1, ("005930", "삼성전자"), "up", "recommended", "반도체", 5, 4.5),
        news_opened(t2, ("005930", "삼성전자"), "down", -3.8, "차익 매물", "연합뉴스", "09:19:00"),
        news_opened(t1, ("000660", "SK하이닉스"), "up", 3.2, "단기 급등", "한경", "09:08:00"),
        reason_closed(t3, "000660", "up", "news", "direction_changed"),
    ]);

    let (up_status, up_body) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!((up_status, up_body["items"].clone()), (200, json!([])));

    let (down_status, down_body) = h.get("/api/move-reasons?direction=down&limit=5").await;
    assert_eq!(down_status, 200, "{down_body}");
    let down_items = down_body["items"].as_array().unwrap();
    assert_eq!(down_items.len(), 1, "{down_body}");
    assert_eq!(down_items[0]["symbol"], "005930");
    assert_eq!(down_items[0]["direction"], "down");
    assert_eq!(down_items[0]["since"], t2);
    assert_eq!(down_items[0]["primary"]["reason"], "차익 매물");
}

#[tokio::test]
async fn missing_empty_and_unconfigured_shared_dir_return_empty_items_and_bad_queries_return_400() {
    let no_shared = Harness::start(false, &[]).await;
    let (status, body) = no_shared.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!((status, body), (200, json!({"direction": "up", "items": []})));

    let h = Harness::start(true, &[]).await;
    let (status, missing) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!((status, missing), (200, json!({"direction": "up", "items": []})));

    h.write_events(&[]);
    let (status, empty) = h.get("/api/move-reasons?direction=down").await;
    assert_eq!((status, empty), (200, json!({"direction": "down", "items": []})));

    for bad_path in [
        "/api/move-reasons",
        "/api/move-reasons?direction=",
        "/api/move-reasons?direction=flat",
        "/api/move-reasons?direction=UP",
        "/api/move-reasons?direction=up&limit=0",
        "/api/move-reasons?direction=up&limit=-1",
        "/api/move-reasons?direction=up&limit=abc",
        "/api/move-reasons?direction=up&limit=301",
        "/api/move-reasons?direction=up&kind=theme",
    ] {
        let (status, err) = h.get(bad_path).await;
        assert_eq!(status, 400, "{bad_path}: {err}");
        assert_eq!(err["error"]["code"], "bad_request", "{bad_path}: {err}");
    }
}

#[tokio::test]
async fn file_stamp_cache_shares_replayed_day_between_list_and_symbol_endpoints_and_reloads_on_append() {
    let h = Harness::start(true, &[]).await;
    let t1 = at_sec(9, 10, 0);
    let t2 = at_sec(9, 20, 0);
    h.write_events(&[news_opened(t1, ("005930", "삼성전자"), "up", 5.2, "HBM 공급 계약", "이데일리", "09:09:00")]);
    assert_eq!(h.state.move_reasons.read_count(), 0);

    let (s1, first_list) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!(s1, 200, "{first_list}");
    assert_eq!(first_list["items"].as_array().unwrap().len(), 1);
    assert_eq!(h.state.move_reasons.read_count(), 1);

    let (s2, second_list) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!(s2, 200, "{second_list}");
    assert_eq!(second_list, first_list);
    assert_eq!(h.state.move_reasons.read_count(), 1);

    let (s3, detail) = h.get("/api/symbols/005930/move-reason").await;
    assert_eq!(s3, 200, "{detail}");
    assert_eq!(detail["direction"], "up");
    assert_eq!(detail["items"].as_array().unwrap().len(), 1);
    assert_eq!(h.state.move_reasons.read_count(), 1);

    h.append_event(&news_opened(t2, ("000660", "SK하이닉스"), "up", 7.8, "AI 서버 수요", "연합뉴스", "09:19:00"));
    let (s4, after_append) = h.get("/api/move-reasons?direction=up&limit=5").await;
    assert_eq!(s4, 200, "{after_append}");
    assert_eq!(h.state.move_reasons.read_count(), 2);
    let codes: Vec<&str> = after_append["items"].as_array().unwrap().iter().map(|item| item["symbol"].as_str().unwrap()).collect();
    assert_eq!(codes, vec!["000660", "005930"]);
}

#[tokio::test]
async fn news_reason_carries_article_date_and_theme_name_when_recorded() {
    let h = Harness::start(true, &[("005930", "삼성전자")]).await;
    let mut dated = news_opened(at_sec(9, 10, 0), ("005930", "삼성전자"), "up", 5.0, "수주 기대", "인포스탁", "17:20:00");
    dated["detail"]["article_id"] = json!("20261120:0003:11:02");
    dated["detail"]["theme_name"] = json!("조선");
    h.write_events(&[dated]);

    let (_, list) = h.get("/api/move-reasons?direction=up").await;
    let (_, one) = h.get("/api/symbols/005930/move-reason").await;
    for news in [&list["items"][0]["primary"], &one["items"][0]["detail"]] {
        assert_eq!(news["articleDate"], "2026-11-20", "{news}");
        assert_eq!(news["themeName"], "조선", "{news}");
    }
}

#[tokio::test]
async fn news_only_list_leaves_out_theme_reasons_marks_disclosures_and_replaces_cut_off_phrases() {
    let h = Harness::start(true, &[]).await;
    let mut disclosure = news_opened(at_sec(9, 12, 0), ("000660", "SK하이닉스"), "up", 6.0, "단일판매ㆍ공급계약체결", "코스피공시", "09:11:00");
    disclosure["detail"]["source_kind"] = json!("exchange_disclosure");
    let mut cut_off = news_opened(at_sec(9, 13, 0), ("035420", "NAVER"), "up", 5.0, "8거래일만", "연합뉴스", "09:12:00");
    cut_off["detail"]["article_title"] = json!("NAVER, 8거래일만에 상승");
    let mut bare = news_opened(at_sec(9, 14, 0), ("035720", "카카오"), "up", 4.0, "상장", "이투데이", "09:13:00");
    bare["detail"]["article_title"] = json!("카카오, 상장 사흘째 상승세");
    h.write_events(&[theme_opened(at_sec(9, 10, 0), ("005930", "삼성전자"), "up", "recommended", "반도체", 10, 9.0), disclosure, cut_off, bare]);

    let (status, body) = h.get("/api/move-reasons?direction=up&kind=news&limit=300").await;
    assert_eq!(status, 200, "{body}");
    let primaries: Vec<&Value> = body["items"].as_array().unwrap().iter().map(|item| &item["primary"]).collect();
    assert_eq!(
        primaries,
        [
            &json!({"kind": "news", "reason": "단일판매ㆍ공급계약체결", "press": "코스피공시", "articleTime": "09:11:00", "disclosure": true}),
            &json!({"kind": "news", "reason": "NAVER, 8거래일만에 상승", "press": "연합뉴스", "articleTime": "09:12:00", "articleTitle": "NAVER, 8거래일만에 상승"}),
            &json!({"kind": "news", "reason": "카카오, 상장 사흘째 상승세", "press": "이투데이", "articleTime": "09:13:00", "articleTitle": "카카오, 상장 사흘째 상승세"}),
        ]
    );
}

#[tokio::test]
async fn the_latest_day_list_keeps_the_last_trading_day_before_the_next_one_opens() {
    let h = Harness::start(true, &[]).await;
    h.write_events(&[news_opened(at_sec(9, 10, 0), ("005930", "삼성전자"), "up", 5.0, "수주 기대", "이데일리", "09:09:00")]);
    let count = async |path: &str| h.get(path).await.1["items"].as_array().unwrap().len();

    h.state.clock.jump(21 * 3600);
    assert_eq!(count("/api/move-reasons?direction=up&day=latest").await, 1);
    assert_eq!(count("/api/move-reasons?direction=up").await, 0, "날짜를 고르지 않으면 오늘만 본다");
    h.state.clock.jump(30 * 60);
    assert_eq!(count("/api/move-reasons?direction=up&day=latest").await, 0);
    assert_eq!(h.get("/api/move-reasons?direction=up&day=nope").await.0, 400);
}

fn stored_news(article_id: &str, reason: &str, title: &str, source_kind: &str) -> Value {
    json!({
        "detail_type": "news",
        "reason": reason,
        "press": "이데일리",
        "article_time": "09:10:00",
        "article_id": article_id,
        "article_title": title,
        "source_kind": source_kind,
    })
}

fn stored_day(date: &str, details: Vec<Value>) -> Value {
    let first_at = at_sec(9, 10, 0);
    let reasons: Vec<Value> = details.into_iter().map(|detail| json!({"first_at": first_at, "held_secs": 600, "detail": detail})).collect();
    json!({"date": date, "moves": [{"direction": "up", "peak_change_pct": 7.5, "reasons": reasons}]})
}

impl Harness {
    fn write_history(&self, code: &str, days: &[Value]) {
        let folder = self.shared.join("move-reason-history");
        std::fs::create_dir_all(&folder).unwrap();
        let text: String = days.iter().map(|day| format!("{day}\n")).collect();
        std::fs::write(folder.join(format!("{code}.jsonl")), text).unwrap();
    }
}

fn dates(body: &Value) -> Vec<String> {
    body["days"].as_array().unwrap().iter().map(|day| day["date"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn history_answers_recent_days_first_before_today_from_the_stock_file_alone() {
    let h = Harness::start(true, &[]).await;
    let mut days: Vec<Value> = std::iter::successors(Some(today().add_days(-40)), |date| Some(date.add_days(1)))
        .take(40)
        .map(|date| stored_day(&date.yyyymmdd(), vec![stored_news("a1", "HBM 공급 계약", "제목", "featured_article")]))
        .collect();
    days.push(stored_day(DAY, vec![stored_news("a2", "HBM 공급 계약", "제목", "featured_article")]));
    h.write_history("005930", &days);
    assert!(!h.shared.join("move-reasons").exists());

    let (status, body) = h.get("/api/symbols/005930/move-reasons/history").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["symbol"], "005930");
    assert_eq!(dates(&body).len(), 30);
    assert_eq!(dates(&body)[..2], ["2026-11-23", "2026-11-22"]);
    assert_eq!(
        body["days"][0],
        json!({"date": "2026-11-23", "moves": [{"direction": "up", "peakChangePct": 7.5, "reasons": [
            {"since": at_sec(9, 10, 0), "heldSecs": 600, "detail": {"kind": "news", "reason": "HBM 공급 계약", "press": "이데일리", "articleTime": "09:10:00", "title": "제목"}},
        ]}]})
    );

    let (_, older) = h.get("/api/symbols/005930/move-reasons/history?before=20261120&limit=2").await;
    assert_eq!(dates(&older), ["2026-11-19", "2026-11-18"]);
    let (_, later) = h.get("/api/symbols/005930/move-reasons/history?before=20270101&limit=1").await;
    assert_eq!(dates(&later), ["2026-11-23"]);
    let (status, all) = h.get("/api/symbols/005930/move-reasons/history?limit=100").await;
    assert_eq!((status, dates(&all).len()), (200, 40));
}

#[tokio::test]
async fn history_is_empty_without_a_record_and_bad_requests_are_refused() {
    for enable_shared in [false, true] {
        let h = Harness::start(enable_shared, &[]).await;
        let (status, body) = h.get("/api/symbols/005930/move-reasons/history").await;
        assert_eq!((status, body), (200, json!({"symbol": "005930", "days": []})));
    }
    let h = Harness::start(true, &[]).await;
    for bad_path in [
        "/api/symbols/IDX:001/move-reasons/history",
        "/api/symbols/5930/move-reasons/history",
        "/api/symbols/005930/move-reasons/history?limit=0",
        "/api/symbols/005930/move-reasons/history?limit=101",
        "/api/symbols/005930/move-reasons/history?limit=abc",
        "/api/symbols/005930/move-reasons/history?before=2026-11-20",
        "/api/symbols/005930/move-reasons/history?before=20261340",
    ] {
        let (status, err) = h.get(bad_path).await;
        assert_eq!(status, 400, "{bad_path}: {err}");
        assert_eq!(err["error"]["code"], "bad_request", "{bad_path}: {err}");
    }
}

#[tokio::test]
async fn history_answers_the_article_title_when_the_stored_phrase_is_a_fragment() {
    let h = Harness::start(true, &[]).await;
    h.write_history(
        "005930",
        &[stored_day(
            "20261123",
            vec![
                stored_news("a1", "등 희토류株", "[특징주] 희토류株 강세", "featured_article"),
                stored_news("a2", "상한가ㆍLS에코에너지", "LS에코에너지 상한가", "featured_article"),
                stored_news("a3", "HBM 공급 계약", "[특징주] 삼성전자 5% 강세", "featured_article"),
                stored_news("a4", "등 관련주", "[특징주★] 오전 특징 종목", "infostock_featured"),
            ],
        )],
    );
    let (status, body) = h.get("/api/symbols/005930/move-reasons/history").await;
    assert_eq!(status, 200, "{body}");
    let reasons: Vec<&str> = body["days"][0]["moves"][0]["reasons"].as_array().unwrap().iter().map(|item| item["detail"]["reason"].as_str().unwrap()).collect();
    assert_eq!(reasons, ["[특징주] 희토류株 강세", "LS에코에너지 상한가", "HBM 공급 계약", "등 관련주"]);
}

fn theme_overview_news() -> Value {
    let long = "▷원전 본계약 기대감 등에 원자력발전 테마 상승. ".repeat(40);
    let mut detail = stored_news("20261105:1:04:01", &long, "증시요약(3) - 특징 테마", "infostock_theme");
    detail["theme_name"] = json!("테마시황");
    detail
}

fn theme_overview_opened(at: i64, stock: (&str, &str)) -> Value {
    let mut line = news_opened(at, stock, "up", 5.0, "", "인포스탁", "17:07:20");
    line["detail"] = theme_overview_news();
    line
}

#[tokio::test]
async fn a_stored_theme_overview_phrase_is_left_out_of_todays_answers() {
    let harness = Harness::start(true, &[]).await;
    harness.write_events(&[
        theme_overview_opened(at_sec(9, 30, 0), ("005930", "삼성전자")),
        theme_overview_opened(at_sec(9, 30, 0), ("000660", "SK하이닉스")),
        theme_opened(at_sec(9, 31, 0), ("000660", "SK하이닉스"), "up", "kiwoom", "원전", 4, 5.0),
    ]);

    let (status, only_overview) = harness.get("/api/symbols/005930/move-reason").await;
    assert_eq!(status, 200);
    assert_eq!(only_overview["items"], json!([]));

    let (_, with_theme) = harness.get("/api/symbols/000660/move-reason").await;
    assert_eq!(with_theme["items"].as_array().unwrap().len(), 1);
    assert_eq!(with_theme["items"][0]["detail"]["themeName"], "원전");

    let (_, list) = harness.get("/api/move-reasons?direction=up").await;
    let symbols: Vec<&str> = list["items"].as_array().unwrap().iter().map(|item| item["symbol"].as_str().unwrap()).collect();
    assert_eq!(symbols, vec!["000660"]);
    assert_eq!(list["items"][0]["primary"]["themeName"], "원전");
}

#[tokio::test]
async fn a_stored_theme_overview_phrase_is_left_out_of_the_history_answer() {
    let harness = Harness::start(true, &[]).await;
    let ordinary = stored_news("20261103:1:1:1", "HBM 공급 계약", "[특징주] 삼성전자, HBM 공급 계약", "featured_article");
    harness.write_history(
        "005930",
        &[
            stored_day("20261103", vec![ordinary.clone()]),
            stored_day("20261104", vec![theme_overview_news(), ordinary]),
            stored_day("20261105", vec![theme_overview_news()]),
        ],
    );

    let (status, body) = harness.get("/api/symbols/005930/move-reasons/history?limit=2").await;

    assert_eq!(status, 200);
    assert_eq!(dates(&body), vec!["2026-11-04", "2026-11-03"]);
    let reasons = body["days"][0]["moves"][0]["reasons"].as_array().unwrap();
    assert_eq!(reasons.len(), 1);
    assert_eq!(reasons[0]["detail"]["reason"], "HBM 공급 계약");
}
