use std::collections::HashMap;
use std::sync::Arc;

use collector::shared::JobName;
use collector::shared::move_reasons::{
    CommonStockQuote, EndCause, MoveDirection, MoveReasonConfig, MoveReasonEvent, MoveReasonTracker,
    NewsReason, NewsSourceKind, ReasonDetail, ReasonKind, ThemeGroup, ThemeSource,
    evaluate_themes, events_path, read_events,
};
use domain::KstDate;
use market_time::{Clock, kst};
use serde_json::{Value, json};


use super::helpers::*;

#[tokio::test]
async fn ac2_records_up_and_down_news_and_disclosures_without_storing_article_bodies() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let day = KstDate::new(2026, 11, 25).unwrap();
    let symbols = vec![
        common_row("005930", "삼성전자", "0"),
        common_row("000660", "SK하이닉스", "0"),
        common_row("035420", "NAVER", "0"),
        common_row("035720", "카카오", "0"),
        common_row("034020", "두산에너빌리티", "0"),
        common_row("010140", "삼성중공업", "0"),
        common_row("012450", "한화에어로스페이스", "0"),
        common_row("247540", "에코프로비엠", "10"),
    ];
    write_symbols(shared, day, &symbols);
    write_quotes(
        shared,
        day,
        kst(day, 9, 15, 0).unix(),
        vec![
            snapshot_row("005930", day, 2.5, 5_000),
            snapshot_row("000660", day, -2.5, 4_000),
            snapshot_row("035420", day, 3.5, 3_000),
            snapshot_row("035720", day, -3.5, 3_000),
            snapshot_row("034020", day, 4.0, 2_000),
            snapshot_row("010140", day, -4.0, 2_000),
            snapshot_row("012450", day, 5.0, 4_000),
            snapshot_row("247540", day, -5.0, 4_000),
        ],
    );

    let transport = Arc::new(ScriptedNewsTransport::default());
    *transport.market_rows.lock().unwrap() = vec![
        news_row(day, "091000", "0001", ("24", "02"), "이데일리", "[특징주] 삼성전자, HBM4 대량 수주 소식에 2.5% 상승", "005930"),
        news_row(day, "091010", "0002", ("24", "02"), "이데일리", "[특징주] SK하이닉스, 메모리 단가 하락 우려에 2.5% 급락", "000660"),
        news_row(day, "091100", "0003", ("11", "01"), "인포스탁", "[특징주★] 오전 특징 종목", ""),
        news_row(day, "091200", "0004", ("11", "02"), "인포스탁", "[테마동향] 오전 특징 테마", ""),
        news_row(day, "091300", "0005", ("99", "01"), "코스피공시", "한화에어로스페이스(주) 단일판매ㆍ공급계약체결", "012450"),
        news_row(day, "091310", "0006", ("99", "02"), "코스닥공시", "(주)에코프로비엠 유상증자 결정", "247540"),
    ];
    let featured_id = format!("{}:0003:11:01", day.yyyymmdd());
    let theme_id = format!("{}:0004:11:02", day.yyyymmdd());
    transport.articles.lock().unwrap().insert(
        featured_id.clone(),
        json!({
            "nwissr": "인포스탁",
            "nwobj": "[특징주★] 오전 특징 종목",
            "nwbdy": "<table><tr><td rowspan=\"2\">NAVER(035420)</td><td><b>AI 검색 매출 급증 기대에 강세</b></td></tr><tr><td>SECRET_BODY_FEATURED_UP_TEXT</td></tr><tr><td rowspan=\"2\">카카오(035720)</td><td><b>자회사 실적 부진 전망에 약세</b></td></tr><tr><td>SECRET_BODY_FEATURED_DOWN_TEXT</td></tr></table>"
        }),
    );
    transport.articles.lock().unwrap().insert(
        theme_id.clone(),
        json!({
            "nwissr": "인포스탁",
            "nwobj": "[테마동향] 오전 특징 테마",
            "nwbdy": "<table><tr><td>특징 테마</td><td>이 슈 요 약</td></tr><tr><td rowspan=\"2\">원전</td><td><b>유럽 원전 수주 기대감에 상승</b></td></tr><tr><td>▷이 같은 소식 속 두산에너빌리티 등이 상승. SECRET_BODY_THEME_UP_TEXT</td></tr><tr><td rowspan=\"2\">조선</td><td><b>선박 발주 둔화 우려에 하락</b></td></tr><tr><td>▷이 같은 소식 속 삼성중공업 등이 하락. SECRET_BODY_THEME_DOWN_TEXT</td></tr></table>"
        }),
    );

    let clock = Clock::frozen(kst(day, 9, 15, 0));
    let rest = make_rest(transport.clone(), &clock);
    let job = JobName::MoveReasons.job();
    run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    let path = events_path(shared, day);
    let raw_jsonl = std::fs::read_to_string(&path).unwrap();
    for secret in [
        "SECRET_BODY_FEATURED_UP_TEXT",
        "SECRET_BODY_FEATURED_DOWN_TEXT",
        "SECRET_BODY_THEME_UP_TEXT",
        "SECRET_BODY_THEME_DOWN_TEXT",
    ] {
        assert!(!raw_jsonl.contains(secret), "본문이 저장되면 안 된다: {secret}");
    }

    let events = read_events(&path).unwrap();
    let opened: HashMap<String, (MoveDirection, NewsReason)> = events
        .into_iter()
        .filter_map(|e| match e {
            MoveReasonEvent::ReasonOpened { code, direction, kind: ReasonKind::News, detail: ReasonDetail::News(news), .. } => {
                Some((code, (direction, news)))
            }
            _ => None,
        })
        .collect();

    assert_eq!(opened.len(), 8);
    assert_eq!(opened["005930"].0, MoveDirection::Up);
    assert_eq!(opened["005930"].1.source_kind, NewsSourceKind::FeaturedArticle);
    assert_eq!(opened["005930"].1.reason, "HBM4 대량 수주 소식");
    assert_eq!(opened["005930"].1.press, "이데일리");
    assert_eq!(opened["005930"].1.article_time, "09:10:00");

    assert_eq!(opened["000660"].0, MoveDirection::Down);
    assert_eq!(opened["000660"].1.source_kind, NewsSourceKind::FeaturedArticle);
    assert_eq!(opened["000660"].1.reason, "메모리 단가 하락 우려");

    assert_eq!(opened["035420"].0, MoveDirection::Up);
    assert_eq!(opened["035420"].1.source_kind, NewsSourceKind::InfostockFeatured);
    assert_eq!(opened["035420"].1.article_id, featured_id);

    assert_eq!(opened["035720"].0, MoveDirection::Down);
    assert_eq!(opened["035720"].1.source_kind, NewsSourceKind::InfostockFeatured);

    assert_eq!(opened["034020"].0, MoveDirection::Up);
    assert_eq!(opened["034020"].1.source_kind, NewsSourceKind::InfostockTheme);
    assert_eq!(opened["034020"].1.article_id, theme_id);

    assert_eq!(opened["010140"].0, MoveDirection::Down);
    assert_eq!(opened["010140"].1.source_kind, NewsSourceKind::InfostockTheme);

    assert_eq!(opened["012450"].0, MoveDirection::Up);
    assert_eq!(opened["012450"].1.source_kind, NewsSourceKind::ExchangeDisclosure);
    assert_eq!(opened["012450"].1.reason, "단일판매ㆍ공급계약체결");

    assert_eq!(opened["247540"].0, MoveDirection::Down);
    assert_eq!(opened["247540"].1.source_kind, NewsSourceKind::ExchangeDisclosure);
    assert_eq!(opened["247540"].1.reason, "유상증자 결정");
}

#[tokio::test]
async fn ac3_excludes_opposite_direction_rankings_technical_lists_and_overlapping_names() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let day = KstDate::new(2026, 11, 25).unwrap();
    let symbols = vec![
        common_row("000150", "두산", "0"),
        common_row("034020", "두산에너빌리티", "0"),
        common_row("034730", "SK", "0"),
        common_row("000660", "SK하이닉스", "0"),
        common_row("005930", "삼성전자", "0"),
        common_row("005380", "현대차", "0"),
    ];
    write_symbols(shared, day, &symbols);
    write_quotes(
        shared,
        day,
        kst(day, 9, 20, 0).unix(),
        vec![
            snapshot_row("000150", day, 4.0, 2_000),
            snapshot_row("034020", day, 4.0, 2_000),
            snapshot_row("034730", day, -4.0, 2_000),
            snapshot_row("000660", day, -4.0, 2_000),
            snapshot_row("005930", day, -4.0, 2_000),
            snapshot_row("005380", day, 4.0, 2_000),
        ],
    );

    let transport = Arc::new(ScriptedNewsTransport::default());
    *transport.market_rows.lock().unwrap() = vec![
        news_row(day, "091000", "0001", ("24", "02"), "이데일리", "[특징주] 삼성전자, HBM 수주 기대에 5% 급등", "005930"),
        news_row(day, "091010", "0002", ("24", "02"), "이데일리", "[특징주] 현대차, 판매 둔화 우려에 4% 급락", "005380"),
        news_row(day, "091020", "0003", ("99", "01"), "코스피공시", "삼성전자(주) 단일판매ㆍ공급계약체결", "005930"),
        news_row(day, "091030", "0004", ("99", "01"), "코스피공시", "현대차(주) 유상증자 결정", "005380"),
        news_row(day, "091040", "0005", ("24", "02"), "이데일리", "코스피 상승률 상위 20종목 - 현대차", "005380"),
        news_row(day, "091050", "0006", ("11", "01"), "인포스탁", "[특징주★] 기술적 분석 특징주 - 골든크로스", "005380"),
        news_row(day, "091060", "0007", ("24", "02"), "이데일리", "[특징주] 현대차, 소폭 상승세 +4.0%", "005380"),
        news_row(day, "091070", "0008", ("24", "02"), "이데일리", "현대차(005380) +4.00%, 두산(000150) +4.00%", "005380/000150"),
        news_row(day, "091080", "0009", ("24", "02"), "이데일리", "[특징주] 두산에너빌리티, 원전 수주 기대에 4% 급등", "000150/034020"),
        news_row(day, "091090", "0010", ("24", "02"), "이데일리", "[특징주] 두산2우B, 우선주 급등세에 상한가", "000150"),
        news_row(day, "091100", "0011", ("24", "02"), "이데일리", "[특징주] SK하이닉스, 실적 우려에 4% 급락", "034730/000660"),
    ];
    transport.scoped_rows.lock().unwrap().insert(
        "000150".into(),
        vec![news_row(day, "091200", "0012", ("24", "02"), "이데일리", "[특징주] 두산로보틱스, 로봇 수주에 5% 급등", "000150")],
    );

    let clock = Clock::frozen(kst(day, 9, 20, 0));
    let rest = make_rest(transport.clone(), &clock);
    let job = JobName::MoveReasons.job();
    run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    let events = read_events(&events_path(shared, day)).unwrap();
    let opened_codes: Vec<String> = events
        .into_iter()
        .filter_map(|e| match e {
            MoveReasonEvent::ReasonOpened { code, .. } => Some(code),
            _ => None,
        })
        .collect();
    assert_eq!(opened_codes, vec!["000660".to_owned(), "034020".to_owned()]);
}

#[test]
fn ac4_enforces_exact_theme_boundaries_and_distinguishes_recommended_vs_kiwoom() {
    let config = MoveReasonConfig::default();
    let q = |code: &str, pct: f64| {
        (
            code.to_owned(),
            CommonStockQuote { code: code.to_owned(), name: format!("종목{code}"), change_pct: pct, traded_million_won: 2_000, traded_at: None },
        )
    };

    let quotes_target = HashMap::from([
        q("UP30", 3.0),
        q("UP29", 2.9),
        q("DN30", -3.0),
        q("DN29", -2.9),
        q("PU1", 2.0),
        q("PU2", 2.0),
        q("PU3", 2.0),
        q("PD1", -2.0),
        q("PD2", -2.0),
        q("PD3", -2.0),
    ]);
    let target_themes = vec![
        ThemeGroup {
            source: ThemeSource::Recommended,
            name: "추천상승".into(),
            members: vec!["UP30".into(), "UP29".into(), "PU1".into(), "PU2".into(), "PU3".into()],
        },
        ThemeGroup {
            source: ThemeSource::Kiwoom,
            name: "키움상승".into(),
            members: vec!["UP30".into(), "PU1".into(), "PU2".into(), "PU3".into()],
        },
        ThemeGroup {
            source: ThemeSource::Recommended,
            name: "추천하락".into(),
            members: vec!["DN30".into(), "DN29".into(), "PD1".into(), "PD2".into(), "PD3".into()],
        },
        ThemeGroup {
            source: ThemeSource::Kiwoom,
            name: "동료2개".into(),
            members: vec!["UP30".into(), "PU1".into(), "PU2".into()],
        },
    ];
    let res = evaluate_themes(&quotes_target, &target_themes, &config);
    assert!(res.contains_key(&("UP30".into(), ThemeSource::Recommended)));
    assert!(res.contains_key(&("UP30".into(), ThemeSource::Kiwoom)));
    assert_eq!(res[&("UP30".into(), ThemeSource::Recommended)].theme_name, "추천상승");
    assert_eq!(res[&("UP30".into(), ThemeSource::Kiwoom)].theme_name, "키움상승");
    assert!(!res.contains_key(&("UP29".into(), ThemeSource::Recommended)));
    assert!(res.contains_key(&("DN30".into(), ThemeSource::Recommended)));
    assert!(!res.contains_key(&("DN29".into(), ThemeSource::Recommended)));

    let two_peers_only = vec![ThemeGroup {
        source: ThemeSource::Kiwoom,
        name: "동료2개".into(),
        members: vec!["UP30".into(), "PU1".into(), "PU2".into()],
    }];
    assert!(evaluate_themes(&quotes_target, &two_peers_only, &config).is_empty());

    let mut quotes_100 = HashMap::from([q("TARGET", 3.5)]);
    let mut members_69 = vec!["TARGET".to_owned()];
    let mut members_70 = vec!["TARGET".to_owned()];
    for i in 0..100 {
        let code = format!("P{i:03}");
        let pct_69 = if i < 69 { 2.0 } else { -0.5 };
        quotes_100.insert(code.clone(), CommonStockQuote { code: code.clone(), name: code.clone(), change_pct: pct_69, traded_million_won: 1_000, traded_at: None });
        members_69.push(code);
    }
    assert!(
        evaluate_themes(
            &quotes_100,
            &[ThemeGroup { source: ThemeSource::Kiwoom, name: "비율69".into(), members: members_69 }],
            &config,
        )
        .is_empty()
    );
    quotes_100.get_mut("P069").unwrap().change_pct = 2.0;
    for i in 0..100 {
        members_70.push(format!("P{i:03}"));
    }
    assert!(
        evaluate_themes(
            &quotes_100,
            &[ThemeGroup { source: ThemeSource::Kiwoom, name: "비율70".into(), members: members_70 }],
            &config,
        )
        .contains_key(&("TARGET".into(), ThemeSource::Kiwoom))
    );

    let mut quotes_10 = HashMap::from([q("T10", 3.5)]);
    let mut members_10 = vec!["T10".to_owned()];
    for i in 0..10 {
        let code = format!("S{i:02}");
        let pct = if i < 7 { 2.0 } else { -0.5 };
        quotes_10.insert(code.clone(), CommonStockQuote { code: code.clone(), name: code.clone(), change_pct: pct, traded_million_won: 1_000, traded_at: None });
        members_10.push(code);
    }
    assert!(
        evaluate_themes(
            &quotes_10,
            &[ThemeGroup { source: ThemeSource::Recommended, name: "7of10".into(), members: members_10 }],
            &config,
        )
        .contains_key(&("T10".into(), ThemeSource::Recommended))
    );

    let quotes_avg_up = HashMap::from([q("U", 3.0), q("A1", 0.9), q("A2", 0.9), q("A3", 0.9)]);
    let avg_theme_up = vec![ThemeGroup {
        source: ThemeSource::Kiwoom,
        name: "평균".into(),
        members: vec!["U".into(), "A1".into(), "A2".into(), "A3".into()],
    }];
    assert!(evaluate_themes(&quotes_avg_up, &avg_theme_up, &config).is_empty());
    let quotes_avg_up_ok = HashMap::from([q("U", 3.0), q("A1", 1.0), q("A2", 1.0), q("A3", 1.0)]);
    assert!(evaluate_themes(&quotes_avg_up_ok, &avg_theme_up, &config).contains_key(&("U".into(), ThemeSource::Kiwoom)));

    let quotes_avg_dn = HashMap::from([q("D", -3.0), q("B1", -0.9), q("B2", -0.9), q("B3", -0.9)]);
    let avg_theme_dn = vec![ThemeGroup {
        source: ThemeSource::Kiwoom,
        name: "하락평균".into(),
        members: vec!["D".into(), "B1".into(), "B2".into(), "B3".into()],
    }];
    assert!(evaluate_themes(&quotes_avg_dn, &avg_theme_dn, &config).is_empty());
    let quotes_avg_dn_ok = HashMap::from([q("D", -3.0), q("B1", -1.0), q("B2", -1.0), q("B3", -1.0)]);
    assert!(evaluate_themes(&quotes_avg_dn_ok, &avg_theme_dn, &config).contains_key(&("D".into(), ThemeSource::Kiwoom)));
}

#[tokio::test]
async fn ac5_rejects_multi_theme_infostock_ambiguity_within_and_across_articles() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let day = KstDate::new(2026, 11, 25).unwrap();
    let symbols = vec![
        common_row("000150", "두산", "0"),
        common_row("034020", "두산에너빌리티", "0"),
    ];
    write_symbols(shared, day, &symbols);
    write_quotes(
        shared,
        day,
        kst(day, 9, 10, 0).unix(),
        vec![
            snapshot_row("000150", day, 4.5, 2_000),
            snapshot_row("034020", day, 4.5, 2_000),
        ],
    );

    let transport = Arc::new(ScriptedNewsTransport::default());
    let id1 = format!("{}:0001:11:02", day.yyyymmdd());
    let id2 = format!("{}:0002:11:02", day.yyyymmdd());
    *transport.market_rows.lock().unwrap() = vec![news_row(day, "090900", "0001", ("11", "02"), "인포스탁", "[테마동향] 오전 1차", "")];
    transport.articles.lock().unwrap().insert(
        id1,
        json!({
            "nwissr": "인포스탁",
            "nwobj": "[테마동향] 오전 1차",
            "nwbdy": "<table><tr><td>특징 테마</td><td>이 슈 요 약</td></tr><tr><td rowspan=\"2\">원전</td><td><b>원전 수주 기대에 상승</b></td></tr><tr><td>▷이 같은 소식 속 두산, 두산에너빌리티 등이 상승.</td></tr><tr><td rowspan=\"2\">로봇</td><td><b>로봇 정책 발표에 상승</b></td></tr><tr><td>▷이 같은 소식 속 두산 등이 상승.</td></tr></table>"
        }),
    );

    let clock = Clock::frozen(kst(day, 9, 10, 0));
    let rest = make_rest(transport.clone(), &clock);
    let job = JobName::MoveReasons.job();
    run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    let ev1 = read_events(&events_path(shared, day)).unwrap();
    assert!(!ev1.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { code, .. } if code == "000150")));
    assert!(ev1.iter().any(|e| matches!(e, MoveReasonEvent::ReasonOpened { code, kind: ReasonKind::News, .. } if code == "034020")));

    *transport.market_rows.lock().unwrap() = vec![news_row(day, "091100", "0002", ("11", "02"), "인포스탁", "[테마동향] 오전 2차", "")];
    transport.articles.lock().unwrap().insert(
        id2,
        json!({
            "nwissr": "인포스탁",
            "nwobj": "[테마동향] 오전 2차",
            "nwbdy": "<table><tr><td>특징 테마</td><td>이 슈 요 약</td></tr><tr><td rowspan=\"2\">전력기기</td><td><b>전력망 투자 확대 기대에 상승</b></td></tr><tr><td>▷이 같은 소식 속 두산에너빌리티 등이 상승.</td></tr></table>"
        }),
    );

    clock.jump(60);
    run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    let ev2 = read_events(&events_path(shared, day)).unwrap();
    assert!(ev2.iter().any(|e| matches!(
        e,
        MoveReasonEvent::ReasonClosed {
            code,
            direction: MoveDirection::Up,
            kind: ReasonKind::News,
            cause: EndCause::ConditionLost,
            ..
        } if code == "034020"
    )));
}

#[tokio::test]
async fn ac6_tracks_first_seen_direction_reversal_condition_exit_and_jsonl_replay() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let day = KstDate::new(2026, 11, 25).unwrap();
    let symbols = vec![
        common_row("005930", "삼성전자", "0"),
        common_row("000660", "SK하이닉스", "0"),
        common_row("042700", "한미반도체", "0"),
        common_row("000990", "DB하이텍", "0"),
        common_row("058470", "리노공업", "10"),
    ];
    write_symbols(shared, day, &symbols);
    write_recommended_themes(
        shared,
        json!({
            "version": 1,
            "updatedAtMs": 100,
            "themes": [{"id": "t1", "name": "반도체", "symbols": ["005930", "042700", "000990", "058470"]}]
        }),
    );

    let transport = Arc::new(ScriptedNewsTransport::default());
    *transport.market_rows.lock().unwrap() = vec![
        news_row(day, "090900", "0001", ("24", "02"), "이데일리", "[특징주] 삼성전자, HBM 수주 기대에 4% 급등", "005930"),
        news_row(day, "090910", "0002", ("24", "02"), "이데일리", "[특징주] SK하이닉스, AI 수요 확대에 4% 상승", "000660"),
    ];

    let t1 = kst(day, 9, 10, 0);
    let t2 = kst(day, 9, 11, 0);
    let t3 = kst(day, 9, 12, 0);
    let t4 = kst(day, 9, 13, 0);

    write_quotes(
        shared,
        day,
        t1.unix(),
        vec![
            snapshot_row("005930", day, 4.2, 2_000),
            snapshot_row("000660", day, 4.2, 2_000),
            snapshot_row("042700", day, 2.0, 1_000),
            snapshot_row("000990", day, 2.0, 1_000),
            snapshot_row("058470", day, 2.0, 1_000),
        ],
    );

    let clock = Clock::frozen(t1);
    let rest = make_rest(transport.clone(), &clock);
    let job = JobName::MoveReasons.job();
    run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    write_quotes(
        shared,
        day,
        t2.unix(),
        vec![
            snapshot_row("005930", day, 4.5, 2_200),
            snapshot_row("000660", day, 0.5, 2_200),
            snapshot_row("042700", day, 2.1, 1_000),
            snapshot_row("000990", day, 2.1, 1_000),
            snapshot_row("058470", day, 2.1, 1_000),
        ],
    );
    clock.jump(60);
    run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    *transport.market_rows.lock().unwrap() = vec![
        news_row(day, "091200", "0003", ("24", "02"), "이데일리", "[특징주] 삼성전자, 실적 가이던스 하향에 4% 급락", "005930"),
    ];
    write_quotes(
        shared,
        day,
        t3.unix(),
        vec![
            snapshot_row("005930", day, -4.2, 3_000),
            snapshot_row("000660", day, 0.5, 2_200),
            snapshot_row("042700", day, -2.0, 1_000),
            snapshot_row("000990", day, -2.0, 1_000),
            snapshot_row("058470", day, -2.0, 1_000),
        ],
    );
    clock.jump(60);
    run_one_tick(job.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    let restarted = JobName::MoveReasons.job();
    clock.jump(60);
    write_quotes(
        shared,
        day,
        t4.unix(),
        vec![
            snapshot_row("005930", day, -4.3, 3_100),
            snapshot_row("000660", day, 0.5, 2_200),
            snapshot_row("042700", day, -2.0, 1_000),
            snapshot_row("000990", day, -2.0, 1_000),
            snapshot_row("058470", day, -2.0, 1_000),
        ],
    );
    run_one_tick(restarted.as_ref(), &rest, shared, day, &clock, &Value::Null).await;

    let events = read_events(&events_path(shared, day)).unwrap();
    assert!(events.iter().any(|e| matches!(
        e,
        MoveReasonEvent::ReasonClosed { at, code, direction: MoveDirection::Up, kind: ReasonKind::News, cause: EndCause::BelowThreshold }
        if *at == t2.unix() && code == "000660"
    )));
    assert!(events.iter().any(|e| matches!(
        e,
        MoveReasonEvent::ReasonClosed { at, code, direction: MoveDirection::Up, kind: ReasonKind::News, cause: EndCause::DirectionChanged }
        if *at == t3.unix() && code == "005930"
    )));
    assert!(events.iter().any(|e| matches!(
        e,
        MoveReasonEvent::ReasonClosed { at, code, direction: MoveDirection::Up, kind: ReasonKind::RecommendedTheme, cause: EndCause::DirectionChanged }
        if *at == t3.unix() && code == "005930"
    )));

    let samsung_down_opens: Vec<i64> = events
        .iter()
        .filter_map(|e| match e {
            MoveReasonEvent::ReasonOpened { at, code, direction: MoveDirection::Down, kind: ReasonKind::News, .. }
                if code == "005930" =>
            {
                Some(*at)
            }
            _ => None,
        })
        .collect();
    assert_eq!(samsung_down_opens, vec![t3.unix()]);

    let replayed = MoveReasonTracker::replay(&events, &MoveReasonConfig::default());
    assert_eq!(replayed.active_span("005930", ReasonKind::News).unwrap().started_at, t3.unix());
    assert_eq!(replayed.active_span("005930", ReasonKind::RecommendedTheme).unwrap().started_at, t3.unix());
}

#[tokio::test]
async fn articles_before_the_previous_trading_days_close_are_not_reasons_and_do_not_block_fresh_ones() {
    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path();
    let holiday_dir = shared.join("calendar");
    std::fs::create_dir_all(&holiday_dir).unwrap();
    std::fs::write(
        holiday_dir.join("holidays-2026.json"),
        r#"{"version":1,"year":2026,"holidays":[{"date":20261123},{"date":20261124}]}"#,
    )
    .unwrap();
    let today = KstDate::new(2026, 11, 25).unwrap();
    let previous_trading_day = KstDate::new(2026, 11, 20).unwrap();
    write_symbols(
        shared,
        today,
        &[common_row("005930", "삼성전자", "0"), common_row("000660", "SK하이닉스", "0"), common_row("035420", "NAVER", "0")],
    );
    write_quotes(
        shared,
        today,
        kst(today, 9, 15, 0).unix(),
        vec![snapshot_row("005930", today, 4.0, 5_000), snapshot_row("000660", today, 5.0, 4_000), snapshot_row("035420", today, 3.0, 3_000)],
    );
    let transport = Arc::new(ScriptedNewsTransport::default());
    *transport.market_rows.lock().unwrap() = vec![
        news_row(previous_trading_day, "152959", "0001", ("24", "02"), "이데일리", "[특징주] 삼성전자, 지난 수주 소식에 3% 상승", "005930"),
        news_row(previous_trading_day, "152959", "0002", ("24", "02"), "이데일리", "[특징주] NAVER, 지난 제휴 소식에 3% 상승", "035420"),
        news_row(previous_trading_day, "153000", "0003", ("99", "01"), "코스피공시", "SK하이닉스(주) 단일판매ㆍ공급계약체결", "000660"),
    ];
    transport.scoped_rows.lock().unwrap().insert(
        "005930".into(),
        vec![news_row(today, "091000", "0004", ("24", "02"), "이데일리", "[특징주] 삼성전자, HBM 수주 기대에 4% 상승", "005930")],
    );

    let clock = Clock::frozen(kst(today, 9, 15, 0));
    let rest = make_rest(transport.clone(), &clock);
    run_one_tick(JobName::MoveReasons.job().as_ref(), &rest, shared, today, &clock, &Value::Null).await;

    let mut opened: Vec<(String, String)> = read_events(&events_path(shared, today))
        .unwrap()
        .into_iter()
        .filter_map(|event| match event {
            MoveReasonEvent::ReasonOpened { code, detail: ReasonDetail::News(news), .. } => Some((code, news.reason)),
            _ => None,
        })
        .collect();
    opened.sort();
    assert_eq!(
        opened,
        vec![("000660".to_owned(), "단일판매ㆍ공급계약체결".to_owned()), ("005930".to_owned(), "HBM 수주 기대".to_owned())]
    );
}

#[tokio::test]
async fn the_surge_summary_explains_its_own_day_and_not_the_next_trading_day() {
    let first_day = KstDate::new(2026, 11, 25).unwrap();
    let next_day = KstDate::new(2026, 11, 26).unwrap();
    let title = "증시요약(6) - 특징 상한가 및 급등종목";
    let article_id = format!("{}:0001:11:01", first_day.yyyymmdd());
    let mut opened_by_day = Vec::new();
    for (day, now) in [(first_day, kst(first_day, 17, 11, 0)), (next_day, kst(next_day, 9, 15, 0))] {
        let dir = tempfile::tempdir().unwrap();
        let shared = dir.path();
        write_symbols(shared, day, &[common_row("005930", "삼성전자", "0")]);
        write_quotes(shared, day, now.unix(), vec![snapshot_row("005930", day, 29.9, 5_000)]);
        let transport = Arc::new(ScriptedNewsTransport::default());
        *transport.market_rows.lock().unwrap() = vec![news_row(first_day, "171000", "0001", ("11", "01"), "인포스탁", title, "005930")];
        transport.articles.lock().unwrap().insert(
            article_id.clone(),
            json!({
                "nwissr": "인포스탁",
                "nwobj": title,
                "nwbdy": "<table><tr><td>삼성전자(005930) (+29.90%)</td><td>1</td><td>반도체 관련주 상승 속 신제품 공개 기대감에 상한가</td></tr></table>"
            }),
        );
        let clock = Clock::frozen(now);
        let rest = make_rest(transport.clone(), &clock);
        run_one_tick(JobName::MoveReasons.job().as_ref(), &rest, shared, day, &clock, &Value::Null).await;
        let opened: Vec<String> = read_events(&events_path(shared, day))
            .unwrap()
            .into_iter()
            .filter_map(|event| match event {
                MoveReasonEvent::ReasonOpened { detail: ReasonDetail::News(news), .. } => Some(news.reason),
                _ => None,
            })
            .collect();
        opened_by_day.push(opened);
    }
    assert_eq!(opened_by_day, vec![vec!["신제품 공개 기대감".to_owned()], Vec::new()]);
}
