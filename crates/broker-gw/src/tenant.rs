use contract::device::DeviceKeyFingerprint;
use contract::ticket::{AccountId, CellId, TicketError, TicketPublicKey, TicketTarget};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TenantCtx {
    account: AccountId,
    device_key: DeviceKeyFingerprint,
    cell: CellId,
}

impl TenantCtx {
    pub fn from_ticket(key: &TicketPublicKey, ticket: &str, cell: CellId, now_secs: i64) -> Result<TenantCtx, TicketError> {
        let claims = key.verify(ticket, TicketTarget::Gw(cell), now_secs)?;
        Ok(TenantCtx { account: claims.account(), device_key: claims.device_key(), cell })
    }

    pub const fn account(&self) -> AccountId {
        self.account
    }

    pub const fn device_key(&self) -> DeviceKeyFingerprint {
        self.device_key
    }

    pub const fn cell(&self) -> CellId {
        self.cell
    }
}
