use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use domain::{Price, TimeOfDay, Volume};
use http_body_util::BodyExt;
use tokio::sync::mpsc;
use tower::ServiceExt;

use crate::bars::BarService;
use crate::clock::{Clock, kst};
use crate::collected_host::{CollectedHost, CollectedServices, SourceBudget};
use crate::http::{SharedFailure, SourceReads};
use crate::kiwoom::auth::KiwoomAuth;
use crate::kiwoom::rest::KiwoomRest;
use crate::kiwoom::rest::testing::FakeTransport;
use crate::kiwoom::stream::KiwoomStream;
use crate::kiwoom::transport::TransportError;
use crate::market::expected_history::{BoardOutcome, BoardPoint, BoardViMeta};
use crate::market::hub::MarketHub;
use crate::market_source::OverviewSource;
use crate::market_source::route::Picked;
use crate::market_source::stream::{Exchange, ExpectedQuote, RealTick, StreamEvent};
use crate::market_source::vi::ViDirection;
use crate::screener::Screener;
use crate::shared_data::{CollectorPaths, FlowDescription, FlowRow, FlowWriter, SharedData, flow_path};
use crate::shared_reads::CollectedReads;
use crate::symbols::{Directory, SymbolDirectory};

use super::*;

const SAMSUNG: &str = "005930";

fn day() -> KstDate {
    KstDate::new(2026, 11, 24).unwrap()
}

fn code(text: &str) -> StockCode {
    StockCode::parse(text).unwrap()
}

fn tod(h: u32, m: u32, s: u32) -> TimeOfDay {
    TimeOfDay::hms(h, m, s).unwrap()
}

fn at(h: u32, m: u32, s: u32) -> KstTime {
    kst(day(), h, m, s)
}

fn price(won_val: u64) -> Price {
    Price::from_centi(won_val * 100).unwrap()
}

fn col_expected(h: u32, m: u32, s: u32, price_won: u64, expected_qty: u64) -> CollectedExpectedTrade {
    CollectedExpectedTrade {
        recv_ms: at(h, m, s).unix() * 1000,
        hhmmss: tod(h, m, s),
        price_won,
        change_won: Some(1_000),
        change_pct: Some(1.5),
        expected_qty,
        delta_qty: 10,
        change_sign: Some(2),
    }
}

fn col_tick(h: u32, m: u32, s: u32, price_won: u64, qty: i64, exchange: Exchange) -> CollectedTradeTick {
    CollectedTradeTick {
        recv_ms: at(h, m, s).unix() * 1000,
        hhmmss: tod(h, m, s),
        price_won,
        signed_qty: qty,
        side: None,
        instant_value_thousand_won: None,
        exchange: Some(exchange),
    }
}

fn col_vi(market: ViMarket, kind: ViKind, triggered: TimeOfDay, released: Option<TimeOfDay>, trigger_price_won: u64) -> CollectedViEvent {
    CollectedViEvent {
        recv_ms: KstTime::from_kst_civil(day(), released.unwrap_or(triggered)).unix() * 1000,
        market,
        kind,
        direction: ViDirection::Up,
        trigger_price_won: Some(trigger_price_won),
        triggered,
        released,
        action: None,
        static_base_won: Some(70_000),
        dynamic_base_won: None,
        static_deviation_pct: None,
        dynamic_deviation_pct: None,
        trigger_change_pct: None,
        trigger_count: None,
    }
}

#[test]
fn merges_collector_backfill_with_live_overlay_where_live_wins_on_same_second() {
    let collected_expected = vec![
        col_expected(8, 30, 5, 70_100, 100),
        col_expected(8, 30, 5, 70_150, 120),
        col_expected(8, 50, 0, 70_500, 300),
        col_expected(8, 55, 0, 70_800, 400),
    ];
    let collected_ticks = vec![
        col_tick(9, 0, 0, 71_000, 500, Exchange::Nxt),
        col_tick(9, 0, 1, 70_900, 1_500, Exchange::Krx),
    ];
    let live_sessions = vec![BoardSession {
        key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Opening },
        vi: None,
        started_at: at(8, 30, 0),
        ended_at: Some(at(9, 0, 0)),
        ended_by_expiry: false,
        active: false,
        outcome: None,
        points: vec![
            BoardPoint { t: at(8, 55, 0), price: price(70_850), qty: Volume(450) },
            BoardPoint { t: at(8, 59, 50), price: price(70_900), qty: Volume(900) },
        ],
    }];

    let result = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Krx,
        day: day(),
        nxt_enabled: Some(true),
        now: at(9, 5, 0),
        collected_expected: &collected_expected,
        collected_vi: &[],
        collected_ticks: &collected_ticks,
        live_sessions: &live_sessions,
    });
    assert_eq!(result.sessions.len(), 1);
    let session = &result.sessions[0];
    assert_eq!(session.kind, ExpectedSessionKind::Opening);
    assert_eq!(session.market, api::ViMarket::Krx);
    assert_eq!(session.started_at, UnixSeconds(at(8, 30, 0).unix()));
    assert_eq!(session.ended_at, Some(UnixSeconds(at(9, 0, 0).unix())));
    assert_eq!(
        session.points,
        vec![
            ExpectedPoint { t: UnixSeconds(at(8, 30, 5).unix()), price: 70_150.0, qty: 120 },
            ExpectedPoint { t: UnixSeconds(at(8, 50, 0).unix()), price: 70_500.0, qty: 300 },
            ExpectedPoint { t: UnixSeconds(at(8, 55, 0).unix()), price: 70_850.0, qty: 450 },
            ExpectedPoint { t: UnixSeconds(at(8, 59, 50).unix()), price: 70_900.0, qty: 900 },
        ]
    );
    assert_eq!(
        session.outcome,
        Some(ExpectedSessionOutcome { price: 70_900.0, qty: 1_500, t: UnixSeconds(at(9, 0, 1).unix()) })
    );
}

#[test]
fn collector_vi_events_bucket_expected_points_and_preserve_multiple_vi_sessions() {
    let collected_vi = vec![
        col_vi(ViMarket::Krx, ViKind::Static, tod(9, 30, 0), None, 77_000),
        col_vi(ViMarket::Krx, ViKind::Static, tod(9, 30, 0), Some(tod(9, 32, 14)), 77_000),
        col_vi(ViMarket::Krx, ViKind::Dynamic, tod(10, 15, 0), None, 80_000),
    ];
    let collected_expected = vec![
        col_expected(9, 30, 5, 77_200, 200),
        col_expected(9, 31, 0, 77_500, 350),
        col_expected(9, 40, 0, 78_000, 100),
        col_expected(10, 15, 10, 80_200, 500),
    ];
    let collected_ticks = vec![col_tick(9, 32, 15, 77_600, 800, Exchange::Krx)];
    let live_sessions = vec![BoardSession {
        key: ExpectedSessionKey::Vi { code: code(SAMSUNG), market: ViMarket::Krx, triggered_at: at(10, 15, 0) },
        vi: Some(BoardViMeta { direction: Some(ViDirection::Up), trigger_price: Some(price(80_000)), base: Some(price(77_600)) }),
        started_at: at(10, 15, 0),
        ended_at: None,
        ended_by_expiry: false,
        active: true,
        outcome: None,
        points: vec![BoardPoint { t: at(10, 15, 20), price: price(80_500), qty: Volume(650) }],
    }];

    let result = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Combined,
        day: day(),
        nxt_enabled: Some(true),
        now: at(10, 16, 0),
        collected_expected: &collected_expected,
        collected_vi: &collected_vi,
        collected_ticks: &collected_ticks,
        live_sessions: &live_sessions,
    });
    assert_eq!(result.sessions.len(), 2);

    let first = &result.sessions[0];
    assert_eq!(first.kind, ExpectedSessionKind::Vi);
    assert_eq!(first.vi.and_then(|v| v.static_or_dynamic), Some(ExpectedViKind::Static));
    assert_eq!(first.points.len(), 2);
    assert_eq!(first.outcome, Some(ExpectedSessionOutcome { price: 77_600.0, qty: 800, t: UnixSeconds(at(9, 32, 15).unix()) }));

    let second = &result.sessions[1];
    assert_eq!(second.kind, ExpectedSessionKind::Vi);
    assert_eq!(second.vi.and_then(|v| v.static_or_dynamic), Some(ExpectedViKind::Dynamic));
    assert_eq!(second.ended_at, None);
    assert_eq!(
        second.points,
        vec![
            ExpectedPoint { t: UnixSeconds(at(10, 15, 10).unix()), price: 80_200.0, qty: 500 },
            ExpectedPoint { t: UnixSeconds(at(10, 15, 20).unix()), price: 80_500.0, qty: 650 },
        ]
    );
}

#[test]
fn earliest_valid_outcome_wins_and_confirmed_1h_release_beats_live_expiry() {
    let collected_vi = vec![col_vi(ViMarket::Krx, ViKind::Static, tod(9, 30, 0), Some(tod(9, 32, 14)), 77_000)];
    let collected_ticks = vec![col_tick(9, 32, 15, 77_400, 600, Exchange::Krx)];
    let live_sessions = vec![BoardSession {
        key: ExpectedSessionKey::Vi { code: code(SAMSUNG), market: ViMarket::Krx, triggered_at: at(9, 30, 0) },
        vi: Some(BoardViMeta { direction: Some(ViDirection::Up), trigger_price: Some(price(77_000)), base: None }),
        started_at: at(9, 30, 0),
        ended_at: Some(at(9, 35, 0)),
        ended_by_expiry: true,
        active: false,
        outcome: Some(BoardOutcome { t: at(9, 35, 2), price: price(78_200), qty: Volume(300) }),
        points: vec![],
    }];

    let merged = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Krx,
        day: day(),
        nxt_enabled: Some(true),
        now: at(9, 40, 0),
        collected_expected: &[],
        collected_vi: &collected_vi,
        collected_ticks: &collected_ticks,
        live_sessions: &live_sessions,
    });
    assert_eq!(merged.sessions.len(), 1);
    assert_eq!(merged.sessions[0].ended_at, Some(UnixSeconds(at(9, 32, 14).unix())));
    assert_eq!(
        merged.sessions[0].outcome,
        Some(ExpectedSessionOutcome { price: 77_400.0, qty: 600, t: UnixSeconds(at(9, 32, 15).unix()) })
    );
}

#[test]
fn nxt_vi_during_krx_call_auction_does_not_steal_krx_call_auction_points() {
    let collected_vi = vec![col_vi(ViMarket::Nxt, ViKind::Static, tod(15, 21, 0), Some(tod(15, 23, 30)), 71_500)];
    let collected_expected = vec![
        col_expected(15, 21, 30, 71_400, 500),
        col_expected(15, 25, 0, 71_600, 900),
    ];

    let combined = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Combined,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 26, 0),
        collected_expected: &collected_expected,
        collected_vi: &collected_vi,
        collected_ticks: &[],
        live_sessions: &[],
    });
    let closing = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("KRX 장후 동시호가 존재");
    assert_eq!(closing.points.len(), 2);
    let nxt_vi = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Vi).expect("NXT VI 존재");
    assert_eq!(nxt_vi.points.len(), 1);
}

#[test]
fn unreleased_vi_is_clamped_before_next_same_market_vi_and_reversed_release_is_ignored() {
    let collected_vi = vec![
        col_vi(ViMarket::Krx, ViKind::Static, tod(9, 30, 0), None, 77_000),
        col_vi(ViMarket::Krx, ViKind::Dynamic, tod(9, 33, 0), Some(tod(9, 35, 10)), 79_000),
        col_vi(ViMarket::Krx, ViKind::Static, tod(10, 10, 0), Some(tod(10, 5, 0)), 81_000),
    ];
    let collected_expected = vec![
        col_expected(9, 31, 0, 77_200, 200),
        col_expected(9, 33, 10, 79_300, 400),
    ];
    let collected_ticks = vec![
        col_tick(9, 35, 11, 79_500, 700, Exchange::Krx),
        col_tick(10, 6, 0, 79_900, 100, Exchange::Krx),
    ];

    let merged = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Krx,
        day: day(),
        nxt_enabled: Some(true),
        now: at(10, 20, 0),
        collected_expected: &collected_expected,
        collected_vi: &collected_vi,
        collected_ticks: &collected_ticks,
        live_sessions: &[],
    });
    assert_eq!(merged.sessions.len(), 3);
    assert_eq!(merged.sessions[0].ended_at, Some(UnixSeconds(at(9, 33, 0).unix())));
    assert_eq!(merged.sessions[0].points.len(), 1);
    assert_eq!(merged.sessions[0].outcome, None);
    assert_eq!(merged.sessions[1].points.len(), 1);
    assert_eq!(merged.sessions[1].outcome.map(|o| o.price), Some(79_500.0));
    assert_eq!(merged.sessions[2].ended_at, Some(UnixSeconds(at(10, 15, 0).unix())));
    assert_eq!(merged.sessions[2].outcome, None);
}

#[test]
fn nxt_after_blocks_non_nxt_even_on_nxt_venue_and_allows_when_directory_unloaded() {
    let collected_expected = vec![
        col_expected(15, 25, 0, 71_000, 1_000),
        col_expected(15, 35, 0, 71_300, 400),
    ];
    let live_sessions = vec![BoardSession {
        key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
        vi: None,
        started_at: at(15, 20, 0),
        ended_at: Some(at(15, 30, 0)),
        ended_by_expiry: false,
        active: false,
        outcome: Some(BoardOutcome { t: at(15, 30, 1), price: price(71_100), qty: Volume(2_000) }),
        points: vec![],
    }];
    let collected_ticks = vec![col_tick(15, 30, 2, 71_050, 900, Exchange::Krx)];

    let nxt_disabled = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Nxt,
        day: day(),
        nxt_enabled: Some(false),
        now: at(15, 36, 0),
        collected_expected: &collected_expected,
        collected_vi: &[],
        collected_ticks: &collected_ticks,
        live_sessions: &live_sessions,
    });
    assert!(nxt_disabled.sessions.is_empty());

    let unknown_dir = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Combined,
        day: day(),
        nxt_enabled: None,
        now: at(15, 36, 0),
        collected_expected: &collected_expected,
        collected_vi: &[],
        collected_ticks: &collected_ticks,
        live_sessions: &live_sessions,
    });
    assert_eq!(unknown_dir.sessions.len(), 2);
    assert_eq!(unknown_dir.sessions[0].outcome.map(|o| o.price), Some(71_100.0));
    assert_eq!(unknown_dir.sessions[1].kind, ExpectedSessionKind::NxtAfter);
    assert_eq!(unknown_dir.sessions[1].market, api::ViMarket::Nxt);
}

#[test]
fn closing_backfill_sets_ended_at_to_first_krx_tick_or_1533_cap() {
    let collected_expected = vec![col_expected(15, 25, 0, 71_000, 1_000)];
    let with_fill = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Krx,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &collected_expected,
        collected_vi: &[],
        collected_ticks: &[col_tick(15, 30, 20, 71_150, 900, Exchange::Krx)],
        live_sessions: &[],
    });
    assert_eq!(with_fill.sessions.len(), 1);
    assert_eq!(with_fill.sessions[0].ended_at, Some(UnixSeconds(at(15, 30, 20).unix())));
    assert_eq!(
        with_fill.sessions[0].outcome,
        Some(ExpectedSessionOutcome { price: 71_150.0, qty: 900, t: UnixSeconds(at(15, 30, 20).unix()) })
    );

    let without_fill = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Krx,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &collected_expected,
        collected_vi: &[],
        collected_ticks: &[col_tick(16, 0, 0, 71_500, 100, Exchange::Krx)],
        live_sessions: &[],
    });
    assert_eq!(without_fill.sessions.len(), 1);
    assert_eq!(without_fill.sessions[0].ended_at, Some(UnixSeconds(at(15, 33, 0).unix())));
    assert_eq!(without_fill.sessions[0].outcome, None);

    let mid_tail = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Krx,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 31, 0),
        collected_expected: &collected_expected,
        collected_vi: &[],
        collected_ticks: &[col_tick(15, 30, 20, 71_150, 900, Exchange::Krx)],
        live_sessions: &[],
    });
    assert_eq!(mid_tail.sessions.len(), 1);
    assert_eq!(mid_tail.sessions[0].ended_at, Some(UnixSeconds(at(15, 30, 20).unix())));
}

#[test]
fn active_sessions_skip_tick_outcome_lookup() {
    let collected_expected = vec![col_expected(8, 35, 0, 70_400, 500)];
    let ctx = DayContext {
        code: code(SAMSUNG),
        venue: Venue::Krx,
        day: day(),
        nxt_enabled: Some(true),
        now: at(8, 40, 0),
    };
    let prepared = prepare_sessions(ctx, &collected_expected, &[], &[], None);
    assert!(!sessions_need_tick_outcomes(&prepared, day(), at(8, 40, 0)));
}

#[test]
fn query_parsers_validate_venue_and_day() {
    assert_eq!(parse_venue(None).unwrap(), Venue::Combined);
    assert_eq!(parse_venue(Some("krx")).unwrap(), Venue::Krx);
    assert_eq!(parse_venue(Some("nxt")).unwrap(), Venue::Nxt);
    assert!(parse_venue(Some("invalid")).is_err());

    assert_eq!(parse_day(None, day()).unwrap(), day());
    assert_eq!(parse_day(Some("today"), day()).unwrap(), day());
    assert_eq!(parse_day(Some("2026-11-23"), day()).unwrap(), KstDate::new(2026, 11, 23).unwrap());
    assert_eq!(parse_day(Some("20261123"), day()).unwrap(), KstDate::new(2026, 11, 23).unwrap());
    assert!(parse_day(Some("bad-date"), day()).is_err());
}

fn shared_reads_app(shared_dir: PathBuf, now: KstTime) -> Router {
    let shared = SharedData::new();
    shared.enable(shared_dir.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    let clock = Clock::fake(now);
    let paths = CollectorPaths::new(None, Some(shared_dir));
    let reads = Arc::new(CollectedReads::new(paths, None, shared, symbols, None, clock));
    reads.routes().with_state(reads)
}

fn write_flow(shared_dir: &Path, tr: &str, fids: &[u32], rows: &[FlowRow]) {
    let date_str = format_yyyymmdd(day());
    let path = flow_path(shared_dir, &date_str, tr, SAMSUNG, "k1");
    let desc = FlowDescription::new(tr, SAMSUNG, &date_str, "k1", fids);
    let mut writer = FlowWriter::open(&path, desc).unwrap();
    writer.append(rows).unwrap();
}

async fn get_expected_history(app: Router, uri: &str) -> ExpectedHistoryDay {
    let response = app
        .oneshot(Request::get(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn shared_reads_route_backfills_symbol_flow_0h_and_validates_query() {
    let temp = tempfile::tempdir().unwrap();
    let shared_dir = temp.path().to_path_buf();
    write_flow(
        &shared_dir,
        "0H",
        &[20, 10, 13],
        &[
            FlowRow {
                recv_ms: at(8, 30, 5).unix() * 1000,
                values: vec![Some("083005".into()), Some("+70100".into()), Some("120".into())],
            },
            FlowRow {
                recv_ms: at(8, 55, 0).unix() * 1000,
                values: vec![Some("085500".into()), Some("+70800".into()), Some("540".into())],
            },
        ],
    );

    let app = shared_reads_app(shared_dir, at(8, 56, 0));

    let body = get_expected_history(app.clone(), "/api/symbols/005930/expected-history?venue=krx&day=today").await;
    assert_eq!(body.symbol, SymbolCode(SAMSUNG.into()));
    assert_eq!(body.sessions.len(), 1);
    assert_eq!(body.sessions[0].kind, ExpectedSessionKind::Opening);
    assert_eq!(body.sessions[0].points.len(), 2);
    assert_eq!(body.sessions[0].points[0].price, 70_100.0);
    assert_eq!(body.sessions[0].points[1].qty, 540);

    let bad = app
        .oneshot(Request::get("/api/symbols/005930/expected-history?venue=bogus").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
}

#[test]
fn closing_tail_backfill_splits_on_first_krx_fill_and_caps_at_1533() {
    let split_expected = vec![
        col_expected(15, 30, 10, 71_100, 100),
        col_expected(15, 30, 20, 71_150, 150),
        col_expected(15, 30, 30, 71_200, 200),
    ];
    let split_ticks = vec![
        col_tick(15, 30, 5, 71_050, 300, Exchange::Nxt),
        col_tick(15, 30, 20, 71_150, 900, Exchange::Krx),
    ];
    let combined = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Combined,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &split_expected,
        collected_vi: &[],
        collected_ticks: &split_ticks,
        live_sessions: &[],
    });
    let closing = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("Closing session");
    let nxt_after = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("NxtAfter session");
    assert_eq!(closing.points, vec![ExpectedPoint { t: UnixSeconds(at(15, 30, 10).unix()), price: 71_100.0, qty: 100 }]);
    assert_eq!(closing.ended_at, Some(UnixSeconds(at(15, 30, 20).unix())));
    assert_eq!(
        closing.outcome,
        Some(ExpectedSessionOutcome { price: 71_150.0, qty: 900, t: UnixSeconds(at(15, 30, 20).unix()) })
    );
    assert_eq!(
        nxt_after.points,
        vec![
            ExpectedPoint { t: UnixSeconds(at(15, 30, 20).unix()), price: 71_150.0, qty: 150 },
            ExpectedPoint { t: UnixSeconds(at(15, 30, 30).unix()), price: 71_200.0, qty: 200 },
        ]
    );

    let nxt_only = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Nxt,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &split_expected,
        collected_vi: &[],
        collected_ticks: &split_ticks,
        live_sessions: &[],
    });
    assert_eq!(nxt_only.sessions.len(), 1);
    assert_eq!(nxt_only.sessions[0].kind, ExpectedSessionKind::NxtAfter);
    assert_eq!(nxt_only.sessions[0].points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 20).unix()), UnixSeconds(at(15, 30, 30).unix())]);

    let krx_only = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Krx,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &split_expected,
        collected_vi: &[],
        collected_ticks: &split_ticks,
        live_sessions: &[],
    });
    assert_eq!(krx_only.sessions.len(), 1);
    assert_eq!(krx_only.sessions[0].kind, ExpectedSessionKind::Closing);
    assert_eq!(krx_only.sessions[0].points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 10).unix())]);

    let capped = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Combined,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &[
            col_expected(15, 30, 10, 71_100, 100),
            col_expected(15, 32, 59, 71_250, 180),
            col_expected(15, 33, 0, 71_300, 220),
        ],
        collected_vi: &[],
        collected_ticks: &[
            col_tick(15, 31, 0, 71_200, 100, Exchange::Nxt),
            col_tick(15, 35, 0, 71_400, 50, Exchange::Krx),
        ],
        live_sessions: &[],
    });
    let cap_closing = capped.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("Closing session at cap");
    let cap_nxt = capped.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("NxtAfter session at cap");
    assert_eq!(cap_closing.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 10).unix()), UnixSeconds(at(15, 32, 59).unix())]);
    assert_eq!(cap_closing.ended_at, Some(UnixSeconds(at(15, 33, 0).unix())));
    assert_eq!(cap_closing.outcome, None);
    assert_eq!(cap_nxt.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 33, 0).unix())]);

    let mid_tail = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Combined,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 31, 0),
        collected_expected: &[col_expected(15, 30, 10, 71_100, 100)],
        collected_vi: &[],
        collected_ticks: &[],
        live_sessions: &[],
    });
    assert_eq!(mid_tail.sessions.len(), 1);
    assert_eq!(mid_tail.sessions[0].kind, ExpectedSessionKind::Closing);
    assert_eq!(mid_tail.sessions[0].ended_at, None);
    assert_eq!(mid_tail.sessions[0].outcome, None);

    let live_fill_only = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Combined,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &[
            col_expected(15, 30, 10, 71_100, 100),
            col_expected(15, 30, 30, 71_200, 200),
        ],
        collected_vi: &[],
        collected_ticks: &[],
        live_sessions: &[BoardSession {
            key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
            vi: None,
            started_at: at(15, 20, 0),
            ended_at: Some(at(15, 30, 20)),
            ended_by_expiry: false,
            active: false,
            outcome: Some(BoardOutcome { t: at(15, 30, 20), price: price(71_150), qty: Volume(900) }),
            points: vec![],
        }],
    });
    let live_closing = live_fill_only.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("live Closing");
    let live_nxt = live_fill_only.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("live NxtAfter");
    assert_eq!(live_closing.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 10).unix())]);
    assert_eq!(live_nxt.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);

    let earlier_collected = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Combined,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &[
            col_expected(15, 30, 5, 71_050, 80),
            col_expected(15, 30, 15, 71_120, 120),
        ],
        collected_vi: &[],
        collected_ticks: &[col_tick(15, 30, 10, 71_100, 700, Exchange::Krx)],
        live_sessions: &[BoardSession {
            key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
            vi: None,
            started_at: at(15, 20, 0),
            ended_at: Some(at(15, 30, 20)),
            ended_by_expiry: false,
            active: false,
            outcome: Some(BoardOutcome { t: at(15, 30, 20), price: price(71_150), qty: Volume(900) }),
            points: vec![],
        }],
    });
    let reconciled_closing = earlier_collected.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("reconciled Closing");
    let reconciled_nxt = earlier_collected.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("reconciled NxtAfter");
    assert_eq!(reconciled_closing.ended_at, Some(UnixSeconds(at(15, 30, 10).unix())));
    assert_eq!(reconciled_closing.outcome.map(|o| o.t), Some(UnixSeconds(at(15, 30, 10).unix())));
    assert_eq!(reconciled_closing.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 5).unix())]);
    assert_eq!(reconciled_nxt.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 15).unix())]);
}

#[tokio::test]
async fn shared_reads_route_splits_closing_tail_using_collected_krx_ticks() {
    let temp = tempfile::tempdir().unwrap();
    let shared_dir = temp.path().to_path_buf();
    write_flow(
        &shared_dir,
        "0H",
        &[20, 10, 13],
        &[
            FlowRow { recv_ms: at(15, 30, 10).unix() * 1000, values: vec![Some("153010".into()), Some("+71100".into()), Some("100".into())] },
            FlowRow { recv_ms: at(15, 30, 30).unix() * 1000, values: vec![Some("153030".into()), Some("+71200".into()), Some("200".into())] },
        ],
    );
    write_flow(
        &shared_dir,
        "0B",
        &[20, 10, 15, 1313, 9081],
        &[
            FlowRow { recv_ms: at(15, 30, 5).unix() * 1000, values: vec![Some("153005".into()), Some("71050".into()), Some("+300".into()), None, Some("NXT".into())] },
            FlowRow { recv_ms: at(15, 30, 20).unix() * 1000, values: vec![Some("153020".into()), Some("71150".into()), Some("+900".into()), None, Some("KRX".into())] },
        ],
    );

    let app = shared_reads_app(shared_dir, at(15, 35, 0));

    let combined = get_expected_history(app.clone(), "/api/symbols/005930/expected-history?venue=combined&day=today").await;
    let closing = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("Closing session");
    let nxt_after = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("NxtAfter session");
    assert_eq!(closing.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 10).unix())]);
    assert_eq!(closing.outcome.map(|o| o.t), Some(UnixSeconds(at(15, 30, 20).unix())));
    assert_eq!(nxt_after.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);

    let nxt_body = get_expected_history(app, "/api/symbols/005930/expected-history?venue=nxt&day=today").await;
    assert_eq!(nxt_body.sessions.len(), 1);
    assert_eq!(nxt_body.sessions[0].kind, ExpectedSessionKind::NxtAfter);
    assert_eq!(nxt_body.sessions[0].points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);
}

struct LiveCollectedHost {
    reads: CollectedReads,
    hub: HubHandle,
}

impl CollectedHost for LiveCollectedHost {
    type Failure = SharedFailure;

    fn fail(&self, failure: ApiFailure) -> Self::Failure {
        self.reads.fail(failure)
    }

    fn clock(&self) -> &Clock {
        self.reads.clock()
    }

    fn collector_paths(&self) -> CollectorPaths {
        self.reads.collector_paths()
    }

    fn services(&self) -> CollectedServices<'_> {
        self.reads.services()
    }

    fn listing(&self) -> Option<Arc<Directory>> {
        self.reads.listing()
    }

    fn source_reads(&self) -> SourceReads<'_> {
        self.reads.source_reads()
    }

    fn source_budget(&self) -> SourceBudget {
        self.reads.source_budget()
    }

    fn overview_source(&self) -> Option<Picked<dyn OverviewSource>> {
        self.reads.overview_source()
    }

    fn screener(&self) -> Option<&Screener> {
        self.reads.screener()
    }

    fn live_expected_history(&self) -> Option<&HubHandle> {
        Some(&self.hub)
    }
}

fn live_reads_app(shared_dir: PathBuf, clock: Clock) -> (Router, HubHandle, mpsc::Sender<StreamEvent>) {
    let shared = SharedData::new();
    shared.enable(shared_dir.clone());
    let symbols = Arc::new(SymbolDirectory::default());
    let paths = CollectorPaths::new(None, Some(shared_dir));
    let reads = CollectedReads::new(paths, None, shared, symbols.clone(), None, clock.clone());
    let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| Err(TransportError::refused())));
    let rest = KiwoomRest::new(Arc::new(fake), KiwoomAuth::keyless(None), clock.clone());
    let bars = Arc::new(BarService::new(rest, symbols, clock.clone()));
    let (stream, _desired) = KiwoomStream::detached();
    let (event_tx, event_rx) = mpsc::channel(64);
    let hub = MarketHub::spawn(bars, Arc::new(stream), event_rx, clock);
    let host = Arc::new(LiveCollectedHost { reads, hub: hub.clone() });
    let app = routes_for::<LiveCollectedHost>().with_state(host);
    (app, hub, event_tx)
}

#[test]
fn nxt_venue_uses_live_krx_closing_fill_boundary_without_leaking_krx_session() {
    let collected_expected = vec![
        col_expected(15, 30, 10, 71_100, 100),
        col_expected(15, 30, 30, 71_200, 200),
    ];
    let live_closing = BoardSession {
        key: ExpectedSessionKey::CallAuction { code: code(SAMSUNG), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
        vi: None,
        started_at: at(15, 20, 0),
        ended_at: Some(at(15, 30, 20)),
        ended_by_expiry: false,
        active: false,
        outcome: Some(BoardOutcome { t: at(15, 30, 20), price: price(71_150), qty: Volume(900) }),
        points: vec![],
    };

    let nxt = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Nxt,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &collected_expected,
        collected_vi: &[],
        collected_ticks: &[],
        live_sessions: std::slice::from_ref(&live_closing),
    });
    assert_eq!(nxt.sessions.len(), 1);
    assert_eq!(nxt.sessions[0].kind, ExpectedSessionKind::NxtAfter);
    assert_eq!(nxt.sessions[0].market, api::ViMarket::Nxt);
    assert_eq!(nxt.sessions[0].points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);

    let other_symbol = merge_day(MergeDayInput {
        code: code(SAMSUNG),
        venue: Venue::Nxt,
        day: day(),
        nxt_enabled: Some(true),
        now: at(15, 35, 0),
        collected_expected: &collected_expected,
        collected_vi: &[],
        collected_ticks: &[],
        live_sessions: &[BoardSession {
            key: ExpectedSessionKey::CallAuction { code: code("000660"), market: ViMarket::Krx, day: day(), kind: CallAuctionKind::Closing },
            vi: None,
            started_at: at(15, 20, 0),
            ended_at: Some(at(15, 30, 20)),
            ended_by_expiry: false,
            active: false,
            outcome: Some(BoardOutcome { t: at(15, 30, 20), price: price(200_000), qty: Volume(100) }),
            points: vec![],
        }],
    });
    assert!(other_symbol.sessions.is_empty());
}

#[tokio::test]
async fn live_route_splits_closing_tail_for_nxt_and_combined_from_live_krx_closing_fill() {
    let temp = tempfile::tempdir().unwrap();
    let shared_dir = temp.path().to_path_buf();
    write_flow(
        &shared_dir,
        "0H",
        &[20, 10, 13],
        &[
            FlowRow { recv_ms: at(15, 30, 10).unix() * 1000, values: vec![Some("153010".into()), Some("+71100".into()), Some("100".into())] },
            FlowRow { recv_ms: at(15, 30, 30).unix() * 1000, values: vec![Some("153030".into()), Some("+71200".into()), Some("200".into())] },
        ],
    );

    let clock = Clock::fake(at(15, 25, 0));
    let (app, hub, events) = live_reads_app(shared_dir, clock.clone());
    events.send(StreamEvent::Live { since: at(15, 25, 0) }).await.unwrap();
    events
        .send(StreamEvent::Expected {
            quote: ExpectedQuote {
                symbol: Symbol::Stock(code(SAMSUNG)),
                hhmmss: tod(15, 25, 0),
                price: price(71_000),
                change_centi: 100_000,
                expected_qty: Volume(1_000),
            },
            received_at: at(15, 25, 0),
        })
        .await
        .unwrap();
    clock.jump(at(15, 30, 20).unix() - at(15, 25, 0).unix());
    events
        .send(StreamEvent::Tick {
            tick: RealTick {
                symbol: Symbol::Stock(code(SAMSUNG)),
                hhmmss: tod(15, 30, 20),
                price: price(71_150),
                qty: Volume(900),
                exchange: Some(Exchange::Krx),
                day: None,
                strength_centi: None,
                same_time_ratio_centi: None,
                side: None,
            },
            received_at: at(15, 30, 20),
        })
        .await
        .unwrap();
    clock.jump(at(15, 35, 0).unix() - at(15, 30, 20).unix());
    hub.ping().await;

    let combined = get_expected_history(app.clone(), "/api/symbols/005930/expected-history?venue=combined&day=today").await;
    let closing = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::Closing).expect("Closing session");
    let nxt_after = combined.sessions.iter().find(|s| s.kind == ExpectedSessionKind::NxtAfter).expect("NxtAfter session");
    assert_eq!(closing.outcome.map(|o| o.t), Some(UnixSeconds(at(15, 30, 20).unix())));
    assert_eq!(nxt_after.points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);

    let nxt_body = get_expected_history(app, "/api/symbols/005930/expected-history?venue=nxt&day=today").await;
    assert_eq!(nxt_body.sessions.len(), 1);
    assert_eq!(nxt_body.sessions[0].kind, ExpectedSessionKind::NxtAfter);
    assert_eq!(nxt_body.sessions[0].market, api::ViMarket::Nxt);
    assert_eq!(nxt_body.sessions[0].points.iter().map(|p| p.t).collect::<Vec<_>>(), vec![UnixSeconds(at(15, 30, 30).unix())]);
}
