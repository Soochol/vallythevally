use std::sync::Mutex;

use contract::accumulate::{AccumulateRunReply, AccumulateRunRequest, AccumulateSkip};
use contract::envelope::SealedEnvelope;
use contract::secret::SecretText;
use contract::gateway::{GatewayErrorCode, GatewayReply, LeaseUntil};

use crate::audit::AuditSink;
use crate::broker::{AccountPort, BrokerPort};
use crate::cell::{Cell, ConnectError, connect_keys, market_close_on};
use crate::desk::{Call, error, refused_by_mode};
use crate::envelope::{GatewayKey, open_lease};
use crate::lease::LeaseTable;
use crate::tenant::TenantCtx;

pub struct LeaseRunner {
    pub key: GatewayKey,
    pub certificate: contract::envelope::GatewayKeyCertificate,
    pub internal_token: SecretText,
}

fn skipped(reason: AccumulateSkip) -> AccumulateRunReply {
    AccumulateRunReply::Skipped { reason }
}

fn refused(code: GatewayErrorCode) -> AccumulateRunReply {
    AccumulateRunReply::Refused { error: error(code) }
}

fn connect_code(failure: ConnectError) -> GatewayErrorCode {
    match failure {
        ConnectError::KeyInUse => GatewayErrorCode::KeyInUse,
        ConnectError::Busy => GatewayErrorCode::RateLimited,
        ConnectError::CellFull => GatewayErrorCode::CellFull,
        ConnectError::InvalidKeys => GatewayErrorCode::InvalidKeys,
        ConnectError::Broker { code, .. } => code,
        ConnectError::Revoked | ConnectError::WrongCell => GatewayErrorCode::NotConnected,
    }
}

pub(crate) async fn run<L: LeaseTable, B: BrokerPort + AccountPort>(cell: &Mutex<Cell<L>>, broker: &B, audit: &dyn AuditSink, runner: &LeaseRunner, request: &AccumulateRunRequest, now: &(dyn Fn() -> i64 + Send + Sync)) -> AccumulateRunReply {
    let now_ms = now();
    let fingerprint = request.device_key.fingerprint();
    let signed = &request.rule;
    if signed.device_key != fingerprint || signed.verify(&request.device_key).is_err() {
        return skipped(AccumulateSkip::BadRule);
    }
    if !signed.rule.active_at(now_ms) {
        return skipped(AccumulateSkip::RuleExpired);
    }
    let Some(key) = signed.rule.run_key(&request.run_date) else { return skipped(AccumulateSkip::BadRule) };
    let command = match signed.rule.order_for(&request.plan) {
        Ok(command) => command,
        Err(reason) => return skipped(reason),
    };
    let modes = cell.lock().expect("셀 잠금").modes();
    if let Some(code) = refused_by_mode(modes, &command) {
        return refused(code);
    }
    let Ok(envelope) = SealedEnvelope::from_base64url(&request.lease) else { return skipped(AccumulateSkip::NoLease) };
    let Ok(bundle) = open_lease(&runner.key, &envelope, request.account, fingerprint, now_ms.div_euclid(1000)) else { return skipped(AccumulateSkip::NoLease) };
    let cell_id = cell.lock().expect("셀 잠금").config().id;
    if request.cell != cell_id {
        return refused(GatewayErrorCode::NotConnected);
    }
    let ctx = TenantCtx::for_lease(request.account, fingerprint, cell_id, market_close_on(now_ms).div_euclid(1000));
    if let Err(failure) = connect_keys(cell, broker, &ctx, bundle.keys, Vec::new(), now_ms).await {
        return refused(connect_code(failure));
    }
    if let Some(actor) = cell.lock().expect("셀 잠금").actor_mut(&ctx) {
        actor.set_lease(LeaseUntil::MarketClose);
    }
    let call = Call { cell, ctx: &ctx, now };
    if !crate::reconcile::revive(&call, audit).await {
        return refused(GatewayErrorCode::BrokerUnavailable);
    }
    match crate::order::place_command(&call, broker, audit, key, &command, crate::order::OrderAuthority::Lease { order_allowed: bundle.order_allowed }, false).await {
        Ok(GatewayReply::OrderAccepted { order_no, duplicate }) => AccumulateRunReply::Accepted { order_no, duplicate },
        Ok(_) => refused(GatewayErrorCode::Unknown),
        Err(failure) if failure.code == GatewayErrorCode::OrderSwitchOff => skipped(AccumulateSkip::OrderSwitchOff),
        Err(failure) => AccumulateRunReply::Refused { error: failure },
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use contract::Broker;
    use contract::accumulate::{AccumulateBasis, AccumulateCycle, AccumulateOrderKind, AccumulatePlan, AccumulateRule, AccumulateRuleId, LeaseBundle, SignedAccumulateRule};
    use contract::device::{DevicePublicKey, DeviceSignature};
    use contract::envelope::{BrokerKey, EnvelopeNonce, GatewayKeyCertificate, HPKE_ENC_BYTES, RecipientKeyId, RootSignature, SealPurpose};
    use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayError, OrderPrice, OrderVenue};
    use hpke::aead::AesGcm256;
    use hpke::kdf::HkdfSha256;
    use hpke::kem::DhP256HkdfSha256;
    use hpke::{Deserializable, Kem, OpModeS, Serializable};
    use ring::rand::SystemRandom;
    use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};

    use super::*;
    use crate::audit::MemoryAudit;
    use crate::cell::testing::{CELL, CountingBroker, FakeOwners, START_MS, bare_cell, key};
    use crate::settings::{BrokerModes, GatewayMode};

    const ACCOUNT: contract::ticket::AccountId = contract::ticket::AccountId::from_bytes([7; 16]);

    struct Device {
        pair: EcdsaKeyPair,
        rng: SystemRandom,
    }

    impl Device {
        fn new() -> Device {
            let rng = SystemRandom::new();
            let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
            Device { pair: EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap(), rng }
        }

        fn public_key(&self) -> DevicePublicKey {
            DevicePublicKey::parse(self.pair.public_key().as_ref()).unwrap()
        }
    }

    fn runner() -> LeaseRunner {
        let key = GatewayKey::derive(RecipientKeyId(77), &[61; 32]);
        let certificate = GatewayKeyCertificate { recipient: key.recipient(), public_key: key.public_key(), not_after: START_MS / 1000 + 86_400, signature: RootSignature::from_bytes([0; 64]) };
        LeaseRunner { key, certificate, internal_token: SecretText::new("internal-token-for-tests".to_owned()) }
    }

    fn run_request(runner: &LeaseRunner, device: &Device, keys: Vec<BrokerKey>) -> AccumulateRunRequest {
        let rule = AccumulateRule {
            id: AccumulateRuleId::parse("rule-0001").unwrap(),
            target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("1234567890").unwrap() },
            symbol: contract::SymbolCode::parse("005930").unwrap(),
            basis: AccumulateBasis::Amount { won: 150_000 },
            cycle: AccumulateCycle::Daily,
            at_minute: 9 * 60 + 30,
            order_kind: AccumulateOrderKind::LimitCurrent,
            price_cap_won: Some(80_000),
            expires_at_ms: START_MS + 86_400_000,
        };
        let signature = device.pair.sign(&device.rng, rule.signing_input(START_MS - 1_000).as_bytes()).unwrap();
        let signed = SignedAccumulateRule { rule, device_key: device.public_key().fingerprint(), signed_at_ms: START_MS - 1_000, signature: DeviceSignature::from_bytes(signature.as_ref().try_into().unwrap()) };
        let public = <DhP256HkdfSha256 as Kem>::PublicKey::from_bytes(runner.key.public_key().as_bytes()).unwrap();
        let mut envelope = SealedEnvelope { purpose: SealPurpose::LeaseToGateway, recipient: runner.key.recipient(), expires_at: START_MS / 1000 + 86_400, nonce: EnvelopeNonce::from_bytes([5; 16]), enc: [0; HPKE_ENC_BYTES], ciphertext: Vec::new() };
        let aad = envelope.aad(ACCOUNT, device.public_key().fingerprint());
        let plaintext = serde_json::to_vec(&LeaseBundle { keys, order_allowed: true }).unwrap();
        let (encapped, ciphertext) = hpke::single_shot_seal::<AesGcm256, HkdfSha256, DhP256HkdfSha256>(&OpModeS::Base, &public, SealPurpose::LeaseToGateway.hpke_info(), &plaintext, &aad).unwrap();
        envelope.enc.copy_from_slice(&encapped.to_bytes());
        envelope.ciphertext = ciphertext;
        AccumulateRunRequest {
            account: ACCOUNT,
            cell: CELL,
            device_key: device.public_key(),
            lease: envelope.to_base64url().unwrap(),
            rule: signed,
            plan: AccumulatePlan { quantity: 2, price: OrderPrice::Limit { price: 71_000 }, reference_price_won: 71_000, venue: OrderVenue::Krx },
            run_date: "20261118".to_owned(),
        }
    }

    fn refusal(reply: AccumulateRunReply) -> GatewayErrorCode {
        match reply {
            AccumulateRunReply::Refused { error: GatewayError { code, .. } } => code,
            other => panic!("거절이어야 한다: {other:?}"),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_run_for_a_broker_that_is_not_on_is_refused_before_any_key_is_claimed() {
        for mode in [GatewayMode::Drain, GatewayMode::Off] {
            let fake = Arc::new(FakeOwners::default());
            let cell = Mutex::new(bare_cell().with_key_owners(fake.clone()).with_modes(BrokerModes { kiwoom: mode, kis: GatewayMode::On }));
            let (runner, device, broker) = (runner(), Device::new(), CountingBroker::default());
            let request = run_request(&runner, &device, vec![key(Broker::Kiwoom, "kw")]);
            let reply = run(&cell, &broker, &MemoryAudit::default(), &runner, &request, &|| START_MS).await;
            assert_eq!(refusal(reply), GatewayErrorCode::Unsupported, "{mode:?}");
            assert_eq!((fake.claim_count(), broker.issued(), cell.lock().unwrap().len()), (0, 0, 0), "{mode:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_run_whose_key_another_seat_holds_is_refused_as_key_in_use_without_a_token() {
        let fake = Arc::new(FakeOwners::default());
        fake.claim_in_use();
        let cell = Mutex::new(bare_cell().with_key_owners(fake.clone()));
        let (runner, device, broker) = (runner(), Device::new(), CountingBroker::default());
        let request = run_request(&runner, &device, vec![key(Broker::Kiwoom, "kw")]);
        let reply = run(&cell, &broker, &MemoryAudit::default(), &runner, &request, &|| START_MS).await;
        assert_eq!(refusal(reply), GatewayErrorCode::KeyInUse);
        assert_eq!((fake.claim_count(), broker.issued(), cell.lock().unwrap().len()), (1, 0, 0));
    }
}
