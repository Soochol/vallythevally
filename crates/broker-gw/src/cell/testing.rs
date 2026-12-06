use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use contract::Broker;
use contract::device::DeviceKeyFingerprint;
use contract::envelope::BrokerKey;
use contract::key_owner::{GatewayKeyOwnerBeat, GatewayKeyOwnerClaim, KeyOwnerClaimed};
use contract::secret::SecretText;
use contract::ticket::{AccountId, CellId};
use futures_util::future::BoxFuture;

use super::owner::{BeatOutcome, ClaimOutcome, KeyOwnerApi};
use super::{Cell, CellConfig};
use crate::broker::{AccountPort, BrokerFailure, BrokerPort, IssuedToken};
use crate::lease::MemoryLeases;
use crate::proof::GatewaySecret;
use crate::tenant::TenantCtx;

pub(crate) const CELL: CellId = CellId(3);
pub(crate) const START_MS: i64 = 1_795_000_000_000;

#[derive(Default)]
pub(crate) struct FakeOwners {
    pub claim_script: Mutex<VecDeque<ClaimOutcome>>,
    pub beat_outcome: Mutex<Option<BeatOutcome>>,
    pub during_beat: Mutex<Option<Box<dyn Fn() + Send + Sync>>>,
    pub claims: Mutex<Vec<GatewayKeyOwnerClaim>>,
    pub beats: Mutex<Vec<GatewayKeyOwnerBeat>>,
    pub releases: Mutex<Vec<GatewayKeyOwnerBeat>>,
}

impl FakeOwners {
    pub(crate) fn script_claims(&self, outcomes: impl IntoIterator<Item = ClaimOutcome>) {
        self.claim_script.lock().unwrap().extend(outcomes);
    }

    pub(crate) fn claim_in_use(&self) {
        self.script_claims([ClaimOutcome::InUse]);
    }

    pub(crate) fn answer_beats(&self, outcome: BeatOutcome) {
        *self.beat_outcome.lock().unwrap() = Some(outcome);
    }

    pub(crate) fn claim_count(&self) -> usize {
        self.claims.lock().unwrap().len()
    }

    pub(crate) fn beat_count(&self) -> usize {
        self.beats.lock().unwrap().len()
    }

    pub(crate) fn release_count(&self) -> usize {
        self.releases.lock().unwrap().len()
    }
}

impl KeyOwnerApi for FakeOwners {
    fn claim(&self, claim: GatewayKeyOwnerClaim) -> BoxFuture<'_, ClaimOutcome> {
        self.claims.lock().unwrap().push(claim);
        let outcome = self.claim_script.lock().unwrap().pop_front().unwrap_or(ClaimOutcome::Owned(KeyOwnerClaimed::owned()));
        Box::pin(async move { outcome })
    }

    fn beat(&self, beat: GatewayKeyOwnerBeat) -> BoxFuture<'_, BeatOutcome> {
        self.beats.lock().unwrap().push(beat);
        if let Some(hook) = self.during_beat.lock().unwrap().as_ref() {
            hook();
        }
        let outcome = self.beat_outcome.lock().unwrap().unwrap_or(BeatOutcome::Kept);
        Box::pin(async move { outcome })
    }

    fn release(&self, release: GatewayKeyOwnerBeat) -> BoxFuture<'_, bool> {
        self.releases.lock().unwrap().push(release);
        Box::pin(async { true })
    }
}

#[derive(Default)]
pub(crate) struct CountingBroker {
    issued: AtomicUsize,
}

impl CountingBroker {
    pub(crate) fn issued(&self) -> usize {
        self.issued.load(Ordering::SeqCst)
    }
}

impl BrokerPort for CountingBroker {
    async fn issue_token(&self, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        let n = self.issued.fetch_add(1, Ordering::SeqCst);
        Ok(IssuedToken {
            access_token: SecretText::new(format!("SYNTH-TOKEN-{n}-{}", key.label)),
            approval_key: (key.broker == Broker::Kis).then(|| SecretText::new(format!("SYNTH-APPROVAL-{n}"))),
            expires_at: START_MS / 1000 + 86_400,
        })
    }
}

impl AccountPort for CountingBroker {}

pub(crate) fn key(broker: Broker, name: &str) -> BrokerKey {
    BrokerKey { broker, label: name.to_owned(), app_key: SecretText::new(format!("SYNTH-APPKEY-{name}")), app_secret: SecretText::new(format!("SYNTH-SECRET-{name}")), hts_id: None, account_no: None }
}

pub(crate) fn tenant(account: u8) -> TenantCtx {
    TenantCtx::for_lease(AccountId::from_bytes([account; 16]), DeviceKeyFingerprint::from_bytes([account; 32]), CELL, START_MS / 1000 + 86_400)
}

pub(crate) fn bare_cell() -> Cell<MemoryLeases> {
    Cell::new(CellConfig::new(CELL), MemoryLeases::default(), GatewaySecret::from_seed(&[11; 32]))
}

pub(crate) fn world_with(fake: &Arc<FakeOwners>) -> Arc<Mutex<Cell<MemoryLeases>>> {
    Arc::new(Mutex::new(bare_cell().with_key_owners(fake.clone())))
}
