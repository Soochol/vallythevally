use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::{body::Body, http::Request};
use domain::KstDate;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use market_time::kst;
use server::collected::kind::{ProgramFlow, TradeTicks};
use server::config::{KisCredentials, Secret};
use server::kis::auth::KisAuth;
use server::kis::overview::KisOverview;
use server::kis::rest::KisRest;
use server::kis::token_file::{Saved, SavedToken, TokenFile, credential_id};
use server::kis::transport::{HttpRequest as KisHttpRequest, HttpResponse as KisHttpResponse, Transport as KisTransport, TransportError as KisTransportError};
use server::market_source::OverviewSource;
use tower::ServiceExt;

use crate::support::{self, ScriptedReply, ScriptedTransport};

use super::{Harness, TODAY, at_sec, date_of, program_flow_row, tick_flow_row};

#[tokio::test]
async fn program_series_daily_and_higher_rollups_span_multi_year_daily_micro() {
    let h = Harness::with_daily_micro().await;
    h.write_daily_micro(20_251_230, &[("005930", -100_000_000, 0)]);
    h.write_daily_micro(20_261_102, &[("005930", 150_000_000, 1_200)]);
    h.write_daily_micro(20_261_104, &[("005930", 50_000_000, 2_800)]);
    h.write_daily_micro(20_261_110, &[("005930", -25_000_000, 1_000)]);

    let from = kst(KstDate::new(2025, 1, 1).unwrap(), 0, 0, 0).unix();
    let to = kst(KstDate::new(2026, 11, 20).unwrap(), 0, 0, 0).unix();

    let (status, daily) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{daily}");
    assert_eq!(daily["state"], "ready");
    assert_eq!(daily["period"], "D");
    let pts = daily["points"].as_array().unwrap();
    assert_eq!(pts.len(), 4, "{daily}");
    assert_eq!(pts[0]["t"], kst(KstDate::new(2025, 12, 30).unwrap(), 0, 0, 0).unix());
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - (-100.0)).abs() < 1e-6);
    assert!(pts[0]["programSharePct"].is_null());
    assert_eq!(pts[1]["t"], kst(KstDate::new(2026, 11, 2).unwrap(), 0, 0, 0).unix());
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 150.0).abs() < 1e-6);
    assert!((pts[1]["programSharePct"].as_f64().unwrap() - 12.0).abs() < 1e-6);

    let (sw, weekly) = h.get(&format!("/api/symbols/005930/program-series?period=W&from={from}&to={to}")).await;
    assert_eq!(sw, 200, "{weekly}");
    let wpts = weekly["points"].as_array().unwrap();
    assert_eq!(wpts.len(), 3, "{weekly}");
    assert_eq!(wpts[0]["t"], kst(KstDate::new(2025, 12, 29).unwrap(), 0, 0, 0).unix());
    assert!((wpts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - (-100.0)).abs() < 1e-6);
    assert_eq!(wpts[1]["t"], kst(KstDate::new(2026, 11, 2).unwrap(), 0, 0, 0).unix());
    assert!((wpts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert!((wpts[1]["programSharePct"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert_eq!(wpts[2]["t"], kst(KstDate::new(2026, 11, 9).unwrap(), 0, 0, 0).unix());
    assert!((wpts[2]["netBuyAmountMillionWon"].as_f64().unwrap() - (-25.0)).abs() < 1e-6);
    assert!((wpts[2]["programSharePct"].as_f64().unwrap() - 10.0).abs() < 1e-6);

    let (sm, monthly) = h.get(&format!("/api/symbols/005930/program-series?period=M&from={from}&to={to}")).await;
    assert_eq!(sm, 200, "{monthly}");
    let mpts = monthly["points"].as_array().unwrap();
    assert_eq!(mpts.len(), 2, "{monthly}");
    assert_eq!(mpts[0]["t"], kst(KstDate::new(2025, 12, 1).unwrap(), 0, 0, 0).unix());
    assert_eq!(mpts[1]["t"], kst(KstDate::new(2026, 11, 1).unwrap(), 0, 0, 0).unix());
    assert!((mpts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 175.0).abs() < 1e-6);

    let (sq, quarterly) = h.get(&format!("/api/symbols/005930/program-series?period=Q&from={from}&to={to}")).await;
    assert_eq!(sq, 200, "{quarterly}");
    let qpts = quarterly["points"].as_array().unwrap();
    assert_eq!(qpts.len(), 2, "{quarterly}");
    assert_eq!(qpts[0]["t"], kst(KstDate::new(2025, 10, 1).unwrap(), 0, 0, 0).unix());
    assert_eq!(qpts[1]["t"], kst(KstDate::new(2026, 10, 1).unwrap(), 0, 0, 0).unix());

    let (sy, yearly) = h.get(&format!("/api/symbols/005930/program-series?period=Y&from={from}&to={to}")).await;
    assert_eq!(sy, 200, "{yearly}");
    let ypts = yearly["points"].as_array().unwrap();
    assert_eq!(ypts.len(), 2, "{yearly}");
    assert_eq!(ypts[0]["t"], kst(KstDate::new(2025, 1, 1).unwrap(), 0, 0, 0).unix());
    assert_eq!(ypts[1]["t"], kst(KstDate::new(2026, 1, 1).unwrap(), 0, 0, 0).unix());

    let empty_from = kst(KstDate::new(2026, 5, 1).unwrap(), 0, 0, 0).unix();
    let empty_to = kst(KstDate::new(2026, 5, 10).unwrap(), 0, 0, 0).unix();
    let (se, empty_page) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={empty_from}&to={empty_to}")).await;
    assert_eq!(se, 200, "{empty_page}");
    assert_eq!(empty_page["state"], "ready");
    assert_eq!(empty_page["points"], json!([]));
}

#[tokio::test]
async fn program_series_daily_merges_today_live_flow_until_finalized_in_daily_micro() {
    let h = Harness::with_daily_micro().await;
    h.write_daily_micro(20_261_123, &[("005930", 120_000_000, 1_500)]);
    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<ProgramFlow>(TODAY, "collect-01", &[program_flow_row(at_sec(24, 9, 5, 0) * 1000, "090500", 20, 80, 600, 60)]);
    h.write_flow::<TradeTicks>(TODAY, "collect-01", &[tick_flow_row(at_sec(24, 9, 5, 0) * 1000, "090500", 100_000, 2_000)]);

    let (sd, daily) = h.get("/api/symbols/005930/program-series?period=D").await;
    assert_eq!(sd, 200, "{daily}");
    assert_eq!(daily["state"], "ready");
    let pts = daily["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{daily}");
    assert_eq!(pts[0]["t"], at_sec(23, 0, 0, 0));
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 120.0).abs() < 1e-6);
    assert!((pts[0]["programSharePct"].as_f64().unwrap() - 15.0).abs() < 1e-6);
    assert_eq!(pts[1]["t"], at_sec(24, 0, 0, 0));
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 60.0).abs() < 1e-6);
    assert_eq!(pts[1]["netBuyQty"], 600);
    assert!((pts[1]["buyAmountMillionWon"].as_f64().unwrap() - 80.0).abs() < 1e-6);
    assert!((pts[1]["sellAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert!((pts[1]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert!((pts[1]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);

    let week_start = at_sec(23, 0, 0, 0);
    let (sw, weekly) = h.get(&format!("/api/symbols/005930/program-series?period=W&from={week_start}&to={week_start}")).await;
    assert_eq!(sw, 200, "{weekly}");
    let wpts = weekly["points"].as_array().unwrap();
    assert_eq!(wpts.len(), 1, "{weekly}");
    assert_eq!(wpts[0]["t"], week_start);
    assert!((wpts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 180.0).abs() < 1e-6);
    assert!((wpts[0]["programSharePct"].as_f64().unwrap() - 32.5).abs() < 1e-6);

    h.write_daily_micro(20_261_124, &[("005930", 75_000_000, 2_500)]);
    let (sf, finalized) = h.get("/api/symbols/005930/program-series?period=D").await;
    assert_eq!(sf, 200, "{finalized}");
    let fpts = finalized["points"].as_array().unwrap();
    assert_eq!(fpts.len(), 2, "{finalized}");
    assert_eq!(fpts[1]["t"], at_sec(24, 0, 0, 0));
    assert!((fpts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 75.0).abs() < 1e-6);
    assert_eq!(fpts[1]["netBuyQty"], 0);
    assert!((fpts[1]["programSharePct"].as_f64().unwrap() - 25.0).abs() < 1e-6);
    assert!(fpts[1].get("dayTradedMillionWon").is_none());
}

fn ka90013_row(dt: &str, price_vol: (&str, &str), amt_million: (&str, &str, &str), qty: (&str, &str, &str)) -> Value {
    json!({
        "dt": dt,
        "cur_prc": price_vol.0,
        "trde_qty": price_vol.1,
        "prm_sell_amt": amt_million.0,
        "prm_buy_amt": amt_million.1,
        "prm_netprps_amt": amt_million.2,
        "prm_sell_qty": qty.0,
        "prm_buy_qty": qty.1,
        "prm_netprps_qty": qty.2,
        "stex_tp": "통합"
    })
}

fn ka90013_page(rows: Vec<Value>, next_key: Option<&str>) -> Value {
    let mut page = json!({
        "stk_daly_prm_trde_trnsn": rows,
        "return_code": 0,
        "return_msg": "정상적으로 처리되었습니다"
    });
    if let Some(key) = next_key {
        page["_headers"] = json!({"cont-yn": "Y", "next-key": key});
    } else {
        page["_headers"] = json!({"cont-yn": "N", "next-key": ""});
    }
    page
}

fn ka90013_calls(transport: &ScriptedTransport) -> Vec<support::Call> {
    transport.calls().into_iter().filter(|call| call.api_id == "ka90013").collect()
}

struct UnusedKisTransport;

impl KisTransport for UnusedKisTransport {
    fn send(&self, req: KisHttpRequest) -> futures::future::BoxFuture<'static, Result<KisHttpResponse, KisTransportError>> {
        panic!("한투 TR을 호출하면 안 됩니다: {}", req.path);
    }
}

#[tokio::test]
async fn program_series_daily_fetches_ka90013_pages_parses_double_minus_and_reuses_cache_across_timeframes() {
    let transport = ScriptedTransport::new();
    let page1 = ka90013_page(
        vec![
            ka90013_row("20261124", ("+100000", "2000"), ("20", "80", "+60"), ("200", "800", "+600")),
            ka90013_row("20261123", ("-100000", "1000"), ("35", "15", "--20"), ("350", "150", "--200")),
            ka90013_row("20261120", ("0", "0"), ("0", "0", "0"), ("0", "0", "0")),
        ],
        Some("PAGE2"),
    );
    let page2 = ka90013_page(
        vec![
            ka90013_row("20261119", ("-50000", "2000"), ("16", "10", "--6"), ("320", "301", "--19")),
            ka90013_row("20251230", ("+50000", "4000"), ("10", "50", "+40"), ("200", "1000", "+800")),
        ],
        None,
    );
    transport.respond_with("ka90013", 200, page1);
    transport.respond_with_for_key("ka90013", "PAGE2", 200, page2);

    let h = Harness::with_kiwoom(false, transport.transport()).await;
    let from = kst(KstDate::new(2025, 1, 1).unwrap(), 0, 0, 0).unix();
    let to = kst(KstDate::new(2026, 11, 24).unwrap(), 0, 0, 0).unix();

    let (status, daily) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={from}&to={to}")).await;
    assert_eq!(status, 200, "{daily}");
    assert_eq!(daily["state"], "ready");
    assert_eq!(daily["period"], "D");
    let pts = daily["points"].as_array().unwrap();
    assert_eq!(pts.len(), 5, "{daily}");

    assert_eq!(pts[0]["t"], kst(KstDate::new(2025, 12, 30).unwrap(), 0, 0, 0).unix());
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 40.0).abs() < 1e-6);
    assert_eq!(pts[0]["netBuyQty"], 800);
    assert!((pts[0]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert!((pts[0]["programSharePct"].as_f64().unwrap() - 30.0).abs() < 1e-6);

    assert_eq!(pts[1]["t"], kst(KstDate::new(2026, 11, 19).unwrap(), 0, 0, 0).unix());
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - (-6.0)).abs() < 1e-6);
    assert_eq!(pts[1]["netBuyQty"], -19);
    assert!((pts[1]["dayTradedMillionWon"].as_f64().unwrap() - 100.0).abs() < 1e-6);
    assert!((pts[1]["programSharePct"].as_f64().unwrap() - 26.0).abs() < 1e-6);

    assert_eq!(pts[2]["t"], kst(KstDate::new(2026, 11, 20).unwrap(), 0, 0, 0).unix());
    assert!(pts[2]["programSharePct"].is_null());
    assert!(pts[2].get("dayTradedMillionWon").is_none());

    assert_eq!(pts[3]["t"], kst(KstDate::new(2026, 11, 23).unwrap(), 0, 0, 0).unix());
    assert!((pts[3]["netBuyAmountMillionWon"].as_f64().unwrap() - (-20.0)).abs() < 1e-6);
    assert_eq!(pts[3]["netBuyQty"], -200);
    assert!((pts[3]["dayTradedMillionWon"].as_f64().unwrap() - 100.0).abs() < 1e-6);
    assert!((pts[3]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);

    assert_eq!(pts[4]["t"], kst(KstDate::new(2026, 11, 24).unwrap(), 0, 0, 0).unix());
    assert!((pts[4]["netBuyAmountMillionWon"].as_f64().unwrap() - 60.0).abs() < 1e-6);
    assert_eq!(pts[4]["netBuyQty"], 600);
    assert!((pts[4]["buyAmountMillionWon"].as_f64().unwrap() - 80.0).abs() < 1e-6);
    assert!((pts[4]["sellAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert!((pts[4]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert!((pts[4]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);

    let calls = ka90013_calls(&transport);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].body, json!({"amt_qty_tp": "1", "stk_cd": "005930_AL", "date": "20261124"}));
    assert_eq!(calls[0].next_key, None);
    assert_eq!(calls[1].next_key.as_deref(), Some("PAGE2"));

    let (sw, weekly) = h.get(&format!("/api/symbols/005930/program-series?period=W&from={from}&to={to}")).await;
    assert_eq!(sw, 200, "{weekly}");
    let wpts = weekly["points"].as_array().unwrap();
    assert_eq!(wpts.len(), 3, "{weekly}");
    assert_eq!(wpts[2]["t"], kst(KstDate::new(2026, 11, 23).unwrap(), 0, 0, 0).unix());
    assert!((wpts[2]["netBuyAmountMillionWon"].as_f64().unwrap() - 40.0).abs() < 1e-6);
    assert_eq!(wpts[2]["netBuyQty"], 400);
    assert!((wpts[2]["dayTradedMillionWon"].as_f64().unwrap() - 300.0).abs() < 1e-6);

    let (sm, monthly) = h.get(&format!("/api/symbols/005930/program-series?period=M&from={from}&to={to}")).await;
    assert_eq!(sm, 200, "{monthly}");
    assert_eq!(monthly["points"].as_array().unwrap().len(), 2);
    assert!((monthly["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 34.0).abs() < 1e-6);

    let (sq, quarterly) = h.get(&format!("/api/symbols/005930/program-series?period=Q&from={from}&to={to}")).await;
    assert_eq!(sq, 200, "{quarterly}");
    assert_eq!(quarterly["points"].as_array().unwrap().len(), 2);

    let (sy, yearly) = h.get(&format!("/api/symbols/005930/program-series?period=Y&from={from}&to={to}")).await;
    assert_eq!(sy, 200, "{yearly}");
    assert_eq!(yearly["points"].as_array().unwrap().len(), 2);

    assert_eq!(ka90013_calls(&transport).len(), 2);
}

#[tokio::test]
async fn program_series_daily_pan_left_fetches_only_missing_older_range_and_stops_when_exhausted() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+70000", "1000"), ("10", "30", "+20"), ("100", "300", "+200")),
                        ka90013_row("20261118", ("+70000", "1000"), ("10", "20", "+10"), ("100", "200", "+100")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![ka90013_row("20261110", ("+68000", "1000"), ("20", "5", "--15"), ("200", "50", "--150"))],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );

    let h = Harness::with_kiwoom(false, transport.transport()).await;
    let initial_from = kst(KstDate::new(2026, 11, 18).unwrap(), 0, 0, 0).unix();
    let to = kst(KstDate::new(2026, 11, 24).unwrap(), 0, 0, 0).unix();

    let (s1, p1) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={initial_from}&to={to}")).await;
    assert_eq!(s1, 200, "{p1}");
    assert_eq!(p1["points"].as_array().unwrap().len(), 2);
    assert_eq!(ka90013_calls(&transport).len(), 1);
    assert_eq!(ka90013_calls(&transport)[0].body["date"], "20261124");

    let pan_from = kst(KstDate::new(2026, 11, 1).unwrap(), 0, 0, 0).unix();
    let (s2, p2) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={pan_from}&to={to}")).await;
    assert_eq!(s2, 200, "{p2}");
    let pts2 = p2["points"].as_array().unwrap();
    assert_eq!(pts2.len(), 3, "{p2}");
    assert_eq!(pts2[0]["t"], kst(KstDate::new(2026, 11, 10).unwrap(), 0, 0, 0).unix());
    assert!((pts2[0]["netBuyAmountMillionWon"].as_f64().unwrap() - (-15.0)).abs() < 1e-6);

    let calls = ka90013_calls(&transport);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1].body["date"], "20261117");

    let older_from = kst(KstDate::new(2025, 1, 1).unwrap(), 0, 0, 0).unix();
    let (s3, p3) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={older_from}&to={to}")).await;
    assert_eq!(s3, 200, "{p3}");
    assert_eq!(p3["points"].as_array().unwrap().len(), 3);
    assert_eq!(ka90013_calls(&transport).len(), 2);
}

#[tokio::test]
async fn program_series_daily_refreshes_today_after_ttl_and_overlays_live_symbol_flow() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+72000", "1000"), ("10", "30", "+20"), ("100", "300", "+200")),
                        ka90013_row("20261123", ("+71000", "1000"), ("40", "10", "--30"), ("400", "100", "--300")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![ka90013_row("20261124", ("+72500", "2000"), ("15", "65", "+50"), ("150", "650", "+500"))],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );

    let h = Harness::with_kiwoom(true, transport.transport()).await;
    let from = at_sec(23, 0, 0, 0);
    let to = at_sec(24, 0, 0, 0);
    let url = format!("/api/symbols/005930/program-series?period=D&from={from}&to={to}");

    let (s1, p1) = h.get(&url).await;
    assert_eq!(s1, 200, "{p1}");
    assert!((p1["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 1);

    h.clock.jump(14);
    let (s2, p2) = h.get(&url).await;
    assert_eq!(s2, 200, "{p2}");
    assert!((p2["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 1);

    h.clock.jump(1);
    let (s3, p3) = h.get(&url).await;
    assert_eq!(s3, 200, "{p3}");
    assert!((p3["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 2);

    h.write_links(TODAY, "collect-01", &[(at_sec(24, 9, 0, 0), "connected")]);
    h.write_flow::<ProgramFlow>(TODAY, "collect-01", &[program_flow_row(at_sec(24, 10, 0, 10) * 1000, "100010", 20, 80, 600, 60)]);
    h.write_flow::<TradeTicks>(TODAY, "collect-01", &[tick_flow_row(at_sec(24, 10, 0, 10) * 1000, "100010", 100_000, 2_000)]);

    let (s4, p4) = h.get(&url).await;
    assert_eq!(s4, 200, "{p4}");
    let pts = p4["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{p4}");
    assert_eq!(pts[0]["t"], at_sec(23, 0, 0, 0));
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - (-30.0)).abs() < 1e-6);
    assert_eq!(pts[1]["t"], at_sec(24, 0, 0, 0));
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 60.0).abs() < 1e-6);
    assert_eq!(pts[1]["netBuyQty"], 600);
    assert!((pts[1]["buyAmountMillionWon"].as_f64().unwrap() - 80.0).abs() < 1e-6);
    assert!((pts[1]["sellAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert!((pts[1]["programSharePct"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert!((pts[1]["dayTradedMillionWon"].as_f64().unwrap() - 200.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 2);
}

#[tokio::test]
async fn program_series_daily_falls_back_to_daily_micro_when_overview_source_is_unsupported() {
    let transport = ScriptedTransport::new();
    let h = Harness::with_kiwoom_and_daily_micro(transport.transport()).await;
    h.write_daily_micro(20_261_123, &[("005930", 120_000_000, 1_500)]);

    let now = h.clock.now();
    let token_path = h._tmp.path().join("state/vallythevally/kis-token.json");
    TokenFile::new(token_path.clone())
        .save(&Saved {
            credential: Some(credential_id("FAKE-KIS-KEY")),
            token: Some(SavedToken { value: "FAKE-KIS-TOKEN".into(), expires_at: now.unix() + 86_400, issued_at: now.unix() - 3600 }),
            last_request_at: now.unix() - 3600,
            disconnected: None,
        })
        .unwrap();
    let kis_transport: Arc<dyn KisTransport> = Arc::new(UnusedKisTransport);
    let kis_auth = KisAuth::new(
        KisCredentials { app_key: Secret::new("FAKE-KIS-KEY".into()), app_secret: Secret::new("FAKE-KIS-SECRET".into()) },
        token_path,
        kis_transport.clone(),
        h.clock.clone(),
    );
    let kis_source: Arc<dyn OverviewSource> = Arc::new(KisOverview::new(KisRest::new(kis_transport, kis_auth)));
    h.state.market_overview.choose(Some(kis_source));

    let (status, body) = h.get("/api/symbols/005930/program-series?period=D").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["state"], "ready");
    let pts = body["points"].as_array().unwrap();
    assert_eq!(pts.len(), 1, "{body}");
    assert_eq!(pts[0]["t"], at_sec(23, 0, 0, 0));
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 120.0).abs() < 1e-6);
    assert!((pts[0]["programSharePct"].as_f64().unwrap() - 15.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 0);
}

#[tokio::test]
async fn program_series_daily_disjoint_ranges_preserve_unfetched_middle_gap() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261105", ("+70000", "1000"), ("10", "30", "+20"), ("100", "300", "+200")),
                        ka90013_row("20261101", ("+69000", "1000"), ("5", "15", "+10"), ("50", "150", "+100")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261123", ("+71000", "1000"), ("10", "40", "+30"), ("100", "400", "+300")),
                        ka90013_row("20261120", ("+70500", "1000"), ("5", "20", "+15"), ("50", "200", "+150")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261116", ("+70500", "1000"), ("8", "50", "+42"), ("80", "500", "+420")),
                        ka90013_row("20261112", ("+70000", "1000"), ("4", "14", "+10"), ("40", "140", "+100")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );
    let h = Harness::with_kiwoom(false, transport.transport()).await;

    let left_from = kst(date_of(1), 0, 0, 0).unix();
    let left_to = kst(date_of(10), 0, 0, 0).unix();
    let right_from = kst(date_of(20), 0, 0, 0).unix();
    let right_to = kst(date_of(24), 0, 0, 0).unix();
    let mid_from = kst(date_of(12), 0, 0, 0).unix();
    let mid_to = kst(date_of(18), 0, 0, 0).unix();

    let (sl, _) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={left_from}&to={left_to}")).await;
    assert_eq!(sl, 200);
    let (sr, _) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={right_from}&to={right_to}")).await;
    assert_eq!(sr, 200);
    assert_eq!(ka90013_calls(&transport).len(), 2);

    let (sm, mid) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={mid_from}&to={mid_to}")).await;
    assert_eq!(sm, 200, "{mid}");
    assert_eq!(ka90013_calls(&transport).len(), 3);
    let pts = mid["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{mid}");
    assert_eq!(pts[0]["t"], kst(date_of(12), 0, 0, 0).unix());
    assert_eq!(pts[1]["t"], kst(date_of(16), 0, 0, 0).unix());
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 42.0).abs() < 1e-6);
}

#[tokio::test]
async fn program_series_daily_refreshes_unconfirmed_intraday_row_after_midnight_before_daily_reset() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+72000", "1000"), ("10", "30", "+20"), ("100", "300", "+200")),
                        ka90013_row("20261123", ("+71000", "1000"), ("40", "10", "--30"), ("400", "100", "--300")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+73000", "2000"), ("15", "100", "+85"), ("150", "1000", "+850")),
                        ka90013_row("20261123", ("+71000", "1000"), ("40", "10", "--30"), ("400", "100", "--300")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );
    let h = Harness::with_kiwoom(false, transport.transport()).await;
    let from = at_sec(23, 0, 0, 0);
    let to = kst(date_of(25), 0, 0, 0).unix();
    let url = format!("/api/symbols/005930/program-series?period=D&from={from}&to={to}");

    let (s1, p1) = h.get(&url).await;
    assert_eq!(s1, 200, "{p1}");
    assert!((p1["points"][1]["netBuyAmountMillionWon"].as_f64().unwrap() - 20.0).abs() < 1e-6);
    assert_eq!(ka90013_calls(&transport).len(), 1);

    h.clock.jump(15 * 3600);
    let (s2, p2) = h.get(&url).await;
    assert_eq!(s2, 200, "{p2}");
    assert_eq!(ka90013_calls(&transport).len(), 2);
    let pts = p2["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{p2}");
    assert_eq!(pts[1]["t"], at_sec(24, 0, 0, 0));
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 85.0).abs() < 1e-6);
}

#[tokio::test]
async fn program_series_daily_midflight_clear_does_not_truncate_pan_left_response() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![
                        ka90013_row("20261124", ("+72500", "1000"), ("10", "50", "+40"), ("100", "500", "+400")),
                        ka90013_row("20261118", ("+70000", "1000"), ("20", "30", "+10"), ("200", "300", "+100")),
                    ],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
            ScriptedReply {
                status: 200,
                body: ka90013_page(
                    vec![ka90013_row("20261110", ("+68000", "1000"), ("20", "5", "--15"), ("200", "50", "--150"))],
                    None,
                ),
                delay: std::time::Duration::ZERO,
            },
        ],
    );
    let pages_asked = AtomicUsize::new(0);
    let second_page = transport.hold("과거로 넘긴 조회", move |call| call.api_id == "ka90013" && pages_asked.fetch_add(1, Ordering::SeqCst) == 1);
    let h = Harness::with_kiwoom(false, transport.transport()).await;

    let init_from = kst(date_of(18), 0, 0, 0).unix();
    let init_to = at_sec(24, 0, 0, 0);
    let (s1, p1) = h.get(&format!("/api/symbols/005930/program-series?period=D&from={init_from}&to={init_to}")).await;
    assert_eq!(s1, 200, "{p1}");
    assert_eq!(p1["points"].as_array().unwrap().len(), 2);

    let pan_from = kst(date_of(1), 0, 0, 0).unix();
    let app = h.app.clone();
    let state = h.state.clone();
    let req_task = tokio::spawn(async move {
        let path = format!("/api/symbols/005930/program-series?period=D&from={pan_from}&to={init_to}");
        let response = app.oneshot(Request::get(&path).body(Body::empty()).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        (status, body)
    });
    second_page.arrived().await;
    state.daily_program.clear();
    second_page.release();

    let (s2, p2) = req_task.await.unwrap();
    assert_eq!(s2, 200, "{p2}");
    let pts = p2["points"].as_array().unwrap();
    assert_eq!(pts.len(), 3, "{p2}");
    assert_eq!(pts[0]["t"], kst(date_of(10), 0, 0, 0).unix());
    assert_eq!(pts[1]["t"], kst(date_of(18), 0, 0, 0).unix());
    assert_eq!(pts[2]["t"], at_sec(24, 0, 0, 0));
}

#[tokio::test]
async fn program_series_daily_omitted_from_aligns_to_higher_timeframe_bucket_start() {
    let transport = ScriptedTransport::new();
    transport.script(
        "ka90013",
        vec![ScriptedReply {
            status: 200,
            body: ka90013_page(
                vec![
                    ka90013_row("20261124", ("+72000", "1000"), ("10", "110", "+100"), ("100", "1100", "+1000")),
                    ka90013_row("20251125", ("+65000", "1000"), ("10", "60", "+50"), ("100", "600", "+500")),
                    ka90013_row("20251105", ("+64000", "1000"), ("20", "320", "+300"), ("200", "3200", "+3000")),
                ],
                None,
            ),
            delay: std::time::Duration::ZERO,
        }],
    );
    let h = Harness::with_kiwoom(false, transport.transport()).await;

    let (status, monthly) = h.get("/api/symbols/005930/program-series?period=M").await;
    assert_eq!(status, 200, "{monthly}");
    let pts = monthly["points"].as_array().unwrap();
    assert_eq!(pts.len(), 2, "{monthly}");
    assert_eq!(pts[0]["t"], kst(KstDate::new(2025, 11, 1).unwrap(), 0, 0, 0).unix());
    assert!((pts[0]["netBuyAmountMillionWon"].as_f64().unwrap() - 350.0).abs() < 1e-6);
    assert_eq!(pts[1]["t"], kst(KstDate::new(2026, 11, 1).unwrap(), 0, 0, 0).unix());
    assert!((pts[1]["netBuyAmountMillionWon"].as_f64().unwrap() - 100.0).abs() < 1e-6);
}
