use super::*;

#[tokio::test]
async fn broker_book_rejects_stale_previous_day_rankings() {
    let yesterday = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let yesterday_ts = at(yesterday, 15, 30, 0).unix();
    let h = Harness::start(at(today, 8, 20, 0), vec![listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![])], vec![]).await;

    let excludes = Excludes { etf_etn: false, preferred: false };
    let bid_ask_kospi = Ranking::BidAskBalance {
        market: Market::Kospi,
        venue: Venue::Combined,
        sort: BalanceSort::NetBuyRemaining,
        excludes,
        exclude_managed: false,
    };
    write_rankings_part(
        &h.shared,
        yesterday,
        yesterday_ts,
        vec![ranking_entry(
            &bid_ask_kospi,
            yesterday_ts,
            vec![SharedRankingRow {
                code: SymbolCode("005930".into()),
                name: "삼성전자".into(),
                price: Some(Won(70_000)),
                change_rate: Some(Percent(2.5)),
                figures: RankingFigures::BidAskBalance {
                    total_sell_remaining: Shares(100_000),
                    total_buy_remaining: Shares(300_000),
                    net_buy_remaining: Shares(200_000),
                    buy_ratio: Percent(300.0),
                },
            }],
        )],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200);
    assert_eq!(body["brokerBook"]["status"], "failed");
}

#[tokio::test]
async fn session_dna_and_rrg_reject_stale_previous_day_snapshots_and_sectors() {
    let yesterday = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let yesterday_ts = at(yesterday, 15, 30, 0).unix();
    let today_ts = at(today, 8, 20, 0).unix();
    let days = trading_days_ending(today, 20);
    let listed = vec![listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![])];
    let bars = vec![bar_series("005930", &days, &[70_000; 20])];
    let h = Harness::start(at(today, 8, 20, 0), listed, bars).await;

    write_snap(&h.shared, DataKind::SnapshotCombined, yesterday, yesterday_ts, vec![snap_row("005930", "20261106", 76_300, 70_000, 850_000)], vec![]);
    write_snap(&h.shared, DataKind::SnapshotKrx, yesterday, yesterday_ts, vec![snap_row("005930", "20261106", 70_000, 68_300, 850_000)], vec![]);
    write_snap(&h.shared, DataKind::SnapshotNxt, today, today_ts, vec![snap_row("005930", "20261109", 71_000, 70_000, 5_000)], vec![]);
    write_themes(&h.shared, today, today_ts, vec![ThemeEntry { code: "T01".into(), name: "반도체".into(), members: vec!["005930".into()] }]);
    write_overview_sectors(
        &h.shared,
        yesterday,
        yesterday_ts,
        vec![MarketOverviewSector { code: "013".into(), name: "전기전자".into(), level: 1000.0, change_rate: 9.0, trade_value_eok: 500.0, part_of: None }],
        vec![],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200);
    assert!((body["sessionDna"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 0.0).abs() < 1e-9);
    assert!((body["sessionDna"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 50.0).abs() < 1e-9);
    assert!(body["rrg"]["value"]["sectors"].as_array().unwrap().is_empty());
    assert!((body["rrg"]["value"]["themes"][0]["changeRate"].as_f64().unwrap() - 0.0).abs() < 1e-9);

    let h_all_stale = Harness::start(at(today, 8, 15, 0), vec![], vec![]).await;
    write_snap(&h_all_stale.shared, DataKind::SnapshotKrx, yesterday, yesterday_ts, vec![snap_row("005930", "20261106", 105, 100, 5_000)], vec![]);
    write_snap(&h_all_stale.shared, DataKind::SnapshotNxt, yesterday, yesterday_ts, vec![snap_row("005930", "20261106", 105, 100, 1_000)], vec![]);
    h_all_stale.poll().await;

    let (status_stale, body_stale) = h_all_stale.get("/api/market-overview/pro").await;
    assert_eq!(status_stale, 200);
    assert_eq!(body_stale["sessionDna"]["status"], "failed");
}

#[tokio::test]
async fn zero_current_won_in_combined_snapshot_is_excluded_from_live_rates() {
    let last_day = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let days = trading_days_ending(last_day, 20);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 1_000_000, vec![]),
    ];
    let bars = vec![
        bar_series("005930", &days, &[70_000; 20]),
        bar_series("000660", &days, &[100_000; 20]),
    ];
    let h = Harness::start(at(today, 8, 55, 0), listed, bars).await;

    write_snap(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        at(today, 8, 55, 0).unix(),
        vec![
            snap_row("005930", "20261109", 0, 70_000, 0),
            snap_row("000660", "20261109", 101_000, 100_000, 1_000),
        ],
        vec![],
    );
    write_themes(
        &h.shared,
        today,
        at(today, 8, 55, 0).unix(),
        vec![ThemeEntry { code: "T01".into(), name: "단일종목".into(), members: vec!["005930".into()] }],
    );

    let fin_store = FinancialStore::open(&h.financial_db).await.unwrap();
    fin_store
        .upsert_market_disclosures(
            &[market_disclosure("005930", "삼성전자", "단일판매ㆍ공급계약체결", "20261109000101", "20261109", "I", "유")],
            "20261010",
            AS_OF,
            Some("20261109"),
        )
        .await
        .unwrap();
    h.state.market_overview.set_financial_db_path(Some(h.financial_db.clone()));
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200);
    let theme_rate = body["rrg"]["value"]["themes"][0]["changeRate"].as_f64().unwrap();
    assert!((theme_rate - 0.0).abs() < 1e-9);
    assert!(body["disclosures"]["value"]["items"][0]["changeRate"].is_null());
}

#[tokio::test]
async fn rrg_interior_halt_gap_does_not_shift_pre_halt_returns_onto_halted_dates() {
    let last_day = day(2026, 11, 20);
    let today = day(2026, 11, 23);
    let days = trading_days_ending(last_day, 20);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 1_000_000, vec![]),
    ];

    let mut halted_days = Vec::new();
    let mut halted_closes = Vec::new();
    for (idx, &d) in days.iter().enumerate() {
        if idx == 16 || idx == 17 {
            continue;
        }
        halted_days.push(d);
        halted_closes.push(if idx >= 15 { 150 } else { 100 });
    }
    let h = Harness::start(
        at(today, 10, 0, 0),
        listed,
        vec![bar_series("005930", &days, &[100u64; 20]), bar_series("000660", &halted_days, &halted_closes)],
    )
    .await;
    write_snap(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        at(today, 10, 0, 0).unix(),
        vec![
            snap_row("005930", "20261123", 100, 100, 1_000),
            snap_row("000660", "20261123", 150, 150, 1_000),
        ],
        vec![],
    );
    write_themes(
        &h.shared,
        today,
        at(today, 10, 0, 0).unix(),
        vec![ThemeEntry { code: "T_GAP".into(), name: "정지갭".into(), members: vec!["000660".into()] }],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200);
    let points = body["rrg"]["value"]["themes"][0]["points"].as_array().unwrap();
    let nov17 = points.iter().find(|pt| pt["date"] == "2026-11-17").unwrap()["rsRatio"].as_f64().unwrap();
    let nov18 = points.iter().find(|pt| pt["date"] == "2026-11-18").unwrap()["rsRatio"].as_f64().unwrap();
    assert!(nov17 > 101.0);
    assert!(nov18 < nov17);
}

#[tokio::test]
async fn rrg_retains_theme_when_member_was_halted_on_latest_day_and_resumes_today() {
    let last_day = day(2026, 11, 20);
    let today = day(2026, 11, 23);
    let days = trading_days_ending(last_day, 20);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![]),
        listing("035420", "NAVER", Market::Kospi, 1_000_000, vec![]),
    ];
    let h = Harness::start(
        at(today, 10, 0, 0),
        listed,
        vec![bar_series("005930", &days, &[100u64; 20]), bar_series("035420", &days[..19], &[100u64; 19])],
    )
    .await;
    write_snap(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        at(today, 10, 0, 0).unix(),
        vec![
            snap_row("005930", "20261123", 100, 100, 1_000),
            snap_row("035420", "20261123", 120, 100, 1_000),
        ],
        vec![],
    );
    write_themes(
        &h.shared,
        today,
        at(today, 10, 0, 0).unix(),
        vec![ThemeEntry { code: "T_RESUME".into(), name: "정지해제".into(), members: vec!["035420".into()] }],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200);
    assert_eq!(body["rrg"]["status"], "ok");
    let themes = body["rrg"]["value"]["themes"].as_array().unwrap();
    assert_eq!(themes.len(), 1);
    assert_eq!(themes[0]["code"], "T_RESUME");
    assert!((themes[0]["changeRate"].as_f64().unwrap() - 20.0).abs() < 1e-6);
}

#[test]
fn session_dna_assigns_1530_regular_close_sample_to_krx_close_window() {
    let today = day(2026, 11, 9);
    let close_mark = at(today, 15, 30, 0);
    assert_eq!(active_window_at(close_mark), Some(MarketOverviewSessionWindowId::KrxClose));
    assert_eq!(active_window_at(at(today, 15, 31, 0)), Some(MarketOverviewSessionWindowId::NxtMain));

    let samples = vec![
        Sample {
            at: at(today, 15, 29, 0).unix(),
            received_at: close_mark.unix(),
            market: Market::Kospi,
            value: SampleValue::Investors { individual_eok: -100, foreign_eok: 100, institution_eok: 0 },
        },
        Sample {
            at: close_mark.unix(),
            received_at: close_mark.unix(),
            market: Market::Kospi,
            value: SampleValue::Investors { individual_eok: -350, foreign_eok: 350, institution_eok: 0 },
        },
    ];
    let dna = build_session_dna(at(today, 15, 35, 0), MarketOverviewScope::Kospi, &samples, None, None, &StockCatalog::default()).unwrap();
    let krx_close = dna.windows.iter().find(|w| w.id == MarketOverviewSessionWindowId::KrxClose).unwrap();
    let nxt_main = dna.windows.iter().find(|w| w.id == MarketOverviewSessionWindowId::NxtMain).unwrap();
    assert!((krx_close.foreign_delta_eok - 350.0).abs() < 1e-9);
    assert_eq!(krx_close.sample_count, 2);
    assert!((nxt_main.foreign_delta_eok - 0.0).abs() < 1e-9);
    assert_eq!(nxt_main.sample_count, 0);
}

#[test]
fn disclosure_classifier_marks_rights_plus_bonus_issue_as_capital() {
    assert_eq!(classify_report("유무상증자결정"), Some(MarketOverviewDisclosureCategory::Capital));
    assert_eq!(classify_report("무상증자결정"), Some(MarketOverviewDisclosureCategory::Shareholder));
}

#[tokio::test]
async fn weekend_pro_endpoint_retains_latest_friday_closing_boards() {
    let friday = day(2026, 11, 6);
    let saturday = day(2026, 11, 7);
    let friday_ts = at(friday, 15, 30, 0).unix();
    let listed = vec![listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![])];
    let h = Harness::start(at(saturday, 12, 0, 0), listed, vec![]).await;

    write_snap(&h.shared, DataKind::SnapshotKrx, friday, friday_ts, vec![snap_row("005930", "20261106", 70_000, 69_000, 5_000)], vec![]);
    write_overview_sectors(
        &h.shared,
        friday,
        friday_ts,
        vec![MarketOverviewSector { code: "013".into(), name: "전기전자".into(), level: 1000.0, change_rate: 1.5, trade_value_eok: 500.0, part_of: None }],
        vec![],
    );
    let friday_days = trading_days_ending(friday, 20);
    write_sector_history_db(
        &h.shared,
        friday,
        &[
            ("001", linear_index_points(&friday_days, 2500.0, 1.0)),
            ("013", linear_index_points(&friday_days, 900.0, 5.0)),
        ],
    )
    .await;
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["sessionDna"]["status"], "ok");
    assert!((body["sessionDna"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 50.0).abs() < 1e-9);
    assert_eq!(body["rrg"]["status"], "ok");
    assert_eq!(body["rrg"]["value"]["sectors"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn direct_mode_without_shared_data_fetches_broker_book_from_live_rankings_and_falls_back_to_snapshot() {
    let today = day(2026, 11, 9);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10020", 200, support::fixture("rank_ka10020"));
    fake.respond_with("ka10065", 200, support::fixture("rank_ka10065"));
    fake.respond_with("ka90003", 200, support::fixture("rank_ka90003"));
    fake.respond_with("ka10095", 200, json!({"atn_stk_infr": [], "return_code": 0, "return_msg": "정상"}));

    let clock = Clock::fake(at(today, 11, 0, 0));
    let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
    let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    let symbol_infos: Vec<SymbolInfo> = listed
        .iter()
        .map(|item| SymbolInfo {
            symbol: Symbol::Stock(item.code),
            name: item.name.clone(),
            kind: SymbolKind::Common,
            market: match item.market {
                Market::Kospi => domain::Market::Kospi,
                Market::Kosdaq => domain::Market::Kosdaq,
            },
            nxt_enabled: true,
        })
        .collect();
    symbols.replace(Directory::build(symbol_infos).with_screener_listing(listed.clone()));
    let tmp = tempfile::tempdir().unwrap();
    let db = crate::support::template_db::open_app_db(&tmp.path().join("vally.db")).await;
    let (stream, _desired) = KiwoomStream::detached();
    let (_events, events) = tokio::sync::mpsc::channel(1);
    let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
    store.replace_listing(&listed).unwrap();
    let state = application(ApplicationInputs {
        rest: rest.clone(),
        clock: clock.clone(),
        symbols,
        db,
        screener_store: store,
        stream: (stream, events),
        static_dir: tmp.path().to_owned(),
        screener_update_on_connect: false,
    });
    rest.set_access(Access::Open);
    let app = router(state.clone());

    let get = |path: &'static str| {
        let app = app.clone();
        async move {
            let response = app.oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
            let status = response.status().as_u16();
            let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
            (status, body)
        }
    };

    let (status, live) = get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{live}");
    assert_eq!(live["brokerBook"]["status"], "ok");
    assert!(live["brokerBook"]["value"]["totalBidRemaining"].as_i64().unwrap() > 0);
    assert!(!live["brokerBook"]["value"]["foreignLeaders"].as_array().unwrap().is_empty());
    assert!(!live["brokerBook"]["value"]["programLeaders"].as_array().unwrap().is_empty());

    rest.set_access(Access::Closed);
    clock.jump(30);
    let (status, fallback) = get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{fallback}");
    assert_eq!(fallback["brokerBook"]["status"], "ok");
    assert_eq!(fallback["brokerBook"]["value"]["snapshotDay"], "2026-11-09");
}

#[tokio::test]
async fn direct_mode_with_passive_shared_rankings_uses_live_broker_book_fallback() {
    let today = day(2026, 11, 9);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let fake = ScriptedTransport::new();
    fake.respond_with("ka10020", 200, support::fixture("rank_ka10020"));
    fake.respond_with("ka10065", 200, support::fixture("rank_ka10065"));
    fake.respond_with("ka90003", 200, support::fixture("rank_ka90003"));
    fake.respond_with("ka10095", 200, json!({"atn_stk_infr": [], "return_code": 0, "return_msg": "정상"}));

    let clock = Clock::fake(at(today, 11, 0, 0));
    let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
    let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    let symbol_infos: Vec<SymbolInfo> = listed
        .iter()
        .map(|item| SymbolInfo {
            symbol: Symbol::Stock(item.code),
            name: item.name.clone(),
            kind: SymbolKind::Common,
            market: match item.market {
                Market::Kospi => domain::Market::Kospi,
                Market::Kosdaq => domain::Market::Kosdaq,
            },
            nxt_enabled: true,
        })
        .collect();
    symbols.replace(Directory::build(symbol_infos).with_screener_listing(listed.clone()));
    let tmp = tempfile::tempdir().unwrap();
    let db = crate::support::template_db::open_app_db(&tmp.path().join("vally.db")).await;
    let (stream, _desired) = KiwoomStream::detached();
    let (_events, events) = tokio::sync::mpsc::channel(1);
    let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
    store.replace_listing(&listed).unwrap();
    let state = application(ApplicationInputs {
        rest: rest.clone(),
        clock: clock.clone(),
        symbols,
        db,
        screener_store: store,
        stream: (stream, events),
        static_dir: tmp.path().to_owned(),
        screener_update_on_connect: false,
    });
    rest.set_access(Access::Open);

    let passive_dir = tmp.path().join("passive-shared");
    let excludes = Excludes { etf_etn: false, preferred: false };
    let bid_ask_kospi = Ranking::BidAskBalance { market: Market::Kospi, venue: Venue::Combined, sort: BalanceSort::NetBuyRemaining, excludes, exclude_managed: false };
    write_rankings_part(
        &passive_dir,
        today,
        AS_OF,
        vec![ranking_entry(
            &bid_ask_kospi,
            AS_OF,
            vec![SharedRankingRow {
                code: SymbolCode("005930".into()),
                name: "삼성전자".into(),
                price: Some(Won(120)),
                change_rate: None,
                figures: RankingFigures::BidAskBalance {
                    total_sell_remaining: Shares(1),
                    total_buy_remaining: Shares(1),
                    net_buy_remaining: Shares(0),
                    buy_ratio: Percent(100.0),
                },
            }],
        )],
    );
    write_snap(&passive_dir, DataKind::SnapshotKrx, today, AS_OF, vec![snap_row("005930", "20261109", 105, 100, 9_999)], vec![]);
    state.shared_data.poll_once(&passive_dir).await;
    assert!(!state.shared_data.is_enabled());

    let app = router(state.clone());
    let response = app
        .oneshot(Request::get("/api/market-overview/pro?scope=all").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["brokerBook"]["status"], "ok", "{body}");
    assert!(body["brokerBook"]["value"]["totalBidRemaining"].as_i64().unwrap() > 1, "{body}");
    assert_eq!(body["sessionDna"]["status"], "failed", "{body}");
    assert!(!fake.calls().is_empty());
}

#[tokio::test]
async fn disclosure_cache_skips_reload_on_unrelated_wal_writes_and_refreshes_on_new_disclosure() {
    let today = day(2026, 11, 9);
    let listed = vec![listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![])];
    let h = Harness::start(at(today, 10, 0, 0), listed, vec![]).await;

    let fin_store = FinancialStore::open_for_collection(&h.financial_db).await.unwrap();
    fin_store
        .save_security(&Security {
            stock_code: "005930".into(),
            company: Company { corp_code: "00126380".into(), name: "삼성전자".into(), fiscal_month: Some(12) },
            share_class: None,
            share_class_reason: None,
            evidence: "test".into(),
        })
        .await
        .unwrap();
    let initial_row = market_disclosure("005930", "삼성전자", "단일판매ㆍ공급계약체결", "20261109000101", "20261109", "I", "유");
    fin_store
        .upsert_market_disclosures(std::slice::from_ref(&initial_row), "20261010", AS_OF, Some("20261109"))
        .await
        .unwrap();
    let rev_before = fin_store.market_disclosures_revision().await.unwrap().unwrap();
    h.state.market_overview.set_financial_db_path(Some(h.financial_db.clone()));

    let (status, first) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["disclosures"]["status"], "ok");
    assert_eq!(first["disclosures"]["value"]["totalMatched"], 1);

    fin_store
        .save(
            "00126380",
            &Collection {
                disclosures: vec![disclosure_map("사업보고서 (2025.12)", "20260331000001", "20260331", "삼성전자", "유")],
                last_checked_at: Some(AS_OF),
                ..Collection::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(fin_store.market_disclosures_revision().await.unwrap(), Some(rev_before));
    let (status, same) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{same}");
    assert_eq!(same["disclosures"]["value"]["totalMatched"], 1);

    let second_row = market_disclosure("005930", "삼성전자", "자기주식취득결정", "20261109000202", "20261109", "B", "유");
    fin_store
        .upsert_market_disclosures(&[initial_row, second_row], "20261010", AS_OF + 300, None)
        .await
        .unwrap();
    assert!(fin_store.market_disclosures_revision().await.unwrap().unwrap() > rev_before);

    let (status, refreshed) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{refreshed}");
    assert_eq!(refreshed["disclosures"]["value"]["totalMatched"], 2);
}

#[tokio::test]
async fn operator_falls_back_to_live_broker_book_when_shared_dir_has_no_rankings_while_public_makes_zero_calls() {
    let today = day(2026, 11, 9);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let h = Harness::start(at(today, 11, 0, 0), listed, vec![]).await;
    h.fake.respond_with("ka10020", 200, support::fixture("rank_ka10020"));
    h.fake.respond_with("ka10065", 200, support::fixture("rank_ka10065"));
    h.fake.respond_with("ka90003", 200, support::fixture("rank_ka90003"));
    h.fake.respond_with("ka10095", 200, json!({"atn_stk_infr": [], "return_code": 0, "return_msg": "정상"}));

    let (pub_status, pub_body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(pub_status, 200, "{pub_body}");
    assert_eq!(pub_body["brokerBook"]["status"], "failed", "{pub_body}");
    assert_eq!(h.broker_calls(), 0);

    let (op_status, op_body) = h.get_operator("/api/market-overview/pro?scope=all").await;
    assert_eq!(op_status, 200, "{op_body}");
    assert_eq!(op_body["brokerBook"]["status"], "ok", "{op_body}");
    assert!(op_body["brokerBook"]["value"]["totalBidRemaining"].as_i64().unwrap() > 0);
    assert!(h.broker_calls() > 0);
}

#[test]
fn session_dna_futures_uses_futures_windows_does_not_double_count_all_scope_and_omits_kosdaq() {
    let today = day(2026, 11, 9);
    let fut = |h: u32, m: u32, foreign_million: i64| Sample {
        at: at(today, h, m, 0).unix(),
        received_at: at(today, h, m, 5).unix(),
        market: Market::Kospi,
        value: SampleValue::Futures {
            index: server::market_source::IndexFutures::Kospi200,
            individual_million_won: -foreign_million,
            foreign_million_won: foreign_million,
            institution_million_won: 0,
            individual_contracts: None,
            foreign_contracts: None,
            institution_contracts: None,
        },
    };
    let spot = |market: Market, h: u32, m: u32, foreign: i64| Sample {
        at: at(today, h, m, 0).unix(),
        received_at: at(today, h, m, 5).unix(),
        market,
        value: SampleValue::Investors { individual_eok: -foreign, foreign_eok: foreign, institution_eok: 0 },
    };

    let samples = vec![
        fut(8, 50, 10_000),
        spot(Market::Kospi, 9, 15, 50),
        spot(Market::Kosdaq, 9, 15, 20),
        fut(9, 15, 25_000),
        fut(12, 0, 15_000),
        fut(15, 20, 30_000),
        fut(15, 45, 36_000),
        fut(16, 10, 42_000),
        fut(16, 11, 99_000),
    ];

    let dna_all = build_session_dna(at(today, 15, 45, 0), MarketOverviewScope::All, &samples, None, None, &StockCatalog::default()).unwrap();
    let by_id = |dna: &server::market_overview::MarketOverviewSessionDna, id: MarketOverviewSessionWindowId| dna.windows.iter().find(|w| w.id == id).unwrap().clone();

    let pre = by_id(&dna_all, MarketOverviewSessionWindowId::NxtPre);
    let open = by_id(&dna_all, MarketOverviewSessionWindowId::KrxOpen);
    let mid = by_id(&dna_all, MarketOverviewSessionWindowId::KrxMid);
    let close = by_id(&dna_all, MarketOverviewSessionWindowId::KrxClose);
    let nxt_main = by_id(&dna_all, MarketOverviewSessionWindowId::NxtMain);
    let nxt_late = by_id(&dna_all, MarketOverviewSessionWindowId::NxtLate);

    assert_eq!(pre.sample_count, 0);
    assert_eq!(open.sample_count, 2, "현물 표본 수에는 선물 줄을 섞지 않는다");
    assert_eq!(close.sample_count, 0);

    let pre_f = pre.futures.unwrap();
    let open_f = open.futures.unwrap();
    let mid_f = mid.futures.unwrap();
    let close_f = close.futures.unwrap();
    let main_f = nxt_main.futures.unwrap();
    let late_f = nxt_late.futures.unwrap();

    assert!((pre_f.foreign_delta_eok - 100.0).abs() < 1e-9);
    assert_eq!((pre_f.sample_count, pre_f.traded), (1, true));
    assert!((open_f.foreign_delta_eok - 150.0).abs() < 1e-9);
    assert_eq!((open_f.sample_count, open_f.traded), (1, true));
    assert!((mid_f.foreign_delta_eok - (-100.0)).abs() < 1e-9);
    assert_eq!((mid_f.sample_count, mid_f.traded), (1, true));
    assert!((close_f.foreign_delta_eok - 270.0).abs() < 1e-9, "16:10까지 마감 구간에 포함하고 16:11은 뺀다");
    assert_eq!((close_f.sample_count, close_f.traded), (3, true));
    assert_eq!((main_f.traded, main_f.sample_count), (false, 0));
    assert_eq!((late_f.traded, late_f.sample_count), (false, 0));

    let dna_kosdaq = build_session_dna(at(today, 15, 45, 0), MarketOverviewScope::Kosdaq, &samples, None, None, &StockCatalog::default()).unwrap();
    assert!(dna_kosdaq.windows.iter().all(|w| w.futures.is_none()));

    let legacy_dna: server::market_overview::MarketOverviewSessionDna = serde_json::from_value(json!({
        "day": "2026-11-09",
        "activeWindow": null,
        "krxTradeValueEok": 100.0,
        "nxtTradeValueEok": 20.0,
        "windows": [{
            "id": "krxClose",
            "label": "마감",
            "timeRange": "14:30–15:30",
            "foreignDeltaEok": 10.0,
            "institutionDeltaEok": -5.0,
            "individualDeltaEok": -5.0,
            "programDeltaEok": 2.0,
            "sampleCount": 1
        }]
    }))
    .unwrap();
    assert!(legacy_dna.windows[0].futures.is_none());
}

