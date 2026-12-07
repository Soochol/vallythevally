use crate::support;

use std::collections::{BTreeMap, HashMap};
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use axum::{Extension, Router, body::Body, http::Request};
use domain::{Feed, IndexCode, KstDate, KstTime, Ohlcv, Price, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay, Volume};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::api::{
    BalanceSort, ExcludeKind, Excludes, Market, NetDirection, Percent, Ranking, RankingFigures, RankingInvestor, RankingMarket, Shares, SymbolCode,
    TradeUnit, Venue, Won,
};
use server::app::{ApplicationInputs, application};
use server::clock::Clock;
use server::config::Secret;
use server::financials::model::{Collection, Company, Security};
use server::financials::store::{MarketDisclosure, Store as FinancialStore};
use server::history::{DailyBar as HistoryDailyBar, DataKind as HistoryDataKind, FillBound as HistoryFillBound, HistoryWriter};
use server::http::{AppState, PublicRoute, router};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::{Access, KiwoomRest};
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::wire::{MillionWon, ScreenerListing};
use server::kiwoom_themes::{StoredCatalog, StoredTheme};
use server::market_overview::disclosures::{build_disclosure_radar, classify_report};
use server::market_overview::pro::{ProInputs, derive_pro_card};
use server::market_overview::rrg::{classify_quadrant, rrg_trajectory_of};
use server::market_overview::sector_rrg::{SectorDailyCloses, build_sector_rrg_series};
use server::market_overview::sector_taxonomy::tracked_sector_codes;
use server::market_overview::session_dna::{active_window_at, build_session_dna};
use server::market_overview::{
    MarketOverviewBreadth, MarketOverviewContext, MarketOverviewDisclosureCategory, MarketOverviewIndex, MarketOverviewIndexCard,
    MarketOverviewPart, MarketOverviewPhase, MarketOverviewRrgQuadrant, MarketOverviewScope, MarketOverviewSector, MarketOverviewSectorsCard,
    MarketOverviewSessionWindowId, Sample, SampleValue,
};
use server::market_overview::derived::StockCatalog;
use server::market_source::rankings::condition_key;
use server::screener::store::{DayBar, ListedMeta, Write};
use server::shared_data::{
    Broker, CardValue, ConditionEntry, ConditionState, DataKind, Header, IndexRow, Loaded, MadeCard, OverviewBody, RankingsPartBody, ReceivedRanking,
    SAMPLES_FOLDER, SharedRankingRow, SnapshotBody, SnapshotRow, SourceKey, ThemeEntry, ThemesBody, part_path, write_snapshot, write_snapshot_at,
};
use server::symbols::{Directory, SymbolDirectory};
use support::ScriptedTransport;
use tower::ServiceExt;

const AS_OF: i64 = 1_794_186_000;

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn at(d: KstDate, h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(d, TimeOfDay::hms(h, m, s).unwrap())
}

fn price_won(won: u64) -> Price {
    Price::from_centi(won * 100).unwrap()
}

fn trading_days_ending(last: KstDate, count: usize) -> Vec<KstDate> {
    let mut days = Vec::with_capacity(count);
    let mut cursor = last;
    while days.len() < count {
        if !matches!(cursor.weekday(), domain::Weekday::Sat | domain::Weekday::Sun) {
            days.push(cursor);
        }
        cursor = KstDate::from_days_since_epoch(cursor.days_since_epoch() - 1);
    }
    days.reverse();
    days
}

fn snap_row(code: &str, day_str: &str, current_won: u64, base_won: u64, traded_million_won: u64) -> SnapshotRow {
    SnapshotRow {
        code: code.to_owned(),
        day: day_str.to_owned(),
        current_won,
        base_won,
        open_won: base_won,
        high_won: current_won.max(base_won),
        low_won: current_won.min(base_won),
        volume: 10_000,
        traded_million_won,
        traded_at: Some(AS_OF),
    }
}

fn write_snap(dir: &Path, kind: DataKind, obs_day: KstDate, as_of: i64, stocks: Vec<SnapshotRow>, indices: Vec<IndexRow>) {
    let requested = stocks.len() as u32;
    let header = Header::new(kind, obs_day, as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot(dir, header, SnapshotBody { closing: false, requested, missing: 0, stocks, indices }).unwrap();
}

fn write_themes(dir: &Path, obs_day: KstDate, as_of: i64, themes: Vec<ThemeEntry>) {
    let header = Header::new(DataKind::KiwoomThemes, obs_day, as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot(dir, header, ThemesBody { themes }).unwrap();
}

fn write_overview_sectors(dir: &Path, obs_day: KstDate, as_of: i64, kospi: Vec<MarketOverviewSector>, kosdaq: Vec<MarketOverviewSector>) {
    let make_card = |market: Market, sectors: Vec<MarketOverviewSector>| MadeCard {
        market,
        key_name: "rest-01".into(),
        made_at: as_of,
        card: CardValue::Sectors {
            value: MarketOverviewSectorsCard {
                context: MarketOverviewContext {
                    market,
                    phase: MarketOverviewPhase::Regular,
                    received_at: Some(server::api::UnixSeconds(as_of)),
                    source: server::api::Broker::Kiwoom,
                },
                sectors: MarketOverviewPart::Ok { value: sectors },
                flows: MarketOverviewPart::Ok { value: vec![] },
            },
        },
    };
    let body = OverviewBody::from_cards([make_card(Market::Kospi, kospi), make_card(Market::Kosdaq, kosdaq)]);
    let header = Header::new(DataKind::MarketOverview, obs_day, as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    write_snapshot(dir, header, body).unwrap();
}

async fn write_sector_history_db(shared_dir: &Path, seal_day: KstDate, series: &[(&str, Vec<(KstDate, f64)>)]) {
    let db_path = shared_dir.join("history").join("history.db");
    let writer = HistoryWriter::open(&db_path).await.unwrap();
    for (raw_code, points) in series {
        if points.is_empty() {
            continue;
        }
        let code = IndexCode::parse(raw_code).unwrap();
        let bars: Vec<HistoryDailyBar> = points
            .iter()
            .map(|&(bar_day, level)| {
                let centi = (level * 100.0).round().max(1.0) as u64;
                let p = Price::from_centi(centi).unwrap();
                HistoryDailyBar {
                    day: bar_day,
                    ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(),
                    traded_won: None,
                }
            })
            .collect();
        let oldest = bars.first().unwrap().day;
        writer
            .put_daily_bars_and_extend(
                Feed::Index(code),
                &bars,
                HistoryFillBound { filled_from: oldest, earliest: None },
            )
            .await
            .unwrap();
    }
    writer.advance_seal(HistoryDataKind::Daily, seal_day).await.unwrap();
}

fn linear_index_points(days: &[KstDate], start: f64, step: f64) -> Vec<(KstDate, f64)> {
    days.iter().enumerate().map(|(i, &d)| (d, start + step * (i as f64))).collect()
}

fn write_samples_file(dir: &Path, obs_day: KstDate, samples: &[Sample]) {
    let folder = dir.join(SAMPLES_FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    let mut text = String::new();
    for sample in samples {
        text.push_str(&serde_json::to_string(sample).unwrap());
        text.push('\n');
    }
    std::fs::write(folder.join(format!("{}.jsonl", obs_day.yyyymmdd())), text).unwrap();
}

fn write_rankings_part(dir: &Path, obs_day: KstDate, as_of: i64, entries: Vec<ConditionEntry>) {
    let header = Header::new(DataKind::Rankings, obs_day, as_of, as_of, vec![SourceKey { key_name: "rest-01".into(), broker: Broker::Kiwoom }]);
    let path = part_path(dir, &obs_day.yyyymmdd(), "rest-01");
    write_snapshot_at(path, header, RankingsPartBody { period_secs: 10, pages: 1, conditions: entries }).unwrap();
}

fn ranking_entry(ranking: &Ranking, as_of: i64, rows: Vec<SharedRankingRow>) -> ConditionEntry {
    ConditionEntry {
        key: condition_key(ranking),
        state: ConditionState::Ready,
        last: Some(ReceivedRanking {
            rows,
            pages: 1,
            end: true,
            limited: false,
            received_at: as_of,
            broker: Broker::Kiwoom,
            page_rows: vec![],
        }),
    }
}

fn market_disclosure(
    stock_code: &str,
    corp_name: &str,
    report_nm: &str,
    rcept_no: &str,
    rcept_dt: &str,
    pblntf_ty: &str,
    rm: &str,
) -> MarketDisclosure {
    MarketDisclosure {
        rcept_no: rcept_no.into(),
        rcept_dt: rcept_dt.into(),
        corp_code: format!("00{stock_code}"),
        stock_code: stock_code.into(),
        corp_name: corp_name.into(),
        report_nm: report_nm.into(),
        pblntf_ty: pblntf_ty.into(),
        flr_nm: corp_name.into(),
        rm: rm.into(),
        fetched_at: AS_OF,
    }
}

fn disclosure_map(report_nm: &str, rcept_no: &str, rcept_dt: &str, flr_nm: &str, rm: &str) -> BTreeMap<String, String> {
    BTreeMap::from([
        ("report_nm".into(), report_nm.into()),
        ("rcept_no".into(), rcept_no.into()),
        ("rcept_dt".into(), rcept_dt.into()),
        ("flr_nm".into(), flr_nm.into()),
        ("rm".into(), rm.into()),
    ])
}

fn listing(code: &str, name: &str, market: Market, shares: u64, excludable_as: Vec<ExcludeKind>) -> ScreenerListing {
    ScreenerListing {
        code: StockCode::parse(code).unwrap(),
        name: name.to_owned(),
        listed_on: Some(day(2020, 1, 2)),
        excludable_as,
        market,
        listed_shares: NonZeroU64::new(shares),
    }
}

fn bar_series(code: &str, days: &[KstDate], closes_won: &[u64]) -> Write {
    let bars = days
        .iter()
        .zip(closes_won)
        .map(|(&bar_day, &won)| {
            let price = price_won(won);
            DayBar { day: bar_day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded: MillionWon(10) }
        })
        .collect();
    Write::Replace { code: StockCode::parse(code).unwrap(), bars }
}

struct Harness {
    fake: ScriptedTransport,
    state: Arc<AppState>,
    app: Router,
    operator: Router,
    shared: PathBuf,
    financial_db: PathBuf,
    _tmp: tempfile::TempDir,
}

impl Harness {
    async fn start(clock_at: KstTime, listed: Vec<ScreenerListing>, bars: Vec<Write>) -> Harness {
        let fake = ScriptedTransport::new();
        let clock = Clock::fake(clock_at);
        let auth = KiwoomAuth::new(Secret::new("FAKE_KEY".into()), Secret::new("FAKE_SECRET".into()), None);
        let rest = KiwoomRest::new(fake.transport(), auth, clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let symbol_infos: Vec<SymbolInfo> = listed
            .iter()
            .map(|item| SymbolInfo {
                symbol: Symbol::Stock(item.code),
                name: item.name.clone(),
                kind: if item.excludable_as.contains(&ExcludeKind::Etf) {
                    SymbolKind::Etf
                } else if item.excludable_as.contains(&ExcludeKind::Etn) {
                    SymbolKind::Etn
                } else {
                    SymbolKind::Common
                },
                market: match item.market {
                    Market::Kospi => domain::Market::Kospi,
                    Market::Kosdaq => domain::Market::Kosdaq,
                },
                nxt_enabled: true,
            })
            .collect();
        symbols.replace(Directory::build(symbol_infos).with_screener_listing(listed.clone()));
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::support::template_db::open_app_db(&tmp.path().join("db.sqlite")).await;
        let (stream, _desired) = KiwoomStream::detached();
        let (_events, events) = tokio::sync::mpsc::channel(1);
        let store = crate::support::template_db::open_screener_store(&tmp.path().join("screener.duckdb"));
        if !listed.is_empty() {
            store.replace_listing(&listed).unwrap();
        }
        if !bars.is_empty() {
            store.write(&bars).unwrap();
        }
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
        let shared = tmp.path().join("shared");
        state.shared_data.enable(shared.clone());
        let financial_db = tmp.path().join("financials.sqlite");
        let operator = router(state.clone());
        let app = server::market_overview::routes().layer(Extension(PublicRoute)).with_state(state.clone());
        Harness { fake, state, app, operator, shared, financial_db, _tmp: tmp }
    }

    async fn poll(&self) {
        self.state.shared_data.poll_once(&self.shared).await;
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        let response = self.app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        (status, body)
    }

    async fn get_operator(&self, path: &str) -> (u16, Value) {
        let response = self.operator.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        (status, body)
    }

    fn broker_calls(&self) -> usize {
        self.fake.calls().len()
    }
}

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
        fut(15, 45, 42_000),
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
    assert!((close_f.foreign_delta_eok - 270.0).abs() < 1e-9, "15:45까지 마감 구간에 포함한다");
    assert_eq!((close_f.sample_count, close_f.traded), (2, true));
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

#[test]
fn sector_rrg_44_series_computes_under_one_millisecond() {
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
    let closes = SectorDailyCloses { by_code };
    let warm = build_sector_rrg_series(MarketOverviewScope::All, &closes, None);
    assert_eq!(warm.len(), 44);
    assert!(warm.iter().all(|s| s.points.len() == 5));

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
