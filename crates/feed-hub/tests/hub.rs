use std::collections::BTreeSet;

use contract::SymbolCode;
use contract::feed::*;
use contract::ingest::{DemandKey, IngestEvent, MarketData};
use feed_hub::{ConnId, Hub, HubConfig, MAX_EPOCH, Outbound, Outbox};

fn code(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn print(n: u32) -> TradePrint {
    TradePrint { at_ms: i64::from(n), price: 70_000 + n, quantity: 1, side: TradeSide::Buy, venue: PrintVenue::Unknown }
}

fn trades(symbol: &str, prints: Vec<TradePrint>) -> IngestEvent {
    IngestEvent::Data { data: MarketData::Trades { symbol: code(symbol), venue: FeedVenue::Combined, prints } }
}

fn book(symbol: &str, bid: u32) -> IngestEvent {
    let state = BookState { at_ms: 0, asks: vec![], bids: vec![BookLevel { price: bid, quantity: 1 }], total_ask_quantity: 0, total_bid_quantity: 1, expected: None };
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

fn connected(hub: &mut Hub, id: u64) -> Outbox {
    let outbox = Outbox::default();
    hub.connect(ConnId(id), outbox.clone());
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
