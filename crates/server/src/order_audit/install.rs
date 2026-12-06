use std::path::PathBuf;
use std::sync::{Arc, Weak};

use super::client::{ConnectorTokens, OrderAuditClient};
use super::device::DeviceKey;
use super::transport::HttpTransport;
use crate::account::AccountServerUrl;
use crate::clock::Clock;
use crate::config::Secret;
use crate::http::AppState;
use crate::kiwoom::private_file::PrivateFile;

struct AppTokens(Weak<AppState>);

impl ConnectorTokens for AppTokens {
    fn current(&self) -> Option<Secret<String>> {
        self.0.upgrade()?.system.account().connector_token()
    }
}

pub fn install(state: &Arc<AppState>, api_url: &AccountServerUrl, key_path: PathBuf, clock: Clock) -> Result<(), String> {
    let key = DeviceKey::load_or_create(&PrivateFile::new(key_path)).map_err(|error| error.to_string())?;
    let transport = HttpTransport::new(api_url.as_str()).map_err(|error| format!("주문 기록 서버용 HTTP 클라이언트를 만들 수 없습니다: {error}"))?;
    let client = Arc::new(OrderAuditClient::new(Arc::new(transport), key, Arc::new(AppTokens(Arc::downgrade(state))), clock));
    if state.accounts.order_audit_slot().set(client).is_err() {
        return Err("주문 기록 연결이 이미 있습니다".to_owned());
    }
    let revived = state.clone();
    tokio::spawn(async move {
        let mut sessions = revived.system.account().subscribe_sessions();
        loop {
            sessions.borrow_and_update();
            revived.accounts.revive_order_audit().await;
            if sessions.changed().await.is_err() {
                return;
            }
        }
    });
    Ok(())
}
