use crate::support;

use std::collections::BTreeSet;
use contract::{Broker, SymbolCode};
use contract::feed::{
    AfterHoursState, BookLevel, BookState, BrokerRow, ExpectedFill, FeedChannel, FeedVenue, IndexState, MAX_BROKER_CODE_BYTES, MAX_BROKER_NAME_BYTES, MAX_BROKER_ROWS, MinuteBar, MinuteBars,
    PrintVenue, ProgramRow, QuoteState, TradePrint, TradeSide, ViMarket, ViRow,
};
use contract::ingest::{DemandKey, MarketData};
use domain::{KstDate, KstTime, Price, Symbol, TimeOfDay, Venue, Volume};
use feed_ingest::broker::{BarWants, Normalizer, serves};
use feed_ingest::expected::NxtListing;
use feed_ingest::{BlockReason, SessionEvent};
use broker_io::market_source::stream::{
    self, AfterHoursTotals, BookSnapshot, BrokerEntry, BrokerSnapshot, DayTotals, Exchange, ExpectedTrade, RealProgramTrade, RealTick, StreamEvent,
};
use broker_io::market_source::vi::ViSignal;
use support::{kst, ms, plain_book, wanting, won_price};

fn code(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn demand(text: &str, channel: FeedChannel, venue: FeedVenue) -> DemandKey {
    DemandKey { symbol: code(text), channel, venue }
}

fn received_at() -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(9, 30, 2).unwrap())
}

fn tick(code: &str, won: u64, exchange: Option<Exchange>) -> StreamEvent {
    tick_at(code, won, 12, (9, 30, 1), exchange)
}

fn tick_at(code: &str, won: u64, qty: u64, (h, m, sec): (u32, u32, u32), exchange: Option<Exchange>) -> StreamEvent {
    StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse(code).unwrap(),
            hhmmss: TimeOfDay::hms(h, m, sec).unwrap(),
            price: Price::from_centi(won * 100).unwrap(),
            qty: Volume(qty),
            exchange,
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side: Some(stream::TradeSide::Sell),
        },
        received_at: received_at(),
    }
}

fn at_ms() -> i64 {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(9, 30, 1).unwrap()).unix() * 1000
}

#[test]
fn ticks_are_parsed_once_into_combined_and_exchange_prints_that_name_their_venue() {
    let print = TradePrint { at_ms: at_ms(), price: 71_500, quantity: 12, side: TradeSide::Sell, venue: PrintVenue::Nxt, strength_centi: None, same_time_ratio_centi: None };
    let minute = at_ms() - 1_000;
    let bars = MinuteBars { covered_from_ms: at_ms() + 1, bars: vec![MinuteBar { start_ms: minute, open: 71_500, high: 71_500, low: 71_500, close: 71_500, volume: 12 }] };
    assert_eq!(
        wanting(&[("005930", FeedVenue::Combined), ("005930", FeedVenue::Nxt)]).1.push(tick("005930", 71_500, Some(Exchange::Nxt))),
        vec![
            SessionEvent::Data(MarketData::Trades { symbol: code("005930"), venue: FeedVenue::Combined, prints: vec![print] }),
            SessionEvent::Data(MarketData::Bars { symbol: code("005930"), venue: FeedVenue::Combined, bars: bars.clone() }),
            SessionEvent::Data(MarketData::Trades { symbol: code("005930"), venue: FeedVenue::Nxt, prints: vec![print] }),
            SessionEvent::Data(MarketData::Bars { symbol: code("005930"), venue: FeedVenue::Nxt, bars }),
        ]
    );
    let unknown = wanting(&[("005930", FeedVenue::Combined)]).1.push(tick("005930", 71_500, None));
    assert_eq!(unknown.len(), 2);
    assert_eq!(Normalizer::default().push(tick("005930", 71_500, None)).len(), 1, "분봉 수요가 없으면 분봉을 만들지 않는다");
    assert!(matches!(&unknown[0], SessionEvent::Data(MarketData::Trades { prints, .. }) if prints[0].venue == PrintVenue::Unknown));
}

fn bar_of(events: &[SessionEvent], venue: FeedVenue) -> MinuteBars {
    events.iter().find_map(|event| match event {
        SessionEvent::Data(MarketData::Bars { venue: seen, bars, .. }) if *seen == venue => Some(bars.clone()),
        _ => None,
    }).unwrap()
}

#[test]
fn ticks_build_minute_bars_and_coverage_restarts_after_a_reconnect() {
    let (_wants, mut normalizer) = wanting(&[("005930", FeedVenue::Combined)]);
    let ms = |h: u32, m: u32, sec: u32| KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(h, m, sec).unwrap()).unix() * 1000;
    let first = bar_of(&normalizer.push(tick_at("005930", 71_500, 10, (9, 30, 5), None)), FeedVenue::Combined);
    assert_eq!(first.covered_from_ms, ms(9, 30, 5) + 1);
    let same = bar_of(&normalizer.push(tick_at("005930", 71_500, 10, (9, 30, 5), None)), FeedVenue::Combined);
    assert_eq!(same.bars, vec![MinuteBar { start_ms: ms(9, 30, 0), open: 71_500, high: 71_500, low: 71_500, close: 71_500, volume: 20 }]);
    normalizer.push(tick_at("005930", 71_900, 1, (9, 30, 30), None));
    let low = bar_of(&normalizer.push(tick_at("005930", 71_200, 2, (9, 30, 59), None)), FeedVenue::Combined);
    assert_eq!(low.bars, vec![MinuteBar { start_ms: ms(9, 30, 0), open: 71_500, high: 71_900, low: 71_200, close: 71_200, volume: 23 }]);
    let next = bar_of(&normalizer.push(tick_at("005930", 71_300, 4, (9, 31, 0), None)), FeedVenue::Combined);
    assert_eq!((next.covered_from_ms, next.bars), (ms(9, 30, 5) + 1, vec![MinuteBar { start_ms: ms(9, 31, 0), open: 71_300, high: 71_300, low: 71_300, close: 71_300, volume: 4 }]));
    let late = bar_of(&normalizer.push(tick_at("005930", 70_000, 4, (9, 30, 59), None)), FeedVenue::Combined);
    assert_eq!(late.bars, vec![MinuteBar { start_ms: ms(9, 30, 0), open: 71_500, high: 71_900, low: 70_000, close: 70_000, volume: 27 }], "늦게 온 체결은 직전 분봉에 더한다");
    assert!(normalizer.push(tick_at("005930", 70_000, 4, (9, 29, 50), None)).iter().all(|event| !matches!(event, SessionEvent::Data(MarketData::Bars { .. }))));
    normalizer.push(StreamEvent::Live { since: received_at() });
    let resumed = bar_of(&normalizer.push(tick_at("005930", 71_400, 1, (9, 33, 7), None)), FeedVenue::Combined);
    assert_eq!(resumed.covered_from_ms, ms(9, 33, 7) + 1);
}

#[test]
fn coverage_starts_when_bar_demand_starts_and_close_grace_ticks_join_the_last_minute() {
    let (wants, mut normalizer) = wanting(&[]);
    let ms = |h: u32, m: u32, sec: u32| KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(h, m, sec).unwrap()).unix() * 1000;
    normalizer.push(tick_at("005930", 71_500, 1, (9, 0, 0), None));
    let bars = DemandKey { symbol: code("005930"), channel: FeedChannel::Bars, venue: FeedVenue::Combined };
    wants.replace(&BTreeSet::from([bars.clone()]));
    let wanted = bar_of(&normalizer.push(tick_at("005930", 71_500, 1, (10, 31, 30), None)), FeedVenue::Combined);
    assert_eq!(wanted.covered_from_ms, ms(10, 31, 30) + 1);
    wants.replace(&BTreeSet::new());
    normalizer.push(tick_at("005930", 71_500, 1, (10, 40, 0), None));
    wants.replace(&BTreeSet::from([bars]));
    let again = bar_of(&normalizer.push(tick_at("005930", 71_500, 1, (19, 59, 30), None)), FeedVenue::Combined);
    assert_eq!(again.covered_from_ms, ms(19, 59, 30) + 1, "수요가 빠졌다 돌아오면 받기 시작 시각을 새로 잡는다");
    let grace = bar_of(&normalizer.push(tick_at("005930", 71_600, 3, (20, 0, 5), None)), FeedVenue::Combined);
    assert_eq!(grace.bars[0].start_ms, ms(19, 59, 0));
    assert_eq!(grace.bars[0].volume, 4);
}

#[test]
fn books_keep_their_venue_expected_fill_and_drop_empty_levels() {
    let level = |won: u64, qty: u64| Some(stream::BookLevel { price: Price::from_centi(won * 100).unwrap(), qty: Volume(qty) });
    let mut asks = [None; stream::BOOK_DEPTH];
    asks[0] = level(71_600, 300);
    asks[1] = level(71_700, 200);
    let mut bids = [None; stream::BOOK_DEPTH];
    bids[0] = level(71_500, 100);
    let book = BookSnapshot {
        symbol: Symbol::parse("005930").unwrap(),
        venue: Venue::Krx,
        hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
        asks,
        bids,
        total_ask_qty: Volume(500),
        total_bid_qty: Volume(100),
        expected: Some(ExpectedTrade { price: Price::from_centi(7_155_000).unwrap(), qty: Volume(321) }),
        extracted_range: None,
    };
    let state = BookState {
        at_ms: at_ms(),
        asks: vec![BookLevel { price: 71_600, quantity: 300 }, BookLevel { price: 71_700, quantity: 200 }],
        bids: vec![BookLevel { price: 71_500, quantity: 100 }],
        total_ask_quantity: 500,
        total_bid_quantity: 100,
        expected: Some(ExpectedFill { price: 71_550, quantity: 321 }),
        extracted_range: None,
    };
    assert_eq!(
        Normalizer::default().push(StreamEvent::Book { book: Box::new(book), received_at: received_at() }),
        vec![SessionEvent::Data(MarketData::Book { symbol: code("005930"), venue: FeedVenue::Krx, state })]
    );
}

#[test]
fn session_state_maps_to_live_and_block_reasons() {
    let mut normalizer = Normalizer::default();
    assert_eq!(normalizer.push(StreamEvent::Live { since: received_at() }), vec![SessionEvent::Live]);
    assert_eq!(normalizer.push(StreamEvent::Down { at: received_at() }), vec![SessionEvent::Blocked(BlockReason::Disconnected)]);
    assert_eq!(normalizer.push(StreamEvent::Halted), vec![SessionEvent::Blocked(BlockReason::AuthBlocked)]);
    assert_eq!(normalizer.push(StreamEvent::Idle), vec![]);
}

#[test]
fn brokers_serve_only_what_they_can_deliver() {
    let trades_krx = demand("005930", FeedChannel::Trades, FeedVenue::Krx);
    assert!(serves(Broker::Kiwoom, &trades_krx));
    assert!(!serves(Broker::Kis, &trades_krx), "한투 체결은 거래소별로 나뉘지 않는다");
    assert!(serves(Broker::Kis, &demand("005930", FeedChannel::Trades, FeedVenue::Combined)));
    assert!(serves(Broker::Kis, &demand("005930", FeedChannel::Book, FeedVenue::Nxt)));
    assert!(serves(Broker::Kiwoom, &demand("005930", FeedChannel::Quote, FeedVenue::Combined)));
    assert!(serves(Broker::Kiwoom, &demand("005930", FeedChannel::Quote, FeedVenue::Krx)));
    assert!(serves(Broker::Kiwoom, &demand("005930", FeedChannel::Quote, FeedVenue::Nxt)));
    assert!(!serves(Broker::Kis, &demand("005930", FeedChannel::Quote, FeedVenue::Combined)));
    assert!(!serves(Broker::Kis, &demand("005930", FeedChannel::Quote, FeedVenue::Krx)));
    assert!(!serves(Broker::Kis, &demand("005930", FeedChannel::Quote, FeedVenue::Nxt)));
    assert!(!serves(Broker::Kiwoom, &demand("IDX:001", FeedChannel::Quote, FeedVenue::Combined)));
    assert!(serves(Broker::Kis, &demand("005930", FeedChannel::Bars, FeedVenue::Combined)));
    assert!(!serves(Broker::Kis, &demand("005930", FeedChannel::Bars, FeedVenue::Krx)));
    assert!(serves(Broker::Kiwoom, &demand("005930", FeedChannel::Bars, FeedVenue::Nxt)));
    assert!(!serves(Broker::Kiwoom, &demand("IDX:001", FeedChannel::Trades, FeedVenue::Combined)), "지수 가격은 계약 단위(원)에 담기지 않는다");
    assert!(!serves(Broker::Kiwoom, &demand("ABCDEFG", FeedChannel::Trades, FeedVenue::Combined)));

    assert!(serves(Broker::Kiwoom, &demand("IDX:001", FeedChannel::Index, FeedVenue::Combined)));
    assert!(!serves(Broker::Kiwoom, &demand("IDX:001", FeedChannel::Index, FeedVenue::Krx)));
    assert!(!serves(Broker::Kis, &demand("IDX:001", FeedChannel::Index, FeedVenue::Combined)));
    assert!(!serves(Broker::Kiwoom, &demand("005930", FeedChannel::Index, FeedVenue::Combined)));

    for channel in [FeedChannel::Program, FeedChannel::Brokers, FeedChannel::AfterHours] {
        assert!(serves(Broker::Kiwoom, &demand("005930", channel, FeedVenue::Combined)));
        assert!(!serves(Broker::Kiwoom, &demand("005930", channel, FeedVenue::Krx)));
        assert!(!serves(Broker::Kiwoom, &demand("005930", channel, FeedVenue::Nxt)));
        assert!(!serves(Broker::Kis, &demand("005930", channel, FeedVenue::Combined)));
        assert!(!serves(Broker::Kiwoom, &demand("IDX:001", channel, FeedVenue::Combined)));
    }

    assert!(serves(Broker::Kiwoom, &DemandKey::vi()));
    assert!(!serves(Broker::Kis, &DemandKey::vi()));
    assert!(!serves(Broker::Kiwoom, &demand("VI:ALL", FeedChannel::Vi, FeedVenue::Krx)));
    assert!(!serves(Broker::Kiwoom, &demand("005930", FeedChannel::Vi, FeedVenue::Combined)));
}

fn expected_quote((h, m, sec): (u32, u32, u32), won: u64, qty: u64) -> StreamEvent {
    StreamEvent::Expected {
        quote: stream::ExpectedQuote { symbol: Symbol::parse("005930").unwrap(), hhmmss: TimeOfDay::hms(h, m, sec).unwrap(), price: won_price(won), change_centi: 0, expected_qty: Volume(qty) },
        received_at: kst(h, m, sec),
    }
}

#[test]
fn an_expected_price_of_the_day_before_is_dropped_once_the_day_has_rolled_over() {
    let mut normalizer = Normalizer::default();
    let expected_prices = |events: Vec<SessionEvent>| events.iter().filter(|event| matches!(event, SessionEvent::Data(MarketData::Expected { .. }))).count();
    assert_eq!(expected_prices(normalizer.push(expected_quote((15, 25, 0), 71_500, 40))), 1);
    let _ = normalizer.settle(KstTime::from_unix(kst(8, 0, 0).unix() + 86_400));
    assert_eq!(expected_prices(normalizer.push(expected_quote((15, 25, 1), 71_600, 40))), 0);
}

fn books(events: &[SessionEvent]) -> Vec<(FeedVenue, i64, Option<ExpectedFill>)> {
    events
        .iter()
        .filter_map(|event| match event {
            SessionEvent::Data(MarketData::Book { venue, state, .. }) => Some((*venue, state.at_ms, state.expected)),
            _ => None,
        })
        .collect()
}

#[test]
fn an_auction_expected_fill_refreshes_the_last_book_and_carries_into_later_books_until_the_auction_ends() {
    let mut normalizer = Normalizer::default();
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (8, 55, 0), None))), vec![(FeedVenue::Krx, ms(8, 55, 0), None)]);
    let fill = Some(ExpectedFill { price: 71_500, quantity: 40 });
    assert_eq!(books(&normalizer.push(expected_quote((8, 55, 5), 71_500, 40))), vec![(FeedVenue::Krx, ms(8, 55, 5), fill)], "책이 있는 칸만 다시 보낸다");
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (8, 55, 10), None))), vec![(FeedVenue::Krx, ms(8, 55, 10), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Combined, (8, 55, 11), None))), vec![(FeedVenue::Combined, ms(8, 55, 11), fill)], "NXT가 아니면 통합 칸도 같은 예상 체결을 쓴다");
    assert_eq!(books(&normalizer.push(plain_book(Venue::Nxt, (8, 55, 20), None))), vec![(FeedVenue::Nxt, ms(8, 55, 20), None)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (9, 0, 5), None))), vec![(FeedVenue::Krx, ms(9, 0, 5), None)], "동시호가가 끝나면 잇지 않는다");
}

#[test]
fn closing_auction_expected_carries_past_1530_until_krx_fill_for_krx_only_and_nxt() {
    let krx_tick = |hms: (u32, u32, u32), won: u64| {
        let mut event = tick_at("005930", won, 100, hms, Some(Exchange::Krx));
        if let StreamEvent::Tick { received_at, .. } = &mut event {
            *received_at = kst(hms.0, hms.1, hms.2);
        }
        event
    };

    let mut krx_only = Normalizer::default();
    krx_only.push(plain_book(Venue::Krx, (15, 29, 55), None));
    let tail_fill = Some(ExpectedFill { price: 71_000, quantity: 300 });
    assert_eq!(books(&krx_only.push(expected_quote((15, 30, 10), 71_000, 300))), vec![(FeedVenue::Krx, ms(15, 30, 10), tail_fill)]);
    assert_eq!(books(&krx_only.push(plain_book(Venue::Krx, (15, 30, 15), None))), vec![(FeedVenue::Krx, ms(15, 30, 15), tail_fill)]);
    krx_only.push(krx_tick((15, 30, 20), 71_000));
    assert_eq!(books(&krx_only.push(plain_book(Venue::Krx, (15, 30, 21), None))), vec![(FeedVenue::Krx, ms(15, 30, 21), None)]);
    assert!(books(&krx_only.push(expected_quote((15, 30, 25), 71_200, 50))).is_empty());

    let listing = NxtListing::default();
    listing.replace([domain::StockCode::parse("005930").unwrap()]);
    let mut nxt = Normalizer::new(BarWants::default(), listing.clone());
    nxt.push(plain_book(Venue::Combined, (15, 29, 55), None));
    nxt.push(plain_book(Venue::Krx, (15, 29, 55), None));
    nxt.push(plain_book(Venue::Nxt, (15, 30, 5), None));
    assert_eq!(
        books(&nxt.push(expected_quote((15, 30, 10), 71_000, 300))),
        vec![(FeedVenue::Combined, ms(15, 30, 10), tail_fill), (FeedVenue::Krx, ms(15, 30, 10), tail_fill)]
    );
    assert_eq!(books(&nxt.push(plain_book(Venue::Combined, (15, 30, 15), None))), vec![(FeedVenue::Combined, ms(15, 30, 15), tail_fill)]);
    assert_eq!(books(&nxt.push(plain_book(Venue::Krx, (15, 30, 15), None))), vec![(FeedVenue::Krx, ms(15, 30, 15), tail_fill)]);
    assert_eq!(books(&nxt.push(plain_book(Venue::Nxt, (15, 30, 15), None))), vec![(FeedVenue::Nxt, ms(15, 30, 15), None)]);
    nxt.push(krx_tick((15, 30, 20), 71_000));
    assert_eq!(books(&nxt.push(plain_book(Venue::Combined, (15, 30, 21), None))), vec![(FeedVenue::Combined, ms(15, 30, 21), None)]);
    assert_eq!(books(&nxt.push(plain_book(Venue::Krx, (15, 30, 21), None))), vec![(FeedVenue::Krx, ms(15, 30, 21), None)]);
    let after_fill = Some(ExpectedFill { price: 71_200, quantity: 50 });
    assert_eq!(
        books(&nxt.push(expected_quote((15, 30, 25), 71_200, 50))),
        vec![(FeedVenue::Combined, ms(15, 30, 25), after_fill), (FeedVenue::Nxt, ms(15, 30, 25), after_fill)]
    );
    assert_eq!(books(&nxt.push(plain_book(Venue::Combined, (15, 30, 30), None))), vec![(FeedVenue::Combined, ms(15, 30, 30), after_fill)]);
    assert_eq!(books(&nxt.push(plain_book(Venue::Nxt, (15, 30, 30), None))), vec![(FeedVenue::Nxt, ms(15, 30, 30), after_fill)]);
    assert_eq!(books(&nxt.push(plain_book(Venue::Krx, (15, 30, 30), None))), vec![(FeedVenue::Krx, ms(15, 30, 30), None)]);

    let mut vi_ext = Normalizer::new(BarWants::default(), listing);
    let vi_alert = |released: Option<TimeOfDay>| broker_io::market_source::vi::ViAlert {
        code: domain::StockCode::parse("005930").unwrap(),
        market: broker_io::market_source::vi::ViMarket::Krx,
        direction: None,
        trigger_price: Some(won_price(71_500)),
        static_base: Some(won_price(70_000)),
        triggered: TimeOfDay::hms(15, 30, 15).unwrap(),
        released,
    };
    vi_ext.push(StreamEvent::Vi { signal: ViSignal::Alert(vi_alert(None)), received_at: kst(15, 30, 15) });
    vi_ext.push(plain_book(Venue::Krx, (15, 30, 16), None));
    vi_ext.push(plain_book(Venue::Combined, (15, 30, 16), None));
    vi_ext.push(plain_book(Venue::Nxt, (15, 30, 16), None));
    let ext_fill = Some(ExpectedFill { price: 71_600, quantity: 80 });
    assert_eq!(
        books(&vi_ext.push(expected_quote((15, 31, 30), 71_600, 80))),
        vec![(FeedVenue::Combined, ms(15, 31, 30), ext_fill), (FeedVenue::Krx, ms(15, 31, 30), ext_fill)]
    );
    vi_ext.push(StreamEvent::Vi { signal: ViSignal::Alert(vi_alert(TimeOfDay::hms(15, 32, 40))), received_at: kst(15, 32, 40) });
    vi_ext.push(krx_tick((15, 32, 40), 71_600));
    assert_eq!(books(&vi_ext.push(plain_book(Venue::Krx, (15, 32, 45), None))), vec![(FeedVenue::Krx, ms(15, 32, 45), None)]);

    let mut unfilled = Normalizer::default();
    unfilled.push(plain_book(Venue::Krx, (15, 32, 50), None));
    let cap_fill = Some(ExpectedFill { price: 71_000, quantity: 100 });
    assert_eq!(books(&unfilled.push(expected_quote((15, 32, 59), 71_000, 100))), vec![(FeedVenue::Krx, ms(15, 32, 59), cap_fill)]);
    assert_eq!(books(&unfilled.push(plain_book(Venue::Krx, (15, 33, 0), None))), vec![(FeedVenue::Krx, ms(15, 33, 0), None)]);
    assert!(books(&unfilled.push(expected_quote((15, 33, 1), 71_050, 100))).is_empty());
}

#[test]
fn during_a_vi_the_book_expected_fill_carries_until_the_vi_is_released() {
    let mut normalizer = Normalizer::default();
    let alert = |released: Option<TimeOfDay>| broker_io::market_source::vi::ViAlert {
        code: domain::StockCode::parse("005930").unwrap(),
        market: broker_io::market_source::vi::ViMarket::Krx,
        direction: None,
        trigger_price: None,
        static_base: None,
        triggered: TimeOfDay::hms(10, 0, 0).unwrap(),
        released,
    };
    assert_eq!(
        normalizer.push(StreamEvent::Vi { signal: ViSignal::Alert(alert(None)), received_at: kst(10, 0, 1) }),
        vec![SessionEvent::Data(MarketData::Vi {
            reset: false,
            rows: vec![ViRow {
                code: "005930".into(),
                market: ViMarket::Krx,
                active: true,
                direction: None,
                trigger_price: None,
                base: None,
                triggered_at_ms: Some(ms(10, 0, 0)),
                released_at_ms: None,
            }],
        })]
    );
    let fill = Some(ExpectedFill { price: 72_000, quantity: 7 });
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (10, 0, 2), Some((72_000, 7))))), vec![(FeedVenue::Krx, ms(10, 0, 2), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (10, 0, 3), None))), vec![(FeedVenue::Krx, ms(10, 0, 3), fill)]);
    normalizer.push(StreamEvent::Vi { signal: broker_io::market_source::vi::ViSignal::Alert(alert(TimeOfDay::hms(10, 2, 0))), received_at: kst(10, 2, 0) });
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (10, 2, 1), None))), vec![(FeedVenue::Krx, ms(10, 2, 1), None)]);
}

#[test]
fn outside_an_auction_or_vi_a_book_expected_fill_is_not_carried() {
    let mut normalizer = Normalizer::default();
    normalizer.push(plain_book(Venue::Krx, (10, 0, 2), Some((72_000, 7))));
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (10, 0, 3), None))), vec![(FeedVenue::Krx, ms(10, 0, 3), None)]);
    assert!(books(&normalizer.push(expected_quote((10, 0, 4), 72_000, 7))).is_empty(), "동시호가·VI가 아니면 지난 호가를 다시 보내지 않는다");
}

#[test]
fn a_reconnect_drops_the_cached_book_so_an_expected_fill_does_not_resend_old_levels() {
    let mut normalizer = Normalizer::default();
    normalizer.push(plain_book(Venue::Krx, (15, 20, 30), None));
    normalizer.push(expected_quote((15, 20, 40), 69_000, 2));
    normalizer.push(StreamEvent::Live { since: kst(15, 21, 0) });
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (15, 21, 1), None))), vec![(FeedVenue::Krx, ms(15, 21, 1), None)], "재접속 전 예상 체결은 잊는다");
    normalizer.push(StreamEvent::Down { at: kst(15, 21, 2) });
    assert!(books(&normalizer.push(expected_quote((15, 21, 5), 70_000, 9))).is_empty(), "재접속 전 호가를 다시 보내지 않는다");
    let fill = Some(ExpectedFill { price: 70_000, quantity: 9 });
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (15, 21, 15), None))), vec![(FeedVenue::Krx, ms(15, 21, 15), fill)]);
}

#[test]
fn an_expected_quote_during_a_vi_refreshes_the_book_and_the_vi_lapses_after_its_limit() {
    let mut normalizer = Normalizer::default();
    let alert = broker_io::market_source::vi::ViAlert {
        code: domain::StockCode::parse("005930").unwrap(),
        market: broker_io::market_source::vi::ViMarket::Krx,
        direction: None,
        trigger_price: None,
        static_base: None,
        triggered: TimeOfDay::hms(11, 0, 0).unwrap(),
        released: None,
    };
    normalizer.push(StreamEvent::Vi { signal: broker_io::market_source::vi::ViSignal::Alert(alert), received_at: kst(11, 0, 1) });
    normalizer.push(plain_book(Venue::Krx, (11, 0, 2), None));
    let fill = Some(ExpectedFill { price: 73_000, quantity: 5 });
    assert_eq!(books(&normalizer.push(expected_quote((11, 0, 3), 73_000, 5))), vec![(FeedVenue::Krx, ms(11, 0, 3), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (11, 4, 0), None))), vec![(FeedVenue::Krx, ms(11, 4, 0), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Krx, (11, 5, 1), None))), vec![(FeedVenue::Krx, ms(11, 5, 1), None)], "5분이 지나면 VI가 끝난 것으로 본다");
}

#[test]
fn an_nxt_tick_marks_the_symbol_as_nxt_listed_but_an_empty_nxt_book_does_not() {
    let mut empty = Normalizer::default();
    let mut blank = plain_book(Venue::Nxt, (15, 34, 0), None);
    if let StreamEvent::Book { book, .. } = &mut blank {
        book.asks = [None; stream::BOOK_DEPTH];
    }
    empty.push(blank);
    empty.push(plain_book(Venue::Krx, (15, 34, 1), None));
    assert!(books(&empty.push(expected_quote((15, 34, 5), 70_900, 3))).is_empty(), "NXT 종목이 아니면 NXT 칸을 움직이지 않는다");

    let mut seen = Normalizer::default();
    let mut nxt_tick = tick_at("005930", 70_900, 1, (15, 33, 59), Some(Exchange::Nxt));
    if let StreamEvent::Tick { received_at, .. } = &mut nxt_tick {
        *received_at = kst(15, 34, 0);
    }
    seen.push(nxt_tick);
    seen.push(plain_book(Venue::Nxt, (15, 34, 1), None));
    seen.push(plain_book(Venue::Krx, (15, 34, 1), None));
    assert_eq!(books(&seen.push(expected_quote((15, 34, 5), 70_900, 3))).into_iter().map(|(venue, _, _)| venue).collect::<Vec<_>>(), vec![FeedVenue::Nxt]);
}

#[test]
fn an_nxt_listed_symbol_sends_the_after_market_expected_fill_to_its_nxt_book() {
    let listing = NxtListing::default();
    listing.replace([domain::StockCode::parse("005930").unwrap()]);
    let mut normalizer = Normalizer::new(BarWants::default(), listing);
    normalizer.push(plain_book(Venue::Nxt, (15, 34, 0), None));
    normalizer.push(plain_book(Venue::Krx, (15, 34, 0), None));
    let fill = Some(ExpectedFill { price: 70_900, quantity: 3 });
    assert_eq!(books(&normalizer.push(expected_quote((15, 34, 5), 70_900, 3))), vec![(FeedVenue::Nxt, ms(15, 34, 5), fill)]);
    assert_eq!(books(&normalizer.push(plain_book(Venue::Nxt, (15, 34, 9), None))), vec![(FeedVenue::Nxt, ms(15, 34, 9), fill)]);
}

#[test]
fn index_ticks_normalize_to_index_state_without_trades_or_bars() {
    let (_wants, mut normalizer) = wanting(&[("IDX:001", FeedVenue::Combined)]);
    let with_day = StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("IDX:001").unwrap(),
            hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
            price: Price::from_centi(260_155).unwrap(),
            qty: Volume(120),
            exchange: None,
            day: Some(DayTotals { change_centi: -1_234, cumulative: Volume(45_678), traded_million_won: None, open: None, high: None, low: None }),
            strength_centi: None,
            same_time_ratio_centi: None,
            side: None,
        },
        received_at: received_at(),
    };
    assert_eq!(
        normalizer.push(with_day),
        vec![SessionEvent::Data(MarketData::Index {
            symbol: code("IDX:001"),
            state: IndexState { at_ms: at_ms(), level_centi: 260_155, change_centi: Some(-1_234), cumulative_volume: 45_678 },
        })]
    );

    let without_day = StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("IDX:101").unwrap(),
            hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
            price: Price::from_centi(85_010).unwrap(),
            qty: Volume(5),
            exchange: None,
            day: None,
            strength_centi: None,
            same_time_ratio_centi: None,
            side: None,
        },
        received_at: received_at(),
    };
    assert_eq!(
        normalizer.push(without_day),
        vec![SessionEvent::Data(MarketData::Index {
            symbol: code("IDX:101"),
            state: IndexState { at_ms: at_ms(), level_centi: 85_010, change_centi: None, cumulative_volume: 0 },
        })]
    );
}

#[test]
fn program_broker_and_after_hours_events_normalize_to_their_channels() {
    let mut normalizer = Normalizer::default();
    let samsung = Symbol::parse("005930").unwrap();
    let program = StreamEvent::Program {
        row: RealProgramTrade {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
            price: Some(won_price(71_500)),
            sell_qty: Volume(1_000),
            sell_amount_million_won: 71,
            buy_qty: Volume(2_500),
            buy_amount_million_won: 178,
            net_buy_qty: 1_500,
            net_buy_qty_change: 250,
            net_buy_amount_million_won: 107,
            net_buy_amount_change_million_won: 18,
        },
        received_at: received_at(),
    };
    assert_eq!(
        normalizer.push(program),
        vec![SessionEvent::Data(MarketData::Program {
            symbol: code("005930"),
            rows: vec![ProgramRow {
                at_ms: at_ms(),
                price: Some(71_500),
                sell_qty: 1_000,
                sell_amount_mw: 71,
                buy_qty: 2_500,
                buy_amount_mw: 178,
                net_qty: 1_500,
                net_qty_change: 250,
                net_amount_mw: 107,
                net_amount_change_mw: 18,
            }],
        })]
    );

    let many_sells: Vec<BrokerEntry> = (0..12)
        .map(|i| BrokerEntry {
            member_code: format!("가{i:010}"),
            member_name: "미래에셋증권".repeat(5),
            cumulative_qty: Volume(100 + i),
            change_qty: -(i as i64),
        })
        .collect();
    let broker_event = StreamEvent::Broker {
        snapshot: BrokerSnapshot {
            symbol: samsung,
            sells: many_sells,
            buys: vec![BrokerEntry { member_code: "001".into(), member_name: "키움".into(), cumulative_qty: Volume(500), change_qty: 50 }],
            foreign_est_net_qty: Some(-300),
            foreign_est_net_change: Some(15),
        },
        received_at: received_at(),
    };
    let emitted = normalizer.push(broker_event);
    assert_eq!(emitted.len(), 1);
    let SessionEvent::Data(MarketData::Brokers { symbol, state }) = &emitted[0] else {
        panic!("expected Brokers");
    };
    assert_eq!(symbol, &code("005930"));
    assert_eq!(state.at_ms, received_at().unix() * 1000);
    assert_eq!(state.sells.len(), MAX_BROKER_ROWS);
    assert!(state.sells.iter().all(|row| row.code.is_ascii() && row.code.len() <= MAX_BROKER_CODE_BYTES && row.name.len() <= MAX_BROKER_NAME_BYTES));
    assert_eq!(
        state.buys,
        vec![BrokerRow { code: "001".into(), name: "키움".into(), cumulative_qty: 500, change_qty: 50 }]
    );
    assert_eq!(state.foreign_net, Some(-300));
    assert_eq!(state.foreign_change, Some(15));

    let after_hours = StreamEvent::AfterHours {
        totals: AfterHoursTotals {
            symbol: samsung,
            hhmmss: TimeOfDay::hms(15, 45, 0).unwrap(),
            total_ask_qty: Volume(12_345),
            total_bid_qty: Volume(67_890),
        },
        received_at: kst(15, 45, 1),
    };
    assert_eq!(
        normalizer.push(after_hours),
        vec![SessionEvent::Data(MarketData::AfterHours {
            symbol: code("005930"),
            state: AfterHoursState { at_ms: ms(15, 45, 0), total_ask: 12_345, total_bid: 67_890 },
        })]
    );
}

#[test]
fn stock_ticks_with_day_totals_emit_combined_and_exchange_quotes_and_skip_invalid_bases() {
    let mut normalizer = Normalizer::default();
    let make_tick = |won: u64, exchange: Option<Exchange>, day: Option<DayTotals>| StreamEvent::Tick {
        tick: RealTick {
            symbol: Symbol::parse("005930").unwrap(),
            hhmmss: TimeOfDay::hms(9, 30, 1).unwrap(),
            price: won_price(won),
            qty: Volume(10),
            exchange,
            day,
            strength_centi: None,
            same_time_ratio_centi: None,
            side: Some(stream::TradeSide::Buy),
        },
        received_at: received_at(),
    };
    let quotes = |events: Vec<SessionEvent>| -> Vec<(FeedVenue, QuoteState)> {
        events
            .into_iter()
            .filter_map(|event| match event {
                SessionEvent::Data(MarketData::Quote { venue, state, .. }) => Some((venue, state)),
                _ => None,
            })
            .collect()
    };

    let full = make_tick(
        71_200,
        Some(Exchange::Krx),
        Some(DayTotals {
            change_centi: 120_000,
            cumulative: Volume(123_456),
            traded_million_won: Some(8_765),
            open: Some(won_price(70_500)),
            high: Some(won_price(71_500)),
            low: Some(won_price(70_100)),
        }),
    );
    assert_eq!(
        quotes(normalizer.push(full)),
        vec![
            (
                FeedVenue::Combined,
                QuoteState {
                    at_ms: at_ms(),
                    price: 71_200,
                    previous_close: 70_000,
                    open: 70_500,
                    high: 71_500,
                    low: 70_100,
                    volume: 123_456,
                    traded_won: 8_765_000_000,
                },
            ),
            (
                FeedVenue::Krx,
                QuoteState {
                    at_ms: at_ms(),
                    price: 71_200,
                    previous_close: 70_000,
                    open: 0,
                    high: 0,
                    low: 0,
                    volume: 0,
                    traded_won: 0,
                },
            ),
        ]
    );

    let nxt = make_tick(
        71_400,
        Some(Exchange::Nxt),
        Some(DayTotals {
            change_centi: 140_000,
            cumulative: Volume(200_000),
            traded_million_won: Some(14_000),
            open: Some(won_price(70_500)),
            high: Some(won_price(71_600)),
            low: Some(won_price(70_100)),
        }),
    );
    assert_eq!(
        quotes(normalizer.push(nxt)),
        vec![
            (
                FeedVenue::Combined,
                QuoteState {
                    at_ms: at_ms(),
                    price: 71_400,
                    previous_close: 70_000,
                    open: 70_500,
                    high: 71_600,
                    low: 70_100,
                    volume: 200_000,
                    traded_won: 14_000_000_000,
                },
            ),
            (
                FeedVenue::Nxt,
                QuoteState {
                    at_ms: at_ms(),
                    price: 71_400,
                    previous_close: 70_000,
                    open: 0,
                    high: 0,
                    low: 0,
                    volume: 0,
                    traded_won: 0,
                },
            ),
        ]
    );

    let negative_and_partial = make_tick(
        68_500,
        None,
        Some(DayTotals { change_centi: -150_000, cumulative: Volume(500), traded_million_won: None, open: None, high: None, low: None }),
    );
    assert_eq!(
        quotes(normalizer.push(negative_and_partial)),
        vec![(
            FeedVenue::Combined,
            QuoteState { at_ms: at_ms(), price: 68_500, previous_close: 70_000, open: 0, high: 0, low: 0, volume: 500, traded_won: 0 },
        )]
    );

    assert!(quotes(normalizer.push(make_tick(70_000, Some(Exchange::Krx), None))).is_empty());
    let zero_base = make_tick(70_000, Some(Exchange::Krx), Some(DayTotals { change_centi: 7_000_000, cumulative: Volume(10), traded_million_won: None, open: None, high: None, low: None }));
    assert!(quotes(normalizer.push(zero_base)).is_empty());
    let negative_base = make_tick(70_000, Some(Exchange::Krx), Some(DayTotals { change_centi: 7_100_000, cumulative: Volume(10), traded_million_won: None, open: None, high: None, low: None }));
    assert!(quotes(normalizer.push(negative_base)).is_empty());
}

