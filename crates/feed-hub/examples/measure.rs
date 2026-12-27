use std::time::Instant;

use contract::SymbolCode;
use contract::feed::{BookLevel, BookState, FeedChannel, FeedClientMessage, FeedVenue, TradePrint, TradeSide, PrintVenue};
use contract::ingest::{IngestEvent, MarketData};
use contract::ticket::AccountId;
use feed_hub::{ConnId, Hub, HubConfig, Outbox};

const SYMBOLS: u32 = 2_000;
const CONNECTIONS: u64 = 5_000;
const SYMBOLS_PER_CONNECTION: u64 = 10;
const FLUSHES: u32 = 50;

fn rss_kib() -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").expect("/proc/self/status를 읽지 못했다");
    status.lines().find_map(|line| line.strip_prefix("VmRSS:")).and_then(|rest| rest.trim().trim_end_matches("kB").trim().parse().ok()).expect("VmRSS")
}

fn code(n: u32) -> SymbolCode {
    SymbolCode::parse(&format!("{:06}", 100_000 + n)).unwrap()
}

fn tick(n: u32, flush: u32) -> [IngestEvent; 2] {
    let print = TradePrint { at_ms: i64::from(flush), price: 10_000 + flush, quantity: 3, side: TradeSide::Buy, venue: PrintVenue::Unknown, strength_centi: None, same_time_ratio_centi: None };
    let levels = (0..10).map(|level| BookLevel { price: 10_000 + level, quantity: 100 }).collect::<Vec<_>>();
    let book = BookState { at_ms: i64::from(flush), asks: levels.clone(), bids: levels, total_ask_quantity: 1_000, total_bid_quantity: 1_000, expected: None, extracted_range: None };
    [
        IngestEvent::Data { data: MarketData::Trades { symbol: code(n), venue: FeedVenue::Combined, prints: vec![print] } },
        IngestEvent::Data { data: MarketData::Book { symbol: code(n), venue: FeedVenue::Combined, state: book } },
    ]
}

fn hub_after(flushes: u32) -> Hub {
    let mut hub = Hub::new(HubConfig::default());
    for flush in 0..flushes {
        for n in 0..SYMBOLS {
            for event in tick(n, flush) {
                hub.ingest(event);
            }
        }
        hub.flush();
    }
    hub
}

fn connect_all(hub: &mut Hub) -> Vec<Outbox> {
    let mut outboxes = Vec::new();
    for id in 0..CONNECTIONS {
        let outbox = Outbox::default();
        let mut account = [0; 16];
        account[..8].copy_from_slice(&id.to_le_bytes());
        hub.connect(ConnId(id), AccountId::from_bytes(account), outbox.clone());
        for offset in 0..SYMBOLS_PER_CONNECTION {
            let symbol = code(((id * 7 + offset * 13) % u64::from(SYMBOLS)) as u32);
            for channel in [FeedChannel::Trades, FeedChannel::Book] {
                hub.client_message(ConnId(id), FeedClientMessage::Subscribe { channel, venue: FeedVenue::Combined, symbol: symbol.clone(), resume_after: None, resume_epoch: None });
            }
        }
        outboxes.push(outbox);
    }
    hub.flush();
    for outbox in &outboxes {
        while outbox.pop().is_some() {}
    }
    outboxes
}

fn report_connection_memory() {
    let mut hub = hub_after(1);
    let before = rss_kib();
    let outboxes = connect_all(&mut hub);
    let after = rss_kib();
    let per_connection = (after.saturating_sub(before) * 1024) / outboxes.len() as u64;
    println!("연결 {CONNECTIONS}개(연결당 구독 {}개): RSS {before} KiB → {after} KiB, 연결당 약 {per_connection} B", SYMBOLS_PER_CONNECTION * 2);
}

fn main() {
    report_connection_memory();
    let flushes_until_ring_is_full = u32::try_from(HubConfig::default().ring_frames).expect("ring_frames는 u32에 들어간다");
    let mut hub = hub_after(flushes_until_ring_is_full);
    let outboxes = connect_all(&mut hub);

    let mut ingest_ns = 0u128;
    let mut flush_ns = 0u128;
    let mut frames = 0usize;
    let mut ticks = 0usize;
    for flush in flushes_until_ring_is_full..flushes_until_ring_is_full + FLUSHES {
        let start = Instant::now();
        for n in 0..SYMBOLS {
            for event in tick(n, flush) {
                hub.ingest(event);
                ticks += 1;
            }
        }
        ingest_ns += start.elapsed().as_nanos();
        let start = Instant::now();
        hub.flush();
        flush_ns += start.elapsed().as_nanos();
        for outbox in &outboxes {
            while outbox.pop().is_some() {
                frames += 1;
            }
        }
    }
    println!("틱 {ticks}개 수신: 틱당 {} ns", ingest_ns / ticks as u128);
    println!("묶음 {FLUSHES}번, 전달 프레임 {frames}개: 묶음당 {:.2} ms, 전달 프레임당 {} ns", flush_ns as f64 / f64::from(FLUSHES) / 1e6, flush_ns / frames as u128);
}
