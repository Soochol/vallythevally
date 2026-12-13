use super::AccountChange;
use contract::documents::DocumentChange;
use contract::ticket::AccountId;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;

pub const ACCOUNT_CHANGE_CAPACITY: usize = 64;

#[derive(Clone, Default)]
pub struct ChangeHub(Arc<Mutex<HashMap<AccountId, broadcast::Sender<DocumentChange>>>>);

pub struct ChangeSubscription {
    receiver: Option<broadcast::Receiver<DocumentChange>>,
    hub: ChangeHub,
    account: AccountId,
}

impl ChangeHub {
    pub fn subscribe(&self, account: AccountId) -> ChangeSubscription {
        let receiver = {
            let mut map = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            map.entry(account).or_insert_with(|| broadcast::channel(ACCOUNT_CHANGE_CAPACITY).0).subscribe()
        };
        ChangeSubscription { receiver: Some(receiver), hub: self.clone(), account }
    }

    pub(crate) fn announce(&self, change: AccountChange) -> usize {
        let map = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(sender) = map.get(&change.account) else { return 0 };
        sender.send(change.change).unwrap_or(0)
    }

    pub fn subscribed_accounts(&self) -> usize {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).len()
    }
}

impl ChangeSubscription {
    pub async fn recv(&mut self) -> Result<DocumentChange, RecvError> {
        match &mut self.receiver {
            Some(receiver) => receiver.recv().await,
            None => Err(RecvError::Closed),
        }
    }

    #[cfg(test)]
    pub(super) fn try_recv(&mut self) -> Result<DocumentChange, broadcast::error::TryRecvError> {
        match &mut self.receiver {
            Some(receiver) => receiver.try_recv(),
            None => Err(broadcast::error::TryRecvError::Closed),
        }
    }
}

impl Drop for ChangeSubscription {
    fn drop(&mut self) {
        drop(self.receiver.take());
        let mut map = self.hub.0.lock().unwrap_or_else(PoisonError::into_inner);
        if map.get(&self.account).is_some_and(|sender| sender.receiver_count() == 0) {
            map.remove(&self.account);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contract::documents::DocumentKind;

    fn change(seq: i64) -> DocumentChange {
        DocumentChange { seq, kind: DocumentKind::Layouts, id: format!("doc-{seq}"), version: seq, deleted: false }
    }

    #[test]
    fn announce_reaches_only_the_target_account() {
        let hub = ChangeHub::default();
        let alice = AccountId::from_bytes([1; 16]);
        let bob = AccountId::from_bytes([2; 16]);
        let mut sub_alice = hub.subscribe(alice);
        let mut sub_bob = hub.subscribe(bob);

        let delivered = hub.announce(AccountChange { account: alice, change: change(1) });
        assert_eq!(delivered, 1);
        assert_eq!(sub_alice.try_recv(), Ok(change(1)));
        assert_eq!(sub_bob.try_recv(), Err(broadcast::error::TryRecvError::Empty));
    }

    #[test]
    fn dropping_subscriptions_removes_the_account_entry_only_on_the_last_one() {
        let hub = ChangeHub::default();
        let alice = AccountId::from_bytes([1; 16]);
        let sub_a = hub.subscribe(alice);
        let sub_b = hub.subscribe(alice);
        assert_eq!(hub.subscribed_accounts(), 1);
        drop(sub_a);
        assert_eq!(hub.subscribed_accounts(), 1);
        drop(sub_b);
        assert_eq!(hub.subscribed_accounts(), 0);
    }

    #[test]
    fn resubscribing_after_drop_receives_new_changes() {
        let hub = ChangeHub::default();
        let alice = AccountId::from_bytes([1; 16]);
        let sub = hub.subscribe(alice);
        drop(sub);
        let mut fresh = hub.subscribe(alice);
        assert_eq!(hub.announce(AccountChange { account: alice, change: change(7) }), 1);
        assert_eq!(fresh.try_recv(), Ok(change(7)));
    }

    #[test]
    fn announce_with_no_subscribers_returns_zero_without_adding_an_entry() {
        let hub = ChangeHub::default();
        let alice = AccountId::from_bytes([1; 16]);
        assert_eq!(hub.announce(AccountChange { account: alice, change: change(1) }), 0);
        assert_eq!(hub.subscribed_accounts(), 0);
    }

    #[tokio::test]
    async fn exceeding_channel_capacity_yields_lagged() {
        let hub = ChangeHub::default();
        let alice = AccountId::from_bytes([1; 16]);
        let mut sub = hub.subscribe(alice);
        for seq in 1..=(ACCOUNT_CHANGE_CAPACITY as i64 + 5) {
            assert_eq!(hub.announce(AccountChange { account: alice, change: change(seq) }), 1);
        }
        assert_eq!(sub.recv().await, Err(RecvError::Lagged(5)));
    }
}
