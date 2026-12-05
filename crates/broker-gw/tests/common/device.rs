use broker_gw::TenantCtx;
use contract::device::{DevicePublicKey, DeviceSignature};
use contract::gateway::{GatewayCall, IdempotencyKey, OrderCommand, SignedOrder, SignedOrderSwitch};
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};

use super::{CELL, tenant_with_device};

pub struct Device {
    pair: EcdsaKeyPair,
    rng: SystemRandom,
}

impl Device {
    pub fn new() -> Device {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        Device { pair: EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap(), rng }
    }

    pub fn public_key(&self) -> DevicePublicKey {
        DevicePublicKey::parse(self.pair.public_key().as_ref()).unwrap()
    }

    fn sign(&self, message: &str) -> DeviceSignature {
        DeviceSignature::from_bytes(self.pair.sign(&self.rng, message.as_bytes()).unwrap().as_ref().try_into().unwrap())
    }

    pub fn tenant(&self, account: u8) -> TenantCtx {
        tenant_with_device(account, self.public_key().fingerprint(), CELL)
    }

    pub fn switch_on(&self, signed_at_ms: i64) -> GatewayCall {
        GatewayCall::OrderSwitch { switch: SignedOrderSwitch { device_key: self.public_key(), enabled: true, signed_at_ms, signature: self.sign(&SignedOrderSwitch::signing_input(true, signed_at_ms)) } }
    }

    pub fn order(&self, key: &str, command: OrderCommand, signed_at_ms: i64) -> GatewayCall {
        let mut order = SignedOrder { device_key: self.public_key(), command, idempotency_key: IdempotencyKey::parse(key).unwrap(), signed_at_ms, signature: DeviceSignature::from_bytes([0; 64]) };
        order.signature = self.sign(&order.signing_input());
        GatewayCall::Order { order, cash_only: false }
    }
}
