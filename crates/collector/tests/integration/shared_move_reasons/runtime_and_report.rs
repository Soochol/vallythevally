use std::collections::HashMap;
use std::path::Path;
use std::process::ExitCode;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use broker_io::instance::InstanceLock;
use broker_io::kiwoom::auth::KiwoomAuth;
use broker_io::kiwoom::rest::{Access, KiwoomRest};
use broker_io::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use collector::protocol::KeyName;
use collector::shared::move_reasons::{
    MoveDirection, MoveReasonConfig, MoveReasonEvent, NewsReason, NewsSourceKind, PeerMove, ReasonDetail,
    ReasonKind, ThemeReason, ThemeSource, append_events, build_report, events_path, format_summary,
    read_events, run_report_cli,
};
use collector::shared::{JobCall, JobLoop, JobName, LoopStats, Market, Slice};
use domain::{KstDate, ListingRow};
use futures::future::BoxFuture;
use market_time::{Clock, kst};
use rest_pool::{LaneSpec, PoolSettings, RestPool};
use serde_json::{Value, json};
use server::config::Secret;
use server::news::{NewsCache, news_list, parse_list_query};
use shared_data::{DataKind, IntradayThemesBody, ThemeEntry};
use tokio::sync::{Notify, oneshot};
use tokio::time::sleep;


use super::helpers::*;

#[tokio::test(start_paused = true)]
async fn ac1_runs_every_minute_in_regular_hours_for_common_stocks_only_and_skips_holidays_weekends_and_off_hours() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let cal_dir = shared.join("calendar");
    std::fs::create_dir_all(&cal_dir).unwrap();
    std::fs::write(
        cal_dir.join("holidays-2026.json"),
        r#"{"version":1,"year":2026,"holidays":[{"date":20261123}]}"#,
    )
    .unwrap();
    std::fs::write(
        cal_dir.join("overrides.json"),
        r#"{"version":1,"days":[{"kind":"closed","date":20261124}]}"#,
    )
    .unwrap();

    let trading_day = KstDate::new(2026, 11, 25).unwrap();
    let symbols = vec![
        common_row("005930", "삼성전자", "0"),
        common_row("247540", "에코프로비엠", "10"),
        common_row("005935", "삼성전자우", "0"),
        common_row("069500", "KODEX 200", "8"),
        common_row("395400", "SK리츠", "6"),
        common_row("520100", "가상ETN", "60"),
        ListingRow {
            code: "450000".into(),
            name: "가상스팩1호".into(),
            market_code: "10".into(),
            company_class_name: "스팩".into(),
            ..Default::default()
        },
    ];
    write_symbols(shared, trading_day, &symbols);
    write_quotes(
        shared,
        trading_day,
        kst(trading_day, 9, 0, 0).unix(),
        vec![
            snapshot_row("005930", trading_day, 0.5, 500),
            snapshot_row("247540", trading_day, -0.5, 500),
            snapshot_row("005935", trading_day, 5.0, 2000),
            snapshot_row("069500", trading_day, 5.0, 2000),
            snapshot_row("395400", trading_day, 5.0, 2000),
            snapshot_row("520100", trading_day, 5.0, 2000),
            snapshot_row("450000", trading_day, 5.0, 2000),
        ],
    );

    let transport = Arc::new(ScriptedNewsTransport::default());
    let job = JobName::MoveReasons.job();

    for (day, h, m) in [
        (KstDate::new(2026, 11, 21).unwrap(), 10, 0),
        (KstDate::new(2026, 11, 22).unwrap(), 10, 0),
        (KstDate::new(2026, 11, 23).unwrap(), 10, 0),
        (KstDate::new(2026, 11, 24).unwrap(), 10, 0),
        (trading_day, 8, 59),
        (trading_day, 15, 31),
    ] {
        let clock = Clock::fake(kst(day, h, m, 0));
        let rest = make_rest(transport.clone(), &clock);
        run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;
    }
    assert_eq!(transport.total_news_calls(), 0);
    assert!(!events_path(shared, trading_day).exists());

    let clock = Clock::fake(kst(trading_day, 8, 59, 0));
    let rest = make_rest(transport.clone(), &clock);
    let job_loop = JobLoop {
        job: JobName::MoveReasons.job(),
        observation_date: trading_day,
        period: Duration::from_secs(60),
        slice: Slice::WHOLE,
        peers: Vec::new(),
        options: Value::Null,
    };
    let stats = Arc::new(LoopStats::default());
    let task = tokio::spawn({
        let clock = clock.clone();
        let shared = shared.to_path_buf();
        let stats = stats.clone();
        async move {
            job_loop
                .run(Market::Kiwoom(&rest), &KeyName::parse("rest-01").unwrap(), &shared, &clock, &stats)
                .await;
        }
    });
    sleep(Duration::from_secs(30)).await;
    assert_eq!(transport.total_news_calls(), 0);

    sleep(Duration::from_secs(180)).await;
    task.abort();

    let events = read_events(&events_path(shared, trading_day)).unwrap();
    let ticks: Vec<(i64, usize)> = events
        .iter()
        .filter_map(|e| match e {
            MoveReasonEvent::MinuteTick { at, evaluated_stocks, .. } => Some((*at, *evaluated_stocks)),
            _ => None,
        })
        .collect();
    assert_eq!(ticks.len(), 3);
    assert_eq!(ticks[0].0, kst(trading_day, 9, 0, 0).unix());
    assert_eq!(ticks[1].0, kst(trading_day, 9, 1, 0).unix());
    assert_eq!(ticks[2].0, kst(trading_day, 9, 2, 0).unix());
    assert!(ticks.iter().all(|(_, count)| *count == 2));
}


fn make_pool_lane(root: &Path, name: &str) -> LaneSpec {
    let token_path = root.join(name).join("token.json");
    let credential = credential_id(&format!("FAKE-{name}"));
    let lock = InstanceLock::acquire(&token_path.with_file_name("collector.lock")).unwrap();
    let saved = Saved {
        credential: Some(credential.clone()),
        token: Some(SavedToken {
            value: format!("TOKEN-{name}"),
            expires_dt: "20991231000000".to_owned(),
            issued_at: 1_796_000_000,
        }),
        last_request_at: 1_796_000_000,
        ..Saved::default()
    };
    TokenFile::new(token_path.clone(), &lock).save(&saved).unwrap();
    LaneSpec { name: name.to_owned(), token_path, credential }
}

struct PriorityProbeTransport {
    first_entered: Arc<Notify>,
    first_release: Mutex<Option<oneshot::Receiver<()>>>,
    arrival_order: Mutex<Vec<String>>,
}

impl Transport for PriorityProbeTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let payload: Value = serde_json::from_str(request.body.expose()).unwrap();
        let stk_cd = payload["stk_cd"].as_str().unwrap_or("").to_owned();
        let label = if stk_cd.is_empty() { "bg:market".to_owned() } else { format!("stock:{stk_cd}") };
        self.arrival_order.lock().unwrap().push(label);

        if stk_cd.is_empty()
            && let Some(rx) = self.first_release.lock().unwrap().take()
        {
            let entered = Arc::clone(&self.first_entered);
            return Box::pin(async move {
                entered.notify_one();
                let _ = rx.await;
                Ok(HttpResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "result_list": []}).to_string(),
                })
            });
        }
        ok_response(json!({
            "return_code": 0,
            "result_list": [{
                "ssil": "20261125",
                "ctim": "091500",
                "nwck": "0001",
                "nwgbcd": "24",
                "ngbcd": "02",
                "stk_cd": stk_cd,
                "nwobj": "사용자 뉴스 응답",
                "nwissr": "이데일리",
                "hnam": "삼성전자"
            }]
        }))
    }
}

#[tokio::test(start_paused = true)]
async fn ac7_caps_news_calls_at_10_per_minute_prioritizes_user_news_and_isolates_faults() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let day = KstDate::new(2026, 11, 25).unwrap();

    let mut symbols = Vec::new();
    let mut rows = Vec::new();
    let mut theme_members = Vec::new();
    for i in 0..35 {
        let code = format!("{:06}", 100_000 + i * 10);
        symbols.push(common_row(&code, &format!("가상종목{i}"), "0"));
        rows.push(snapshot_row(&code, day, 4.0 + (i as f64) * 0.1, 1_000 + (i as u64) * 100));
        if i < 5 {
            theme_members.push(code);
        }
    }
    write_symbols(shared, day, &symbols);
    write_quotes(shared, day, kst(day, 9, 15, 0).unix(), rows);
    write_kiwoom_themes(shared, day, vec![ThemeEntry { code: "319".into(), name: "조선".into(), members: theme_members }]);

    let transport = Arc::new(ScriptedNewsTransport::default());
    *transport.market_rows.lock().unwrap() = vec![
        news_row(day, "091000", "0001", ("11", "01"), "인포스탁", "[특징주★] 오전 특징 종목 1", ""),
        news_row(day, "091001", "0002", ("11", "01"), "인포스탁", "[특징주★] 오전 특징 종목 2", ""),
        news_row(day, "091002", "0003", ("11", "02"), "인포스탁", "[테마동향] 오전 특징 테마 1", ""),
    ];

    let clock = Clock::frozen(kst(day, 9, 15, 0));
    let rest = make_rest(transport.clone(), &clock);
    let job = JobName::MoveReasons.job();
    run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    assert!(transport.total_news_calls() <= 10);
    assert_eq!(transport.total_news_calls(), 10);
    let events = read_events(&events_path(shared, day)).unwrap();
    let last_tick = events
        .iter()
        .rev()
        .find_map(|e| match e {
            MoveReasonEvent::MinuteTick { news_list_calls, news_article_calls, .. } => {
                Some(news_list_calls + news_article_calls)
            }
            _ => None,
        })
        .unwrap();
    assert_eq!(last_tick, 10);

    let pool_dir = tempfile::tempdir().unwrap();
    let pool_clock = Clock::frozen(kst(day, 9, 15, 0));
    let first_entered = Arc::new(Notify::new());
    let (release_tx, release_rx) = oneshot::channel();
    let probe = Arc::new(PriorityProbeTransport {
        first_entered: Arc::clone(&first_entered),
        first_release: Mutex::new(Some(release_rx)),
        arrival_order: Mutex::new(Vec::new()),
    });
    let pool = Arc::new(RestPool::unpaced(
        vec![make_pool_lane(pool_dir.path(), "lane-1")],
        probe.clone(),
        pool_clock.clone(),
        PoolSettings { total_per_second: None, max_in_flight_per_lane: 4, shared_percent: 15 },
    ));
    pool.refresh_tokens();

    let entered = first_entered.notified();
    tokio::pin!(entered);
    entered.as_mut().enable();

    let bg_pool = Arc::clone(&pool);
    let bg_clock = pool_clock.clone();
    let bg_shared = shared.to_path_buf();
    let bg_task = tokio::spawn(async move {
        let bg_job = JobName::MoveReasons.job();
        let call = JobCall {
            observation_date: day,
            slice: Slice::WHOLE,
            peers: &[],
            period: Duration::from_secs(60),
            market: Market::Pool(&bg_pool),
            shared_dir: &bg_shared,
            key: &KeyName::parse("pool").unwrap(),
            clock: &bg_clock,
            options: &Value::Null,
        };
        bg_job.run(call).await.unwrap();
    });
    entered.await;

    let cache = NewsCache::default();
    let query = parse_list_query(&HashMap::from([
        ("date".to_owned(), "2026-11-25".to_owned()),
        ("symbol".to_owned(), "005930".to_owned()),
    ]))
    .unwrap();
    let user_page = news_list(&pool, &cache, &pool_clock, query).await.unwrap();
    assert_eq!(user_page.items.len(), 1);
    assert_eq!(
        probe.arrival_order.lock().unwrap().as_slice(),
        ["bg:market", "stock:005930"],
        "사용자 뉴스 조회가 대기 중인 배경 호출보다 먼저 처리되어야 한다"
    );
    release_tx.send(()).unwrap();
    bg_task.await.unwrap();

    let fault_dir = tempfile::tempdir().unwrap();
    let fault_shared = fault_dir.path();
    write_symbols(fault_shared, day, &symbols[..5]);
    write_quotes(
        fault_shared,
        day,
        kst(day, 9, 16, 0).unix(),
        (0..5)
            .map(|i| snapshot_row(&format!("{:06}", 100_000 + i * 10), day, 4.0, 2_000))
            .collect(),
    );
    write_kiwoom_themes(
        fault_shared,
        day,
        vec![ThemeEntry {
            code: "319".into(),
            name: "조선".into(),
            members: (0..5).map(|i| format!("{:06}", 100_000 + i * 10)).collect(),
        }],
    );

    let fault_transport = Arc::new(ScriptedNewsTransport::default());
    fault_transport.fail_http_500.store(true, Ordering::SeqCst);
    let fault_clock = Clock::frozen(kst(day, 9, 16, 0));
    let fault_rest = make_rest(fault_transport.clone(), &fault_clock);
    let fault_job = JobName::MoveReasons.job();
    run_one_tick(fault_job.as_ref(), &fault_rest, fault_shared, day, &fault_clock, &Value::Null).await;

    fault_transport.fail_http_500.store(false, Ordering::SeqCst);
    fault_transport.fail_rate_limit.store(true, Ordering::SeqCst);
    fault_clock.jump(60);
    run_one_tick(fault_job.as_ref(), &fault_rest, fault_shared, day, &fault_clock, &Value::Null).await;

    let fault_events = read_events(&events_path(fault_shared, day)).unwrap();
    assert!(fault_events.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { kind: ReasonKind::KiwoomTheme, .. })));
    assert!(fault_events.iter().any(|e| matches!(e, MoveReasonEvent::MinuteTick { news_failures, .. } if *news_failures >= 1)));
    assert!(fault_events.iter().any(|e| matches!(e, MoveReasonEvent::MinuteTick { news_rate_limited, .. } if *news_rate_limited >= 1)));

    let sibling = JobName::IntradayThemes.job();
    let sibling_rest = make_rest(fault_transport.clone(), &fault_clock);
    run_one_tick(sibling.as_ref(), &sibling_rest, fault_shared, day, &fault_clock, &Value::Null).await;
    let board = shared_data::Board::<IntradayThemesBody>::new(DataKind::IntradayThemes);
    board.poll(fault_shared);
    assert!(board.current().is_some());
}

#[test]
fn ac8_daily_report_cli_summarizes_up_down_buckets_delays_calls_and_writes_tsv() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let day = KstDate::new(2026, 11, 25).unwrap();
    let t0905 = kst(day, 9, 5, 0).unix();
    let t0906 = kst(day, 9, 6, 0).unix();
    let t1010 = kst(day, 10, 10, 0).unix();
    let t1013 = kst(day, 10, 13, 0).unix();
    let t1315 = kst(day, 13, 15, 0).unix();
    let t1320 = kst(day, 13, 20, 0).unix();
    let t1505 = kst(day, 15, 5, 0).unix();

    let events = vec![
        MoveReasonEvent::MinuteTick { at: t0905, evaluated_stocks: 2000, news_list_calls: 2, news_article_calls: 1, news_failures: 0, news_rate_limited: 0 },
        MoveReasonEvent::MinuteTick { at: t1010, evaluated_stocks: 2000, news_list_calls: 6, news_article_calls: 2, news_failures: 0, news_rate_limited: 0 },
        MoveReasonEvent::MinuteTick { at: t1315, evaluated_stocks: 2000, news_list_calls: 4, news_article_calls: 1, news_failures: 0, news_rate_limited: 0 },
        MoveReasonEvent::MoveObserved { at: t0905, code: "005930".into(), name: "삼성전자".into(), direction: MoveDirection::Up, change_pct: 5.2, traded_million_won: 3_000 },
        MoveReasonEvent::ReasonOpened {
            at: t0906,
            code: "005930".into(),
            name: "삼성전자".into(),
            direction: MoveDirection::Up,
            kind: ReasonKind::News,
            detail: ReasonDetail::News(NewsReason {
                reason: "HBM4 공급 계약".into(),
                press: "이데일리".into(),
                article_time: "09:05:30".into(),
                article_id: "20261125:0001:24:02".into(),
                article_title: "[특징주] 삼성전자, HBM4 공급 계약에 5% 급등".into(),
                source_kind: NewsSourceKind::FeaturedArticle,
                theme_name: None,
            }),
            change_pct: 5.2,
            traded_million_won: 3_000,
        },
        MoveReasonEvent::MoveObserved { at: t1010, code: "034020".into(), name: "두산에너빌리티".into(), direction: MoveDirection::Up, change_pct: 4.1, traded_million_won: 1_800 },
        MoveReasonEvent::ReasonOpened {
            at: t1013,
            code: "034020".into(),
            name: "두산에너빌리티".into(),
            direction: MoveDirection::Up,
            kind: ReasonKind::RecommendedTheme,
            detail: ReasonDetail::Theme(ThemeReason {
                source: ThemeSource::Recommended,
                theme_name: "원전".into(),
                peer_count: 5,
                same_dir_count: 4,
                avg_change_pct: 2.3,
                peers: vec![PeerMove { code: "052690".into(), name: "한전기술".into(), change_pct: 3.1 }],
            }),
            change_pct: 4.1,
            traded_million_won: 1_800,
        },
        MoveReasonEvent::MoveObserved { at: t1315, code: "010140".into(), name: "삼성중공업".into(), direction: MoveDirection::Up, change_pct: 3.6, traded_million_won: 1_200 },
        MoveReasonEvent::ReasonOpened {
            at: t1320,
            code: "010140".into(),
            name: "삼성중공업".into(),
            direction: MoveDirection::Up,
            kind: ReasonKind::KiwoomTheme,
            detail: ReasonDetail::Theme(ThemeReason {
                source: ThemeSource::Kiwoom,
                theme_name: "조선".into(),
                peer_count: 6,
                same_dir_count: 5,
                avg_change_pct: 1.8,
                peers: vec![PeerMove { code: "329180".into(), name: "HD현대중공업".into(), change_pct: 2.4 }],
            }),
            change_pct: 3.6,
            traded_million_won: 1_200,
        },
        MoveReasonEvent::MoveObserved { at: t1505, code: "001000".into(), name: "미설명상승".into(), direction: MoveDirection::Up, change_pct: 3.4, traded_million_won: 1_100 },
        MoveReasonEvent::MoveObserved { at: t1010, code: "000660".into(), name: "SK하이닉스".into(), direction: MoveDirection::Down, change_pct: -4.4, traded_million_won: 2_600 },
        MoveReasonEvent::ReasonOpened {
            at: t1013,
            code: "000660".into(),
            name: "SK하이닉스".into(),
            direction: MoveDirection::Down,
            kind: ReasonKind::News,
            detail: ReasonDetail::News(NewsReason {
                reason: "실적 가이던스 하향".into(),
                press: "코스피공시".into(),
                article_time: "10:12:00".into(),
                article_id: "20261125:0002:99:01".into(),
                article_title: "SK하이닉스(주) 실적 가이던스 하향".into(),
                source_kind: NewsSourceKind::ExchangeDisclosure,
                theme_name: None,
            }),
            change_pct: -4.4,
            traded_million_won: 2_600,
        },
        MoveReasonEvent::MoveObserved { at: t1505, code: "002000".into(), name: "미설명하락".into(), direction: MoveDirection::Down, change_pct: -3.8, traded_million_won: 1_500 },
        MoveReasonEvent::MoveObserved { at: t0905, code: "003000".into(), name: "소액제외".into(), direction: MoveDirection::Up, change_pct: 6.0, traded_million_won: 999 },
        MoveReasonEvent::MoveObserved { at: t0905, code: "004000".into(), name: "저등락제외".into(), direction: MoveDirection::Up, change_pct: 2.9, traded_million_won: 5_000 },
    ];
    append_events(shared, day, &events).unwrap();

    let out_tsv = shared.join("out.tsv");
    let cli_args = vec![
        "--date".to_owned(),
        "2026-11-25".to_owned(),
        "--shared".to_owned(),
        shared.display().to_string(),
        "--out".to_owned(),
        out_tsv.display().to_string(),
    ];
    assert_eq!(run_report_cli(&cli_args), ExitCode::SUCCESS);

    let report = build_report(day, &events, &MoveReasonConfig::default());
    assert_eq!(report.up.total, 4);
    assert_eq!(report.up.news, 1);
    assert_eq!(report.up.recommended_theme, 1);
    assert_eq!(report.up.kiwoom_theme, 1);
    assert_eq!(report.up.none, 1);
    assert_eq!(report.up.median_delay_secs, Some(180));
    assert_eq!(report.up.first_reason_hour_buckets[0].count, 1);
    assert_eq!(report.up.first_reason_hour_buckets[1].count, 1);
    assert_eq!(report.up.first_reason_hour_buckets[4].count, 1);

    assert_eq!(report.down.total, 2);
    assert_eq!(report.down.news, 1);
    assert_eq!(report.down.none, 1);
    assert_eq!(report.down.median_delay_secs, Some(180));
    assert_eq!((report.news_calls_per_minute.min, report.news_calls_per_minute.median, report.news_calls_per_minute.max), (3, 5, 8));

    let summary = format_summary(&report);
    assert!(summary.contains("등락 이유 일간 측정 보고 (2026-11-25)"));
    assert!(summary.contains("대상=4종목"));
    assert!(summary.contains("대상=2종목"));
    assert!(summary.contains("최소=3, 중앙값=5, 최대=8"));

    let tsv = std::fs::read_to_string(&out_tsv).unwrap();
    assert!(tsv.contains("HBM4 공급 계약"));
    assert!(tsv.contains("[특징주] 삼성전자, HBM4 공급 계약에 5% 급등"));
    assert!(tsv.contains("실적 가이던스 하향"));
    assert!(tsv.contains("원전"));
    assert!(tsv.contains("조선"));
    assert!(!tsv.contains("소액제외"));
    assert!(!tsv.contains("저등락제외"));
}

struct QueueOrderTransport {
    order: Mutex<Vec<String>>,
}

impl Transport for QueueOrderTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        if request.api_id.as_str() == "au10001" {
            return ok_response(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"}));
        }
        let payload: Value = serde_json::from_str(request.body.expose()).unwrap();
        let stk_cd = payload["stk_cd"].as_str().unwrap_or("").to_owned();
        self.order.lock().unwrap().push(stk_cd);
        ok_response(json!({"return_code": 0, "result_list": []}))
    }
}

#[tokio::test(start_paused = true)]
async fn ac7_user_screen_news_preempts_queued_background_news_and_deferred_bodies_retry_next_minute() {
    let day = KstDate::new(2026, 11, 25).unwrap();
    let clock = Clock::frozen(kst(day, 9, 20, 0));
    let transport = Arc::new(QueueOrderTransport { order: Mutex::new(Vec::new()) });
    let rest = KiwoomRest::with_send_spacing(
        transport.clone(),
        KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None),
        clock.clone(),
        Duration::from_secs(1),
    );
    rest.set_access(Access::Open);

    rest.call(
        &broker_io::kiwoom::api::NewsListRequest::new("20261125", "000000"),
        None,
        broker_io::kiwoom::rest::Priority::Background,
        broker_io::kiwoom::rest::MergeScope::default(),
    )
    .await
    .unwrap();

    let bg_first = {
        let rest = rest.clone();
        tokio::spawn(async move {
            rest.call(
                &broker_io::kiwoom::api::NewsListRequest::new("20261125", "111111"),
                None,
                broker_io::kiwoom::rest::Priority::Background,
                broker_io::kiwoom::rest::MergeScope::default(),
            )
            .await
            .unwrap();
        })
    };
    let bg_second = {
        let rest = rest.clone();
        tokio::spawn(async move {
            rest.call(
                &broker_io::kiwoom::api::NewsListRequest::new("20261125", "222222"),
                None,
                broker_io::kiwoom::rest::Priority::Background,
                broker_io::kiwoom::rest::MergeScope::default(),
            )
            .await
            .unwrap();
        })
    };
    sleep(Duration::from_millis(50)).await;

    let user_screen = {
        let rest = rest.clone();
        let clock = clock.clone();
        tokio::spawn(async move {
            let cache = NewsCache::default();
            let query = parse_list_query(&HashMap::from([
                ("date".to_owned(), "2026-11-25".to_owned()),
                ("symbol".to_owned(), "005930".to_owned()),
            ]))
            .unwrap();
            news_list(&rest, &cache, &clock, query).await.unwrap();
        })
    };

    sleep(Duration::from_secs(5)).await;
    bg_first.await.unwrap();
    bg_second.await.unwrap();
    user_screen.await.unwrap();
    assert_eq!(transport.order.lock().unwrap().as_slice(), ["000000", "005930", "111111", "222222"]);

    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    write_symbols(shared, day, &[common_row("005930", "삼성전자", "0")]);
    write_quotes(shared, day, kst(day, 9, 20, 0).unix(), vec![snapshot_row("005930", day, 4.0, 2_000)]);

    let scripted = Arc::new(ScriptedNewsTransport::default());
    *scripted.market_rows.lock().unwrap() = vec![
        news_row(day, "091900", "0001", ("11", "01"), "인포스탁", "[특징주★] 오전 특징 종목 1", ""),
        news_row(day, "091901", "0002", ("11", "01"), "인포스탁", "[특징주★] 오전 특징 종목 2", ""),
    ];
    scripted.articles.lock().unwrap().insert(
        "20261125:0001:11:01".into(),
        json!({"nwissr": "인포스탁", "nwobj": "[특징주★] 오전 특징 종목 1", "nwbdy": "<table></table>"}),
    );
    scripted.articles.lock().unwrap().insert(
        "20261125:0002:11:01".into(),
        json!({
            "nwissr": "인포스탁",
            "nwobj": "[특징주★] 오전 특징 종목 2",
            "nwbdy": "<table><tr><td rowspan=\"2\">삼성전자(005930)</td><td><b>차세대 반도체 수주 확대에 급등</b></td></tr></table>"
        }),
    );

    let rest2 = make_rest(scripted.clone(), &clock);
    let job = JobName::MoveReasons.job();
    let opts = json!({"max_news_calls_per_minute": 2});
    run_one_tick(job.as_ref(), &rest2, shared, day, &clock, &opts).await;
    assert_eq!(scripted.total_news_calls(), 2);

    clock.jump(60);
    run_one_tick(job.as_ref(), &rest2, shared, day, &clock, &opts).await;
    let events = read_events(&events_path(shared, day)).unwrap();
    assert!(events.iter().any(|e| matches!(
        e,
        MoveReasonEvent::ReasonOpened {
            code,
            kind: ReasonKind::News,
            detail: ReasonDetail::News(news),
            ..
        } if code == "005930" && news.reason == "차세대 반도체 수주 확대"
    )));
}
