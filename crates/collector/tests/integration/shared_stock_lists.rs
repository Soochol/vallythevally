use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use broker_io::kiwoom::auth::KiwoomAuth;
use broker_io::kiwoom::rest::{Access, KiwoomRest};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use browser_contract::market_overview::{MarketOverviewPart, NetLeaderInvestor, NetLeaderPeriod};
use collector::protocol::KeyName;
use collector::shared::{JobLoop, JobName, LoopStats, Market, Slice};
use domain::KstDate;
use futures::future::BoxFuture;
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::config::Secret;
use shared_data::{DataKind, SharedData};
use tokio::time::sleep;

fn today() -> KstDate {
    KstDate::new(2026, 11, 23).unwrap()
}

fn respond(body: Value) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
    let response = HttpResponse { status: 200, next_key: None, body: body.to_string() };
    Box::pin(async move { Ok(response) })
}

fn kiwoom_refused() -> Value {
    json!({"return_code": 2, "return_msg": "[1511:필수]"})
}

#[derive(Default)]
struct FakeStockLists {
    net_calls: AtomicUsize,
    period_asks: Mutex<Vec<(String, String, String)>>,
    limit_calls: AtomicUsize,
    extreme_calls: AtomicUsize,
    surge_calls: AtomicUsize,
    vi_calls: AtomicUsize,
    net_round: AtomicUsize,
    featured_round: AtomicUsize,
    failing_orgns: Mutex<HashSet<String>>,
    fail_all_net: AtomicBool,
    fail_extreme: AtomicBool,
    fail_all_featured: AtomicBool,
}

#[derive(Clone)]
struct StockListsWire(Arc<FakeStockLists>);

impl Transport for StockListsWire {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let body: Value = serde_json::from_str(request.body.expose()).unwrap_or(Value::Null);
        match request.api_id.as_str() {
            "au10001" => respond(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"})),
            "ka10065" => {
                self.0.net_calls.fetch_add(1, Ordering::SeqCst);
                let orgn = body["orgn_tp"].as_str().unwrap_or_default().to_owned();
                if self.0.fail_all_net.load(Ordering::SeqCst) || self.0.failing_orgns.lock().unwrap().contains(&orgn) {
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
            "ka10058" => {
                let ask = |field: &str| body[field].as_str().unwrap_or_default().to_owned();
                self.0.period_asks.lock().unwrap().push((ask("strt_dt"), ask("end_dt"), ask("invsr_tp")));
                if self.0.fail_all_net.load(Ordering::SeqCst) {
                    return respond(kiwoom_refused());
                }
                let rows = match ask("strt_dt") == ask("end_dt") {
                    true => json!([]),
                    false => json!([{"stk_cd": "000660", "stk_nm": "SK하이닉스", "netslmt_amt": "+7700"}]),
                };
                respond(json!({"invsr_daly_trde_stk": rows, "return_code": 0, "return_msg": "정상"}))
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
async fn net_leaders_job_publishes_all_investors_preserves_last_good_skips_write_on_total_failure_and_resumes_from_disk() {
    let tmp = tempfile::tempdir().unwrap();
    let shared_dir = tmp.path().join("shared");
    let fake = Arc::new(FakeStockLists::default());
    fake.net_round.store(1, Ordering::SeqCst);
    let clock = Clock::fake(kst(today(), 8, 58, 0));

    let (primary, primary_stats) = spawn_stock_list_job(JobName::NetLeaders, &fake, &clock, &shared_dir, Duration::from_secs(120), Slice::WHOLE);
    let (secondary, _) = spawn_stock_list_job(JobName::NetLeaders, &fake, &clock, &shared_dir, Duration::from_secs(120), Slice { index: 1, count: 2 });

    sleep(Duration::from_secs(90)).await;
    assert_eq!(fake.net_calls.load(Ordering::SeqCst), 0);

    sleep(Duration::from_secs(80)).await;
    assert_eq!(fake.net_calls.load(Ordering::SeqCst), 24, "확정 목록이 비면 잠정 목록이 있는 여섯 주체만 다시 묻는다");
    let ranges: HashSet<(String, String)> = fake.period_asks.lock().unwrap().iter().map(|(from, to, _)| (from.clone(), to.clone())).collect();
    let until_today = ["20261123", "20261119", "20261117", "20261110", "20261027"].map(|from| (from.to_owned(), "20261123".to_owned()));
    assert_eq!(ranges, HashSet::from(until_today));
    assert_eq!(primary_stats.runs(), 1);
    assert_eq!(primary_stats.last_error(), None);

    let shared = SharedData::new();
    shared.poll_once(&shared_dir).await;
    let first = shared.market_net_leaders.current().expect("net leaders board");
    assert_eq!(first.header.kind, DataKind::MarketNetLeaders);
    assert_eq!(first.header.observation_date, "20261123");
    let lists: Vec<(NetLeaderInvestor, NetLeaderPeriod)> = first.body.boards.iter().map(|board| (board.investor, board.period)).collect();
    let every_list: Vec<_> = NetLeaderPeriod::ALL.into_iter().flat_map(|period| NetLeaderInvestor::ALL.map(|investor| (investor, period))).collect();
    assert_eq!(lists, every_list);
    assert_eq!(first.body.find(NetLeaderInvestor::PrivateFund, NetLeaderPeriod::Days20).unwrap().kospi.net_buy[0].net_eok, 77.0);
    assert_eq!(first.body.find(NetLeaderInvestor::Foreign, NetLeaderPeriod::Days1).unwrap().kospi.net_buy[0].net_eok, 1.0);
    assert_eq!(first.body.find(NetLeaderInvestor::Institution, NetLeaderPeriod::Days1).unwrap().kospi.net_buy[0].net_eok, 1.0);
    assert_eq!(shared.error_count(DataKind::MarketNetLeaders), 0);

    fake.net_round.store(2, Ordering::SeqCst);
    fake.failing_orgns.lock().unwrap().insert("9000".to_owned());
    sleep(Duration::from_secs(120)).await;
    assert_eq!(primary_stats.runs(), 2);
    assert!(primary_stats.last_error().as_deref().is_some_and(|message| message.contains("1개 목록")));

    shared.poll_once(&shared_dir).await;
    let second = shared.market_net_leaders.current().unwrap();
    assert_eq!(second.body.boards.len(), 50);
    assert_eq!(second.body.find(NetLeaderInvestor::Foreign, NetLeaderPeriod::Days1).unwrap().kospi.net_buy[0].net_eok, 1.0);
    assert_eq!(second.body.find(NetLeaderInvestor::Institution, NetLeaderPeriod::Days1).unwrap().kospi.net_buy[0].net_eok, 2.0);
    assert!(second.header.written_at > first.header.written_at);

    fake.net_round.store(3, Ordering::SeqCst);
    fake.fail_all_net.store(true, Ordering::SeqCst);
    sleep(Duration::from_secs(120)).await;
    assert_eq!(primary_stats.runs(), 3);
    assert!(primary_stats.last_error().as_deref().is_some_and(|message| message.contains("20개 목록")));

    shared.poll_once(&shared_dir).await;
    let after_total_failure = shared.market_net_leaders.current().unwrap();
    assert_eq!(after_total_failure.body, second.body);
    assert_eq!(after_total_failure.header.written_at, second.header.written_at);

    primary.abort();
    secondary.abort();

    fake.fail_all_net.store(false, Ordering::SeqCst);
    fake.net_round.store(4, Ordering::SeqCst);
    let (restarted, restarted_stats) = spawn_stock_list_job(JobName::NetLeaders, &fake, &clock, &shared_dir, Duration::from_secs(120), Slice::WHOLE);
    sleep(Duration::from_secs(60)).await;
    assert_eq!(restarted_stats.runs(), 1);
    assert!(restarted_stats.last_error().as_deref().is_some_and(|message| message.contains("1개 목록")));

    shared.poll_once(&shared_dir).await;
    let resumed = shared.market_net_leaders.current().unwrap();
    assert_eq!(resumed.body.boards.len(), 50);
    assert_eq!(resumed.body.find(NetLeaderInvestor::Foreign, NetLeaderPeriod::Days1).unwrap().kospi.net_buy[0].net_eok, 1.0);
    assert_eq!(resumed.body.find(NetLeaderInvestor::Institution, NetLeaderPeriod::Days1).unwrap().kospi.net_buy[0].net_eok, 4.0);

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
    let evening_clock = Clock::fake(kst(today(), 19, 59, 40));

    let (net_task, net_stats) = spawn_stock_list_job(JobName::NetLeaders, &fake, &evening_clock, &shared_dir, Duration::from_secs(60), Slice::WHOLE);
    let (featured_task, featured_stats) = spawn_stock_list_job(JobName::Featured, &fake, &clock, &shared_dir, Duration::from_secs(60), Slice::WHOLE);

    sleep(Duration::from_secs(90)).await;
    net_task.await.unwrap();
    featured_task.await.unwrap();
    assert_eq!(net_stats.runs(), 1);
    assert_eq!(featured_stats.runs(), 1);
}
