use contract::Broker;
use contract::envelope::BrokerKeyFingerprint;
use contract::gateway::LeaseUntil;
use contract::secret::SecretText;
use contract::ticket::AccountId;

use crate::lease::LeaseKey;
use crate::limit::RateWindows;
use crate::proof::KeyDigest;

#[derive(Debug)]
pub(crate) enum Credential {
    Kiwoom { access_token: SecretText, expires_at: i64 },
    Kis { app_key: SecretText, app_secret: SecretText, access_token: SecretText, approval_key: Option<SecretText>, expires_at: i64 },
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
    pub fingerprint: BrokerKeyFingerprint,
    pub lease: LeaseKey,
    pub digest: KeyDigest,
    pub credential: Credential,
    pub limits: RateWindows,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    Attached { connections: u32 },
    Detached { since_ms: i64 },
}

#[derive(Debug)]
pub struct Actor {
    account: AccountId,
    owner: u64,
    keys: Vec<KeySlot>,
    presence: Presence,
    lease: LeaseUntil,
    order_switch: bool,
}

impl Actor {
    pub(crate) fn new(account: AccountId, owner: u64, keys: Vec<KeySlot>, now_ms: i64) -> Actor {
        Actor { account, owner, keys, presence: Presence::Detached { since_ms: now_ms }, lease: LeaseUntil::GracePeriod, order_switch: false }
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
