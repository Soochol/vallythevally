use std::collections::HashSet;
use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use contract::device::DeviceKeyFingerprint;
use contract::ops::Role;
use contract::ticket::AccountId;

use crate::app::AppState;
use crate::error::ApiError;
use crate::secrets::sha256;

pub(crate) struct Roles<'a> {
    pub(crate) operators: &'a HashSet<AccountId>,
    pub(crate) catalog_editors: &'a HashSet<AccountId>,
}

impl Roles<'_> {
    pub(crate) fn is_operator(&self, account: AccountId) -> bool {
        self.operators.contains(&account)
    }

    pub(crate) fn is_catalog_editor(&self, account: AccountId) -> bool {
        self.is_operator(account) || self.catalog_editors.contains(&account)
    }

    pub(crate) fn roles_of(&self, account: AccountId) -> Vec<Role> {
        let operator = self.is_operator(account);
        let catalog_editor = operator || self.catalog_editors.contains(&account);
        [(operator, Role::Operator), (catalog_editor, Role::CatalogEditor)].into_iter().filter_map(|(held, role)| held.then_some(role)).collect()
    }
}

#[derive(Clone)]
pub(crate) struct RequireRole {
    pub(crate) account: AccountId,
    pub(crate) session_digest: Vec<u8>,
    pub(crate) device_key: Option<DeviceKeyFingerprint>,
}

impl FromRequestParts<Arc<AppState>> for RequireRole {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &Arc<AppState>) -> Result<Self, Self::Rejection> {
        let (token, record) = state.session(&parts.headers).await?;
        if !state.roles().is_operator(record.account) {
            return Err(ApiError::not_found());
        }
        Ok(Self { account: record.account, session_digest: sha256(&token), device_key: record.device_key.map(|key| key.fingerprint()) })
    }
}
