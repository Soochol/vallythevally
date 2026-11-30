use crate::common;

use std::ffi::OsStr;
use std::path::Path;
use std::time::Duration;

use common::support::krx::{DailyAnswer, KrxBar, KrxMarket, KrxStock};
use common::{ScriptedTransport, Server};
use domain::{KstDate, Weekday};
use serde_json::{Value, json};

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(day: KstDate, hhmm: &str) -> String {
    format!("{}{hhmm}00", day.yyyymmdd())
}

fn last_open_days(count: usize, through: KstDate) -> Vec<KstDate> {
    let all: Vec<KstDate> = std::iter::successors(Some(day(2010, 1, 1)), |d| Some(d.add_days(1)))
        .take_while(|d| *d <= through)
        .filter(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun))
        .collect();
    all[all.len() - count..].to_vec()
}

fn bar(day: KstDate, close: u64, volume: u64) -> KrxBar {
    KrxBar { day, open: close, high: close, low: close, close, volume, traded_million_won: 1, base: close, adjustment_rate: None }
}

fn priced(days: &[KstDate], close: u64) -> Vec<KrxBar> {
    days.iter().map(|&d| bar(d, close, 1_000)).collect()
}

fn stock(code: &str, bars: Vec<KrxBar>) -> KrxStock {
    KrxStock {
        code: code.into(),
        name: format!("가상{code}"),
        market_code: "0".into(),
        company_class_name: String::new(),
        reg_day: bars[0].day,
        audit_info: "정상".into(),
        listed_shares: Some(1_000_000),
        quoted: true,
        daily: DailyAnswer::Bars,
        bars,
    }
}

fn summary_row(code: &str, on: KstDate, close: u64, base: u64) -> Value {
    common::support::summary::row(
        code,
        KrxBar { day: on, open: close, high: close, low: close, close, volume: 1_000, traded_million_won: 1, base, adjustment_rate: None },
        "120000",
    )
}

fn every_screen() -> Value {
    json!({"id": "S1", "name": "전체", "markets": [], "exclude": [], "conditions": []})
}

struct Api {
    client: reqwest::Client,
    base: String,
}

impl Api {
    async fn of(server: &Server) -> Api {
        Api { client: reqwest::Client::new(), base: format!("http://{}/api/screener", server.addr().await) }
    }

    async fn status(&self) -> Value {
        let resp = self.client.get(format!("{}/status", self.base)).send().await.unwrap();
        assert_eq!(resp.status().as_u16(), 200);
        serde_json::from_str(&resp.text().await.unwrap()).unwrap()
    }

    async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        let resp = self.client.post(format!("{}/{path}", self.base)).header("content-type", "application/json").body(body.to_string()).send().await.unwrap();
        let status = resp.status().as_u16();
        (status, serde_json::from_str(&resp.text().await.unwrap()).unwrap())
    }

    async fn update(&self) {
        assert_eq!(self.post("update", json!({"full": false})).await.0, 200);
    }

    async fn cancel(&self) {
        assert_eq!(self.post("update/cancel", json!({})).await.0, 200);
    }

    async fn run(&self, screen: &Value) -> (u16, Value) {
        self.post("run", screen.clone()).await
    }

    async fn wait_for(&self, what: &str, mut ready: impl FnMut(&Value) -> bool) -> Value {
        for _ in 0..800 {
            let status = self.status().await;
            if ready(&status) {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("{what}를 기다리다 시간이 지났습니다: {}", self.status().await);
    }

    async fn settled(&self) -> Value {
        self.wait_for("업데이트 완료", |s| s["update"].is_null()).await
    }
}

fn boot(fake: &ScriptedTransport, dir: &Path, clock: &str, extra: &[(&str, &OsStr)]) -> Server {
    let mut env: Vec<(&str, &OsStr)> = vec![("VALLY_CLOCK_START", OsStr::new(clock))];
    env.extend_from_slice(extra);
    Server::spawn_with(fake, &dir.join("run/server.lock"), dir, &env)
}

fn daily_calls(fake: &ScriptedTransport) -> Vec<String> {
    fake.calls()
        .into_iter()
        .filter(|c| c.api_id == "ka10081")
        .filter_map(|c| c.body["stk_cd"].as_str().map(str::to_owned))
        .collect()
}

fn row_of<'a>(result: &'a Value, code: &str) -> &'a Value {
    result["rows"].as_array().unwrap().iter().find(|r| r["symbol"] == code).unwrap_or_else(|| panic!("{code}가 결과에 없습니다: {result}"))
}

async fn seed_store(fake: &ScriptedTransport, dir: &Path, market: KrxMarket) {
    let last = *market.days.last().unwrap();
    fake.set_krx_market(market);
    let server = boot(fake, dir, &at(last, "2030"), &[]);
    let api = Api::of(&server).await;
    api.update().await;
    api.settled().await;
    server.stop().await;
}

#[tokio::test]
async fn auto_refetch_runs_refetch_only_without_backfilling_incomplete_stocks_and_recovers() {
    let today = day(2026, 11, 9);
    let stored_days = last_open_days(700, today.add_days(-1));
    let fake = ScriptedTransport::new();
    let dir = tempfile::tempdir().unwrap();
    fake.set_krx_market(KrxMarket {
        days: stored_days.clone(),
        stocks: vec![stock("300000", priced(&stored_days, 100)), stock("300001", priced(&stored_days[680..], 100))],
    });
    let backfill_hold = fake.hold("과거 이어 받기 정지", |call| call.api_id == "ka10081" && call.body["stk_cd"] == "300000" && call.next_key.is_some());
    let server = boot(&fake, dir.path(), &at(*stored_days.last().unwrap(), "2030"), &[]);
    let api = Api::of(&server).await;
    api.update().await;
    backfill_hold.arrived().await;
    api.cancel().await;
    backfill_hold.release();
    let seeded = api.status().await;
    assert_eq!(seeded["fullHistory"], json!({"done": 1, "total": 2}), "300000은 미완료 상태다: {seeded}");
    server.stop().await;

    let with_today = [stored_days.clone(), vec![today]].concat();
    fake.set_krx_market(KrxMarket {
        days: with_today.clone(),
        stocks: vec![stock("300000", priced(&with_today, 100)), stock("300001", priced(&with_today[680..], 50))],
    });
    fake.set_quote_rows(vec![summary_row("300000", today, 100, 100), summary_row("300001", today, 50, 50)]);
    let server = boot(&fake, dir.path(), &at(today, "1200"), &[]);
    let api = Api::of(&server).await;
    let calls_before = daily_calls(&fake).len();
    let refetch_hold = fake.hold("자동 재조회 보류", |call| call.api_id == "ka10081");
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    refetch_hold.arrived().await;
    let running = api.wait_for("Refetch 진행 상태", |s| s["update"]["phase"] == "refetch").await;
    assert_eq!(running["update"]["origin"], "auto_refetch", "{running}");
    assert_eq!(running["refetch"]["pendingCount"], 1, "{running}");
    refetch_hold.release();
    let after = api.settled().await;
    assert_eq!(after["refetch"]["pendingCount"], 0, "{after}");
    assert_eq!(after["fullHistory"], json!({"done": 1, "total": 2}), "RefetchOnly는 미완료 타 종목을 backfill하지 않는다: {after}");
    let new_calls = &daily_calls(&fake)[calls_before..];
    assert_eq!(new_calls, ["300001"], "오직 수정주가 감지 종목만 ka10081을 호출한다: {new_calls:?}");
    let (ok_status, result) = api.run(&every_screen()).await;
    assert_eq!(ok_status, 200, "{result}");
    assert_eq!(row_of(&result, "300001")["close"], 50.0);
    server.stop().await;
}

#[tokio::test]
async fn concurrent_runs_trigger_single_flight_auto_refetch() {
    let today = day(2026, 11, 9);
    let days = last_open_days(20, today.add_days(-1));
    let fake = ScriptedTransport::new();
    let dir = tempfile::tempdir().unwrap();
    seed_store(&fake, dir.path(), KrxMarket { days: days.clone(), stocks: vec![stock("300000", priced(&days, 100)), stock("300001", priced(&days, 100))] }).await;

    let with_today = [days.clone(), vec![today]].concat();
    fake.set_krx_market(KrxMarket { days: with_today.clone(), stocks: vec![stock("300000", priced(&with_today, 100)), stock("300001", priced(&with_today, 50))] });
    fake.set_quote_rows(vec![summary_row("300000", today, 100, 100), summary_row("300001", today, 50, 50)]);
    let server = boot(&fake, dir.path(), &at(today, "1200"), &[]);
    let api = Api::of(&server).await;
    let calls_before = daily_calls(&fake).len();
    let refetch_hold = fake.hold("동시 재조회 보류", |call| call.api_id == "ka10081");
    let screen = every_screen();
    let futures: Vec<_> = (0..8).map(|_| api.run(&screen)).collect();
    let responses = futures::future::join_all(futures).await;
    refetch_hold.arrived().await;
    let started_count = responses.iter().filter(|(s, b)| *s == 409 && b["error"]["reason"] == "refetch_started").count();
    let in_progress_count = responses.iter().filter(|(s, b)| *s == 409 && b["error"]["reason"] == "refetch_in_progress").count();
    assert_eq!(started_count, 1, "정확히 1건만 refetch_started를 받는다: {responses:?}");
    assert_eq!(started_count + in_progress_count, 8, "모든 동시 요청은 refetch_started 또는 refetch_in_progress를 받는다: {responses:?}");
    refetch_hold.release();
    api.settled().await;
    let new_calls = &daily_calls(&fake)[calls_before..];
    assert_eq!(new_calls, ["300001"], "중복 ka10081 호출은 0건이다: {new_calls:?}");
    server.stop().await;
}

#[tokio::test]
async fn auto_refetch_enforces_backoff_daily_cap_cancel_hold_and_auth_block() {
    let today = day(2026, 11, 9);
    let days = last_open_days(20, today.add_days(-1));
    let fake = ScriptedTransport::new();
    let dir = tempfile::tempdir().unwrap();
    seed_store(&fake, dir.path(), KrxMarket { days: days.clone(), stocks: vec![stock("300000", priced(&days, 100)), stock("300001", priced(&days, 100))] }).await;

    let with_today = [days.clone(), vec![today]].concat();
    fake.set_krx_market(KrxMarket { days: with_today.clone(), stocks: vec![stock("300000", priced(&with_today, 100)), stock("300001", priced(&with_today, 50))] });
    fake.set_quote_rows(vec![summary_row("300000", today, 100, 100), summary_row("300001", today, 50, 50)]);
    let server = boot(&fake, dir.path(), &at(today, "1600"), &[]);
    let api = Api::of(&server).await;

    let fail_reply = || common::support::ScriptedReply { status: 200, body: json!({"return_code": 2, "return_msg": "[1501:입력 오류]"}), delay: Duration::ZERO };
    fake.script("ka10081", vec![fail_reply(), fail_reply(), fail_reply(), fail_reply()]);

    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    api.wait_for("1차 실패", |s| !s["update"]["error"].is_null()).await;
    let after_first = daily_calls(&fake).len();

    server.clock().jump(30);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_required")), "{body}");
    assert!(!body["error"]["retryAt"].is_null(), "{body}");
    assert_eq!(daily_calls(&fake).len(), after_first, "60초 미만에서는 재조회하지 않는다");

    server.clock().jump(31);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    api.wait_for("2차 실패", |s| !s["update"]["error"].is_null()).await;
    let after_second = daily_calls(&fake).len();
    assert_eq!(after_second, after_first + 1);

    server.clock().jump(100);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_required")), "{body}");
    assert!(!body["error"]["retryAt"].is_null(), "{body}");
    assert_eq!(daily_calls(&fake).len(), after_second, "180초 미만에서는 재조회하지 않는다");

    server.clock().jump(81);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    api.wait_for("3차 실패", |s| !s["update"]["error"].is_null()).await;
    let after_third = daily_calls(&fake).len();
    assert_eq!(after_third, after_second + 1);

    server.clock().jump(500);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_required")), "{body}");
    assert!(!body["error"]["retryAt"].is_null(), "{body}");
    assert_eq!(daily_calls(&fake).len(), after_third, "600초 미만에서는 재조회하지 않는다");

    server.clock().jump(101);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    api.wait_for("4차 실패", |s| !s["update"]["error"].is_null()).await;
    let after_fourth = daily_calls(&fake).len();
    assert_eq!(after_fourth, after_third + 1);

    server.clock().jump(700);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_required")), "{body}");
    assert!(body["error"]["retryAt"].is_null(), "당일 3회 자동 재시도 상한 초과 시 자동 중단한다: {body}");
    assert_eq!(daily_calls(&fake).len(), after_fourth);
    server.stop().await;

    let server = boot(&fake, dir.path(), &at(today, "1600"), &[]);
    let api = Api::of(&server).await;
    let hold = fake.hold("취소 보호 보류", |call| call.api_id == "ka10081");
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    hold.arrived().await;
    api.cancel().await;
    hold.release();
    let after_cancel = daily_calls(&fake).len();

    server.clock().jump(60);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_required")), "{body}");
    assert!(!body["error"]["retryAt"].is_null(), "{body}");
    assert_eq!(daily_calls(&fake).len(), after_cancel, "취소 후 120초 이내에는 자동 재시작하지 않는다");

    server.clock().jump(61);
    let auth_fail = common::support::ScriptedReply { status: 200, body: json!({"return_code": 8050, "return_msg": "[8050:지정 단말기에서만 인증 가능합니다]"}), delay: Duration::ZERO };
    fake.script("ka10081", vec![auth_fail]);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    let auth_blocked = api.wait_for("인증 차단 실패", |s| s["update"]["error"]["manualActionRequired"] == true).await;
    assert_eq!(auth_blocked["update"]["error"]["manualActionRequired"], true);
    let after_auth = daily_calls(&fake).len();
    server.clock().jump(120);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_required")), "{body}");
    assert_eq!(body["error"]["manualActionRequired"], true, "{body}");
    assert_eq!(daily_calls(&fake).len(), after_auth, "인증 차단 상태에서는 자동 재조회하지 않는다");
    server.stop().await;
}

#[tokio::test]
async fn persistent_mismatch_quarantines_stock_without_loop_and_releases_on_base_or_next_day() {
    let today = day(2026, 11, 9);
    let tomorrow = day(2026, 11, 10);
    let days = last_open_days(20, today.add_days(-1));
    let fake = ScriptedTransport::new();
    let dir = tempfile::tempdir().unwrap();
    seed_store(&fake, dir.path(), KrxMarket { days: days.clone(), stocks: vec![stock("300000", priced(&days, 100)), stock("300001", priced(&days, 100))] }).await;

    let with_today = [days.clone(), vec![today]].concat();
    fake.set_krx_market(KrxMarket { days: with_today.clone(), stocks: vec![stock("300000", priced(&with_today, 100)), stock("300001", priced(&with_today, 100))] });
    fake.set_quote_rows(vec![summary_row("300000", today, 100, 100), summary_row("300001", today, 50, 50)]);
    let server = boot(&fake, dir.path(), &at(today, "1600"), &[]);
    let api = Api::of(&server).await;

    let calls_before = daily_calls(&fake).len();
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    let after_refetch = api.settled().await;
    assert_eq!(after_refetch["refetch"]["pendingCount"], 0, "{after_refetch}");
    assert_eq!(after_refetch["refetch"]["persistentMismatchCount"], 1, "{after_refetch}");
    assert_eq!(after_refetch["refetch"]["persistentMismatches"][0]["symbol"], "300001", "{after_refetch}");
    let after_first_refetch_calls = daily_calls(&fake).len();
    assert_eq!(after_first_refetch_calls, calls_before + 1);

    let (ok_status, result) = api.run(&every_screen()).await;
    assert_eq!(ok_status, 200, "{result}");
    assert_eq!(result["excluded"]["unconfirmed"], 1, "{result}");
    assert_eq!(result["rows"].as_array().unwrap().len(), 1, "{result}");
    assert_eq!(row_of(&result, "300000")["close"], 100.0);
    assert_eq!(daily_calls(&fake).len(), after_first_refetch_calls, "격리된 종목은 추가 ka10081을 호출하지 않는다");

    fake.set_quote_rows(vec![summary_row("300000", today, 100, 100), summary_row("300001", today, 100, 100)]);
    let (ok_status, unquarantined) = api.run(&every_screen()).await;
    assert_eq!(ok_status, 200, "{unquarantined}");
    assert_eq!(unquarantined["excluded"]["unconfirmed"], 0, "{unquarantined}");
    assert_eq!(unquarantined["rows"].as_array().unwrap().len(), 2, "{unquarantined}");
    assert_eq!(api.status().await["refetch"]["persistentMismatchCount"], 0);

    server.clock().jump(65);
    fake.set_quote_rows(vec![summary_row("300000", today, 100, 100), summary_row("300001", today, 50, 50)]);
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_started")), "{body}");
    api.settled().await;
    assert_eq!(api.status().await["refetch"]["persistentMismatchCount"], 1);
    server.stop().await;

    let with_tomorrow = [days.clone(), vec![today, tomorrow]].concat();
    fake.set_krx_market(KrxMarket {
        days: with_tomorrow.clone(),
        stocks: vec![stock("300000", priced(&with_tomorrow, 100)), stock("300001", priced(&with_tomorrow, 50))],
    });
    fake.set_quote_rows(vec![summary_row("300000", tomorrow, 100, 100), summary_row("300001", tomorrow, 50, 50)]);
    let server = boot(&fake, dir.path(), &at(tomorrow, "1200"), &[]);
    let api = Api::of(&server).await;
    api.update().await;
    api.settled().await;
    let (status, recovered) = api.run(&every_screen()).await;
    assert_eq!(status, 200, "{recovered}");
    assert_eq!(recovered["excluded"]["unconfirmed"], 0, "{recovered}");
    assert_eq!(row_of(&recovered, "300001")["close"], 50.0);
    assert_eq!(api.status().await["refetch"]["persistentMismatchCount"], 0);
    server.stop().await;
}

#[tokio::test]
async fn bulk_cap_suppresses_auto_refetch_when_more_than_20_symbols_trigger() {
    let today = day(2026, 11, 9);
    let days = last_open_days(20, today.add_days(-1));
    let fake = ScriptedTransport::new();
    let dir = tempfile::tempdir().unwrap();
    let codes: Vec<String> = (0..21).map(|i| format!("{:06}", 300_000 + i)).collect();
    seed_store(&fake, dir.path(), KrxMarket { days: days.clone(), stocks: codes.iter().map(|c| stock(c, priced(&days, 100))).collect() }).await;

    let with_today = [days.clone(), vec![today]].concat();
    fake.set_krx_market(KrxMarket { days: with_today.clone(), stocks: codes.iter().map(|c| stock(c, priced(&with_today, 50))).collect() });
    fake.set_quote_rows(codes.iter().map(|c| summary_row(c, today, 50, 50)).collect());
    let server = boot(&fake, dir.path(), &at(today, "1200"), &[]);
    let api = Api::of(&server).await;
    let calls_before = daily_calls(&fake).len();
    let (status, body) = api.run(&every_screen()).await;
    assert_eq!((status, body["error"]["reason"].clone()), (409, json!("refetch_required")), "{body}");
    assert_eq!(daily_calls(&fake).len(), calls_before, "21종목 감지 시 자동 재조회 호출은 0건이다");
    let st = api.status().await;
    assert!(st["update"].is_null(), "{st}");
    assert_eq!(st["refetch"]["pendingCount"], 21, "{st}");
    server.stop().await;
}

#[tokio::test]
async fn startup_update_if_behind_resumes_refetch_checks_but_never_auto_starts_full_refetch() {
    let today = day(2026, 11, 9);
    let days = last_open_days(20, today.add_days(-1));
    let fake = ScriptedTransport::new();
    let dir = tempfile::tempdir().unwrap();
    seed_store(&fake, dir.path(), KrxMarket { days: days.clone(), stocks: vec![stock("300000", priced(&days, 100)), stock("300001", priced(&days, 100))] }).await;

    let with_today = [days.clone(), vec![today]].concat();
    fake.set_krx_market(KrxMarket { days: with_today.clone(), stocks: vec![stock("300000", priced(&with_today, 100)), stock("300001", priced(&with_today, 50))] });
    fake.set_quote_rows(vec![summary_row("300000", today, 100, 100), summary_row("300001", today, 50, 50)]);
    let server = boot(&fake, dir.path(), &at(today, "1200"), &[]);
    let api = Api::of(&server).await;
    let hold = fake.hold("재시작 전 보류", |call| call.api_id == "ka10081");
    assert_eq!(api.run(&every_screen()).await.0, 409);
    hold.arrived().await;
    api.cancel().await;
    hold.release();
    server.stop().await;

    let calls_before = daily_calls(&fake).len();
    let server = boot(&fake, dir.path(), &at(today, "1200"), &[("VALLY_SCREENER_UPDATE_ON_START", OsStr::new("on"))]);
    let api = Api::of(&server).await;
    api.wait_for("시작 시 RefetchOnly 완료", |s| s["update"].is_null() && s["refetch"]["pendingCount"] == 0).await;
    assert_eq!(&daily_calls(&fake)[calls_before..], ["300001"]);
    let (ok_status, result) = api.run(&every_screen()).await;
    assert_eq!(ok_status, 200, "{result}");
    assert_eq!(row_of(&result, "300001")["close"], 50.0);

    let full_hold = fake.hold("전체 다시 받기 중단", |call| call.api_id == "ka10081");
    assert_eq!(api.post("update", json!({"full": true})).await.0, 200);
    full_hold.arrived().await;
    api.cancel().await;
    full_hold.release();
    assert_eq!(api.status().await["refetch"]["fullRefetchPending"], true);
    server.stop().await;

    let calls_before_full = daily_calls(&fake).len();
    let server = boot(&fake, dir.path(), &at(today, "1200"), &[("VALLY_SCREENER_UPDATE_ON_START", OsStr::new("on"))]);
    let api = Api::of(&server).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let st = api.status().await;
    assert!(st["update"].is_null(), "full_refetch는 재시작 시 자동 시작하지 않는다: {st}");
    assert_eq!(st["refetch"]["fullRefetchPending"], true, "{st}");
    assert_eq!(daily_calls(&fake).len(), calls_before_full);
    server.stop().await;
}
