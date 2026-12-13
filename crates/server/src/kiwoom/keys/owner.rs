use std::sync::Arc;

use super::KeyRing;
use super::factory::Lane;
use crate::api::Broker;
use crate::key_owner_client::{KeyOwnerClient, KeyOwnerEvent, broker_key_fingerprint, contract_broker};
use crate::kiwoom::auth::Halt;
use crate::kiwoom::error::{CodeKey, Failure};
use crate::kiwoom::key_file::KeyId;

impl KeyRing {
    pub fn install_key_owner(self: &Arc<Self>, owner: Arc<KeyOwnerClient>) {
        if self.key_owner.set(owner.clone()).is_err() {
            return;
        }
        let ring = Arc::downgrade(self);
        let mut events = owner.subscribe();
        tokio::spawn(async move {
            loop {
                match events.recv().await {
                    Ok(KeyOwnerEvent::Lost { broker, fingerprint }) => {
                        let Some(ring) = ring.upgrade() else { return };
                        ring.halt_key_in_use(broker, fingerprint, Arc::clone(&owner));
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
                }
            }
        });
    }

    pub fn is_key_owner(&self, id: &KeyId) -> bool {
        let Some(owner) = self.key_owner.get() else { return true };
        let found = {
            let inner = self.lock();
            inner
                .entries
                .iter()
                .find(|entry| entry.id == *id)
                .filter(|entry| entry.broker == Broker::Kiwoom)
                .map(|entry| (contract_broker(entry.broker), broker_key_fingerprint(contract_broker(entry.broker), entry.credentials.app_key.expose())))
        };
        match found {
            Some((broker, fp)) => owner.is_owner_for_order(broker, fp),
            None => true,
        }
    }

    pub async fn claim_active_keys(&self) {
        let Some(owner) = self.key_owner.get().cloned() else { return };
        let targets: Vec<(contract::Broker, contract::envelope::BrokerKeyFingerprint)> = {
            let inner = self.lock();
            inner
                .entries
                .iter()
                .filter(|entry| !entry.disabled && entry.broker == Broker::Kiwoom && entry.halt().is_none())
                .map(|entry| (contract_broker(entry.broker), broker_key_fingerprint(contract_broker(entry.broker), entry.credentials.app_key.expose())))
                .collect()
        };
        for (broker, fp) in targets {
            let _ = owner.claim_before_issue(broker, fp).await;
        }
    }

    pub async fn release_key_owners(&self) {
        if let Some(owner) = self.key_owner.get() {
            owner.release_all().await;
        }
    }

    pub(super) fn release_owner_if_installed(&self, broker: Broker, app_key: &str) {
        if broker != Broker::Kiwoom {
            return;
        }
        let Some(owner) = self.key_owner.get().cloned() else { return };
        let cb = contract_broker(broker);
        let fp = broker_key_fingerprint(cb, app_key);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move { owner.release(cb, fp).await });
        }
    }

    pub(super) fn claim_owner_in_background(&self, broker: Broker, app_key: &str) {
        if broker != Broker::Kiwoom {
            return;
        }
        let Some(owner) = self.key_owner.get().cloned() else { return };
        let cb = contract_broker(broker);
        let fp = broker_key_fingerprint(cb, app_key);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let _ = owner.claim_before_issue(cb, fp).await;
            });
        }
    }

    pub fn arm_takeover_for(&self, id: Option<&KeyId>) {
        let Some(owner) = self.key_owner.get() else { return };
        let targets: Vec<(contract::Broker, contract::envelope::BrokerKeyFingerprint)> = {
            let inner = self.lock();
            let wanted = id.or(inner.market_lane_holder.as_ref());
            inner
                .entries
                .iter()
                .filter(|entry| entry.broker == Broker::Kiwoom && !entry.disabled && wanted == Some(&entry.id))
                .map(|entry| (contract_broker(entry.broker), broker_key_fingerprint(contract_broker(entry.broker), entry.credentials.app_key.expose())))
                .collect()
        };
        for (broker, fp) in targets {
            owner.arm_takeover(broker, fp);
        }
    }

    fn halt_key_in_use(self: &Arc<Self>, broker: contract::Broker, fingerprint: contract::envelope::BrokerKeyFingerprint, owner: Arc<KeyOwnerClient>) {
        let lane = {
            let inner = self.lock();
            inner
                .entries
                .iter()
                .find(|entry| contract_broker(entry.broker) == broker && broker_key_fingerprint(broker, entry.credentials.app_key.expose()) == fingerprint)
                .and_then(|entry| entry.kiwoom_lane().cloned())
        };
        let Some(lane) = lane else { return };
        lane.rest.auth().restore_halt(Halt::Rejected(Failure::restored_auth_block(CodeKey::Rest(8005))));
        lane.link.disconnect();
        let mut halted = lane.rest.auth().watch_halted();
        tokio::spawn(async move {
            while halted.changed().await.is_ok() {
                if halted.borrow().is_none() {
                    owner.arm_takeover(broker, fingerprint);
                    return;
                }
            }
        });
        let ring = Arc::clone(self);
        tokio::spawn(async move { ring.reconcile_async().await });
    }

    pub async fn reconnect_all_kiwoom(self: &Arc<Self>, acknowledged: bool) {
        let (lanes, targets): (Vec<Lane>, Vec<(contract::Broker, contract::envelope::BrokerKeyFingerprint)>) = {
            let inner = self.lock();
            let mut lanes = Vec::new();
            let mut targets = Vec::new();
            for entry in inner.entries.iter().filter(|entry| !entry.disabled) {
                if let Some(lane) = entry.kiwoom_lane() {
                    lanes.push(lane.clone());
                    let cb = contract_broker(entry.broker);
                    targets.push((cb, broker_key_fingerprint(cb, entry.credentials.app_key.expose())));
                }
            }
            (lanes, targets)
        };
        if acknowledged && let Some(owner) = self.key_owner.get() {
            for (broker, fp) in targets {
                owner.arm_takeover(broker, fp);
            }
        }
        {
            let _guard = self.begin_ip_halt_reconnect();
            futures::future::join_all(lanes.iter().map(|lane| lane.link.connect_until_waiting(acknowledged))).await;
        }
        self.reconcile_async().await;
    }
}
