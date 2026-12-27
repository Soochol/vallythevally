use std::collections::BTreeSet;

use contract::SymbolCode;
use contract::feed::*;
use contract::ingest::{DemandKey, IngestEvent, MarketData};
use contract::ticket::AccountId;
use feed_hub::{ConnId, Hub, HubConfig, MAX_EPOCH, Outbound, Outbox};

fn code(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn print(n: u32) -> TradePrint {
    TradePrint { at_ms: i64::from(n), price: 70_000 + n, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None }
}

fn trades(symbol: &str, prints: Vec<TradePrint>) -> IngestEvent {
    IngestEvent::Data { data: MarketData::Trades { symbol: code(symbol), venue: FeedVenue::Combined, prints } }
}

fn book(symbol: &str, bid: u32) -> IngestEvent {
    let state = BookState { at_ms: 0, asks: vec![], bids: vec![BookLevel { price: bid, quantity: 1 }], total_ask_quantity: 0, total_bid_quantity: 1, expected: None, extracted_range: None };
    IngestEvent::Data { data: MarketData::Book { symbol: code(symbol), venue: FeedVenue::Combined, state } }
}

const EPOCH_SEED: u64 = 1_000;

fn subscribe(channel: FeedChannel, symbol: &str, resume_after: Option<u64>) -> FeedClientMessage {
    resume(channel, symbol, resume_after, EPOCH_SEED + 1)
}

fn resume(channel: FeedChannel, symbol: &str, resume_after: Option<u64>, epoch: u64) -> FeedClientMessage {
    FeedClientMessage::Subscribe { channel, venue: FeedVenue::Combined, symbol: code(symbol), resume_after: resume_after.map(Sequence), resume_epoch: resume_after.map(|_| epoch) }
}

fn config() -> HubConfig {
    HubConfig { epoch_seed: EPOCH_SEED, ..HubConfig::default() }
}

#[derive(Debug, PartialEq)]
enum Seen {
    Control(FeedServerMessage),
    Frame(FeedFrame),
    Close(FeedCloseReason),
}

fn drain(outbox: &Outbox) -> Vec<Seen> {
    std::iter::from_fn(|| outbox.pop())
        .map(|item| match item {
            Outbound::Text(text) => Seen::Control(serde_json::from_str(&text).unwrap()),
            Outbound::Binary(bytes) => Seen::Frame(FeedFrame::decode(&bytes).unwrap()),
            Outbound::Close(reason) => Seen::Close(reason),
        })
        .collect()
}

fn frames(seen: Vec<Seen>) -> Vec<FeedFrame> {
    seen.into_iter().filter_map(|seen| if let Seen::Frame(frame) = seen { Some(frame) } else { None }).collect()
}

fn prints_of(frames: &[FeedFrame]) -> Vec<TradePrint> {
    frames.iter().flat_map(|frame| if let FeedBody::Trades(prints) = &frame.body { prints.clone() } else { vec![] }).collect()
}

fn account(number: u8) -> AccountId {
    AccountId::from_bytes([number; 16])
}

fn connected(hub: &mut Hub, id: u64) -> Outbox {
    connected_as(hub, id, account(1))
}

fn connected_as(hub: &mut Hub, id: u64, account: AccountId) -> Outbox {
    let outbox = Outbox::default();
    hub.connect(ConnId(id), account, outbox.clone());
    outbox
}

#[test]
fn a_new_subscriber_gets_a_snapshot_then_batched_deltas() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    let control = drain(&outbox);
    assert!(matches!(&control[..], [Seen::Control(FeedServerMessage::Subscribed { symbol_id: SymbolId(0), .. })]));
    hub.ingest(trades("005930", vec![print(1)]));
    hub.flush();
    let first = frames(drain(&outbox));
    assert_eq!(first.len(), 1);
    assert_eq!((first[0].kind, first[0].sequence), (FrameKind::Snapshot, Sequence(1)));
    for n in 2..=4 {
        hub.ingest(trades("005930", vec![print(n)]));
    }
    hub.flush();
    let batched = frames(drain(&outbox));
    assert_eq!(batched.len(), 1, "한 묶음 안의 체결은 프레임 하나로 간다");
    assert_eq!((batched[0].kind, batched[0].sequence), (FrameKind::Delta, Sequence(2)));
    assert_eq!(prints_of(&batched), vec![print(2), print(3), print(4)]);
    hub.flush();
    assert!(drain(&outbox).is_empty(), "새 자료가 없으면 보내지 않는다");
}

#[test]
fn book_updates_within_a_batch_collapse_to_the_latest() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Book, "005930", None));
    hub.ingest(book("005930", 1));
    hub.flush();
    drain(&outbox);
    for bid in 2..=9 {
        hub.ingest(book("005930", bid));
    }
    hub.flush();
    let latest = frames(drain(&outbox));
    assert_eq!(latest.len(), 1);
    assert!(matches!(&latest[0].body, FeedBody::Book(state) if state.bids[0].price == 9));
}

fn arrivals(with_slow_peer: bool) -> Vec<(usize, Vec<TradePrint>)> {
    let config = HubConfig { outbox_bytes: 2_000, slow_flushes: 5, ..config() };
    let mut hub = Hub::new(config);
    let fast = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    let slow = connected(&mut hub, 2);
    if with_slow_peer {
        hub.client_message(ConnId(2), subscribe(FeedChannel::Trades, "005930", None));
    }
    drain(&fast);
    let mut seen = Vec::new();
    let mut closed_at = None;
    for flush in 0..30u32 {
        hub.ingest(trades("005930", (0..20).map(|n| print(flush * 100 + n)).collect()));
        let dropped = hub.flush();
        if dropped.contains(&ConnId(2)) {
            closed_at = Some(flush);
        }
        seen.push((flush as usize, prints_of(&frames(drain(&fast)))));
    }
    if with_slow_peer {
        let closed_at = closed_at.expect("계속 밀린 연결은 끊는다");
        assert!(closed_at > 5, "끊기 전까지 정해진 횟수는 기다린다: {closed_at}");
        assert!(slow.bytes() < 2_000 + 4_096, "밀린 연결의 줄은 상한 근처에서 멈춘다: {}", slow.bytes());
        assert!(matches!(drain(&slow).last(), Some(Seen::Close(FeedCloseReason::SlowConsumer))));
        assert_eq!(hub.connections(), 1);
    }
    seen
}

#[test]
fn a_slow_connection_does_not_change_when_others_receive() {
    assert_eq!(arrivals(true), arrivals(false));
}

#[test]
fn a_connection_that_catches_up_loses_no_trades_and_gets_only_the_latest_book() {
    let config = HubConfig { outbox_bytes: 500, slow_flushes: 100, ..config() };
    let mut hub = Hub::new(config);
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Book, "005930", None));
    let mut sent = Vec::new();
    let mut received = Vec::new();
    for flush in 0..40u32 {
        let batch: Vec<TradePrint> = (0..10).map(|n| print(flush * 100 + n)).collect();
        sent.extend(batch.clone());
        hub.ingest(trades("005930", batch));
        hub.ingest(book("005930", flush));
        hub.flush();
        if flush % 10 == 9 {
            received.extend(frames(drain(&outbox)));
        }
    }
    hub.flush();
    received.extend(frames(drain(&outbox)));
    let trade_frames: Vec<FeedFrame> = received.iter().filter(|frame| frame.key().channel == FeedChannel::Trades).cloned().collect();
    assert_eq!(prints_of(&trade_frames), sent, "밀렸다 따라잡아도 체결은 빠지지 않는다");
    let seqs: Vec<u64> = trade_frames.iter().skip(1).map(|frame| frame.sequence.0).collect();
    assert!(seqs.windows(2).all(|pair| pair[1] == pair[0] + 1), "{seqs:?}");
    let books: Vec<&FeedFrame> = received.iter().filter(|frame| frame.key().channel == FeedChannel::Book).collect();
    assert!(books.len() < 40, "밀린 동안의 호가는 최신만 남긴다: {}", books.len());
    assert!(matches!(&books.last().unwrap().body, FeedBody::Book(state) if state.bids[0].price == 39));
}

#[test]
fn resuming_after_the_last_sequence_loses_nothing() {
    for cut in [1usize, 3, 7, 12, 19] {
        let mut hub = Hub::new(config());
        let first = connected(&mut hub, 1);
        hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
        let mut sent = Vec::new();
        let mut received = Vec::new();
        let mut last = Sequence(0);
        for flush in 0..20u32 {
            let batch: Vec<TradePrint> = (0..3).map(|n| print(flush * 10 + n)).collect();
            sent.extend(batch.clone());
            hub.ingest(trades("005930", batch));
            hub.flush();
            if (flush as usize) < cut {
                let got = frames(drain(&first));
                last = got.last().map_or(last, |frame| frame.sequence);
                received.extend(got);
            } else if flush as usize == cut {
                hub.disconnect(ConnId(1));
                let second = connected(&mut hub, 2);
                hub.client_message(ConnId(2), subscribe(FeedChannel::Trades, "005930", Some(last.0)));
                hub.flush();
                received.extend(frames(drain(&second)));
                for later in cut + 1..20 {
                    let batch: Vec<TradePrint> = (0..3).map(|n| print(later as u32 * 10 + n)).collect();
                    sent.extend(batch.clone());
                    hub.ingest(trades("005930", batch));
                    hub.flush();
                    received.extend(frames(drain(&second)));
                }
                break;
            }
        }
        assert_eq!(prints_of(&received), sent, "{cut}에서 끊고 이어 받아도 빠짐이 없다");
        assert!(received.iter().skip(1).all(|frame| frame.kind == FrameKind::Delta));
        let seqs: Vec<u64> = received.iter().map(|frame| frame.sequence.0).collect();
        assert!(seqs.windows(2).all(|pair| pair[1] == pair[0] + 1), "순번 빠짐 0: {seqs:?}");
    }
}

#[test]
fn resuming_past_the_ring_starts_again_from_a_snapshot() {
    let mut hub = Hub::new(HubConfig { ring_frames: 4, ..config() });
    let outbox = connected(&mut hub, 1);
    for flush in 0..10u32 {
        hub.ingest(trades("005930", vec![print(flush)]));
        hub.flush();
    }
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", Some(2)));
    hub.flush();
    let got = frames(drain(&outbox));
    assert_eq!(got.len(), 1);
    assert_eq!((got[0].kind, got[0].sequence), (FrameKind::Snapshot, Sequence(10)));
    let mut resumed = Hub::new(HubConfig { ring_frames: 4, ..config() });
    let outbox = connected(&mut resumed, 1);
    for flush in 0..10u32 {
        resumed.ingest(trades("005930", vec![print(flush)]));
        resumed.flush();
    }
    resumed.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", Some(7)));
    resumed.flush();
    let deltas = frames(drain(&outbox));
    assert_eq!(deltas.iter().map(|frame| (frame.kind, frame.sequence.0)).collect::<Vec<_>>(), vec![(FrameKind::Delta, 8), (FrameKind::Delta, 9), (FrameKind::Delta, 10)]);
    resumed.client_message(ConnId(1), subscribe(FeedChannel::Trades, "000001", Some(99)));
    resumed.ingest(trades("000001", vec![print(1)]));
    resumed.flush();
    assert_eq!(frames(drain(&outbox))[0].kind, FrameKind::Snapshot, "미래 순번으로 이어 받으면 스냅샷부터 준다");
}

#[test]
fn resuming_replays_exactly_the_kept_frames_after_the_cursor() {
    let kept = |sequences: std::ops::RangeInclusive<u32>| sequences.map(|n| (FrameKind::Delta, u64::from(n), vec![print(n)])).collect::<Vec<_>>();
    let snapshot = vec![(FrameKind::Snapshot, 10, (1..=10).map(print).collect::<Vec<_>>())];
    for (case, cursor, expected) in [
        ("바로 앞까지 받음", 9, kept(10..=10)),
        ("여러 개 밀림", 7, kept(8..=10)),
        ("보관 범위의 맨 앞 경계", 6, kept(7..=10)),
        ("보관 범위를 하나 벗어남", 5, snapshot.clone()),
        ("처음부터 벗어남", 0, snapshot.clone()),
        ("최신까지 받음", 10, vec![]),
        ("최신보다 앞선 순번", 11, snapshot.clone()),
    ] {
        let mut hub = Hub::new(HubConfig { ring_frames: 4, ..config() });
        let outbox = connected(&mut hub, 1);
        hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
        for n in 1..=10 {
            hub.ingest(trades("005930", vec![print(n)]));
            hub.flush();
        }
        drain(&outbox);
        let resumed = connected(&mut hub, 2);
        hub.client_message(ConnId(2), subscribe(FeedChannel::Trades, "005930", Some(cursor)));
        hub.flush();
        let got: Vec<_> = frames(drain(&resumed)).iter().map(|frame| (frame.kind, frame.sequence.0, prints_of(std::slice::from_ref(frame)))).collect();
        assert_eq!(got, expected, "{case}");
    }
}

fn quote_update(symbol: &str, price: u32) -> IngestEvent {
    let state = QuoteState { at_ms: 1, price, previous_close: 70_000, open: 0, high: 0, low: 0, volume: 1, traded_won: 1 };
    IngestEvent::Data { data: MarketData::Quote { symbol: code(symbol), venue: FeedVenue::Combined, state } }
}

fn expected_update(symbol: &str, price: u32) -> IngestEvent {
    IngestEvent::Data { data: MarketData::Expected { symbol: code(symbol), state: ExpectedState { at_ms: 1, price, previous_close: 70_000 } } }
}

fn channels_and_prices(frames: &[FeedFrame]) -> Vec<(FeedChannel, FrameKind, u32)> {
    let mut seen: Vec<_> = frames
        .iter()
        .map(|frame| match &frame.body {
            FeedBody::Quote(state) => (FeedChannel::Quote, frame.kind, state.price),
            FeedBody::Expected(state) => (FeedChannel::Expected, frame.kind, state.price),
            other => panic!("{other:?}"),
        })
        .collect();
    seen.sort_by_key(|(channel, ..)| *channel);
    seen
}

fn quote_frames_alone(seen: Vec<Seen>) -> Vec<(FrameKind, u64, u32)> {
    seen.into_iter()
        .map(|item| match item {
            Seen::Frame(FeedFrame { kind, sequence, body: FeedBody::Quote(state), .. }) => (kind, sequence.0, state.price),
            other => panic!("{other:?}"),
        })
        .collect()
}

#[test]
fn only_connections_that_ask_for_expected_prices_receive_them_and_a_quote_only_one_keeps_its_trades_through_both_auctions() {
    let mut hub = Hub::new(config());
    let old_screen = connected(&mut hub, 1);
    let new_screen = connected(&mut hub, 2);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Quote, "005930", None));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Quote, "005930", None));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Expected, "005930", None));
    drain(&old_screen);
    drain(&new_screen);

    let mut old_trades = Vec::new();
    for (last_trade, auction) in [(71_000, [72_000, 72_100]), (71_200, [71_500, 71_600])] {
        hub.ingest(quote_update("005930", last_trade));
        hub.flush();
        old_trades.extend(quote_frames_alone(drain(&old_screen)));
        drain(&new_screen);
        for price in auction {
            hub.ingest(expected_update("005930", price));
            hub.flush();
            assert_eq!(drain(&old_screen), vec![]);
            assert!(matches!(&frames(drain(&new_screen))[..], [FeedFrame { body: FeedBody::Expected(state), .. }] if state.price == price));
        }
    }
    hub.ingest(quote_update("005930", 71_650));
    hub.flush();
    old_trades.extend(quote_frames_alone(drain(&old_screen)));
    assert_eq!(quote_frames_alone(drain(&new_screen)), vec![(FrameKind::Delta, 3, 71_650)]);
    assert_eq!(old_trades, vec![(FrameKind::Snapshot, 1, 71_000), (FrameKind::Delta, 2, 71_200), (FrameKind::Delta, 3, 71_650)]);
}

#[test]
fn a_late_expected_subscriber_gets_the_latest_expected_price_as_a_snapshot() {
    let mut hub = Hub::new(config());
    connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Expected, "005930", None));
    for price in [72_000, 72_100] {
        hub.ingest(expected_update("005930", price));
        hub.flush();
    }
    let late = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Expected, "005930", None));
    hub.flush();
    assert_eq!(channels_and_prices(&frames(drain(&late))), vec![(FeedChannel::Expected, FrameKind::Snapshot, 72_100)]);
}

#[test]
fn subscriptions_over_the_limit_are_refused() {
    let mut hub = Hub::new(HubConfig { max_subscriptions: 2, ..config() });
    let outbox = connected(&mut hub, 1);
    for symbol in ["000001", "000002", "000003"] {
        hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, symbol, None));
    }
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "000001", None));
    let replies = drain(&outbox);
    assert_eq!(replies.iter().filter(|seen| matches!(seen, Seen::Control(FeedServerMessage::Subscribed { .. }))).count(), 3);
    assert!(matches!(&replies[2], Seen::Control(FeedServerMessage::Rejected { reason: FeedRejectReason::SubscriptionLimit, symbol, .. }) if symbol.as_str() == "000003"));
}

#[test]
fn demand_is_the_union_of_every_connection_and_reported_only_on_change() {
    let mut hub = Hub::new(config());
    connected(&mut hub, 1);
    connected(&mut hub, 2);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Trades, "005930", None));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Book, "000660", None));
    let key = |symbol: &str, channel| DemandKey { symbol: code(symbol), channel, venue: FeedVenue::Combined };
    let both = BTreeSet::from([key("005930", FeedChannel::Trades), key("000660", FeedChannel::Book)]);
    assert_eq!(hub.pending_demand(), Some(both.clone()));
    assert_eq!(hub.pending_demand(), Some(both.clone()), "전하지 못한 수요는 다음 묶음에서 다시 낸다");
    hub.demand_delivered(both);
    assert_eq!(hub.pending_demand(), None);
    hub.disconnect(ConnId(2));
    let one = BTreeSet::from([key("005930", FeedChannel::Trades)]);
    assert_eq!(hub.pending_demand(), Some(one.clone()));
    hub.demand_delivered(one);
    hub.client_message(ConnId(1), FeedClientMessage::Unsubscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: code("005930") });
    assert_eq!(hub.pending_demand(), Some(BTreeSet::new()));
}

#[test]
fn source_gaps_reach_only_subscribers_of_that_stream() {
    let mut hub = Hub::new(config());
    let watching = connected(&mut hub, 1);
    let other = connected(&mut hub, 2);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Book, "005930", None));
    drain(&watching);
    drain(&other);
    let demand = DemandKey { symbol: code("005930"), channel: FeedChannel::Trades, venue: FeedVenue::Combined };
    hub.ingest(IngestEvent::Source { key: demand, state: SourceState::Interrupted });
    assert_eq!(drain(&watching), vec![Seen::Control(FeedServerMessage::Source { symbol_id: SymbolId(0), channel: FeedChannel::Trades, venue: FeedVenue::Combined, state: SourceState::Interrupted })]);
    assert!(drain(&other).is_empty());
}

#[test]
fn a_whale_subscriber_joining_after_an_interruption_is_told_the_last_source_state_right_after_subscribed() {
    let mut hub = Hub::new(HubConfig { whales_enabled: true, ..config() });
    let demand = DemandKey { symbol: code(WHALE_STREAM_SYMBOL), channel: FeedChannel::Whales, venue: FeedVenue::Combined };
    hub.ingest(IngestEvent::Source { key: demand.clone(), state: SourceState::Interrupted });
    let late = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    let replies = drain(&late);
    assert!(matches!(&replies[0], Seen::Control(FeedServerMessage::Subscribed { .. })));
    assert_eq!(replies[1], Seen::Control(FeedServerMessage::Source { symbol_id: SymbolId(0), channel: FeedChannel::Whales, venue: FeedVenue::Combined, state: SourceState::Interrupted }));

    hub.ingest(IngestEvent::Source { key: demand, state: SourceState::Restored });
    let reconnected = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    let replies = drain(&reconnected);
    assert_eq!(replies[1], Seen::Control(FeedServerMessage::Source { symbol_id: SymbolId(0), channel: FeedChannel::Whales, venue: FeedVenue::Combined, state: SourceState::Restored }));

    let trades_only = connected(&mut hub, 3);
    hub.client_message(ConnId(3), subscribe(FeedChannel::Trades, "005930", None));
    assert_eq!(drain(&trades_only).len(), 1);
}

#[test]
fn refused_or_unknown_symbols_do_not_grow_the_hub() {
    let mut hub = Hub::new(HubConfig { max_subscriptions: 1, ..config() });
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "000001", None));
    for n in 0..1_000 {
        let symbol = format!("{:06}", 200_000 + n);
        hub.client_message(ConnId(1), FeedClientMessage::Unsubscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: code(&symbol) });
        hub.client_message(ConnId(1), subscribe(FeedChannel::Book, &symbol, None));
        hub.client_message(ConnId(99), subscribe(FeedChannel::Book, &symbol, None));
    }
    assert_eq!(hub.streams(), 1);
    assert_eq!(drain(&outbox).iter().filter(|seen| matches!(seen, Seen::Control(FeedServerMessage::Rejected { .. }))).count(), 1_000);
}

#[test]
fn unwatched_streams_are_dropped_and_old_cursors_restart_from_a_snapshot() {
    let mut hub = Hub::new(HubConfig { idle_flushes: 3, ..config() });
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    let Seen::Control(FeedServerMessage::Subscribed { epoch: first_epoch, .. }) = drain(&outbox).remove(0) else { panic!() };
    for n in 0..5 {
        hub.ingest(trades("005930", vec![print(n)]));
        hub.flush();
    }
    let last = frames(drain(&outbox)).last().unwrap().sequence.0;
    hub.disconnect(ConnId(1));
    for _ in 0..4 {
        hub.flush();
    }
    assert_eq!(hub.streams(), 0, "구독자가 없는 스트림은 유예 뒤 지운다");
    for n in 0..10 {
        hub.ingest(trades("005930", vec![print(100 + n)]));
        hub.flush();
    }
    let again = connected(&mut hub, 2);
    hub.client_message(ConnId(2), resume(FeedChannel::Trades, "005930", Some(last), first_epoch));
    let Seen::Control(FeedServerMessage::Subscribed { epoch: second_epoch, .. }) = drain(&again).remove(0) else { panic!() };
    assert_ne!(first_epoch, second_epoch);
    hub.flush();
    let got = frames(drain(&again));
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].kind, FrameKind::Snapshot, "다른 epoch의 순번으로는 이어 붙이지 않는다");
}

#[test]
fn resuming_with_another_hubs_epoch_starts_from_a_snapshot() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1);
    for n in 0..5 {
        hub.ingest(trades("005930", vec![print(n)]));
        hub.flush();
    }
    hub.client_message(ConnId(1), resume(FeedChannel::Trades, "005930", Some(2), 77));
    hub.flush();
    let got = frames(drain(&outbox));
    assert_eq!((got.len(), got[0].kind), (1, FrameKind::Snapshot));
}

#[test]
fn epochs_survive_a_round_trip_through_a_javascript_number() {
    let mut hub = Hub::new(HubConfig { epoch_seed: u64::MAX - 1, ..HubConfig::default() });
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Book, "005930", None));
    let epochs: Vec<u64> = drain(&outbox).into_iter().filter_map(|seen| if let Seen::Control(FeedServerMessage::Subscribed { epoch, .. }) = seen { Some(epoch) } else { None }).collect();
    assert_eq!(epochs.len(), 2);
    assert_ne!(epochs[0], epochs[1]);
    for epoch in epochs {
        assert!(epoch <= MAX_EPOCH);
        assert_eq!(epoch as f64 as u64, epoch);
    }
}

fn minute(n: i64, close: u32, volume: u64) -> MinuteBar {
    MinuteBar { start_ms: n * MINUTE_MS, open: 70_000, high: close.max(70_000), low: close.min(70_000), close, volume }
}

fn bars(symbol: &str, covered_from_ms: i64, bars: Vec<MinuteBar>) -> IngestEvent {
    IngestEvent::Data { data: MarketData::Bars { symbol: code(symbol), venue: FeedVenue::Combined, bars: MinuteBars { covered_from_ms, bars } } }
}

fn bars_of(frame: &FeedFrame) -> MinuteBars {
    let FeedBody::Bars(bars) = &frame.body else { panic!("{frame:?}") };
    bars.clone()
}

#[test]
fn minute_bars_snapshot_holds_the_last_sixty_minutes_and_deltas_carry_only_changed_bars() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Bars, "005930", None));
    drain(&outbox);
    for n in 0..70 {
        hub.ingest(bars("005930", 0, vec![minute(n, 70_100, 1)]));
    }
    hub.ingest(bars("005930", 0, vec![minute(69, 70_200, 5)]));
    hub.flush();
    let first = frames(drain(&outbox));
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].kind, FrameKind::Snapshot);
    let snapshot = bars_of(&first[0]);
    assert_eq!(snapshot.bars.len(), MAX_MINUTE_BARS);
    assert_eq!(snapshot.bars.first().unwrap().start_ms, 10 * MINUTE_MS);
    assert_eq!(*snapshot.bars.last().unwrap(), minute(69, 70_200, 5));

    hub.ingest(bars("005930", 0, vec![minute(70, 70_300, 2)]));
    hub.ingest(bars("005930", 0, vec![minute(70, 70_400, 3)]));
    hub.flush();
    let delta = frames(drain(&outbox));
    assert_eq!(delta.len(), 1);
    assert_eq!((delta[0].kind, bars_of(&delta[0]).bars), (FrameKind::Delta, vec![minute(70, 70_400, 3)]));

    let late = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Bars, "005930", None));
    hub.flush();
    let joined = frames(drain(&late));
    assert_eq!(bars_of(&joined[0]).bars.last().copied(), Some(minute(70, 70_400, 3)));
}

#[test]
fn new_coverage_drops_bars_from_before_the_gap() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Bars, "005930", None));
    hub.ingest(bars("005930", 0, vec![minute(1, 70_100, 1), minute(2, 70_100, 1)]));
    hub.ingest(bars("005930", 5 * MINUTE_MS + 7, vec![minute(5, 70_100, 1)]));
    hub.flush();
    let snapshot = bars_of(&frames(drain(&outbox))[0]);
    assert_eq!(snapshot.covered_from_ms, 5 * MINUTE_MS + 7);
    assert_eq!(snapshot.bars, vec![minute(5, 70_100, 1)]);
    hub.ingest(bars("005930", 5 * MINUTE_MS + 7, vec![minute(6, 70_100, 1)]));
    hub.ingest(bars("005930", 8 * MINUTE_MS + 1, vec![minute(8, 70_200, 2)]));
    hub.flush();
    let delta = frames(drain(&outbox));
    assert_eq!(delta.iter().map(bars_of).collect::<Vec<_>>(), vec![MinuteBars { covered_from_ms: 8 * MINUTE_MS + 1, bars: vec![minute(8, 70_200, 2)] }], "범위가 바뀐 묶음은 옛 범위의 봉을 새 범위로 싣지 않는다");
}

#[test]
fn a_bars_stream_without_bars_sends_no_snapshot_of_another_channel() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Bars, "005930", None));
    hub.ingest(trades("005930", vec![print(1)]));
    hub.flush();
    assert!(frames(drain(&outbox)).iter().all(|frame| frame.body.channel() == FeedChannel::Bars));
}

fn subscribe_venue(channel: FeedChannel, venue: FeedVenue, symbol: &str) -> FeedClientMessage {
    FeedClientMessage::Subscribe { channel, venue, symbol: code(symbol), resume_after: None, resume_epoch: None }
}

fn program_row(n: u64) -> ProgramRow {
    ProgramRow {
        at_ms: n as i64 * 1_000,
        price: Some(70_000 + n as u32),
        sell_qty: n,
        sell_amount_mw: n * 10,
        buy_qty: n * 2,
        buy_amount_mw: n * 20,
        net_qty: n as i64,
        net_qty_change: 1,
        net_amount_mw: n as i64 * 10,
        net_amount_change_mw: 10,
    }
}

fn program_rows_of(frames: &[FeedFrame]) -> Vec<ProgramRow> {
    frames.iter().flat_map(|frame| if let FeedBody::Program(rows) = &frame.body { rows.clone() } else { vec![] }).collect()
}

fn vi_row(stock: &str, market: ViMarket, active: bool) -> ViRow {
    ViRow {
        code: stock.to_owned(),
        market,
        active,
        direction: active.then_some(ViDirection::Up),
        trigger_price: Some(71_000),
        base: Some(70_000),
        triggered_at_ms: Some(1_000),
        released_at_ms: (!active).then_some(2_000),
    }
}

fn vi_frames_of(frames: &[FeedFrame]) -> Vec<(FrameKind, Sequence, ViFrame)> {
    frames
        .iter()
        .filter_map(|frame| if let FeedBody::Vi(vi) = &frame.body { Some((frame.kind, frame.sequence, vi.clone())) } else { None })
        .collect()
}

#[test]
fn program_appends_deltas_replays_from_ring_and_caps_snapshot_at_recent_limit() {
    let mut hub = Hub::new(HubConfig { recent_prints: 5, ..config() });
    let first = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Program, "005930", None));
    let Seen::Control(FeedServerMessage::Subscribed { epoch, .. }) = drain(&first).remove(0) else { panic!() };

    let mut sent = Vec::new();
    for flush in 1..=4u64 {
        let batch = vec![program_row(flush * 2 - 1), program_row(flush * 2)];
        sent.extend(batch.clone());
        hub.ingest(IngestEvent::Data { data: MarketData::Program { symbol: code("005930"), rows: batch } });
        hub.flush();
    }
    let initial = frames(drain(&first));
    assert_eq!(initial.len(), 4);
    assert_eq!(initial[0].kind, FrameKind::Snapshot);
    assert!(initial[1..].iter().all(|frame| frame.kind == FrameKind::Delta));
    assert_eq!(program_rows_of(&initial), sent);

    let resumed = connected(&mut hub, 2);
    hub.client_message(ConnId(2), resume(FeedChannel::Program, "005930", Some(2), epoch));
    drain(&resumed);
    hub.flush();
    let replayed = frames(drain(&resumed));
    assert_eq!(replayed.iter().map(|frame| (frame.kind, frame.sequence.0)).collect::<Vec<_>>(), vec![(FrameKind::Delta, 3), (FrameKind::Delta, 4)]);
    assert_eq!(program_rows_of(&replayed), sent[4..]);

    let late = connected(&mut hub, 3);
    hub.client_message(ConnId(3), subscribe(FeedChannel::Program, "005930", None));
    drain(&late);
    hub.flush();
    let snapshot = frames(drain(&late));
    assert_eq!(snapshot.len(), 1);
    assert_eq!((snapshot[0].kind, snapshot[0].sequence), (FrameKind::Snapshot, Sequence(4)));
    assert_eq!(program_rows_of(&snapshot), sent[3..]);
}

#[test]
fn latest_channels_collapse_within_a_batch_and_skip_intermediate_frames_when_lagging() {
    let mut hub = Hub::new(HubConfig { outbox_bytes: 120, slow_flushes: 100, ..config() });
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Index, "IDX:001", None));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Brokers, "005930", None));
    hub.client_message(ConnId(1), subscribe(FeedChannel::AfterHours, "005930", None));
    drain(&outbox);

    let mut received = Vec::new();
    for step in 1..=20u32 {
        for sub in 0..2u32 {
            let value = step * 10 + sub;
            hub.ingest(IngestEvent::Data {
                data: MarketData::Index {
                    symbol: code("IDX:001"),
                    state: IndexState { at_ms: i64::from(value), level_centi: 250_000 + value, change_centi: Some(100), cumulative_volume: u64::from(value) },
                },
            });
            hub.ingest(IngestEvent::Data {
                data: MarketData::Brokers {
                    symbol: code("005930"),
                    state: BrokersState {
                        at_ms: i64::from(value),
                        sells: vec![BrokerRow { code: "001".into(), name: "키움".into(), cumulative_qty: u64::from(value), change_qty: 1 }],
                        buys: vec![],
                        foreign_net: Some(i64::from(value)),
                        foreign_change: Some(1),
                    },
                },
            });
            hub.ingest(IngestEvent::Data {
                data: MarketData::AfterHours {
                    symbol: code("005930"),
                    state: AfterHoursState { at_ms: i64::from(value), total_ask: u64::from(value), total_bid: u64::from(value) * 2 },
                },
            });
        }
        hub.flush();
        if step % 10 == 0 {
            received.extend(frames(drain(&outbox)));
        }
    }
    hub.flush();
    received.extend(frames(drain(&outbox)));

    for channel in [FeedChannel::Index, FeedChannel::Brokers, FeedChannel::AfterHours] {
        let per_channel: Vec<&FeedFrame> = received.iter().filter(|frame| frame.key().channel == channel).collect();
        assert!(!per_channel.is_empty() && per_channel.len() < 20, "{channel:?}: {}", per_channel.len());
        match &per_channel.last().unwrap().body {
            FeedBody::Index(state) => assert_eq!(state.level_centi, 250_201),
            FeedBody::Brokers(state) => assert_eq!(state.sells[0].cumulative_qty, 201),
            FeedBody::AfterHours(state) => assert_eq!((state.total_ask, state.total_bid), (201, 402)),
            other => panic!("{other:?}"),
        }
    }

    let late = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Index, "IDX:001", None));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Brokers, "005930", None));
    hub.client_message(ConnId(2), subscribe(FeedChannel::AfterHours, "005930", None));
    drain(&late);
    hub.flush();
    let snaps = frames(drain(&late));
    assert_eq!(snaps.len(), 3);
    assert!(snaps.iter().all(|frame| frame.kind == FrameKind::Snapshot));
}

#[test]
fn vi_row_set_tracks_full_board_emits_deltas_and_handles_resets() {
    let mut hub = Hub::new(HubConfig { ring_frames: 3, ..config() });
    let live = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Vi, VI_STREAM_SYMBOL, None));
    let Seen::Control(FeedServerMessage::Subscribed { epoch, .. }) = drain(&live).remove(0) else { panic!() };

    let a_krx = vi_row("005930", ViMarket::Krx, true);
    let a_nxt = vi_row("005930", ViMarket::Nxt, true);
    let b_krx = vi_row("000660", ViMarket::Krx, true);
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: false, rows: vec![a_krx.clone(), a_nxt.clone()] } });
    hub.flush();
    assert_eq!(vi_frames_of(&frames(drain(&live))), vec![(FrameKind::Snapshot, Sequence(1), ViFrame { reset: true, rows: vec![a_krx.clone(), a_nxt.clone()] })]);

    let a_krx_released = vi_row("005930", ViMarket::Krx, false);
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: false, rows: vec![b_krx.clone(), a_krx_released.clone()] } });
    hub.flush();
    assert_eq!(vi_frames_of(&frames(drain(&live))), vec![(FrameKind::Delta, Sequence(2), ViFrame { reset: false, rows: vec![b_krx.clone(), a_krx_released.clone()] })]);

    let late = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Vi, VI_STREAM_SYMBOL, None));
    drain(&late);
    hub.flush();
    assert_eq!(
        vi_frames_of(&frames(drain(&late))),
        vec![(FrameKind::Snapshot, Sequence(2), ViFrame { reset: true, rows: vec![b_krx.clone(), a_krx_released.clone(), a_nxt.clone()] })]
    );

    let fresh = vi_row("035420", ViMarket::Krx, true);
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: true, rows: vec![fresh.clone()] } });
    hub.flush();
    assert_eq!(vi_frames_of(&frames(drain(&live))), vec![(FrameKind::Delta, Sequence(3), ViFrame { reset: true, rows: vec![fresh.clone()] })]);

    let resumed = connected(&mut hub, 3);
    hub.client_message(ConnId(3), resume(FeedChannel::Vi, VI_STREAM_SYMBOL, Some(1), epoch));
    drain(&resumed);
    hub.flush();
    assert_eq!(
        vi_frames_of(&frames(drain(&resumed))),
        vec![
            (FrameKind::Delta, Sequence(2), ViFrame { reset: false, rows: vec![b_krx, a_krx_released] }),
            (FrameKind::Delta, Sequence(3), ViFrame { reset: true, rows: vec![fresh] }),
        ]
    );

    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: true, rows: vec![] } });
    hub.flush();
    assert_eq!(vi_frames_of(&frames(drain(&live))), vec![(FrameKind::Delta, Sequence(4), ViFrame { reset: true, rows: vec![] })]);

    let after_clear = connected(&mut hub, 4);
    hub.client_message(ConnId(4), subscribe(FeedChannel::Vi, VI_STREAM_SYMBOL, None));
    drain(&after_clear);
    hub.flush();
    assert_eq!(vi_frames_of(&frames(drain(&after_clear))), vec![(FrameKind::Snapshot, Sequence(4), ViFrame { reset: true, rows: vec![] })]);

    let past_ring = connected(&mut hub, 5);
    hub.client_message(ConnId(5), resume(FeedChannel::Vi, VI_STREAM_SYMBOL, Some(0), epoch));
    drain(&past_ring);
    hub.flush();
    assert_eq!(vi_frames_of(&frames(drain(&past_ring))), vec![(FrameKind::Snapshot, Sequence(4), ViFrame { reset: true, rows: vec![] })]);
}

#[test]
fn vi_row_set_splits_deltas_and_snapshots_over_max_rows_per_frame() {
    let mut hub = Hub::new(config());
    let live = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Vi, VI_STREAM_SYMBOL, None));
    drain(&live);

    let total = MAX_VI_ROWS_PER_FRAME + 5;
    let rows: Vec<ViRow> = (0..total).map(|n| vi_row(&format!("{n:06}"), ViMarket::Krx, true)).collect();
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: true, rows: rows.clone() } });
    hub.flush();

    let snap = vi_frames_of(&frames(drain(&live)));
    assert_eq!(snap.len(), 2);
    assert_eq!((snap[0].0, snap[0].1, snap[0].2.reset, snap[0].2.rows.len()), (FrameKind::Snapshot, Sequence(2), true, MAX_VI_ROWS_PER_FRAME));
    assert_eq!((snap[1].0, snap[1].1, snap[1].2.reset, snap[1].2.rows.len()), (FrameKind::Snapshot, Sequence(2), false, 5));
    let combined_snap: Vec<ViRow> = snap.into_iter().flat_map(|(_, _, frame)| frame.rows).collect();
    assert_eq!(combined_snap, rows);

    let updated: Vec<ViRow> = (0..total).map(|n| vi_row(&format!("{n:06}"), ViMarket::Krx, false)).collect();
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: true, rows: updated.clone() } });
    hub.flush();

    let deltas = vi_frames_of(&frames(drain(&live)));
    assert_eq!(deltas.len(), 2);
    assert_eq!((deltas[0].0, deltas[0].1, deltas[0].2.reset, deltas[0].2.rows.len()), (FrameKind::Delta, Sequence(3), true, MAX_VI_ROWS_PER_FRAME));
    assert_eq!((deltas[1].0, deltas[1].1, deltas[1].2.reset, deltas[1].2.rows.len()), (FrameKind::Delta, Sequence(4), false, 5));
    let combined_deltas: Vec<ViRow> = deltas.into_iter().flat_map(|(_, _, frame)| frame.rows).collect();
    assert_eq!(combined_deltas, updated);
}

#[test]
fn unsupported_streams_are_rejected_without_growing_hub_or_demand() {
    let mut hub = Hub::new(HubConfig { max_subscriptions: 2, ..config() });
    let outbox = connected(&mut hub, 1);

    let rejected = [
        (FeedChannel::Program, FeedVenue::Nxt, "005930"),
        (FeedChannel::Program, FeedVenue::Krx, "005930"),
        (FeedChannel::Program, FeedVenue::Combined, "IDX:001"),
        (FeedChannel::Brokers, FeedVenue::Krx, "005930"),
        (FeedChannel::Brokers, FeedVenue::Combined, VI_STREAM_SYMBOL),
        (FeedChannel::AfterHours, FeedVenue::Nxt, "005930"),
        (FeedChannel::Index, FeedVenue::Krx, "IDX:001"),
        (FeedChannel::Index, FeedVenue::Nxt, "IDX:101"),
        (FeedChannel::Index, FeedVenue::Combined, "005930"),
        (FeedChannel::Index, FeedVenue::Combined, "IDX:ABC"),
        (FeedChannel::Index, FeedVenue::Combined, "IDX:01"),
        (FeedChannel::Index, FeedVenue::Combined, VI_STREAM_SYMBOL),
        (FeedChannel::Vi, FeedVenue::Krx, VI_STREAM_SYMBOL),
        (FeedChannel::Vi, FeedVenue::Nxt, VI_STREAM_SYMBOL),
        (FeedChannel::Vi, FeedVenue::Combined, "005930"),
        (FeedChannel::Vi, FeedVenue::Combined, "IDX:001"),
        (FeedChannel::Vi, FeedVenue::Combined, "VI:001"),
        (FeedChannel::Trades, FeedVenue::Combined, "IDX:001"),
        (FeedChannel::Book, FeedVenue::Combined, VI_STREAM_SYMBOL),
        (FeedChannel::Bars, FeedVenue::Combined, "12345"),
        (FeedChannel::Quote, FeedVenue::Combined, "IDX:001"),
        (FeedChannel::Quote, FeedVenue::Krx, "IDX:001"),
        (FeedChannel::Quote, FeedVenue::Nxt, "IDX:001"),
        (FeedChannel::Quote, FeedVenue::Combined, VI_STREAM_SYMBOL),
        (FeedChannel::Quote, FeedVenue::Combined, WHALE_STREAM_SYMBOL),
    ];
    for (channel, venue, symbol) in rejected {
        hub.client_message(ConnId(1), subscribe_venue(channel, venue, symbol));
    }
    let replies = drain(&outbox);
    assert_eq!(replies.len(), rejected.len());
    for (reply, (channel, venue, symbol)) in replies.into_iter().zip(rejected) {
        assert_eq!(reply, Seen::Control(FeedServerMessage::Rejected { channel, venue, symbol: code(symbol), reason: FeedRejectReason::UnsupportedStream }));
    }
    assert_eq!(hub.streams(), 0);
    assert_eq!(hub.pending_demand(), None);

    let accepted = [
        (FeedChannel::Vi, FeedVenue::Combined, VI_STREAM_SYMBOL),
        (FeedChannel::Index, FeedVenue::Combined, "IDX:001"),
        (FeedChannel::Quote, FeedVenue::Krx, "005930"),
        (FeedChannel::Quote, FeedVenue::Nxt, "005930"),
    ];
    for (channel, venue, symbol) in accepted {
        hub.client_message(ConnId(1), subscribe_venue(channel, venue, symbol));
    }
    hub.client_message(ConnId(1), subscribe_venue(FeedChannel::Program, FeedVenue::Combined, "005930"));
    let replies = drain(&outbox);
    assert!(matches!(&replies[0], Seen::Control(FeedServerMessage::Subscribed { channel: FeedChannel::Vi, .. })));
    assert!(matches!(&replies[1], Seen::Control(FeedServerMessage::Subscribed { channel: FeedChannel::Index, .. })));
    assert!(matches!(&replies[2], Seen::Control(FeedServerMessage::Subscribed { channel: FeedChannel::Quote, venue: FeedVenue::Krx, .. })));
    assert!(matches!(&replies[3], Seen::Control(FeedServerMessage::Subscribed { channel: FeedChannel::Quote, venue: FeedVenue::Nxt, .. })));
    assert!(matches!(&replies[4], Seen::Control(FeedServerMessage::Rejected { channel: FeedChannel::Program, reason: FeedRejectReason::SubscriptionLimit, .. })));
    assert_eq!(
        hub.pending_demand(),
        Some(BTreeSet::from([
            DemandKey::vi(),
            DemandKey { symbol: code("IDX:001"), channel: FeedChannel::Index, venue: FeedVenue::Combined },
            DemandKey { symbol: code("005930"), channel: FeedChannel::Quote, venue: FeedVenue::Krx },
            DemandKey { symbol: code("005930"), channel: FeedChannel::Quote, venue: FeedVenue::Nxt },
        ]))
    );
}

#[test]
fn supported_stream_allowlist_covers_all_channels_and_venues() {
    for channel in [FeedChannel::Trades, FeedChannel::Book, FeedChannel::Quote, FeedChannel::Bars] {
        for venue in FeedVenue::ALL {
            assert!(feed_hub::is_supported_stream(channel, venue, &code("005930")));
            assert!(feed_hub::is_supported_stream(channel, venue, &code("03481K")));
        }
    }
    for channel in [FeedChannel::Program, FeedChannel::Brokers, FeedChannel::AfterHours] {
        assert!(feed_hub::is_supported_stream(channel, FeedVenue::Combined, &code("005930")));
        assert!(!feed_hub::is_supported_stream(channel, FeedVenue::Krx, &code("005930")));
        assert!(!feed_hub::is_supported_stream(channel, FeedVenue::Nxt, &code("005930")));
        assert!(!feed_hub::is_supported_stream(channel, FeedVenue::Combined, &code("IDX:001")));
        assert!(!feed_hub::is_supported_stream(channel, FeedVenue::Combined, &code(VI_STREAM_SYMBOL)));
        assert!(!feed_hub::is_supported_stream(channel, FeedVenue::Combined, &code(WHALE_STREAM_SYMBOL)));
    }
    assert!(feed_hub::is_supported_stream(FeedChannel::Index, FeedVenue::Combined, &code("IDX:001")));
    assert!(feed_hub::is_supported_stream(FeedChannel::Index, FeedVenue::Combined, &code("IDX:101")));
    assert!(feed_hub::is_supported_stream(FeedChannel::Vi, FeedVenue::Combined, &code(VI_STREAM_SYMBOL)));
    assert!(feed_hub::is_supported_stream(FeedChannel::Whales, FeedVenue::Combined, &code(WHALE_STREAM_SYMBOL)));
    assert!(!feed_hub::is_supported_stream(FeedChannel::Whales, FeedVenue::Krx, &code(WHALE_STREAM_SYMBOL)));
    assert!(!feed_hub::is_supported_stream(FeedChannel::Whales, FeedVenue::Combined, &code("005930")));
}

#[test]
fn vi_stream_survives_idle_eviction_and_keeps_earlier_rows_in_snapshot() {
    let mut hub = Hub::new(HubConfig { idle_flushes: 2, ..config() });
    let first = vi_row("005930", ViMarket::Krx, true);
    let second = vi_row("000660", ViMarket::Nxt, true);
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: true, rows: vec![first.clone()] } });
    hub.flush();

    for _ in 0..5 {
        hub.flush();
    }
    assert_eq!(hub.streams(), 1);

    let late = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Vi, VI_STREAM_SYMBOL, None));
    drain(&late);
    hub.flush();
    let initial = frames(drain(&late));
    assert_eq!(initial.len(), 1);
    assert_eq!(initial[0].kind, FrameKind::Snapshot);
    assert_eq!(initial[0].body, FeedBody::Vi(ViFrame { reset: true, rows: vec![first.clone()] }));

    hub.disconnect(ConnId(1));
    for _ in 0..5 {
        hub.flush();
    }
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: false, rows: vec![second.clone()] } });
    hub.flush();

    let after_delta = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Vi, VI_STREAM_SYMBOL, None));
    drain(&after_delta);
    hub.flush();
    let combined = frames(drain(&after_delta));
    assert_eq!(combined.len(), 1);
    assert_eq!(combined[0].body, FeedBody::Vi(ViFrame { reset: true, rows: vec![second, first] }));
}

fn whale_row(id: u64, at: i64, symbol: &str, side: WhaleSide, amount_won: i64) -> WhaleRow {
    WhaleRow { id, at, code: symbol.to_owned(), side, price: 70_000, quantity: (amount_won / 70_000) as u64, amount_won }
}

fn whale_summary(symbol: &str, buy_count: u32, buy_won: i64, last_at: i64) -> WhaleSummaryRow {
    WhaleSummaryRow {
        code: symbol.to_owned(),
        buy_count,
        sell_count: 0,
        buy_won,
        sell_won: 0,
        max_buy_won: buy_won,
        max_sell_won: 0,
        last_price: 70_000,
        last_at,
        tiers: vec![WhaleTierRow { min_won: 50_000_000, buy_count, sell_count: 0, buy_won, sell_won: 0, last_at }],
    }
}

fn whale_frames_of(frames: &[FeedFrame]) -> Vec<(FrameKind, Sequence, WhaleFrame)> {
    frames
        .iter()
        .filter_map(|frame| if let FeedBody::Whales(whales) = &frame.body { Some((frame.kind, frame.sequence, whales.clone())) } else { None })
        .collect()
}

fn whale_config() -> HubConfig {
    HubConfig { whales_enabled: true, ..config() }
}

#[test]
fn whale_set_delivers_snapshot_deltas_resume_and_out_of_order_sorting() {
    let mut hub = Hub::new(HubConfig { ring_frames: 2, ..whale_config() });
    let live = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    let Seen::Control(FeedServerMessage::Subscribed { epoch, .. }) = drain(&live).remove(0) else { panic!() };

    let e1 = whale_row(1, 1_795_000_100, "005930", WhaleSide::Buy, 120_000_000);
    let s1 = whale_summary("005930", 1, 120_000_000, 1_795_000_100);
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: 2_650, events: vec![e1.clone()], summaries: vec![s1.clone()] } });
    hub.flush();
    assert_eq!(
        whale_frames_of(&frames(drain(&live))),
        vec![(FrameKind::Snapshot, Sequence(1), WhaleFrame { reset: true, watched_count: 2_650, events: vec![e1.clone()], summaries: vec![s1.clone()] })]
    );

    let e2_earlier = whale_row(2, 1_795_000_050, "000660", WhaleSide::Sell, 50_000_000);
    let s2 = whale_summary("000660", 1, 50_000_000, 1_795_000_050);
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: false, watched_count: 2_650, events: vec![e2_earlier.clone()], summaries: vec![s2.clone()] } });
    hub.flush();
    assert_eq!(
        whale_frames_of(&frames(drain(&live))),
        vec![(FrameKind::Delta, Sequence(2), WhaleFrame { reset: false, watched_count: 2_650, events: vec![e2_earlier.clone()], summaries: vec![s2.clone()] })]
    );

    let e3_same_at_higher_id = whale_row(3, 1_795_000_100, "035420", WhaleSide::Buy, 80_000_000);
    let s3 = whale_summary("035420", 1, 80_000_000, 1_795_000_100);
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: false, watched_count: 2_650, events: vec![e3_same_at_higher_id.clone()], summaries: vec![s3.clone()] } });
    hub.flush();
    assert_eq!(
        whale_frames_of(&frames(drain(&live))),
        vec![(FrameKind::Delta, Sequence(3), WhaleFrame { reset: false, watched_count: 2_650, events: vec![e3_same_at_higher_id.clone()], summaries: vec![s3.clone()] })]
    );

    let late = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    drain(&late);
    hub.flush();
    assert_eq!(
        whale_frames_of(&frames(drain(&late))),
        vec![(
            FrameKind::Snapshot,
            Sequence(3),
            WhaleFrame { reset: true, watched_count: 2_650, events: vec![e3_same_at_higher_id.clone(), e1.clone(), e2_earlier.clone()], summaries: vec![s2.clone(), s1.clone(), s3.clone()] }
        )]
    );

    let resumed_in_ring = connected(&mut hub, 3);
    hub.client_message(ConnId(3), resume(FeedChannel::Whales, WHALE_STREAM_SYMBOL, Some(2), epoch));
    drain(&resumed_in_ring);
    hub.flush();
    assert_eq!(
        whale_frames_of(&frames(drain(&resumed_in_ring))),
        vec![(FrameKind::Delta, Sequence(3), WhaleFrame { reset: false, watched_count: 2_650, events: vec![e3_same_at_higher_id.clone()], summaries: vec![s3.clone()] })]
    );

    let resumed_past_ring = connected(&mut hub, 4);
    hub.client_message(ConnId(4), resume(FeedChannel::Whales, WHALE_STREAM_SYMBOL, Some(0), epoch));
    drain(&resumed_past_ring);
    hub.flush();
    let past = whale_frames_of(&frames(drain(&resumed_past_ring)));
    assert_eq!(past.len(), 1);
    assert_eq!((past[0].0, past[0].1, past[0].2.reset), (FrameKind::Snapshot, Sequence(3), true));
    assert_eq!(past[0].2.events, vec![e3_same_at_higher_id, e1, e2_earlier]);

    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: 2_660, events: vec![], summaries: vec![] } });
    hub.flush();
    let empty_delta = whale_frames_of(&frames(drain(&live)));
    assert_eq!(empty_delta, vec![(FrameKind::Delta, Sequence(4), WhaleFrame { reset: true, watched_count: 2_660, events: vec![], summaries: vec![] })]);

    let after_empty_reset = connected(&mut hub, 5);
    hub.client_message(ConnId(5), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    drain(&after_empty_reset);
    hub.flush();
    assert_eq!(
        whale_frames_of(&frames(drain(&after_empty_reset))),
        vec![(FrameKind::Snapshot, Sequence(4), WhaleFrame { reset: true, watched_count: 2_660, events: vec![], summaries: vec![] })]
    );
}

#[test]
fn whale_set_applies_tiered_event_cap_while_keeping_all_summaries() {
    let mut hub = Hub::new(whale_config());
    let early_large: Vec<WhaleRow> = (1..=50u64).map(|id| whale_row(id, 1_795_000_000 + id as i64, "005930", WhaleSide::Buy, 200_000_000)).collect();
    let s_large = whale_summary("005930", 50, 50 * 200_000_000, 1_795_000_050);
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: 2_000, events: early_large, summaries: vec![s_large.clone()] } });
    hub.flush();

    let small: Vec<WhaleRow> = (51..=2_150u64).map(|id| whale_row(id, 1_795_000_100 + id as i64, "000660", WhaleSide::Sell, 30_000_000)).collect();
    let s_small = whale_summary("000660", 2_100, 2_100 * 30_000_000, 1_795_002_250);
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: false, watched_count: 2_000, events: small, summaries: vec![s_small.clone()] } });
    hub.flush();

    let sub = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    drain(&sub);
    hub.flush();
    let snap = whale_frames_of(&frames(drain(&sub)));
    assert_eq!(snap.len(), 1);
    let (_, _, body) = &snap[0];
    assert_eq!(body.events.len(), 2_000);
    assert_eq!(body.events[0].id, 2_150);
    assert_eq!(body.events.iter().filter(|e| e.amount_won >= 100_000_000).count(), 50);
    assert!(body.events.windows(2).all(|pair| (pair[0].at, pair[0].id) > (pair[1].at, pair[1].id)));
    assert_eq!(body.summaries, vec![s_small, s_large]);
}

#[test]
fn whale_set_splits_deltas_and_snapshots_over_max_per_frame() {
    let mut hub = Hub::new(whale_config());
    let live = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    drain(&live);

    let total = MAX_WHALE_SUMMARIES_PER_FRAME + 4;
    let summaries: Vec<WhaleSummaryRow> = (0..total).map(|n| whale_summary(&format!("{n:06}"), 1, 50_000_000, 1_795_000_000 + n as i64)).collect();
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: total as u32, events: vec![], summaries: summaries.clone() } });
    hub.flush();

    let snap = whale_frames_of(&frames(drain(&live)));
    assert_eq!(snap.len(), 2);
    assert_eq!((snap[0].0, snap[0].1, snap[0].2.reset, snap[0].2.summaries.len()), (FrameKind::Snapshot, Sequence(2), true, MAX_WHALE_SUMMARIES_PER_FRAME));
    assert_eq!((snap[1].0, snap[1].1, snap[1].2.reset, snap[1].2.summaries.len()), (FrameKind::Snapshot, Sequence(2), false, 4));
    let combined_snap: Vec<WhaleSummaryRow> = snap.into_iter().flat_map(|(_, _, frame)| frame.summaries).collect();
    assert_eq!(combined_snap, summaries);

    let updated: Vec<WhaleSummaryRow> = (0..total).map(|n| whale_summary(&format!("{n:06}"), 2, 100_000_000, 1_795_001_000 + n as i64)).collect();
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: total as u32, events: vec![], summaries: updated.clone() } });
    hub.flush();

    let deltas = whale_frames_of(&frames(drain(&live)));
    assert_eq!(deltas.len(), 2);
    assert_eq!((deltas[0].0, deltas[0].1, deltas[0].2.reset, deltas[0].2.summaries.len()), (FrameKind::Delta, Sequence(3), true, MAX_WHALE_SUMMARIES_PER_FRAME));
    assert_eq!((deltas[1].0, deltas[1].1, deltas[1].2.reset, deltas[1].2.summaries.len()), (FrameKind::Delta, Sequence(4), false, 4));
    let combined_deltas: Vec<WhaleSummaryRow> = deltas.into_iter().flat_map(|(_, _, frame)| frame.summaries).collect();
    assert_eq!(combined_deltas, updated);
}

#[test]
fn whale_stream_survives_idle_eviction_and_is_excluded_from_demand() {
    let mut hub = Hub::new(HubConfig { idle_flushes: 300, ..whale_config() });
    let e1 = whale_row(1, 1_795_000_010, "005930", WhaleSide::Buy, 150_000_000);
    let s1 = whale_summary("005930", 1, 150_000_000, 1_795_000_010);
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: 2_500, events: vec![e1.clone()], summaries: vec![s1.clone()] } });
    hub.flush();

    for _ in 0..400 {
        hub.flush();
    }
    assert_eq!(hub.streams(), 1);

    let sub = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    assert_eq!(hub.pending_demand(), None);
    drain(&sub);
    hub.flush();
    let got = whale_frames_of(&frames(drain(&sub)));
    assert_eq!(got, vec![(FrameKind::Snapshot, Sequence(1), WhaleFrame { reset: true, watched_count: 2_500, events: vec![e1], summaries: vec![s1] })]);

    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    assert_eq!(hub.pending_demand(), Some(BTreeSet::from([DemandKey { symbol: code("005930"), channel: FeedChannel::Trades, venue: FeedVenue::Combined }])));
}

#[test]
fn whales_subscription_is_rejected_when_whales_are_disabled() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
    assert_eq!(
        drain(&outbox),
        vec![Seen::Control(FeedServerMessage::Rejected {
            channel: FeedChannel::Whales,
            venue: FeedVenue::Combined,
            symbol: code(WHALE_STREAM_SYMBOL),
            reason: FeedRejectReason::UnsupportedStream,
        })]
    );
    assert_eq!(hub.streams(), 0);
    assert_eq!(hub.pending_demand(), None);
}

#[test]
fn snapshot_bytes_are_cached_per_sequence_for_whales_and_vi() {
    let mut hub = Hub::new(whale_config());
    let e1 = whale_row(1, 1_795_000_010, "005930", WhaleSide::Buy, 150_000_000);
    let s1 = whale_summary("005930", 1, 150_000_000, 1_795_000_010);
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: 2_500, events: vec![e1], summaries: vec![s1] } });
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: true, rows: vec![vi_row("005930", ViMarket::Krx, true)] } });
    hub.flush();

    let mut outboxes = Vec::new();
    for id in 1..=100u64 {
        let outbox = connected(&mut hub, id);
        hub.client_message(ConnId(id), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
        hub.client_message(ConnId(id), subscribe(FeedChannel::Vi, VI_STREAM_SYMBOL, None));
        drain(&outbox);
        outboxes.push(outbox);
    }
    hub.flush();
    for outbox in &outboxes {
        let got = frames(drain(outbox));
        assert_eq!(got.len(), 2);
        assert!(got.iter().all(|frame| frame.kind == FrameKind::Snapshot && frame.sequence == Sequence(1)));
    }
    assert_eq!(hub.snapshot_encodes(FeedChannel::Whales, FeedVenue::Combined, &code(WHALE_STREAM_SYMBOL)), 1);
    assert_eq!(hub.snapshot_encodes(FeedChannel::Vi, FeedVenue::Combined, &code(VI_STREAM_SYMBOL)), 1);

    let e2 = whale_row(2, 1_795_000_020, "000660", WhaleSide::Sell, 180_000_000);
    let s2 = whale_summary("000660", 1, 180_000_000, 1_795_000_020);
    hub.ingest(IngestEvent::Data { data: MarketData::Whales { reset: false, watched_count: 2_500, events: vec![e2], summaries: vec![s2] } });
    hub.ingest(IngestEvent::Data { data: MarketData::Vi { reset: false, rows: vec![vi_row("000660", ViMarket::Nxt, true)] } });
    hub.flush();

    let mut second_wave = Vec::new();
    for id in 101..=150u64 {
        let outbox = connected(&mut hub, id);
        hub.client_message(ConnId(id), subscribe(FeedChannel::Whales, WHALE_STREAM_SYMBOL, None));
        hub.client_message(ConnId(id), subscribe(FeedChannel::Vi, VI_STREAM_SYMBOL, None));
        drain(&outbox);
        second_wave.push(outbox);
    }
    hub.flush();
    for outbox in &second_wave {
        let got = frames(drain(outbox));
        assert_eq!(got.len(), 2);
        assert!(got.iter().all(|frame| frame.kind == FrameKind::Snapshot && frame.sequence == Sequence(2)));
    }
    assert_eq!(hub.snapshot_encodes(FeedChannel::Whales, FeedVenue::Combined, &code(WHALE_STREAM_SYMBOL)), 2);
    assert_eq!(hub.snapshot_encodes(FeedChannel::Vi, FeedVenue::Combined, &code(VI_STREAM_SYMBOL)), 2);
}

fn source(symbol: &str, state: SourceState) -> IngestEvent {
    IngestEvent::Source { key: DemandKey { symbol: code(symbol), channel: FeedChannel::Trades, venue: FeedVenue::Combined }, state }
}

fn sources_of(seen: Vec<Seen>) -> Vec<SourceState> {
    seen.into_iter()
        .filter_map(|seen| match seen {
            Seen::Control(FeedServerMessage::Source { state, .. }) => Some(state),
            _ => None,
        })
        .collect()
}

#[test]
fn an_interrupted_stream_tells_a_connection_that_subscribes_later_until_it_is_restored() {
    let mut hub = Hub::new(config());
    let early = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    drain(&early);
    hub.ingest(source("005930", SourceState::Interrupted));
    assert_eq!(sources_of(drain(&early)), vec![SourceState::Interrupted]);

    let late = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Trades, "005930", None));
    assert_eq!(sources_of(drain(&late)), vec![SourceState::Interrupted]);

    hub.ingest(source("005930", SourceState::Restored));
    assert_eq!(sources_of(drain(&early)), vec![SourceState::Restored]);
    assert_eq!(sources_of(drain(&late)), vec![SourceState::Restored]);

    let after = connected(&mut hub, 3);
    hub.client_message(ConnId(3), subscribe(FeedChannel::Trades, "005930", None));
    assert!(sources_of(drain(&after)).is_empty());
}

#[test]
fn a_remembered_interruption_is_per_stream() {
    let mut hub = Hub::new(config());
    hub.ingest(source("005930", SourceState::Interrupted));
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "000660", None));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Book, "005930", None));
    assert!(sources_of(drain(&outbox)).is_empty());
}

#[test]
fn resubscribing_an_active_stream_never_rewinds_the_cursor() {
    let mut hub = Hub::new(HubConfig { ring_frames: 4, ..config() });
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    let Seen::Control(FeedServerMessage::Subscribed { epoch, .. }) = drain(&outbox).remove(0) else { panic!() };
    for flush in 0..10u32 {
        hub.ingest(trades("005930", vec![print(flush)]));
        hub.flush();
    }
    drain(&outbox);
    assert_eq!(hub.stats().status().frames_dropped, 0);
    assert_eq!(hub.snapshot_encodes(FeedChannel::Trades, FeedVenue::Combined, &code("005930")), 1);

    let rewinds = [
        resume(FeedChannel::Trades, "005930", Some(1), epoch),
        resume(FeedChannel::Trades, "005930", Some(8), epoch),
        subscribe(FeedChannel::Trades, "005930", None),
        resume(FeedChannel::Trades, "005930", Some(1), epoch + 99),
        resume(FeedChannel::Trades, "005930", Some(999), epoch),
    ];
    for message in rewinds {
        hub.client_message(ConnId(1), message);
        hub.flush();
        let seen = drain(&outbox);
        assert!(matches!(&seen[0], Seen::Control(FeedServerMessage::Subscribed { .. })));
        let sent: Vec<(FrameKind, Sequence)> = frames(seen).into_iter().map(|frame| (frame.kind, frame.sequence)).collect();
        assert_eq!(sent, vec![]);
    }
    assert_eq!(hub.stats().status().frames_dropped, 0);
    assert_eq!(hub.snapshot_encodes(FeedChannel::Trades, FeedVenue::Combined, &code("005930")), 1);

    hub.ingest(trades("005930", vec![print(10)]));
    hub.flush();
    let next = frames(drain(&outbox));
    assert_eq!(next.len(), 1);
    assert_eq!((next[0].kind, next[0].sequence), (FrameKind::Delta, Sequence(11)));

    hub.client_message(ConnId(1), FeedClientMessage::Unsubscribe { channel: FeedChannel::Trades, venue: FeedVenue::Combined, symbol: code("005930") });
    hub.ingest(trades("005930", vec![print(11)]));
    hub.flush();
    hub.client_message(ConnId(1), resume(FeedChannel::Trades, "005930", Some(11), epoch));
    hub.flush();
    let resumed = frames(drain(&outbox));
    assert_eq!(resumed.len(), 1);
    assert_eq!((resumed[0].kind, resumed[0].sequence), (FrameKind::Delta, Sequence(12)));
}

#[test]
fn quote_venues_route_independently_without_cross_venue_mixing() {
    let mut hub = Hub::new(config());
    let krx_box = connected(&mut hub, 1);
    let nxt_box = connected(&mut hub, 2);
    let combined_box = connected(&mut hub, 3);
    hub.client_message(ConnId(1), subscribe_venue(FeedChannel::Quote, FeedVenue::Krx, "005930"));
    hub.client_message(ConnId(2), subscribe_venue(FeedChannel::Quote, FeedVenue::Nxt, "005930"));
    hub.client_message(ConnId(3), subscribe_venue(FeedChannel::Quote, FeedVenue::Combined, "005930"));
    drain(&krx_box);
    drain(&nxt_box);
    drain(&combined_box);

    let krx_state = QuoteState { at_ms: 1_000, price: 71_200, previous_close: 70_000, open: 0, high: 0, low: 0, volume: 0, traded_won: 0 };
    let nxt_state = QuoteState { at_ms: 2_000, price: 71_900, previous_close: 70_000, open: 0, high: 0, low: 0, volume: 0, traded_won: 0 };
    let combined_state = QuoteState { at_ms: 2_000, price: 71_900, previous_close: 70_000, open: 70_500, high: 71_900, low: 70_100, volume: 12_500, traded_won: 890_000_000 };

    hub.ingest(IngestEvent::Data { data: MarketData::Quote { symbol: code("005930"), venue: FeedVenue::Krx, state: krx_state } });
    hub.flush();
    let krx_frames = frames(drain(&krx_box));
    assert_eq!(krx_frames.len(), 1);
    assert_eq!((krx_frames[0].venue, &krx_frames[0].body), (FeedVenue::Krx, &FeedBody::Quote(krx_state)));
    assert!(frames(drain(&nxt_box)).is_empty());
    assert!(frames(drain(&combined_box)).is_empty());

    hub.ingest(IngestEvent::Data { data: MarketData::Quote { symbol: code("005930"), venue: FeedVenue::Nxt, state: nxt_state } });
    hub.ingest(IngestEvent::Data { data: MarketData::Quote { symbol: code("005930"), venue: FeedVenue::Combined, state: combined_state } });
    hub.flush();
    assert!(frames(drain(&krx_box)).is_empty());
    let nxt_frames = frames(drain(&nxt_box));
    assert_eq!(nxt_frames.len(), 1);
    assert_eq!((nxt_frames[0].venue, &nxt_frames[0].body), (FeedVenue::Nxt, &FeedBody::Quote(nxt_state)));
    let combined_frames = frames(drain(&combined_box));
    assert_eq!(combined_frames.len(), 1);
    assert_eq!((combined_frames[0].venue, &combined_frames[0].body), (FeedVenue::Combined, &FeedBody::Quote(combined_state)));
}

#[test]
fn a_trade_reaches_subscribers_without_waiting_for_the_upkeep_flush() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    hub.flush_ready();
    drain(&outbox);
    hub.ingest(trades("005930", vec![print(1)]));
    hub.flush_ready();
    let first = frames(drain(&outbox));
    assert_eq!(first.iter().map(|frame| (frame.kind, frame.sequence)).collect::<Vec<_>>(), vec![(FrameKind::Snapshot, Sequence(1))]);
    hub.ingest(trades("005930", vec![print(2)]));
    hub.flush_ready();
    let second = frames(drain(&outbox));
    assert_eq!(second.iter().map(|frame| (frame.kind, frame.sequence)).collect::<Vec<_>>(), vec![(FrameKind::Delta, Sequence(2))]);
    assert_eq!(prints_of(&second), vec![print(2)]);
    hub.ingest(trades("005930", vec![print(3)]));
    hub.ingest(trades("005930", vec![print(4)]));
    hub.flush_ready();
    let arrived_together = frames(drain(&outbox));
    assert_eq!(arrived_together.len(), 1, "한 번에 꺼낸 체결은 프레임 하나로 간다");
    assert_eq!(prints_of(&arrived_together), vec![print(3), print(4)]);
    hub.flush();
    assert!(drain(&outbox).is_empty(), "이미 보낸 자료는 정기 flush가 다시 보내지 않는다");
}

#[test]
fn a_new_subscriber_gets_the_snapshot_without_waiting_for_the_upkeep_flush() {
    let mut hub = Hub::new(config());
    let first = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Book, "005930", None));
    hub.ingest(book("005930", 7));
    hub.flush_ready();
    drain(&first);
    let joining = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Book, "005930", None));
    hub.flush_ready();
    let snapshot = frames(drain(&joining));
    assert_eq!(snapshot.len(), 1);
    assert_eq!(snapshot[0].kind, FrameKind::Snapshot);
    assert!(matches!(&snapshot[0].body, FeedBody::Book(state) if state.bids[0].price == 7));
    assert!(drain(&first).is_empty(), "기존 구독자에게는 새 구독 때문에 다시 보내지 않는다");
}

#[test]
fn only_subscribers_of_the_changed_stream_receive_it() {
    let mut hub = Hub::new(config());
    let samsung = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    let hynix = connected(&mut hub, 2);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Trades, "000660", None));
    hub.flush_ready();
    drain(&samsung);
    drain(&hynix);
    hub.ingest(trades("005930", vec![print(1)]));
    hub.flush_ready();
    assert_eq!(prints_of(&frames(drain(&samsung))), vec![print(1)]);
    assert!(drain(&hynix).is_empty());
}

#[test]
fn a_lagging_connection_waits_for_the_upkeep_flush_and_loses_no_trades() {
    let config = HubConfig { outbox_bytes: 500, slow_flushes: 100, ..config() };
    let mut hub = Hub::new(config);
    let outbox = connected(&mut hub, 1);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    hub.flush_ready();
    drain(&outbox);
    let mut sent = Vec::new();
    for round in 0..20u32 {
        let batch: Vec<TradePrint> = (0..10).map(|n| print(round * 100 + n)).collect();
        sent.extend(batch.clone());
        hub.ingest(trades("005930", batch));
        hub.flush_ready();
    }
    assert!(outbox.bytes() >= 500, "밀린 연결은 상한에서 더 받지 않는다: {}", outbox.bytes());
    let mut received = prints_of(&frames(drain(&outbox)));
    assert!(received.len() < sent.len(), "즉시 경로는 밀린 연결을 건너뛴다");
    hub.flush();
    received.extend(prints_of(&frames(drain(&outbox))));
    assert_eq!(received, sent, "정기 flush가 밀린 연결을 따라잡게 한다");
}

fn sorted_frame_bytes(outbox: &Outbox) -> Vec<Vec<u8>> {
    let mut frames: Vec<Vec<u8>> = std::iter::from_fn(|| outbox.pop()).filter_map(|item| if let Outbound::Binary(bytes) = item { Some(bytes.to_vec()) } else { None }).collect();
    frames.sort();
    frames
}

const SNAPSHOT_CHANNELS: [FeedChannel; 3] = [FeedChannel::Trades, FeedChannel::Book, FeedChannel::Bars];

fn join_snapshot_channels(hub: &mut Hub, id: u64) -> Outbox {
    let outbox = connected(hub, id);
    for channel in SNAPSHOT_CHANNELS {
        hub.client_message(ConnId(id), subscribe(channel, "005930", None));
    }
    outbox
}

fn bodies(snapshot: &[Vec<u8>]) -> Vec<FeedBody> {
    snapshot.iter().map(|bytes| FeedFrame::decode(bytes).unwrap().body).collect()
}

#[test]
fn subscribers_of_one_batch_get_equal_snapshots_and_later_ones_see_the_current_state() {
    let mut hub = Hub::new(config());
    hub.ingest(trades("005930", vec![print(1)]));
    hub.ingest(book("005930", 1));
    hub.ingest(bars("005930", 0, vec![minute(1, 70_100, 1), minute(2, 70_200, 1)]));
    hub.flush();

    let together: Vec<Outbox> = (1..=3).map(|id| join_snapshot_channels(&mut hub, id)).collect();
    hub.flush_ready();
    let snapshots: Vec<Vec<Vec<u8>>> = together.iter().map(sorted_frame_bytes).collect();
    assert_eq!(snapshots[0].len(), 3);
    assert!(snapshots.iter().all(|snapshot| *snapshot == snapshots[0]));

    hub.ingest(bars("005930", 2 * MINUTE_MS, vec![]));
    hub.flush();
    let trimmed = join_snapshot_channels(&mut hub, 4);
    hub.flush();
    let trimmed = bodies(&sorted_frame_bytes(&trimmed));
    assert!(trimmed.iter().any(|body| matches!(body, FeedBody::Bars(bars) if bars.bars == vec![minute(2, 70_200, 1)])), "{trimmed:?}");

    hub.ingest(trades("005930", vec![print(2)]));
    hub.ingest(book("005930", 2));
    hub.flush_ready();
    let later = join_snapshot_channels(&mut hub, 5);
    hub.flush_ready();
    let later = bodies(&sorted_frame_bytes(&later));
    assert!(later.contains(&FeedBody::Trades(vec![print(1), print(2)])), "{later:?}");
    assert!(later.iter().any(|body| matches!(body, FeedBody::Book(state) if state.bids[0].price == 2)), "{later:?}");
}

#[test]
fn a_snapshot_is_made_once_per_batch_and_not_kept_after_it() {
    let mut hub = Hub::new(config());
    hub.ingest(trades("005930", vec![print(1)]));
    hub.ingest(book("005930", 1));
    hub.ingest(bars("005930", 0, vec![minute(1, 70_100, 1)]));
    hub.flush();
    let encodes = |hub: &Hub| SNAPSHOT_CHANNELS.map(|channel| hub.snapshot_encodes(channel, FeedVenue::Combined, &code("005930")));

    let _together: Vec<Outbox> = (1..=3).map(|id| join_snapshot_channels(&mut hub, id)).collect();
    hub.flush_ready();
    assert_eq!(encodes(&hub), [1, 1, 1]);

    let _later = join_snapshot_channels(&mut hub, 4);
    hub.flush();
    assert_eq!(encodes(&hub), [2, 2, 2]);
}

fn texts(outbox: &Outbox) -> Vec<String> {
    let mut texts = Vec::new();
    loop {
        let queued = outbox.bytes();
        let Some(item) = outbox.pop() else { return texts };
        let Outbound::Text(text) = item else { panic!("{item:?}") };
        assert_eq!(queued - outbox.bytes(), text.len());
        texts.push(text);
    }
}

#[test]
fn control_texts_keep_their_exact_words_and_order() {
    let mut hub = Hub::new(HubConfig { max_subscriptions: 1, visitor_symbols: 1, ..config() });
    let outbox = Outbox::default();
    hub.connect(ConnId(1), feed_hub::Subscriber::Visitor(contract::ticket::VisitorAddress::from_bytes([1; 16])), outbox.clone());
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "000660", None));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, "005930", None));
    let key = DemandKey { symbol: code("005930"), channel: FeedChannel::Trades, venue: FeedVenue::Combined };
    hub.ingest(IngestEvent::Source { key, state: SourceState::Interrupted });
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    hub.set_visitor_symbols(2);
    hub.set_collected(std::sync::Arc::new([code("000660")].into_iter().collect()));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930", None));
    let subscribed = r#"{"type":"subscribed","channel":"trades","venue":"combined","symbol":"005930","symbolId":0,"epoch":1001}"#;
    let interrupted = r#"{"type":"source","symbolId":0,"channel":"trades","venue":"combined","state":"interrupted"}"#;
    let not_collected = r#"{"type":"rejected","channel":"trades","venue":"combined","symbol":"005930","reason":"not_collected"}"#;
    assert_eq!(
        texts(&outbox),
        [
            r#"{"type":"symbol_limit","symbols":1}"#,
            subscribed,
            r#"{"type":"rejected","channel":"trades","venue":"combined","symbol":"000660","reason":"subscription_limit"}"#,
            r#"{"type":"rejected","channel":"whales","venue":"combined","symbol":"005930","reason":"unsupported_stream"}"#,
            interrupted,
            subscribed,
            interrupted,
            r#"{"type":"symbol_limit","symbols":2}"#,
            not_collected,
            not_collected,
        ]
    );
    assert_eq!(outbox.bytes(), 0);
}
