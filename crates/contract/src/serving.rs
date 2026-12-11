use std::num::NonZeroUsize;
use std::sync::{Arc, RwLock};

use crate::ops::OpsHubStatus;
use crate::ticket::AccountId;

pub const FEED_CONNECTION_CAP: NonZeroUsize = NonZeroUsize::new(300).unwrap();

pub trait FeedStatsSource: Send + Sync {
    fn status(&self) -> OpsHubStatus;
}

pub trait AccountRevoker: Send + Sync {
    fn revoke(&self, account: AccountId);
}

pub struct Port<T: ?Sized>(Arc<RwLock<Option<Arc<T>>>>);

impl<T: ?Sized> Clone for Port<T> {
    fn clone(&self) -> Self {
        Port(Arc::clone(&self.0))
    }
}

impl<T: ?Sized> Default for Port<T> {
    fn default() -> Self {
        Port(Arc::new(RwLock::new(None)))
    }
}

impl<T: ?Sized> Port<T> {
    pub fn connect(&self, side: Arc<T>) {
        *self.0.write().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(side);
    }

    pub fn disconnect(&self) {
        *self.0.write().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }

    pub fn get(&self) -> Option<Arc<T>> {
        self.0.read().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }
}

pub type FeedStats = Port<dyn FeedStatsSource>;
pub type AccountGate = Port<dyn AccountRevoker>;

#[derive(Clone, Default)]
pub struct ServingPorts {
    pub feed_stats: FeedStats,
    pub account_gate: AccountGate,
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    struct Recorder(Mutex<Vec<AccountId>>);

    impl AccountRevoker for Recorder {
        fn revoke(&self, account: AccountId) {
            self.0.lock().unwrap().push(account);
        }
    }

    #[test]
    fn an_unconnected_port_has_nobody_on_the_other_side() {
        let ports = ServingPorts::default();
        assert!(ports.feed_stats.get().is_none());
        assert!(ports.account_gate.get().is_none());
    }

    #[test]
    fn both_clones_of_a_port_see_the_same_side_until_it_disconnects() {
        let ports = ServingPorts::default();
        let (account_side, feed_side) = (ports.clone(), ports.clone());
        let recorder = Arc::new(Recorder(Mutex::default()));
        feed_side.account_gate.connect(recorder.clone());
        let account = AccountId::from_bytes([4; 16]);
        account_side.account_gate.get().unwrap().revoke(account);
        assert_eq!(*recorder.0.lock().unwrap(), vec![account]);
        feed_side.account_gate.disconnect();
        assert!(account_side.account_gate.get().is_none());
    }

    #[test]
    fn a_restarted_side_replaces_the_one_before_it() {
        let ports = ServingPorts::default();
        let (first, second) = (Arc::new(Recorder(Mutex::default())), Arc::new(Recorder(Mutex::default())));
        ports.account_gate.connect(first.clone());
        ports.account_gate.connect(second.clone());
        ports.account_gate.get().unwrap().revoke(AccountId::from_bytes([1; 16]));
        assert!(first.0.lock().unwrap().is_empty());
        assert_eq!(second.0.lock().unwrap().len(), 1);
    }
}
