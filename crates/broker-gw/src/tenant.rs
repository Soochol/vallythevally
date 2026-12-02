use contract::device::DeviceKeyFingerprint;
use contract::ticket::{AccountId, CellId, TicketError, TicketId, TicketPublicKey, TicketTarget};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TenantCtx {
    account: AccountId,
    device_key: DeviceKeyFingerprint,
    cell: CellId,
    ticket_id: TicketId,
    expires_at: i64,
}

impl TenantCtx {
    pub fn from_ticket(key: &TicketPublicKey, ticket: &str, cell: CellId, now_secs: i64) -> Result<TenantCtx, TicketError> {
        let claims = key.verify(ticket, TicketTarget::Gw(cell), now_secs)?;
        Ok(TenantCtx { account: claims.account(), device_key: claims.device_key(), cell, ticket_id: claims.ticket_id(), expires_at: claims.expires_at() })
    }

    pub(crate) const fn for_lease(account: AccountId, device_key: DeviceKeyFingerprint, cell: CellId, expires_at: i64) -> TenantCtx {
        TenantCtx { account, device_key, cell, ticket_id: TicketId::from_bytes([0; 16]), expires_at }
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

    pub const fn ticket_id(&self) -> TicketId {
        self.ticket_id
    }

    pub const fn ticket_expires_at(&self) -> i64 {
        self.expires_at
    }
}
