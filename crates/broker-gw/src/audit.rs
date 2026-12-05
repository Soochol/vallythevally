use std::sync::{Arc, Mutex};

use contract::audit::{GatewayAuditRecord, OrderUnresolved, OrderUnresolvedList, unresolved_orders};
use contract::secret::SecretText;
use contract::ticket::AccountId;
use futures_util::future::BoxFuture;

pub trait AuditSink: Send + Sync + 'static {
    fn record(&self, record: GatewayAuditRecord) -> BoxFuture<'_, bool>;

    fn unresolved(&self, account: AccountId, now_ms: i64) -> BoxFuture<'_, Option<Vec<OrderUnresolved>>> {
        let _ = (account, now_ms);
        Box::pin(async { None })
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct NoAudit;

impl AuditSink for NoAudit {
    fn record(&self, _record: GatewayAuditRecord) -> BoxFuture<'_, bool> {
        Box::pin(async { false })
    }
}

#[derive(Debug, Clone, Default)]
pub struct MemoryAudit {
    records: Arc<Mutex<Vec<GatewayAuditRecord>>>,
    refuse: Arc<std::sync::atomic::AtomicBool>,
}

impl MemoryAudit {
    pub fn records(&self) -> Vec<GatewayAuditRecord> {
        self.records.lock().expect("감사 기록 잠금").clone()
    }

    pub fn refuse(&self, refuse: bool) {
        self.refuse.store(refuse, std::sync::atomic::Ordering::SeqCst);
    }
}

impl AuditSink for MemoryAudit {
    fn record(&self, record: GatewayAuditRecord) -> BoxFuture<'_, bool> {
        let accepted = !self.refuse.load(std::sync::atomic::Ordering::SeqCst);
        if accepted {
            self.records.lock().expect("감사 기록 잠금").push(record);
        }
        Box::pin(async move { accepted })
    }

    fn unresolved(&self, account: AccountId, now_ms: i64) -> BoxFuture<'_, Option<Vec<OrderUnresolved>>> {
        let listed = (!self.refuse.load(std::sync::atomic::Ordering::SeqCst)).then(|| {
            let records = self.records.lock().expect("감사 기록 잠금");
            unresolved_orders(records.iter().filter(|record| record.account == account).map(|record| (record.at_ms, &record.event)), now_ms)
        });
        Box::pin(async move { listed })
    }
}

pub struct HttpAudit {
    client: reqwest::Client,
    url: String,
    unresolved_url: String,
    token: SecretText,
}

impl std::fmt::Debug for HttpAudit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpAudit").field("url", &self.url).finish_non_exhaustive()
    }
}

impl HttpAudit {
    pub fn new(api_base: &str, token: SecretText) -> Result<HttpAudit, reqwest::Error> {
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(5)).build()?;
        let base = api_base.trim_end_matches('/');
        Ok(HttpAudit { client, url: format!("{base}/internal/v1/audit"), unresolved_url: format!("{base}/internal/v1/orders/unresolved"), token })
    }
}

impl AuditSink for HttpAudit {
    fn record(&self, record: GatewayAuditRecord) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            let Ok(body) = serde_json::to_string(&record) else { return false };
            let sent = self.client.post(&self.url).header("authorization", format!("Bearer {}", self.token.expose())).header("content-type", "application/json").body(body).send().await;
            matches!(sent, Ok(response) if response.status().is_success())
        })
    }

    fn unresolved(&self, account: AccountId, _now_ms: i64) -> BoxFuture<'_, Option<Vec<OrderUnresolved>>> {
        Box::pin(async move {
            let response = self.client.get(&self.unresolved_url).query(&[("account", account.to_base64url())]).header("authorization", format!("Bearer {}", self.token.expose())).send().await.ok()?;
            if !response.status().is_success() {
                return None;
            }
            Some(serde_json::from_str::<OrderUnresolvedList>(&response.text().await.ok()?).ok()?.orders)
        })
    }
}
