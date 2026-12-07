use super::MemoryStore;
use contract::Broker;
use contract::device::DeviceKeyFingerprint;
use contract::key_owner::{KEY_OWNER_STALE_AFTER_MS, KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace, KeyOwnerView};
use contract::ticket::AccountId;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyOwnerRequest {
    pub account: AccountId,
    pub broker: Broker,
    pub key_fingerprint: KeyOwnerFingerprint,
    pub place: KeyOwnerPlace,
    pub holder: KeyOwnerHolder,
    pub takeover: bool,
    pub device_key: Option<DeviceKeyFingerprint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyOwnerPrior {
    pub account: AccountId,
    pub place: KeyOwnerPlace,
    pub stale: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyOwnerTransition {
    Refreshed,
    Opened,
    Replaced(KeyOwnerPrior),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyOwnerClaimOutcome {
    Owned(KeyOwnerTransition),
    Held { account: AccountId, place: KeyOwnerPlace, since_ms: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyOwnerBeatOutcome {
    Beat { order_version: i64 },
    TakenOver,
    NotOwner,
}

pub(super) fn key_owner_stale(beat_at_ms: i64, now_ms: i64) -> bool {
    now_ms.saturating_sub(beat_at_ms) > KEY_OWNER_STALE_AFTER_MS
}

struct KeyOwnerRow {
    account: AccountId,
    place: KeyOwnerPlace,
    holder: KeyOwnerHolder,
    claimed_at_ms: i64,
    beat_at_ms: i64,
}

type KeyOwnerKey = (u8, String);

#[derive(Default)]
pub(super) struct KeyOwnerTable {
    rows: HashMap<KeyOwnerKey, KeyOwnerRow>,
}

impl KeyOwnerTable {
    pub(super) fn forget_account(&mut self, account: AccountId) {
        self.rows.retain(|_, row| row.account != account);
    }

    pub(super) fn len_for(&self, account: AccountId) -> usize {
        self.rows.values().filter(|row| row.account == account).count()
    }
}

fn key_of(broker: Broker, fingerprint: &KeyOwnerFingerprint) -> KeyOwnerKey {
    (broker.wire(), fingerprint.as_str().to_owned())
}

impl MemoryStore {
    pub fn claim_key_owner(&self, request: KeyOwnerRequest, now_ms: i64) -> KeyOwnerClaimOutcome {
        let mut table = self.key_owner_rows();
        let fresh = KeyOwnerRow { account: request.account, place: request.place, holder: request.holder.clone(), claimed_at_ms: now_ms, beat_at_ms: now_ms };
        let Some(row) = table.rows.get_mut(&key_of(request.broker, &request.key_fingerprint)) else {
            table.rows.insert(key_of(request.broker, &request.key_fingerprint), fresh);
            return KeyOwnerClaimOutcome::Owned(KeyOwnerTransition::Opened);
        };
        let same_account = row.account == request.account;
        if same_account && row.holder == request.holder {
            row.place = request.place;
            row.beat_at_ms = now_ms;
            return KeyOwnerClaimOutcome::Owned(KeyOwnerTransition::Refreshed);
        }
        let stale = key_owner_stale(row.beat_at_ms, now_ms);
        if stale || (request.takeover && same_account) {
            let prior = KeyOwnerPrior { account: row.account, place: row.place, stale };
            *row = fresh;
            return KeyOwnerClaimOutcome::Owned(KeyOwnerTransition::Replaced(prior));
        }
        KeyOwnerClaimOutcome::Held { account: row.account, place: row.place, since_ms: row.claimed_at_ms }
    }

    pub fn beat_key_owner(&self, account: AccountId, broker: Broker, key_fingerprint: &KeyOwnerFingerprint, holder: &KeyOwnerHolder, now_ms: i64) -> KeyOwnerBeatOutcome {
        {
            let mut table = self.key_owner_rows();
            let Some(row) = table.rows.get_mut(&key_of(broker, key_fingerprint)).filter(|row| row.account == account) else { return KeyOwnerBeatOutcome::NotOwner };
            if row.holder != *holder {
                return KeyOwnerBeatOutcome::TakenOver;
            }
            row.beat_at_ms = now_ms;
        }
        KeyOwnerBeatOutcome::Beat { order_version: self.order_version_at(account, now_ms) }
    }

    pub fn release_key_owner(&self, account: AccountId, broker: Broker, key_fingerprint: &KeyOwnerFingerprint, holder: &KeyOwnerHolder) -> Option<KeyOwnerPlace> {
        let mut table = self.key_owner_rows();
        let key = key_of(broker, key_fingerprint);
        let place = table.rows.get(&key).filter(|row| row.account == account && row.holder == *holder).map(|row| row.place)?;
        table.rows.remove(&key);
        Some(place)
    }

    pub fn key_owners(&self, account: AccountId) -> Vec<KeyOwnerView> {
        let table = self.key_owner_rows();
        let mut views: Vec<KeyOwnerView> = table
            .rows
            .iter()
            .filter(|(_, row)| row.account == account)
            .filter_map(|((wire, fingerprint), row)| {
                let broker = [Broker::Kiwoom, Broker::Kis].into_iter().find(|broker| broker.wire() == *wire)?;
                Some(KeyOwnerView { broker, key_fingerprint: KeyOwnerFingerprint::parse(fingerprint).ok()?, place: row.place, since_ms: row.claimed_at_ms, beat_at_ms: row.beat_at_ms })
            })
            .collect();
        views.sort_by(|a, b| (a.broker.wire(), a.key_fingerprint.as_str()).cmp(&(b.broker.wire(), b.key_fingerprint.as_str())));
        views
    }

    pub fn key_owner_rows_of(&self, account: AccountId) -> usize {
        self.key_owner_rows().len_for(account)
    }
}
