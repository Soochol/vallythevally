use std::collections::HashMap;
use std::sync::Arc;

use contract::ingest::DemandKey;
use server::clock::Clock;
use server::kis::auth::KisAuth;
use server::kis::market_stream::KisMarketStream;
use server::kis::stream::{Connector, StreamStatus};
use tokio::sync::{Notify, mpsc, watch};

use crate::broker::{BarWants, HaltProbe, Normalizer, StreamSession, forward, serves};
use crate::engine::{BlockReason, KeySession, SessionEvent, SessionFactory};
use crate::expected::NxtListing;
use crate::live::Missing;
use crate::pool::{KeyName, KeySpec};

pub type ConnectorMaker = Box<dyn Fn() -> Box<dyn Connector> + Send>;

pub struct KisFactory {
    clock: Clock,
    auths: HashMap<KeyName, KisAuth>,
    connector: ConnectorMaker,
}

impl KisFactory {
    pub fn new(clock: Clock, auths: HashMap<KeyName, KisAuth>, connector: ConnectorMaker) -> KisFactory {
        KisFactory { clock, auths, connector }
    }
}

fn halt_reason(status: watch::Receiver<StreamStatus>) -> HaltProbe {
    HaltProbe::new(move || if *status.borrow() == StreamStatus::InUseElsewhere { BlockReason::KeyInUse } else { BlockReason::AuthBlocked })
}

impl SessionFactory for KisFactory {
    fn open(&mut self, key: &KeySpec, events: mpsc::Sender<(KeyName, SessionEvent)>) -> Box<dyn KeySession> {
        let Some(auth) = self.auths.get(&key.name).cloned() else {
            tracing::error!(key = %key.name.0, "준비되지 않은 한투 키라 세션을 열지 않는다");
            return Box::new(Missing);
        };
        let (_directory, directory_rx) = watch::channel(None);
        let (stream, stream_events) = KisMarketStream::spawn((self.connector)(), auth, self.clock.clone(), directory_rx, 0, None);
        let probe = halt_reason(stream.watch_status());
        let stream = Arc::new(stream);
        let wants = BarWants::default();
        let vi_snapshot = Arc::new(Notify::new());
        let normalizer = Normalizer::new(wants.clone(), NxtListing::default()).with_halt_probe(probe);
        forward(key.name.clone(), stream.clone(), stream_events, events, normalizer, vi_snapshot.clone(), self.clock.clone());
        Box::new(StreamSession::new(stream, wants, vi_snapshot))
    }

    fn serves(&self, key: &KeySpec, demand: &DemandKey) -> bool {
        self.auths.contains_key(&key.name) && serves(key.broker, demand)
    }
}
