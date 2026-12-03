mod support;

use std::sync::Arc;

use contract::Broker;
use contract::feed::{FeedVenue, SourceState, ViDirection, ViMarket, ViRow};
use contract::ingest::{DemandKey, IngestEvent, MarketData};
use domain::{KstDate, KstTime, StockCode, Symbol, TimeOfDay, Venue, Volume};
use feed_ingest::broker::{BarWants, Normalizer, forward};
use feed_ingest::expected::NxtListing;
use feed_ingest::{BlockReason, IngestConfig, KeyName, KeyRole, KeySpec, SessionEvent, spawn};
use server::clock::Clock;
use server::market_source::stream::{
    self, AfterHoursTotals, BrokerEntry, BrokerSnapshot, DayTotals, Exchange, ExpectedQuote, RealProgramTrade, RealTick, StreamEvent,
};
use server::market_source::vi::{ViAlert, ViDirection as SourceViDirection, ViMarket as SourceViMarket, ViSignal};
use support::{BrokerFactory, Recording, empty_desired, kst, ms, plain_book, wanting, won_price};
use tokio::sync::{Notify, mpsc};
use tokio::time::{Duration, sleep};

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

#[tokio::test(start_paused = true)]
async fn live_triggers_vi_history_backfill_and_emits_reset_snapshot() {
    let (stream_tx, stream_rx) = mpsc::channel(16);
    let (events, mut received) = mpsc::channel(16);
    let backfill_alert = vi_alert("005930", SourceViMarket::Krx, (9, 10, 0), Some((9, 12, 0)));
    let stream = Arc::new(Recording::with_histories(empty_desired(), [Some(vec![backfill_alert])]));
    let task = forward(KeyName("live".into()), stream, stream_rx, events, Normalizer::default(), Arc::new(Notify::new()), Clock::frozen(kst(9, 30, 0)));

    stream_tx.send(StreamEvent::Live { since: kst(9, 30, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("live".into()), SessionEvent::Live)));
    assert_eq!(
        received.recv().await,
        Some((
            KeyName("live".into()),
            SessionEvent::Data(MarketData::Vi {
                reset: true,
                rows: vec![ViRow {
                    code: "005930".into(),
                    market: ViMarket::Krx,
                    active: false,
                    direction: Some(ViDirection::Up),
                    trigger_price: Some(88_100),
                    base: None,
                    triggered_at_ms: Some(ms(9, 10, 0)),
                    released_at_ms: Some(ms(9, 12, 0)),
                }],
            }),
        ))
    );

    drop(stream_tx);
    task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn vi_failover_moves_ownership_to_spare_and_emits_reset_snapshot_immediately() {
    let factory = BrokerFactory::with_clock(Clock::frozen(kst(9, 0, 0)));
    let (outlet, mut out) = mpsc::channel(64);
    let keys = vec![
        KeySpec { name: KeyName("live".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 200 },
        KeySpec { name: KeyName("spare".into()), broker: Broker::Kiwoom, role: KeyRole::Spare, capacity: 200 },
    ];
    let (_commands, _task) = spawn(IngestConfig::default(), keys, factory.clone(), outlet);
    sleep(Duration::from_millis(1)).await;

    assert_eq!(out.try_recv().unwrap(), IngestEvent::Data { data: MarketData::Vi { reset: true, rows: Vec::new() } });
    assert!(out.try_recv().is_err());

    let (live, _) = factory.lane("live");
    let (spare, _) = factory.lane("spare");
    let alert = vi_alert("005930", SourceViMarket::Krx, (10, 0, 0), None);
    let expected_row = ViRow {
        code: "005930".into(),
        market: ViMarket::Krx,
        active: true,
        direction: Some(ViDirection::Up),
        trigger_price: Some(88_100),
        base: Some(80_000),
        triggered_at_ms: Some(ms(10, 0, 0)),
        released_at_ms: None,
    };

    spare.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 0, 1) }).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert!(out.try_recv().is_err(), "VI 소유 키가 아니면 VI 이벤트를 통과시키지 않는다");

    live.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 0, 1) }).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert_eq!(out.try_recv().unwrap(), IngestEvent::Data { data: MarketData::Vi { reset: false, rows: vec![expected_row.clone()] } });

    live.send(StreamEvent::Halted).await.unwrap();
    sleep(Duration::from_millis(1)).await;
    assert_eq!(out.try_recv().unwrap(), IngestEvent::Source { key: DemandKey::vi(), state: SourceState::Interrupted });
    assert_eq!(out.try_recv().unwrap(), IngestEvent::Source { key: DemandKey::vi(), state: SourceState::Restored });
    assert_eq!(out.try_recv().unwrap(), IngestEvent::Data { data: MarketData::Vi { reset: true, rows: vec![expected_row] } });
}

#[tokio::test(start_paused = true)]
async fn forward_periodic_tick_expires_vi_and_resets_at_midnight_without_events() {
    let clock = Clock::frozen(kst(10, 0, 0));
    let (stream_tx, stream_rx) = mpsc::channel(16);
    let (events, mut received) = mpsc::channel(16);
    let stream = Arc::new(Recording::with_histories(empty_desired(), []));
    let task = forward(KeyName("live".into()), stream, stream_rx, events, Normalizer::default(), Arc::new(Notify::new()), clock.clone());

    let alert = vi_alert("005930", SourceViMarket::Krx, (10, 0, 0), None);
    stream_tx.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 0, 1) }).await.unwrap();
    let first = received.recv().await.unwrap();
    assert!(matches!(first, (_, SessionEvent::Data(MarketData::Vi { reset: false, ref rows })) if rows.len() == 1 && rows[0].active));

    clock.jump(301);
    let expired = received.recv().await.unwrap();
    assert!(matches!(expired, (_, SessionEvent::Data(MarketData::Vi { reset: false, ref rows })) if rows.len() == 1 && !rows[0].active));

    clock.jump(14 * 3600);
    let midnight = received.recv().await.unwrap();
    assert_eq!(midnight, (KeyName("live".into()), SessionEvent::Data(MarketData::Vi { reset: true, rows: Vec::new() })));

    drop(stream_tx);
    task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn vi_failover_settles_expired_and_previous_day_rows_before_snapshot() {
    let clock = Clock::frozen(kst(10, 0, 0));
    let factory = BrokerFactory::with_clock(clock.clone());
    let (outlet, mut out) = mpsc::channel(64);
    let keys = vec![
        KeySpec { name: KeyName("live".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 200 },
        KeySpec { name: KeyName("spare".into()), broker: Broker::Kiwoom, role: KeyRole::Spare, capacity: 200 },
    ];
    let (_commands, _task) = spawn(IngestConfig::default(), keys, factory.clone(), outlet);
    sleep(Duration::from_millis(1)).await;
    let _ = out.try_recv().unwrap();

    let (live, _) = factory.lane("live");
    let (spare, _) = factory.lane("spare");
    let alert = vi_alert("005930", SourceViMarket::Krx, (10, 0, 0), None);
    spare.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: kst(10, 0, 1) }).await.unwrap();
    sleep(Duration::from_millis(1)).await;

    clock.jump(301);
    live.send(StreamEvent::Halted).await.unwrap();
    sleep(Duration::from_millis(1)).await;

    let mut snapshots = Vec::new();
    while let Ok(event) = out.try_recv() {
        if let IngestEvent::Data { data: MarketData::Vi { reset: true, rows } } = event {
            snapshots.push(rows);
        }
    }
    let last = snapshots.last().expect("예비 키 승계 스냅샷이 와야 한다");
    assert_eq!(last.len(), 1);
    assert!(!last[0].active, "만료된 VI가 active:true로 되살아나면 안 된다");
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

#[tokio::test(start_paused = true)]
async fn forward_periodic_tick_clamps_clock_to_last_at_and_never_reverts_day_or_wipes_vi() {
    let day1_late = KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(23, 59, 50).unwrap());
    let day2 = KstDate::new(2026, 12, 1).unwrap();
    let day2_open = KstTime::from_kst_civil(day2, TimeOfDay::hms(9, 5, 1).unwrap());
    let clock = Clock::frozen(day1_late);
    let (stream_tx, stream_rx) = mpsc::channel(16);
    let (events, mut received) = mpsc::channel(16);
    let vi_snapshot = Arc::new(Notify::new());
    let stream = Arc::new(Recording::with_histories(empty_desired(), []));
    let task = forward(KeyName("live".into()), stream, stream_rx, events, Normalizer::default(), vi_snapshot.clone(), clock.clone());

    let alert = vi_alert("005930", SourceViMarket::Krx, (9, 5, 0), None);
    stream_tx.send(StreamEvent::Vi { signal: ViSignal::Alert(alert), received_at: day2_open }).await.unwrap();
    let first = received.recv().await.unwrap();
    assert!(matches!(first, (_, SessionEvent::Data(MarketData::Vi { reset: false, ref rows })) if rows.len() == 1 && rows[0].active));

    clock.jump(5);
    sleep(Duration::from_millis(10)).await;
    assert!(received.try_recv().is_err(), "시계가 전날이어도 5초 정산이 전날로 되돌리며 VI reset을 내면 안 된다");

    vi_snapshot.notify_one();
    let snap = received.recv().await.unwrap();
    assert!(matches!(snap, (_, SessionEvent::Data(MarketData::Vi { reset: true, ref rows })) if rows.len() == 1 && rows[0].code == "005930" && rows[0].active));

    drop(stream_tx);
    task.await.unwrap();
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
            day: Some(DayTotals { change_centi: 100, cumulative: Volume(10), traded_million_won: None }),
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

#[tokio::test(start_paused = true)]
async fn down_and_halted_forget_vi_history_so_reconnect_backfills_missed_vi() {
    let (stream_tx, stream_rx) = mpsc::channel(16);
    let (events, mut received) = mpsc::channel(16);
    let missed_during_down = vi_alert("005930", SourceViMarket::Krx, (10, 5, 0), None);
    let missed_during_halted = vi_alert("000660", SourceViMarket::Krx, (10, 8, 0), None);
    let stream = Arc::new(Recording::with_histories(
        empty_desired(),
        [Some(Vec::new()), Some(vec![missed_during_down]), Some(vec![missed_during_down, missed_during_halted])],
    ));
    let clock = Clock::frozen(kst(9, 30, 0));
    let task = forward(KeyName("spare".into()), stream.clone(), stream_rx, events, Normalizer::default(), Arc::new(Notify::new()), clock.clone());

    stream_tx.send(StreamEvent::Live { since: kst(9, 30, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Live)));
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Data(MarketData::Vi { reset: true, rows: Vec::new() }))));

    stream_tx.send(StreamEvent::Down { at: kst(10, 0, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Blocked(BlockReason::Disconnected))));
    assert_eq!(stream.forgotten_count(), 1);

    clock.jump(2160);
    stream_tx.send(StreamEvent::Live { since: kst(10, 6, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Live)));
    let after_down = received.recv().await.unwrap();
    assert!(matches!(after_down, (_, SessionEvent::Data(MarketData::Vi { reset: true, ref rows })) if rows.len() == 1 && rows[0].code == "005930"));

    stream_tx.send(StreamEvent::Halted).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Blocked(BlockReason::AuthBlocked))));
    assert_eq!(stream.forgotten_count(), 2);

    clock.jump(180);
    stream_tx.send(StreamEvent::Live { since: kst(10, 9, 0) }).await.unwrap();
    assert_eq!(received.recv().await, Some((KeyName("spare".into()), SessionEvent::Live)));
    let after_halted = received.recv().await.unwrap();
    assert!(matches!(after_halted, (_, SessionEvent::Data(MarketData::Vi { reset: true, ref rows })) if rows.iter().any(|row| row.code == "000660")));

    drop(stream_tx);
    task.await.unwrap();
}
