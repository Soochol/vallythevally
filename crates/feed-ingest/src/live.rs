use std::collections::HashMap;

use contract::ingest::DemandKey;
use server::clock::Clock;
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::stream::KiwoomStream;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::broker::{BarWants, StreamSession, forward, serves};
use crate::engine::{KeySession, SessionEvent, SessionFactory};
use crate::expected::NxtListing;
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

struct Missing;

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
        let wants = BarWants::default();
        forward(key.name.clone(), stream_events, events, wants.clone(), self.listing.clone());
        Box::new(StreamSession::new(stream, wants))
    }

    fn serves(&self, key: &KeySpec, demand: &DemandKey) -> bool {
        self.rests.contains_key(&key.name) && serves(key.broker, demand)
    }
}
