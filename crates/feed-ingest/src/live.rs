use std::collections::HashMap;
use std::sync::Arc;

use contract::Broker;
use contract::ingest::DemandKey;
use server::clock::Clock;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use tokio::sync::{Notify, mpsc};
use tokio::task::JoinHandle;

use crate::broker::{BarWants, Normalizer, StreamSession, forward, serves};
use crate::engine::{KeySession, SessionEvent, SessionFactory};
use crate::expected::NxtListing;
use crate::kis_live::KisFactory;
use crate::listing;
use crate::pool::{KeyName, KeySpec};

struct RefreshGuard(JoinHandle<()>);

impl Drop for RefreshGuard {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub struct KiwoomFactory {
    url: String,
    clock: Clock,
    rests: HashMap<KeyName, KiwoomRest>,
    listing: NxtListing,
    _refresh: Option<RefreshGuard>,
}

impl KiwoomFactory {
    pub fn new(url: String, clock: Clock, rests: HashMap<KeyName, KiwoomRest>, listing: NxtListing) -> KiwoomFactory {
        let refresh = rests
            .iter()
            .min_by_key(|(name, _)| *name)
            .map(|(_, rest)| RefreshGuard(listing::spawn_refresh(rest.clone(), clock.clone(), listing.clone())));
        KiwoomFactory { url, clock, rests, listing, _refresh: refresh }
    }
}

pub(crate) struct Missing;

impl KeySession for Missing {
    fn set_desired(&mut self, _desired: std::collections::BTreeSet<DemandKey>) {}
}

impl SessionFactory for KiwoomFactory {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession> {
        let Some(rest) = self.rests.get(&key.name).cloned() else {
            tracing::error!(key = %key.name.0, "준비되지 않은 키라 세션을 열지 않는다");
            return Box::new(Missing);
        };
        let (stream, stream_events) = KiwoomStream::spawn_market_lane(self.url.clone(), rest, self.clock.clone());
        let stream = Arc::new(stream);
        let wants = BarWants::default();
        let vi_snapshot = Arc::new(Notify::new());
        let normalizer = Normalizer::new(wants.clone(), self.listing.clone());
        forward(key.name.clone(), stream.clone(), stream_events, events, normalizer, vi_snapshot.clone(), self.clock.clone());
        Box::new(StreamSession::new(stream, wants, vi_snapshot))
    }

    fn serves(&self, key: &KeySpec, demand: &DemandKey) -> bool {
        self.rests.contains_key(&key.name) && serves(key.broker, demand)
    }
}

pub struct Factories {
    kiwoom: KiwoomFactory,
    kis: KisFactory,
}

impl Factories {
    pub fn new(kiwoom: KiwoomFactory, kis: KisFactory) -> Factories {
        Factories { kiwoom, kis }
    }
}

impl SessionFactory for Factories {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession> {
        match key.broker {
            Broker::Kiwoom => self.kiwoom.open(key, events),
            Broker::Kis => self.kis.open(key, events),
        }
    }

    fn serves(&self, key: &KeySpec, demand: &DemandKey) -> bool {
        match key.broker {
            Broker::Kiwoom => self.kiwoom.serves(key, demand),
            Broker::Kis => self.kis.serves(key, demand),
        }
    }
}
