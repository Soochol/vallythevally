#![allow(dead_code)]

use std::sync::atomic::{AtomicUsize, Ordering};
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
    let claims = TicketClaims::new(audience, cell, AccountId::from_bytes([account; 16]), DeviceKeyFingerprint::from_bytes([account; 32]), TicketId::from_bytes([9; 16]), issued_at).unwrap();
    signer().sign(&claims)
}

pub fn tenant(account: u8, cell: CellId) -> TenantCtx {
    TenantCtx::from_ticket(&signer().public_key(), &ticket(Audience::Gw, Some(cell), account, NOW_SECS), cell, NOW_SECS).unwrap()
}

pub fn key(broker: Broker, name: &str) -> BrokerKey {
    BrokerKey { broker, label: name.to_owned(), app_key: SecretText::new(format!("SYNTH-APPKEY-{name}")), app_secret: SecretText::new(format!("SYNTH-SECRET-{name}")) }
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

