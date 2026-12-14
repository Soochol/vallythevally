//! 키움이 실패할 때 서버가 무엇을 기록하고 무엇을 멈추는가. 가짜 키움만 쓴다.

use crate::common;

use std::time::Duration;

use common::{ScriptedTransport, Server};
use serde_json::{Value, json};

fn static_dir(root: &std::path::Path) -> std::path::PathBuf {
    let dir = root.join("dist");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html><title>vally</title>").unwrap();
    dir
}

fn spawn_copy(fake: &ScriptedTransport, root: &std::path::Path, more: &[(&str, &str)]) -> Server {
    let mut env: Vec<(&str, &std::ffi::OsStr)> = vec![("VALLY_SCREENER_MODE", std::ffi::OsStr::new("copy"))];
    env.extend(more.iter().map(|(key, value)| (*key, std::ffi::OsStr::new(*value))));
    Server::spawn_with(fake, &root.join("run/server.lock"), &static_dir(root), &env)
}

async fn get(client: &reqwest::Client, base: &str, path: &str) -> (u16, Value) {
    let resp = client.get(format!("{base}{path}")).send().await.unwrap();
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap();
    (status, serde_json::from_str(&text).unwrap_or(Value::String(text)))
}

#[tokio::test]
async fn quote_failure_is_logged_as_a_quote_request() {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10095", 503, json!({"return_code": 1, "return_msg": "점검"}));
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();

    let (status, body) = get(&client, &base, "/api/quotes?symbols=005930").await;
    assert_eq!((status, body["error"]["code"].as_str()), (503, Some("kiwoom_unavailable")), "{body}");
    tokio::time::sleep(Duration::from_millis(100)).await;
    let logs = server.stop().await;
    let lines: Vec<&str> = logs.lines().filter(|l| l.contains("요청에 답하지 못했습니다")).collect();
    assert_eq!(lines.len(), 1, "{logs}");
    assert!(lines[0].contains("현재가 요청에 답하지 못했습니다"), "{}", lines[0]);
}

async fn the_symbol_list_is_not_fetched_again_after(reply: Value) {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10099", 200, reply.clone());
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();

    server.wait_until("종목 목록 경로 멈춤", || matches!(server.link_state(), server::kiwoom::link::LinkState::Failed(_))).await;
    server.clock().jump(12);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let (status, body) = get(&client, &base, "/api/symbols?q=005930").await;
    assert_eq!(body["error"]["reason"].as_str(), Some("not_connected"), "{reply}: 종목 목록이 멈추면 연결은 실패로 끝난다: {status} {body}");
    assert!(matches!(server.link_state(), server::kiwoom::link::LinkState::Failed(f) if f.problem == server::kiwoom::link::Problem::PathStopped), "{reply}: {:?}", server.link_state());
    let list_requests = fake.api_ids().iter().filter(|id| *id == "ka10099").count();
    assert_eq!(list_requests, 1, "{reply}: 브라우저 요청도 바깥 타이머도 같은 경로로 다시 보내지 않는다");
    let logs = server.stop().await;
    assert!(!logs.contains("10초 뒤 다시 받습니다"), "{logs}");
    assert!(logs.contains("다시 받지 않습니다"), "{logs}");
}

#[tokio::test]
async fn an_unsupported_failure_stops_the_symbol_list_path() {
    the_symbol_list_is_not_fetched_again_after(json!({"return_code": 2, "return_msg": "[8104:모의투자 미지원]"})).await;
}

#[tokio::test]
async fn an_unknown_failure_on_symbol_list_waits_for_the_path_gate() {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10099", 200, json!({"return_code": 1, "return_msg": "알 수 없음"}));
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    server.addr().await;
    server.wait_until("알 수 없는 실패 대기 기록", || server.logs().contains("그 시각에 다시 받습니다")).await;
    server.clock().jump(12);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let logs = server.stop().await;
    let list_requests = fake.api_ids().iter().filter(|id| *id == "ka10099").count();
    assert_eq!(list_requests, 1, "알 수 없는 실패는 즉시 재시도하지 않고 30초 경로 관문을 기다린다\n{logs}");
    assert!(logs.contains("그 시각에 다시 받습니다"), "{logs}");
}

#[tokio::test]
async fn a_missing_envelope_is_not_an_empty_symbol_list_and_waits_for_the_long_path_gate() {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10099", 200, json!({}));
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    let base = format!("http://{}", server.addr().await);
    server.wait_until("빈 봉투 실패 대기 기록", || server.logs().contains("그 시각에 다시 받습니다")).await;
    server.clock().jump(12);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let (status, body) = get(&common::http_client(), &base, "/api/symbols?q=005930").await;
    assert_eq!(body["error"]["reason"].as_str(), Some("symbol_list_loading"), "빈 봉투는 빈 목록이 아니다: {status} {body}");
    let logs = server.stop().await;
    let list_requests = fake.api_ids().iter().filter(|id| *id == "ka10099").count();
    assert_eq!(list_requests, 1, "형식 오류는 즉시 재시도하지 않고 30분 경로 관문을 기다린다\n{logs}");
    assert!(logs.contains("그 시각에 다시 받습니다"), "{logs}");
}

async fn logs_after_failures(api_id: &str, reply: Value, browser_path: &str) -> String {
    let fake = ScriptedTransport::new();
    fake.respond_with(api_id, 200, reply);
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    let base = format!("http://{}", server.addr().await);
    let (status, body) = get(&common::http_client(), &base, browser_path).await;
    assert!(status >= 400, "{status} {body}");
    let body = body.to_string();
    tokio::time::sleep(Duration::from_millis(30)).await;
    server.stop().await + &body
}

#[tokio::test]
async fn kiwoom_failure_messages_and_bodies_never_reach_logs_or_the_browser() {
    use common::{APP_KEY, APP_SECRET, TOKEN};
    let echo = format!("appkey={APP_KEY} secretkey={APP_SECRET} token={TOKEN}");
    let cases = [
        ("ka10099", json!({"return_code": 1, "return_msg": format!("[8999:{echo}]")}), "/api/symbols?q=005930"),
        ("ka10099", json!({"return_code": 0, "return_msg": "정상", "list": echo}), "/api/symbols?q=005930"),
        ("ka10095", json!({"return_code": 2, "return_msg": format!("입력 값 오류입니다[1511:{echo}]")}), "/api/quotes?symbols=005930"),
        ("ka10095", json!({"return_code": 9, "return_msg": echo}), "/api/quotes?symbols=005930"),
    ];
    let results = futures::future::join_all(cases.into_iter().map(|(api_id, reply, path)| async move {
        let seen = logs_after_failures(api_id, reply.clone(), path).await;
        (api_id, reply, seen)
    }))
    .await;
    for (api_id, reply, seen) in results {
        for marker in [APP_KEY, APP_SECRET, TOKEN] {
            assert!(!seen.contains(marker), "{api_id} {reply}: {marker}가 로그나 브라우저 응답에 남았습니다\n{seen}");
        }
    }
}

#[tokio::test]
async fn a_request_already_waiting_for_the_symbol_list_ends_when_the_list_path_stops() {
    let fake = ScriptedTransport::new();
    let held = fake.hold("목록 멈춤 대기", |call| call.api_id == "ka10099");
    fake.respond_with("ka10099", 200, json!({"return_code": 2, "return_msg": "[8104:모의투자 미지원]"}));
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[("VALLY_SYMBOL_READY_WAIT_MILLIS", "5000")]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();

    held.arrived().await;
    let started = std::time::Instant::now();
    let waiting_task = tokio::spawn({
        let client = client.clone();
        let base = base.clone();
        async move { get(&client, &base, "/api/symbols/005930").await }
    });
    tokio::time::sleep(Duration::from_millis(30)).await;
    held.release();
    let waiting = waiting_task.await.unwrap();
    let waited = started.elapsed();
    let after = get(&client, &base, "/api/symbols/005930").await;
    server.stop().await;
    assert!(waited < Duration::from_secs(2), "목록 대기 시간을 다 채우지 않는다: {waited:?}");
    assert_ne!(waiting.1["error"]["reason"], json!("symbol_list_loading"), "먼저 기다리던 요청은 목록 대기 시간 초과가 아니라 경로가 멈춘 원인으로 끝난다: {waiting:?}");
    assert_eq!(after.1["error"]["reason"], json!("not_connected"), "목록이 멈춰 연결이 실패하면 그 뒤 조회는 연결 안 함으로 답한다: {after:?}");
    assert_eq!(fake.api_ids().iter().filter(|id| *id == "ka10099").count(), 1);
}

#[tokio::test]
async fn the_startup_list_retry_waits_for_the_shared_gate() {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10099", 500, json!({}));
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    server.addr().await;
    server.wait_until("재시도 뒤 관문 대기", || server.logs().contains("그 시각에 다시 받습니다")).await;
    server.clock().jump(12);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let logs = server.stop().await;
    let list_requests = fake.api_ids().iter().filter(|id| *id == "ka10099").count();
    assert_eq!(list_requests, 2, "화면 요청 한 번과 0.5초 뒤 한 번. 바깥 타이머도 30초 관문을 기다린다\n{logs}");
}

#[tokio::test]
async fn a_gateway_outage_on_the_startup_list_is_confirmed_once_stops_nothing_and_waits_for_the_outage_gate() {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10099", 503, json!({}));
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    server.addr().await;
    server.wait_until("상류 점검 확인 완료", || matches!(server.link_state(), server::kiwoom::link::LinkState::Failed(_))).await;
    server.clock().jump(12);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let logs = server.stop().await;
    let list_requests = fake.api_ids().iter().filter(|id| *id == "ka10099").count();
    assert_eq!(list_requests, 2, "점검 응답은 한 번만 다시 확인하고 바깥 타이머도 Outage 관문을 기다린다\n{logs}");
    assert!(!logs.contains("서버를 다시 켤"), "점검 응답으로 경로를 멈추지 않는다\n{logs}");
}

async fn browser_error(api_id: &str, status: u16, reply: Value, path: &str) -> (u16, Value) {
    let fake = ScriptedTransport::new();
    fake.respond_with(api_id, status, reply);
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    let base = format!("http://{}", server.addr().await);
    let (status, body) = get(&common::http_client(), &base, path).await;
    server.stop().await;
    (status, body["error"].clone())
}

#[tokio::test]
async fn the_browser_message_names_neither_the_broker_nor_its_reply_text() {
    let echo = "MARKER-ECHO 키움 한투 시스템 점검 장애 <html>";
    let cases = [
        (503, json!({"return_code": 1, "return_msg": echo})),
        (200, json!({"return_code": 1, "return_msg": echo})),
        (200, json!({"return_code": 20, "return_msg": format!("[2000](999999:{echo})")})),
        (200, json!({"return_code": 2, "return_msg": format!("입력 값 오류입니다[1511:{echo}]")})),
        (200, json!({"return_code": 2, "return_msg": format!("[8104:{echo}]")})),
        (500, json!({"return_msg": echo})),
    ];
    let results = futures::future::join_all(cases.into_iter().map(|(status, reply)| async move {
        let (_, e) = browser_error("ka10095", status, reply.clone(), "/api/quotes?symbols=005930").await;
        (status, reply, e)
    }))
    .await;
    for (status, reply, e) in results {
        let message = e["message"].as_str().unwrap_or_else(|| panic!("{status} {reply}: {e}"));
        assert!(!message.is_empty(), "{status} {reply}: {e}");
        for banned in ["MARKER", "키움", "한투", "점검", "장애", "<", "ka10095", "HTTP", "999999", "1511", "8104", &status.to_string()] {
            assert!(!message.contains(banned), "{status} {reply}: {banned}가 브라우저 문구에 남았습니다: {message}");
        }
    }
}

#[tokio::test]
async fn the_browser_learns_whether_and_when_it_may_ask_again() {
    let (mismatch, transient, g502, g503, g504, unknown, unsupported) = tokio::join!(
        browser_error("ka10095", 200, json!({"return_code": 7, "return_msg": "[1902:종목정보가 없습니다]"}), "/api/quotes?symbols=005930"),
        browser_error("ka10095", 500, json!({}), "/api/quotes?symbols=005930"),
        browser_error("ka10095", 502, json!({}), "/api/quotes?symbols=005930"),
        browser_error("ka10095", 503, json!({}), "/api/quotes?symbols=005930"),
        browser_error("ka10095", 504, json!({}), "/api/quotes?symbols=005930"),
        browser_error("ka10095", 200, json!({"return_code": 1, "return_msg": "알 수 없음"}), "/api/quotes?symbols=005930"),
        browser_error("ka10095", 200, json!({"return_code": 2, "return_msg": "[8104:모의투자 미지원]"}), "/api/quotes?symbols=005930"),
    );

    let (status, e) = mismatch;
    assert_eq!(status, 503, "{e}");
    assert_eq!((&e["reason"], &e["retryAt"], &e["manualActionRequired"]), (&json!("symbol_mismatch"), &Value::Null, &json!(false)), "묶음의 종목 불일치는 다시 보내지 않지만 다른 종목은 멈추지 않는다: {e}");

    let (status, e) = transient;
    assert_eq!(status, 503, "{e}");
    assert_eq!(e["reason"], json!("kiwoom_error"), "{e}");
    assert!(e["retryAt"].is_i64() && e["manualActionRequired"] == json!(false), "일시 장애는 관문이 열리는 시각을 준다: {e}");

    for (gateway, (status, e)) in [(502, g502), (503, g503), (504, g504)] {
        assert_eq!(status, 503, "{gateway}: {e}");
        assert_eq!(e["reason"], json!("upstream_maintenance"), "{gateway}: {e}");
        assert!(e["retryAt"].is_i64() && e["manualActionRequired"] == json!(false), "상류 장애는 Outage 관문이 열리는 시각을 주고 멈추지 않는다: {e}");
    }

    let (status, e) = unknown;
    assert_eq!(status, 503, "{e}");
    assert_eq!(e["reason"], json!("unknown_failure"), "{e}");
    assert!(e["retryAt"].is_i64() && e["manualActionRequired"] == json!(false), "알 수 없는 조회 실패는 경로 관문이 열리는 시각을 준다: {e}");

    let (status, e) = unsupported;
    assert_eq!(status, 500, "{e}");
    assert_eq!((&e["reason"], &e["retryAt"], &e["manualActionRequired"]), (&json!("unsupported"), &Value::Null, &json!(true)), "{e}");
    assert!(!e["message"].as_str().unwrap().contains("잠시 뒤 다시 시도하세요"), "멈춘 경로를 잠시 뒤에 풀린다고 말하지 않는다: {e}");
}

#[tokio::test]
async fn a_halted_stream_is_reported_to_the_browser() {
    use futures::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    let fake = ScriptedTransport::new();
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{}/api/ws", server.addr().await)).await.unwrap();
    ws.send(Message::Text(r#"{"type":"subscribe","sub":"c0","symbol":"005930","venue":null,"period":"D"}"#.into())).await.unwrap();
    server.events.send(server::kiwoom::stream::StreamEvent::Halted).await.unwrap();
    let halted = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(Ok(message)) = ws.next().await {
            if message.to_text().unwrap_or_default().contains(r#""realtime":"halted""#) {
                return;
            }
        }
        panic!("연결이 닫혔다");
    });
    halted.await.expect("실시간이 멈췄다고 알리지 않았다");
    let logs = server.stop().await;
    assert!(!logs.contains(common::TOKEN));
}


const SAVED_DAYS_CLOCK: &str = "20261207100000";

struct SavedDaysTemplate {
    _dir: tempfile::TempDir,
    path: std::path::PathBuf,
    dates: Vec<domain::KstDate>,
}

fn seed_saved_days(path: &std::path::Path, today: domain::KstDate, days: usize) -> Vec<domain::KstDate> {
    use server::screener::store::{DayBar, Store, Write};
    static DEFAULT_TEMPLATE: std::sync::OnceLock<SavedDaysTemplate> = std::sync::OnceLock::new();
    let default_today = server::kiwoom::wire::parse_kst_datetime(SAVED_DAYS_CLOCK).unwrap().kst_date();
    if today == default_today && days == 5 {
        let tpl = DEFAULT_TEMPLATE.get_or_init(|| {
            let dir = tempfile::tempdir().unwrap();
            let tpl_path = dir.path().join("screener.duckdb");
            let dates: Vec<domain::KstDate> = (1..=days as i64).rev().map(|back| today.add_days(-back)).collect();
            let bars = dates.iter().enumerate().map(|(i, day)| {
                let price = domain::Price::from_centi((70_000 + i as u64 * 100) * 100).unwrap();
                DayBar { day: *day, ohlcv: domain::Ohlcv::try_new(price, price, price, price, domain::Volume(1_000)).unwrap(), traded: server::kiwoom::wire::MillionWon(70) }
            }).collect();
            let store = Store::open_with_threads(&tpl_path, 1).unwrap();
            store.write(&[Write::Extend { code: domain::StockCode::parse("005930").unwrap(), bars, reached_origin: true }]).unwrap();
            drop(store);
            SavedDaysTemplate { _dir: dir, path: tpl_path, dates }
        });
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::copy(&tpl.path, path).unwrap();
        return tpl.dates.clone();
    }
    let dates: Vec<domain::KstDate> = (1..=days as i64).rev().map(|back| today.add_days(-back)).collect();
    let bars = dates.iter().enumerate().map(|(i, day)| {
        let price = domain::Price::from_centi((70_000 + i as u64 * 100) * 100).unwrap();
        DayBar { day: *day, ohlcv: domain::Ohlcv::try_new(price, price, price, price, domain::Volume(1_000)).unwrap(), traded: server::kiwoom::wire::MillionWon(70) }
    }).collect();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let store = Store::open_with_threads(path, 1).unwrap();
    store.write(&[Write::Extend { code: domain::StockCode::parse("005930").unwrap(), bars, reached_origin: true }]).unwrap();
    dates
}

fn spawn_with_saved_days(fake: &ScriptedTransport, root: &std::path::Path) -> (Server, Vec<domain::KstDate>) {
    spawn_with_saved_days_and(fake, root, &[])
}

fn spawn_with_saved_days_and(fake: &ScriptedTransport, root: &std::path::Path, more: &[(&str, &str)]) -> (Server, Vec<domain::KstDate>) {
    let clock_start = more.iter().rev().find_map(|(key, value)| (*key == "VALLY_CLOCK_START").then_some(*value)).unwrap_or(SAVED_DAYS_CLOCK);
    let today = server::kiwoom::wire::parse_kst_datetime(clock_start).unwrap().kst_date();
    let screener = root.join("data/screener.duckdb");
    let dates = seed_saved_days(&screener, today, 5);
    let mut env: Vec<(&str, &std::ffi::OsStr)> = vec![("VALLY_SCREENER_DB_PATH", screener.as_os_str())];
    if !more.iter().any(|(key, _)| *key == "VALLY_CLOCK_START") {
        env.push(("VALLY_CLOCK_START", std::ffi::OsStr::new(clock_start)));
    }
    env.extend(more.iter().map(|(key, value)| (*key, std::ffi::OsStr::new(*value))));
    let server = Server::spawn_with(fake, &root.join("run/server.lock"), &static_dir(root), &env);
    (server, dates)
}

const MAINTENANCE_PAGE: &str = "<!DOCTYPE html><html><body>서비스 점검 중입니다 MARKER-PAGE</body></html>";

#[tokio::test]
async fn a_single_bad_gateway_page_on_a_chart_request_still_answers_with_broker_bars_and_closes_nothing() {
    let fake = ScriptedTransport::new();
    fake.script_raw("ka10081", vec![(502, MAINTENANCE_PAGE)]);
    let tmp = tempfile::tempdir().unwrap();
    let (server, _) = spawn_with_saved_days(&fake, tmp.path());
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();
    let (status, page) = get(&client, &base, "/api/bars?symbol=005930&period=D&venue=combined&limit=10").await;
    let (_, health) = get(&client, &base, "/api/system/kiwoom/health").await;
    server.stop().await;
    assert_eq!(status, 200, "{page}");
    assert_ne!(page["source"], json!("saved"), "{page}");
    assert_eq!(health["gates"]["shared"], Value::Null, "{health}");
    assert_eq!(fake.api_ids().iter().filter(|id| *id == "ka10081").count(), 2);
}

#[tokio::test]
async fn a_closed_upstream_answers_chart_bars_from_saved_days_with_their_provenance() {
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10081", 503, json!({}));
    let tmp = tempfile::tempdir().unwrap();
    let (server, dates) = spawn_with_saved_days(&fake, tmp.path());
    let base = format!("http://{}", server.addr().await);
    let (status, page) = get(&common::http_client(), &base, "/api/bars?symbol=005930&period=D&venue=combined&limit=10").await;
    let logs = server.stop().await;
    assert_eq!(status, 200, "{page}\n{logs}");
    assert_eq!(page["source"], json!("saved"), "{page}");
    assert_eq!(page["venueBasis"], json!("krx"), "{page}");
    assert_eq!(page["closedThrough"], json!(dates.last().unwrap().to_string()), "{page}");
    assert_eq!(page["current"], Value::Null, "{page}");
    assert_eq!(page["bars"].as_array().unwrap().len(), dates.len(), "{page}");
    assert!(logs.contains("저장 자료로 답합니다"), "{logs}");
}

#[tokio::test]
async fn forcing_saved_bars_skips_the_broker_and_leaves_nothing_behind_once_lifted() {
    let fake = ScriptedTransport::new();
    let tmp = tempfile::tempdir().unwrap();
    let (server, dates) = spawn_with_saved_days(&fake, tmp.path());
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();
    let until = server.clock().now().unix() + 600;
    let forced: Value = client.post(format!("{base}/api/system/kiwoom/saved-only")).json(&json!({"until": until})).send().await.unwrap().json().await.unwrap();
    assert_eq!(forced["savedOnlyUntil"], json!(until), "{forced}");

    let (status, saved) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
    assert_eq!((status, &saved["source"]), (200, &json!("saved")), "{saved}");
    assert_eq!(saved["bars"].as_array().unwrap().len(), dates.len(), "{saved}");
    assert!(!fake.api_ids().iter().any(|id| id == "ka10081"), "저장 자료 강제 중에는 증권사에 일봉을 묻지 않는다");

    let lifted: Value = client.delete(format!("{base}/api/system/kiwoom/saved-only")).send().await.unwrap().json().await.unwrap();
    assert_eq!(lifted["savedOnlyUntil"], Value::Null, "{lifted}");
    let (status, live) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
    server.stop().await;
    assert_eq!(status, 200, "{live}");
    assert_ne!(live["source"], json!("saved"), "{live}");
    let saved_closes: Vec<&Value> = saved["bars"].as_array().unwrap().iter().map(|bar| &bar["c"]).collect();
    assert!(!live["bars"].as_array().unwrap().is_empty(), "{live}");
    assert!(live["bars"].as_array().unwrap().iter().all(|bar| !saved_closes.contains(&&bar["c"])), "증권사 봉 사이에 저장 봉이 남지 않는다: {live}");
    assert!(fake.api_ids().iter().any(|id| id == "ka10081"));
}

#[tokio::test]
async fn saved_only_refuses_a_past_or_far_future_time() {
    let fake = ScriptedTransport::new();
    let tmp = tempfile::tempdir().unwrap();
    let server = spawn_copy(&fake, tmp.path(), &[]);
    let base = format!("http://{}", server.addr().await);
    let now = server.clock().now().unix();
    let client = common::http_client();
    for until in [now - 1, now + 25 * 3600] {
        let response = client.post(format!("{base}/api/system/kiwoom/saved-only")).json(&json!({"until": until})).send().await.unwrap();
        assert_eq!(response.status(), 400, "{until}");
    }
    server.stop().await;
}

fn assert_saved(page: &Value, dates: &[domain::KstDate]) {
    assert_eq!(page["source"], json!("saved"), "{page}");
    assert_eq!(page["closedThrough"], json!(dates.last().unwrap().to_string()), "{page}");
    assert_eq!(page["current"], Value::Null, "{page}");
    assert_eq!(page["bars"].as_array().unwrap().len(), dates.len(), "{page}");
}

#[tokio::test]
async fn a_maintenance_page_while_connecting_answers_chart_bars_from_saved_days_until_the_broker_returns() {
    let fake = ScriptedTransport::new();
    fake.script_raw("au10001", vec![(200, MAINTENANCE_PAGE), (200, MAINTENANCE_PAGE)]);
    let tmp = tempfile::tempdir().unwrap();
    let (server, dates) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_CLOCK_START", "20261207100000")]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();
    assert!(matches!(server.link_state(), server::kiwoom::link::LinkState::Failed(ref failure) if failure.problem == server::kiwoom::link::Problem::UpstreamNotAnswering), "{:?}", server.link_state());

    let (status, page) = get(&client, &base, "/api/bars?symbol=005930&period=D&venue=combined&limit=10").await;
    assert_eq!(status, 200, "{page}\n{}", server.logs());
    assert_saved(&page, &dates);
    assert_eq!(page["venueBasis"], json!("krx"), "{page}");

    let (status, health) = get(&client, &base, "/api/system/kiwoom/health").await;
    assert_eq!(status, 200, "{health}");
    assert_eq!(health["health"]["phase"], json!("suspect"), "첫 발급 상류 장애는 의심이다: {health}");
    assert_eq!(health["health"]["nextProbeMs"], Value::Null, "{health}");

    let jump = format!("/api/bars/jump?symbol=005930&period=60m&date={}", dates.last().unwrap());
    let (status, failure) = get(&client, &base, &jump).await;
    assert_eq!(status, 503, "{failure}");
    assert_eq!(failure["error"]["reason"], json!("upstream_maintenance"), "연결하지 않은 것이 아니라 증권사가 응답하지 않는 것이다: {failure}");

    server.clock().jump(601);
    tokio::time::timeout(Duration::from_secs(10), async {
        while fake.issued() < 2 || matches!(server.link_state(), server::kiwoom::link::LinkState::Connecting(_)) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("다시 연결한 발급이 오지 않았다");
    assert_eq!(fake.issued(), 2, "Suspect에서도 발급 간격 뒤 스스로 다시 연결한다: {:?}", fake.api_ids());
    let (_, outage) = get(&client, &base, "/api/system/kiwoom/health").await;
    assert_eq!(outage["health"]["phase"], json!("outage"), "다시 연결한 발급도 상류 장애면 장애다: {outage}");
    assert!(outage["health"]["nextProbeMs"].is_i64(), "{outage}");
    let (status, still_saved) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
    assert_eq!(status, 200, "{still_saved}");
    assert_saved(&still_saved, &dates);

    server.clock().jump(601);
    server.wait_for_state(|state| *state == server::kiwoom::link::LinkState::Connected).await;
    let (status, live) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
    assert_eq!(status, 200, "{live}");
    assert_ne!(live["source"], json!("saved"), "증권사가 돌아오면 증권사 봉으로 답한다: {live}");
    assert_eq!(fake.issued(), 3, "{:?}", fake.api_ids());
    let (_, recovered) = get(&client, &base, "/api/system/kiwoom/health").await;
    assert_eq!(recovered["health"]["phase"], json!("recovering"), "{recovered}");
    let logs = server.stop().await;
    assert!(!logs.contains("MARKER-PAGE"), "점검 페이지 본문은 로그에 남지 않는다\n{logs}");
}

#[tokio::test]
async fn a_connect_that_never_started_or_was_turned_off_still_answers_not_connected() {
    let keyless_branch = async {
        let fake = ScriptedTransport::new();
        let tmp = tempfile::tempdir().unwrap();
        let (keyless, dates) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_KIWOOM_APP_KEY", "")]);
        let base = format!("http://{}", keyless.addr().await);
        let client = common::http_client();
        let (status, failure) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
        assert_eq!((status, &failure["error"]["reason"]), (503, &json!("not_connected")), "{failure}");
        keyless.stop().await;
        assert!(!dates.is_empty());
    };
    let disconnected_branch = async {
        let fake = ScriptedTransport::new();
        let tmp = tempfile::tempdir().unwrap();
        let (server, _) = spawn_with_saved_days(&fake, tmp.path());
        let base = format!("http://{}", server.addr().await);
        let client = common::http_client();
        let (status, live) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
        assert_eq!(status, 200, "{live}");
        assert_ne!(live["source"], json!("saved"), "{live}");
        server.link().disconnect_by_user();
        let (status, failure) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
        server.stop().await;
        assert_eq!((status, &failure["error"]["reason"]), (503, &json!("not_connected")), "사용자가 끈 연결은 저장 자료로 넘어가지 않는다: {failure}");
    };
    tokio::join!(keyless_branch, disconnected_branch);
}

fn failed(state: &server::kiwoom::link::LinkState) -> bool {
    matches!(state, server::kiwoom::link::LinkState::Failed(_))
}

#[tokio::test]
async fn an_acknowledged_8050_connect_that_meets_a_maintenance_page_goes_back_to_the_8050_block() {
    let fake = ScriptedTransport::new();
    fake.respond_with("au10001", 200, json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8050:지정단말기 인증에 실패했습니다]"}));
    let tmp = tempfile::tempdir().unwrap();
    let (server, dates) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_KIWOOM_CONNECT", "off"), ("VALLY_CLOCK_START", "20261207100000")]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();
    let blocked = server.connect(false).await;
    assert!(server.link().needs_acknowledgement(), "{blocked:?}");

    fake.script_raw("au10001", vec![(200, MAINTENANCE_PAGE)]);
    server.clock().jump(601);
    let acknowledged = server.connect(true).await;
    assert!(server.link().needs_acknowledgement(), "{acknowledged:?}");
    let (status, bars) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
    assert_eq!((status, &bars["error"]["reason"]), (503, &json!("not_connected")), "8050 차단으로 돌아간 연결은 저장 자료로 답하지 않는다: {bars}");
    let jump = format!("/api/bars/jump?symbol=005930&period=60m&date={}", dates.last().unwrap());
    let (_, failure) = get(&client, &base, &jump).await;
    assert_ne!(failure["error"]["reason"], json!("upstream_maintenance"), "{failure}");

    server.clock().jump(1300);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(fake.issued(), 2, "{:?}", fake.api_ids());
    assert!(server.link().needs_acknowledgement());
    server.stop().await;
}

#[tokio::test]
async fn a_user_disconnect_or_key_replacement_during_the_reconnect_wait_stops_the_reconnect() {
    let run = |replace_key: bool| async move {
        let fake = ScriptedTransport::new();
        fake.script_raw("au10001", vec![(200, MAINTENANCE_PAGE)]);
        let tmp = tempfile::tempdir().unwrap();
        let (server, _) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_CLOCK_START", "20261207100000")]);
        server.addr().await;
        let link = server.link();
        server.wait_until("첫 연결 실패", || failed(&link.state())).await;
        if replace_key {
            link.replace_key(server::config::Secret::new("FAKE-new-key".into()), server::config::Secret::new("FAKE-new-secret".into()));
        } else {
            link.disconnect_by_user();
        }
        let issued_before = fake.issued();
        server.clock().jump(1300);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(fake.issued(), issued_before, "replace_key={replace_key}: {:?}", fake.api_ids());
        server.stop().await;
    };
    tokio::join!(run(false), run(true));
}

#[tokio::test]
async fn a_symbol_list_maintenance_page_closes_the_link_so_chart_bars_answer_from_saved_days() {
    let fake = ScriptedTransport::new();
    fake.script_raw("ka10099", vec![(200, MAINTENANCE_PAGE); 2]);
    let tmp = tempfile::tempdir().unwrap();
    let (server, dates) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_CLOCK_START", "20261207100000")]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();
    let link = server.link();
    server.wait_until("종목 목록 실패", || failed(&link.state())).await;
    let (status, page) = get(&client, &base, "/api/bars?symbol=005930&period=D&venue=combined&limit=10").await;
    assert_eq!(status, 200, "{page}");
    assert_saved(&page, &dates);
    server.stop().await;
}

#[tokio::test]
async fn a_maintenance_page_while_connecting_tells_the_system_page_the_broker_is_not_answering() {
    let run = |tr: &'static str| async move {
        let fake = ScriptedTransport::new();
        fake.script_raw(tr, vec![(200, MAINTENANCE_PAGE); 2]);
        let tmp = tempfile::tempdir().unwrap();
        let (server, _) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_CLOCK_START", "20261207100000")]);
        let base = format!("http://{}", server.addr().await);
        let link = server.link();
        server.wait_until("연결 실패", || failed(&link.state())).await;
        let (_, status) = get(&common::http_client(), &base, "/api/system/kiwoom").await;
        server.stop().await;
        assert_eq!(status["problem"], json!("upstreamNotAnswering"), "{tr}: {status}");
    };
    tokio::join!(run("au10001"), run("ka10099"));
}

fn failure_of_link(server: &Server) -> server::kiwoom::link::LinkFailure {
    match server.link_state() {
        server::kiwoom::link::LinkState::Failed(failure) => failure,
        other => panic!("연결이 실패 상태가 아니다: {other:?}"),
    }
}

#[tokio::test]
async fn a_symbol_list_maintenance_page_reconnects_when_the_issue_interval_ends_and_says_so() {
    let fake = ScriptedTransport::new();
    fake.script_raw("ka10099", vec![(200, MAINTENANCE_PAGE); 2]);
    let tmp = tempfile::tempdir().unwrap();
    let (server, _) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_CLOCK_START", "20261207100000")]);
    server.addr().await;
    let link = server.link();
    server.wait_until("종목 목록 실패", || failed(&link.state())).await;

    let first = failure_of_link(&server);
    let reconnect_at = first.retry_at.expect("다시 연결할 시각을 알려 준다");
    let wait = reconnect_at.unix() - server.clock().now().unix();
    assert!((590..=601).contains(&wait), "다시 연결은 종목 목록 관문(30초)이 아니라 발급 간격(10분)에 맞춘다: {wait}초 뒤");
    assert!(first.message.contains(&reconnect_at.to_string()), "문구는 다시 연결할 시각을 말한다: {}", first.message);

    server.clock().jump(wait - 5);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(server.link_state(), server::kiwoom::link::LinkState::Failed(first.clone()), "발급 간격이 끝나기 전에는 다시 연결하지 않는다");
    assert_eq!(fake.api_ids().iter().filter(|id| *id == "ka10099").count(), 2);

    server.clock().jump(10);
    server.wait_until("다시 연결 시도", || server.logs().contains("닫아 둔 연결을 다시 엽니다")).await;
    server.wait_until("다시 연결 실패", || matches!(server.link_state(), server::kiwoom::link::LinkState::Failed(ref failure) if failure.retry_at != first.retry_at)).await;
    let second = failure_of_link(&server);
    let next = second.retry_at.expect("다음 시도 시각이 있다");
    assert!(next > server.clock().now(), "첫 관문 대기 시각처럼 지난 시각을 내보내지 않는다: {next} / {}", server.clock().now());
    assert!(second.message.contains(&next.to_string()), "{}", second.message);
    server.stop().await;
}

#[tokio::test]
async fn a_reconnect_after_an_interruption_keeps_answering_chart_bars_from_saved_days_until_it_connects() {
    let fake = ScriptedTransport::new();
    fake.script_raw("au10001", vec![(200, MAINTENANCE_PAGE)]);
    let tmp = tempfile::tempdir().unwrap();
    let (server, dates) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_CLOCK_START", "20261207100000")]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();
    let link = server.link();
    server.wait_until("첫 연결 실패", || failed(&link.state())).await;

    let reconnect_issue = fake.hold("다시 연결하는 발급", |call| call.api_id == "au10001");
    server.clock().jump(601);
    reconnect_issue.arrived().await;
    assert!(matches!(server.link_state(), server::kiwoom::link::LinkState::Connecting(_)), "{:?}", server.link_state());

    let started = std::time::Instant::now();
    let (status, page) = get(&client, &base, "/api/bars?symbol=005930&period=D&venue=combined&limit=10").await;
    assert_eq!(status, 200, "다시 연결하는 중에도 저장 자료로 답한다: {page}");
    assert_saved(&page, &dates);
    assert!(started.elapsed() < Duration::from_secs(5), "종목 목록을 기다리지 않는다: {:?}", started.elapsed());
    let (status, jump) = get(&client, &base, &format!("/api/bars/jump?symbol=005930&period=60m&date={}", dates.last().unwrap())).await;
    assert_eq!((status, &jump["error"]["reason"]), (503, &json!("upstream_maintenance")), "다시 연결하는 중에도 미연결이 아니라 응답 없음이다: {jump}");

    reconnect_issue.release();
    server.wait_for_state(|state| *state == server::kiwoom::link::LinkState::Connected).await;
    let (status, live) = get(&client, &base, "/api/bars?symbol=005930&period=D&limit=10").await;
    server.stop().await;
    assert_eq!(status, 200, "{live}");
    assert_ne!(live["source"], json!("saved"), "연결되면 증권사 봉으로 답한다: {live}");
}

#[tokio::test]
async fn a_failed_reconnect_names_the_next_attempt_and_never_a_time_that_has_passed() {
    let fake = ScriptedTransport::new();
    fake.script_raw("au10001", vec![(200, MAINTENANCE_PAGE), (200, MAINTENANCE_PAGE)]);
    let tmp = tempfile::tempdir().unwrap();
    let (server, _) = spawn_with_saved_days_and(&fake, tmp.path(), &[("VALLY_CLOCK_START", "20261207100000")]);
    server.addr().await;
    let link = server.link();
    server.wait_until("첫 연결 실패", || failed(&link.state())).await;
    let first = failure_of_link(&server);

    server.clock().jump(601);
    server.wait_until("다시 연결한 발급", || fake.issued() == 2 && failed(&link.state())).await;
    let second = failure_of_link(&server);
    let next = second.retry_at.expect("다음 시도 시각이 있다");
    assert!(next > server.clock().now(), "지난 시각은 내보내지 않는다: {next} / {}", server.clock().now());
    assert_ne!(Some(next), first.retry_at, "다음 시도 시각이 바뀌면 함께 갱신한다");
    assert!(second.message.contains(&next.to_string()), "{}", second.message);
    server.stop().await;
}

