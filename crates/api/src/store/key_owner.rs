use contract::Broker;
use contract::device::DeviceKeyFingerprint;
use contract::key_owner::{KEY_OWNER_STALE_AFTER_MS, KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace};
use contract::ticket::AccountId;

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
