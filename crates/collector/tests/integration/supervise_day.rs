use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use collector::finalize::RetentionSettings;
use collector::calendar::{HolidayRequest, HolidayTransport, TransportError as HolidayError};
use collector::credit::{CreditRequest, CreditTransport};
use collector::keys::{ActiveKey, KeyIdentity, KeyRole};
use collector::plan::{InputSummary, KeyShare, MARKET_TYPES, PlanFile, read_plan, write_plan};
use collector::protocol::{Command, Event, KeyName, LaneHealth, LaneLine, QueryLane, SessionState};
use collector::supervise::{
    AlertTelegram, ChildMessage, ChildProcess, Daemon, DaemonInjected, DaemonInputs, DaemonStartError, DaemonStatus, DayPhase, FinalizeRunner, Injected, Inputs, Launcher, ScheduleSettings,
    Settings, SocketSetting, Spawned, Supervisor, journal_path, schedule_from_arguments,
};
use domain::{KstDate, KstTime};
use futures::future::BoxFuture;
use serde_json::{Value, json};
use market_time::{Clock, kst};
use server::collector::telegram::Telegram;
use broker_io::kiwoom::token_file::credential_id;
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, UnixStream};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::{Notify, mpsc, watch};
use tokio::time::{sleep, timeout};

const DATE: u32 = 20261118;
const PREVIOUS_DATE: u32 = 20261117;
const OLD_DATE: u32 = 20261110;
const FIRST_COMPLETE_DATE: u32 = 20261102;
const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/status");
const SERVICE_KEY: &str = "SvcKey-day-test";
const SECRET_MARKERS: [&str; 5] = ["FAKE-APPKEY", "FAKE-SECRET", "FAKE-TOKEN", "sha256:", SERVICE_KEY];

fn today() -> KstDate {
    KstDate::new(2026, 11, 18).unwrap()
}

fn at(hour: u32, minute: u32, second: u32) -> KstTime {
    kst(today(), hour, minute, second)
}

fn stamp(time: KstTime) -> String {
    collector::supervise::kst_stamp(time)
}

pub(crate) fn app_key_of(name: &str) -> String {
    format!("FAKE-APPKEY-{name}")
}

fn identity(name: &str, role: KeyRole) -> KeyIdentity {
    KeyIdentity { name: KeyName::parse(name).unwrap(), role, app_key_hash: credential_id(&app_key_of(name)) }
}

pub(crate) fn active_keys(folder: &Path) -> Vec<ActiveKey> {
    [("collect-01", KeyRole::Collecting), ("collect-02", KeyRole::Collecting), ("spare-01", KeyRole::Spare)]
        .into_iter()
        .map(|(name, role)| ActiveKey {
            broker: shared_data::Broker::Kiwoom,
            identity: identity(name, role),
            app_key: server::config::Secret::new(app_key_of(name)),
            app_secret: server::config::Secret::new(format!("FAKE-SECRET-{name}")),
            token_path: folder.join("keys").join(name).join("token.json"),
            lock_path: folder.join("keys").join(name).join("collector.lock"),
        })
        .collect()
}

#[derive(Clone)]
pub(crate) struct Recorder {
    clock: Clock,
    notes: Arc<Mutex<Vec<(KstTime, String)>>>,
}

impl Recorder {
    fn new(clock: Clock) -> Recorder {
        Recorder { clock, notes: Arc::default() }
    }

    fn note(&self, label: impl Into<String>) {
        self.notes.lock().unwrap().push((self.clock.now(), label.into()));
    }

    pub(crate) fn times_of(&self, label: &str) -> Vec<KstTime> {
        self.notes.lock().unwrap().iter().filter(|(_, noted)| noted == label).map(|(time, _)| *time).collect()
    }

    pub(crate) fn count(&self, label: &str) -> usize {
        self.times_of(label).len()
    }

    fn labels_starting_with(&self, prefix: &str) -> Vec<(KstTime, String)> {
        self.notes.lock().unwrap().iter().filter(|(_, noted)| noted.starts_with(prefix)).cloned().collect()
    }
}

fn plain_row(code: &str, name: &str) -> Value {
    json!({"code": code, "name": name, "marketCode": "0", "companyClassName": "", "nxtEnable": "N", "regDay": "20000101", "auditInfo": "정상", "listCount": "100"})
}

fn listing_rows(codes: &[&str]) -> Vec<Value> {
    codes.iter().map(|code| plain_row(code, &format!("가상{code}"))).collect()
}

const MORNING_CODES: [&str; 6] = ["000010", "000020", "000030", "000040", "000050", "000060"];
const AFTER_CLOSE_CODES: [&str; 6] = ["000010", "000020", "000030", "000040", "000050", "000070"];
const PREVIOUS_CODES: [&str; 6] = ["000010", "000020", "000030", "000040", "000050", "000090"];

#[derive(Clone)]
pub(crate) enum Candles {
    Days(Vec<u32>),
    Failing,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Turnover {
    Today,
    Yesterday,
    Failing,
}

#[derive(Clone, Copy)]
pub(crate) struct Outage {
    pub(crate) api: &'static str,
    pub(crate) from: KstTime,
    pub(crate) until: KstTime,
}

const MAINTENANCE_PAGE: &str = "<html><body>서비스 점검 중</body></html>";

const TOKEN_LIFE_SECS: i64 = 24 * 60 * 60;
const SAME_TOKEN_ABOVE_SECS: i64 = 10 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TokenEnd {
    Revoked,
    Replaced,
}

#[derive(Debug, Clone)]
pub(crate) struct TokenLife {
    pub(crate) app_key: String,
    pub(crate) value: String,
    pub(crate) born: KstTime,
    pub(crate) expires: KstTime,
    pub(crate) ended: Option<(KstTime, TokenEnd)>,
}

impl TokenLife {
    fn alive(&self, now: KstTime) -> bool {
        self.ended.is_none() && now < self.expires
    }

    pub(crate) fn dead_from(&self) -> KstTime {
        self.ended.map_or(self.expires, |(at, _)| at.min(self.expires))
    }
}

pub(crate) struct TokenBook {
    pub(crate) lives: Vec<TokenLife>,
    pub(crate) same_token_above_secs: i64,
}

impl Default for TokenBook {
    fn default() -> TokenBook {
        TokenBook { lives: Vec::new(), same_token_above_secs: SAME_TOKEN_ABOVE_SECS }
    }
}

impl TokenBook {
    pub(crate) fn born(&mut self, app_key: &str, value: String, at: KstTime) -> KstTime {
        let expires = at.plus_secs(TOKEN_LIFE_SECS);
        self.lives.push(TokenLife { app_key: app_key.to_owned(), value, born: at, expires, ended: None });
        expires
    }

    fn issue(&mut self, app_key: &str, now: KstTime) -> (String, KstTime) {
        if let Some(live) = self.lives.iter_mut().find(|life| life.app_key == app_key && life.alive(now)) {
            if live.expires.unix() - now.unix() > self.same_token_above_secs {
                return (live.value.clone(), live.expires);
            }
            live.ended = Some((now, TokenEnd::Replaced));
        }
        let value = format!("FAKE-TOKEN-{}-for-{app_key}", self.lives.len() + 1);
        let expires = self.born(app_key, value.clone(), now);
        (value, expires)
    }

    fn revoke(&mut self, app_key: &str, value: &str, now: KstTime) -> bool {
        let live = self.lives.iter_mut().find(|life| life.app_key == app_key && life.value == value && life.alive(now));
        live.map(|life| life.ended = Some((now, TokenEnd::Revoked))).is_some()
    }

    fn accepts(&self, value: &str, now: KstTime) -> bool {
        self.lives.iter().any(|life| life.value == value && life.alive(now))
    }
}

pub(crate) fn expires_dt(at: KstTime) -> String {
    let seconds = at.kst_time_of_day().secs();
    format!("{}{:02}{:02}{:02}", at.kst_date().yyyymmdd(), seconds / 3600, seconds / 60 % 60, seconds % 60)
}

fn token_invalid() -> Result<HttpResponse, TransportError> {
    ok(json!({"return_code": 3, "return_msg": "인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}))
}

pub(crate) struct FakeKiwoom {
    recorder: Recorder,
    outages: Vec<Outage>,
    after_close_from: KstTime,
    candles: Candles,
    listing_fails: bool,
    sectors_fail: bool,
    turnover: Turnover,
    quote_codes: Mutex<Vec<String>>,
    issued: Mutex<Vec<(String, KstTime)>>,
    pub(crate) tokens: Arc<Mutex<TokenBook>>,
    pub(crate) token_latency: Mutex<Duration>,
    market_latency: Mutex<Duration>,
}

impl FakeKiwoom {
    fn issue_times(&self, key: &str) -> Vec<KstTime> {
        let app_key = app_key_of(key);
        self.issued.lock().unwrap().iter().filter(|(issued_for, _)| *issued_for == app_key).map(|(_, time)| *time).collect()
    }

    fn calls(&self) -> usize {
        ["au10001", "ka10099", "ka10101", "ka20006"].iter().map(|api| self.recorder.count(api)).sum()
    }
}

impl Transport for FakeKiwoom {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let api = request.api_id.as_str().to_owned();
        self.recorder.note(&api);
        let body: Value = serde_json::from_str(request.body.expose()).unwrap();
        let now = self.recorder.clock.now();
        let down = self.outages.iter().any(|outage| outage.api == api && outage.from <= now && now < outage.until);
        let dead_token = !matches!(api.as_str(), "au10001" | "au10002") && !request.token.as_ref().is_some_and(|token| self.tokens.lock().unwrap().accepts(token.expose(), now));
        let reply = match api.as_str() {
            _ if down => Ok(HttpResponse { status: 200, next_key: None, body: MAINTENANCE_PAGE.to_owned() }),
            "au10001" => return self.issue_reply(body["appkey"].as_str().unwrap().to_owned()),
            "au10002" => return self.revoke_reply(&body),
            _ if dead_token => token_invalid(),
            "ka10099" if self.listing_fails => Err(TransportError::refused()),
            "ka10099" => {
                let codes: &[&str] = if self.recorder.clock.now() >= self.after_close_from { &AFTER_CLOSE_CODES } else { &MORNING_CODES };
                let rows = if body["mrkt_tp"] == "0" { listing_rows(codes) } else { Vec::new() };
                ok(json!({"list": rows, "return_code": 0, "return_msg": "정상"}))
            }
            "ka10101" if self.sectors_fail => Err(TransportError::refused()),
            "ka10101" => {
                let rows = match body["mrkt_tp"].as_str().unwrap_or("") {
                    "0" => vec![json!({"marketCode": "0", "code": "001", "name": "종합(KOSPI)", "group": "1"})],
                    "1" => vec![json!({"marketCode": "1", "code": "101", "name": "종합(KOSDAQ)", "group": "1"})],
                    "2" => vec![json!({"marketCode": "2", "code": "201", "name": "KOSPI200", "group": "1"})],
                    _ => Vec::new(),
                };
                ok(json!({"list": rows, "return_code": 0, "return_msg": "정상"}))
            }
            "ka10095" if self.turnover == Turnover::Failing => Err(TransportError::refused()),
            "ka10095" => {
                let asked: Vec<String> = body["stk_cd"].as_str().unwrap().split('|').map(str::to_owned).collect();
                self.quote_codes.lock().unwrap().extend(asked.clone());
                let dt = if self.turnover == Turnover::Yesterday { PREVIOUS_DATE.to_string() } else { self.recorder.clock.now().kst_date().yyyymmdd() };
                let rows: Vec<Value> = asked
                    .iter()
                    .map(|asked| {
                        let number: u64 = asked.trim_end_matches("_AL").parse().unwrap();
                        json!({"stk_cd": asked, "cur_prc": "+100", "base_pric": "100", "pred_pre_sig": "3", "trde_qty": "1", "dt": dt, "cntr_tm": "195959", "open_pric": "100", "high_pric": "100", "low_pric": "100", "trde_prica": (number * 3).to_string()})
                    })
                    .collect();
                ok(json!({"atn_stk_infr": rows, "return_code": 0, "return_msg": "정상"}))
            }
            "ka20006" => match &self.candles {
                Candles::Failing => Err(TransportError::refused()),
                Candles::Days(days) => {
                    let rows: Vec<Value> = days.iter().rev().map(|day| json!({"dt": day.to_string()})).collect();
                    ok(json!({"inds_dt_pole_qry": rows, "return_code": 0, "return_msg": "정상"}))
                }
            },
            other => panic!("데몬이 부르지 않는 API: {other}"),
        };
        let latency = *self.market_latency.lock().unwrap();
        if latency.is_zero() {
            return Box::pin(async move { reply });
        }
        Box::pin(async move {
            sleep(latency).await;
            reply
        })
    }
}

impl FakeKiwoom {
    fn issue_reply(&self, app_key: String) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        self.issued.lock().unwrap().push((app_key.clone(), self.recorder.clock.now()));
        let (tokens, clock, latency) = (self.tokens.clone(), self.recorder.clock.clone(), *self.token_latency.lock().unwrap());
        let answer = move || {
            let (token, expires) = tokens.lock().unwrap().issue(&app_key, clock.now());
            ok(json!({"token": token, "expires_dt": expires_dt(expires), "return_code": 0, "return_msg": "정상"}))
        };
        if latency.is_zero() {
            let reply = answer();
            return Box::pin(async move { reply });
        }
        Box::pin(async move {
            sleep(latency).await;
            answer()
        })
    }

    fn revoke_reply(&self, body: &Value) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let app_key = body["appkey"].as_str().unwrap();
        assert!(body["secretkey"].as_str().is_some_and(|secret| !secret.is_empty()), "폐기에는 secretkey가 있어야 한다");
        let revoked = self.tokens.lock().unwrap().revoke(app_key, body["token"].as_str().unwrap(), self.recorder.clock.now());
        let reply = if revoked { ok(json!({"return_code": 0, "return_msg": "정상"})) } else { token_invalid() };
        let latency = *self.token_latency.lock().unwrap();
        if latency.is_zero() {
            return Box::pin(async move { reply });
        }
        Box::pin(async move {
            sleep(latency).await;
            reply
        })
    }
}

fn ok(body: Value) -> Result<HttpResponse, TransportError> {
    Ok(HttpResponse { status: 200, next_key: None, body: body.to_string() })
}

struct FakeChild {
    key: KeyName,
    commands: Mutex<Vec<Command>>,
    alive: AtomicBool,
    events: mpsc::UnboundedSender<ChildMessage>,
}

impl FakeChild {
    fn emit(&self, event: Event) {
        let _ = self.events.send(ChildMessage::Event(event));
    }

    fn exit(&self, code: i32) {
        if self.alive.swap(false, Ordering::SeqCst) {
            let _ = self.events.send(ChildMessage::Exited(Some(code)));
        }
    }
}

struct FakeHandle {
    child: Arc<FakeChild>,
    recorder: Recorder,
}

impl ChildProcess for FakeHandle {
    fn send(&mut self, command: &Command) {
        self.child.commands.lock().unwrap().push(command.clone());
        if let Command::Lanes { lanes } = command {
            self.child.emit(Event::Lanes { lanes: lanes.iter().map(|lane| LaneLine { name: lane.name.clone(), health: LaneHealth::NoToken, in_flight: 0, stopped_paths: 0, path_gates: 0 }).collect() });
        }
        if *command == Command::Shutdown {
            self.recorder.note(format!("shutdown:{}", self.child.key));
            self.child.exit(0);
        }
    }

    fn terminate(&mut self) {
        self.child.exit(0);
    }

    fn kill(&mut self) {
        self.child.exit(137);
    }
}

struct FakeLauncher {
    recorder: Recorder,
    open_at: Option<KstTime>,
    spawned: Mutex<Vec<Arc<FakeChild>>>,
}

impl FakeLauncher {
    fn launched(&self) -> usize {
        self.spawned.lock().unwrap().len()
    }

    fn child(&self, key: &str) -> Arc<FakeChild> {
        self.spawned.lock().unwrap().iter().find(|child| child.key.as_str() == key).cloned().unwrap_or_else(|| panic!("{key} 자식이 없다"))
    }
}

impl Launcher for FakeLauncher {
    fn launch_query(&self) -> io::Result<Spawned> {
        let key = KeyName::parse("query-pool").unwrap();
        self.recorder.note(format!("launch:{key}"));
        let (events, messages) = mpsc::unbounded_channel();
        let child = Arc::new(FakeChild { key: key.clone(), commands: Mutex::default(), alive: AtomicBool::new(true), events });
        self.spawned.lock().unwrap().push(child.clone());
        child.emit(Event::Hello { key, pid: 900 });
        Ok(Spawned { pid: Some(900), process: Box::new(FakeHandle { child, recorder: self.recorder.clone() }), messages })
    }

    fn launch(&self, key: &KeyName) -> io::Result<Spawned> {
        self.recorder.note(format!("launch:{key}"));
        let (events, messages) = mpsc::unbounded_channel();
        let child = Arc::new(FakeChild { key: key.clone(), commands: Mutex::default(), alive: AtomicBool::new(true), events });
        let pid = 1000 + self.spawned.lock().unwrap().len() as u32;
        self.spawned.lock().unwrap().push(child.clone());
        child.emit(Event::Hello { key: key.clone(), pid });
        let beating = child.clone();
        tokio::spawn(async move {
            loop {
                sleep(Duration::from_secs(10)).await;
                if !beating.alive.load(Ordering::SeqCst) {
                    return;
                }
                beating.emit(Event::Heartbeat { frames: 50, bytes: 5000, state: SessionState::Live });
            }
        });
        if let Some(open_at) = self.open_at {
            let opening = child.clone();
            let clock = self.recorder.clock.clone();
            tokio::spawn(async move {
                clock.sleep_until(open_at).await;
                if opening.alive.load(Ordering::SeqCst) {
                    opening.emit(Event::MarketOpen { recv_ms: 0, values: serde_json::from_value(json!({"215": "3", "20": "090000"})).unwrap() });
                }
            });
        }
        Ok(Spawned { pid: Some(pid), process: Box::new(FakeHandle { child, recorder: self.recorder.clone() }), messages })
    }
}

pub(crate) enum Holidays {
    Listed(Vec<(u32, &'static str)>),
    Down,
}

struct FakeCredit {
    fails: bool,
    calls: Mutex<Vec<(String, String)>>,
}

impl CreditTransport for FakeCredit {
    fn fetch<'a>(&'a self, request: CreditRequest<'a>) -> BoxFuture<'a, Result<String, HolidayError>> {
        self.calls.lock().unwrap().push((request.begin.yyyymmdd(), request.service_key.expose().clone()));
        let reply = if self.fails {
            Err(HolidayError::HttpStatus(503))
        } else {
            Ok(format!(
                r#"{{"response":{{"header":{{"resultCode":"00"}},"body":{{"totalCount":1,"items":{{"item":[{{"basDt":"{PREVIOUS_DATE}","crdTrFingScrs":"19286252672661","crdTrFingKosdaq":"6108126873102"}}]}}}}}}}}"#
            ))
        };
        Box::pin(async move { reply })
    }
}

struct FakeHolidays {
    kind: Holidays,
    calls: Mutex<Vec<String>>,
}

impl HolidayTransport for FakeHolidays {
    fn fetch<'a>(&'a self, request: HolidayRequest<'a>) -> BoxFuture<'a, Result<String, HolidayError>> {
        self.calls.lock().unwrap().push(request.service_key.expose().clone());
        let reply = match &self.kind {
            Holidays::Down => Err(HolidayError::Unreachable),
            Holidays::Listed(holidays) => {
                let items: Vec<String> = holidays
                    .iter()
                    .filter(|(date, _)| *date / 10_000 == u32::from(request.year))
                    .map(|(date, name)| format!(r#"{{"dateKind":"01","dateName":"{name}","isHoliday":"Y","locdate":{date},"seq":1}}"#))
                    .collect();
                Ok(format!(
                    r#"{{"response":{{"header":{{"resultCode":"00","resultMsg":"NORMAL SERVICE."}},"body":{{"items":{{"item":[{}]}},"numOfRows":100,"pageNo":1,"totalCount":{}}}}}}}"#,
                    items.join(","),
                    items.len()
                ))
            }
        };
        Box::pin(async move { reply })
    }
}

struct RealFinalize {
    recorder: Recorder,
    hold: Duration,
    forced_exit: Option<i32>,
    runs: Mutex<Vec<Vec<String>>>,
    quote_backfill_runs: Mutex<Vec<Vec<String>>>,
    finished: AtomicUsize,
    done: Notify,
}

impl FinalizeRunner for RealFinalize {
    fn run(&self, arguments: Vec<String>) -> BoxFuture<'_, io::Result<i32>> {
        Box::pin(async move {
            self.recorder.note("finalize");
            self.runs.lock().unwrap().push(arguments.clone());
            sleep(self.hold).await;
            let code = match self.forced_exit {
                Some(code) => code,
                None => {
                    let code = tokio::task::spawn_blocking(move || collector::finalize::run(&arguments)).await.unwrap();
                    if format!("{code:?}") == format!("{:?}", ExitCode::SUCCESS) { 0 } else { 1 }
                }
            };
            self.finished.fetch_add(1, Ordering::SeqCst);
            self.done.notify_waiters();
            Ok(code)
        })
    }

    fn run_quotes_backfill(&self, arguments: Vec<String>) -> BoxFuture<'_, io::Result<i32>> {
        Box::pin(async move {
            self.recorder.note("quotes_backfill");
            self.quote_backfill_runs.lock().unwrap().push(arguments);
            sleep(self.hold).await;
            Ok(0)
        })
    }
}

pub(crate) struct Config {
    pub(crate) start: KstTime,
    pub(crate) holidays: Holidays,
    pub(crate) candles: Candles,
    pub(crate) open_at: Option<KstTime>,
    pub(crate) hold_finalize: Duration,
    pub(crate) forced_exit: Option<i32>,
    pub(crate) listing_fails: bool,
    pub(crate) sectors_fail: bool,
    pub(crate) outages: Vec<Outage>,
    pub(crate) turnover: Turnover,
    pub(crate) socket: bool,
    pub(crate) seed_history: bool,
    pub(crate) seed_today_raw: bool,
    pub(crate) schedule: ScheduleSettings,
    pub(crate) telegram: Option<AlertTelegram>,
    pub(crate) query_pool: bool,
    pub(crate) credit_fails: bool,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            start: at(7, 0, 0),
            holidays: Holidays::Listed(vec![(20261225, "기독탄신일")]),
            candles: Candles::Days(vec![20261112, 20261113, 20261116, 20261117, 20261118]),
            open_at: Some(at(9, 0, 0)),
            hold_finalize: Duration::ZERO,
            forced_exit: None,
            listing_fails: false,
            sectors_fail: false,
            outages: Vec::new(),
            turnover: Turnover::Today,
            socket: false,
            seed_history: true,
            seed_today_raw: true,
            schedule: ScheduleSettings::default(),
            telegram: None,
            query_pool: false,
            credit_fails: false,
        }
    }
}

pub(crate) struct Harness {
    pub(crate) folder: tempfile::TempDir,
    sockets: tempfile::TempDir,
    pub(crate) clock: Clock,
    pub(crate) recorder: Recorder,
    pub(crate) kiwoom: Arc<FakeKiwoom>,
    launcher: Arc<FakeLauncher>,
    holidays: Arc<FakeHolidays>,
    credit: Arc<FakeCredit>,
    finalizer: Arc<RealFinalize>,
    status: watch::Receiver<DaemonStatus>,
    stop: watch::Sender<bool>,
    done: tokio::task::JoinHandle<()>,
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn universe_json(date: u32, codes: &[&str]) -> String {
    let stocks: Vec<Value> =
        codes.iter().map(|code| json!({"code": code, "name": format!("가상{code}"), "market": "kospi", "kind": "common", "status": [], "registered": true})).collect();
    json!({"format_version": 1, "date": date, "fetched_at": format!("{} 07:20", date), "stocks": stocks, "warnings": [], "diff": {"added": [], "removed": [], "renamed": [], "halt_started": [], "halt_lifted": []}, "replaced": null}).to_string()
}

fn complete_json(date: u32, stocks: Value) -> String {
    json!({"format_version": 1, "date": date, "verify": {"passed": true}, "stocks": stocks}).to_string()
}

fn raw_frames(date: u32) -> Vec<u8> {
    let at_nine = domain::KstDate::parse_yyyymmdd(&date.to_string()).unwrap();
    let recv_ms = kst(at_nine, 9, 0, 0).unix() * 1000;
    let line = format!(r#"{{"recv_ms":{recv_ms},"msg":{}}}"#, json!({"trnm": "REAL", "data": [{"type": "0B", "item": "000010_AL", "values": {"10": "100"}}]}));
    zstd::encode_all(format!("{line}\n").as_bytes(), 3).unwrap()
}

fn write_raw_day(data: &Path, date: u32) {
    let folder = data.join("raw").join(date.to_string());
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("day.jsonl.zst"), raw_frames(date)).unwrap();
}

fn seed_history(data: &Path) {
    write(&data.join("universe").join(format!("{PREVIOUS_DATE}.json")), &universe_json(PREVIOUS_DATE, &PREVIOUS_CODES));
    write(
        &data.join("store").join(PREVIOUS_DATE.to_string()).join("complete.json"),
        &complete_json(PREVIOUS_DATE, json!([{"code": "000010", "messages": 900}, {"code": "000020", "messages": 100}])),
    );
    write(&data.join("store").join(FIRST_COMPLETE_DATE.to_string()).join("complete.json"), &complete_json(FIRST_COMPLETE_DATE, json!([])));
    write_raw_day(data, OLD_DATE);
    let old_raw_bytes = std::fs::metadata(data.join("raw").join(OLD_DATE.to_string()).join("day.jsonl.zst")).unwrap().len();
    write(
        &data.join("store").join(OLD_DATE.to_string()).join("complete.json"),
        &json!({"format_version": 1, "date": OLD_DATE, "verify": {"passed": true}, "raw_files": {"day.jsonl.zst": old_raw_bytes}, "stocks": []}).to_string(),
    );
    write(&data.join("store").join(OLD_DATE.to_string()).join("verify.json"), &json!({"passed": true, "lines": {"unfinalized": {"total": 0, "kinds": {}}}}).to_string());
}

impl Harness {
    fn start(config: Config) -> Harness {
        Harness::start_with(config, |_| {})
    }

    pub(crate) fn start_with(config: Config, prepare: impl FnOnce(&Path)) -> Harness {
        let folder = tempfile::tempdir().unwrap();
        let sockets = tempfile::Builder::new().prefix("vd").tempdir_in("/tmp").unwrap();
        let data = folder.path().join("data");
        if config.seed_history {
            seed_history(&data);
        }
        if config.seed_today_raw {
            write_raw_day(&data, DATE);
        }
        prepare(&data);
        write(&folder.path().join("holiday-key"), SERVICE_KEY);
        let clock = Clock::fake(config.start);
        let recorder = Recorder::new(clock.clone());
        let kiwoom = Arc::new(FakeKiwoom {
            recorder: recorder.clone(),
            outages: config.outages,
            after_close_from: at(20, 0, 0),
            candles: config.candles,
            listing_fails: config.listing_fails,
            sectors_fail: config.sectors_fail,
            turnover: config.turnover,
            quote_codes: Mutex::default(),
            issued: Mutex::default(),
            tokens: Arc::default(),
            token_latency: Mutex::default(),
            market_latency: Mutex::default(),
        });
        let launcher = Arc::new(FakeLauncher { recorder: recorder.clone(), open_at: config.open_at, spawned: Mutex::default() });
        let holidays = Arc::new(FakeHolidays { kind: config.holidays, calls: Mutex::default() });
        let credit = Arc::new(FakeCredit { fails: config.credit_fails, calls: Mutex::default() });
        let finalizer = Arc::new(RealFinalize { recorder: recorder.clone(), hold: config.hold_finalize, forced_exit: config.forced_exit, runs: Mutex::default(), quote_backfill_runs: Mutex::default(), finished: AtomicUsize::new(0), done: Notify::new() });
        let socket_path = sockets.path().join("run").join("supervise.sock");
        let daemon = Daemon::start(
            DaemonInputs {
                keys: active_keys(folder.path()),
                data_dir: data.clone(),
                supervisor: Settings { status_socket: config.socket.then_some(SocketSetting { path: socket_path, required: true }), ..Settings::default() },
                schedule: config.schedule,
                holiday_key_path: folder.path().join("holiday-key"),
            },
            DaemonInjected { launcher: launcher.clone(), transport: kiwoom.clone(), holidays: holidays.clone(), finalizer: finalizer.clone(), clock: clock.clone() },
        )
        .unwrap_or_else(|error| panic!("시작하지 못했다: {error}"))
        .with_telegram(config.telegram)
        .with_query_pool(config.query_pool)
        .with_credit(credit.clone());
        let status = daemon.status();
        let (stop, shutdown) = watch::channel(false);
        let done = tokio::spawn(daemon.run(shutdown));
        Harness { folder, sockets, clock, recorder, kiwoom, launcher, holidays, credit, finalizer, status, stop, done }
    }

    fn data(&self) -> PathBuf {
        self.folder.path().join("data")
    }

    fn socket(&self) -> PathBuf {
        self.sockets.path().join("run").join("supervise.sock")
    }

    pub(crate) async fn until(&self, time: KstTime) {
        self.clock.sleep_until(time).await;
        for _ in 0..3 {
            sleep(Duration::from_millis(1)).await;
        }
    }

    async fn until_journal_event(&self, event: &str) {
        let path = journal_path(&self.data(), DATE);
        let mut last_len = None;
        for _ in 0..4_000 {
            let len = std::fs::metadata(&path).ok().map(|meta| meta.len());
            if len != last_len {
                last_len = len;
                if !self.journal_of(event).is_empty() {
                    return;
                }
            }
            sleep(Duration::from_secs(60)).await;
        }
        let recorded: Vec<Value> = self.journal().into_iter().map(|record| record["event"].clone()).collect();
        panic!("{event} 기록이 일지에 오지 않았다: 일지 {recorded:?}, 경보 {:?}", self.status_now().alerts);
    }

    async fn until_finalize_finished(&self, runs: usize) {
        loop {
            let notified = self.finalizer.done.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.finalizer.finished.load(Ordering::SeqCst) >= runs {
                sleep(Duration::from_secs(1)).await;
                return;
            }
            if self.done.is_finished() {
                panic!("finalize가 끝나기 전에 데몬이 종료됐다");
            }
            notified.await;
        }
    }

    fn journal(&self) -> Vec<Value> {
        let text = std::fs::read_to_string(journal_path(&self.data(), DATE)).unwrap_or_default();
        text.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }

    pub(crate) fn journal_of(&self, event: &str) -> Vec<Value> {
        self.journal().into_iter().filter(|record| record["event"] == event).collect()
    }

    pub(crate) fn status_now(&self) -> DaemonStatus {
        self.status.borrow().clone()
    }

    fn alert_kinds(&self) -> Vec<String> {
        self.status_now().alerts.iter().map(|alert| serde_json::to_value(alert.kind).unwrap().as_str().unwrap().to_owned()).collect()
    }

    fn complete(&self) -> Value {
        let path = self.data().join("store").join(DATE.to_string()).join("complete.json");
        serde_json::from_slice(&std::fs::read(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))).unwrap()
    }

    fn complete_exists(&self) -> bool {
        self.data().join("store").join(DATE.to_string()).join("complete.json").is_file()
    }

    pub(crate) fn finalize_runs(&self) -> (usize, usize) {
        (self.finalizer.runs.lock().unwrap().len(), self.finalizer.finished.load(Ordering::SeqCst))
    }

    pub(crate) async fn stop(&mut self) {
        self.stop.send(true).unwrap();
        timeout(Duration::from_secs(120), &mut self.done).await.expect("데몬이 끝나지 않았다").unwrap();
    }

    pub(crate) async fn finish(mut self) {
        self.stop().await;
    }
}

type SeededPlan = (Vec<u8>, std::time::SystemTime);

fn between(times: &[KstTime], from: KstTime, until: KstTime) -> bool {
    !times.is_empty() && times.iter().all(|time| *time >= from && *time < until)
}

fn minute_after(time: KstTime) -> KstTime {
    time.plus_secs(60)
}

#[tokio::test(start_paused = true)]
async fn a_weekday_runs_every_stage_in_order_and_ends_with_the_complete_file() {
    let harness = Harness::start(Config::default());
    harness.until(at(7, 19, 0)).await;
    assert_eq!(harness.status_now().phase, DayPhase::OffHours);
    assert_eq!((harness.kiwoom.calls(), harness.recorder.count("au10001")), (3, 3), "07:00에 떠서 놓친 06:00 재발급만 한다");
    assert!(!harness.data().join("plan").join(format!("{DATE}.json")).exists());

    harness.until(at(7, 34, 0)).await;
    let list_calls = harness.recorder.times_of("ka10099");
    assert!(between(&list_calls, at(7, 20, 0), minute_after(at(7, 20, 0))), "{list_calls:?}");
    assert!(harness.data().join("universe").join(format!("{DATE}.json")).is_file());
    assert!(!harness.data().join("plan").join(format!("{DATE}.json")).exists());
    assert_eq!(harness.launcher.launched(), 0);

    harness.until(at(7, 36, 0)).await;
    let plan = read_plan(&harness.data(), DATE).unwrap();
    assert!(plan.created_at.starts_with("2026-11-18T07:35:"), "{}", plan.created_at);
    let mut loads: Vec<u64> = plan.keys.iter().filter(|key| key.role == KeyRole::Collecting).map(|key| key.load).collect();
    loads.sort_unstable();
    assert_eq!(loads, [100, 900], "전날 complete.json의 메시지 수가 부하로 들어간다");
    assert_eq!(harness.launcher.launched(), 0);

    harness.until(at(7, 56, 0)).await;
    let launches: Vec<KstTime> = harness.recorder.labels_starting_with("launch:").into_iter().map(|(time, _)| time).collect();
    assert_eq!(launches.len(), 3);
    assert!(between(&launches, at(7, 55, 0), minute_after(at(7, 55, 0))), "{launches:?}");
    assert!(!harness.launcher.child("collect-01").commands.lock().unwrap().is_empty());
    let registered: usize = ["collect-01", "collect-02"]
        .iter()
        .map(|key| harness.launcher.child(key).commands.lock().unwrap().iter().filter(|command| matches!(command, Command::Register(_))).count())
        .sum();
    assert!(registered > 0, "자식에게 등록 명령이 간다");
    assert_eq!(harness.status_now().phase, DayPhase::Collecting);
    assert_eq!(harness.kiwoom.issue_times("spare-01").len(), 1, "아침에 받은 토큰을 목록과 Supervisor가 다시 쓴다");

    harness.until(at(9, 5, 0)).await;
    let seen = harness.journal_of("market_open_seen");
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0]["deadline"], stamp(at(9, 10, 0)));
    assert!(harness.journal_of("market_open_missing").is_empty());

    harness.until(at(20, 4, 0)).await;
    assert_eq!(harness.recorder.count("shutdown:collect-01"), 0);
    harness.until(at(20, 5, 30)).await;
    for key in ["collect-01", "collect-02", "spare-01"] {
        let times = harness.recorder.times_of(&format!("shutdown:{key}"));
        assert!(between(&times, at(20, 5, 0), at(20, 5, 30)), "{key}: {times:?}");
    }
    assert!(harness.data().join("universe").join(format!("{DATE}.after.json")).is_file());
    let after_close_lists = harness.recorder.times_of("ka10099");
    assert_eq!(after_close_lists.len(), 4, "아침 두 번(코스피·코스닥)과 마감 뒤 두 번");
    assert!(after_close_lists[2] >= at(20, 5, 0));

    harness.until_finalize_finished(1).await;
    let index_calls = harness.recorder.times_of("ka20006");
    assert_eq!(index_calls.len(), 1);
    assert!(index_calls[0] >= after_close_lists[3], "지수 일봉 대조는 마감 뒤 목록 다음이다");
    harness.until(at(20, 7, 0)).await;
    let reissue: Vec<(KstTime, KstTime)> = ["collect-01", "collect-02", "spare-01"]
        .iter()
        .map(|key| {
            let times = harness.kiwoom.issue_times(key);
            assert_eq!(times.len(), 2, "{key}는 아침에 한 번, 마감 뒤 한 번 받는다: {times:?}");
            (times[0], times[1])
        })
        .collect();
    assert!(reissue[0].1 >= at(20, 5, 0) && reissue[0].1 < minute_after(at(20, 5, 0)), "{reissue:?}");
    for pair in reissue.windows(2) {
        let gap = pair[1].1.unix() - pair[0].1.unix();
        assert!((30..=31).contains(&gap), "재발급 간격 {gap}초");
    }
    let finalize_times = harness.recorder.times_of("finalize");
    assert_eq!(finalize_times.len(), 1);
    assert!(finalize_times[0] < reissue[2].1, "정리는 재발급을 기다리지 않는다");

    let arguments = harness.finalizer.runs.lock().unwrap()[0].clone();
    assert!(arguments.windows(2).any(|pair| pair == ["--date", "20261118"]) && arguments.contains(&"--prune".to_owned()), "{arguments:?}");
    assert!(arguments.windows(2).any(|pair| pair == ["--threads", "2"]));

    let complete = harness.complete();
    assert_eq!(complete["observation"]["judgment"]["verdict"], "observed");
    assert_eq!(complete["observation"]["judgment"]["treated_as"], "observed");
    assert_eq!(complete["observation"]["market_open"]["state"], "seen");
    assert_eq!(complete["observation"]["index_check"]["result"], "agrees");
    assert!(!harness.data().join("raw").join(OLD_DATE.to_string()).exists(), "정리가 끝난 옛 원문은 지운다");
    assert!(harness.data().join("raw").join(DATE.to_string()).exists(), "그날 원문은 보존 기간 안이라 남는다");
    assert_eq!(harness.status_now().phase, DayPhase::OffHours);

    let events: Vec<String> = harness.journal().iter().map(|record| record["event"].as_str().unwrap().to_owned()).collect();
    let position = |name: &str| events.iter().position(|event| event == name).unwrap_or_else(|| panic!("{name}이 사건 기록에 없다: {events:?}"));
    assert!(position("observation_judged") < position("child_started"));
    assert!(position("child_started") < position("market_open_seen"));
    assert!(position("market_open_seen") < position("index_checked"));
    assert_eq!(events.iter().filter(|event| *event == "token_issued").count(), 6, "{events:?}");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn the_morning_judgment_is_followed_by_the_credit_balance_in_the_shared_ledger() {
    let harness = Harness::start(Config::default());
    harness.until(at(7, 34, 0)).await;
    assert_eq!(*harness.credit.calls.lock().unwrap(), vec![("20211101".to_owned(), SERVICE_KEY.to_owned())]);
    let ledger = std::fs::read_to_string(harness.data().join("shared").join("market-credit-days").join("days.jsonl")).unwrap();
    let rows: Vec<Value> = ledger.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(rows, vec![json!({"day": "2026-11-17", "market": "kospi", "balance_eok": 192_863}), json!({"day": "2026-11-17", "market": "kosdaq", "balance_eok": 61_081})]);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_credit_balance_only_alerts_and_the_morning_goes_on() {
    let failing = Harness::start(Config { credit_fails: true, ..Config::default() });
    failing.until(at(7, 36, 0)).await;
    assert!(failing.data().join("universe").join(format!("{DATE}.json")).is_file());
    assert!(read_plan(&failing.data(), DATE).is_ok());
    let alerts = failing.status_now().alerts;
    assert!(alerts.iter().any(|alert| alert.message.contains("신용융자 잔고를 받지 못했습니다") && alert.message.contains("HTTP 503")), "{alerts:?}");
    failing.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_holiday_runs_no_stage_and_the_status_shows_why() {
    let harness = Harness::start(Config { holidays: Holidays::Listed(vec![(20261118, "임시공휴일")]), ..Config::default() });
    harness.until(at(7, 25, 0)).await;
    harness.until(at(20, 30, 0)).await;
    assert_eq!(harness.launcher.launched(), 0);
    assert_eq!(harness.kiwoom.calls(), harness.recorder.count("au10001"), "토큰 재발급 말고는 키움을 부르지 않는다");
    assert_eq!(harness.finalizer.runs.lock().unwrap().len(), 0);
    assert!(!harness.data().join("plan").join(format!("{DATE}.json")).exists());
    assert!(!harness.data().join("universe").join(format!("{DATE}.json")).exists());
    let status = harness.status_now();
    assert_eq!(status.phase, DayPhase::OffHours);
    let observation = status.observation_day.expect("근거가 보인다");
    assert_eq!(serde_json::to_value(observation.verdict).unwrap(), "not_observed");
    assert!(observation.reasons.iter().any(|reason| reason.contains("임시공휴일")), "{:?}", observation.reasons);
    let judged = harness.journal_of("observation_judged");
    assert_eq!(judged.len(), 1);
    assert_eq!((judged[0]["verdict"].as_str(), judged[0]["treated_as"].as_str()), (Some("closed"), Some("closed")));
    harness.finish().await;
}

fn assert_reissued_once_each_in_rounds(harness: &Harness, rounds: &[KstTime]) {
    let by_key: Vec<Vec<KstTime>> = ["collect-01", "collect-02", "spare-01"]
        .iter()
        .map(|key| {
            let times = harness.kiwoom.issue_times(key);
            assert_eq!(times.len(), rounds.len(), "{key}: {times:?}");
            times
        })
        .collect();
    for (round, &start) in rounds.iter().enumerate() {
        let times: Vec<KstTime> = by_key.iter().map(|times| times[round]).collect();
        assert!(times[0] >= start && times[0] < minute_after(start), "{times:?}");
        for pair in times.windows(2) {
            assert_eq!(pair[1].unix() - pair[0].unix(), 30, "재발급은 키마다 엇갈린다: {times:?}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_holiday_still_reissues_every_token_at_the_close_time() {
    let harness = Harness::start(Config { holidays: Holidays::Listed(vec![(20261118, "임시공휴일")]), ..Config::default() });
    harness.until(at(20, 4, 0)).await;
    assert_eq!((harness.kiwoom.calls(), harness.recorder.count("au10002")), (3, 0), "07:00에 떠서 놓친 06:00 재발급만 했고 폐기할 토큰은 없었다");
    harness.until(at(20, 7, 0)).await;
    assert_reissued_once_each_in_rounds(&harness, &[at(7, 0, 0), at(20, 5, 0)]);
    assert_eq!(harness.journal_of("token_issued").len(), 6);
    assert_eq!((harness.kiwoom.calls(), harness.recorder.count("au10002")), (6, 3));
    assert!(harness.status_now().alerts.is_empty(), "{:?}", harness.status_now().alerts);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_day_whose_journal_cannot_open_still_reissues_every_token() {
    let harness = Harness::start_with(Config { holidays: Holidays::Listed(vec![(20261118, "임시공휴일")]), ..Config::default() }, |data| {
        std::fs::create_dir_all(journal_path(data, DATE)).unwrap();
    });
    harness.until(at(20, 7, 0)).await;
    assert_reissued_once_each_in_rounds(&harness, &[at(7, 0, 0), at(20, 5, 0)]);
    assert!(harness.status_now().alerts.iter().any(|alert| alert.message.contains("사건 기록 파일")), "{:?}", harness.status_now().alerts);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_weekend_day_still_reissues_every_token_at_the_close_time() {
    let saturday = KstDate::new(2026, 11, 21).unwrap();
    let harness = Harness::start(Config { start: kst(saturday, 7, 0, 0), seed_history: false, ..Config::default() });
    harness.until(kst(saturday, 20, 4, 0)).await;
    assert_eq!((harness.kiwoom.calls(), harness.recorder.count("au10002")), (3, 0));
    harness.until(kst(saturday, 20, 7, 0)).await;
    assert_reissued_once_each_in_rounds(&harness, &[kst(saturday, 7, 0, 0), kst(saturday, 20, 5, 0)]);
    assert_eq!((harness.kiwoom.calls(), harness.recorder.count("au10002")), (6, 3));
    assert_eq!(harness.launcher.launched(), 0);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn an_unknown_judgment_runs_as_an_observation_day_with_an_alert_and_the_reason() {
    let harness = Harness::start(Config { holidays: Holidays::Down, ..Config::default() });
    harness.until(at(7, 56, 0)).await;
    assert_eq!(harness.launcher.launched(), 3, "모르면 관측일로 보고 돈다");
    let status = harness.status_now();
    assert!(harness.alert_kinds().contains(&"observation_unknown".to_owned()), "{:?}", status.alerts);
    let observation = status.observation_day.unwrap();
    assert_eq!(serde_json::to_value(observation.verdict).unwrap(), "unknown");
    assert_eq!(observation.reasons.last().map(String::as_str), Some("관측일로 보고 돌린다"));
    let alert = status.alerts.iter().find(|alert| serde_json::to_value(alert.kind).unwrap() == "observation_unknown").unwrap();
    assert!(alert.message.contains("특일정보"), "{}", alert.message);
    let judged = harness.journal_of("observation_judged");
    assert_eq!((judged[0]["verdict"].as_str(), judged[0]["treated_as"].as_str()), (Some("unknown"), Some("observed")));
    assert_eq!(judged[0]["open_minute"], Value::Null);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_missing_market_open_alerts_at_the_deadline_and_reaches_the_complete_file() {
    let harness = Harness::start(Config { open_at: None, ..Config::default() });
    harness.until(at(9, 9, 0)).await;
    assert!(!harness.alert_kinds().contains(&"market_open_missing".to_owned()));
    harness.until(at(9, 11, 0)).await;
    assert!(harness.alert_kinds().contains(&"market_open_missing".to_owned()));
    let missing = harness.journal_of("market_open_missing");
    assert_eq!(missing.len(), 1);
    assert_eq!(missing[0]["deadline"], stamp(at(9, 10, 0)));
    let alert = harness.status_now().alerts.into_iter().find(|alert| serde_json::to_value(alert.kind).unwrap() == "market_open_missing").unwrap();
    assert!(alert.at.starts_with("2026-11-18T09:10:"), "{}", alert.at);
    harness.until_finalize_finished(1).await;
    let complete = harness.complete();
    assert_eq!(complete["observation"]["market_open"]["state"], "missing");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_closing_zero_s_deadline_follows_a_changed_open_time() {
    let harness = Harness::start_with(Config { open_at: None, ..Config::default() }, |data| {
        write(
            &data.join("calendar").join("overrides.json"),
            r#"{"version":1,"days":[{"kind":"open_at","date":20261118,"time":"10:00","reason":"수능일"}]}"#,
        );
    });
    harness.until(at(9, 30, 0)).await;
    assert!(!harness.alert_kinds().contains(&"market_open_missing".to_owned()), "개장이 10:00이라 09:10에는 경보가 없다");
    harness.until(at(10, 11, 0)).await;
    let missing = harness.journal_of("market_open_missing");
    assert_eq!(missing.len(), 1);
    assert_eq!(missing[0]["deadline"], stamp(at(10, 10, 0)));
    assert_eq!(harness.journal_of("observation_judged")[0]["open_minute"], 600);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_zero_s_that_arrives_at_the_changed_open_time_is_seen_before_the_changed_deadline() {
    let harness = Harness::start_with(Config { open_at: Some(at(10, 0, 0)), ..Config::default() }, |data| {
        write(
            &data.join("calendar").join("overrides.json"),
            r#"{"version":1,"days":[{"kind":"open_at","date":20261118,"time":"10:00","reason":"수능일"}]}"#,
        );
    });
    harness.until(at(10, 12, 0)).await;
    let seen = harness.journal_of("market_open_seen");
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0]["deadline"], stamp(at(10, 10, 0)));
    assert!(harness.journal_of("market_open_missing").is_empty());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn an_index_without_todays_candle_alerts_a_mismatch_and_reaches_the_complete_file() {
    let harness = Harness::start(Config { candles: Candles::Days(vec![20261112, 20261113, 20261116, 20261117]), ..Config::default() });
    harness.until_journal_event("index_checked").await;
    harness.until_finalize_finished(1).await;
    assert!(harness.alert_kinds().contains(&"index_mismatch".to_owned()), "{:?}", harness.status_now().alerts);
    let checked = harness.journal_of("index_checked");
    assert_eq!(checked.len(), 1);
    assert_eq!(checked[0]["result"], "disagrees");
    assert_eq!(checked[0]["mismatch"], "observed_without_index_candle");
    let complete = harness.complete();
    assert_eq!(complete["observation"]["index_check"]["result"], "disagrees");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_index_request_is_recorded_as_failed_and_the_day_goes_on() {
    let harness = Harness::start(Config { candles: Candles::Failing, ..Config::default() });
    harness.until_journal_event("index_checked").await;
    harness.until_finalize_finished(1).await;
    let checked = harness.journal_of("index_checked");
    assert_eq!(checked[0]["result"], "failed");
    assert!(harness.alert_kinds().contains(&"stage_failed".to_owned()));
    assert!(harness.complete_exists(), "대조가 실패해도 정리는 이어 간다");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_maintenance_answer_to_the_index_request_is_not_recorded_and_the_day_goes_on() {
    let outage = Outage { api: "ka20006", from: at(20, 0, 0), until: at(23, 0, 0) };
    let harness = Harness::start(Config { outages: vec![outage], ..Config::default() });
    harness.until_finalize_finished(1).await;
    assert!(harness.journal_of("index_checked").is_empty(), "상류 응답 없음은 그날의 대조 결과로 굳히지 않는다");
    assert!(harness.alert_kinds().contains(&"stage_failed".to_owned()));
    assert!(harness.status_now().alerts.iter().all(|alert| !alert.message.contains("점검") && !alert.message.contains("장애")), "{:?}", harness.status_now().alerts);
    assert!(harness.complete_exists(), "대조가 비어도 정리는 이어 간다");
    assert_eq!(harness.complete()["observation"]["index_check"]["result"], "not_recorded");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_morning_whose_token_cannot_be_issued_goes_on_with_the_previous_list() {
    let outage = Outage { api: "au10001", from: at(7, 0, 0), until: at(7, 50, 0) };
    let harness = Harness::start(Config { outages: vec![outage], ..Config::default() });
    harness.until(at(7, 56, 0)).await;
    assert_eq!(harness.recorder.count("ka10099"), 0, "토큰이 없어 목록을 부르지 못했다");
    let universe: Value = serde_json::from_slice(&std::fs::read(harness.data().join("universe").join(format!("{DATE}.json"))).unwrap()).unwrap();
    assert_eq!(universe["replaced"]["reason"], "upstream_down");
    assert_eq!(universe["replaced"]["source_date"], PREVIOUS_DATE);
    assert_eq!(universe["stocks"].as_array().unwrap().len(), PREVIOUS_CODES.len());
    assert!(read_plan(&harness.data(), DATE).is_ok(), "이전 목록으로 계획을 세운다");
    assert_eq!(harness.launcher.launched(), 3, "그날 수신이 이어진다");
    let alerts = harness.status_now().alerts;
    assert!(alerts.iter().any(|alert| alert.message.starts_with("종목 목록: 원천이 응답하지 않아")), "{alerts:?}");
    harness.until_finalize_finished(1).await;
    assert!(harness.complete_exists());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_morning_whose_listing_gets_a_maintenance_answer_goes_on_with_the_previous_list() {
    let outage = Outage { api: "ka10099", from: at(7, 0, 0), until: at(7, 50, 0) };
    let harness = Harness::start(Config { outages: vec![outage], ..Config::default() });
    harness.until(at(7, 56, 0)).await;
    let universe: Value = serde_json::from_slice(&std::fs::read(harness.data().join("universe").join(format!("{DATE}.json"))).unwrap()).unwrap();
    assert_eq!(universe["replaced"]["reason"], "upstream_down");
    assert!(harness.data().join("universe").join(format!("{DATE}.rejected.json")).is_file());
    assert!(read_plan(&harness.data(), DATE).is_ok());
    assert_eq!(harness.launcher.launched(), 3);
    harness.until_finalize_finished(1).await;
    assert!(harness.data().join("universe").join(format!("{DATE}.after.json")).is_file(), "마감 뒤 목록은 응답이 돌아온 뒤라 받는다");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_started_at_eleven_keeps_the_existing_plan_and_launches_at_once() {
    let folder_plan: Arc<Mutex<Option<SeededPlan>>> = Arc::default();
    let seeded = folder_plan.clone();
    let harness = Harness::start_with(Config { start: at(11, 0, 0), ..Config::default() }, move |data| {
        write_plan(data, &day_plan()).unwrap();
        let path = data.join("plan").join(format!("{DATE}.json"));
        *seeded.lock().unwrap() = Some((std::fs::read(&path).unwrap(), std::fs::metadata(&path).unwrap().modified().unwrap()));
    });
    harness.until(at(11, 1, 0)).await;
    let launches: Vec<KstTime> = harness.recorder.labels_starting_with("launch:").into_iter().map(|(time, _)| time).collect();
    assert_eq!(launches.len(), 3);
    assert!(between(&launches, at(11, 0, 0), at(11, 0, 30)), "{launches:?}");
    let path = harness.data().join("plan").join(format!("{DATE}.json"));
    let (bytes, modified) = folder_plan.lock().unwrap().clone().unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), bytes, "계획 파일을 다시 쓰지 않는다");
    assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), modified);
    assert_eq!(harness.recorder.count("ka10099"), 0, "계획이 있으면 목록도 다시 받지 않는다");
    assert_eq!(harness.journal_of("market_open_not_checked").len(), 1, "개장 뒤에 떠서 0s를 대조하지 않는다");
    assert!(!harness.alert_kinds().contains(&"market_open_missing".to_owned()));
    harness.until(at(20, 30, 0)).await;
    assert!(harness.alert_kinds().iter().all(|kind| kind != "market_open_missing"));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_started_after_the_close_without_a_complete_file_finalizes_first_and_collects_nothing() {
    let harness = Harness::start_with(Config { start: at(21, 0, 0), ..Config::default() }, |data| {
        write(&data.join("universe").join(format!("{DATE}.json")), &universe_json(DATE, &MORNING_CODES));
    });
    harness.until_finalize_finished(1).await;
    assert_eq!(harness.launcher.launched(), 0);
    assert!(!harness.data().join("plan").join(format!("{DATE}.json")).exists(), "계획을 만들지 않는다");
    assert!(harness.recorder.count("ka10099") > 0);
    assert_eq!(harness.recorder.count("ka20006"), 1);
    assert!(harness.recorder.count("ka10095") > 0);
    assert!(harness.recorder.count("au10001") > 0);
    assert!(collector::universe::after_close_path(&harness.data(), DATE).is_file());
    assert!(collector::turnover::turnover_path(&harness.data(), DATE).is_file());
    let checked = harness.journal_of("index_checked");
    assert_eq!(checked.len(), 1);
    assert_eq!(checked[0]["result"], "agrees");
    let finalize_at = harness.recorder.times_of("finalize")[0];
    assert!(harness.recorder.times_of("ka20006")[0] <= finalize_at);
    assert!(harness.recorder.times_of("au10001").iter().all(|time| *time <= finalize_at));
    assert_eq!(harness.finalizer.runs.lock().unwrap().len(), 1);
    assert!(harness.complete_exists());
    assert_eq!(harness.complete()["observation"]["index_check"]["result"], "agrees");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_restarted_after_close_skips_completed_after_close_work_and_only_finalizes() {
    let harness = Harness::start_with(Config { start: at(21, 0, 0), ..Config::default() }, |data| {
        write(&data.join("universe").join(format!("{DATE}.json")), &universe_json(DATE, &MORNING_CODES));
        write(&collector::universe::after_close_path(data, DATE), r#"{"format_version":1,"date":20261118}"#);
        write(&collector::turnover::turnover_path(data, DATE), r#"{"format_version":1,"date":20261118,"traded_million_won":{}}"#);
        write(
            &journal_path(data, DATE),
            &format!("{}\n", json!({"v": 1, "at": stamp(at(20, 6, 0)), "event": "index_checked", "result": "agrees", "mismatch": null, "detail": null})),
        );
        let root = data.parent().unwrap();
        let issued_at = at(20, 6, 0).unix();
        for key in active_keys(root) {
            let lock = broker_io::instance::InstanceLock::acquire(&key.lock_path).unwrap();
            let file = broker_io::kiwoom::token_file::TokenFile::new(key.token_path, &lock);
            let saved = broker_io::kiwoom::token_file::Saved {
                credential: Some(key.identity.app_key_hash),
                token: Some(broker_io::kiwoom::token_file::SavedToken {
                    value: format!("FAKE-TOKEN-postclose-{}", key.identity.name),
                    expires_dt: "20991231000000".to_owned(),
                    issued_at,
                }),
                last_request_at: issued_at,
                disconnected: None,
                auth_block: None,
            };
            file.save(&saved).unwrap();
        }
    });
    harness.until_finalize_finished(1).await;
    assert_eq!(harness.launcher.launched(), 0);
    assert_eq!(harness.recorder.count("au10001"), 0);
    assert_eq!(harness.recorder.count("ka10099"), 0);
    assert_eq!(harness.recorder.count("ka10095"), 0);
    assert_eq!(harness.recorder.count("ka20006"), 0);
    assert_eq!(harness.finalizer.runs.lock().unwrap().len(), 1);
    assert!(harness.complete_exists());
    assert_eq!(harness.complete()["observation"]["index_check"]["result"], "agrees");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_recovers_interrupted_store_and_quote_swaps_on_startup() {
    let harness = Harness::start_with(Config { start: at(21, 0, 0), ..Config::default() }, |data| {
        write(&data.join("store").join(DATE.to_string()).join("complete.json"), &complete_json(DATE, json!([])));
        write(
            &data.join("store").join("20261116.old-100").join("complete.json"),
            &complete_json(20261116, json!([])),
        );
        write(
            &data.join("shared").join("quote-minutes").join("20261116.old-100").join("005930.json.gz"),
            "recovered",
        );
    });
    harness.until(at(21, 1, 0)).await;
    assert!(harness.data().join("store").join("20261116").join("complete.json").is_file());
    assert!(!harness.data().join("store").join("20261116.old-100").exists());
    assert_eq!(
        std::fs::read_to_string(harness.data().join("shared").join("quote-minutes").join("20261116").join("005930.json.gz")).unwrap(),
        "recovered",
    );
    assert!(!harness.data().join("shared").join("quote-minutes").join("20261116.old-100").exists());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_started_after_the_close_with_a_complete_file_only_reissues_tokens() {
    let harness = Harness::start_with(Config { start: at(21, 0, 0), ..Config::default() }, |data| {
        write(&data.join("store").join(DATE.to_string()).join("complete.json"), &complete_json(DATE, json!([])));
    });
    let before = std::fs::read(harness.data().join("store").join(DATE.to_string()).join("complete.json")).unwrap();
    harness.until(at(23, 0, 0)).await;
    assert_eq!(harness.launcher.launched(), 0);
    assert_reissued_once_each_in_rounds(&harness, &[at(21, 0, 0)]);
    assert_eq!(harness.kiwoom.calls(), 3);
    assert_eq!(harness.finalizer.runs.lock().unwrap().len(), 0);
    assert_eq!(harness.holidays.calls.lock().unwrap().len(), 0);
    assert_eq!(std::fs::read(harness.data().join("store").join(DATE.to_string()).join("complete.json")).unwrap(), before);
    assert_eq!(harness.status_now().phase, DayPhase::OffHours);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_started_after_the_close_without_a_credit_ledger_fills_it_before_the_next_morning() {
    let harness = Harness::start_with(Config { start: at(21, 0, 0), ..Config::default() }, |data| {
        write(&data.join("store").join(DATE.to_string()).join("complete.json"), &complete_json(DATE, json!([])));
    });
    harness.until(at(21, 1, 0)).await;
    assert_eq!(*harness.credit.calls.lock().unwrap(), vec![("20211101".to_owned(), SERVICE_KEY.to_owned())]);
    assert!(harness.data().join("shared").join("market-credit-days").join("days.jsonl").is_file());
    harness.finish().await;

    let restarted = Harness::start_with(Config { start: at(21, 0, 0), ..Config::default() }, |data| {
        write(&data.join("store").join(DATE.to_string()).join("complete.json"), &complete_json(DATE, json!([])));
        write(&data.join("shared").join("market-credit-days").join("days.jsonl"), "");
    });
    restarted.until(at(21, 1, 0)).await;
    assert!(restarted.credit.calls.lock().unwrap().is_empty());
    restarted.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_supervisor_started_after_its_end_time_launches_nothing_and_asks_for_no_token() {
    let folder = tempfile::tempdir().unwrap();
    let clock = Clock::fake(at(21, 0, 0));
    let recorder = Recorder::new(clock.clone());
    let kiwoom = Arc::new(FakeKiwoom {
        recorder: recorder.clone(),
        outages: Vec::new(),
        after_close_from: at(20, 0, 0),
        candles: Candles::Failing,
        listing_fails: false,
        sectors_fail: false,
        turnover: Turnover::Today,
        quote_codes: Mutex::default(),
        issued: Mutex::default(),
        tokens: Arc::default(),
        token_latency: Mutex::default(),
        market_latency: Mutex::default(),
    });
    let launcher = Arc::new(FakeLauncher { recorder: recorder.clone(), open_at: None, spawned: Mutex::default() });
    let supervisor = Supervisor::start(
        Inputs { plan: day_plan(), keys: active_keys(folder.path()), data_dir: folder.path().join("data"), settings: Settings::default() },
        Injected { launcher: launcher.clone(), transport: kiwoom.clone(), clock },
    )
    .unwrap_or_else(|error| panic!("시작하지 못했다: {error}"));
    let (_stop, shutdown) = watch::channel(false);
    timeout(Duration::from_secs(5), supervisor.run(shutdown)).await.expect("마감 뒤에 뜬 Supervisor는 곧장 끝난다");
    assert_eq!(launcher.launched(), 0);
    assert_eq!(kiwoom.calls(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_listing_failure_without_a_fallback_skips_the_day_with_an_alert() {
    let harness = Harness::start_with(Config { listing_fails: true, seed_history: false, ..Config::default() }, |_| {});
    harness.until(at(20, 30, 0)).await;
    assert_eq!(harness.launcher.launched(), 0);
    assert!(!harness.data().join("plan").join(format!("{DATE}.json")).exists());
    assert!(harness.alert_kinds().contains(&"stage_failed".to_owned()), "{:?}", harness.status_now().alerts);
    assert_eq!(harness.status_now().phase, DayPhase::OffHours);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_finalize_is_alerted_and_not_retried_the_same_day() {
    let harness = Harness::start(Config { forced_exit: Some(1), ..Config::default() });
    harness.until_finalize_finished(1).await;
    harness.until(at(23, 0, 0)).await;
    assert_eq!(harness.finalizer.runs.lock().unwrap().len(), 1);
    assert!(harness.alert_kinds().contains(&"stage_failed".to_owned()));
    assert!(!harness.complete_exists());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_finalize_that_exits_with_3_alerts_about_the_quotes() {
    let harness = Harness::start(Config { forced_exit: Some(3), ..Config::default() });
    harness.until_finalize_finished(1).await;
    assert!(harness.status_now().alerts.iter().any(|alert| alert.message.contains("분 호가")), "{:?}", harness.status_now().alerts);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn the_next_day_finalizes_a_day_whose_finalize_failed() {
    let harness = Harness::start(Config { forced_exit: Some(1), holidays: Holidays::Listed(vec![(20261119, "임시공휴일")]), ..Config::default() });
    harness.until_finalize_finished(1).await;
    harness.until(kst(KstDate::new(2026, 11, 19).unwrap(), 0, 5, 0)).await;
    harness.until_finalize_finished(2).await;
    let runs = harness.finalizer.runs.lock().unwrap().clone();
    assert!(runs[1].windows(2).any(|pair| pair == ["--date", "20261118"]), "{runs:?}");
    harness.finish().await;
}

fn prune_log_of(data: &Path, date: u32) -> Value {
    let text = std::fs::read_to_string(data.join("store").join("prune.log.jsonl")).unwrap_or_default();
    text.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()).find(|line| line["date"] == json!(date)).unwrap_or_else(|| panic!("{date}의 지우기 기록이 없다: {text}"))
}

fn daemon_arguments(extra: &[&str]) -> Vec<String> {
    ["--keys", "somewhere"].iter().chain(extra).map(|argument| (*argument).to_owned()).collect()
}

fn exit_code_text(code: ExitCode) -> String {
    format!("{code:?}")
}

#[test]
fn supervise_retention_options_reach_the_finalize_arguments_and_bad_values_exit_with_2() {
    let schedule = schedule_from_arguments(&daemon_arguments(&["--keep-early", "20", "--keep", "3", "--early-period", "5"])).unwrap();
    assert_eq!(schedule.retention, RetentionSettings { early_keep: 20.try_into().unwrap(), steady_keep: 3.try_into().unwrap(), early_period: 5 });
    assert_eq!(schedule_from_arguments(&daemon_arguments(&[])).unwrap().retention, RetentionSettings::default());
    for bad in [&["--keep-early", "0"][..], &["--keep", "0"], &["--keep", "x"], &["--early-period", "-1"], &["--early-period", ""]] {
        assert!(schedule_from_arguments(&daemon_arguments(bad)).is_err(), "{bad:?}");
        assert_eq!(exit_code_text(collector::supervise::run(&daemon_arguments(bad))), exit_code_text(ExitCode::from(2)), "{bad:?}");
    }
    let with_date = daemon_arguments(&["--date", "20261118", "--keep", "3"]);
    assert_eq!(exit_code_text(collector::supervise::run(&with_date)), exit_code_text(ExitCode::from(2)));
}

#[tokio::test(start_paused = true)]
async fn supervise_retention_options_reach_prune() {
    let cases: [(&[&str], u64); 2] = [(&["--keep-early", "20", "--early-period", "20"], 20), (&["--keep", "8", "--early-period", "0"], 8)];
    for (options, keep_days) in cases {
        let schedule = schedule_from_arguments(&daemon_arguments(options)).unwrap();
        let harness = Harness::start(Config { schedule, ..Config::default() });
        harness.until_finalize_finished(1).await;
        assert!(harness.data().join("raw").join(OLD_DATE.to_string()).exists(), "{options:?}: 기본 값이면 지웠을 원문이 보관 기간 안이라 남는다");
        let line = prune_log_of(&harness.data(), OLD_DATE);
        assert_eq!(line["action"], "kept", "{options:?}");
        assert_eq!(line["reason"], "within_retention", "{options:?}");
        assert_eq!(line["keep_observation_days"], json!(keep_days), "{options:?}");
        harness.finish().await;
    }
}

fn monday() -> KstDate {
    KstDate::new(2026, 11, 16).unwrap()
}

fn seed_unfinalized_days(data: &Path, dates: &[u32]) {
    for date in dates {
        write_raw_day(data, *date);
    }
}

#[tokio::test(start_paused = true)]
async fn a_daemon_started_on_monday_finalizes_friday() {
    let harness = Harness::start_with(Config { start: kst(monday(), 7, 0, 0), seed_history: false, seed_today_raw: false, ..Config::default() }, |data| {
        seed_unfinalized_days(data, &[20261113]);
    });
    harness.until_finalize_finished(1).await;
    let runs = harness.finalizer.runs.lock().unwrap().clone();
    assert_eq!(runs.len(), 1, "{runs:?}");
    assert!(runs[0].windows(2).any(|pair| pair == ["--date", "20261113"]), "{runs:?}");
    assert!(harness.data().join("store").join("20261113").join("complete.json").is_file());
    assert!(!harness.data().join("store").join("20261116").join("complete.json").exists(), "오늘은 정리하지 않는다");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_finalizes_every_unfinalized_past_day_oldest_first_and_skips_today() {
    let dates = [20261110, 20261112, 20261113];
    let harness = Harness::start_with(Config { start: kst(monday(), 7, 0, 0), seed_history: false, seed_today_raw: false, ..Config::default() }, |data| {
        seed_unfinalized_days(data, &[20261113, 20261110, 20261112, 20261116, 20261117]);
        write(&data.join("store").join("20261117").join("complete.json"), &complete_json(20261117, json!([])));
    });
    harness.until_finalize_finished(3).await;
    harness.until(kst(monday(), 7, 10, 0)).await;
    let runs = harness.finalizer.runs.lock().unwrap().clone();
    let finalized: Vec<&str> = runs.iter().map(|arguments| arguments[arguments.iter().position(|argument| argument == "--date").unwrap() + 1].as_str()).collect();
    assert_eq!(finalized, ["20261110", "20261112", "20261113"], "{runs:?}");
    for date in dates {
        assert!(harness.data().join("store").join(date.to_string()).join("complete.json").is_file(), "{date}");
    }
    assert!(!harness.data().join("store").join("20261116").join("complete.json").exists());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_failing_backlog_day_is_tried_once_per_start_and_the_others_still_run() {
    let harness = Harness::start_with(
        Config { start: kst(monday(), 7, 0, 0), seed_history: false, seed_today_raw: false, forced_exit: Some(1), ..Config::default() },
        |data| seed_unfinalized_days(data, &[20261112, 20261113]),
    );
    harness.until_finalize_finished(2).await;
    harness.until(kst(monday(), 7, 10, 0)).await;
    assert_eq!(harness.finalizer.runs.lock().unwrap().len(), 2, "한 번 시작에 날마다 한 번만 시도한다");
    assert!(harness.alert_kinds().iter().filter(|kind| *kind == "stage_failed").count() >= 2);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_long_backlog_stops_before_the_morning_schedule_and_the_rest_waits_for_the_next_day() {
    let dates = [20261109, 20261110, 20261111, 20261112, 20261113];
    let harness = Harness::start_with(
        Config { start: kst(monday(), 7, 0, 0), hold_finalize: Duration::from_secs(600), seed_history: false, seed_today_raw: false, ..Config::default() },
        |data| seed_unfinalized_days(data, &dates),
    );
    let judge_at = kst(monday(), 7, 20, 0);
    harness.until(kst(monday(), 12, 0, 0)).await;
    let started = harness.recorder.times_of("finalize");
    assert_eq!(started.len(), 2, "07:20 판단 시각 앞에서 새 날을 시작하지 않는다: {started:?}");
    assert!(started.iter().all(|time| time.unix() < judge_at.unix()), "{started:?}");
    let completed = |date: u32| harness.data().join("store").join(date.to_string()).join("complete.json").is_file();
    assert_eq!(dates.iter().map(|date| completed(*date)).collect::<Vec<_>>(), [true, true, false, false, false], "오래된 날부터 정리한다");

    let tuesday = KstDate::new(2026, 11, 17).unwrap();
    harness.until(kst(tuesday, 2, 0, 0)).await;
    let started = harness.recorder.times_of("finalize");
    assert_eq!(started.len(), 5, "{started:?}");
    assert!(started[2..].iter().all(|time| time.unix() >= kst(tuesday, 0, 0, 0).unix()), "남은 날은 다음 날 시작에 정리한다: {started:?}");
    assert!(dates.iter().all(|date| completed(*date)));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_started_after_the_close_does_not_start_todays_finalize_near_the_next_morning_schedule() {
    let backlog = [20261110, 20261111, 20261112, 20261113];
    let harness = Harness::start_with(
        Config { start: kst(monday(), 21, 0, 0), hold_finalize: Duration::from_secs(3 * 3600), seed_history: false, seed_today_raw: false, ..Config::default() },
        |data| seed_unfinalized_days(data, &[backlog.as_slice(), &[20261116]].concat()),
    );
    let tuesday = KstDate::new(2026, 11, 17).unwrap();
    harness.until(kst(tuesday, 12, 0, 0)).await;
    let started = harness.recorder.times_of("finalize");
    let judge_at = kst(tuesday, 7, 20, 0);
    let dates: Vec<String> = harness.finalizer.runs.lock().unwrap().iter().map(|arguments| arguments[arguments.iter().position(|argument| argument == "--date").unwrap() + 1].clone()).collect();
    assert_eq!(dates, ["20261110", "20261111", "20261112", "20261113"], "그날(20261116) 정리는 시작하지 않는다: {started:?}");
    assert!(started.iter().all(|time| time.unix() < judge_at.unix()), "{started:?}");
    assert!(!harness.data().join("store").join("20261116").join("complete.json").exists());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn the_next_day_start_finalizes_every_past_day_left_unfinalized() {
    let harness = Harness::start_with(
        Config { forced_exit: Some(1), holidays: Holidays::Listed(vec![(20261119, "임시공휴일")]), seed_history: false, seed_today_raw: true, ..Config::default() },
        |data| seed_unfinalized_days(data, &[20261112]),
    );
    harness.until_finalize_finished(2).await;
    harness.until(kst(KstDate::new(2026, 11, 19).unwrap(), 0, 5, 0)).await;
    harness.until_finalize_finished(4).await;
    let runs = harness.finalizer.runs.lock().unwrap().clone();
    let dates: Vec<&str> = runs[2..].iter().map(|arguments| arguments[arguments.iter().position(|argument| argument == "--date").unwrap() + 1].as_str()).collect();
    assert_eq!(dates, ["20261112", "20261118"], "{runs:?}");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn missing_closed_quote_days_are_backfilled_before_morning_judge_and_stop_at_deadline() {
    let harness = Harness::start_with(
        Config { start: kst(monday(), 7, 0, 0), hold_finalize: Duration::from_secs(600), seed_history: false, seed_today_raw: false, ..Config::default() },
        |data| {
            for date in [20261110u32, 20261111, 20261112, 20261113] {
                let complete = data.join("store").join(date.to_string()).join("complete.json");
                std::fs::create_dir_all(complete.parent().unwrap()).unwrap();
                std::fs::write(complete, r#"{"format_version":1,"verify":{"passed":true},"stocks":[]}"#).unwrap();
            }
            std::fs::create_dir_all(data.join("shared").join("quote-minutes").join("20261110")).unwrap();
        },
    );
    let judge_at = kst(monday(), 7, 20, 0);
    harness.until(kst(monday(), 8, 0, 0)).await;
    let started = harness.recorder.times_of("quotes_backfill");
    assert_eq!(started.len(), 2, "07:20 판단 시각 앞에서 분 호가 채우기를 멈춘다: {started:?}");
    assert!(started.iter().all(|time| time.unix() < judge_at.unix()), "{started:?}");
    let runs = harness.finalizer.quote_backfill_runs.lock().unwrap().clone();
    let dates: Vec<&str> = runs.iter().map(|arguments| arguments[arguments.iter().position(|argument| argument == "--date").unwrap() + 1].as_str()).collect();
    assert_eq!(dates, ["20261111", "20261112"], "이미 채운 20261110은 건너뛰고 빠진 날부터 채운다: {runs:?}");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_journal_line_cut_inside_a_korean_character_does_not_stop_the_complete_file() {
    let harness = Harness::start_with(Config::default(), |data| {
        let mut torn = br#"{"v":1,"at":"2026-11-18T06:59:58+09:00","event":"key_stopped","key":"collect-01","reason":""#.to_vec();
        torn.extend_from_slice(&"토큰".as_bytes()[..4]);
        std::fs::create_dir_all(journal_path(data, DATE).parent().unwrap()).unwrap();
        std::fs::write(journal_path(data, DATE), torn).unwrap();
    });
    harness.until_finalize_finished(1).await;
    assert_eq!(harness.complete()["observation"]["judgment"]["verdict"], "observed");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_torn_journal_line_does_not_swallow_the_next_event() {
    let harness = Harness::start_with(Config::default(), |data| {
        let torn = r#"{"v":1,"at":"2026-11-18T06:59:58+09:00","event":"child_started","key":"collect-01","pid":4"#;
        write(&journal_path(data, DATE), torn);
    });
    harness.until_finalize_finished(1).await;
    let complete = harness.complete();
    assert_eq!(complete["observation"]["judgment"]["verdict"], "observed", "{}", complete["observation"]);
    assert_eq!(complete["observation"]["market_open"]["state"], "seen");
    assert_eq!(complete["observation"]["index_check"]["result"], "agrees");
    let text = std::fs::read_to_string(journal_path(&harness.data(), DATE)).unwrap();
    assert!(text.lines().next().unwrap().ends_with("\"pid\":4"), "잘린 줄은 제 줄로 남는다");
    assert!(text.ends_with('\n'));
    harness.finish().await;
}

struct Client {
    reader: BufReader<OwnedReadHalf>,
    writer: OwnedWriteHalf,
}

impl Client {
    async fn connect(socket: &Path) -> Client {
        let (reader, writer) = UnixStream::connect(socket).await.unwrap().into_split();
        Client { reader: BufReader::new(reader), writer }
    }

    async fn status(&mut self) -> Value {
        self.writer.write_all(format!("{}\n", fixture("request-status.json")).as_bytes()).await.unwrap();
        let mut line = String::new();
        let read = timeout(Duration::from_secs(30), self.reader.read_line(&mut line)).await.expect("응답이 오지 않았다").unwrap();
        assert!(read > 0, "연결이 닫혔다");
        serde_json::from_str(&line).unwrap()
    }
}

fn fixture(name: &str) -> Value {
    let text = std::fs::read_to_string(Path::new(FIXTURES).join(name)).unwrap_or_else(|error| panic!("{name}: {error}"));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{name}: {error}"))
}

fn same_shape(fixture: &Value, actual: &Value, path: &str) {
    match (fixture, actual) {
        (Value::Null, _) | (_, Value::Null) => {}
        (Value::Object(expected), Value::Object(found)) => {
            let names = |map: &serde_json::Map<String, Value>| map.keys().cloned().collect::<Vec<_>>();
            assert_eq!(names(expected), names(found), "{path}의 필드 이름");
            for (name, value) in expected {
                same_shape(value, &found[name], &format!("{path}.{name}"));
            }
        }
        (Value::Array(expected), Value::Array(found)) => {
            if let Some(first) = expected.first() {
                for (index, item) in found.iter().enumerate() {
                    same_shape(first, item, &format!("{path}[{index}]"));
                }
            }
        }
        (Value::Number(expected), Value::Number(found)) => assert_eq!(expected.is_f64(), found.is_f64(), "{path}의 수 형"),
        (Value::String(_), Value::String(_)) | (Value::Bool(_), Value::Bool(_)) => {}
        _ => panic!("{path}의 형이 다르다: 예시 {fixture}, 실제 {actual}"),
    }
}

#[tokio::test(start_paused = true)]
async fn the_status_socket_answers_in_every_phase_with_the_contract_shape() {
    let harness = Harness::start(Config { socket: true, hold_finalize: Duration::from_secs(600), ..Config::default() });
    let mut client = Client::connect(&harness.socket()).await;
    let mut phases = Vec::new();

    harness.until(at(3, 0, 0)).await;
    let reply = client.status().await;
    same_shape(&fixture("reply-status.json"), &reply, "장 밖 대기");
    assert_eq!(reply["status"]["phase"], "off_hours");
    assert_eq!(reply["status"]["date"], DATE);
    assert_eq!(reply["status"]["observation_day"], Value::Null);
    phases.push(reply["status"]["phase"].clone());

    harness.until(at(7, 25, 0)).await;
    let reply = client.status().await;
    assert_eq!(reply["status"]["phase"], "morning_prep");
    assert_eq!(reply["status"]["observation_day"]["verdict"], "observed");
    let changes = &reply["status"]["universe_changes"];
    assert_eq!(changes["added"][0]["code"], "000060");
    assert_eq!(changes["removed"][0]["code"], "000090");
    phases.push(reply["status"]["phase"].clone());

    harness.until(at(9, 30, 0)).await;
    let reply = client.status().await;
    assert_eq!(reply["status"]["phase"], "collecting");
    assert_eq!(reply["status"]["keys"].as_array().unwrap().len(), 3);
    assert_eq!(reply["status"]["today"]["planned_stocks"], 6);
    let filled = fixture("reply-status-filled.json");
    let mut with_alert = reply.clone();
    with_alert["status"]["alerts"] = filled["status"]["alerts"].clone();
    with_alert["status"]["shared_jobs"] = filled["status"]["shared_jobs"].clone();
    let mut shape_reference = filled.clone();
    shape_reference["status"]["keys"] = fixture("reply-status.json")["status"]["keys"].clone();
    same_shape(&shape_reference, &with_alert, "장중 수신");
    phases.push(reply["status"]["phase"].clone());

    *harness.kiwoom.market_latency.lock().unwrap() = Duration::from_secs(10);
    harness.until(at(20, 5, 20)).await;
    let reply = client.status().await;
    assert_eq!(reply["status"]["phase"], "after_close");
    phases.push(reply["status"]["phase"].clone());

    harness.until(at(20, 9, 0)).await;
    let reply = client.status().await;
    assert_eq!(reply["status"]["phase"], "finalizing");
    phases.push(reply["status"]["phase"].clone());

    harness.until_finalize_finished(1).await;
    let reply = client.status().await;
    assert_eq!(reply["status"]["phase"], "off_hours");
    assert_eq!(phases, ["off_hours", "morning_prep", "collecting", "after_close", "finalizing"]);
    let text = reply.to_string();
    for marker in SECRET_MARKERS {
        assert!(!text.contains(marker), "상태 응답에 {marker}가 있다");
    }
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn the_status_reply_carries_the_alerts_of_the_daemon_and_the_supervisor_oldest_first() {
    let harness = Harness::start(Config { socket: true, open_at: None, holidays: Holidays::Down, ..Config::default() });
    harness.until(at(9, 30, 0)).await;
    let mut client = Client::connect(&harness.socket()).await;
    let reply = client.status().await;
    let kinds: Vec<&str> = reply["status"]["alerts"].as_array().unwrap().iter().map(|alert| alert["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["observation_unknown", "market_open_missing"]);
    let times: Vec<&str> = reply["status"]["alerts"].as_array().unwrap().iter().map(|alert| alert["at"].as_str().unwrap()).collect();
    assert!(times.windows(2).all(|pair| pair[0] <= pair[1]), "{times:?}");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn the_query_pool_runs_from_the_start_with_the_collecting_keys_and_shows_its_lanes_in_the_status() {
    let harness = Harness::start(Config { socket: true, start: at(3, 0, 0), query_pool: true, ..Config::default() });
    harness.until(at(3, 0, 1)).await;
    let child = harness.launcher.child("query-pool");
    let lanes: Vec<QueryLane> = child.commands.lock().unwrap().iter().find_map(|command| if let Command::Lanes { lanes } = command { Some(lanes.clone()) } else { None }).expect("차선을 받았다");
    let expected: Vec<QueryLane> = ["collect-01", "collect-02"]
        .into_iter()
        .map(|name| QueryLane { name: KeyName::parse(name).unwrap(), token_path: harness.folder.path().join("keys").join(name).join("token.json"), credential: credential_id(&app_key_of(name)) })
        .collect();
    assert_eq!(lanes, expected, "예비 키는 넣지 않고 앱키 대신 그 해시만 넘긴다");
    let mut client = Client::connect(&harness.socket()).await;
    let reply = client.status().await;
    assert_eq!(reply["status"]["query_pool"]["state"], "serving");
    let shown: Vec<(&str, &str)> = reply["status"]["query_pool"]["lanes"].as_array().unwrap().iter().map(|lane| (lane["name"].as_str().unwrap(), lane["health"]["state"].as_str().unwrap())).collect();
    assert_eq!(shown, [("collect-01", "no_token"), ("collect-02", "no_token")]);
    let watched = harness.status_now().query_pool.expect("데몬 상태 채널에도 조회 풀이 실린다");
    assert_eq!(watched.lanes.iter().map(|lane| lane.name.as_str()).collect::<Vec<_>>(), ["collect-01", "collect-02"]);
    assert!(harness.launcher.spawned.lock().unwrap().iter().all(|child| child.key.as_str() == "query-pool"), "장 밖이라 수신 자식은 아직 뜨지 않았다");
    let recorder = harness.recorder.clone();
    harness.finish().await;
    assert!(recorder.notes.lock().unwrap().iter().any(|(_, note)| note == "shutdown:query-pool"), "데몬이 끝날 때 조회 풀도 끝낸다");
}

#[tokio::test(start_paused = true)]
async fn without_the_flag_the_daemon_launches_no_query_pool_and_the_status_has_none() {
    let harness = Harness::start(Config { socket: true, start: at(3, 0, 0), ..Config::default() });
    harness.until(at(3, 0, 1)).await;
    assert_eq!(harness.launcher.launched(), 0);
    let mut client = Client::connect(&harness.socket()).await;
    let reply = client.status().await;
    assert!(reply["status"].get("query_pool").is_none(), "{reply}");
    assert_eq!(harness.status_now().query_pool, None);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn the_shutdown_signal_ends_the_daemon_while_it_waits_collects_or_finalizes() {
    let waiting = Harness::start(Config { socket: true, ..Config::default() });
    waiting.until(at(3, 0, 0)).await;
    let socket = waiting.socket();
    waiting.finish().await;
    assert!(!socket.exists(), "끝난 데몬은 소켓 파일을 지운다");

    let collecting = Harness::start(Config::default());
    collecting.until(at(10, 0, 0)).await;
    assert_eq!(collecting.status_now().phase, DayPhase::Collecting);
    let launcher = collecting.launcher.clone();
    collecting.finish().await;
    assert!(launcher.child("collect-01").commands.lock().unwrap().contains(&Command::Shutdown), "장중 종료 신호는 자식 끄기까지 간다");

    let finalizing = Harness::start(Config { hold_finalize: Duration::from_secs(3600), ..Config::default() });
    finalizing.until(at(20, 30, 0)).await;
    assert_eq!(finalizing.status_now().phase, DayPhase::Finalizing);
    finalizing.finish().await;
}

#[tokio::test(start_paused = true)]
async fn the_daemon_goes_on_to_the_next_day_after_a_whole_day() {
    let harness = Harness::start(Config::default());
    harness.until_finalize_finished(1).await;
    let next = KstDate::new(2026, 11, 19).unwrap();
    harness.until(kst(next, 7, 57, 0)).await;
    assert_eq!(harness.status_now().date, 20261119);
    assert_eq!(harness.launcher.launched(), 6, "다음 날도 같은 순서로 자식을 띄운다");
    harness.finish().await;
}

fn turnover_file(data: &Path, date: u32) -> PathBuf {
    data.join("turnover").join(format!("{date}.json"))
}

#[tokio::test(start_paused = true)]
async fn the_day_total_turnover_is_saved_after_the_close() {
    let harness = Harness::start(Config::default());
    harness.until(at(20, 4, 0)).await;
    assert_eq!(harness.recorder.count("ka10095"), 0);
    harness.until_finalize_finished(1).await;
    let calls = harness.recorder.times_of("ka10095");
    assert_eq!(calls.len(), 1, "여섯 종목은 한 묶음이다");
    assert!(calls[0] >= at(20, 5, 0) && calls[0] <= harness.recorder.times_of("finalize")[0]);
    let mut asked = harness.kiwoom.quote_codes.lock().unwrap().clone();
    asked.sort();
    assert_eq!(asked, MORNING_CODES.map(|code| format!("{code}_AL")));
    let saved: Value = serde_json::from_slice(&std::fs::read(turnover_file(&harness.data(), DATE)).unwrap()).unwrap();
    assert_eq!((saved["format_version"].as_u64(), saved["date"].as_u64()), (Some(1), Some(u64::from(DATE))));
    assert!(saved["fetched_at"].as_str().unwrap().starts_with("2026-11-18T20:0"), "{saved}");
    assert_eq!(saved["traded_million_won"], json!({"000010": 30, "000020": 60, "000030": 90, "000040": 120, "000050": 150, "000060": 180}));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_turnover_fetch_alerts_and_the_day_still_completes() {
    for turnover in [Turnover::Failing, Turnover::Yesterday] {
        let harness = Harness::start(Config { turnover, ..Config::default() });
        harness.until_finalize_finished(1).await;
        assert!(harness.recorder.count("ka10095") >= 1);
        assert!(!turnover_file(&harness.data(), DATE).exists());
        assert!(harness.status_now().alerts.iter().any(|alert| alert.message.contains("거래대금")), "{:?}", harness.status_now().alerts);
        assert!(harness.complete_exists());
        assert_eq!(harness.kiwoom.issue_times("collect-01").len(), 2, "토큰 재발급도 이어진다");
        harness.finish().await;
    }
}

async fn excluded_of_a_crowded_morning(files: &[(u32, Option<bool>)]) -> PlanFile {
    let codes: Vec<String> = (1..=400).map(|number| format!("{:06}", number * 10)).collect();
    let files = files.to_vec();
    let harness = Harness::start_with(Config::default(), |data| {
        let names: Vec<&str> = codes.iter().map(String::as_str).collect();
        write(&data.join("universe").join(format!("{DATE}.json")), &universe_json(DATE, &names));
        for (date, larger_codes_first) in files {
            let text = match larger_codes_first {
                None => "{broken".to_owned(),
                Some(larger_first) => {
                    let traded: serde_json::Map<String, Value> =
                        codes.iter().enumerate().map(|(rank, code)| (code.clone(), json!(if larger_first { rank + 1 } else { 1000 - rank }))).collect();
                    json!({"format_version": 1, "date": date, "fetched_at": "2026-11-17T20:06:00+09:00", "traded_million_won": traded}).to_string()
                }
            };
            write(&turnover_file(data, date), &text);
        }
    });
    harness.until(at(7, 36, 0)).await;
    let plan = read_plan(&harness.data(), DATE).unwrap();
    harness.finish().await;
    plan
}

#[tokio::test(start_paused = true)]
async fn the_morning_plan_uses_the_newest_fresh_turnover_file() {
    let numbered = |range: std::ops::RangeInclusive<u32>| range.map(|number| format!("{:06}", number * 10)).collect::<Vec<_>>();
    let fresh = excluded_of_a_crowded_morning(&[(20261116, Some(false)), (PREVIOUS_DATE, Some(true)), (DATE, Some(false))]).await;
    assert_eq!(fresh.excluded, numbered(1..=23), "업종 코드 3개를 뺀 몫(377) 밖의 전 관측일 거래대금이 작은 종목이 빠진다");
    assert!(fresh.alerts.iter().any(|alert| alert.contains("거래대금")), "{:?}", fresh.alerts);

    let three_days_old = excluded_of_a_crowded_morning(&[(20261113, Some(true)), (PREVIOUS_DATE, None)]).await;
    assert_eq!(three_days_old.excluded, numbered(1..=23), "깨진 파일은 건너뛰고 세 관측일 전 것까지는 쓴다");

    for stale in [vec![(20261112, Some(true))], vec![(PREVIOUS_DATE, None)], Vec::new()] {
        let plan = excluded_of_a_crowded_morning(&stale).await;
        assert_eq!(plan.excluded, numbered(378..=400));
        assert!(plan.alerts.iter().any(|alert| alert.contains("종목코드 순서")), "{:?}", plan.alerts);
    }
}

fn day_plan() -> PlanFile {
    let key = |name: &str, role: KeyRole, stocks: &[&str], market: bool| KeyShare {
        name: KeyName::parse(name).unwrap(),
        role,
        app_key_hash: credential_id(&app_key_of(name)),
        stocks: stocks.iter().map(|code| (*code).to_owned()).collect(),
        sector_codes: if market { vec!["001".to_owned(), "101".to_owned(), "201".to_owned()] } else { Vec::new() },
        market_types: if market { MARKET_TYPES.to_vec() } else { Vec::new() },
        rest_jobs: Vec::new(),
        load: 0,
    };
    let keys = vec![
        key("collect-01", KeyRole::Collecting, &["000010", "000020", "000030"], true),
        key("collect-02", KeyRole::Collecting, &["000040", "000050", "000060"], false),
        key("spare-01", KeyRole::Spare, &[], false),
    ];
    PlanFile {
        format_version: 1,
        date: DATE,
        created_at: "2026-11-18T07:35:00+09:00".to_owned(),
        input: InputSummary { active_keys: keys.len(), universe_replaced: None },
        keys,
        excluded: Vec::new(),
        excluded_sectors: Vec::new(),
        unregistered: Vec::new(),
        alerts: Vec::new(),
    }
}

fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    let status = std::process::Command::new("cp").arg("-a").arg(format!("{}/.", from.display())).arg(to).status().unwrap();
    assert!(status.success());
}

#[tokio::test(start_paused = true)]
async fn an_unknown_day_with_a_changed_open_time_moves_the_zero_s_deadline() {
    let harness = Harness::start_with(Config { holidays: Holidays::Down, open_at: Some(at(10, 0, 0)), ..Config::default() }, |data| {
        write(
            &data.join("calendar").join("overrides.json"),
            r#"{"version":1,"days":[{"kind":"open_at","date":20261118,"time":"10:00","reason":"수능일"}]}"#,
        );
    });
    harness.until(at(10, 12, 0)).await;
    assert!(harness.journal_of("market_open_missing").is_empty(), "판단이 모름이어도 수정 파일의 개장 시각을 따라야 한다");
    assert_eq!(harness.journal_of("market_open_seen").len(), 1);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_restart_after_a_missing_zero_s_keeps_the_missing_result() {
    let first = Harness::start(Config { open_at: None, ..Config::default() });
    first.until(at(9, 15, 0)).await;
    assert_eq!(first.journal_of("market_open_missing").len(), 1);
    let snapshot = tempfile::tempdir().unwrap();
    let Harness { folder, stop, done, .. } = first;
    stop.send(true).unwrap();
    timeout(Duration::from_secs(120), done).await.unwrap().unwrap();
    copy_tree(&folder.path().join("data"), snapshot.path());
    let snapshot_path = snapshot.path().to_path_buf();
    let second = Harness::start_with(Config { start: at(11, 0, 0), open_at: None, ..Config::default() }, move |data| {
        copy_tree(&snapshot_path, data);
    });
    second.until_finalize_finished(1).await;
    let complete = second.complete();
    assert_eq!(complete["observation"]["market_open"]["state"], "missing", "다시 뜬 데몬이 이미 적힌 0s 없음을 덮으면 안 된다");
    second.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_second_daemon_on_a_live_status_socket_does_not_start_even_without_an_explicit_socket_option() {
    let harness = Harness::start(Config { socket: true, ..Config::default() });
    let other_folder = tempfile::tempdir().unwrap();
    write(&other_folder.path().join("holiday-key"), SERVICE_KEY);
    let second = Daemon::start(
        DaemonInputs {
            keys: active_keys(other_folder.path()),
            data_dir: other_folder.path().join("data"),
            supervisor: Settings { status_socket: Some(SocketSetting { path: harness.socket(), required: false }), ..Settings::default() },
            schedule: Config::default().schedule,
            holiday_key_path: other_folder.path().join("holiday-key"),
        },
        DaemonInjected {
            launcher: harness.launcher.clone(),
            transport: harness.kiwoom.clone(),
            holidays: harness.holidays.clone(),
            finalizer: harness.finalizer.clone(),
            clock: harness.clock.clone(),
        },
    );
    let Err(DaemonStartError::StatusSocket { error, .. }) = second else { panic!("살아 있는 소켓을 두고 시작했다") };
    assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);
    assert!(Client::connect(&harness.socket()).await.status().await["type"] == "status");
}

const TELEGRAM_SECRET: &str = "TELEGRAM-TOKEN-do-not-print";
const TELEGRAM_CHAT_ID: &str = "-100777";

#[derive(Clone, Copy)]
enum Answer {
    Accept,
    RateLimit(u64),
    Fail,
}

struct TelegramRequest {
    at: tokio::time::Instant,
    path: String,
    chat_id: String,
    text: String,
    accepted: bool,
}

struct FakeTelegram {
    port: u16,
    requests: Arc<Mutex<Vec<TelegramRequest>>>,
}

async fn read_telegram_request(stream: &mut tokio::net::TcpStream) -> (String, Value) {
    let mut reader = BufReader::new(stream);
    let mut request_line = String::new();
    reader.read_line(&mut request_line).await.unwrap();
    let mut length = 0usize;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).await.unwrap();
        if line == "\r\n" {
            break;
        }
        if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse().unwrap();
        }
    }
    let mut body = vec![0u8; length];
    tokio::io::AsyncReadExt::read_exact(&mut reader, &mut body).await.unwrap();
    let path = request_line.split_whitespace().nth(1).unwrap().to_owned();
    (path, serde_json::from_slice(&body).unwrap())
}

impl FakeTelegram {
    async fn start(script: Vec<Answer>, rest: Answer) -> FakeTelegram {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let requests: Arc<Mutex<Vec<TelegramRequest>>> = Arc::default();
        let log = requests.clone();
        tokio::spawn(async move {
            let mut script = script.into_iter();
            loop {
                let Ok((mut stream, _)) = listener.accept().await else { return };
                let (path, body) = read_telegram_request(&mut stream).await;
                let answer = script.next().unwrap_or(rest);
                log.lock().unwrap().push(TelegramRequest { at: tokio::time::Instant::now(), path, chat_id: body["chat_id"].as_str().unwrap().to_owned(), text: body["text"].as_str().unwrap().to_owned(), accepted: matches!(answer, Answer::Accept) });
                let response = match answer {
                    Answer::Accept => "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"ok\":true}".to_owned(),
                    Answer::RateLimit(seconds) => {
                        let body = json!({"ok": false, "error_code": 429, "description": format!("Too Many Requests: retry after {seconds}"), "parameters": {"retry_after": seconds}}).to_string();
                        format!("HTTP/1.1 429 Too Many Requests\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
                    }
                    Answer::Fail => "HTTP/1.1 500 Internal Server Error\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_owned(),
                };
                stream.write_all(response.as_bytes()).await.unwrap();
                let _ = stream.shutdown().await;
            }
        });
        FakeTelegram { port, requests }
    }

    fn settings_file(folder: &Path) -> PathBuf {
        use std::os::unix::fs::OpenOptionsExt;
        let path = folder.join("telegram");
        let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&path).unwrap();
        io::Write::write_all(&mut file, format!("bot_token=123456:{TELEGRAM_SECRET}\nchat_id={TELEGRAM_CHAT_ID}\n").as_bytes()).unwrap();
        path
    }

    fn telegram_at(folder: &Path, port: u16) -> AlertTelegram {
        AlertTelegram::spawn(Telegram::load_at(&FakeTelegram::settings_file(folder), &format!("http://127.0.0.1:{port}")).unwrap().unwrap(), folder).with_disk_probe(|_| {
            collector::supervise::DiskUsage {
                filesystem: Some(collector::supervise::Filesystem { free_bytes: 300 * 1024 * 1024 * 1024, total_bytes: 500 * 1024 * 1024 * 1024 }),
                raw: Vec::new(),
                store: Vec::new(),
            }
        })
    }

    fn telegram(&self, folder: &Path) -> AlertTelegram {
        FakeTelegram::telegram_at(folder, self.port)
    }

    fn texts(&self) -> Vec<String> {
        self.requests.lock().unwrap().iter().filter(|request| request.accepted).map(|request| request.text.clone()).collect()
    }

    async fn wait_for_requests(&self, count: usize) {
        for _ in 0..1000 {
            if self.requests.lock().unwrap().len() >= count {
                return;
            }
            sleep(Duration::from_millis(10)).await;
        }
        panic!("텔레그램 요청이 {count}개가 되지 않았다: {}", self.requests.lock().unwrap().len());
    }
}

#[derive(Clone, Default)]
struct LogCapture(Arc<Mutex<Vec<u8>>>);

impl io::Write for LogCapture {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogCapture {
    type Writer = LogCapture;

    fn make_writer(&'a self) -> LogCapture {
        self.clone()
    }
}

impl LogCapture {
    fn capture() -> (LogCapture, tracing::subscriber::DefaultGuard) {
        crate::log_interest::keep_second_dispatcher_alive();
        let capture = LogCapture::default();
        let subscriber = tracing_subscriber::fmt().with_writer(capture.clone()).with_ansi(false).with_max_level(tracing::Level::TRACE).finish();
        (capture, tracing::subscriber::set_default(subscriber))
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
    }
}

#[tokio::test(start_paused = true)]
async fn distinct_daemon_alerts_and_daily_digests_go_to_telegram_without_swallowing() {
    let hook = FakeTelegram::start(Vec::new(), Answer::Accept).await;
    let folder = tempfile::tempdir().unwrap();
    let harness = Harness::start(Config { holidays: Holidays::Down, candles: Candles::Failing, forced_exit: Some(1), telegram: Some(hook.telegram(folder.path())), ..Config::default() });
    harness.until_finalize_finished(1).await;
    hook.wait_for_requests(4).await;
    harness.until(at(23, 0, 0)).await;
    let texts = hook.texts();
    assert_eq!(texts.len(), 4, "{texts:?}");
    assert!(texts.iter().any(|text| text.contains("관측일 판단 불가")), "{texts:?}");
    assert!(texts.iter().any(|text| text.contains("장전 시세 수신 준비 점검")), "{texts:?}");
    assert!(texts.iter().any(|text| text.contains("코스피 지수 일봉 대조 실패")), "{texts:?}");
    assert!(texts.iter().any(|text| text.contains("P1 장애") && text.contains("마감 정리 실패")), "{texts:?}");
    assert!(texts.iter().any(|text| text.contains("일일 시세 수신 완결 리포트")), "{texts:?}");
    let alerts = harness.status_now().alerts.iter().filter(|alert| serde_json::to_value(alert.kind).unwrap() == "stage_failed").count();
    assert_eq!(alerts, 2, "현황에는 두 번 다 남는다");
    for text in &texts {
        assert!(!text.contains(TELEGRAM_SECRET) && SECRET_MARKERS.iter().all(|marker| !text.contains(marker)), "{text}");
    }
    assert!(hook.requests.lock().unwrap().iter().all(|request| request.path == format!("/bot123456:{TELEGRAM_SECRET}/sendMessage") && request.chat_id == TELEGRAM_CHAT_ID));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_rate_limited_alert_waits_for_retry_after_and_is_sent_again() {
    let hook = FakeTelegram::start(vec![Answer::RateLimit(1)], Answer::Accept).await;
    let folder = tempfile::tempdir().unwrap();
    let harness = Harness::start(Config { candles: Candles::Failing, telegram: Some(hook.telegram(folder.path())), ..Config::default() });
    harness.until_finalize_finished(1).await;
    hook.wait_for_requests(2).await;
    {
        let requests = hook.requests.lock().unwrap();
        assert!(requests.len() >= 2, "{}", requests.len());
        assert_eq!(requests[0].text, requests[1].text);
        assert!(!requests[0].accepted && requests[1].accepted);
        assert!(requests[1].at - requests[0].at >= Duration::from_secs(1), "{:?}", requests[1].at - requests[0].at);
    }
    harness.finish().await;
}

async fn the_day_runs_to_the_complete_file_while_telegram_fails(telegram: AlertTelegram, harness_telegram_secret: &str) {
    let (logs, _guard) = LogCapture::capture();
    let harness = Harness::start(Config { candles: Candles::Failing, telegram: Some(telegram), ..Config::default() });
    harness.until_finalize_finished(1).await;
    harness.until(at(23, 0, 0)).await;
    assert!(harness.complete_exists(), "텔레그램이 실패해도 정리까지 간다");
    assert_eq!(harness.launcher.launched(), 3);
    let text = logs.text();
    assert!(text.contains("시세 수신 경보를 텔레그램으로 보내지 못했습니다"), "{text}");
    for hidden in [harness_telegram_secret, "/bot123456"] {
        assert!(!text.contains(hidden), "{hidden}가 로그에 나온다: {text}");
    }
    let telegram_lines: Vec<&str> = text.lines().filter(|line| line.contains("텔레그램")).collect();
    assert!(!telegram_lines.is_empty() && telegram_lines.iter().all(|line| !line.contains("127.0.0.1")), "{telegram_lines:?}");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_telegram_that_answers_with_an_error_does_not_stop_the_day_and_its_token_stays_out_of_the_log() {
    let hook = FakeTelegram::start(Vec::new(), Answer::Fail).await;
    let folder = tempfile::tempdir().unwrap();
    the_day_runs_to_the_complete_file_while_telegram_fails(hook.telegram(folder.path()), TELEGRAM_SECRET).await;
    assert!(!hook.requests.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_telegram_nobody_listens_on_does_not_stop_the_day_and_its_token_stays_out_of_the_log() {
    let closed_port = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
    let folder = tempfile::tempdir().unwrap();
    let telegram = FakeTelegram::telegram_at(folder.path(), closed_port);
    the_day_runs_to_the_complete_file_while_telegram_fails(telegram, TELEGRAM_SECRET).await;
}

#[tokio::test(start_paused = true)]
async fn plan_notes_go_out_once_in_the_morning_brief_when_collection_starts() {
    let hook = FakeTelegram::start(Vec::new(), Answer::Accept).await;
    let folder = tempfile::tempdir().unwrap();
    let harness = Harness::start_with(Config { start: at(11, 0, 0), telegram: Some(hook.telegram(folder.path())), ..Config::default() }, |data| {
        let mut plan = day_plan();
        plan.alerts = vec!["예비 키 용량이 빠듯합니다".to_owned(), "인계할 몫이 큽니다".to_owned()];
        write_plan(data, &plan).unwrap();
    });
    harness.until(at(11, 1, 0)).await;
    hook.wait_for_requests(1).await;
    harness.until_finalize_finished(1).await;
    harness.until(at(23, 0, 0)).await;
    let briefs: Vec<String> = hook.texts().into_iter().filter(|text| text.contains("장전 시세 수신 준비 점검")).collect();
    assert_eq!(briefs.len(), 1, "{briefs:?}");
    assert!(briefs[0].contains("예비 키 용량이 빠듯합니다") && briefs[0].contains("인계할 몫이 큽니다"), "{}", briefs[0]);
    harness.finish().await;
}

fn with_plan_notes(data: &Path) {
    let mut plan = day_plan();
    plan.alerts = vec!["예비 키 용량이 빠듯합니다".to_owned()];
    write_plan(data, &plan).unwrap();
}

async fn run_the_failing_day_with_notes(telegram: AlertTelegram) {
    let harness = Harness::start_with(Config { start: at(11, 0, 0), candles: Candles::Failing, telegram: Some(telegram), ..Config::default() }, with_plan_notes);
    harness.until_finalize_finished(1).await;
    harness.until(at(23, 0, 0)).await;
    harness.finish().await;
}

fn count_containing(texts: &[String], needle: &str) -> usize {
    texts.iter().filter(|text| text.contains(needle)).count()
}

#[tokio::test(start_paused = true)]
async fn a_daemon_restarted_the_same_day_does_not_send_the_same_incident_or_digests_again() {
    let hook = FakeTelegram::start(Vec::new(), Answer::Accept).await;
    let folder = tempfile::tempdir().unwrap();
    run_the_failing_day_with_notes(hook.telegram(folder.path())).await;
    let first = hook.texts();
    assert_eq!(count_containing(&first, "코스피 지수 일봉 대조 실패"), 1, "{first:?}");
    assert_eq!(count_containing(&first, "장전 시세 수신 준비 점검"), 1, "{first:?}");
    assert_eq!(count_containing(&first, "일일 시세 수신 완결 리포트"), 1, "{first:?}");
    run_the_failing_day_with_notes(hook.telegram(folder.path())).await;
    let all = hook.texts();
    assert_eq!(count_containing(&all, "코스피 지수 일봉 대조 실패"), 1, "{all:?}");
    assert_eq!(count_containing(&all, "장전 시세 수신 준비 점검"), 1, "{all:?}");
    assert_eq!(count_containing(&all, "일일 시세 수신 완결 리포트"), 1, "{all:?}");
    assert!(folder.path().join("alert-state-supervise.json").exists());
}

#[tokio::test(start_paused = true)]
async fn a_broken_state_file_does_not_stop_the_daemon_and_the_alerts_are_sent() {
    let hook = FakeTelegram::start(Vec::new(), Answer::Accept).await;
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("alert-state-supervise.json"), "{깨진 기록").unwrap();
    let (logs, _guard) = LogCapture::capture();
    run_the_failing_day_with_notes(hook.telegram(folder.path())).await;
    let texts = hook.texts();
    assert_eq!(count_containing(&texts, "코스피 지수 일봉 대조 실패"), 1, "{texts:?}");
    assert_eq!(count_containing(&texts, "장전 시세 수신 준비 점검"), 1, "{texts:?}");
    let log = logs.text();
    assert!(log.contains("알림 상태 파일이 깨져 있어"), "{log}");
    assert!(!log.contains(TELEGRAM_SECRET), "{log}");
}

#[tokio::test(start_paused = true)]
async fn an_alert_that_never_reached_telegram_is_sent_again_after_a_restart() {
    let refusing = FakeTelegram::start(Vec::new(), Answer::Fail).await;
    let folder = tempfile::tempdir().unwrap();
    run_the_failing_day_with_notes(refusing.telegram(folder.path())).await;
    assert!(refusing.texts().is_empty());
    let accepting = FakeTelegram::start(Vec::new(), Answer::Accept).await;
    run_the_failing_day_with_notes(accepting.telegram(folder.path())).await;
    let texts = accepting.texts();
    assert_eq!(count_containing(&texts, "코스피 지수 일봉 대조 실패"), 1, "{texts:?}");
    assert_eq!(count_containing(&texts, "장전 시세 수신 준비 점검"), 1, "{texts:?}");
}

#[tokio::test(start_paused = true)]
async fn disk_critical_during_collecting_fires_before_after_close() {
    let hook = FakeTelegram::start(Vec::new(), Answer::Accept).await;
    let folder = tempfile::tempdir().unwrap();
    let low_disk = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let flag = low_disk.clone();
    let telegram = AlertTelegram::spawn_with_clock(
        Telegram::load_at(&FakeTelegram::settings_file(folder.path()), &format!("http://127.0.0.1:{}", hook.port)).unwrap().unwrap(),
        folder.path(),
        Clock::fake(at(11, 0, 0)),
    )
    .with_disk_probe(move |_| {
        let free_gib = if flag.load(std::sync::atomic::Ordering::SeqCst) { 40 } else { 300 };
        collector::supervise::DiskUsage {
            filesystem: Some(collector::supervise::Filesystem { free_bytes: free_gib * 1024 * 1024 * 1024, total_bytes: 500 * 1024 * 1024 * 1024 }),
            raw: Vec::new(),
            store: Vec::new(),
        }
    });
    let harness = Harness::start(Config { start: at(11, 0, 0), telegram: Some(telegram), ..Config::default() });
    harness.until(at(11, 2, 0)).await;
    low_disk.store(true, std::sync::atomic::Ordering::SeqCst);
    harness.until(at(11, 10, 0)).await;
    let texts = hook.texts();
    assert!(texts.iter().any(|text| text.contains("P1 장애") && text.contains("데이터 디스크 임계")), "{texts:?}");
    harness.finish().await;
}

fn collecting_registrations(harness: &Harness) -> Vec<collector::protocol::Registration> {
    ["collect-01", "collect-02"]
        .into_iter()
        .flat_map(|name| {
            harness
                .launcher
                .child(name)
                .commands
                .lock()
                .unwrap()
                .iter()
                .filter_map(|command| if let Command::Register(registration) = command { Some(registration.clone()) } else { None })
                .collect::<Vec<_>>()
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn morning_daemon_fetches_sector_codes_and_registers_0j_0u_with_codes_not_empty_string() {
    let harness = Harness::start(Config::default());
    harness.until(at(8, 0, 0)).await;
    assert_eq!(harness.recorder.count("ka10101"), 3);
    let plan = read_plan(&harness.data(), DATE).unwrap();
    let assigned_sectors: Vec<String> = plan.keys.iter().flat_map(|share| share.sector_codes.clone()).collect();
    assert_eq!(assigned_sectors, ["001", "101", "201"]);
    let regs = collecting_registrations(&harness);
    let reg_0j = regs.iter().find(|reg| reg.types() == [collector::protocol::RealType::SectorIndex]).expect("0J 등록이 있어야 한다");
    let reg_0u = regs.iter().find(|reg| reg.types() == [collector::protocol::RealType::SectorBreadth]).expect("0U 등록이 있어야 한다");
    let reg_0s = regs.iter().find(|reg| reg.types() == [collector::protocol::RealType::MarketHours]).expect("0s 등록이 있어야 한다");
    assert_eq!(reg_0j.wire_items(), ["001", "101", "201"]);
    assert_eq!(reg_0u.wire_items(), ["001", "101", "201"]);
    assert_eq!(reg_0s.wire_items(), [""]);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn morning_daemon_without_sector_codes_alerts_and_still_collects_stocks_and_0s() {
    let harness = Harness::start(Config { sectors_fail: true, ..Config::default() });
    harness.until(at(8, 0, 0)).await;
    assert!(
        harness.status_now().alerts.iter().any(|alert| alert.message.contains("0J·0U를 등록하지 않습니다")),
        "{:?}",
        harness.status_now().alerts
    );
    let regs = collecting_registrations(&harness);
    assert!(regs.iter().all(|reg| !reg.types().contains(&collector::protocol::RealType::SectorIndex)));
    assert!(regs.iter().all(|reg| !reg.types().contains(&collector::protocol::RealType::SectorBreadth)));
    assert!(regs.iter().any(|reg| reg.types() == [collector::protocol::RealType::MarketHours] && reg.wire_items() == [""]));
    assert!(regs.iter().any(|reg| reg.types() == collector::supervise::STOCK_TYPES));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn morning_daemon_falls_back_to_previous_sector_file_when_ka10101_fails() {
    let harness = Harness::start_with(Config { sectors_fail: true, ..Config::default() }, |data| {
        let previous = json!({
            "format_version": 1,
            "date": PREVIOUS_DATE,
            "fetched_at": "2026-11-17T07:20:00+09:00",
            "codes": ["001", "101", "201"],
            "entries": [],
            "replaced": null
        });
        write(&data.join("sectors").join(format!("{PREVIOUS_DATE}.json")), &previous.to_string());
    });
    harness.until(at(8, 0, 0)).await;
    assert!(
        harness.status_now().alerts.iter().any(|alert| alert.message.contains(&PREVIOUS_DATE.to_string())),
        "{:?}",
        harness.status_now().alerts
    );
    let regs = collecting_registrations(&harness);
    let reg_0j = regs.iter().find(|reg| reg.types() == [collector::protocol::RealType::SectorIndex]).expect("이전 업종 코드로 0J를 등록해야 한다");
    let reg_0u = regs.iter().find(|reg| reg.types() == [collector::protocol::RealType::SectorBreadth]).expect("이전 업종 코드로 0U를 등록해야 한다");
    assert_eq!(reg_0j.wire_items(), ["001", "101", "201"]);
    assert_eq!(reg_0u.wire_items(), ["001", "101", "201"]);
    harness.finish().await;
}

async fn telegrams_about_failed_revokes(failing_rounds: &[KstTime]) -> Vec<String> {
    let hook = FakeTelegram::start(Vec::new(), Answer::Accept).await;
    let folder = tempfile::tempdir().unwrap();
    let day = |date: u8| KstDate::new(2026, 11, date).unwrap();
    let harness = Harness::start(Config {
        start: kst(day(21), 5, 0, 0),
        outages: failing_rounds.iter().map(|round| Outage { api: "au10002", from: *round, until: round.plus_secs(25 * 60) }).collect(),
        telegram: Some(hook.telegram(folder.path())),
        seed_history: false,
        seed_today_raw: false,
        ..Config::default()
    });
    harness.until(kst(day(24), 9, 0, 0)).await;
    for _ in 0..200 {
        sleep(Duration::from_secs(1)).await;
        std::thread::sleep(Duration::from_millis(2));
    }
    harness.finish().await;
    let texts: Vec<String> = hook.requests.lock().unwrap().iter().map(|request| request.text.clone()).collect();
    texts.into_iter().filter(|text| text.contains("정기 토큰 재발급 실패")).collect()
}

#[tokio::test(start_paused = true)]
async fn a_failed_reissue_round_on_a_day_off_is_told_once_in_the_next_morning_brief() {
    let saturday = KstDate::new(2026, 11, 21).unwrap();
    for round in [kst(saturday, 6, 0, 0), kst(saturday, 20, 5, 0)] {
        let told = telegrams_about_failed_revokes(&[round]).await;
        assert_eq!(told.len(), 1, "{round}: {told:#?}");
        assert!(told[0].contains("장전 시세 수신 준비 점검"), "{told:#?}");
    }
}

#[tokio::test(start_paused = true)]
async fn failed_reissue_rounds_in_the_morning_and_the_evening_of_one_day_are_told_separately() {
    let monday = KstDate::new(2026, 11, 23).unwrap();
    let told = telegrams_about_failed_revokes(&[kst(monday, 6, 0, 0), kst(monday, 20, 5, 0)]).await;
    assert_eq!(told.len(), 2, "{told:#?}");
}

#[tokio::test(start_paused = true)]
async fn an_issue_in_flight_at_the_close_does_not_cancel_the_evening_round() {
    let harness = Harness::start(Config { start: at(6, 0, 0), ..Config::default() });
    harness.until(at(20, 4, 0)).await;
    *harness.kiwoom.token_latency.lock().unwrap() = Duration::from_secs(3);
    let before = harness.recorder.count("au10002");
    harness.until(at(20, 4, 59)).await;
    harness.launcher.child("collect-01").emit(Event::TokenInvalid { generation: 1 });
    harness.until(at(20, 15, 0)).await;
    let alerts: Vec<String> = harness.status_now().alerts.into_iter().map(|alert| alert.message).filter(|text| text.contains("토큰 재발급")).collect();
    assert!(alerts.is_empty(), "{alerts:?}");
    assert_eq!(harness.recorder.count("au10002") - before, 2, "방금 새로 받은 collect-01만 건너뛴다");
    harness.finish().await;
}
