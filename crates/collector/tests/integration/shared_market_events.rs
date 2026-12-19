use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use browser_contract::market_overview::MarketOverviewPart;
use browser_contract::rankings::RankingInvestor;
use browser_contract::{Market as ApiMarket, ViDirection};
use collector::protocol::KeyName;
use collector::shared::{JobLoop, JobName, LoopStats, Market, Slice};
use domain::KstDate;
use futures::future::BoxFuture;
use serde_json::{Value, json};
use market_time::{Clock, kst};
use server::config::Secret;
use broker_io::kiwoom::auth::KiwoomAuth;
use broker_io::kiwoom::rest::{Access, KiwoomRest};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use shared_data::{DataKind, NET_LEADER_INVESTORS, SharedData};
use tokio::time::sleep;

fn today() -> KstDate {
    KstDate::new(2026, 11, 23).unwrap()
}

#[derive(Default)]
struct FakeMarket {
    theme_calls: AtomicUsize,
    vi_calls: AtomicUsize,
}

fn respond(body: Value) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
    let response = HttpResponse { status: 200, next_key: None, body: body.to_string() };
    Box::pin(async move { Ok(response) })
}

#[derive(Clone)]
struct Wire(Arc<FakeMarket>);

impl Transport for Wire {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        match request.api_id.as_str() {
            "au10001" => respond(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"})),
            "ka90001" => {
                let n = self.0.theme_calls.fetch_add(1, Ordering::SeqCst) + 1;
                let rate = format!("+{n}.25");
                respond(json!({
                    "return_code": 0,
                    "thema_grp": [
                        {"thema_grp_cd": "319", "thema_nm": "조선", "stk_num": "12", "flu_sig": "2", "flu_rt": rate, "rising_stk_num": "9", "fall_stk_num": "3", "dt_prft_rt": rate, "main_stk": "HD현대중공업,한화오션"},
                        {"thema_grp_cd": "100", "thema_nm": "원전", "stk_num": "8", "flu_sig": "5", "flu_rt": "-1.50", "rising_stk_num": "2", "fall_stk_num": "6", "dt_prft_rt": "-1.50", "main_stk": "두산에너빌리티"}
                    ]
                }))
            }
            "ka10054" => {
                self.0.vi_calls.fetch_add(1, Ordering::SeqCst);
                respond(json!({
                    "return_code": 0,
                    "motn_stk": [
                        {
                            "stk_cd": "005930",
                            "stk_nm": "삼성전자",
                            "mrkt_nm": "코스피",
                            "motn_pric": "75000",
                            "trde_cntr_proc_time": "101530",
                            "virelis_time": "000000",
                            "static_stdpc": "68000",
                            "static_dispty_rt": "+10.29",
                            "dynm_dispty_rt": "0.00",
                            "motn_tp": "정적"
                        },
                        {
                            "stk_cd": "247540",
                            "stk_nm": "에코프로비엠",
                            "mrkt_nm": "코스닥",
                            "motn_pric": "182000",
                            "trde_cntr_proc_time": "091205",
                            "virelis_time": "091410",
                            "static_stdpc": "0",
                            "static_dispty_rt": "0.00",
                            "dynm_dispty_rt": "-6.15",
                            "motn_tp": "동적"
                        }
                    ]
                }))
            }
            other => panic!("준비하지 않은 요청: {other}"),
        }
    }
}

fn spawn_job(job: JobName, fake: &Arc<FakeMarket>, clock: &Clock, shared: &Path, period: Duration, slice: Slice) -> tokio::task::JoinHandle<()> {
    let rest = KiwoomRest::new(Arc::new(Wire(fake.clone())), KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None), clock.clone());
    rest.set_access(Access::Open);
    let job_loop = JobLoop { job: job.job(), observation_date: today(), period, slice, peers: Vec::new(), options: Value::Null };
    let (clock, shared) = (clock.clone(), shared.to_owned());
    tokio::spawn(async move {
        let stats = LoopStats::default();
        job_loop.run(Market::Kiwoom(&rest), &KeyName::parse("rest-01").unwrap(), &shared, &clock, &stats).await;
    })
}

#[tokio::test(start_paused = true)]
async fn intraday_themes_job_runs_inside_window_and_publishes_shared_board() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let fake = Arc::new(FakeMarket::default());
    let clock = Clock::fake(kst(today(), 8, 58, 0));
    let task = spawn_job(JobName::IntradayThemes, &fake, &clock, &shared_dir, Duration::from_secs(180), Slice::WHOLE);

    sleep(Duration::from_secs(90)).await;
    assert_eq!(fake.theme_calls.load(Ordering::SeqCst), 0);

    sleep(Duration::from_secs(60)).await;
    assert_eq!(fake.theme_calls.load(Ordering::SeqCst), 1);

    let shared = SharedData::new();
    shared.poll_once(&shared_dir).await;
    let first = shared.intraday_themes.current().expect("intraday themes board");
    assert_eq!(first.header.kind, DataKind::IntradayThemes);
    assert_eq!(first.header.observation_date, "20261123");
    assert_eq!(first.body.themes.len(), 2);
    assert_eq!(first.body.themes[0].code, "319");
    assert_eq!(first.body.themes[0].change_rate, 1.25);
    assert!(first.body.complete);
    assert_eq!(shared.error_count(DataKind::IntradayThemes), 0);
    assert!(shared.age_secs(DataKind::IntradayThemes, clock.now()).is_some());

    sleep(Duration::from_secs(180)).await;
    assert_eq!(fake.theme_calls.load(Ordering::SeqCst), 2);
    shared.poll_once(&shared_dir).await;
    let second = shared.intraday_themes.current().unwrap();
    assert_eq!(second.body.themes[0].change_rate, 2.25);

    task.abort();
}

#[tokio::test(start_paused = true)]
async fn vi_events_job_runs_inside_window_and_shared_data_polls_both_boards() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let fake = Arc::new(FakeMarket::default());
    let clock = Clock::fake(kst(today(), 8, 59, 0));
    let vi_task = spawn_job(JobName::ViEvents, &fake, &clock, &shared_dir, Duration::from_secs(60), Slice::WHOLE);
    let secondary_slice = spawn_job(JobName::ViEvents, &fake, &clock, &shared_dir, Duration::from_secs(60), Slice { index: 1, count: 2 });

    sleep(Duration::from_secs(30)).await;
    assert_eq!(fake.vi_calls.load(Ordering::SeqCst), 0);

    sleep(Duration::from_secs(40)).await;
    assert_eq!(fake.vi_calls.load(Ordering::SeqCst), 1);

    let shared = SharedData::new();
    shared.poll_once(&shared_dir).await;
    let loaded = shared.vi_events.current().expect("vi events board");
    assert_eq!(loaded.header.kind, DataKind::ViEvents);
    assert_eq!(loaded.header.observation_date, "20261123");
    assert_eq!(loaded.body.events.len(), 2);
    assert_eq!(loaded.body.events[0].code, "005930");
    assert_eq!(loaded.body.events[0].name, "삼성전자");
    assert_eq!(loaded.body.events[0].market, ApiMarket::Kospi);
    assert_eq!(loaded.body.events[0].direction, ViDirection::Up);
    assert_eq!(loaded.body.events[0].triggered_at, "10:15:30");
    assert_eq!(loaded.body.events[0].released_at, None);
    assert_eq!(loaded.body.events[0].trigger_price, Some(75_000));
    assert!(loaded.body.events[0].static_vi);
    assert!(!loaded.body.events[0].dynamic_vi);
    assert_eq!(loaded.body.events[0].dispersion_rate, Some(10.29));

    assert_eq!(loaded.body.events[1].code, "247540");
    assert_eq!(loaded.body.events[1].market, ApiMarket::Kosdaq);
    assert_eq!(loaded.body.events[1].direction, ViDirection::Down);
    assert_eq!(loaded.body.events[1].triggered_at, "09:12:05");
    assert_eq!(loaded.body.events[1].released_at.as_deref(), Some("09:14:10"));
    assert!(!loaded.body.events[1].static_vi);
    assert!(loaded.body.events[1].dynamic_vi);
    assert_eq!(loaded.body.events[1].dispersion_rate, Some(-6.15));
    assert_eq!(shared.error_count(DataKind::ViEvents), 0);
    assert!(shared.age_secs(DataKind::ViEvents, clock.now()).is_some());

    vi_task.abort();
    secondary_slice.abort();
}

#[tokio::test(start_paused = true)]
async fn jobs_stop_after_window_end() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let fake = Arc::new(FakeMarket::default());
    let clock = Clock::fake(kst(today(), 15, 34, 30));
    let theme_task = spawn_job(JobName::IntradayThemes, &fake, &clock, &shared_dir, Duration::from_secs(20), Slice::WHOLE);
    let vi_task = spawn_job(JobName::ViEvents, &fake, &clock, &shared_dir, Duration::from_secs(20), Slice::WHOLE);

    sleep(Duration::from_secs(90)).await;
    theme_task.await.unwrap();
    vi_task.await.unwrap();
    assert_eq!(fake.theme_calls.load(Ordering::SeqCst), 2);
    assert_eq!(fake.vi_calls.load(Ordering::SeqCst), 2);
}

#[derive(Default)]
struct PagedViState {
    vi_calls: AtomicUsize,
    vi_cont_calls: AtomicUsize,
}

#[derive(Clone)]
struct PagedViWire(Arc<PagedViState>);

impl Transport for PagedViWire {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        match request.api_id.as_str() {
            "au10001" => respond(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"})),
            "ka10054" => {
                self.0.vi_calls.fetch_add(1, Ordering::SeqCst);
                let cont = request.cont.as_ref().map(|k| k.as_str().to_owned());
                let response = match cont.as_deref() {
                    None => HttpResponse {
                        status: 200,
                        next_key: Some("P2".to_owned()),
                        body: json!({
                            "return_code": 0,
                            "motn_stk": [{
                                "stk_cd": "005930",
                                "stk_nm": "삼성전자",
                                "mrkt_nm": "코스피",
                                "motn_pric": "75000",
                                "trde_cntr_proc_time": "101530",
                                "virelis_time": "000000",
                                "static_stdpc": "68000",
                                "static_dispty_rt": "+10.29",
                                "dynm_dispty_rt": "0.00",
                                "motn_tp": "정적"
                            }]
                        })
                        .to_string(),
                    },
                    Some("P2") => {
                        self.0.vi_cont_calls.fetch_add(1, Ordering::SeqCst);
                        HttpResponse {
                            status: 200,
                            next_key: None,
                            body: json!({
                                "return_code": 0,
                                "motn_stk": [{
                                    "stk_cd": "247540",
                                    "stk_nm": "",
                                    "motn_pric": "182000",
                                    "trde_cntr_proc_time": "091205",
                                    "virelis_time": "091410",
                                    "static_stdpc": "0",
                                    "static_dispty_rt": "0.00",
                                    "dynm_dispty_rt": "-6.15",
                                    "motn_tp": "동적"
                                }]
                            })
                            .to_string(),
                        }
                    }
                    Some(other) => panic!("준비하지 않은 연속 키: {other}"),
                };
                Box::pin(async move { Ok(response) })
            }
            other => panic!("준비하지 않은 요청: {other}"),
        }
    }
}

#[tokio::test(start_paused = true)]
async fn vi_events_job_walks_ka10054_continuation_pages_and_leaves_unresolved_name_empty() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let state = Arc::new(PagedViState::default());
    let clock = Clock::fake(kst(today(), 9, 5, 0));
    let rest = KiwoomRest::new(
        Arc::new(PagedViWire(state.clone())),
        KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None),
        clock.clone(),
    );
    rest.set_access(Access::Open);
    let job_loop = JobLoop {
        job: JobName::ViEvents.job(),
        observation_date: today(),
        period: Duration::from_secs(60),
        slice: Slice::WHOLE,
        peers: Vec::new(),
        options: Value::Null,
    };
    let task = tokio::spawn({
        let (clock, shared_dir) = (clock.clone(), shared_dir.clone());
        async move {
            let stats = LoopStats::default();
            job_loop.run(Market::Kiwoom(&rest), &KeyName::parse("rest-01").unwrap(), &shared_dir, &clock, &stats).await;
        }
    });

    sleep(Duration::from_secs(5)).await;
    let shared = SharedData::new();
    shared.poll_once(&shared_dir).await;
    let loaded = shared.vi_events.current().expect("vi events board");
    task.abort();

    assert_eq!(state.vi_calls.load(Ordering::SeqCst), 2);
    assert_eq!(state.vi_cont_calls.load(Ordering::SeqCst), 1);
    let codes: Vec<&str> = loaded.body.events.iter().map(|e| e.code.as_str()).collect();
    assert_eq!(codes, vec!["005930", "247540"]);
    assert_eq!(loaded.body.events[1].name, "");
}

#[derive(Default)]
struct FakeStockLists {
    net_calls: AtomicUsize,
    limit_calls: AtomicUsize,
    extreme_calls: AtomicUsize,
    surge_calls: AtomicUsize,
    vi_calls: AtomicUsize,
    net_round: AtomicUsize,
    featured_round: AtomicUsize,
    failing_orgns: Mutex<HashSet<String>>,
    fail_extreme: AtomicBool,
    fail_all_featured: AtomicBool,
}

#[derive(Clone)]
struct StockListsWire(Arc<FakeStockLists>);

fn kiwoom_refused() -> Value {
    json!({"return_code": 2, "return_msg": "[1511:필수]"})
}

impl Transport for StockListsWire {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let body: Value = serde_json::from_str(request.body.expose()).unwrap_or(Value::Null);
        match request.api_id.as_str() {
            "au10001" => respond(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"})),
            "ka10065" => {
                self.0.net_calls.fetch_add(1, Ordering::SeqCst);
                let orgn = body["orgn_tp"].as_str().unwrap_or_default().to_owned();
                if self.0.failing_orgns.lock().unwrap().contains(&orgn) {
                    return respond(kiwoom_refused());
                }
                let round = self.0.net_round.load(Ordering::SeqCst).max(1);
                let is_buy = body["trde_tp"].as_str() == Some("1");
                let is_kospi = body["mrkt_tp"].as_str() == Some("001");
                let (code, name) = if is_kospi { ("005930", "삼성전자") } else { ("247540", "에코프로비엠") };
                let amount = if is_buy { format!("+{}00", round) } else { format!("-{}00", round) };
                respond(json!({
                    "opmr_invsr_trde_upper": [
                        {"stk_cd": code, "stk_nm": name, "sel_qty": "-100", "buy_qty": "+100", "netslmt": amount}
                    ],
                    "return_code": 0,
                    "return_msg": "정상"
                }))
            }
            "ka10017" => {
                self.0.limit_calls.fetch_add(1, Ordering::SeqCst);
                if self.0.fail_all_featured.load(Ordering::SeqCst) {
                    return respond(kiwoom_refused());
                }
                let round = self.0.featured_round.load(Ordering::SeqCst).max(1);
                let is_up = body["updown_tp"].as_str() == Some("1");
                let (code, name, price, rate) = if is_up {
                    ("005930", "삼성전자", format!("+{}", 70_000 + round * 100), "+29.98")
                } else {
                    ("247540", "에코프로비엠", "-100,000".to_owned(), "-29.90")
                };
                respond(json!({
                    "updown_pric": [
                        {"stk_cd": code, "stk_nm": name, "cur_prc": price, "flu_rt": rate, "cnt": "2"}
                    ],
                    "return_code": 0,
                    "return_msg": "정상"
                }))
            }
            "ka10016" => {
                self.0.extreme_calls.fetch_add(1, Ordering::SeqCst);
                if self.0.fail_all_featured.load(Ordering::SeqCst) || self.0.fail_extreme.load(Ordering::SeqCst) {
                    return respond(kiwoom_refused());
                }
                let is_high = body["ntl_tp"].as_str() == Some("1");
                let rows = if is_high {
                    json!([{"stk_cd": "000660", "stk_nm": "SK하이닉스", "cur_prc": "+190,000", "flu_rt": "+2.50", "high_pric": "+190,000", "low_pric": "+185,000"}])
                } else {
                    json!([])
                };
                respond(json!({"ntl_pric": rows, "return_code": 0, "return_msg": "정상"}))
            }
            "ka10023" => {
                self.0.surge_calls.fetch_add(1, Ordering::SeqCst);
                if self.0.fail_all_featured.load(Ordering::SeqCst) {
                    return respond(kiwoom_refused());
                }
                respond(json!({
                    "trde_qty_sdnin": [
                        {"stk_cd": "035420", "stk_nm": "NAVER", "cur_prc": "+250,000", "flu_rt": "+3.20", "now_trde_qty": "1000", "sdnin_qty": "+500", "sdnin_rt": "+250.00"}
                    ],
                    "return_code": 0,
                    "return_msg": "정상"
                }))
            }
            "ka10054" => {
                self.0.vi_calls.fetch_add(1, Ordering::SeqCst);
                if self.0.fail_all_featured.load(Ordering::SeqCst) {
                    return respond(kiwoom_refused());
                }
                respond(json!({
                    "motn_stk": [
                        {
                            "stk_cd": "005380",
                            "stk_nm": "현대차",
                            "motn_pric": "210000",
                            "trde_cntr_proc_time": "093100",
                            "virelis_time": "000000",
                            "static_stdpc": "200000",
                            "static_dispty_rt": "+5.00",
                            "dynm_dispty_rt": "0.00",
                            "viaplc_tp": "정적",
                            "vimotn_cnt": "1"
                        }
                    ],
                    "return_code": 0,
                    "return_msg": "정상"
                }))
            }
            other => panic!("준비하지 않은 요청: {other}"),
        }
    }
}

fn spawn_stock_list_job(
    job: JobName,
    fake: &Arc<FakeStockLists>,
    clock: &Clock,
    shared: &Path,
    period: Duration,
    slice: Slice,
) -> (tokio::task::JoinHandle<()>, Arc<LoopStats>) {
    let rest = KiwoomRest::new(
        Arc::new(StockListsWire(fake.clone())),
        KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None),
        clock.clone(),
    );
    rest.set_access(Access::Open);
    let job_loop = JobLoop { job: job.job(), observation_date: today(), period, slice, peers: Vec::new(), options: Value::Null };
    let stats = Arc::new(LoopStats::default());
    let (clock, shared, loop_stats) = (clock.clone(), shared.to_owned(), stats.clone());
    let handle = tokio::spawn(async move {
        job_loop.run(Market::Kiwoom(&rest), &KeyName::parse("rest-01").unwrap(), &shared, &clock, &loop_stats).await;
    });
    (handle, stats)
}

#[tokio::test(start_paused = true)]
async fn net_leaders_job_publishes_all_investors_preserves_last_good_on_partial_failure_and_resumes_from_disk() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let fake = Arc::new(FakeStockLists::default());
    fake.net_round.store(1, Ordering::SeqCst);
    let clock = Clock::fake(kst(today(), 8, 58, 0));

    let (primary, primary_stats) = spawn_stock_list_job(JobName::NetLeaders, &fake, &clock, &shared_dir, Duration::from_secs(120), Slice::WHOLE);
    let (secondary, _) = spawn_stock_list_job(JobName::NetLeaders, &fake, &clock, &shared_dir, Duration::from_secs(120), Slice { index: 1, count: 2 });

    sleep(Duration::from_secs(90)).await;
    assert_eq!(fake.net_calls.load(Ordering::SeqCst), 0);

    sleep(Duration::from_secs(70)).await;
    assert_eq!(fake.net_calls.load(Ordering::SeqCst), 36);
    assert_eq!(primary_stats.runs(), 1);
    assert_eq!(primary_stats.last_error(), None);

    let shared = SharedData::new();
    shared.poll_once(&shared_dir).await;
    let first = shared.market_net_leaders.current().expect("net leaders board");
    assert_eq!(first.header.kind, DataKind::MarketNetLeaders);
    assert_eq!(first.header.observation_date, "20261123");
    let investors: Vec<RankingInvestor> = first.body.boards.iter().map(|board| board.investor).collect();
    assert_eq!(investors, NET_LEADER_INVESTORS);
    assert_eq!(first.body.find(RankingInvestor::Foreign).unwrap().kospi.net_buy[0].net_eok, 1.0);
    assert_eq!(first.body.find(RankingInvestor::Institution).unwrap().kospi.net_buy[0].net_eok, 1.0);
    assert_eq!(shared.error_count(DataKind::MarketNetLeaders), 0);

    fake.net_round.store(2, Ordering::SeqCst);
    fake.failing_orgns.lock().unwrap().insert("9000".to_owned());
    sleep(Duration::from_secs(120)).await;
    assert_eq!(primary_stats.runs(), 2);
    assert!(primary_stats.last_error().as_deref().is_some_and(|message| message.contains("1개 주체")));

    shared.poll_once(&shared_dir).await;
    let second = shared.market_net_leaders.current().unwrap();
    assert_eq!(second.body.boards.len(), 9);
    assert_eq!(second.body.find(RankingInvestor::Foreign).unwrap().kospi.net_buy[0].net_eok, 1.0);
    assert_eq!(second.body.find(RankingInvestor::Institution).unwrap().kospi.net_buy[0].net_eok, 2.0);

    primary.abort();
    secondary.abort();

    fake.net_round.store(3, Ordering::SeqCst);
    let (restarted, restarted_stats) = spawn_stock_list_job(JobName::NetLeaders, &fake, &clock, &shared_dir, Duration::from_secs(120), Slice::WHOLE);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(restarted_stats.runs(), 1);
    assert!(restarted_stats.last_error().as_deref().is_some_and(|message| message.contains("1개 주체")));

    shared.poll_once(&shared_dir).await;
    let resumed = shared.market_net_leaders.current().unwrap();
    assert_eq!(resumed.body.boards.len(), 9);
    assert_eq!(resumed.body.find(RankingInvestor::Foreign).unwrap().kospi.net_buy[0].net_eok, 1.0);
    assert_eq!(resumed.body.find(RankingInvestor::Institution).unwrap().kospi.net_buy[0].net_eok, 3.0);

    restarted.abort();
}

#[tokio::test(start_paused = true)]
async fn featured_job_publishes_all_lists_isolates_partial_failures_and_keeps_snapshot_when_all_fail() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let fake = Arc::new(FakeStockLists::default());
    fake.featured_round.store(1, Ordering::SeqCst);
    let clock = Clock::fake(kst(today(), 8, 59, 0));

    let (primary, primary_stats) = spawn_stock_list_job(JobName::Featured, &fake, &clock, &shared_dir, Duration::from_secs(60), Slice::WHOLE);
    let (secondary, _) = spawn_stock_list_job(JobName::Featured, &fake, &clock, &shared_dir, Duration::from_secs(60), Slice { index: 1, count: 2 });

    sleep(Duration::from_secs(30)).await;
    assert_eq!(fake.limit_calls.load(Ordering::SeqCst), 0);

    sleep(Duration::from_secs(45)).await;
    assert_eq!(primary_stats.runs(), 1);
    assert_eq!(primary_stats.last_error(), None);
    assert_eq!(
        (
            fake.limit_calls.load(Ordering::SeqCst),
            fake.extreme_calls.load(Ordering::SeqCst),
            fake.surge_calls.load(Ordering::SeqCst),
            fake.vi_calls.load(Ordering::SeqCst),
        ),
        (2, 2, 1, 1)
    );

    let shared = SharedData::new();
    shared.poll_once(&shared_dir).await;
    let first = shared.market_featured.current().expect("featured board");
    assert_eq!(first.header.kind, DataKind::MarketFeatured);
    assert_eq!(first.header.observation_date, "20261123");
    assert!(matches!(&first.body.card.limit_up, MarketOverviewPart::Ok { value } if value.stocks[0].price == Some(70_100)));
    assert!(matches!(&first.body.card.limit_down, MarketOverviewPart::Ok { value } if value.total == 1));
    assert!(matches!(&first.body.card.new_high, MarketOverviewPart::Ok { value } if value.total == 1));
    assert!(matches!(&first.body.card.new_low, MarketOverviewPart::Ok { value } if value.total == 0));
    assert!(matches!(&first.body.card.volume_surge, MarketOverviewPart::Ok { value } if value.total == 1));
    assert!(matches!(&first.body.card.vi, MarketOverviewPart::Ok { value } if value.total == 1));

    fake.featured_round.store(2, Ordering::SeqCst);
    fake.fail_extreme.store(true, Ordering::SeqCst);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(primary_stats.runs(), 2);
    assert!(primary_stats.last_error().as_deref().is_some_and(|message| message.contains("2건")));

    shared.poll_once(&shared_dir).await;
    let second = shared.market_featured.current().unwrap();
    assert!(matches!(&second.body.card.limit_up, MarketOverviewPart::Ok { value } if value.stocks[0].price == Some(70_200)));
    assert!(matches!(&second.body.card.new_high, MarketOverviewPart::Failed { .. }));
    assert!(matches!(&second.body.card.new_low, MarketOverviewPart::Failed { .. }));
    assert!(matches!(&second.body.card.volume_surge, MarketOverviewPart::Ok { value } if value.total == 1));
    assert!(matches!(&second.body.card.vi, MarketOverviewPart::Ok { value } if value.total == 1));

    fake.featured_round.store(3, Ordering::SeqCst);
    fake.fail_all_featured.store(true, Ordering::SeqCst);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(primary_stats.runs(), 3);
    assert!(primary_stats.last_error().as_deref().is_some_and(|message| message.contains("6건을 모두")));

    shared.poll_once(&shared_dir).await;
    let third = shared.market_featured.current().unwrap();
    assert_eq!(third.body, second.body);
    assert_eq!(third.header.written_at, second.header.written_at);

    primary.abort();
    secondary.abort();
}

#[tokio::test(start_paused = true)]
async fn stock_list_jobs_stop_after_window_end() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let fake = Arc::new(FakeStockLists::default());
    let clock = Clock::fake(kst(today(), 15, 34, 40));

    let (net_task, net_stats) = spawn_stock_list_job(JobName::NetLeaders, &fake, &clock, &shared_dir, Duration::from_secs(60), Slice::WHOLE);
    let (featured_task, featured_stats) = spawn_stock_list_job(JobName::Featured, &fake, &clock, &shared_dir, Duration::from_secs(60), Slice::WHOLE);

    sleep(Duration::from_secs(90)).await;
    net_task.await.unwrap();
    featured_task.await.unwrap();
    assert_eq!(net_stats.runs(), 1);
    assert_eq!(featured_stats.runs(), 1);
}
