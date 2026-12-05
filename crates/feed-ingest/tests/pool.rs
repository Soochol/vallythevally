use std::collections::BTreeSet;

use contract::feed::{FeedChannel, FeedVenue};
use contract::ingest::DemandKey;
use contract::{Broker, SymbolCode};
use feed_ingest::broker::{desired_feeds, serves};
use feed_ingest::pool::KeyPool;
use feed_ingest::{KeyName, KeyRole, KeySpec};
use server::kis::market_stream::KisSeats;
use server::market_source::stream::SeatRules;

struct Xorshift(u64);

impl Xorshift {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, bound: usize) -> usize {
        usize::try_from(self.next() % bound as u64).unwrap()
    }
}

fn universe() -> Vec<DemandKey> {
    let channels = [FeedChannel::Trades, FeedChannel::Bars, FeedChannel::Book];
    let venues = [FeedVenue::Combined, FeedVenue::Krx, FeedVenue::Nxt];
    (1..=120)
        .flat_map(|number| {
            let symbol = SymbolCode::parse(&format!("{number:06}")).unwrap();
            channels.into_iter().flat_map(move |channel| venues.map(|venue| DemandKey { symbol: symbol.clone(), channel, venue }))
        })
        .collect()
}

fn kis_serves(spec: &KeySpec, key: &DemandKey) -> bool {
    serves(spec.broker, key)
}

#[test]
fn random_demand_never_pushes_a_kis_key_past_its_realtime_limit() {
    let standby = KeySpec { name: KeyName("kis-standby".into()), broker: Broker::Kis, role: KeyRole::Standby, capacity: 1000 };
    let mut pool = KeyPool::new(vec![KeySpec { name: KeyName("live".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 200 }, standby.clone()]);
    pool.broker_down(Broker::Kiwoom, &kis_serves);
    let universe = universe();
    let rules = KisSeats::new(0);
    let mut random = Xorshift(0x9E37_79B9_7F4A_7C15);
    let mut peak = 0;
    for _ in 0..200 {
        let size = random.below(universe.len());
        let desired: BTreeSet<DemandKey> = (0..size).map(|_| universe[random.below(universe.len())].clone()).collect();
        pool.apply_desired(&desired, &kis_serves);
        let held = pool.held_by(&standby.name);
        let seats = rules.seats(&desired_feeds(&held));
        assert!(seats <= rules.limit(), "{seats}자리가 한도 {}를 넘었다", rules.limit());
        assert_eq!(seats, pool.seats_used(&standby.name));
        peak = peak.max(seats);
    }
    assert_eq!(peak, rules.limit(), "수요가 충분하면 자리를 끝까지 쓴다");
}

#[test]
fn kis_standby_takes_the_most_watched_symbols_first_when_seats_run_short() {
    let standby = KeySpec { name: KeyName("kis-standby".into()), broker: Broker::Kis, role: KeyRole::Standby, capacity: 1000 };
    let mut pool = KeyPool::new(vec![KeySpec { name: KeyName("live".into()), broker: Broker::Kiwoom, role: KeyRole::Live, capacity: 200 }, standby.clone()]);
    let trades = |number: u32| DemandKey { symbol: SymbolCode::parse(&format!("{number:06}")).unwrap(), channel: FeedChannel::Trades, venue: FeedVenue::Combined };
    let desired: BTreeSet<DemandKey> = (1..=60).map(trades).collect();
    pool.set_viewers((1..=60).map(|number| (trades(number), number)).collect());
    pool.apply_desired(&desired, &kis_serves);
    let plan = pool.broker_down(Broker::Kiwoom, &kis_serves);
    let expected: BTreeSet<DemandKey> = (21..=60).map(trades).collect();
    assert_eq!(pool.held_by(&standby.name), expected);
    assert_eq!(pool.stranded().len(), 20);
    assert_eq!(plan.interrupted.len(), 60);
}
