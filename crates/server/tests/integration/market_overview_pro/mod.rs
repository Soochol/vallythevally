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


mod core;
mod edges;
mod sector_rrg;
