use crate::*;
use serde_json::json;
use std::collections::BTreeMap;

#[test]
fn bars_page_json_shape() {
    let page = BarsPage {
        symbol: SymbolCode("IDX:001".into()),
        venue: None,
        period: Period::Day,
        bars: vec![Bar { t: UnixSeconds(1_793_890_800), o: 5263.26, h: 5269.1, l: 4911.28, c: 5059.69, v: 323_267, a: None }],
        current: None,
        next_before: Some(UnixSeconds(1_793_890_800)),
        seq: None,
        provenance: BarsProvenance::default(),
    };
    assert_eq!(
        serde_json::to_value(&page).unwrap(),
        json!({
            "symbol": "IDX:001", "venue": null, "period": "D",
            "bars": [{"t": 1_793_890_800, "o": 5263.26, "h": 5269.1, "l": 4911.28, "c": 5059.69, "v": 323_267}],
            "current": null, "nextBefore": 1_793_890_800, "seq": null
        })
    );
}

#[test]
fn error_and_symbol_json_shape() {
    let err = ApiError {
        error: ApiErrorBody {
            code: ApiErrorCode::KiwoomUnavailable,
            message: "m".into(),
            reason: Some(ApiErrorReason::RateLimited),
            retry_at: Some(UnixSeconds(1_794_182_430)),
            manual_action_required: false,
            link_closure: LinkClosure::NotClosed,
        },
    };
    assert_eq!(
        serde_json::to_value(&err).unwrap(),
        json!({"error": {"code": "kiwoom_unavailable", "message": "m", "reason": "rate_limited", "retryAt": 1_794_182_430, "manualActionRequired": false}})
    );
    let info = SymbolInfo { code: SymbolCode("005935".into()), name: "삼성전자우".into(), kind: SymbolKind::Preferred, market: Market::Kospi, nxt_enabled: false, trading_halted: None, margin_rate: None };
    assert_eq!(
        serde_json::to_value(&info).unwrap(),
        json!({"code": "005935", "name": "삼성전자우", "kind": "preferred", "market": "kospi", "nxtEnabled": false})
    );
}

#[test]
fn layout_chart_feed_json_round_trips_existing_flat_fields() {
    let stock = domain::StockCode::parse("005930").unwrap();
    let index = domain::IndexCode::parse("001").unwrap();
    for (symbol, venue, expected) in [
        ("005930", Some("combined"), domain::Feed::Stock(stock, domain::Venue::Combined)),
        ("005930", Some("krx"), domain::Feed::Stock(stock, domain::Venue::Krx)),
        ("005930", Some("nxt"), domain::Feed::Stock(stock, domain::Venue::Nxt)),
        ("IDX:001", None, domain::Feed::Index(index)),
    ] {
        let body = json!({"id": "chart", "link": "a", "kind": "chart", "symbol": symbol, "venue": venue, "period": "5m", "chartSettings": {"future": [1, 2]}});
        let window: LayoutWindow = serde_json::from_value(body.clone()).unwrap();
        assert_eq!(window.content, WindowContent::Chart { feed: ChartFeed(expected), period: Period::M5, chart_settings: json!({"future": [1, 2]}) });
        assert_eq!(serde_json::to_value(window).unwrap(), body);
    }
    let window: LayoutWindow = serde_json::from_value(json!({"id": "chart", "kind": "chart", "symbol": "IDX:001", "period": "D", "chartSettings": {}})).unwrap();
    assert_eq!(serde_json::to_value(window).unwrap()["venue"], serde_json::Value::Null);
}

#[test]
fn link_colors_run_from_a_to_j_on_the_wire() {
    assert_eq!(serde_json::to_value(LinkColor::J).unwrap(), json!("j"));
    assert_eq!(serde_json::from_value::<LinkColor>(json!("j")).unwrap(), LinkColor::J);
    assert!(serde_json::from_value::<LinkColor>(json!("k")).is_err());
}

#[test]
fn layout_chart_feed_json_rejects_invalid_symbol_venue_combinations() {
    for (symbol, venue) in [
        ("005930", None),
        ("005930", Some(serde_json::Value::Null)),
        ("IDX:001", Some(json!("combined"))),
        ("IDX:001", Some(json!("krx"))),
        ("IDX:001", Some(json!("nxt"))),
        ("bad", Some(json!("krx"))),
        ("IDX:bad", None),
        ("005930", Some(json!("unknown"))),
    ] {
        let mut body = json!({"id": "chart", "kind": "chart", "symbol": symbol, "period": "D", "chartSettings": {}});
        if let Some(venue) = venue {
            body["venue"] = venue;
        }
        assert!(serde_json::from_value::<LayoutWindow>(body.clone()).is_err(), "{body}");
    }
}

#[test]
fn user_data_json_shape() {
    let body = json!({
        "id": "01900000-0000-7000-8000-000000000001", "name": "기본", "sync": {"scroll": false},
        "windows": [
            {"id": "cell-0", "link": "a", "kind": "chart", "symbol": "005930", "venue": "nxt", "period": "5m",
             "chartSettings": {"v": 1, "future": [1, 2]}},
            {"id": "watchlist", "link": null, "kind": "watchlist"}
        ],
        "placement": {"v": 1, "dock": null},
        "revision": 1_794_152_040_123_i64
    });
    let layout: LayoutInput = serde_json::from_value(body.clone()).unwrap();
    assert_eq!(layout.sync, LayoutSync { crosshair: true, scroll: false, crosshair_scope: CrosshairScope::All });
    assert_eq!(layout.windows[0].link, Some(LinkColor::A));
    let WindowContent::Chart { feed, chart_settings, .. } = &layout.windows[0].content else { panic!("{:?}", layout.windows[0]) };
    assert_eq!(feed.0, domain::Feed::Stock(domain::StockCode::parse("005930").unwrap(), domain::Venue::Nxt));
    assert_eq!(*chart_settings, json!({"v": 1, "future": [1, 2]}));
    assert_eq!(layout.windows[1].content, WindowContent::Watchlist { list: None, view: None, grid: None });
    assert_eq!(layout.revision, Revision(1_794_152_040_123), "Date.now() 크기의 ms도 정확히 받는다");
    let mut expected = body.clone();
    expected["sync"] = json!({"crosshair": true, "scroll": false, "crosshairScope": "all"});
    assert_eq!(serde_json::to_value(&layout).unwrap(), expected);
    for bad_id in ["", "a b", "창", &"x".repeat(65)] {
        let mut bad = body.clone();
        bad["windows"][1]["id"] = json!(bad_id);
        assert!(serde_json::from_value::<LayoutInput>(bad).is_err(), "{bad_id:?}");
    }
    let mut list = body.clone();
    list["placement"] = json!([]);
    assert!(serde_json::from_value::<LayoutInput>(list).is_err(), "배치는 객체여야 한다");

    let ui: UiState = serde_json::from_value(json!({"lastLayoutId": null, "theme": "light", "watchCollapsed": true})).unwrap();
    assert_eq!(serde_json::to_value(&ui).unwrap(), json!({"lastLayoutId": null, "theme": "light", "watchCollapsed": true}));

    let q = Quote {
        symbol: SymbolCode("005930".into()),
        price: 193_400.0,
        change: -8_100.0,
        change_rate: -4.02,
        volume: 56_147_847,
        t: UnixSeconds(1_794_131_999),
        source: QuoteSource::Polled,
        venue: Some(Venue::Krx),
        traded_million_won: None,
        open: None,
        high: None,
        low: None,
    };
    let q_json = json!({"symbol": "005930", "price": 193_400.0, "change": -8_100.0, "changeRate": -4.02,
               "volume": 56_147_847, "t": 1_794_131_999, "source": "polled", "venue": "krx"});
    assert_eq!(serde_json::to_value(&q).unwrap(), q_json);
    assert_eq!(serde_json::from_value::<Quote>(q_json).unwrap(), q);

    let q_ohlc = Quote { open: Some(195_000.0), high: Some(196_500.0), low: Some(192_800.0), ..q };
    let q_ohlc_json = json!({"symbol": "005930", "price": 193_400.0, "change": -8_100.0, "changeRate": -4.02,
               "volume": 56_147_847, "t": 1_794_131_999, "source": "polled", "venue": "krx",
               "open": 195_000.0, "high": 196_500.0, "low": 192_800.0});
    assert_eq!(serde_json::to_value(&q_ohlc).unwrap(), q_ohlc_json);
    assert_eq!(serde_json::from_value::<Quote>(q_ohlc_json).unwrap(), q_ohlc);
}

#[test]
fn websocket_message_json_shape() {
    let sub: ClientMessage = serde_json::from_value(json!({"type": "subscribe", "sub": "c0", "symbol": "005930", "venue": "krx", "period": "1m"})).unwrap();
    assert_eq!(sub, ClientMessage::Subscribe { sub: "c0".into(), symbol: SymbolCode("005930".into()), venue: Some(Venue::Krx), period: Period::M1, regular_hours: false });
    assert_eq!(serde_json::to_value(&sub).unwrap(), json!({"type": "subscribe", "sub": "c0", "symbol": "005930", "venue": "krx", "period": "1m"}));
    let reg_sub: ClientMessage = serde_json::from_value(json!({"type": "subscribe", "sub": "c1", "symbol": "005930", "venue": "combined", "period": "D", "regularHours": true})).unwrap();
    assert_eq!(reg_sub, ClientMessage::Subscribe { sub: "c1".into(), symbol: SymbolCode("005930".into()), venue: Some(Venue::Combined), period: Period::Day, regular_hours: true });
    assert_eq!(serde_json::to_value(&reg_sub).unwrap(), json!({"type": "subscribe", "sub": "c1", "symbol": "005930", "venue": "combined", "period": "D", "regularHours": true}));
    let feed: ClientMessage = serde_json::from_value(json!({"type": "subscribe_feed", "sub": "f0", "symbol": "005930", "kind": "trades", "venue": "krx"})).unwrap();
    assert_eq!(feed, ClientMessage::SubscribeFeed { sub: "f0".into(), symbol: SymbolCode("005930".into()), kind: FeedKind::Trades, venue: Some(Venue::Krx) });
    let unsub: ClientMessage = serde_json::from_value(json!({"type": "unsubscribe", "sub": "c0"})).unwrap();
    assert_eq!(unsub, ClientMessage::Unsubscribe { sub: "c0".into() });
    let watch: ClientMessage = serde_json::from_value(json!({"type": "watch", "symbols": ["005930", "IDX:001"]})).unwrap();
    assert_eq!(watch, ClientMessage::Watch { symbols: vec![SymbolCode("005930".into()), SymbolCode("IDX:001".into())], venue: None });
    let krx_watch: ClientMessage = serde_json::from_value(json!({"type": "watch", "symbols": ["005930"], "venue": "krx"})).unwrap();
    assert_eq!(krx_watch, ClientMessage::Watch { symbols: vec![SymbolCode("005930".into())], venue: Some(Venue::Krx) });
    let null_watch: ClientMessage = serde_json::from_value(json!({"type": "watch", "symbols": [], "venue": null})).unwrap();
    assert_eq!(null_watch, ClientMessage::Watch { symbols: vec![], venue: None });

    let status = ConnectionStatus { realtime: RealtimeState::Reconnecting, since: UnixSeconds(1_794_182_400), backfilling: true, market_closed_today: None };
    let bar = Bar { t: UnixSeconds(1_794_182_400), o: 1.0, h: 2.0, l: 1.0, c: 2.0, v: 3, a: None };
    let cases = [
        (
            ServerMessage::Hello { protocol: 1, server_time: UnixSeconds(5), status },
            json!({"type": "hello", "protocol": 1, "serverTime": 5, "status": {"realtime": "reconnecting", "since": 1_794_182_400, "backfilling": true}}),
        ),
        (ServerMessage::Subscribed { sub: "c0".into(), seq: 7, current: None }, json!({"type": "subscribed", "sub": "c0", "seq": 7, "current": null})),
        (ServerMessage::SubError { sub: "c0".into(), code: SubErrorCode::RealtimeLimit }, json!({"type": "sub_error", "sub": "c0", "code": "realtime_limit"})),
        (ServerMessage::FeedSubscribed { sub: "f0".into(), kind: FeedKind::Brokers }, json!({"type": "feed_subscribed", "sub": "f0", "kind": "brokers"})),
        (
            ServerMessage::FeedTrades { sub: "f0".into(), seq: 3, trades: vec![FeedTrade { t: UnixSeconds(5), price: 71_100.0, qty: -7, venue: Some(Venue::Nxt), strength: None, same_time_ratio: None, unsided: false }] },
            json!({"type": "feed_trades", "sub": "f0", "seq": 3, "trades": [{"t": 5, "price": 71100.0, "qty": -7, "venue": "nxt", "strength": null}]}),
        ),
        (
            ServerMessage::FeedTrades { sub: "f0".into(), seq: 4, trades: vec![FeedTrade { t: UnixSeconds(6), price: 71_100.0, qty: 9, venue: Some(Venue::Krx), strength: None, same_time_ratio: None, unsided: true }] },
            json!({"type": "feed_trades", "sub": "f0", "seq": 4, "trades": [{"t": 6, "price": 71100.0, "qty": 9, "venue": "krx", "strength": null, "unsided": true}]}),
        ),
        (ServerMessage::FeedLink { sub: "f0".into(), live: false, at: UnixSeconds(9) }, json!({"type": "feed_link", "sub": "f0", "live": false, "at": 9})),
        (
            ServerMessage::Confirmed { sub: "c0".into(), seq: 8, bar, incomplete: false },
            json!({"type": "confirmed", "sub": "c0", "seq": 8, "bar": {"t": 1_794_182_400, "o": 1.0, "h": 2.0, "l": 1.0, "c": 2.0, "v": 3}}),
        ),
        (
            ServerMessage::Confirmed { sub: "c0".into(), seq: 8, bar, incomplete: true },
            json!({"type": "confirmed", "sub": "c0", "seq": 8, "bar": {"t": 1_794_182_400, "o": 1.0, "h": 2.0, "l": 1.0, "c": 2.0, "v": 3}, "incomplete": true}),
        ),
        (
            ServerMessage::Reload { sub: "c0".into(), seq: 9, reason: ReloadReason::GapFilled, from: Some(UnixSeconds(4)) },
            json!({"type": "reload", "sub": "c0", "seq": 9, "reason": "gap_filled", "from": 4}),
        ),
        (
            ServerMessage::Reload { sub: "c0".into(), seq: 9, reason: ReloadReason::DailyReset, from: None },
            json!({"type": "reload", "sub": "c0", "seq": 9, "reason": "daily_reset", "from": null}),
        ),
        (
            ServerMessage::Quotes {
                venue: Venue::Nxt,
                quotes: vec![Quote {
                    symbol: SymbolCode("005930".into()),
                    price: 71_200.0,
                    change: 200.0,
                    change_rate: 0.5,
                    volume: 9,
                    t: UnixSeconds(4),
                    source: QuoteSource::Realtime,
                    venue: Some(Venue::Combined),
                    traded_million_won: None,
                    open: None,
                    high: None,
                    low: None,
                }],
            },
            json!({"type": "quotes", "venue": "nxt", "quotes": [{"symbol": "005930", "price": 71_200.0, "change": 200.0, "changeRate": 0.5, "volume": 9, "t": 4, "source": "realtime", "venue": "combined"}]}),
        ),
        (ServerMessage::WatchLimited { symbols: vec![SymbolCode("000660".into())] }, json!({"type": "watch_limited", "symbols": ["000660"]})),
        (ServerMessage::ViSnapshot { states: vec![] }, json!({"type": "vi_snapshot", "states": []})),
        (
            ServerMessage::ViUpdate {
                state: ViState {
                    symbol: SymbolCode("005930".into()),
                    market: ViMarket::Krx,
                    active: true,
                    direction: Some(ViDirection::Up),
                    trigger_price: Some(881_000.0),
                    base: None,
                    triggered_at: Some(UnixSeconds(4)),
                    released_at: None,
                },
            },
            json!({"type": "vi_update", "state": {"symbol": "005930", "market": "krx", "active": true, "direction": "up", "triggerPrice": 881_000.0, "base": null, "triggeredAt": 4, "releasedAt": null}}),
        ),
    ];
    for (msg, want) in cases {
        assert_eq!(serde_json::to_value(&msg).unwrap(), want);
    }
}

#[test]
fn rank_conditions_carry_a_whole_number_within_and_keep_their_json() {
    for (wire, by) in [("traded_value", ScreenRankBy::TradedValue), ("volume", ScreenRankBy::Volume), ("gain", ScreenRankBy::Gain), ("loss", ScreenRankBy::Loss)] {
        let sent = json!({"kind": "rank", "by": wire, "within": 50});
        let condition: Condition = serde_json::from_value(sent.clone()).unwrap();
        assert_eq!(condition, Condition::Rank { by, within: 50 });
        assert_eq!(serde_json::to_value(&condition).unwrap(), sent);
    }
    for within in [json!(-1), json!(1.5), json!(null), json!("50")] {
        assert!(serde_json::from_value::<Condition>(json!({"kind": "rank", "by": "volume", "within": within})).is_err(), "{within}");
    }
}

#[test]
fn price_compare_conditions_keep_their_json_and_previous_stays_apart_from_one_bar_ago() {
    let sent = |bar: serde_json::Value, test: serde_json::Value| json!({"kind": "price_compare", "period": "D", "recentBars": 1, "left": "close", "bar": bar, "right": "high", "test": test});
    let bars = [
        (PriceCompareBar::Same, json!({"kind": "same"})),
        (PriceCompareBar::Previous, json!({"kind": "previous"})),
        (PriceCompareBar::Ago { bars: 1 }, json!({"kind": "ago", "bars": 1})),
    ];
    let tests = [
        (PriceCompareTest::Above, json!({"kind": "above"})),
        (PriceCompareTest::AtLeast, json!({"kind": "at_least"})),
        (PriceCompareTest::Below, json!({"kind": "below"})),
        (PriceCompareTest::AtMost, json!({"kind": "at_most"})),
        (PriceCompareTest::Equal, json!({"kind": "equal"})),
        (PriceCompareTest::AboveBy { pct: 3.3 }, json!({"kind": "above_by", "pct": 3.3})),
        (PriceCompareTest::BelowBy { pct: 5.0 }, json!({"kind": "below_by", "pct": 5.0})),
    ];
    for (bar, sent_bar) in &bars {
        for (test, sent_test) in &tests {
            let wire = sent(sent_bar.clone(), sent_test.clone());
            let condition: Condition = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(condition, Condition::PriceCompare { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(1).unwrap(), left: PriceField::Close, bar: *bar, right: PriceField::High, test: *test });
            assert_eq!(serde_json::to_value(&condition).unwrap(), wire);
        }
    }
}

#[test]
fn custom_indicator_conditions_and_their_signals_json_shape() {
    let sent = json!({"kind": "custom_indicator", "period": "D", "recentBars": 3, "indicatorId": "I1",
                      "output": {"from": "variable", "name": "신호"}, "test": {"kind": "holds"}});
    let condition: Condition = serde_json::from_value(sent.clone()).unwrap();
    let output = |from, name: &str| IndicatorOutput { from, name: name.to_string() };
    assert_eq!(condition, Condition::CustomIndicator { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(3).unwrap(), indicator_id: "I1".into(), output: output(IndicatorOutputKind::Variable, "신호"), test: IndicatorTest::Holds, params: BTreeMap::new(), copied_from: None });
    assert_eq!(serde_json::to_value(&condition).unwrap(), sent);

    let original = json!({"kind": "new_high", "period": "D", "recentBars": 3, "field": "close", "n": 20});
    let mut copied = sent.clone();
    copied["copiedFrom"] = original.clone();
    let condition: Condition = serde_json::from_value(copied.clone()).unwrap();
    let Condition::CustomIndicator { copied_from, .. } = &condition else { panic!("내 지표 조건이 아니다") };
    assert_eq!(copied_from.as_deref(), Some(&serde_json::from_value::<Condition>(original).unwrap()));
    assert_eq!(serde_json::to_value(&condition).unwrap(), copied);

    let code = ConditionCode { source: "신호 = close > open\n".into(), output: output(IndicatorOutputKind::Variable, "신호") };
    let wire = json!({"source": "신호 = close > open\n", "output": {"from": "variable", "name": "신호"}});
    assert_eq!(serde_json::to_value(&code).unwrap(), wire);
    assert_eq!(serde_json::from_value::<ConditionCode>(wire).unwrap(), code);

    for (op, wire) in [(IndicatorCompare::CrossUp, "cross_up"), (IndicatorCompare::CrossDown, "cross_down"), (IndicatorCompare::Above, "above"), (IndicatorCompare::Below, "below")] {
        for (against, sent_against) in [
            (IndicatorOperand::Value { value: 70.5 }, json!({"kind": "value", "value": 70.5})),
            (IndicatorOperand::Output { output: output(IndicatorOutputKind::Plot, "기준선") }, json!({"kind": "output", "output": {"from": "plot", "name": "기준선"}})),
        ] {
            let sent = json!({"kind": "custom_indicator", "period": "5m", "recentBars": 1, "indicatorId": "I1", "output": {"from": "mark", "name": "위"},
                              "test": {"kind": "compare", "op": wire, "against": sent_against}, "params": {"n": 9.0, "#1": 2.5}});
            let condition = Condition::CustomIndicator { period: ScreenPeriod::M5, recent_bars: RecentBars::try_from(1).unwrap(), indicator_id: "I1".into(), output: output(IndicatorOutputKind::Mark, "위"), test: IndicatorTest::Compare { op, against }, params: BTreeMap::from([("n".to_string(), 9.0), ("#1".to_string(), 2.5)]), copied_from: None };
            assert_eq!(serde_json::from_value::<Condition>(sent.clone()).unwrap(), condition);
            assert_eq!(serde_json::to_value(&condition).unwrap(), sent);
        }
    }

    let day = KstDate(domain::KstDate::new(2026, 12, 3).unwrap());
    for (signal, sent) in [
        (ScreenerSignal { name: "신호".into(), period: ScreenPeriod::Day, date: day, at: None }, json!({"name": "신호", "period": "D", "date": "2026-12-03"})),
        (ScreenerSignal { name: "위".into(), period: ScreenPeriod::M5, date: day, at: Some(UnixSeconds(1_796_260_800)) }, json!({"name": "위", "period": "5m", "date": "2026-12-03", "at": 1_796_260_800})),
    ] {
        assert_eq!(serde_json::to_value(&signal).unwrap(), sent);
        assert_eq!(serde_json::from_value::<ScreenerSignal>(sent).unwrap(), signal);
    }
}

#[test]
fn screener_json_shape() {
    let every_kind = json!(["etf", "preferred", "reit", "spac", "managed", "investment_caution_alert", "investment_warning",
                            "investment_danger", "investment_caution", "short_term_overheated", "trading_halted"]);
    let sent = json!({"screens": [{"id": "S1", "name": "고가 200주", "markets": ["kosdaq"], "exclude": every_kind,
                                   "conditions": [{"kind": "new_high", "period": "W", "recentBars": 5, "field": "traded_value", "n": 200},
                                                  {"kind": "change", "period": "D", "recentBars": 1, "back": 20, "minPct": 30.0, "maxPct": null},
                                                  {"kind": "ichimoku", "period": "M", "recentBars": 1, "conversion": 9, "base": 26, "spanB": 52, "displacement": 26,
                                                   "test": {"kind": "cloud", "side": "above"}},
                                                  {"kind": "macd", "period": "D", "recentBars": 3, "fast": 12, "slow": 26, "signal": 9,
                                                   "test": {"kind": "zero_breakout", "direction": "down"}},
                                                  {"kind": "market_cap", "min": 300_000_000_000.0, "max": null},
                                                  {"kind": "volume_percent", "period": "D", "recentBars": 1, "minPct": 200.0}]}],
                      "revision": 1_794_152_040_123_i64});
    let screens: Screens = serde_json::from_value(sent.clone()).unwrap();
    let screen = &screens.screens[0];
    assert_eq!((screen.markets.as_slice(), screen.exclude.len()), ([Market::Kosdaq].as_slice(), 11));
    assert_eq!(screen.conditions[0], Condition::NewHigh { period: ScreenPeriod::Week, recent_bars: RecentBars::try_from(5).unwrap(), field: BarField::TradedValue, n: 200 });
    assert_eq!(screen.conditions[1], Condition::Change { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(1).unwrap(), back: 20, min_pct: Bound(Some(30.0)), max_pct: Bound(None) });
    assert_eq!(screen.conditions[4], Condition::MarketCap { min: Bound(Some(300_000_000_000.0)), max: Bound(None) });
    assert_eq!(screen.conditions[5], Condition::VolumePercent { period: ScreenPeriod::Day, recent_bars: RecentBars::try_from(1).unwrap(), min_pct: 200.0 });
    assert_eq!(serde_json::to_value(&screens).unwrap(), sent);

    let day = |y, m, d| KstDate(domain::KstDate::new(y, m, d).unwrap());
    let result = ScreenerResult {
        as_of: day(2026, 11, 10),
        collection_started_at: UnixSeconds(1),
        collection_completed_at: UnixSeconds(2),
        missing_summary: 3,
        universe: 3957,
        excluded: ScreenerExcluded { listed_too_short: 14, history_short: 120, unconfirmed: 2, minute_uncovered: 0 },
        minute_basis: None,
        rows: vec![ScreenerRow { symbol: SymbolCode("005930".into()), name: "삼성전자".into(), close: 193_400.0, change_rate: None, matched_date: day(2026, 11, 9), matched_at: None, latest_bar_date: day(2026, 11, 10), provisional: true, traded_million_won: None, program_net_million_won: None, whale_net_million_won: None, vi_count: None, ranks: BTreeMap::new(), signals: Vec::new(), matched_conditions: Vec::new() }],
    };
    let result_json = json!({"asOf": "2026-11-10", "collectionStartedAt": 1, "collectionCompletedAt": 2, "missingSummary": 3, "universe": 3957, "excluded": {"listedTooShort": 14, "historyShort": 120, "unconfirmed": 2},
                             "rows": [{"symbol": "005930", "name": "삼성전자", "close": 193_400.0, "changeRate": null, "matchedDate": "2026-11-09", "latestBarDate": "2026-11-10", "provisional": true}]});
    assert_eq!(serde_json::to_value(&result).unwrap(), result_json);
    assert_eq!(serde_json::from_value::<ScreenerResult>(result_json).unwrap(), result);

    let minute_screen: Screen = serde_json::from_value(json!({
        "id": "M1",
        "name": "5분봉 급증",
        "markets": [],
        "exclude": [],
        "minuteBars": "current",
        "conditions": [{"kind": "surge", "period": "5m", "recentBars": 2, "field": "volume", "n": 20, "times": 3.0}]
    })).unwrap();
    assert_eq!(minute_screen.minute_bars, MinuteBarMode::Current);
    assert_eq!(serde_json::to_value(&minute_screen).unwrap()["minuteBars"], json!("current"));

    let minute_result = ScreenerResult {
        as_of: day(2026, 12, 3),
        collection_started_at: UnixSeconds(1),
        collection_completed_at: UnixSeconds(2),
        missing_summary: 0,
        universe: 3960,
        excluded: ScreenerExcluded { listed_too_short: 0, history_short: 3, unconfirmed: 0, minute_uncovered: 1362 },
        minute_basis: Some(ScreenerMinuteBasis {
            session: MinuteSession::Open,
            periods: vec![MinutePeriodBasis { period: ScreenPeriod::M5, bar_start: UnixSeconds(1_796_260_800), confirmed: true }],
            quote_watermark: None,
        }),
        rows: vec![ScreenerRow {
            symbol: SymbolCode("005930".into()),
            name: "삼성전자".into(),
            close: 75_000.0,
            change_rate: Some(1.5),
            matched_date: day(2026, 12, 3),
            matched_at: Some(UnixSeconds(1_796_260_800)),
            latest_bar_date: day(2026, 12, 3),
            provisional: true,
            traded_million_won: Some(120_000),
            program_net_million_won: None,
            whale_net_million_won: None,
            vi_count: None,
            ranks: BTreeMap::from([(ScreenRankBy::TradedValue, 2), (ScreenRankBy::Gain, 14)]),
            signals: Vec::new(),
            matched_conditions: Vec::new(),
        }],
    };
    let minute_result_json = serde_json::to_value(&minute_result).unwrap();
    assert_eq!(minute_result_json["excluded"]["minuteUncovered"], json!(1362));
    assert_eq!(minute_result_json["minuteBasis"]["session"], json!("open"));
    assert_eq!(minute_result_json["minuteBasis"]["periods"][0]["period"], json!("5m"));
    assert_eq!(minute_result_json["rows"][0]["matchedAt"], json!(1_796_260_800));
    assert_eq!(minute_result_json["rows"][0]["ranks"], json!({"traded_value": 2, "gain": 14}));
    assert_eq!(serde_json::from_value::<ScreenerResult>(minute_result_json).unwrap(), minute_result);
    assert_eq!(serde_json::to_value(ApiErrorReason::MinuteUnavailable).unwrap(), json!("minute_unavailable"));

    let status = ScreenerStatus {
        last_day: None,
        need_day: Some(day(2026, 11, 10)),
        today_available: false,
        full_history: FullHistory { done: 0, total: 3960 },
        unconfirmed: 3,
        update: Some(ScreenerUpdate { phase: UpdatePhase::Recent, done: 12, total: 3960, error: None, full: false, origin: UpdateOrigin::Manual }),
        refetch: RefetchStatus::default(),
        writer: None,
    };
    assert_eq!(
        serde_json::to_value(&status).unwrap(),
        json!({"lastDay": null, "needDay": "2026-11-10", "todayAvailable": false, "fullHistory": {"done": 0, "total": 3960}, "unconfirmed": 3,
               "update": {"phase": "recent", "done": 12, "total": 3960, "error": null, "full": false, "origin": "manual"},
               "refetch": {"pendingCount": 0, "pendingSample": [], "fullRefetchPending": false, "autoRetryAt": null, "persistentMismatches": [], "persistentMismatchCount": 0}})
    );
    let copy_status = ScreenerStatus {
        writer: Some(ScreenerWriterStatus { state: ScreenerWriterState::NotRunning, at: Some(UnixSeconds(1_796_260_800)) }),
        ..status.clone()
    };
    let copy_json = serde_json::to_value(&copy_status).unwrap();
    assert_eq!(copy_json["writer"], json!({"state": "not_running", "at": 1_796_260_800}));
    assert_eq!(serde_json::from_value::<ScreenerStatus>(copy_json).unwrap(), copy_status);
    for (state, wire) in [
        (ScreenerWriterState::Ready, "ready"),
        (ScreenerWriterState::Stale, "stale"),
        (ScreenerWriterState::Updating, "updating"),
        (ScreenerWriterState::Failed, "failed"),
        (ScreenerWriterState::NotRunning, "not_running"),
    ] {
        assert_eq!(serde_json::to_value(state).unwrap(), json!(wire));
    }
    assert_eq!(serde_json::from_value::<ScreenerUpdateRequest>(json!({"full": true})).unwrap(), ScreenerUpdateRequest { full: true });
    for bad in ["20261110", "2026-1-10", "2026-02-30", "2026-11-10T00:00"] {
        assert!(serde_json::from_value::<KstDate>(json!(bad)).is_err(), "{bad}");
    }
}

#[test]
fn quarterly_and_yearly_bars_do_not_expand_screener_periods() {
    for period in ["1m", "3m", "5m", "10m", "15m", "30m", "60m", "D", "W", "M"] {
        assert!(serde_json::from_value::<ScreenPeriod>(json!(period)).is_ok(), "{period}");
    }
    for period in ["Q", "Y"] {
        assert!(serde_json::from_value::<Period>(json!(period)).is_ok());
        assert!(serde_json::from_value::<ScreenPeriod>(json!(period)).is_err());
    }
}

#[test]
fn period_wire_names_match_domain() {
    for p in domain::Period::ALL {
        let wire = serde_json::to_value(Period::from(p)).unwrap();
        assert_eq!(wire, json!(p.as_wire()));
        assert_eq!(domain::Period::from(serde_json::from_value::<Period>(wire).unwrap()), p);
    }
}

#[test]
fn news_window_and_dto_json_shape() {
    let default_win = LayoutWindow { id: WindowId::try_from("n1".to_string()).unwrap(), link: Some(LinkColor::A), content: WindowContent::News { scope: Some(NewsScope::Symbol), graph: None } };
    assert_eq!(serde_json::to_value(&default_win).unwrap(), json!({"id": "n1", "link": "a", "kind": "news"}));

    let none_win: LayoutWindow = serde_json::from_value(json!({"id": "n1", "link": null, "kind": "news"})).unwrap();
    assert_eq!(none_win.content, WindowContent::News { scope: None, graph: None });

    let all_win: LayoutWindow = serde_json::from_value(json!({"id": "n2", "link": null, "kind": "news", "scope": "all"})).unwrap();
    assert_eq!(all_win.content, WindowContent::News { scope: Some(NewsScope::All), graph: None });
    assert_eq!(serde_json::to_value(&all_win).unwrap(), json!({"id": "n2", "link": null, "kind": "news", "scope": "all"}));
    let related_win: LayoutWindow = serde_json::from_value(json!({"id": "n4", "link": null, "kind": "news", "scope": "related", "graph": true})).unwrap();
    assert_eq!(related_win.content, WindowContent::News { scope: Some(NewsScope::Related), graph: Some(true) });
    assert_eq!(serde_json::to_value(&related_win).unwrap(), json!({"id": "n4", "link": null, "kind": "news", "scope": "related", "graph": true}));
    assert!(serde_json::from_value::<LayoutWindow>(json!({"id": "n3", "link": null, "kind": "news", "scope": "sector"})).is_err());

    let page = NewsPage {
        items: vec![NewsItem {
            id: "20261117:00000001:24:02".into(),
            date: KstDate(domain::KstDate::new(2026, 11, 17).unwrap()),
            time: "09:15:30".into(),
            seq: "00000001".into(),
            press_code: "24".into(),
            category_code: "02".into(),
            press_name: "SyntheticPress".into(),
            title: "Synthetic headline".into(),
            symbols: vec!["005930".into()],
            symbol_name: Some("Alpha".into()),
        }],
        next_cursor: Some("abc:next".into()),
    };
    assert_eq!(serde_json::from_value::<NewsPage>(serde_json::to_value(&page).unwrap()).unwrap(), page);
}

#[test]
fn normal_order_window_json_shape() {
    let win = LayoutWindow { id: WindowId::try_from("no1".to_string()).unwrap(), link: Some(LinkColor::A), content: WindowContent::NormalOrder };
    assert_eq!(serde_json::to_value(&win).unwrap(), json!({"id": "no1", "link": "a", "kind": "normal_order"}));
    let decoded: LayoutWindow = serde_json::from_value(json!({"id": "no2", "link": null, "kind": "normal_order"})).unwrap();
    assert_eq!(decoded.content, WindowContent::NormalOrder);
}

#[test]
fn volume_pivot_breakout_options_round_trip_and_stay_backward_compatible() {
    let legacy = json!({"kind": "volume_pivot_breakout", "period": "D", "recentBars": 1, "n": 20});
    let parsed: Condition = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(
        parsed,
        Condition::VolumePivotBreakout {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(1).unwrap(),
            n: 20,
            streak: None,
            within: None,
            close_vs_pivot_min_pct: None,
            close_vs_pivot_max_pct: None,
        }
    );
    assert_eq!(serde_json::to_value(&parsed).unwrap(), legacy);

    let full = json!({
        "kind": "volume_pivot_breakout",
        "period": "D",
        "recentBars": 3,
        "n": 20,
        "streak": 2,
        "within": 10,
        "closeVsPivotMinPct": -2.5,
        "closeVsPivotMaxPct": 8.0
    });
    let parsed_full: Condition = serde_json::from_value(full.clone()).unwrap();
    assert_eq!(
        parsed_full,
        Condition::VolumePivotBreakout {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(3).unwrap(),
            n: 20,
            streak: Some(2),
            within: Some(10),
            close_vs_pivot_min_pct: Some(-2.5),
            close_vs_pivot_max_pct: Some(8.0),
        }
    );
    assert_eq!(serde_json::to_value(&parsed_full).unwrap(), full);
}

#[test]
fn screener_history_dtos_json_shape() {
    let day = |y, m, d| KstDate(domain::KstDate::new(y, m, d).unwrap());
    let screen = Screen {
        id: "S1".into(),
        name: "돌파".into(),
        markets: vec![Market::Kospi],
        exclude: vec![ExcludeKind::Etf],
        conditions: vec![Condition::VolumePivotBreakout {
            period: ScreenPeriod::Day,
            recent_bars: RecentBars::try_from(1).unwrap(),
            n: 20,
            streak: Some(2),
            within: None,
            close_vs_pivot_min_pct: None,
            close_vs_pivot_max_pct: None,
        }],
        minute_bars: MinuteBarMode::Confirmed,
        or_with_previous: vec![],
    };

    let req: ScreenerHistoryRequest = serde_json::from_value(json!({
        "screen": serde_json::to_value(&screen).unwrap(),
        "from": "2025-01-02",
        "to": "2026-12-18"
    })).unwrap();
    assert_eq!(req.sort, ScreenerHistorySort::DayDesc);
    assert_eq!(req.limit, None);

    for (variant, wire) in [
        (ScreenerHistorySort::DayDesc, "day_desc"),
        (ScreenerHistorySort::DayAsc, "day_asc"),
        (ScreenerHistorySort::ChangeRateDesc, "change_rate_desc"),
        (ScreenerHistorySort::ChangeRateAsc, "change_rate_asc"),
        (ScreenerHistorySort::CloseDesc, "close_desc"),
        (ScreenerHistorySort::CloseAsc, "close_asc"),
        (ScreenerHistorySort::TradedDesc, "traded_desc"),
        (ScreenerHistorySort::TradedAsc, "traded_asc"),
        (ScreenerHistorySort::NameAsc, "name_asc"),
        (ScreenerHistorySort::NameDesc, "name_desc"),
    ] {
        assert_eq!(serde_json::to_value(variant).unwrap(), json!(wire));
        assert_eq!(serde_json::from_value::<ScreenerHistorySort>(json!(wire)).unwrap(), variant);
    }

    let refusal_exclude = ScreenerHistoryRefusal {
        target: ScreenerHistoryRefusalTarget::Exclude { exclude: ExcludeKind::TradingHalted },
        reason: "거래정지 제외는 과거 실행에서 지원하지 않습니다".into(),
    };
    let refusal_cond = ScreenerHistoryRefusal {
        target: ScreenerHistoryRefusalTarget::Condition { index: 1 },
        reason: "시가총액 조건은 과거 실행에서 지원하지 않습니다".into(),
    };
    assert_eq!(
        serde_json::to_value(&refusal_exclude).unwrap(),
        json!({"target": {"kind": "exclude", "exclude": "trading_halted"}, "reason": "거래정지 제외는 과거 실행에서 지원하지 않습니다"})
    );
    assert_eq!(
        serde_json::to_value(&refusal_cond).unwrap(),
        json!({"target": {"kind": "condition", "index": 1}, "reason": "시가총액 조건은 과거 실행에서 지원하지 않습니다"})
    );

    let result = ScreenerHistoryResult {
        from: day(2025, 1, 2),
        to: day(2026, 12, 18),
        total: 1,
        symbols: 1,
        rows: vec![ScreenerHistoryRow {
            symbol: SymbolCode("005930".into()),
            name: "삼성전자".into(),
            day: day(2026, 5, 4),
            close: 75_000.0,
            change_rate: Some(2.5),
            traded_million_won: Some(150_000),
            signals: vec![],
            matched_conditions: Vec::new(),
        }],
        truncated: false,
        excluded: ScreenerHistoryExcluded {
            refused: vec![],
            no_data: 3,
            listed_too_short: 4,
            history_short: 5,
        },
        skipped_excludes: vec![],
        days: vec![ScreenerHistoryDay { day: day(2026, 5, 4), count: 1 }],
    };
    let result_json = serde_json::to_value(&result).unwrap();
    assert_eq!(
        result_json,
        json!({
            "from": "2025-01-02",
            "to": "2026-12-18",
            "total": 1,
            "symbols": 1,
            "rows": [{
                "symbol": "005930",
                "name": "삼성전자",
                "day": "2026-05-04",
                "close": 75_000.0,
                "changeRate": 2.5,
                "tradedMillionWon": 150_000
            }],
            "truncated": false,
            "excluded": {
                "refused": [],
                "noData": 3,
                "listedTooShort": 4,
                "historyShort": 5
            },
            "skippedExcludes": [],
            "days": [{"day": "2026-05-04", "count": 1}]
        })
    );
    assert_eq!(serde_json::from_value::<ScreenerHistoryResult>(result_json.clone()).unwrap(), result);

    let mut omitted_skipped = result_json;
    omitted_skipped.as_object_mut().unwrap().remove("skippedExcludes");
    assert_eq!(serde_json::from_value::<ScreenerHistoryResult>(omitted_skipped).unwrap(), result);

    let with_skipped = ScreenerHistoryResult {
        skipped_excludes: vec![ExcludeKind::Managed, ExcludeKind::TradingHalted],
        ..result
    };
    let with_skipped_json = serde_json::to_value(&with_skipped).unwrap();
    assert_eq!(with_skipped_json["skippedExcludes"], json!(["managed", "trading_halted"]));
    assert_eq!(serde_json::from_value::<ScreenerHistoryResult>(with_skipped_json).unwrap(), with_skipped);

    let refused = ScreenerHistoryRefused {
        error: ApiErrorBody {
            code: ApiErrorCode::BadRequest,
            message: "과거 실행 불가".into(),
            reason: Some(ApiErrorReason::Unsupported),
            retry_at: None,
            manual_action_required: false,
            link_closure: LinkClosure::NotClosed,
        },
        refused: vec![refusal_exclude, refusal_cond],
    };
    let refused_json = serde_json::to_value(&refused).unwrap();
    assert_eq!(serde_json::from_value::<ScreenerHistoryRefused>(refused_json).unwrap(), refused);
}

#[test]
fn palette_and_index_series_color_validation() {
    let hues = ["red", "orange", "yellow", "lime", "green", "teal", "sky", "blue", "purple", "pink"];
    let tones = ["strong", "base", "soft"];
    let mut valid_palette = Vec::new();
    for hue in hues {
        for tone in tones {
            valid_palette.push(format!("pal-{hue}-{tone}"));
        }
    }
    for step in 1..=10 {
        valid_palette.push(format!("pal-gray-{step}"));
    }
    assert_eq!(valid_palette.len(), 40);

    for color in &valid_palette {
        assert!(is_valid_palette_color(color), "{color}");
        assert!(is_valid_index_series_color(color), "{color}");
    }

    for non_palette_index_color in ["ind-1", "ind-24", "#000000", "#ff6b78", "#ABCDEF"] {
        assert!(!is_valid_palette_color(non_palette_index_color), "{non_palette_index_color}");
        assert!(is_valid_index_series_color(non_palette_index_color), "{non_palette_index_color}");
    }

    for invalid in [
        "",
        "pal",
        "pal-",
        "pal-red",
        "pal-red-",
        "pal-red-light",
        "pal-cyan-base",
        "pal-gray",
        "pal-gray-",
        "pal-gray-0",
        "pal-gray-01",
        "pal-gray-11",
        "pal-gray-base",
        "pal-red-1",
        "pal-red-base-1",
        "pal-gray-1-extra",
        "$pal-red-base",
        "$pal-gray-1",
        "PAL-red-base",
        "pal-Red-base",
        "pal-red-Base",
        " pal-red-base",
        "pal-red-base ",
    ] {
        assert!(!is_valid_palette_color(invalid), "{invalid}");
        assert!(!is_valid_index_series_color(invalid), "{invalid}");
    }
}

#[test]
fn day_level_color_accepts_palette_and_six_digit_hex_only() {
    let hues = ["red", "orange", "yellow", "lime", "green", "teal", "sky", "blue", "purple", "pink"];
    let tones = ["strong", "base", "soft"];
    let mut valid_palette = Vec::new();
    for hue in hues {
        for tone in tones {
            valid_palette.push(format!("pal-{hue}-{tone}"));
        }
    }
    for step in 1..=10 {
        valid_palette.push(format!("pal-gray-{step}"));
    }
    assert_eq!(valid_palette.len(), 40);

    for color in &valid_palette {
        assert!(is_valid_day_level_color(color), "{color}");
    }
    for hex in ["#000000", "#ffffff", "#FFFFFF", "#ff6b78", "#ABCDEF", "#0a1B2c"] {
        assert!(is_valid_day_level_color(hex), "{hex}");
    }
    for invalid in [
        "",
        "ind-1",
        "ind-24",
        "pal-gray-0",
        "pal-gray-11",
        "pal-red-light",
        "#fff",
        "#FFFF",
        "#1234567",
        "#GGGGGG",
        "ff6b78",
        "red",
        "rgb(255,0,0)",
    ] {
        assert!(!is_valid_day_level_color(invalid), "{invalid}");
    }
}

fn sample_day_levels() -> serde_json::Value {
    json!({
        "lines": {
            "todayOpen": {"on": true, "color": "pal-orange-base", "width": 1, "dash": "solid"},
            "todayHigh": {"on": true, "color": "pal-red-strong", "width": 2, "dash": "dashed"},
            "todayLow": {"on": true, "color": "pal-blue-soft", "width": 3, "dash": "dotted"},
            "prevOpen": {"on": false, "color": "pal-gray-5", "width": 4, "dash": "solid"},
            "prevHigh": {"on": false, "color": "#ff6b78", "width": 5, "dash": "dashed"},
            "prevLow": {"on": true, "color": "#ABCDEF", "width": 1, "dash": "dotted"},
            "prevBase": {"on": true, "color": "#000000", "width": 2, "dash": "solid"}
        },
        "showAxisLabels": true,
        "fitToScale": false
    })
}

#[test]
fn validate_chart_day_levels_accepts_valid_and_absent_shapes() {
    for absent in [
        json!({}),
        json!({"v": 1, "future": [1, 2]}),
        json!({"byPeriod": {"day": {"showVolume": true}, "minute": null}}),
        json!(null),
        json!([]),
        json!("legacy"),
    ] {
        assert!(validate_chart_day_levels(&absent).is_ok(), "{absent}");
    }

    assert!(validate_chart_day_levels(&json!({"dayLevels": sample_day_levels()})).is_ok());
    assert!(
        validate_chart_day_levels(&json!({
            "byPeriod": {
                "minute": {"dayLevels": sample_day_levels()},
                "day": {"v": 1}
            }
        }))
        .is_ok()
    );
    assert!(
        validate_chart_day_levels(&json!({
            "dayLevels": sample_day_levels(),
            "byPeriod": {"minute": {"dayLevels": sample_day_levels()}}
        }))
        .is_ok()
    );
}

#[test]
fn validate_chart_day_levels_rejects_malformed_shapes() {
    for bad_root in [json!(null), json!([]), json!(true), json!("off")] {
        assert!(validate_chart_day_levels(&json!({"dayLevels": bad_root})).is_err(), "{bad_root}");
    }

    let mut missing_show_axis = sample_day_levels();
    missing_show_axis.as_object_mut().unwrap().remove("showAxisLabels");
    assert!(validate_chart_day_levels(&json!({"dayLevels": missing_show_axis})).is_err());

    let mut missing_fit = sample_day_levels();
    missing_fit.as_object_mut().unwrap().remove("fitToScale");
    assert!(validate_chart_day_levels(&json!({"dayLevels": missing_fit})).is_err());

    let mut missing_lines = sample_day_levels();
    missing_lines.as_object_mut().unwrap().remove("lines");
    assert!(validate_chart_day_levels(&json!({"dayLevels": missing_lines})).is_err());

    let mut extra_root_key = sample_day_levels();
    extra_root_key["extra"] = json!(true);
    assert!(validate_chart_day_levels(&json!({"dayLevels": extra_root_key})).is_err());

    for bad_bool in [json!(1), json!("true"), json!(null)] {
        let mut bad_axis = sample_day_levels();
        bad_axis["showAxisLabels"] = bad_bool.clone();
        assert!(validate_chart_day_levels(&json!({"dayLevels": bad_axis})).is_err(), "{bad_bool}");

        let mut bad_fit = sample_day_levels();
        bad_fit["fitToScale"] = bad_bool.clone();
        assert!(validate_chart_day_levels(&json!({"dayLevels": bad_fit})).is_err(), "{bad_bool}");

        let mut bad_on = sample_day_levels();
        bad_on["lines"]["todayOpen"]["on"] = bad_bool.clone();
        assert!(validate_chart_day_levels(&json!({"dayLevels": bad_on})).is_err(), "{bad_bool}");
    }

    for key in ["todayOpen", "todayHigh", "todayLow", "prevOpen", "prevHigh", "prevLow", "prevBase"] {
        let mut missing_line = sample_day_levels();
        missing_line["lines"].as_object_mut().unwrap().remove(key);
        assert!(validate_chart_day_levels(&json!({"dayLevels": missing_line})).is_err(), "{key}");
    }

    let mut extra_line_key = sample_day_levels();
    extra_line_key["lines"]["extraLine"] = json!({"on": true, "color": "pal-red-base", "width": 1, "dash": "solid"});
    assert!(validate_chart_day_levels(&json!({"dayLevels": extra_line_key})).is_err());

    let mut extra_field = sample_day_levels();
    extra_field["lines"]["todayOpen"]["opacity"] = json!(0.5);
    assert!(validate_chart_day_levels(&json!({"dayLevels": extra_field})).is_err());

    for field in ["on", "color", "width", "dash"] {
        let mut missing_field = sample_day_levels();
        missing_field["lines"]["todayOpen"].as_object_mut().unwrap().remove(field);
        assert!(validate_chart_day_levels(&json!({"dayLevels": missing_field})).is_err(), "{field}");
    }

    for bad_color in [json!("ind-1"), json!("pal-gray-11"), json!("#fff"), json!("#GGGGGG"), json!("red"), json!(""), json!(123)] {
        let mut bad = sample_day_levels();
        bad["lines"]["todayHigh"]["color"] = bad_color.clone();
        assert!(validate_chart_day_levels(&json!({"dayLevels": bad})).is_err(), "{bad_color}");
    }

    for bad_width in [json!(0), json!(6), json!(-1), json!(1.5), json!(1.0), json!("2"), json!(true), json!(null)] {
        let mut bad = sample_day_levels();
        bad["lines"]["todayLow"]["width"] = bad_width.clone();
        assert!(validate_chart_day_levels(&json!({"dayLevels": bad})).is_err(), "{bad_width}");
    }

    for bad_dash in [json!("double"), json!(""), json!(1), json!(null)] {
        let mut bad = sample_day_levels();
        bad["lines"]["prevBase"]["dash"] = bad_dash.clone();
        assert!(validate_chart_day_levels(&json!({"dayLevels": bad})).is_err(), "{bad_dash}");
    }

    let mut bad_nested = sample_day_levels();
    bad_nested["lines"]["prevClose"] = bad_nested["lines"].as_object_mut().unwrap().remove("prevBase").unwrap();
    assert!(validate_chart_day_levels(&json!({"byPeriod": {"minute": {"dayLevels": bad_nested}}})).is_err());
}

#[test]
fn memo_icon_names_are_241_unique_strictly_sorted_and_validated() {
    assert_eq!(MEMO_ICON_NAMES.len(), 241);
    assert!(MEMO_ICON_NAMES.windows(2).all(|w| w[0] < w[1]));
    for name in MEMO_ICON_NAMES {
        assert!(name.len() <= 20, "{name}");
        assert!(is_valid_memo_icon(name), "{name}");
    }
    for kept in ["star", "flag", "eye", "clock", "pin", "ship", "heart", "check"] {
        assert!(is_valid_memo_icon(kept), "{kept}");
    }
    for invalid in ["", "bolt", "chip", "battery", "flask", "coin", "unknown", "STAR"] {
        assert!(!is_valid_memo_icon(invalid), "{invalid}");
    }
}

#[test]
fn memo_style_validators_effects_and_legacy_migrations() {
    for (variant, wire) in [
        (MemoEffect::Flat, "flat"),
        (MemoEffect::Fade, "fade"),
        (MemoEffect::Edge, "edge"),
        (MemoEffect::Line, "line"),
        (MemoEffect::Chip, "chip"),
        (MemoEffect::Sheen, "sheen"),
        (MemoEffect::Hatch, "hatch"),
        (MemoEffect::Quiet, "quiet"),
    ] {
        assert_eq!(serde_json::to_value(variant).unwrap(), json!(wire));
        assert_eq!(serde_json::from_value::<MemoEffect>(json!(wire)).unwrap(), variant);
    }
    assert!(serde_json::from_value::<MemoEffect>(json!("glow")).is_err());

    for valid in ["#000000", "#ffffff", "#ABCDEF", "#215FC4", "#a63685"] {
        assert!(is_valid_memo_color(valid), "{valid}");
    }
    for invalid in ["", "gray", "purple", "#fff", "#1234567", "#GGGGGG", "215FC4"] {
        assert!(!is_valid_memo_color(invalid), "{invalid}");
    }

    assert!(!is_valid_memo_opacity(0));
    assert!(!is_valid_memo_opacity(9));
    assert!(is_valid_memo_opacity(10));
    assert!(is_valid_memo_opacity(35));
    assert!(is_valid_memo_opacity(100));
    assert!(!is_valid_memo_opacity(101));

    for (legacy, expected) in [
        ("gray", "#6F7378"),
        ("yellow", "#776100"),
        ("orange", "#A44700"),
        ("green", "#00723A"),
        ("teal", "#007061"),
        ("purple", "#6D4EBF"),
        ("pink", "#A63685"),
    ] {
        assert_eq!(migrate_legacy_memo_color(legacy), Some(expected));
        assert!(is_valid_memo_color(expected));
    }
    assert_eq!(migrate_legacy_memo_color("#215FC4"), None);

    for (legacy, expected) in [
        ("bolt", "zap"),
        ("chip", "cpu"),
        ("battery", "battery-full"),
        ("flask", "flask-conical"),
        ("coin", "coins"),
    ] {
        assert_eq!(migrate_legacy_memo_icon(legacy), Some(expected));
        assert!(is_valid_memo_icon(expected));
    }
    assert_eq!(migrate_legacy_memo_icon("star"), None);

    let full = WatchGroup {
        id: "G1".into(),
        name: "반도체".into(),
        icon: Some("building-2".into()),
        color: Some("#215FC4".into()),
        opacity: Some(45),
        effect: Some(MemoEffect::Fade),
        icon_tint: Some(true),
        symbols: vec![SymbolCode("005930".into())],
    };
    let wire = json!({
        "id": "G1",
        "name": "반도체",
        "icon": "building-2",
        "color": "#215FC4",
        "opacity": 45,
        "effect": "fade",
        "iconTint": true,
        "symbols": ["005930"]
    });
    assert_eq!(serde_json::to_value(&full).unwrap(), wire);
    assert_eq!(serde_json::from_value::<WatchGroup>(wire).unwrap(), full);

    let minimal = WatchGroup {
        id: "G2".into(),
        name: String::new(),
        icon: None,
        color: None,
        opacity: None,
        effect: None,
        icon_tint: None,
        symbols: vec![],
    };
    assert_eq!(serde_json::to_value(&minimal).unwrap(), json!({"id": "G2", "name": "", "symbols": []}));

    let mut legacy_lists = Watchlists {
        lists: vec![Watchlist {
            id: "W1".into(),
            name: "기본".into(),
            symbols: vec![],
            groups: vec![WatchGroup {
                id: "G1".into(),
                name: "메모".into(),
                icon: Some("chip".into()),
                color: Some("purple".into()),
                opacity: None,
                effect: None,
                icon_tint: None,
                symbols: vec![],
            }],
        }],
        revision: Revision(1),
        version: Some(WATCHLISTS_CELL_LIST_VERSION),
    };
    migrate_legacy_watchlists(&mut legacy_lists);
    assert_eq!(legacy_lists.lists[0].groups[0].icon.as_deref(), Some("cpu"));
    assert_eq!(legacy_lists.lists[0].groups[0].color.as_deref(), Some("#6D4EBF"));
}

#[test]
fn quote_ratio_condition_json_shape_and_default_min_total_won() {
    let range_wire = json!({
        "kind": "quote_ratio",
        "period": "5m",
        "recentBars": 2,
        "test": {"kind": "range", "min": 1.5, "max": 3.0},
        "minTotalWon": 500_000_000
    });
    let range_parsed: Condition = serde_json::from_value(range_wire.clone()).unwrap();
    assert_eq!(
        range_parsed,
        Condition::QuoteRatio {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(2).unwrap(),
            test: QuoteRatioTest::Range { min: Bound(Some(1.5)), max: Bound(Some(3.0)) },
            min_total_won: Some(500_000_000),
            streak: None,
        }
    );
    let range_serialized = serde_json::to_value(&range_parsed).unwrap();
    assert_eq!(range_serialized, range_wire);
    assert!(range_serialized.get("streak").is_none());

    let breakout_omitted_min = json!({
        "kind": "quote_ratio",
        "period": "1m",
        "recentBars": 1,
        "test": {"kind": "breakout", "value": 2.0, "direction": "up"}
    });
    let breakout_parsed: Condition = serde_json::from_value(breakout_omitted_min).unwrap();
    assert_eq!(
        breakout_parsed,
        Condition::QuoteRatio {
            period: ScreenPeriod::M1,
            recent_bars: RecentBars::try_from(1).unwrap(),
            test: QuoteRatioTest::Breakout { value: 2.0, direction: Direction::Up },
            min_total_won: None,
            streak: None,
        }
    );
    let breakout_serialized = serde_json::to_value(&breakout_parsed).unwrap();
    assert_eq!(
        breakout_serialized,
        json!({
            "kind": "quote_ratio",
            "period": "1m",
            "recentBars": 1,
            "test": {"kind": "breakout", "value": 2.0, "direction": "up"},
            "minTotalWon": null
        })
    );
    assert!(breakout_serialized.get("streak").is_none());

    let breakout_with_streak = json!({
        "kind": "quote_ratio",
        "period": "5m",
        "recentBars": 2,
        "test": {"kind": "breakout", "value": 2.0, "direction": "up"},
        "minTotalWon": 100_000_000,
        "streak": 3
    });
    let streak_parsed: Condition = serde_json::from_value(breakout_with_streak.clone()).unwrap();
    assert_eq!(
        streak_parsed,
        Condition::QuoteRatio {
            period: ScreenPeriod::M5,
            recent_bars: RecentBars::try_from(2).unwrap(),
            test: QuoteRatioTest::Breakout { value: 2.0, direction: Direction::Up },
            min_total_won: Some(100_000_000),
            streak: Some(3),
        }
    );
    assert_eq!(serde_json::to_value(&streak_parsed).unwrap(), breakout_with_streak);
}

fn screen_joined_by(or_with_previous: serde_json::Value, conditions: usize) -> Screen {
    let condition = json!({ "kind": "market_cap", "min": 1.0, "max": null });
    let mut wire = json!({ "id": "S1", "name": "묶음", "markets": [], "exclude": [], "conditions": vec![condition; conditions] });
    if !or_with_previous.is_null() {
        wire["orWithPrevious"] = or_with_previous;
    }
    serde_json::from_value(wire).unwrap()
}

#[test]
fn a_screen_saved_before_or_groups_reads_as_all_and_writes_the_same_json() {
    let saved = json!({ "id": "S1", "name": "옛 조건식", "markets": ["kospi"], "exclude": ["etf"], "conditions": [{ "kind": "market_cap", "min": 1.0, "max": null }, { "kind": "rank", "by": "volume", "within": 10 }] });
    let screen: Screen = serde_json::from_value(saved.clone()).unwrap();
    assert_eq!(screen.clauses(), [0..1, 1..2]);
    assert_eq!(serde_json::to_value(&screen).unwrap(), saved);
}

#[test]
fn neighbouring_conditions_joined_by_or_form_one_clause() {
    assert_eq!(screen_joined_by(json!([1, 4, 5]), 6).clauses(), [0..2, 2..3, 3..6]);
    assert_eq!(screen_joined_by(json!(null), 0).clauses(), Vec::<std::ops::Range<usize>>::new());
    let grouped = screen_joined_by(json!([1]), 3);
    assert_eq!(serde_json::to_value(&grouped).unwrap()["orWithPrevious"], json!([1]));
}
