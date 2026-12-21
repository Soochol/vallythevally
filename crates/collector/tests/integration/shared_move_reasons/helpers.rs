use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use broker_io::kiwoom::auth::KiwoomAuth;
use broker_io::kiwoom::rest::{Access, KiwoomRest};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use collector::protocol::KeyName;
use collector::shared::{JobCall, Market, SharedJob, Slice};
use domain::{KstDate, ListingRow};
use futures::future::BoxFuture;
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::config::Secret;
use shared_data::{
    DataKind, Header, SnapshotBody, SnapshotRow, SymbolsBody, ThemeEntry, ThemesBody, write_snapshot,
};

pub(super) fn ok_response(body: Value) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
    let response = HttpResponse { status: 200, next_key: None, body: body.to_string() };
    Box::pin(async move { Ok(response) })
}

pub(super) fn common_row(code: &str, name: &str, market_code: &str) -> ListingRow {
    ListingRow {
        code: code.into(),
        name: name.into(),
        market_code: market_code.into(),
        ..Default::default()
    }
}

pub(super) fn snapshot_row(code: &str, day: KstDate, change_pct: f64, traded_million_won: u64) -> SnapshotRow {
    let base_won = 10_000u64;
    let current_won = ((base_won as f64) * (1.0 + change_pct / 100.0)).round() as u64;
    SnapshotRow {
        code: code.into(),
        day: day.yyyymmdd(),
        current_won,
        base_won,
        open_won: base_won,
        high_won: current_won.max(base_won),
        low_won: current_won.min(base_won),
        volume: 100_000,
        traded_million_won,
        traded_at: Some(kst(day, 9, 15, 0).unix()),
    }
}

pub(super) fn write_symbols(shared_dir: &Path, day: KstDate, rows: &[ListingRow]) {
    let ts = kst(day, 8, 0, 0).unix();
    let header = Header::new(DataKind::Symbols, day, ts, ts, Vec::new());
    write_snapshot(shared_dir, header, SymbolsBody::of(rows)).unwrap();
}

pub(super) fn write_quotes(shared_dir: &Path, day: KstDate, at_unix: i64, rows: Vec<SnapshotRow>) {
    let header = Header::new(DataKind::SnapshotCombined, day, at_unix, at_unix, Vec::new());
    write_snapshot(
        shared_dir,
        header,
        SnapshotBody { closing: false, requested: rows.len() as u32, missing: 0, stocks: rows, indices: Vec::new() },
    )
    .unwrap();
}

pub(super) fn write_kiwoom_themes(shared_dir: &Path, day: KstDate, themes: Vec<ThemeEntry>) {
    let ts = kst(day, 8, 30, 0).unix();
    let header = Header::new(DataKind::KiwoomThemes, day, ts, ts, Vec::new());
    write_snapshot(shared_dir, header, ThemesBody { themes }).unwrap();
}

pub(super) fn write_recommended_themes(shared_dir: &Path, themes: Value) {
    std::fs::write(shared_dir.join("recommended-themes.json"), themes.to_string()).unwrap();
}

pub(super) fn make_rest(transport: Arc<dyn Transport>, clock: &Clock) -> KiwoomRest {
    let rest = KiwoomRest::new(
        transport,
        KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None),
        clock.clone(),
    );
    rest.set_access(Access::Open);
    rest
}

pub(super) async fn run_one_tick(job: &dyn SharedJob, rest: &KiwoomRest, shared_dir: &Path, day: KstDate, clock: &Clock, options: &Value) {
    let call = JobCall {
        observation_date: day,
        slice: Slice::WHOLE,
        peers: &[],
        period: Duration::from_secs(60),
        market: Market::Kiwoom(rest),
        shared_dir,
        key: &KeyName::parse("rest-01").unwrap(),
        clock,
        options,
    };
    job.run(call).await.unwrap();
}

#[derive(Default)]
pub(super) struct ScriptedNewsTransport {
    pub(super) list_calls: AtomicUsize,
    pub(super) article_calls: AtomicUsize,
    pub(super) fail_http_500: AtomicBool,
    pub(super) fail_rate_limit: AtomicBool,
    pub(super) market_rows: Mutex<Vec<Value>>,
    pub(super) scoped_rows: Mutex<HashMap<String, Vec<Value>>>,
    pub(super) articles: Mutex<HashMap<String, Value>>,
}

impl ScriptedNewsTransport {
    pub(super) fn total_news_calls(&self) -> usize {
        self.list_calls.load(Ordering::SeqCst) + self.article_calls.load(Ordering::SeqCst)
    }
}

impl Transport for ScriptedNewsTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        match request.api_id.as_str() {
            "au10001" => ok_response(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"})),
            "ka07020" => {
                self.list_calls.fetch_add(1, Ordering::SeqCst);
                if self.fail_rate_limit.load(Ordering::SeqCst) {
                    return Box::pin(async {
                        Ok(HttpResponse {
                            status: 429,
                            next_key: None,
                            body: json!({"return_code": 5, "return_msg": "허용된 요청 개수를 초과하였습니다[1700:유량=5]"}).to_string(),
                        })
                    });
                }
                if self.fail_http_500.load(Ordering::SeqCst) {
                    return Box::pin(async {
                        Ok(HttpResponse { status: 500, next_key: None, body: "upstream error".into() })
                    });
                }
                let payload: Value = serde_json::from_str(request.body.expose()).unwrap();
                let stk_cd = payload["stk_cd"].as_str().unwrap_or("");
                let rows = if stk_cd.is_empty() {
                    self.market_rows.lock().unwrap().clone()
                } else {
                    self.scoped_rows
                        .lock()
                        .unwrap()
                        .get(stk_cd)
                        .cloned()
                        .unwrap_or_default()
                };
                ok_response(json!({"return_code": 0, "result_list": rows}))
            }
            "ka07021" => {
                self.article_calls.fetch_add(1, Ordering::SeqCst);
                if self.fail_rate_limit.load(Ordering::SeqCst) {
                    return Box::pin(async {
                        Ok(HttpResponse {
                            status: 429,
                            next_key: None,
                            body: json!({"return_code": 5, "return_msg": "허용된 요청 개수를 초과하였습니다[1700:유량=5]"}).to_string(),
                        })
                    });
                }
                if self.fail_http_500.load(Ordering::SeqCst) {
                    return Box::pin(async {
                        Ok(HttpResponse { status: 500, next_key: None, body: "upstream error".into() })
                    });
                }
                let payload: Value = serde_json::from_str(request.body.expose()).unwrap();
                let key = format!(
                    "{}:{}:{}:{}",
                    payload["ssil"].as_str().unwrap_or(""),
                    payload["nwck"].as_str().unwrap_or(""),
                    payload["nwgbcd"].as_str().unwrap_or(""),
                    payload["ngbcd"].as_str().unwrap_or("")
                );
                let mut article = self
                    .articles
                    .lock()
                    .unwrap()
                    .get(&key)
                    .cloned()
                    .unwrap_or_else(|| json!({"return_code": 0, "nwissr": "", "nwobj": "", "nwbdy": ""}));
                if let Some(obj) = article.as_object_mut() {
                    obj.entry("return_code").or_insert_with(|| json!(0));
                }
                ok_response(article)
            }
            "ka90001" => ok_response(json!({
                "return_code": 0,
                "thema_grp": [{
                    "thema_grp_cd": "319",
                    "thema_nm": "조선",
                    "stk_num": "10",
                    "flu_sig": "2",
                    "flu_rt": "+2.50",
                    "rising_stk_num": "8",
                    "fall_stk_num": "2",
                    "dt_prft_rt": "+2.50",
                    "main_stk": "가,나"
                }]
            })),
            other => panic!("unexpected api_id: {other}"),
        }
    }
}

pub(super) fn news_row(day: KstDate, ctim: &str, seq: &str, codes: (&str, &str), press: &str, title: &str, stk_cd: &str) -> Value {
    json!({
        "ssil": day.yyyymmdd(),
        "ctim": ctim,
        "nwck": seq,
        "nwgbcd": codes.0,
        "ngbcd": codes.1,
        "stk_cd": stk_cd,
        "nwobj": title,
        "nwissr": press,
        "hnam": ""
    })
}

