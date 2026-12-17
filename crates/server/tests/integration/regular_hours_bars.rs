use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{BarSession, Feed, KstDate, Market, Period, Price, SeriesKey, StockCode, Symbol, SymbolInfo, SymbolKind, TimeOfDay, Venue, Volume};
use futures::future::BoxFuture;
use market_time::{Clock, kst};
use serde_json::{Value, json};
use server::api::ServerMessage;
use server::bars::BarService;
use server::config::Secret;
use server::kiwoom::api::ApiId;
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::market::SubId;
use server::market::hub::MarketHub;
use server::market::outbox::Outbox;
use server::market_source::stream::{Exchange, RealTick, StreamEvent};
use server::symbols::{Directory, SymbolDirectory};
use tokio::sync::mpsc;

struct RecordingTransport {
    calls: Arc<Mutex<Vec<(ApiId, Value)>>>,
}

impl Transport for RecordingTransport {
    fn send(&self, req: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        let reply = |body: Value| {
            let response = HttpResponse { status: 200, next_key: None, body: body.to_string() };
            Box::pin(async move { Ok(response) }) as BoxFuture<'static, _>
        };
        if req.api_id == ApiId::Au10001 {
            return reply(json!({"return_code": 0, "token": "fake-token", "expires_dt": "20991231000000"}));
        }
        let api_id = req.api_id.market().unwrap();
        let body: Value = serde_json::from_str(req.body.expose()).unwrap();
        self.calls.lock().unwrap().push((api_id, body));
        match api_id {
            ApiId::Ka11080 => reply(json!({"return_code": 0, "result_list": [
                {"cntr_tm": "20261106150000", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}
            ]})),
            ApiId::Ka10080 => reply(json!({"return_code": 0, "stk_min_pole_chart_qry": [
                {"cntr_tm": "20261106150000", "open_pric": "70000", "high_pric": "72000", "low_pric": "69000", "cur_prc": "71800", "trde_qty": "250"}
            ]})),
            ApiId::Ka11081 => reply(json!({"return_code": 0, "result_list": [
                {"dt": "20261106", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"},
                {"dt": "20261105", "open_pric": "69000", "high_pric": "70000", "low_pric": "68000", "cur_prc": "69500", "trde_qty": "100"}
            ]})),
            ApiId::Ka10081 => reply(json!({"return_code": 0, "stk_dt_pole_chart_qry": [
                {"dt": "20261106", "open_pric": "70000", "high_pric": "72000", "low_pric": "69000", "cur_prc": "71800", "trde_qty": "250"},
                {"dt": "20261105", "open_pric": "69000", "high_pric": "70500", "low_pric": "68000", "cur_prc": "70200", "trde_qty": "250"}
            ]})),
            ApiId::Ka11082 => reply(json!({"return_code": 0, "result_list": [
                {"dt": "20261102", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}
            ]})),
            ApiId::Ka10082 => reply(json!({"return_code": 0, "stk_stk_pole_chart_qry": [
                {"dt": "20261102", "open_pric": "70000", "high_pric": "72000", "low_pric": "69000", "cur_prc": "71800", "trde_qty": "250"}
            ]})),
            ApiId::Ka11083 => reply(json!({"return_code": 0, "result_list": [
                {"dt": "20260901", "open_pric": "72000", "high_pric": "76000", "low_pric": "71000", "cur_prc": "75000", "trde_qty": "300"},
                {"dt": "20260803", "open_pric": "70000", "high_pric": "73000", "low_pric": "68000", "cur_prc": "72000", "trde_qty": "200"}
            ]})),
            ApiId::Ka10083 => reply(json!({"return_code": 0, "stk_mth_pole_chart_qry": [
                {"dt": "20260901", "open_pric": "72000", "high_pric": "77000", "low_pric": "71000", "cur_prc": "76000", "trde_qty": "400"}
            ]})),
            ApiId::Ka11094 => reply(json!({"return_code": 0, "result_list": [
                {"dt": "20250102", "open_pric": "60000", "high_pric": "75000", "low_pric": "55000", "cur_prc": "70500", "trde_qty": "1000"}
            ]})),
            ApiId::Ka10094 => reply(json!({"return_code": 0, "stk_yr_pole_chart_qry": [
                {"dt": "20250102", "open_pric": "60000", "high_pric": "76000", "low_pric": "55000", "cur_prc": "71800", "trde_qty": "1200"}
            ]})),
            ApiId::Ka10095 => reply(json!({"return_code": 0, "atn_stk_infr": []})),
            other => panic!("unexpected api id: {other:?}"),
        }
    }
}

fn directory() -> Arc<SymbolDirectory> {
    let symbols = Arc::new(SymbolDirectory::default());
    symbols.replace(Directory::build(vec![
        SymbolInfo { symbol: Symbol::parse("005930").unwrap(), name: "삼성전자".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true },
        SymbolInfo { symbol: Symbol::parse("000660").unwrap(), name: "SK하이닉스".into(), kind: SymbolKind::Common, market: Market::Kospi, nxt_enabled: true },
    ]));
    symbols
}

#[tokio::test(start_paused = true)]
async fn bar_service_dispatches_regular_trs_and_isolates_cache() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let transport = Arc::new(RecordingTransport { calls: calls.clone() });
    let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 16, 0, 0));
    let rest = KiwoomRest::new(transport, KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
    let bars = BarService::new(rest, directory(), clock);
    let samsung = Symbol::parse("005930").unwrap();

    for (venue, wire) in [(Venue::Combined, "005930_AL"), (Venue::Krx, "005930")] {
        for (period, expected) in [
            (Period::M1, ApiId::Ka11080),
            (Period::M60, ApiId::Ka11080),
            (Period::Day, ApiId::Ka11081),
            (Period::Week, ApiId::Ka11082),
            (Period::Month, ApiId::Ka11083),
            (Period::Quarter, ApiId::Ka11083),
            (Period::Year, ApiId::Ka11094),
        ] {
            calls.lock().unwrap().clear();
            let key = SeriesKey::new(Feed::new(samsung, Some(venue)).unwrap(), period, BarSession::Regular);
            let page = bars.page(key, None, 10).await.unwrap();
            let recorded = calls.lock().unwrap().clone();
            assert_eq!(recorded.len(), 1, "{venue:?} {period:?}");
            assert_eq!(recorded[0].0, expected, "{venue:?} {period:?}");
            assert_eq!(recorded[0].1["stk_cd"], wire);
            if period == Period::Quarter {
                assert_eq!(page.bars.len(), 1);
                assert_eq!((page.bars[0].ohlcv.open().centi(), page.bars[0].ohlcv.close().centi(), page.bars[0].ohlcv.volume()), (7_000_000, 7_500_000, Volume(500)));
            }
        }
    }

    for (venue, regular, wire) in [
        (Venue::Combined, false, "005930_AL"),
        (Venue::Krx, false, "005930"),
        (Venue::Nxt, false, "005930_NX"),
        (Venue::Nxt, true, "005930_NX"),
    ] {
        for (period, expected) in [
            (Period::M1, ApiId::Ka10080),
            (Period::Day, ApiId::Ka10081),
            (Period::Week, ApiId::Ka10082),
            (Period::Month, ApiId::Ka10083),
            (Period::Year, ApiId::Ka10094),
        ] {
            calls.lock().unwrap().clear();
            let key = SeriesKey::new(Feed::new(samsung, Some(venue)).unwrap(), period, if regular { BarSession::Regular } else { BarSession::All });
            let _ = bars.page(key, None, 10).await.unwrap();
            let recorded = calls.lock().unwrap().clone();
            assert_eq!(recorded.len(), 1, "{venue:?} {regular} {period:?}");
            assert_eq!(recorded[0].0, expected, "{venue:?} {regular} {period:?}");
            assert_eq!(recorded[0].1["stk_cd"], wire);
        }
    }

    let before_nov6 = kst(KstDate::new(2026, 11, 6).unwrap(), 0, 0, 0);
    let reg_day = SeriesKey::new(Feed::new(samsung, Some(Venue::Combined)).unwrap(), Period::Day, BarSession::Regular);
    let all_day = SeriesKey::all(Feed::new(samsung, Some(Venue::Combined)).unwrap(), Period::Day);
    assert_eq!(bars.page(reg_day, Some(before_nov6), 1).await.unwrap().bars[0].ohlcv.close().centi(), 6_950_000);
    assert_eq!(bars.page(all_day, Some(before_nov6), 1).await.unwrap().bars[0].ohlcv.close().centi(), 7_020_000);

    let hynix = Symbol::parse("000660").unwrap();
    let h_all = SeriesKey::all(Feed::new(hynix, Some(Venue::Krx)).unwrap(), Period::Day);
    let h_reg = SeriesKey::new(Feed::new(hynix, Some(Venue::Krx)).unwrap(), Period::Day, BarSession::Regular);
    assert_eq!(bars.page(h_all, None, 2).await.unwrap().bars[1].ohlcv.close().centi(), 7_180_000);
    assert_eq!(bars.page(h_reg, None, 2).await.unwrap().bars[1].ohlcv.close().centi(), 7_050_000);
    assert_eq!(bars.page(h_all, Some(before_nov6), 1).await.unwrap().bars[0].ohlcv.close().centi(), 7_020_000);
    assert_eq!(bars.page(h_reg, Some(before_nov6), 1).await.unwrap().bars[0].ohlcv.close().centi(), 6_950_000);
}

#[tokio::test(start_paused = true)]
async fn market_hub_filters_outside_session_trades_for_regular_combined_and_krx() {
    let day = KstDate::new(2026, 11, 9).unwrap();
    let at = |h, m, s| kst(day, h, m, s);
    let calls = Arc::new(Mutex::new(Vec::new()));
    let transport = Arc::new(RecordingTransport { calls });
    let clock = Clock::fake(at(8, 25, 0));
    let rest = KiwoomRest::new(transport, KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
    let symbols = directory();
    let bars = Arc::new(BarService::new(rest, symbols, clock.clone()));
    let (stream, _desired) = KiwoomStream::detached();
    let (events, rx) = mpsc::channel(64);
    let hub = MarketHub::spawn(bars, Arc::new(stream), rx, clock.clone());

    let outbox = Outbox::new();
    let conn = hub.connect(outbox.clone());
    let code = StockCode::parse("005930").unwrap();

    for (id, venue, period) in [
        ("c-m1", Venue::Combined, Period::M1),
        ("c-m60", Venue::Combined, Period::M60),
        ("c-day", Venue::Combined, Period::Day),
        ("k-m1", Venue::Krx, Period::M1),
        ("k-m60", Venue::Krx, Period::M60),
        ("k-day", Venue::Krx, Period::Day),
        ("n-m1", Venue::Nxt, Period::M1),
    ] {
        hub.subscribe(conn, SubId(id.into()), SeriesKey::new(Feed::Stock(code, venue), period, BarSession::Regular));
    }
    tokio::time::sleep(Duration::from_secs(10)).await;
    let _ = outbox.take(true);

    let send_trade = |h, m, s, price: u64, exchange| {
        let target = at(h, m, s);
        let delta = target.unix() - clock.now().unix();
        if delta > 0 {
            clock.jump(delta);
        }
        let tick = RealTick {
            symbol: Symbol::Stock(code),
            hhmmss: TimeOfDay::hms(h, m, s).unwrap(),
            price: Price::from_centi(price * 100).unwrap(),
            qty: Volume(1),
            exchange: Some(exchange),
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side: None,
        };
        events.try_send(StreamEvent::Tick { tick, received_at: target }).unwrap();
    };

    let bar_subs = |msgs: Vec<ServerMessage>| -> Vec<String> {
        msgs.into_iter()
            .filter_map(|m| match m {
                ServerMessage::Bar { sub, .. } => Some(sub),
                _ => None,
            })
            .collect()
    };

    send_trade(8, 30, 0, 69_000, Exchange::Nxt);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let early = bar_subs(outbox.take(true).messages);
    assert!(early.contains(&"n-m1".to_owned()));
    assert!(!early.iter().any(|s| s.starts_with("c-") || s.starts_with("k-")), "early: {early:?}");

    send_trade(15, 30, 0, 71_000, Exchange::Krx);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let close = bar_subs(outbox.take(true).messages);
    for expected in ["c-m1", "c-m60", "c-day", "k-m1", "k-m60", "k-day"] {
        assert!(close.contains(&expected.to_owned()), "missing {expected} in {close:?}");
    }

    send_trade(15, 35, 0, 72_000, Exchange::Krx);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let after = bar_subs(outbox.take(true).messages);
    assert!(!after.iter().any(|s| s.starts_with("c-") || s.starts_with("k-")), "after: {after:?}");

    send_trade(18, 0, 0, 73_000, Exchange::Nxt);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let evening = bar_subs(outbox.take(true).messages);
    assert!(evening.contains(&"n-m1".to_owned()), "evening: {evening:?}");
    assert!(!evening.iter().any(|s| s.starts_with("c-") || s.starts_with("k-")), "evening: {evening:?}");
}
