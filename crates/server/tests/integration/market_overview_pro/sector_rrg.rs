use super::*;

#[tokio::test]
async fn rrg_sectors_excludes_bundle_and_unknown_indices_from_shared_board() {
    let today = day(2026, 11, 9);
    let h = Harness::start(at(today, 10, 0, 0), vec![], vec![]).await;
    let row = |code: &str, name: &str, rate: f64| MarketOverviewSector {
        code: code.into(),
        name: name.into(),
        level: 1000.0,
        change_rate: rate,
        trade_value_eok: 500.0,
        part_of: None,
    };
    write_overview_sectors(
        &h.shared,
        today,
        AS_OF,
        vec![
            row("002", "대형주", 5.0),
            row("027", "제조", 4.5),
            row("013", "전기/전자", 2.1),
            row("024", "증권", 1.8),
            row("999", "미등록", 9.0),
        ],
        vec![
            row("106", "제조", 4.0),
            row("150", "KOSDAQ 150", 3.5),
            row("129", "IT 서비스", 2.4),
            row("998", "미등록", 8.0),
        ],
    );
    let days = trading_days_ending(today, 20);
    write_sector_history_db(
        &h.shared,
        today,
        &[
            ("001", linear_index_points(&days, 2500.0, 1.0)),
            ("101", linear_index_points(&days, 850.0, 1.0)),
            ("002", linear_index_points(&days, 2400.0, 4.0)),
            ("027", linear_index_points(&days, 3000.0, 4.0)),
            ("013", linear_index_points(&days, 1000.0, 5.0)),
            ("024", linear_index_points(&days, 800.0, 3.0)),
            ("106", linear_index_points(&days, 900.0, 4.0)),
            ("150", linear_index_points(&days, 1200.0, 4.0)),
            ("129", linear_index_points(&days, 700.0, 5.0)),
        ],
    )
    .await;
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["rrg"]["status"], "ok");
    let codes: Vec<&str> = body["rrg"]["value"]["sectors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["code"].as_str().unwrap())
        .collect();
    assert_eq!(codes.len(), 3, "{codes:?}");
    assert!(codes.contains(&"013") && codes.contains(&"024") && codes.contains(&"129"));
    for excluded in ["002", "027", "106", "150", "999", "998"] {
        assert!(!codes.contains(&excluded), "{excluded}는 RRG 업종에서 제외돼야 한다");
    }
}

#[tokio::test]
async fn rrg_returns_all_thirty_themes_sorted_and_prefixes_sector_names_only_for_all_scope() {
    let today = day(2026, 11, 9);
    let days = trading_days_ending(today, 20);
    let mut listed = Vec::with_capacity(30);
    let mut bars = Vec::with_capacity(30);
    let mut themes = Vec::with_capacity(30);
    for idx in 0..30usize {
        let code = format!("{:06}", 100_000 + idx);
        listed.push(listing(&code, &format!("종목{idx:02}"), Market::Kospi, 1_000_000, vec![]));
        let mut closes = vec![10_000u64; 20];
        let drift = (idx as i64) - 14;
        for (d, slot) in closes.iter_mut().enumerate().skip(10) {
            let step = (d as i64 - 9) * drift * 35;
            *slot = (10_000i64 + step).max(1_000) as u64;
        }
        bars.push(bar_series(&code, &days, &closes));
        themes.push(ThemeEntry { code: format!("T{idx:03}"), name: format!("합성테마{idx:02}"), members: vec![code] });
    }
    let h = Harness::start(at(today, 10, 0, 0), listed, bars).await;
    write_themes(&h.shared, today, AS_OF, themes);
    let sector_row = |code: &str, name: &str, rate: f64| MarketOverviewSector {
        code: code.into(),
        name: name.into(),
        level: 1000.0,
        change_rate: rate,
        trade_value_eok: 400.0,
        part_of: None,
    };
    write_overview_sectors(
        &h.shared,
        today,
        AS_OF,
        vec![sector_row("008", "화학", 2.4), sector_row("013", "전기/전자", -1.1)],
        vec![sector_row("119", "화학", 1.9), sector_row("129", "IT 서비스", 0.5)],
    );
    write_sector_history_db(
        &h.shared,
        today,
        &[
            ("001", linear_index_points(&days, 2500.0, 1.0)),
            ("101", linear_index_points(&days, 850.0, 1.0)),
            ("008", linear_index_points(&days, 1000.0, 4.0)),
            ("013", linear_index_points(&days, 1000.0, -3.0)),
            ("119", linear_index_points(&days, 800.0, 3.0)),
            ("129", linear_index_points(&days, 700.0, 2.0)),
        ],
    )
    .await;
    h.poll().await;

    let (status, all) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{all}");
    let all_themes = all["rrg"]["value"]["themes"].as_array().unwrap();
    assert_eq!(all_themes.len(), 30);

    let dist_of = |entry: &Value| {
        let last = entry["points"].as_array().unwrap().last().unwrap();
        let rx = last["rsRatio"].as_f64().unwrap() - 100.0;
        let ry = last["rsMomentum"].as_f64().unwrap() - 100.0;
        (rx * rx + ry * ry).sqrt()
    };
    for pair in all_themes.windows(2) {
        let da = dist_of(&pair[0]);
        let db = dist_of(&pair[1]);
        if (da - db).abs() > 1e-9 {
            assert!(da > db, "dist order violated: {da} vs {db}");
        } else {
            let ra = pair[0]["changeRate"].as_f64().unwrap().abs();
            let rb = pair[1]["changeRate"].as_f64().unwrap().abs();
            if (ra - rb).abs() > 1e-9 {
                assert!(ra > rb, "rate tie-break violated: {ra} vs {rb}");
            } else {
                assert!(pair[0]["code"].as_str().unwrap() <= pair[1]["code"].as_str().unwrap());
            }
        }
    }

    let all_sectors = all["rrg"]["value"]["sectors"].as_array().unwrap();
    fn by_code(items: &[Value]) -> HashMap<&str, &str> {
        items.iter().map(|s| (s["code"].as_str().unwrap(), s["name"].as_str().unwrap())).collect()
    }
    let all_map = by_code(all_sectors);
    assert_eq!(all_map.get("008").copied(), Some("코스피 화학"));
    assert_eq!(all_map.get("013").copied(), Some("코스피 전기/전자"));
    assert_eq!(all_map.get("119").copied(), Some("코스닥 화학"));
    assert_eq!(all_map.get("129").copied(), Some("코스닥 IT 서비스"));

    let (status, kospi) = h.get("/api/market-overview/pro?scope=kospi").await;
    assert_eq!(status, 200, "{kospi}");
    let kospi_map = by_code(kospi["rrg"]["value"]["sectors"].as_array().unwrap());
    assert_eq!(kospi_map.get("008").copied(), Some("화학"));
    assert_eq!(kospi_map.get("013").copied(), Some("전기/전자"));

    let (status, kosdaq) = h.get("/api/market-overview/pro?scope=kosdaq").await;
    assert_eq!(status, 200, "{kosdaq}");
    let kosdaq_map = by_code(kosdaq["rrg"]["value"]["sectors"].as_array().unwrap());
    assert_eq!(kosdaq_map.get("119").copied(), Some("화학"));
    assert_eq!(kosdaq_map.get("129").copied(), Some("IT 서비스"));
}

fn make_loaded_overview_board(
    obs_day: KstDate,
    kospi_index_level: Option<f64>,
    kospi_sectors: Vec<MarketOverviewSector>,
    kosdaq_index_level: Option<f64>,
    kosdaq_sectors: Vec<MarketOverviewSector>,
) -> Loaded<OverviewBody> {
    let mut cards = Vec::new();
    let make_ctx = |market: Market| MarketOverviewContext {
        market,
        phase: MarketOverviewPhase::Regular,
        received_at: Some(server::api::UnixSeconds(AS_OF)),
        source: server::api::Broker::Kiwoom,
    };
    let make_index = |market: Market, code: &str, name: &str, level: f64| MadeCard {
        market,
        key_name: "rest-01".into(),
        made_at: AS_OF,
        card: CardValue::Index {
            value: MarketOverviewIndexCard {
                context: make_ctx(market),
                index: MarketOverviewPart::Ok {
                    value: MarketOverviewIndex {
                        code: code.into(),
                        name: name.into(),
                        level,
                        change_rate: 0.5,
                        breadth: MarketOverviewBreadth { rising: Some(100), flat: Some(10), falling: Some(90), upper_limit: Some(0), lower_limit: Some(0) },
                        trade_value_eok: 1000.0,
                        volatility: None,
                        basis: None,
                    },
                },
                investors: None,
            },
        },
    };
    if let Some(level) = kospi_index_level {
        cards.push(make_index(Market::Kospi, "001", "코스피", level));
    }
    if let Some(level) = kosdaq_index_level {
        cards.push(make_index(Market::Kosdaq, "101", "코스닥", level));
    }
    if !kospi_sectors.is_empty() {
        cards.push(MadeCard {
            market: Market::Kospi,
            key_name: "rest-01".into(),
            made_at: AS_OF,
            card: CardValue::Sectors {
                value: MarketOverviewSectorsCard {
                    context: make_ctx(Market::Kospi),
                    sectors: MarketOverviewPart::Ok { value: kospi_sectors },
                    flows: MarketOverviewPart::Ok { value: Vec::new() },
                },
            },
        });
    }
    if !kosdaq_sectors.is_empty() {
        cards.push(MadeCard {
            market: Market::Kosdaq,
            key_name: "rest-01".into(),
            made_at: AS_OF,
            card: CardValue::Sectors {
                value: MarketOverviewSectorsCard {
                    context: make_ctx(Market::Kosdaq),
                    sectors: MarketOverviewPart::Ok { value: kosdaq_sectors },
                    flows: MarketOverviewPart::Ok { value: Vec::new() },
                },
            },
        });
    }
    Loaded {
        header: Header::new(
            DataKind::MarketOverview,
            obs_day,
            AS_OF,
            AS_OF,
            vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }],
        ),
        body: OverviewBody::from_cards(cards),
    }
}

#[test]
fn sector_rrg_places_all_four_quadrants_with_five_point_trails_and_excludes_short_and_bundle_series() {
    let days = trading_days_ending(day(2026, 11, 9), 20);
    let mut by_code: HashMap<IndexCode, Vec<(KstDate, f64)>> = HashMap::new();
    let pair = |vals: &[f64]| -> Vec<(KstDate, f64)> { days.iter().copied().zip(vals.iter().copied()).collect() };

    let bench = vec![1000.0; 20];
    by_code.insert(IndexCode::KOSPI, pair(&bench));

    let mut leading = vec![1000.0; 20];
    leading[17] = 1020.0;
    leading[18] = 1060.0;
    leading[19] = 1150.0;
    by_code.insert(IndexCode::parse("013").unwrap(), pair(&leading));

    let mut weakening = vec![1000.0; 20];
    weakening[14] = 1100.0;
    weakening[15] = 1180.0;
    weakening[16] = 1220.0;
    weakening[17] = 1230.0;
    weakening[18] = 1210.0;
    weakening[19] = 1180.0;
    by_code.insert(IndexCode::parse("008").unwrap(), pair(&weakening));

    let mut lagging = vec![1000.0; 20];
    lagging[17] = 980.0;
    lagging[18] = 940.0;
    lagging[19] = 850.0;
    by_code.insert(IndexCode::parse("018").unwrap(), pair(&lagging));

    let mut improving = vec![1000.0; 20];
    improving[14] = 900.0;
    improving[15] = 820.0;
    improving[16] = 780.0;
    improving[17] = 770.0;
    improving[18] = 790.0;
    improving[19] = 830.0;
    by_code.insert(IndexCode::parse("021").unwrap(), pair(&improving));

    by_code.insert(IndexCode::parse("005").unwrap(), pair(&leading[..14]));
    by_code.insert(
        IndexCode::parse("006").unwrap(),
        days.iter().copied().zip(leading.iter().copied()).skip(5).collect(),
    );
    by_code.insert(IndexCode::parse("002").unwrap(), pair(&leading));
    by_code.insert(IndexCode::parse("027").unwrap(), pair(&leading));

    let closes = SectorDailyCloses { by_code };
    let series = build_sector_rrg_series(MarketOverviewScope::Kospi, &closes, None);
    let by_key: HashMap<&str, &server::market_overview::MarketOverviewRrgSeries> =
        series.iter().map(|s| (s.code.as_str(), s)).collect();

    assert_eq!(by_key.get("013").unwrap().quadrant, MarketOverviewRrgQuadrant::Leading);
    assert_eq!(by_key.get("008").unwrap().quadrant, MarketOverviewRrgQuadrant::Weakening);
    assert_eq!(by_key.get("018").unwrap().quadrant, MarketOverviewRrgQuadrant::Lagging);
    assert_eq!(by_key.get("021").unwrap().quadrant, MarketOverviewRrgQuadrant::Improving);

    for code in ["013", "008", "018", "021", "006"] {
        let entry = by_key.get(code).unwrap();
        assert_eq!(entry.points.len(), 5, "sector {code} must have 5 trail points");
        assert_eq!(entry.member_count, 0);
    }
    let expected_013_rate = (1150.0 - 1060.0) / 1060.0 * 100.0;
    assert!((by_key["013"].change_rate - expected_013_rate).abs() < 1e-9);
    assert!(!by_key.contains_key("005"), "sector with 14 days (<15) must be excluded");
    assert!(!by_key.contains_key("002"), "bundle index 002 must be excluded");
    assert!(!by_key.contains_key("027"), "bundle index 027 must be excluded");
}

#[test]
fn sector_rrg_today_overlay_appends_newer_day_and_replaces_same_day() {
    let all_days = trading_days_ending(day(2026, 11, 10), 21);
    let stored_days = &all_days[..20];
    let last_stored = stored_days[19];
    let next_day = all_days[20];

    let mut by_code = HashMap::new();
    by_code.insert(IndexCode::KOSPI, stored_days.iter().map(|&d| (d, 1000.0)).collect());
    by_code.insert(
        IndexCode::parse("013").unwrap(),
        stored_days
            .iter()
            .enumerate()
            .map(|(i, &d)| (d, 1000.0 + (i as f64) * 2.0))
            .collect(),
    );
    let closes = SectorDailyCloses { by_code };

    let append_board = make_loaded_overview_board(
        next_day,
        Some(1000.0),
        vec![MarketOverviewSector {
            code: "013".into(),
            name: "전기/전자".into(),
            level: 1200.0,
            change_rate: 15.6,
            trade_value_eok: 5000.0,
            part_of: None,
        }],
        None,
        Vec::new(),
    );
    let appended = build_sector_rrg_series(MarketOverviewScope::Kospi, &closes, Some(&append_board));
    assert_eq!(appended.len(), 1);
    assert_eq!(appended[0].points.len(), 5);
    assert_eq!(appended[0].points.last().unwrap().date.0, next_day);
    assert_eq!(appended[0].quadrant, MarketOverviewRrgQuadrant::Leading);
    assert!((appended[0].change_rate - 15.6).abs() < 1e-9);

    let replace_board = make_loaded_overview_board(
        last_stored,
        Some(1000.0),
        vec![MarketOverviewSector {
            code: "013".into(),
            name: "전기/전자".into(),
            level: 700.0,
            change_rate: -32.4,
            trade_value_eok: 5000.0,
            part_of: None,
        }],
        None,
        Vec::new(),
    );
    let replaced = build_sector_rrg_series(MarketOverviewScope::Kospi, &closes, Some(&replace_board));
    assert_eq!(replaced.len(), 1);
    assert_eq!(replaced[0].points.len(), 5);
    assert_eq!(replaced[0].points.last().unwrap().date.0, last_stored);
    assert_eq!(replaced[0].quadrant, MarketOverviewRrgQuadrant::Lagging);
    assert!((replaced[0].change_rate - (-32.4)).abs() < 1e-9);
}

#[tokio::test]
async fn pro_endpoint_without_history_db_returns_empty_sectors_and_keeps_themes_intact() {
    let today = day(2026, 11, 9);
    let days = trading_days_ending(today, 20);
    let listed = vec![listing("005930", "삼성전자", Market::Kospi, 1_000_000, vec![])];
    let bars = vec![bar_series("005930", &days, &[70_000; 20])];
    let h = Harness::start(at(today, 10, 0, 0), listed, bars).await;

    write_themes(&h.shared, today, AS_OF, vec![ThemeEntry { code: "T01".into(), name: "반도체".into(), members: vec!["005930".into()] }]);
    write_overview_sectors(
        &h.shared,
        today,
        AS_OF,
        vec![MarketOverviewSector { code: "013".into(), name: "전기/전자".into(), level: 1000.0, change_rate: 2.5, trade_value_eok: 500.0, part_of: None }],
        vec![],
    );
    h.poll().await;

    let (status, body) = h.get("/api/market-overview/pro?scope=all").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["rrg"]["status"], "ok");
    assert_eq!(body["rrg"]["value"]["themes"].as_array().unwrap().len(), 1);
    assert!(body["rrg"]["value"]["sectors"].as_array().unwrap().is_empty());
    assert_eq!(h.state.market_overview.sector_daily_warehouse_reads(), 0);
}

#[tokio::test]
async fn pro_endpoint_caches_sector_closes_until_daily_seal_changes_with_zero_reads_per_request() {
    let all_days = trading_days_ending(day(2026, 11, 10), 21);
    let day19 = all_days[19];
    let day20 = all_days[20];
    let h = Harness::start(at(day20, 10, 0, 0), vec![], vec![]).await;

    write_sector_history_db(
        &h.shared,
        day19,
        &[
            ("001", linear_index_points(&all_days[..20], 2500.0, 1.0)),
            ("013", linear_index_points(&all_days[..20], 1000.0, 5.0)),
        ],
    )
    .await;

    let (status, first) = h.get("/api/market-overview/pro?scope=kospi").await;
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["rrg"]["status"], "ok");
    assert_eq!(first["rrg"]["value"]["sectors"].as_array().unwrap().len(), 1);
    assert_eq!(first["rrg"]["value"]["sectors"][0]["points"].as_array().unwrap().len(), 5);
    assert_eq!(first["rrg"]["value"]["sectors"][0]["points"][4]["date"], day19.to_string());
    assert_eq!(h.state.market_overview.sector_daily_warehouse_reads(), 1);

    for _ in 0..4 {
        let (st, cached_resp) = h.get("/api/market-overview/pro?scope=kospi").await;
        assert_eq!(st, 200, "{cached_resp}");
        assert_eq!(cached_resp["rrg"]["value"]["sectors"].as_array().unwrap().len(), 1);
    }
    assert_eq!(
        h.state.market_overview.sector_daily_warehouse_reads(),
        1,
        "requests on unchanged seal day must perform 0 warehouse reads"
    );

    {
        let db_path = h.shared.join("history").join("history.db");
        let writer = HistoryWriter::open(&db_path).await.unwrap();
        writer.advance_seal(HistoryDataKind::Credit, day19).await.unwrap();
    }
    let (st_credit, _) = h.get("/api/market-overview/pro?scope=kospi").await;
    assert_eq!(st_credit, 200);
    assert_eq!(
        h.state.market_overview.sector_daily_warehouse_reads(),
        1,
        "non-Daily seal update must not reload sector daily closes"
    );

    write_sector_history_db(
        &h.shared,
        day20,
        &[
            ("001", linear_index_points(&all_days, 2500.0, 1.0)),
            ("013", linear_index_points(&all_days, 1000.0, 5.0)),
        ],
    )
    .await;
    let (st_next, updated) = h.get("/api/market-overview/pro?scope=kospi").await;
    assert_eq!(st_next, 200, "{updated}");
    assert_eq!(updated["rrg"]["value"]["sectors"][0]["points"][4]["date"], day20.to_string());
    assert_eq!(h.state.market_overview.sector_daily_warehouse_reads(), 2);

    let (st_after, _) = h.get("/api/market-overview/pro?scope=kospi").await;
    assert_eq!(st_after, 200);
    assert_eq!(h.state.market_overview.sector_daily_warehouse_reads(), 2);
}

#[tokio::test]
async fn pro_endpoint_reloads_sector_closes_when_sector_backfill_writes_without_advancing_daily_seal() {
    let all_days = trading_days_ending(day(2026, 11, 10), 20);
    let seal_day = all_days[19];
    let h = Harness::start(at(seal_day, 10, 0, 0), vec![], vec![]).await;

    write_sector_history_db(
        &h.shared,
        seal_day,
        &[("001", linear_index_points(&all_days, 2500.0, 1.0))],
    )
    .await;

    let (status, first) = h.get("/api/market-overview/pro?scope=kospi").await;
    assert_eq!(status, 200, "{first}");
    assert!(first["rrg"]["value"].is_null() || first["rrg"]["value"]["sectors"].as_array().unwrap().is_empty());
    assert_eq!(h.state.market_overview.sector_daily_warehouse_reads(), 1);

    write_sector_history_db(
        &h.shared,
        seal_day,
        &[("013", linear_index_points(&all_days, 1000.0, 5.0))],
    )
    .await;

    let (status2, second) = h.get("/api/market-overview/pro?scope=kospi").await;
    assert_eq!(status2, 200, "{second}");
    assert_eq!(second["rrg"]["status"], "ok", "{second}");
    let sectors = second["rrg"]["value"]["sectors"].as_array().unwrap();
    assert_eq!(sectors.len(), 1, "backfilled sector 013 must appear without waiting for next daily seal: {second}");
    assert_eq!(sectors[0]["code"], "013");
    assert_eq!(h.state.market_overview.sector_daily_warehouse_reads(), 2);
}

fn forty_four_sector_closes() -> SectorDailyCloses {
    let days = trading_days_ending(day(2026, 11, 9), 20);
    let mut by_code = HashMap::with_capacity(46);
    by_code.insert(IndexCode::KOSPI, linear_index_points(&days, 2500.0, 1.5));
    by_code.insert(IndexCode::KOSDAQ, linear_index_points(&days, 850.0, 0.8));
    for (idx, raw) in tracked_sector_codes(Market::Kospi)
        .chain(tracked_sector_codes(Market::Kosdaq))
        .enumerate()
    {
        let code = IndexCode::parse(raw).unwrap();
        let slope = ((idx as f64) - 22.0) * 0.4;
        let pts: Vec<(KstDate, f64)> = days
            .iter()
            .enumerate()
            .map(|(d_idx, &d)| (d, 1000.0 + slope * (d_idx as f64) + ((d_idx % 3) as f64)))
            .collect();
        by_code.insert(code, pts);
    }
    SectorDailyCloses { by_code }
}

#[test]
fn sector_rrg_builds_44_series_of_five_points() {
    let series = build_sector_rrg_series(MarketOverviewScope::All, &forty_four_sector_closes(), None);
    assert_eq!(series.len(), 44);
    assert!(series.iter().all(|s| s.points.len() == 5));
}

#[test]
#[ignore = "업종 RRG 44계열 시간 예산 성능 시험: docs/development-builds.md의 성능 시험 명령으로 실행한다"]
fn sector_rrg_44_series_computes_under_one_millisecond() {
    let closes = forty_four_sector_closes();
    let warm = build_sector_rrg_series(MarketOverviewScope::All, &closes, None);
    assert_eq!(warm.len(), 44);

    let iterations = 100usize;
    let started = Instant::now();
    for _ in 0..iterations {
        let res = build_sector_rrg_series(MarketOverviewScope::All, &closes, None);
        std::hint::black_box(res);
    }
    let avg_ms = (started.elapsed().as_secs_f64() * 1000.0) / (iterations as f64);
    println!("sector_rrg_44_series_avg_ms={avg_ms:.4}");
    assert!(avg_ms < 1.0, "44-sector RRG computation exceeded 1ms budget: {avg_ms:.4}ms");
}
