use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{KstDate, SeriesKey, StockCode, Venue};
use futures::future::BoxFuture;
use server::api::{self, ApiErrorCode, ApiErrorReason};
use server::kiwoom::api::{MarketRequest, StockQuotes};
use server::kiwoom::market_source::{self as kiwoom, KiwoomPages, Paged};
use server::kiwoom::rest::ContKey;
use server::kiwoom::wire::parse_day_summary;
use server::market_source::{
    ChartPage, Cursor, DaySummary, MarketFeatures, MarketSource, MergeScope, OrderBookSnapshot, Priority, QuoteRow, SourceError, SourceFailure, StockFundamentals, TapePage,
};
use server::symbols::Directory;
use tokio::sync::oneshot;

use crate::lane::LaneId;
use crate::pool::{PoolError, RestPool};

pub const QUOTE_BATCH_WINDOW: Duration = Duration::from_millis(10);

fn failure(reason: ApiErrorReason, message: &str) -> SourceError {
    SourceError::Failed(SourceFailure { code: ApiErrorCode::KiwoomUnavailable, reason, message: message.to_owned(), retry_at: None, manual_action_required: false })
}

impl From<PoolError> for SourceError {
    fn from(error: PoolError) -> SourceError {
        match error {
            PoolError::Kiwoom(error) => error.into(),
            PoolError::Busy => failure(ApiErrorReason::RateLimited, "조회 풀의 차선이 모두 바쁩니다. 잠시 뒤 다시 시도하세요"),
            PoolError::Unavailable => failure(ApiErrorReason::NotConnected, "조회 풀에 열린 차선이 없습니다"),
            PoolError::LaneLost => failure(ApiErrorReason::KiwoomUnreachable, "연속조회를 잇던 차선이 닫혔습니다. 처음부터 다시 받으세요"),
        }
    }
}

fn cursor_of(lane: LaneId, cont: &ContKey) -> Cursor {
    Cursor::new(format!("{}:{}", lane.0, cont.as_str()))
}

fn continuation_of(cursor: &Cursor) -> Option<(LaneId, ContKey)> {
    let (lane, key) = cursor.as_str().split_once(':')?;
    Some((LaneId(lane.parse().ok()?), ContKey::new(key)))
}

impl KiwoomPages for RestPool {
    type Error = PoolError;

    async fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> Result<Paged<R::Response>, PoolError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        let pooled = match cursor {
            None => self.call(req, priority, scope).await?,
            Some(cursor) => {
                let (lane, cont) = continuation_of(&cursor).ok_or(PoolError::LaneLost)?;
                self.call_on(lane, req, &cont, priority, scope).await?
            }
        };
        let lane = pooled.lane;
        Ok(Paged { body: pooled.value.body, next: pooled.value.next.map(|cont| cursor_of(lane, &cont)) })
    }
}

type SummaryReply = oneshot::Sender<Result<DaySummary, SourceError>>;

struct Batch {
    id: u64,
    priority: Priority,
    rows: Vec<(StockCode, Venue)>,
    waiting: Vec<((StockCode, Venue), SummaryReply)>,
}

#[derive(Default)]
struct Batches {
    open: Option<Batch>,
    opened: u64,
}

pub struct PooledSource {
    pool: Arc<RestPool>,
    batches: Arc<Mutex<Batches>>,
}

async fn send_batch(pool: Arc<RestPool>, batch: Batch) {
    let req = StockQuotes::of_venues(&batch.rows).expect("묶음은 1~MAX개다");
    let result = pool.page(&req, None, batch.priority, MergeScope::default()).await;
    for ((code, venue), reply) in batch.waiting {
        let answer = match &result {
            Ok(page) => Ok(parse_day_summary(&page.body, code, venue)),
            Err(error) => Err(error.clone().into()),
        };
        let _ = reply.send(answer);
    }
}

impl PooledSource {
    pub fn new(pool: Arc<RestPool>) -> PooledSource {
        PooledSource { pool, batches: Arc::default() }
    }

    pub fn pool(&self) -> &Arc<RestPool> {
        &self.pool
    }

    fn close_later(&self, id: u64) {
        let (pool, batches) = (self.pool.clone(), self.batches.clone());
        tokio::spawn(async move {
            tokio::time::sleep(QUOTE_BATCH_WINDOW).await;
            let due = {
                let mut batches = batches.lock().expect("현재가 묶음 잠금");
                if batches.open.as_ref().is_some_and(|batch| batch.id == id) { batches.open.take() } else { None }
            };
            if let Some(batch) = due {
                send_batch(pool, batch).await;
            }
        });
    }

    async fn batched_day_summary(&self, code: StockCode, venue: Venue, priority: Priority) -> Result<DaySummary, SourceError> {
        let (reply, answer) = oneshot::channel();
        let full = {
            let mut batches = self.batches.lock().expect("현재가 묶음 잠금");
            if batches.open.is_none() {
                batches.opened += 1;
                let id = batches.opened;
                batches.open = Some(Batch { id, priority, rows: Vec::new(), waiting: Vec::new() });
                self.close_later(id);
            }
            let batch = batches.open.as_mut().expect("방금 열었다");
            batch.priority = batch.priority.min(priority);
            if !batch.rows.contains(&(code, venue)) {
                batch.rows.push((code, venue));
            }
            batch.waiting.push(((code, venue), reply));
            if batch.rows.len() >= StockQuotes::MAX { batches.open.take() } else { None }
        };
        if let Some(batch) = full {
            tokio::spawn(send_batch(self.pool.clone(), batch));
        }
        answer.await.unwrap_or_else(|_| Err(PoolError::Unavailable.into()))
    }
}

impl MarketSource for PooledSource {
    fn features(&self) -> MarketFeatures {
        MarketFeatures::ALL
    }

    fn outage(&self) -> Option<SourceError> {
        self.pool.outage().map(SourceError::from)
    }

    fn list_outage(&self) -> Option<SourceError> {
        None
    }

    fn until_outage(&self) -> BoxFuture<'_, SourceError> {
        Box::pin(std::future::pending())
    }

    fn until_list_outage(&self) -> BoxFuture<'_, SourceError> {
        Box::pin(std::future::pending())
    }

    fn directory(&self, priority: Priority) -> BoxFuture<'_, Result<Directory, SourceError>> {
        Box::pin(kiwoom::directory(&*self.pool, priority))
    }

    fn fundamentals(&self, code: StockCode, priority: Priority) -> BoxFuture<'_, Result<Option<StockFundamentals>, SourceError>> {
        Box::pin(kiwoom::fundamentals(&*self.pool, code, priority))
    }

    fn quotes(&self, rows: Vec<(StockCode, Venue)>, priority: Priority) -> BoxFuture<'_, Result<Vec<QuoteRow>, SourceError>> {
        Box::pin(kiwoom::quotes(&*self.pool, rows, priority))
    }

    fn day_summary(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<DaySummary, SourceError>> {
        Box::pin(self.batched_day_summary(code, venue, priority))
    }

    fn chart_page(&self, key: SeriesKey, base: KstDate, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> BoxFuture<'_, Result<ChartPage, SourceError>> {
        Box::pin(kiwoom::chart_page(&*self.pool, key, base, cursor, priority, scope))
    }

    fn order_book(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<OrderBookSnapshot, SourceError>> {
        Box::pin(kiwoom::order_book(&*self.pool, code, venue, priority))
    }

    fn trades_page(&self, code: StockCode, venue: Venue, cursor: Option<Cursor>, priority: Priority) -> BoxFuture<'_, Result<TapePage<api::TradePrint>, SourceError>> {
        Box::pin(kiwoom::trades_page(&*self.pool, code, venue, cursor, priority))
    }

    fn program_trades_page(&self, code: StockCode, today: KstDate, cursor: Option<Cursor>, priority: Priority) -> BoxFuture<'_, Result<TapePage<api::ProgramTradePoint>, SourceError>> {
        Box::pin(kiwoom::program_trades_page(&*self.pool, code, today, cursor, priority))
    }

    fn supports_past_program_trades(&self) -> bool {
        true
    }
}
