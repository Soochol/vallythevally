use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::State;
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, StockCode};
use market_time::Clock;
use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::api::{ApiErrorCode, IndexMembers, SymbolCode};
use crate::http::ApiFailure;
use crate::kis::master::{HttpMasterDownload, MasterDownload, load_index_members};

const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(600);

#[derive(Default)]
struct Kept {
    members: Option<(KstDate, Arc<IndexMembers>)>,
    failed_at: Option<Instant>,
}

pub struct IndexMembersBook {
    download: Option<Arc<dyn MasterDownload>>,
    clock: Clock,
    kept: Mutex<Kept>,
}

impl IndexMembersBook {
    pub fn new(download: Option<Arc<dyn MasterDownload>>, clock: Clock) -> Arc<IndexMembersBook> {
        Arc::new(IndexMembersBook { download, clock, kept: Mutex::default() })
    }

    pub fn from_env(clock: Clock) -> Arc<IndexMembersBook> {
        let download = HttpMasterDownload::new(crate::config::kis_master_base_url_from_env())
            .inspect_err(|error| tracing::warn!(%error, "지수 편입 종목을 받을 HTTP 클라이언트를 만들지 못했습니다"))
            .ok()
            .map(|download| Arc::new(download) as Arc<dyn MasterDownload>);
        IndexMembersBook::new(download, clock)
    }

    async fn current(&self) -> Option<Arc<IndexMembers>> {
        let download = self.download.as_ref()?;
        let today = self.clock.now().kst_date();
        let mut kept = self.kept.lock().await;
        let is_today = kept.members.as_ref().is_some_and(|(day, _)| *day == today);
        let waits_to_retry = kept.failed_at.is_some_and(|at| at.elapsed() < RETRY_AFTER_FAILURE);
        if !is_today && !waits_to_retry {
            match load_index_members(download.as_ref()).await {
                Ok(found) => {
                    let codes = |stocks: Vec<StockCode>| stocks.into_iter().map(|code| SymbolCode(code.as_str().to_owned())).collect();
                    let members = IndexMembers { kospi200: codes(found.kospi200), kosdaq150: codes(found.kosdaq150), krx300: codes(found.krx300) };
                    tracing::info!(kospi200 = members.kospi200.len(), kosdaq150 = members.kosdaq150.len(), krx300 = members.krx300.len(), "지수 편입 종목을 받았습니다");
                    *kept = Kept { members: Some((today, Arc::new(members))), failed_at: None };
                }
                Err(error) => {
                    tracing::warn!(%error, "지수 편입 종목을 받지 못했습니다");
                    kept.failed_at = Some(Instant::now());
                }
            }
        }
        kept.members.as_ref().map(|(_, members)| members.clone())
    }
}

pub fn routes<S: Clone + Send + Sync + 'static>(book: Arc<IndexMembersBook>) -> Router<S> {
    Router::new().route("/api/index-members", get(index_members)).with_state(book)
}

async fn index_members(State(book): State<Arc<IndexMembersBook>>) -> Result<Json<IndexMembers>, ApiFailure> {
    let finishes_after_the_asker_leaves = tokio::spawn(async move { book.current().await });
    match finishes_after_the_asker_leaves.await {
        Ok(Some(members)) => Ok(Json(members.as_ref().clone())),
        Ok(None) => Err(ApiFailure::new(ApiErrorCode::NotPrepared, "지수 편입 종목이 아직 없습니다")),
        Err(_) => Err(ApiFailure::new(ApiErrorCode::Internal, "지수 편입 종목을 읽지 못했습니다")),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use futures::future::BoxFuture;

    use super::*;
    use crate::kis::master::{MasterError, MasterMarket};

    struct Unreachable(Arc<AtomicUsize>);

    impl MasterDownload for Unreachable {
        fn download(&self, market: MasterMarket) -> BoxFuture<'static, Result<Vec<u8>, MasterError>> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move { Err(MasterError::Download(market, "연결 실패".into())) })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_download_is_not_repeated_until_the_retry_time() {
        let asked = Arc::new(AtomicUsize::new(0));
        let book = IndexMembersBook::new(Some(Arc::new(Unreachable(asked.clone()))), Clock::system());
        assert!(book.current().await.is_none());
        assert!(book.current().await.is_none());
        assert_eq!(asked.load(Ordering::SeqCst), MasterMarket::ALL.len());
        tokio::time::advance(RETRY_AFTER_FAILURE).await;
        assert!(book.current().await.is_none());
        assert_eq!(asked.load(Ordering::SeqCst), 2 * MasterMarket::ALL.len());
    }

    #[tokio::test]
    async fn without_a_source_the_answer_is_not_prepared() {
        let failure = index_members(State(IndexMembersBook::new(None, Clock::system()))).await.unwrap_err();
        assert!(failure.kiwoom_absent());
    }
}
