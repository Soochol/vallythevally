use std::path::PathBuf;
use std::sync::{Arc, Weak};

use super::client::{ApiSessionClient, ConnectorTokens, OrderAuditClient};
use super::device::DeviceKey;
use super::transport::HttpTransport;
use crate::account::AccountServerUrl;
use crate::clock::Clock;
use crate::config::Secret;
use crate::engine_host::EngineHandle;
use crate::http::AppState;
use crate::key_owner_client::{KeyOwnerClient, KeyOwnerSlot};
use crate::kiwoom::private_file::PrivateFile;

struct AppTokens(Weak<AppState>);

impl ConnectorTokens for AppTokens {
    fn current(&self) -> Option<Secret<String>> {
        self.0.upgrade()?.system.account().connector_token()
    }
}

pub fn install(
    state: &Arc<AppState>,
    api_url: &AccountServerUrl,
    key_path: PathBuf,
    clock: Clock,
    key_owner_slot: KeyOwnerSlot,
    engine_handle: Option<EngineHandle>,
) -> Result<(), String> {
    let key = DeviceKey::load_or_create(&PrivateFile::new(key_path)).map_err(|error| error.to_string())?;
    let transport = HttpTransport::new(api_url.as_str()).map_err(|error| format!("주문 기록 서버용 HTTP 클라이언트를 만들 수 없습니다: {error}"))?;
    let session = ApiSessionClient::new(Arc::new(transport), key, Arc::new(AppTokens(Arc::downgrade(state))), clock);
    let client = Arc::new(OrderAuditClient::with_session(Arc::clone(&session)));
    if state.accounts.order_audit_slot().set(client).is_err() {
        return Err("주문 기록 연결이 이미 있습니다".to_owned());
    }
    let key_owner = KeyOwnerClient::new(session, engine_handle);
    if key_owner_slot.set(Arc::clone(&key_owner)).is_err() {
        return Err("키 주인 연결이 이미 있습니다".to_owned());
    }
    state.keys.install_key_owner(key_owner);
    let revived = Arc::downgrade(state);
    let mut sessions = state.system.account().subscribe_sessions();
    let mut shutdown = state.subscribe_shutdown();
    tokio::spawn(async move {
        loop {
            sessions.borrow_and_update();
            let Some(state) = revived.upgrade() else { return };
            state.accounts.revive_order_audit().await;
            state.keys.claim_active_keys().await;
            drop(state);
            tokio::select! {
                changed = sessions.changed() => {
                    if changed.is_err() {
                        return;
                    }
                }
                _ = shutdown.wait_for(|stopped| *stopped) => return,
            }
        }
    });
    Ok(())
}
