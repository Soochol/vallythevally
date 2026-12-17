use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

use contract::feed::{SourceState, WhaleRow, WhaleSide as FeedWhaleSide, WhaleSummaryRow, WhaleTierRow};
use contract::ingest::{DemandKey, IngestEvent, MarketData};
use domain::KstTime;
use browser_contract::{WhaleEvent, WhaleSide, WhaleStockSummary, WhaleTier};
use market_time::{Clock, observation_day};
use broker_io::market::whale::WhaleBoard;
use shared_data::whale_tail::{COLLECTOR_LINK_STALE_TIMEOUT, CollectorLinksState, CollectorWhaleTail};
use shared_data::{Board, DataKind, SymbolsBody};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

pub const WHALE_POLL_INTERVAL: Duration = Duration::from_millis(250);
pub const WHALE_LINK_STALE_TIMEOUT: Duration = COLLECTOR_LINK_STALE_TIMEOUT;

fn won_u32(price: f64) -> u32 {
    if !price.is_finite() || price <= 0.0 {
        return 0;
    }
    price.round().min(f64::from(u32::MAX)) as u32
}

fn to_feed_side(side: WhaleSide) -> FeedWhaleSide {
    match side {
        WhaleSide::Buy => FeedWhaleSide::Buy,
        WhaleSide::Sell => FeedWhaleSide::Sell,
    }
}

fn to_whale_row(event: WhaleEvent) -> WhaleRow {
    WhaleRow {
        id: event.id,
        at: event.at.0,
        code: event.symbol.0,
        side: to_feed_side(event.side),
        price: won_u32(event.price),
        quantity: event.quantity,
        amount_won: event.amount_won,
    }
}

fn to_tier_row(tier: WhaleTier) -> WhaleTierRow {
    WhaleTierRow {
        min_won: tier.min_won,
        buy_count: tier.buy_count,
        sell_count: tier.sell_count,
        buy_won: tier.buy_won,
        sell_won: tier.sell_won,
        last_at: tier.last_at.0,
    }
}

fn to_summary_row(summary: WhaleStockSummary) -> WhaleSummaryRow {
    WhaleSummaryRow {
        code: summary.symbol.0,
        buy_count: summary.buy_count,
        sell_count: summary.sell_count,
        buy_won: summary.buy_won,
        sell_won: summary.sell_won,
        max_buy_won: summary.max_buy_won,
        max_sell_won: summary.max_sell_won,
        last_price: won_u32(summary.last_price),
        last_at: summary.last_at.0,
        tiers: summary.tiers.into_iter().map(to_tier_row).collect(),
    }
}

pub struct WhaleProducer {
    tail: CollectorWhaleTail,
    board: WhaleBoard,
    symbols: Board<SymbolsBody>,
    initialized: bool,
    link_interrupted: bool,
    last_watched_count: u32,
}

impl WhaleProducer {
    pub fn new(shared_dir: PathBuf, now: KstTime, link_stale_timeout: Duration) -> WhaleProducer {
        let day = observation_day(now);
        WhaleProducer {
            tail: CollectorWhaleTail::new(shared_dir, day, link_stale_timeout),
            board: WhaleBoard::default(),
            symbols: Board::new(DataKind::Symbols),
            initialized: false,
            link_interrupted: false,
            last_watched_count: 0,
        }
    }

    fn watched_count(&self) -> u32 {
        let listed = self.symbols.current().map_or(0, |loaded| loaded.body.rows.len());
        u32::try_from(listed.max(self.board.stock_count())).unwrap_or(u32::MAX)
    }

    fn push_reset_snapshot(&mut self, out: &mut Vec<IngestEvent>) {
        let (events, summaries) = self.board.snapshot_parts();
        let watched_count = self.watched_count();
        self.last_watched_count = watched_count;
        out.push(IngestEvent::Data {
            data: MarketData::Whales {
                reset: true,
                watched_count,
                events: events.into_iter().map(to_whale_row).collect(),
                summaries: summaries.into_iter().map(to_summary_row).collect(),
            },
        });
    }

    pub fn poll(&mut self, now: KstTime) -> Vec<IngestEvent> {
        let mut out = Vec::new();
        self.symbols.poll(self.tail.shared_dir());
        let now_day = observation_day(now);

        if !self.initialized {
            self.initialized = true;
            if now_day != self.tail.day() {
                self.tail.reset_day(now_day);
            }
            let result = self.tail.poll(now);
            self.board.clear();
            let _ = self.board.apply_collector_records(result.poll.records);
            self.push_reset_snapshot(&mut out);
            if result.links_state == CollectorLinksState::Down {
                self.link_interrupted = true;
                out.push(IngestEvent::Source { key: DemandKey::whales(), state: SourceState::Interrupted });
            }
            return out;
        }

        if now_day != self.tail.day() {
            self.tail.reset_day(now_day);
            self.board.clear();
            let result = self.tail.poll(now);
            let _ = self.board.apply_collector_records(result.poll.records);
            self.push_reset_snapshot(&mut out);
            if result.links_state == CollectorLinksState::Down && !self.link_interrupted {
                self.link_interrupted = true;
                out.push(IngestEvent::Source { key: DemandKey::whales(), state: SourceState::Interrupted });
            } else if result.links_state != CollectorLinksState::Down && self.link_interrupted {
                self.link_interrupted = false;
                out.push(IngestEvent::Source { key: DemandKey::whales(), state: SourceState::Restored });
            }
            return out;
        }

        let result = self.tail.poll(now);
        if result.links_state == CollectorLinksState::Down && !self.link_interrupted {
            self.link_interrupted = true;
            out.push(IngestEvent::Source { key: DemandKey::whales(), state: SourceState::Interrupted });
        } else if result.links_state == CollectorLinksState::Live && self.link_interrupted {
            self.link_interrupted = false;
            out.push(IngestEvent::Source { key: DemandKey::whales(), state: SourceState::Restored });
        }

        let applied = self.board.apply_collector_records(result.poll.records);
        let watched_count = self.watched_count();
        if !applied.is_empty() || watched_count != self.last_watched_count {
            self.last_watched_count = watched_count;
            let mut events = Vec::with_capacity(applied.len());
            let mut summaries: BTreeMap<String, WhaleSummaryRow> = BTreeMap::new();
            for (event, summary) in applied {
                events.push(to_whale_row(event));
                let row = to_summary_row(summary);
                summaries.insert(row.code.clone(), row);
            }
            out.push(IngestEvent::Data {
                data: MarketData::Whales {
                    reset: false,
                    watched_count,
                    events,
                    summaries: summaries.into_values().collect(),
                },
            });
        }

        out
    }
}

pub fn spawn_whale_producer(
    shared_dir: PathBuf,
    clock: Clock,
    out: mpsc::Sender<IngestEvent>,
    poll_interval: Duration,
    link_stale_timeout: Duration,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let initial_now = clock.now();
        let mut producer_slot = Some(WhaleProducer::new(shared_dir, initial_now, link_stale_timeout));
        let mut tick = tokio::time::interval(poll_interval);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);

        loop {
            tokio::select! {
                biased;
                () = out.closed() => return,
                _ = tick.tick() => {
                    let now = clock.now();
                    let Some(mut producer) = producer_slot.take() else { return };
                    let Ok((producer, events)) = tokio::task::spawn_blocking(move || {
                        let events = producer.poll(now);
                        (producer, events)
                    })
                    .await
                    else {
                        tracing::error!("고래 공용 스트림 폴링 작업이 멈췄습니다");
                        return;
                    };
                    producer_slot = Some(producer);
                    for event in events {
                        if out.send(event).await.is_err() {
                            return;
                        }
                    }
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::path::Path;
    use std::sync::atomic::{AtomicU64, Ordering};

    use domain::{KstDate, TimeOfDay};
    use shared_data::{Header, ListedRow, WhaleLogRecord, WhaleLogSide, WhaleLogVenue, WhaleLogWriter, flow_links_path, whale_log_path, write_snapshot};

    use super::*;

    static NEXT_TMP: AtomicU64 = AtomicU64::new(1);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> TempDir {
            let seq = NEXT_TMP.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("tikk-whale-producer-{label}-{}-{seq}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn kst(year: i32, month: u8, day: u8, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(year, month, day).unwrap(), TimeOfDay::hms(h, m, s).unwrap())
    }

    fn record(seq: u64, at: KstTime, sec: u32, symbol: &str, side: WhaleLogSide, price_won: i64, qty: u64) -> WhaleLogRecord {
        WhaleLogRecord {
            seq,
            at_ms: at.unix() * 1_000,
            sec,
            symbol: symbol.to_owned(),
            side,
            price_won,
            qty,
            amount_won: price_won * qty as i64,
            venue: WhaleLogVenue::Krx,
        }
    }

    fn append_link(shared_dir: &Path, day: &str, key: &str, at: KstTime, event: &str) {
        let path = flow_links_path(shared_dir, day, key);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut file = OpenOptions::new().create(true).append(true).open(&path).unwrap();
        writeln!(file, r#"{{"t":{},"event":"{event}"}}"#, at.unix() * 1_000).unwrap();
        file.flush().unwrap();
    }

    fn write_symbols(shared_dir: &Path, day: KstDate, count: usize) {
        let rows: Vec<ListedRow> = (0..count)
            .map(|i| ListedRow {
                code: format!("{i:06}"),
                name: format!("종목{i}"),
                market_code: "0".to_owned(),
                company_class_name: String::new(),
                nxt_enable: "N".to_owned(),
                reg_day: "20200101".to_owned(),
                audit_info: String::new(),
                state: String::new(),
                list_count: "1000".to_owned(),
            })
            .collect();
        let header = Header::new(DataKind::Symbols, day, kst(2026, 12, 3, 8, 0, 0).unix(), kst(2026, 12, 3, 8, 0, 0).unix(), Vec::new());
        write_snapshot(shared_dir, header, SymbolsBody { rows }).unwrap();
    }

    #[test]
    fn empty_day_emits_initial_empty_reset_with_shared_symbol_count() {
        let tmp = TempDir::new("empty");
        let day = KstDate::new(2026, 12, 3).unwrap();
        write_symbols(tmp.path(), day, 2_650);

        let mut producer = WhaleProducer::new(tmp.path().to_path_buf(), kst(2026, 12, 3, 8, 10, 0), WHALE_LINK_STALE_TIMEOUT);
        let initial = producer.poll(kst(2026, 12, 3, 8, 10, 0));
        assert_eq!(
            initial,
            vec![IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: 2_650, events: vec![], summaries: vec![] } }]
        );
        assert!(producer.poll(kst(2026, 12, 3, 8, 10, 1)).is_empty());
    }

    #[test]
    fn intraday_start_dedup_delayed_delta_link_outage_and_rollover_follow_contract() {
        let tmp = TempDir::new("intraday");
        let day = KstDate::new(2026, 12, 3).unwrap();
        let day_str = "20261203";
        write_symbols(tmp.path(), day, 2_700);

        let mut w1 = WhaleLogWriter::open(&whale_log_path(tmp.path(), day_str, "k1")).unwrap();
        let mut w2 = WhaleLogWriter::open(&whale_log_path(tmp.path(), day_str, "k2")).unwrap();
        w1.append_one(&record(1, kst(2026, 12, 3, 9, 1, 0), 32_460, "005930", WhaleLogSide::Buy, 75_000, 1_000)).unwrap();
        w2.append_one(&record(1, kst(2026, 12, 3, 9, 0, 30), 32_430, "000660", WhaleLogSide::Sell, 200_000, 200)).unwrap();
        append_link(tmp.path(), day_str, "k1", kst(2026, 12, 3, 9, 5, 0), "live");

        let mut producer = WhaleProducer::new(tmp.path().to_path_buf(), kst(2026, 12, 3, 9, 5, 0), Duration::from_secs(90));
        let first = producer.poll(kst(2026, 12, 3, 9, 5, 0));
        assert_eq!(first.len(), 1);
        let IngestEvent::Data { data: MarketData::Whales { reset, watched_count, events, summaries } } = &first[0] else { panic!() };
        assert!(*reset);
        assert_eq!(*watched_count, 2_700);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].code, "005930");
        assert_eq!(events[1].code, "000660");
        assert_eq!(summaries.len(), 2);

        w1.append_one(&record(2, kst(2026, 12, 3, 9, 5, 1), 32_701, "035420", WhaleLogSide::Buy, 250_000, 100)).unwrap();
        w2.append_one(&record(2, kst(2026, 12, 3, 9, 5, 2), 32_701, "035420", WhaleLogSide::Buy, 250_000, 100)).unwrap();
        let deduped = producer.poll(kst(2026, 12, 3, 9, 5, 3));
        assert_eq!(deduped.len(), 1);
        let IngestEvent::Data { data: MarketData::Whales { reset, events, summaries, .. } } = &deduped[0] else { panic!() };
        assert!(!*reset);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].code, "035420");
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].buy_count, 1);
        assert!(summaries[0].tiers.is_empty());

        w2.append_one(&record(3, kst(2026, 12, 3, 9, 0, 45), 32_445, "005930", WhaleLogSide::Sell, 74_000, 1_000)).unwrap();
        let delayed = producer.poll(kst(2026, 12, 3, 9, 5, 4));
        assert_eq!(delayed.len(), 1);
        let IngestEvent::Data { data: MarketData::Whales { reset, events, summaries, .. } } = &delayed[0] else { panic!() };
        assert!(!*reset);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].code, "005930");
        assert_eq!(events[0].side, FeedWhaleSide::Sell);
        assert_eq!(summaries.len(), 1);
        assert_eq!((summaries[0].buy_count, summaries[0].sell_count, summaries[0].last_price), (1, 1, 75_000));

        let down = producer.poll(kst(2026, 12, 3, 9, 6, 31));
        assert_eq!(down, vec![IngestEvent::Source { key: DemandKey::whales(), state: SourceState::Interrupted }]);
        assert!(producer.poll(kst(2026, 12, 3, 9, 6, 32)).is_empty());

        append_link(tmp.path(), day_str, "k1", kst(2026, 12, 3, 9, 7, 0), "live");
        w1.append_one(&record(3, kst(2026, 12, 3, 9, 7, 1), 32_821, "005930", WhaleLogSide::Buy, 76_000, 1_000)).unwrap();
        let restored = producer.poll(kst(2026, 12, 3, 9, 7, 2));
        assert_eq!(restored.len(), 2);
        assert_eq!(restored[0], IngestEvent::Source { key: DemandKey::whales(), state: SourceState::Restored });
        assert!(matches!(&restored[1], IngestEvent::Data { data: MarketData::Whales { reset: false, events, .. } } if events.len() == 1 && events[0].price == 76_000));

        append_link(tmp.path(), day_str, "k1", kst(2026, 12, 4, 7, 44, 30), "alive");
        let before_rollover = producer.poll(kst(2026, 12, 4, 7, 44, 59));
        assert!(before_rollover.is_empty());

        let rollover = producer.poll(kst(2026, 12, 4, 7, 45, 0));
        assert_eq!(
            rollover,
            vec![IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: 2_700, events: vec![], summaries: vec![] } }]
        );
    }

    #[tokio::test]
    async fn spawned_producer_streams_with_fake_clock_and_stops_when_receiver_drops() {
        let tmp = TempDir::new("spawned");
        let day_str = "20261203";
        let start = kst(2026, 12, 3, 9, 0, 0);
        let clock = Clock::frozen(start);
        let (tx, mut rx) = mpsc::channel(16);

        let handle = spawn_whale_producer(tmp.path().to_path_buf(), clock.clone(), tx, Duration::from_millis(10), Duration::from_secs(90));
        let initial = tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.unwrap().unwrap();
        assert_eq!(initial, IngestEvent::Data { data: MarketData::Whales { reset: true, watched_count: 0, events: vec![], summaries: vec![] } });

        let mut writer = WhaleLogWriter::open(&whale_log_path(tmp.path(), day_str, "k1")).unwrap();
        writer.append_one(&record(1, kst(2026, 12, 3, 9, 0, 5), 32_405, "005930", WhaleLogSide::Buy, 75_000, 1_000)).unwrap();
        clock.jump(5);
        let delta = tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.unwrap().unwrap();
        assert!(matches!(delta, IngestEvent::Data { data: MarketData::Whales { reset: false, watched_count: 1, events, .. } } if events.len() == 1));

        drop(rx);
        tokio::time::timeout(Duration::from_secs(2), handle).await.unwrap().unwrap();
    }
}
