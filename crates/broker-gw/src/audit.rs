use std::sync::{Arc, Mutex};

use contract::audit::GatewayAuditRecord;
use contract::secret::SecretText;
use futures_util::future::BoxFuture;

pub trait AuditSink: Send + Sync + 'static {
    fn record(&self, record: GatewayAuditRecord) -> BoxFuture<'_, bool>;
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
}

pub struct HttpAudit {
    client: reqwest::Client,
    url: String,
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
        Ok(HttpAudit { client, url: format!("{}/internal/v1/audit", api_base.trim_end_matches('/')), token })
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
}
