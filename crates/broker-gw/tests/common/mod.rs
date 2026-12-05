#![allow(dead_code)]

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

use broker_gw::{BrokerFailure, BrokerPort, Cell, CellConfig, GatewaySecret, IssuedToken, MemoryLeases, TenantCtx};
use contract::Broker;
use contract::device::DeviceKeyFingerprint;
use contract::envelope::{BrokerKey, KeyBundle, VaultReturnKey};
use contract::gateway::{GatewayCall, GatewayErrorCode, GatewayOutcome, GatewayRequest, GatewayResponse, RequestId};
use contract::secret::SecretText;
use contract::ticket::{AccountId, Audience, CellId, TicketClaims, TicketId, TicketSigner};

pub const NOW_MS: i64 = 1_795_000_000_000;
pub const NOW_SECS: i64 = NOW_MS / 1000;
pub const CELL: CellId = CellId(3);
pub const GATEWAY_SEED: [u8; 32] = [11; 32];

pub fn gateway_secret() -> GatewaySecret {
    GatewaySecret::from_seed(&GATEWAY_SEED)
}

pub fn signer() -> TicketSigner {
    TicketSigner::from_seed(&[7; 32]).unwrap()
}

pub fn ticket(audience: Audience, cell: Option<CellId>, account: u8, issued_at: i64) -> String {
    static NEXT_TICKET: AtomicU64 = AtomicU64::new(1);
    let mut id = [9u8; 16];
    id[..8].copy_from_slice(&NEXT_TICKET.fetch_add(1, Ordering::SeqCst).to_le_bytes());
    let claims = TicketClaims::new(audience, cell, AccountId::from_bytes([account; 16]), DeviceKeyFingerprint::from_bytes([account; 32]), TicketId::from_bytes(id), issued_at).unwrap();
    signer().sign(&claims)
}

pub fn tenant_with_device(account: u8, device: DeviceKeyFingerprint, cell: CellId) -> TenantCtx {
    static NEXT_DEVICE_TICKET: AtomicU64 = AtomicU64::new(1 << 40);
    let mut id = [7u8; 16];
    id[..8].copy_from_slice(&NEXT_DEVICE_TICKET.fetch_add(1, Ordering::SeqCst).to_le_bytes());
    let claims = TicketClaims::new(Audience::Gw, Some(cell), AccountId::from_bytes([account; 16]), device, TicketId::from_bytes(id), NOW_SECS).unwrap();
    TenantCtx::from_ticket(&signer().public_key(), &signer().sign(&claims), cell, NOW_SECS).unwrap()
}

pub fn tenant(account: u8, cell: CellId) -> TenantCtx {
    TenantCtx::from_ticket(&signer().public_key(), &ticket(Audience::Gw, Some(cell), account, NOW_SECS), cell, NOW_SECS).unwrap()
}

pub fn key(broker: Broker, name: &str) -> BrokerKey {
    BrokerKey { broker, label: name.to_owned(), app_key: SecretText::new(format!("SYNTH-APPKEY-{name}")), app_secret: SecretText::new(format!("SYNTH-SECRET-{name}")), hts_id: None, account_no: None }
}

pub fn bundle(keys: Vec<BrokerKey>) -> KeyBundle {
    KeyBundle { keys, tokens: Vec::new(), token_return_key: VaultReturnKey::from_bytes([4; 65]) }
}

#[derive(Default)]
pub struct SyntheticBroker {
    pub issued: AtomicUsize,
    pub fail: Mutex<Option<BrokerFailure>>,
    pub hang: bool,
}

impl BrokerPort for SyntheticBroker {
    async fn issue_token(&self, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        if self.hang {
            std::future::pending::<()>().await;
        }
        if let Some(failure) = *self.fail.lock().unwrap() {
            return Err(failure);
        }
        let n = self.issued.fetch_add(1, Ordering::SeqCst);
        Ok(IssuedToken {
            access_token: SecretText::new(format!("SYNTH-TOKEN-{n}-{}", key.label)),
            approval_key: (key.broker == Broker::Kis).then(|| SecretText::new(format!("SYNTH-APPROVAL-{n}"))),
            expires_at: NOW_SECS + 86_400,
        })
    }
}

impl SyntheticBroker {
    pub fn issued(&self) -> usize {
        self.issued.load(Ordering::SeqCst)
    }
}

pub fn cell_with(leases: MemoryLeases, id: CellId) -> Mutex<Cell<MemoryLeases>> {
    Mutex::new(Cell::new(CellConfig::new(id), leases, gateway_secret()))
}

pub fn request(call: GatewayCall) -> GatewayRequest {
    GatewayRequest { id: RequestId(1), call }
}

pub fn error_code(response: &GatewayResponse) -> Option<GatewayErrorCode> {
    match &response.outcome {
        GatewayOutcome::Err { error } => Some(error.code),
        GatewayOutcome::Ok { .. } => None,
    }
}


pub mod sealing {
    use broker_gw::TenantCtx;
    use contract::envelope::{EnvelopeNonce, GatewayPublicKey, HPKE_ENC_BYTES, KeyBundle, RecipientKeyId, SealPurpose, SealedEnvelope, TokenReturn, VaultReturnKey};
    use hpke::aead::AesGcm256;
    use hpke::kdf::HkdfSha256;
    use hpke::kem::DhP256HkdfSha256;
    use hpke::{Deserializable, Kem, OpModeR, OpModeS, Serializable};

    pub fn seal_keys(bundle: &KeyBundle, to: &GatewayPublicKey, recipient: RecipientKeyId, ctx: &TenantCtx, expires_at: i64, nonce: [u8; 16]) -> SealedEnvelope {
        let public = <DhP256HkdfSha256 as Kem>::PublicKey::from_bytes(to.as_bytes()).unwrap();
        let mut envelope = SealedEnvelope { purpose: SealPurpose::KeysToGateway, recipient, expires_at, nonce: EnvelopeNonce::from_bytes(nonce), enc: [0; HPKE_ENC_BYTES], ciphertext: Vec::new() };
        let aad = envelope.aad(ctx.account(), ctx.device_key());
        let plaintext = serde_json::to_vec(bundle).unwrap();
        let (encapped, ciphertext) = hpke::single_shot_seal::<AesGcm256, HkdfSha256, DhP256HkdfSha256>(&OpModeS::Base, &public, SealPurpose::KeysToGateway.hpke_info(), &plaintext, &aad).unwrap();
        envelope.enc.copy_from_slice(&encapped.to_bytes());
        envelope.ciphertext = ciphertext;
        envelope
    }

    pub fn vault_return_key(seed: &[u8; 32]) -> VaultReturnKey {
        let (_, public) = DhP256HkdfSha256::derive_keypair(seed);
        let mut bytes = [0u8; HPKE_ENC_BYTES];
        bytes.copy_from_slice(&public.to_bytes());
        VaultReturnKey::from_bytes(bytes)
    }

    pub fn open_tokens(seed: &[u8; 32], envelope: &SealedEnvelope, ctx: &TenantCtx) -> Option<TokenReturn> {
        let (private, _) = DhP256HkdfSha256::derive_keypair(seed);
        let encapped = <DhP256HkdfSha256 as Kem>::EncappedKey::from_bytes(&envelope.enc).ok()?;
        let aad = envelope.aad(ctx.account(), ctx.device_key());
        let plaintext = hpke::single_shot_open::<AesGcm256, HkdfSha256, DhP256HkdfSha256>(&OpModeR::Base, &private, &encapped, SealPurpose::TokensToVault.hpke_info(), &envelope.ciphertext, &aad).ok()?;
        serde_json::from_slice(&plaintext).ok()
    }
}

impl broker_gw::AccountPort for SyntheticBroker {
    async fn kiwoom_call(&self, tr: server::trading::TradingApiId, _token: &SecretText, _body: &str, _next: Option<&str>) -> Result<broker_gw::Page, broker_gw::CallFailure> {
        match tr {
            server::trading::TradingApiId::Ka00001 => Ok(broker_gw::Page { body: r#"{"return_code":0,"return_msg":"","acctNo":"1234567890"}"#.to_owned(), next: None }),
            _ => Err(broker_gw::CallFailure::Refused(GatewayErrorCode::Unsupported)),
        }
    }
}

pub mod device;
pub mod synthetic;

pub mod scripted {
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    use broker_gw::{AccountLink, AccountSocket};
    use futures_util::future::BoxFuture;
    use tokio::sync::mpsc;

    pub struct ScriptedLink {
        pub from_gateway: mpsc::UnboundedSender<String>,
        pub to_gateway: mpsc::UnboundedReceiver<String>,
    }

    impl AccountLink for ScriptedLink {
        fn send(&mut self, text: String) -> BoxFuture<'_, bool> {
            let ok = self.from_gateway.send(text).is_ok();
            Box::pin(async move { ok })
        }

        fn recv(&mut self) -> BoxFuture<'_, Option<String>> {
            Box::pin(self.to_gateway.recv())
        }
    }

    pub struct Peer {
        pub sent: mpsc::UnboundedReceiver<String>,
        pub push: mpsc::UnboundedSender<String>,
    }

    #[derive(Default)]
    pub struct ScriptedSocket {
        pub connects: Mutex<usize>,
        pub peers: Mutex<VecDeque<ScriptedLink>>,
    }

    impl ScriptedSocket {
        pub fn prepare(&self) -> Peer {
            let (from_gateway, sent) = mpsc::unbounded_channel();
            let (push, to_gateway) = mpsc::unbounded_channel();
            self.peers.lock().unwrap().push_back(ScriptedLink { from_gateway, to_gateway });
            Peer { sent, push }
        }
    }

    pub struct SharedSocket(pub Arc<ScriptedSocket>);

    impl AccountSocket for SharedSocket {
        fn connect(&self, _broker: contract::Broker) -> BoxFuture<'static, Option<Box<dyn AccountLink>>> {
            *self.0.connects.lock().unwrap() += 1;
            let link = self.0.peers.lock().unwrap().pop_front();
            Box::pin(async move { link.map(|link| Box::new(link) as Box<dyn AccountLink>) })
        }
    }
}

