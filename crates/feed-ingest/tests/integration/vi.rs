use crate::support;

use contract::feed::{FeedVenue, ViDirection, ViMarket, ViRow};
use contract::ingest::MarketData;
use domain::{KstDate, KstTime, StockCode, Symbol, TimeOfDay, Venue, Volume};
use feed_ingest::broker::{BarWants, Normalizer};
use feed_ingest::expected::NxtListing;
use feed_ingest::SessionEvent;
use broker_io::market_source::stream::{
    self, AfterHoursTotals, BrokerEntry, BrokerSnapshot, DayTotals, Exchange, ExpectedQuote, RealProgramTrade, RealTick, StreamEvent,
};
use broker_io::market_source::vi::{ViAlert, ViDirection as SourceViDirection, ViMarket as SourceViMarket, ViSignal};
use support::{kst, ms, plain_book, wanting, won_price};

fn vi_alert(symbol: &str, market: SourceViMarket, triggered: (u32, u32, u32), released: Option<(u32, u32, u32)>) -> ViAlert {
    ViAlert {
        code: StockCode::parse(symbol).unwrap(),
        market,
        direction: Some(SourceViDirection::Up),
        trigger_price: Some(won_price(88_100)),
        static_base: Some(won_price(80_000)),
        triggered: TimeOfDay::hms(triggered.0, triggered.1, triggered.2).unwrap(),
        released: released.map(|(h, m, s)| TimeOfDay::hms(h, m, s).unwrap()),
    }
}

#[test]
fn vi_alerts_expiry_and_day_rollover_emit_updates_and_reset() {
    let mut normalizer = Normalizer::default();
    let trigger = vi_alert("005930", SourceViMarket::Krx, (10, 0, 0), None);
    let expected_active = ViRow {
        code: "005930".into(),
        market: ViMarket::Krx,
        active: true,
        direction: Some(ViDirection::Up),
        trigger_price: Some(88_100),
        base: Some(80_000),
        triggered_at_ms: Some(ms(10, 0, 0)),
        released_at_ms: None,
    };
    assert_eq!(
        normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(trigger), received_at: kst(10, 0, 1) }),
        vec![SessionEvent::Data(MarketData::Vi { reset: false, rows: vec![expected_active] })]
    );
    assert!(
        normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(trigger), received_at: kst(10, 0, 2) }).is_empty(),
        "중복 발동 알림은 다시 보내지 않는다"
    );

    let expired_events = normalizer.push(StreamEvent::AfterHours {
        totals: AfterHoursTotals {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(10, 5, 1).unwrap(),
            total_ask_qty: Volume(1),
            total_bid_qty: Volume(2),
        },
        received_at: kst(10, 5, 1),
    });
    assert_eq!(
        expired_events[0],
        SessionEvent::Data(MarketData::Vi {
            reset: false,
            rows: vec![ViRow {
                code: "005930".into(),
                market: ViMarket::Krx,
                active: false,
                direction: Some(ViDirection::Up),
                trigger_price: Some(88_100),
                base: None,
                triggered_at_ms: Some(ms(10, 0, 0)),
                released_at_ms: None,
            }],
        })
    );

    let next_day = KstTime::from_kst_civil(KstDate::new(2026, 12, 1).unwrap(), TimeOfDay::hms(9, 0, 1).unwrap());
    let rollover = normalizer.push(StreamEvent::Live { since: next_day });
    assert_eq!(
        rollover,
        vec![
            SessionEvent::Live,
            SessionEvent::Data(MarketData::Vi { reset: true, rows: Vec::new() }),
        ]
    );
}

#[test]
fn kst_day_rollover_clears_nxt_seen_so_delisted_stock_stops_routing_to_nxt() {
    let listing = NxtListing::default();
    let mut normalizer = Normalizer::new(BarWants::default(), listing.clone());

    let day1_nxt_tick = StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(10, 0, 0).unwrap(),
            price: won_price(71_500),
            qty: Volume(1),
            side: Some(stream::TradeSide::Buy),
            exchange: Some(Exchange::Nxt),
            strength_centi: None,
            same_time_ratio_centi: None,
            day: None,
        },
        received_at: kst(10, 0, 1),
    };
    let _ = normalizer.push(day1_nxt_tick);

    listing.replace(Vec::new());
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let day2_at = |h, m, s| KstTime::from_kst_civil(day2, TimeOfDay::hms(h, m, s).unwrap());
    let mut nxt_book = plain_book(Venue::Nxt, (15, 31, 0), None);
    if let StreamEvent::Book { ref mut received_at, ref mut book } = nxt_book {
        *received_at = day2_at(15, 31, 0);
        book.asks = [None; stream::BOOK_DEPTH];
    }
    let _ = normalizer.push(nxt_book);

    let expected = StreamEvent::Expected {
        quote: ExpectedQuote {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(15, 32, 0).unwrap(),
            price: won_price(71_600),
            change_centi: 0,
            expected_qty: Volume(50),
        },
        received_at: day2_at(15, 32, 0),
    };
    let events = normalizer.push(expected);
    assert!(
        !events.iter().any(|event| matches!(event, SessionEvent::Data(MarketData::Book { venue: FeedVenue::Nxt, .. }))),
        "전날 nxt_seen이 다음 날까지 남아 NXT로 라우팅되면 안 된다: {events:?}"
    );
}

#[test]
fn settle_monotonic_day_rollover_ignores_delayed_previous_day_events_and_keeps_day2_vi() {
    let mut normalizer = Normalizer::default();
    let day1_late = KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(23, 59, 59).unwrap());
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let day2_at = |h, m, s| KstTime::from_kst_civil(day2, TimeOfDay::hms(h, m, s).unwrap());

    assert_eq!(normalizer.settle(day2_at(9, 0, 1)), None);
    let day2_alert = vi_alert("005930", SourceViMarket::Krx, (9, 5, 0), None);
    let emitted = normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(day2_alert), received_at: day2_at(9, 5, 1) });
    assert!(matches!(&emitted[..], [SessionEvent::Data(MarketData::Vi { reset: false, rows })] if rows.len() == 1 && rows[0].active));

    let delayed_day1_alert = vi_alert("000660", SourceViMarket::Krx, (15, 20, 0), None);
    assert!(normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(delayed_day1_alert), received_at: day1_late }).is_empty());
    assert_eq!(normalizer.settle(day1_late), None);
    assert_eq!(normalizer.settle(day2_at(9, 5, 5)), None);

    let snapshot = normalizer.vi_snapshot(day2_at(9, 5, 6));
    assert!(
        matches!(snapshot, MarketData::Vi { reset: true, ref rows } if rows.len() == 1 && rows[0].code == "005930" && rows[0].active),
        "전날 지연 이벤트 뒤에도 2일차 VI 보드가 보존되어야 한다: {snapshot:?}"
    );
}

#[test]
fn delayed_previous_day_market_data_after_rollover_is_dropped_and_does_not_pollute_day2_bars_or_nxt() {
    let (_wants, mut normalizer) = wanting(&[("005930", FeedVenue::Combined)]);
    let samsung = Symbol::parse("005930").unwrap();
    let day1_late = KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(23, 59, 59).unwrap());
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let day2_at = |h, m, s| KstTime::from_kst_civil(day2, TimeOfDay::hms(h, m, s).unwrap());

    assert_eq!(normalizer.settle(day2_at(0, 0, 1)), None);

    let delayed_stock_tick = StreamEvent::Tick {
        tick: RealTick {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(23, 59, 59).unwrap(),
            price: won_price(71_500),
            qty: Volume(1),
            side: Some(stream::TradeSide::Buy),
            exchange: Some(Exchange::Nxt),
            strength_centi: None,
            same_time_ratio_centi: None,
            day: None,
        },
        received_at: day1_late,
    };
    let delayed_index_tick = StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("IDX:001").unwrap(),
            hhmmss: TimeOfDay::hms(23, 59, 59).unwrap(),
            price: won_price(2_500),
            qty: Volume(1),
            side: None,
            exchange: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            day: Some(DayTotals { change_centi: 100, cumulative: Volume(10), traded_million_won: None, open: None, high: None, low: None }),
        },
        received_at: day1_late,
    };
    let delayed_book = plain_book(Venue::Krx, (15, 29, 59), None);
    let delayed_program = StreamEvent::Program {
        row: RealProgramTrade {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(15, 29, 59).unwrap(),
            price: Some(won_price(71_500)),
            sell_qty: Volume(1),
            sell_amount_million_won: 1,
            buy_qty: Volume(2),
            buy_amount_million_won: 2,
            net_buy_qty: 1,
            net_buy_qty_change: 1,
            net_buy_amount_million_won: 1,
            net_buy_amount_change_million_won: 1,
        },
        received_at: day1_late,
    };
    let delayed_broker = StreamEvent::Broker {
        snapshot: BrokerSnapshot {
            symbol: samsung,
            sells: Vec::new(),
            buys: vec![BrokerEntry { member_code: "001".into(), member_name: "키움".into(), cumulative_qty: Volume(10), change_qty: 1 }],
            foreign_est_net_qty: None,
            foreign_est_net_change: None,
        },
        received_at: day1_late,
    };
    let delayed_after_hours = StreamEvent::AfterHours {
        totals: AfterHoursTotals {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(15, 59, 59).unwrap(),
            total_ask_qty: Volume(10),
            total_bid_qty: Volume(20),
        },
        received_at: day1_late,
    };

    for delayed in [delayed_stock_tick, delayed_index_tick, delayed_book, delayed_program, delayed_broker, delayed_after_hours] {
        assert!(normalizer.push(delayed).is_empty());
    }

    let day2_tick = StreamEvent::Tick {
        tick: RealTick {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(9, 0, 5).unwrap(),
            price: won_price(72_000),
            qty: Volume(3),
            side: Some(stream::TradeSide::Buy),
            exchange: Some(Exchange::Krx),
            strength_centi: None,
            same_time_ratio_centi: None,
            day: None,
        },
        received_at: day2_at(9, 0, 5),
    };
    let emitted = normalizer.push(day2_tick);
    let covered = emitted.iter().find_map(|event| match event {
        SessionEvent::Data(MarketData::Bars { venue: FeedVenue::Combined, bars, .. }) => Some(bars.covered_from_ms),
        _ => None,
    });
    assert_eq!(covered, Some(day2_at(9, 0, 5).unix() * 1000 + 1));

    let mut nxt_book = plain_book(Venue::Nxt, (15, 31, 0), None);
    if let StreamEvent::Book { ref mut received_at, ref mut book } = nxt_book {
        *received_at = day2_at(15, 31, 0);
        book.asks = [None; stream::BOOK_DEPTH];
    }
    let _ = normalizer.push(nxt_book);

    let expected = StreamEvent::Expected {
        quote: ExpectedQuote {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(15, 32, 0).unwrap(),
            price: won_price(72_100),
            change_centi: 0,
            expected_qty: Volume(50),
        },
        received_at: day2_at(15, 32, 0),
    };
    let events = normalizer.push(expected);
    assert!(
        !events.iter().any(|event| matches!(event, SessionEvent::Data(MarketData::Book { venue: FeedVenue::Nxt, .. }))),
        "자정 롤오버 뒤 도착한 전날 NXT 체결이 2일차 nxt_seen으로 누수되면 안 된다: {events:?}"
    );
}

