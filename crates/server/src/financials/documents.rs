use std::future::Future;
use std::sync::Arc;

use domain::KstTime;

use super::{Financials, business::BusinessReport, inventory::InventoryReport, model::{Failure, Interrupt}, schedule::next_check, store::Store};

const DOCUMENTS_A_DAY: i64 = 5_000;
const FAILURES_IN_A_ROW: usize = 3;
const IDLE_SECS: i64 = 10 * 60;

pub(super) trait WantedDocument: Sized + Send + Sync {
    fn receipt_no(&self) -> &str;
    fn next(store: &Store, now: KstTime) -> impl Future<Output = Result<Option<Self>, Failure>> + Send;
    fn save(&self, store: &Store, markup: Option<String>, now: KstTime) -> impl Future<Output = Result<(), Failure>> + Send;
    fn postpone(&self, store: &Store, now: KstTime) -> impl Future<Output = Result<(), Failure>> + Send;
}

impl Store {
    async fn documents_read_since(&self, since: KstTime) -> Result<i64, Failure> {
        Ok(self.inventories_read_since(since).await? + self.businesses_read_since(since).await?)
    }
}

fn told(name: &str, outcome: Result<usize, Failure>) -> bool {
    match outcome {
        Ok(0) => false,
        Ok(read) => { tracing::info!(read, name, "공시 본문을 읽었습니다"); false }
        Err(failure) => {
            tracing::warn!(?failure, name, "공시 본문을 읽지 못했습니다");
            matches!(failure, Failure::RateLimited | Failure::Authentication)
        }
    }
}

impl Financials {
    pub async fn read_inventories(&self) -> Result<usize, Failure> { self.read_documents::<InventoryReport>().await }
    pub async fn read_businesses(&self) -> Result<usize, Failure> { self.read_documents::<BusinessReport>().await }

    async fn read_documents<D: WantedDocument>(&self) -> Result<usize, Failure> {
        let Some(client) = &self.client else { return Ok(0); };
        let store = self.store()?;
        let mut read = 0;
        let mut failures = 0;
        loop {
            let now = self.clock.now();
            let day_start = market_time::kst(now.kst_date(), 0, 0, 0);
            if self.control.extra_reading_held(store).await || store.documents_read_since(day_start).await? >= DOCUMENTS_A_DAY { return Ok(read); }
            let Some(wanted) = D::next(store, now).await? else { return Ok(read); };
            let markup = match client.document_checked(wanted.receipt_no(), || self.control.is_paused()).await {
                Ok(markup) => Some(markup),
                Err(Interrupt::Failure(Failure::SourceUnavailable)) => None,
                Err(Interrupt::Halt(_)) => return Ok(read),
                Err(Interrupt::Failure(failure @ (Failure::Network | Failure::Remote | Failure::InvalidResponse))) => {
                    wanted.postpone(store, now).await?;
                    failures += 1;
                    if failures == FAILURES_IN_A_ROW { return Err(failure); }
                    continue;
                }
                Err(Interrupt::Failure(failure)) => return Err(failure),
            };
            wanted.save(store, markup, now).await?;
            read += 1;
            failures = 0;
        }
    }

    pub fn start_documents(self: &Arc<Self>) -> tokio::task::JoinHandle<()> {
        let service = self.clone();
        tokio::spawn(async move {
            loop {
                let mut next = service.clock.now();
                if service.may_write() {
                    let is_refused = told("사업 내용", service.read_businesses().await) || told("재고 항목", service.read_inventories().await);
                    if is_refused { next = next_check(service.clock.now()).plus_secs(IDLE_SECS); }
                }
                service.clock.sleep_until(next.max(service.clock.now().plus_secs(IDLE_SECS))).await;
            }
        })
    }
}
