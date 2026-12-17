use super::*;

#[test]
fn rrg_trajectory_handles_all_four_quadrants_and_zero_std_dev_without_nan() {
    let dates = trading_days_ending(day(2026, 11, 9), 20);
    let bench = vec![100.0; 20];

    let flat = rrg_trajectory_of(&dates, &bench, &bench);
    assert_eq!(flat.len(), 5);
    for pt in &flat {
        assert!((pt.rs_ratio - 100.0).abs() < 1e-9);
        assert!((pt.rs_momentum - 100.0).abs() < 1e-9);
        assert!(pt.rs_ratio.is_finite() && pt.rs_momentum.is_finite());
    }

    let mut leading_idx = vec![100.0; 20];
    leading_idx[17] = 102.0;
    leading_idx[18] = 106.0;
    leading_idx[19] = 115.0;
    let leading = rrg_trajectory_of(&dates, &leading_idx, &bench);
    let last_l = leading.last().unwrap();
    assert_eq!(classify_quadrant(last_l.rs_ratio, last_l.rs_momentum), MarketOverviewRrgQuadrant::Leading);

    let mut weakening_idx = vec![100.0; 20];
    weakening_idx[14] = 110.0;
    weakening_idx[15] = 118.0;
    weakening_idx[16] = 122.0;
    weakening_idx[17] = 123.0;
    weakening_idx[18] = 121.0;
    weakening_idx[19] = 118.0;
    let weakening = rrg_trajectory_of(&dates, &weakening_idx, &bench);
    let last_w = weakening.last().unwrap();
    assert_eq!(classify_quadrant(last_w.rs_ratio, last_w.rs_momentum), MarketOverviewRrgQuadrant::Weakening);

    let mut lagging_idx = vec![100.0; 20];
    lagging_idx[17] = 98.0;
    lagging_idx[18] = 94.0;
    lagging_idx[19] = 85.0;
    let lagging = rrg_trajectory_of(&dates, &lagging_idx, &bench);
    let last_g = lagging.last().unwrap();
    assert_eq!(classify_quadrant(last_g.rs_ratio, last_g.rs_momentum), MarketOverviewRrgQuadrant::Lagging);

    let mut improving_idx = vec![100.0; 20];
    improving_idx[14] = 90.0;
    improving_idx[15] = 82.0;
    improving_idx[16] = 78.0;
    improving_idx[17] = 77.0;
    improving_idx[18] = 79.0;
    improving_idx[19] = 83.0;
    let improving = rrg_trajectory_of(&dates, &improving_idx, &bench);
    let last_i = improving.last().unwrap();
    assert_eq!(classify_quadrant(last_i.rs_ratio, last_i.rs_momentum), MarketOverviewRrgQuadrant::Improving);
}

#[test]
fn session_dna_windows_and_per_market_deltas_are_exact() {
    let today = day(2026, 11, 9);
    assert_eq!(active_window_at(at(today, 7, 59, 59)), None);
    assert_eq!(active_window_at(at(today, 8, 15, 0)), Some(MarketOverviewSessionWindowId::NxtPre));
    assert_eq!(active_window_at(at(today, 8, 55, 0)), None);
    assert_eq!(active_window_at(at(today, 9, 10, 0)), Some(MarketOverviewSessionWindowId::KrxOpen));
    assert_eq!(active_window_at(at(today, 11, 30, 0)), Some(MarketOverviewSessionWindowId::KrxMid));
    assert_eq!(active_window_at(at(today, 14, 45, 0)), Some(MarketOverviewSessionWindowId::KrxClose));
    assert_eq!(active_window_at(at(today, 16, 0, 0)), Some(MarketOverviewSessionWindowId::NxtMain));
    assert_eq!(active_window_at(at(today, 19, 0, 0)), Some(MarketOverviewSessionWindowId::NxtLate));
    assert_eq!(active_window_at(at(today, 20, 0, 0)), None);
    assert_eq!(active_window_at(at(day(2026, 11, 14), 10, 0, 0)), None);

    let samples = vec![
        Sample {
            at: at(today, 9, 5, 0).unix(),
            received_at: AS_OF,
            market: Market::Kospi,
            value: SampleValue::Investors { individual_eok: -100, foreign_eok: 60, institution_eok: 40 },
        },
        Sample {
            at: at(today, 9, 20, 0).unix(),
            received_at: AS_OF,
            market: Market::Kospi,
            value: SampleValue::Investors { individual_eok: -150, foreign_eok: 100, institution_eok: 50 },
        },
        Sample {
            at: at(today, 11, 0, 0).unix(),
            received_at: AS_OF,
            market: Market::Kospi,
            value: SampleValue::Investors { individual_eok: -250, foreign_eok: 180, institution_eok: 70 },
        },
        Sample {
            at: at(today, 11, 0, 0).unix(),
            received_at: AS_OF,
            market: Market::Kospi,
            value: SampleValue::Program { arbitrage_million_won: Some(1_000), non_arbitrage_million_won: Some(4_000), total_million_won: 5_000 },
        },
        Sample {
            at: at(today, 15, 0, 0).unix(),
            received_at: AS_OF,
            market: Market::Kospi,
            value: SampleValue::Program { arbitrage_million_won: Some(1_000), non_arbitrage_million_won: Some(2_000), total_million_won: 3_000 },
        },
        Sample {
            at: at(today, 9, 25, 0).unix(),
            received_at: AS_OF,
            market: Market::Kosdaq,
            value: SampleValue::Investors { individual_eok: -30, foreign_eok: 20, institution_eok: 10 },
        },
    ];
    let catalog = StockCatalog::default();
    let dna = build_session_dna(at(today, 15, 10, 0), MarketOverviewScope::All, &samples, None, None, &catalog).unwrap();
    assert_eq!(dna.active_window, Some(MarketOverviewSessionWindowId::KrxClose));
    assert_eq!(dna.windows.len(), 6);
    assert_eq!(dna.windows[0].label, "NXT 프리");
    assert_eq!(dna.windows[1].label, "장초반");
    assert!((dna.windows[1].foreign_delta_eok - 120.0).abs() < 1e-9);
    assert!((dna.windows[1].institution_delta_eok - 60.0).abs() < 1e-9);
    assert!((dna.windows[1].individual_delta_eok + 180.0).abs() < 1e-9);
    assert_eq!(dna.windows[1].sample_count, 3);
    assert!((dna.windows[2].foreign_delta_eok - 80.0).abs() < 1e-9);
    assert!((dna.windows[2].program_delta_eok - 50.0).abs() < 1e-9);
    assert!((dna.windows[3].program_delta_eok + 20.0).abs() < 1e-9);

    let kosdaq = build_session_dna(at(today, 15, 10, 0), MarketOverviewScope::Kosdaq, &samples, None, None, &catalog).unwrap();
    assert!((kosdaq.windows[1].foreign_delta_eok - 20.0).abs() < 1e-9);
    assert!((kosdaq.windows[2].foreign_delta_eok).abs() < 1e-9);
}

#[test]
fn disclosure_classifier_and_radar_filter_sort_dedupe_and_cap() {
    assert_eq!(classify_report("단일판매ㆍ공급계약체결"), Some(MarketOverviewDisclosureCategory::Contract));
    assert_eq!(classify_report("자기주식취득결정"), Some(MarketOverviewDisclosureCategory::Shareholder));
    assert_eq!(classify_report("연결재무제표기준영업(잠정)실적"), Some(MarketOverviewDisclosureCategory::Earnings));
    assert_eq!(classify_report("유상증자결정"), Some(MarketOverviewDisclosureCategory::Capital));
    assert_eq!(classify_report("증권발행실적보고서"), Some(MarketOverviewDisclosureCategory::Capital));
    assert_eq!(classify_report("[기재정정]소액공모실적보고서"), Some(MarketOverviewDisclosureCategory::Capital));
    assert_eq!(classify_report("임원ㆍ주요주주특정증권등소유상황보고서"), None);

    let mut records = Vec::new();
    for i in 0..35u32 {
        records.push(market_disclosure(
            "005930",
            "삼성전자",
            "단일판매ㆍ공급계약체결",
            &format!("20261109{:06}", i + 1),
            "20261109",
            "I",
            "유",
        ));
    }
    records.push(market_disclosure(
        "005930",
        "삼성전자",
        "단일판매ㆍ공급계약체결",
        "20261109000035",
        "20261109",
        "I",
        "유",
    ));
    records.push(market_disclosure(
        "005930",
        "삼성전자",
        "기타경영사항(자율공시)",
        "20261109000099",
        "20261109",
        "I",
        "유",
    ));
    let catalog = StockCatalog::from_listed(&[ListedMeta {
        code: StockCode::parse("005930").unwrap(),
        name: "삼성전자".into(),
        market: Market::Kospi,
        listed_shares: NonZeroU64::new(1_000_000),
        is_etf_etn: false,
    }]);
    let mut rates = HashMap::new();
    rates.insert(StockCode::parse("005930").unwrap(), 3.25);
    let radar = build_disclosure_radar(Some(&records), day(2026, 11, 9), MarketOverviewScope::Kospi, &catalog, &rates).unwrap();
    assert_eq!(radar.total_matched, 35);
    assert_eq!(radar.counts.contract, 35);
    assert_eq!(radar.items.len(), 30);
    assert_eq!(radar.items[0].receipt_no, "20261109000035");
    assert_eq!(radar.items[0].change_rate, Some(3.25));
}

#[tokio::test]
async fn pro_endpoint_serves_all_four_blocks_scopes_properly_and_makes_zero_broker_calls() {
    let bar_last = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let days = trading_days_ending(bar_last, 25);
    let listed = vec![
        listing("005930", "삼성전자", Market::Kospi, 2_000_000, vec![]),
        listing("000660", "SK하이닉스", Market::Kospi, 1_000_000, vec![]),
        listing("247540", "에코프로비엠", Market::Kosdaq, 1_000_000, vec![]),
    ];
    let mut s1 = vec![100u64; 25];
    s1[22] = 104;
    s1[23] = 108;
    s1[24] = 114;
    let mut s2 = vec![100u64; 25];
    s2[22] = 98;
    s2[23] = 95;
    s2[24] = 90;
    let s3 = vec![100u64; 25];
    let bars = vec![
        bar_series("005930", &days, &s1),
        bar_series("000660", &days, &s2),
        bar_series("247540", &days, &s3),
    ];
    let h = Harness::start(at(today, 10, 30, 0), listed, bars).await;

    write_snap(
        &h.shared,
        DataKind::SnapshotCombined,
        today,
        AS_OF,
        vec![
            snap_row("005930", "20261109", 120, 114, 6_000),
            snap_row("000660", "20261109", 88, 90, 4_000),
            snap_row("247540", "20261109", 106, 100, 3_000),
        ],
        vec![],
    );
    write_snap(
        &h.shared,
        DataKind::SnapshotKrx,
        today,
        AS_OF,
        vec![
            snap_row("005930", "20261109", 120, 114, 5_000),
            snap_row("247540", "20261109", 106, 100, 2_000),
        ],
        vec![],
    );
    write_snap(
        &h.shared,
        DataKind::SnapshotNxt,
        today,
        AS_OF,
        vec![
            snap_row("005930", "20261109", 120, 114, 1_000),
            snap_row("247540", "20261109", 106, 100, 500),
        ],
        vec![],
    );
    write_themes(
        &h.shared,
        today,
        AS_OF,
        vec![
            ThemeEntry { code: "T01".into(), name: "반도체".into(), members: vec!["005930".into()] },
            ThemeEntry { code: "T02".into(), name: "메모리조정".into(), members: vec!["000660".into()] },
            ThemeEntry { code: "T03".into(), name: "이차전지".into(), members: vec!["247540".into()] },
        ],
    );
    write_overview_sectors(
        &h.shared,
        today,
        AS_OF,
        vec![
            MarketOverviewSector { code: "013".into(), name: "전기전자".into(), level: 1000.0, change_rate: 2.5, trade_value_eok: 500.0, part_of: None },
            MarketOverviewSector { code: "005".into(), name: "음식료".into(), level: 500.0, change_rate: -0.5, trade_value_eok: 100.0, part_of: None },
        ],
        vec![
            MarketOverviewSector { code: "129".into(), name: "코스닥 IT".into(), level: 800.0, change_rate: 3.1, trade_value_eok: 300.0, part_of: None },
        ],
    );
    write_sector_history_db(
        &h.shared,
        today,
        &[
            ("001", linear_index_points(&days, 2500.0, 2.0)),
            ("101", linear_index_points(&days, 850.0, 1.0)),
            ("013", linear_index_points(&days, 900.0, 5.0)),
            ("005", linear_index_points(&days, 520.0, -1.0)),
            ("129", linear_index_points(&days, 700.0, 4.0)),
        ],
    )
    .await;
    write_samples_file(
        &h.shared,
        today,
        &[
            Sample {
                at: at(today, 9, 15, 0).unix(),
                received_at: AS_OF,
                market: Market::Kospi,
                value: SampleValue::Investors { individual_eok: -50, foreign_eok: 30, institution_eok: 20 },
            },
            Sample {
                at: at(today, 10, 15, 0).unix(),
                received_at: AS_OF,
                market: Market::Kosdaq,
                value: SampleValue::Investors { individual_eok: -20, foreign_eok: 15, institution_eok: 5 },
            },
        ],
    );

    let excludes = Excludes { etf_etn: false, preferred: false };
    let bid_ask_kospi = Ranking::BidAskBalance { market: Market::Kospi, venue: Venue::Combined, sort: BalanceSort::NetBuyRemaining, excludes, exclude_managed: false };
    let bid_ask_kosdaq = Ranking::BidAskBalance { market: Market::Kosdaq, venue: Venue::Combined, sort: BalanceSort::NetBuyRemaining, excludes, exclude_managed: false };
    let foreign_all = Ranking::InvestorNetBuy { market: RankingMarket::All, investor: RankingInvestor::Foreign, direction: NetDirection::NetBuy, unit: TradeUnit::Amount, excludes };
    let foreign_kosdaq = Ranking::InvestorNetBuy { market: RankingMarket::Kosdaq, investor: RankingInvestor::Foreign, direction: NetDirection::NetBuy, unit: TradeUnit::Amount, excludes };
    let program_kospi = Ranking::Program { market: Market::Kospi, venue: Venue::Combined, direction: NetDirection::NetBuy, excludes };
    let program_kosdaq = Ranking::Program { market: Market::Kosdaq, venue: Venue::Combined, direction: NetDirection::NetBuy, excludes };
    write_rankings_part(
        &h.shared,
        today,
        AS_OF,
        vec![
            ranking_entry(
                &bid_ask_kospi,
                AS_OF,
                vec![
                    SharedRankingRow {
                        code: SymbolCode("005930".into()),
                        name: "삼성전자".into(),
                        price: Some(Won(120)),
                        change_rate: None,
                        figures: RankingFigures::BidAskBalance {
                            total_sell_remaining: Shares(100_000),
                            total_buy_remaining: Shares(300_000),
                            net_buy_remaining: Shares(200_000),
                            buy_ratio: Percent(300.0),
                        },
                    },
                    SharedRankingRow {
                        code: SymbolCode("000660".into()),
                        name: "SK하이닉스".into(),
                        price: Some(Won(88)),
                        change_rate: Some(Percent(-2.22)),
                        figures: RankingFigures::BidAskBalance {
                            total_sell_remaining: Shares(200_000),
                            total_buy_remaining: Shares(100_000),
                            net_buy_remaining: Shares(-100_000),
                            buy_ratio: Percent(50.0),
                        },
                    },
                ],
            ),
            ranking_entry(
                &bid_ask_kosdaq,
                AS_OF,
                vec![SharedRankingRow {
                    code: SymbolCode("247540".into()),
                    name: "에코프로비엠".into(),
                    price: Some(Won(106)),
                    change_rate: Some(Percent(6.0)),
                    figures: RankingFigures::BidAskBalance {
                        total_sell_remaining: Shares(50_000),
                        total_buy_remaining: Shares(150_000),
                        net_buy_remaining: Shares(100_000),
                        buy_ratio: Percent(300.0),
                    },
                }],
            ),
            ranking_entry(
                &foreign_all,
                AS_OF,
                vec![SharedRankingRow {
                    code: SymbolCode("005930".into()),
                    name: "삼성전자".into(),
                    price: Some(Won(120)),
                    change_rate: None,
                    figures: RankingFigures::NetAmounts { net: Won(50_000_000_000), buy: Won(80_000_000_000), sell: Won(30_000_000_000) },
                }],
            ),
            ranking_entry(
                &foreign_kosdaq,
                AS_OF,
                vec![SharedRankingRow {
                    code: SymbolCode("247540".into()),
                    name: "에코프로비엠".into(),
                    price: Some(Won(106)),
                    change_rate: Some(Percent(6.0)),
                    figures: RankingFigures::NetAmounts { net: Won(12_000_000_000), buy: Won(15_000_000_000), sell: Won(3_000_000_000) },
                }],
            ),
            ranking_entry(
                &program_kospi,
                AS_OF,
                vec![SharedRankingRow {
                    code: SymbolCode("005930".into()),
                    name: "삼성전자".into(),
                    price: Some(Won(120)),
                    change_rate: Some(Percent(5.26)),
                    figures: RankingFigures::NetAmounts { net: Won(30_000_000_000), buy: Won(40_000_000_000), sell: Won(10_000_000_000) },
                }],
            ),
            ranking_entry(
                &program_kosdaq,
                AS_OF,
                vec![SharedRankingRow {
                    code: SymbolCode("247540".into()),
                    name: "에코프로비엠".into(),
                    price: Some(Won(106)),
                    change_rate: Some(Percent(6.0)),
                    figures: RankingFigures::NetAmounts { net: Won(8_000_000_000), buy: Won(10_000_000_000), sell: Won(2_000_000_000) },
                }],
            ),
        ],
    );

    let fin_store = FinancialStore::open(&h.financial_db).await.unwrap();
    fin_store
        .upsert_market_disclosures(
            &[
                market_disclosure("005930", "삼성전자", "단일판매ㆍ공급계약체결", "20261109000101", "20261109", "I", "유"),
                market_disclosure("005930", "삼성전자", "자기주식취득결정", "20261108000050", "20261108", "B", "유"),
                market_disclosure("005930", "삼성전자", "임원ㆍ주요주주특정증권등소유상황보고서", "20261109000999", "20261109", "E", "유"),
                market_disclosure("247540", "에코프로비엠", "유상증자결정", "20261109000202", "20261109", "B", "코"),
            ],
            "20261010",
            AS_OF,
            Some("20261109"),
        )
        .await
        .unwrap();
    h.state.market_overview.set_financial_db_path(Some(h.financial_db.clone()));
    h.poll().await;

    let (status, all) = h.get("/api/market-overview/pro").await;
    assert_eq!(status, 200, "{all}");
    assert_eq!(all["scope"], "all");
    assert_eq!(all["phase"], "regular");
    assert_eq!(all["receivedAt"], AS_OF);

    assert_eq!(all["rrg"]["status"], "ok");
    let themes = all["rrg"]["value"]["themes"].as_array().unwrap();
    assert_eq!(themes.len(), 3);
    let t01 = themes.iter().find(|t| t["code"] == "T01").unwrap();
    assert_eq!(t01["points"].as_array().unwrap().len(), 5);
    assert_eq!(t01["quadrant"], "leading");
    assert_eq!(all["rrg"]["value"]["sectors"].as_array().unwrap().len(), 3);

    assert_eq!(all["sessionDna"]["status"], "ok");
    assert_eq!(all["sessionDna"]["value"]["activeWindow"], "krxMid");
    assert_eq!(all["sessionDna"]["value"]["windows"].as_array().unwrap().len(), 6);
    assert!((all["sessionDna"]["value"]["krxTradeValueEok"].as_f64().unwrap() - 70.0).abs() < 1e-9);
    assert!((all["sessionDna"]["value"]["nxtTradeValueEok"].as_f64().unwrap() - 15.0).abs() < 1e-9);

    assert_eq!(all["brokerBook"]["status"], "ok");
    assert_eq!(all["brokerBook"]["value"]["totalBidRemaining"], 550_000);
    assert_eq!(all["brokerBook"]["value"]["totalAskRemaining"], 350_000);
    assert_eq!(all["brokerBook"]["value"]["topBuyPressure"][0]["code"], "005930");
    assert!(all["brokerBook"]["value"]["topBuyPressure"][0]["changeRate"].as_f64().is_some());
    assert_eq!(all["brokerBook"]["value"]["topSellPressure"][0]["code"], "000660");
    assert_eq!(all["brokerBook"]["value"]["foreignLeaders"][0]["code"], "005930");
    assert!((all["brokerBook"]["value"]["foreignLeaders"][0]["netEok"].as_f64().unwrap() - 500.0).abs() < 1e-9);
    assert_eq!(all["brokerBook"]["value"]["programLeaders"][0]["code"], "005930");

    assert_eq!(all["disclosures"]["status"], "ok");
    assert_eq!(all["disclosures"]["value"]["totalMatched"], 3);
    assert_eq!(all["disclosures"]["value"]["counts"]["contract"], 1);
    assert_eq!(all["disclosures"]["value"]["counts"]["shareholder"], 1);
    assert_eq!(all["disclosures"]["value"]["counts"]["capital"], 1);
    assert_eq!(all["disclosures"]["value"]["items"][0]["receiptNo"], "20261109000202");

    let (status, kosdaq) = h.get("/api/market-overview/pro?scope=kosdaq").await;
    assert_eq!(status, 200, "{kosdaq}");
    assert_eq!(kosdaq["scope"], "kosdaq");
    assert_eq!(kosdaq["rrg"]["value"]["themes"].as_array().unwrap().len(), 1);
    assert_eq!(kosdaq["rrg"]["value"]["themes"][0]["code"], "T03");
    assert_eq!(kosdaq["brokerBook"]["value"]["totalBidRemaining"], 150_000);
    assert_eq!(kosdaq["brokerBook"]["value"]["foreignLeaders"][0]["code"], "247540");
    assert_eq!(kosdaq["disclosures"]["value"]["totalMatched"], 1);
    assert_eq!(kosdaq["disclosures"]["value"]["items"][0]["code"], "247540");

    let (bad_status, bad_body) = h.get("/api/market-overview/pro?scope=invalid").await;
    assert_eq!((bad_status, bad_body["error"]["code"].as_str()), (400, Some("bad_request")));

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = h.app.clone();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let resp = reqwest::get(format!("http://{addr}/api/market-overview/pro?scope=kospi")).await.unwrap();
    assert_eq!(resp.status(), 200);
    let loopback_json: Value = resp.json().await.unwrap();
    assert_eq!(loopback_json["scope"], "kospi");
    assert_eq!(loopback_json["disclosures"]["value"]["totalMatched"], 2);
    server.abort();

    let (op_status, op_body) = h.get_operator("/api/market-overview/pro?scope=all").await;
    assert_eq!(op_status, 200, "{op_body}");
    assert_eq!(op_body["brokerBook"]["status"], "ok");
    assert_eq!(op_body["sessionDna"]["status"], "ok");

    assert_eq!(h.broker_calls(), 0);
}

#[tokio::test]
async fn pro_endpoint_degrades_each_part_independently_and_returns_zero_broker_calls() {
    let today = day(2026, 11, 9);
    let h = Harness::start(at(today, 10, 0, 0), vec![], vec![]).await;

    let (status, empty) = h.get("/api/market-overview/pro").await;
    assert_eq!(status, 200, "{empty}");
    assert_eq!(empty["receivedAt"], json!(null));
    assert_eq!(empty["rrg"]["status"], "failed");
    assert_eq!(empty["sessionDna"]["status"], "failed");
    assert_eq!(empty["brokerBook"]["status"], "failed");
    assert_eq!(empty["disclosures"]["status"], "failed");

    write_snap(
        &h.shared,
        DataKind::SnapshotKrx,
        today,
        AS_OF,
        vec![snap_row("005930", "20261109", 105, 100, 1_000)],
        vec![],
    );
    h.poll().await;

    let (status, partial) = h.get("/api/market-overview/pro").await;
    assert_eq!(status, 200, "{partial}");
    assert_eq!(partial["sessionDna"]["status"], "ok");
    assert_eq!(partial["rrg"]["status"], "failed");
    assert_eq!(partial["brokerBook"]["status"], "failed");
    assert_eq!(partial["disclosures"]["status"], "failed");
    assert_eq!(h.broker_calls(), 0);
}

struct SyntheticProFixture {
    now: KstTime,
    combined: Loaded<SnapshotBody>,
    krx: Loaded<SnapshotBody>,
    nxt: Loaded<SnapshotBody>,
    themes_catalog: StoredCatalog,
    catalog: StockCatalog,
    closes: HashMap<StockCode, Vec<(KstDate, Price)>>,
    last_day: KstDate,
    trading_days: Vec<KstDate>,
    samples: Vec<Sample>,
    disclosures: Vec<MarketDisclosure>,
}

fn synthetic_2600_pro_fixture() -> SyntheticProFixture {
    let last_day = day(2026, 11, 6);
    let today = day(2026, 11, 9);
    let all_days = trading_days_ending(last_day, 220);
    let trading_days = all_days[200..].to_vec();
    let mut listed = Vec::with_capacity(2_600);
    let mut combined_rows = Vec::with_capacity(2_600);
    let mut krx_rows = Vec::with_capacity(2_600);
    let mut nxt_rows = Vec::with_capacity(800);
    let mut closes = HashMap::with_capacity(2_600);
    let mut all_codes = Vec::with_capacity(2_600);
    for idx in 0..2_600u32 {
        let code_str = format!("{:06}", 100_000 + idx);
        let code = StockCode::parse(&code_str).unwrap();
        all_codes.push(code_str.clone());
        let market = if idx < 900 { Market::Kospi } else { Market::Kosdaq };
        listed.push(ListedMeta {
            code,
            name: format!("종목{idx:04}"),
            market,
            listed_shares: NonZeroU64::new(10_000_000 + u64::from(idx) * 1_000),
            is_etf_etn: false,
        });
        let base = 10_000 + u64::from(idx % 500) * 100;
        let delta_pct = (idx as i64 % 25) - 12;
        let current = ((base as i64 * (100 + delta_pct)) / 100).max(100) as u64;
        combined_rows.push(snap_row(&code_str, "20261109", current, base, 500 + u64::from(idx)));
        krx_rows.push(snap_row(&code_str, "20261109", current, base, 400 + u64::from(idx)));
        if idx < 800 {
            nxt_rows.push(snap_row(&code_str, "20261109", current, base, 100 + u64::from(idx)));
        }
        let series: Vec<(KstDate, Price)> = all_days
            .iter()
            .rev()
            .enumerate()
            .map(|(offset, &d)| (d, price_won(base + ((offset as u64 + u64::from(idx)) % 15) * 10)))
            .collect();
        closes.insert(code, series);
    }
    let mut themes = Vec::with_capacity(100);
    for t in 0..100usize {
        let members = (0..25).map(|m| all_codes[(t * 25 + m) % all_codes.len()].clone()).collect();
        themes.push(StoredTheme { code: format!("T{t:03}"), name: format!("테마{t:03}"), members });
    }
    let themes_catalog = StoredCatalog { date: "20261109".into(), collected_at: AS_OF, themes };
    let mut samples = Vec::with_capacity(300);
    for minute in 0..150u32 {
        let h = 9 + minute / 60;
        let m = minute % 60;
        for market in [Market::Kospi, Market::Kosdaq] {
            samples.push(Sample {
                at: at(today, h, m, 0).unix(),
                received_at: AS_OF,
                market,
                value: SampleValue::Investors {
                    individual_eok: -(minute as i64 * 2),
                    foreign_eok: minute as i64,
                    institution_eok: minute as i64,
                },
            });
        }
    }
    let mut disclosures = Vec::with_capacity(400);
    for (i, stock_code) in all_codes.iter().enumerate().take(200) {
        let corp_name = format!("종목{i:04}");
        disclosures.push(market_disclosure(
            stock_code,
            &corp_name,
            "단일판매ㆍ공급계약체결",
            &format!("20261109{:06}", i + 1),
            "20261109",
            "I",
            "유",
        ));
        disclosures.push(market_disclosure(
            stock_code,
            &corp_name,
            "임원ㆍ주요주주특정증권등소유상황보고서",
            &format!("20261108{:06}", i + 1),
            "20261108",
            "E",
            "유",
        ));
    }
    let catalog = StockCatalog::from_listed(&listed);
    let make_loaded = |kind: DataKind, stocks: Vec<SnapshotRow>| Loaded {
        header: Header::new(kind, today, AS_OF, AS_OF, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]),
        body: SnapshotBody { closing: false, requested: stocks.len() as u32, missing: 0, stocks, indices: vec![] },
    };
    SyntheticProFixture {
        now: at(today, 11, 30, 0),
        combined: make_loaded(DataKind::SnapshotCombined, combined_rows),
        krx: make_loaded(DataKind::SnapshotKrx, krx_rows),
        nxt: make_loaded(DataKind::SnapshotNxt, nxt_rows),
        themes_catalog,
        catalog,
        closes,
        last_day,
        trading_days,
        samples,
        disclosures,
    }
}

#[test]
fn derive_pro_card_over_2600_stocks_and_100_themes_is_correct_and_fast() {
    let f = synthetic_2600_pro_fixture();
    let started = Instant::now();
    let card = derive_pro_card(&ProInputs {
        now: f.now,
        scope: MarketOverviewScope::All,
        phase: MarketOverviewPhase::Regular,
        combined: Some(&f.combined),
        krx: Some(&f.krx),
        nxt: Some(&f.nxt),
        overview_board: None,
        intraday_themes: None,
        themes_catalog: Some(&f.themes_catalog),
        rankings: None,
        samples: &f.samples,
        disclosures: Some(&f.disclosures),
        catalog: &f.catalog,
        closes: &f.closes,
        sector_closes: &SectorDailyCloses::default(),
        latest_day: Some(f.last_day),
        trading_days: &f.trading_days,
    });
    let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    match card.rrg {
        MarketOverviewPart::Ok { value } => {
            assert_eq!(value.themes.len(), 100);
            assert!(value.themes.iter().all(|s| s.points.len() == 5));
        }
        MarketOverviewPart::Failed { error } => panic!("rrg failed: {error:?}"),
    }
    match card.session_dna {
        MarketOverviewPart::Ok { value } => assert_eq!(value.windows.len(), 6),
        MarketOverviewPart::Failed { error } => panic!("session_dna failed: {error:?}"),
    }
    match card.disclosures {
        MarketOverviewPart::Ok { value } => {
            assert_eq!(value.total_matched, 200);
            assert_eq!(value.items.len(), 30);
        }
        MarketOverviewPart::Failed { error } => panic!("disclosures failed: {error:?}"),
    }
    assert!(elapsed_ms < 250.0, "2,600-stock pro derivation took {elapsed_ms:.2} ms");
}

#[test]
#[ignore]
fn perf_derive_pro_card_2600_stocks_p95_under_25ms() {
    let f = synthetic_2600_pro_fixture();
    let empty_closes = SectorDailyCloses::default();
    let iterations = 40;
    let mut samples_ms = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let started = Instant::now();
        let card = derive_pro_card(&ProInputs {
            now: f.now,
            scope: MarketOverviewScope::All,
            phase: MarketOverviewPhase::Regular,
            combined: Some(&f.combined),
            krx: Some(&f.krx),
            nxt: Some(&f.nxt),
            overview_board: None,
            intraday_themes: None,
            themes_catalog: Some(&f.themes_catalog),
            rankings: None,
            samples: &f.samples,
            disclosures: Some(&f.disclosures),
            catalog: &f.catalog,
            closes: &f.closes,
            sector_closes: &empty_closes,
            latest_day: Some(f.last_day),
            trading_days: &f.trading_days,
        });
        std::hint::black_box(card);
        samples_ms.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    samples_ms.sort_by(f64::total_cmp);
    let p50 = samples_ms[iterations / 2];
    let p95 = samples_ms[(iterations * 95) / 100];
    let max = *samples_ms.last().unwrap();
    println!("derive_pro_card(2600 stocks, 100 themes, 300 samples, 200 disclosures): p50={p50:.3}ms p95={p95:.3}ms max={max:.3}ms");
    assert!(p95 <= 25.0, "p95 {p95:.3}ms exceeded 25ms budget");
}

