use contract::Broker;
use contract::envelope::BrokerKeyFingerprint;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, LeaseUntil};
use contract::secret::SecretText;
use contract::ticket::AccountId;

use crate::lease::LeaseKey;
use crate::limit::RateWindows;
use crate::proof::KeyDigest;

#[derive(Debug)]
pub(crate) enum Credential {
    Kiwoom { access_token: SecretText, expires_at: i64 },
    Kis { app_key: SecretText, app_secret: SecretText, access_token: SecretText, approval_key: Option<SecretText>, expires_at: i64, hts_id: Option<String> },
}


impl Credential {
    fn access_token(&self) -> &SecretText {
        match self {
            Credential::Kiwoom { access_token, .. } | Credential::Kis { access_token, .. } => access_token,
        }
    }

    fn expires_at(&self) -> i64 {
        match self {
            Credential::Kiwoom { expires_at, .. } | Credential::Kis { expires_at, .. } => *expires_at,
        }
    }
}

#[derive(Debug)]
pub(crate) struct KeySlot {
    pub broker: Broker,
    pub label: String,
    pub fingerprint: BrokerKeyFingerprint,
    pub lease: LeaseKey,
    pub digest: KeyDigest,
    pub credential: Credential,
    pub limits: RateWindows,
    pub verified_account: Option<BrokerAccountNo>,
    pub claimed_account: Option<BrokerAccountNo>,
}

fn route_of(slot: &KeySlot) -> Route {
    Route {
        fingerprint: slot.fingerprint,
        credential: match &slot.credential {
            Credential::Kiwoom { access_token, .. } => CallCredential::Kiwoom { access_token: access_token.clone() },
            Credential::Kis { app_key, app_secret, access_token, hts_id, .. } => CallCredential::Kis { app_key: app_key.clone(), app_secret: app_secret.clone(), access_token: access_token.clone(), hts_id: hts_id.clone() },
        },
        verified: slot.verified_account.clone(),
    }
}

pub(crate) fn same_account(a: &BrokerAccountNo, b: &BrokerAccountNo) -> bool {
    a.as_str().replace('-', "") == b.as_str().replace('-', "")
}

#[derive(Clone)]
pub(crate) enum CallCredential {
    Kiwoom { access_token: SecretText },
    Kis { app_key: SecretText, app_secret: SecretText, access_token: SecretText, hts_id: Option<String> },
}

#[derive(Clone)]
pub(crate) struct Route {
    pub fingerprint: BrokerKeyFingerprint,
    pub credential: CallCredential,
    pub verified: Option<BrokerAccountNo>,
}

impl std::fmt::Debug for Route {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Route").field("fingerprint", &self.fingerprint).finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    Attached { connections: u32 },
    Detached { since_ms: i64 },
}

#[derive(Debug)]
pub struct Actor {
    watches: std::collections::HashMap<BrokerAccountRef, crate::watch::WatchTask>,
    account: AccountId,
    owner: u64,
    keys: Vec<KeySlot>,
    presence: Presence,
    lease: LeaseUntil,
    order_switch: bool,
}

impl Actor {
    pub(crate) fn new(account: AccountId, owner: u64, keys: Vec<KeySlot>, now_ms: i64) -> Actor {
        Actor { watches: std::collections::HashMap::new(), account, owner, keys, presence: Presence::Detached { since_ms: now_ms }, lease: LeaseUntil::GracePeriod, order_switch: false }
    }

    pub(crate) fn owner(&self) -> u64 {
        self.owner
    }

    pub fn account(&self) -> AccountId {
        self.account
    }

    pub fn brokers(&self) -> Vec<Broker> {
        let mut brokers: Vec<Broker> = Vec::new();
        for slot in &self.keys {
            if !brokers.contains(&slot.broker) {
                brokers.push(slot.broker);
            }
        }
        brokers
    }

    pub fn fingerprints(&self) -> Vec<BrokerKeyFingerprint> {
        self.keys.iter().map(|slot| slot.fingerprint).collect()
    }

    pub fn holds_app_secret(&self, fingerprint: &BrokerKeyFingerprint) -> Option<bool> {
        self.keys.iter().find(|slot| slot.fingerprint == *fingerprint).map(|slot| matches!(slot.credential, Credential::Kis { .. }))
    }

    pub fn access_token(&self, fingerprint: &BrokerKeyFingerprint) -> Option<&SecretText> {
        self.keys.iter().find(|slot| slot.fingerprint == *fingerprint).map(|slot| slot.credential.access_token())
    }

    pub fn token_expires_at(&self, fingerprint: &BrokerKeyFingerprint) -> Option<i64> {
        self.keys.iter().find(|slot| slot.fingerprint == *fingerprint).map(|slot| slot.credential.expires_at())
    }

    pub fn kis_credentials(&self, fingerprint: &BrokerKeyFingerprint) -> Option<(&SecretText, &SecretText, Option<&SecretText>)> {
        self.keys.iter().find(|slot| slot.fingerprint == *fingerprint).and_then(|slot| match &slot.credential {
            Credential::Kis { app_key, app_secret, approval_key, .. } => Some((app_key, app_secret, approval_key.as_ref())),
            Credential::Kiwoom { .. } => None,
        })
    }

    pub fn presence(&self) -> Presence {
        self.presence
    }

    pub fn lease(&self) -> LeaseUntil {
        self.lease
    }

    pub fn order_switch(&self) -> bool {
        self.order_switch
    }

    pub fn limits(&self, fingerprint: &BrokerKeyFingerprint) -> Option<&RateWindows> {
        self.keys.iter().find(|slot| slot.fingerprint == *fingerprint).map(|slot| &slot.limits)
    }

    pub fn limits_mut(&mut self, fingerprint: &BrokerKeyFingerprint) -> Option<&mut RateWindows> {
        self.keys.iter_mut().find(|slot| slot.fingerprint == *fingerprint).map(|slot| &mut slot.limits)
    }

    pub(crate) fn key_routes(&self) -> Vec<(Broker, String, Route, Option<BrokerAccountNo>)> {
        self.keys.iter().map(|slot| (slot.broker, slot.label.clone(), route_of(slot), slot.claimed_account.clone())).collect()
    }

    pub(crate) fn routes(&self, target: &BrokerAccountRef) -> Vec<Route> {
        let route = route_of;
        let candidates = self.keys.iter().filter(|slot| slot.broker == target.broker);
        let verified = candidates.clone().filter(|slot| slot.verified_account.as_ref().is_some_and(|account| same_account(account, &target.broker_account))).map(route);
        let unverified = candidates.filter(|slot| slot.verified_account.is_none()).map(route);
        verified.chain(unverified).collect()
    }

    pub(crate) fn watching(&mut self, target: &BrokerAccountRef) -> bool {
        self.watches.retain(|_, task| !task.finished());
        self.watches.contains_key(target)
    }

    pub(crate) fn add_watch(&mut self, target: BrokerAccountRef, task: crate::watch::WatchTask) {
        self.watches.insert(target, task);
    }

    pub(crate) fn remove_watch(&mut self, target: &BrokerAccountRef) -> bool {
        self.watches.remove(target).is_some()
    }

    pub fn watch_count(&self) -> usize {
        self.watches.len()
    }

    pub(crate) fn verify(&mut self, fingerprint: &BrokerKeyFingerprint, account: BrokerAccountNo) {
        if let Some(slot) = self.keys.iter_mut().find(|slot| slot.fingerprint == *fingerprint) {
            slot.verified_account = Some(account);
        }
    }

    pub fn verified_account(&self, fingerprint: &BrokerKeyFingerprint) -> Option<&BrokerAccountNo> {
        self.keys.iter().find(|slot| slot.fingerprint == *fingerprint).and_then(|slot| slot.verified_account.as_ref())
    }

    pub(crate) fn lease_keys(&self) -> impl Iterator<Item = LeaseKey> + '_ {
        self.keys.iter().map(|slot| slot.lease)
    }

    pub(crate) fn same_keys(&self, digests: &[KeyDigest]) -> bool {
        self.keys.len() == digests.len() && self.keys.iter().all(|slot| digests.contains(&slot.digest))
    }

    pub(crate) fn inherit(&mut self, previous: &Actor) {
        self.presence = previous.presence;
        self.lease = previous.lease;
    }

    pub(crate) fn set_order_switch(&mut self, enabled: bool) {
        self.order_switch = enabled;
    }

    pub(crate) fn set_lease(&mut self, until: LeaseUntil) {
        self.lease = until;
    }

    pub(crate) fn attach(&mut self) {
        self.presence = match self.presence {
            Presence::Attached { connections } => Presence::Attached { connections: connections.saturating_add(1) },
            Presence::Detached { .. } => Presence::Attached { connections: 1 },
        };
    }

    pub(crate) fn detach(&mut self, now_ms: i64) {
        self.presence = match self.presence {
            Presence::Attached { connections } if connections > 1 => Presence::Attached { connections: connections - 1 },
            Presence::Attached { .. } => Presence::Detached { since_ms: now_ms },
            detached => detached,
        };
    }
}
