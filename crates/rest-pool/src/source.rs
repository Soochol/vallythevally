use std::sync::{Arc, Mutex};
use std::time::Duration;

use domain::{StockCode, Venue};
use futures::future::BoxFuture;
use server::api::{ApiErrorCode, ApiErrorReason};
use server::kiwoom::api::{MarketRequest, StockQuotes};
use server::kiwoom::market_source::{KiwoomPages, KiwoomSource, Paged};
use server::kiwoom::rest::ContKey;
use server::kiwoom::wire::parse_day_summary;
use server::market_source::{Cursor, DaySummary, MergeScope, Priority, SourceError, SourceFailure};
use tokio::sync::oneshot;
use tokio::task::AbortHandle;

use crate::lane::LaneId;
use crate::pool::{PoolError, RestPool};

pub const QUOTE_BATCH_WINDOW: Duration = Duration::from_millis(10);

fn failure(code: ApiErrorCode, reason: ApiErrorReason, message: &str) -> SourceFailure {
    SourceFailure { code, reason, message: message.to_owned(), retry_at: None, manual_action_required: false }
}

impl From<PoolError> for SourceError {
    fn from(error: PoolError) -> SourceError {
        let unavailable = |reason, message| failure(ApiErrorCode::KiwoomUnavailable, reason, message);
        SourceError::Failed(match error {
            PoolError::Kiwoom(error) => return error.into(),
            PoolError::Busy => unavailable(ApiErrorReason::RateLimited, "조회 풀의 차선이 모두 바쁩니다. 잠시 뒤 다시 시도하세요"),
            PoolError::Cooling { until } => SourceFailure { retry_at: Some(until), ..unavailable(ApiErrorReason::KiwoomUnreachable, "조회 풀의 차선이 모두 잠시 쉬는 중입니다") },
            PoolError::NoToken => unavailable(ApiErrorReason::NotConnected, "조회 풀에 토큰을 받은 차선이 없습니다"),
            PoolError::Halted => SourceFailure {
                manual_action_required: true,
                ..failure(ApiErrorCode::KiwoomAuthFailed, ApiErrorReason::AuthBlocked, "조회 풀의 차선이 모두 인증 차단으로 멈췄습니다. 운영자가 원인을 고쳐야 합니다")
            },
            PoolError::LaneLost => unavailable(ApiErrorReason::InvalidRequest, "연속조회를 이을 수 없는 커서입니다. 처음부터 다시 받으세요"),
        })
    }
}

fn cursor_of(lane: LaneId, cont: &ContKey) -> Cursor {
    Cursor::new(format!("{}:{}", lane.0, cont.as_str()))
}

fn continuation_of(cursor: &Cursor) -> Option<(LaneId, ContKey)> {
    let (lane, key) = cursor.as_str().split_once(':')?;
    let digits = !lane.is_empty() && lane.bytes().all(|byte| byte.is_ascii_digit());
    (digits && !key.is_empty()).then(|| Some((LaneId(lane.parse().ok()?), ContKey::new(key)))).flatten()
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
    rows: Vec<((StockCode, Venue), Vec<SummaryReply>)>,
    timer: Option<AbortHandle>,
}

impl Batch {
    fn join(&mut self, row: (StockCode, Venue), priority: Priority, reply: SummaryReply) {
        self.priority = self.priority.min(priority);
        match self.rows.iter_mut().find(|(asked, _)| *asked == row) {
            Some((_, replies)) => replies.push(reply),
            None => self.rows.push((row, vec![reply])),
        }
    }

    fn is_full(&self) -> bool {
        self.rows.len() >= StockQuotes::MAX
    }

    fn stop_timer(&mut self) {
        if let Some(timer) = self.timer.take() {
            timer.abort();
        }
    }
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
    let waiting: Vec<_> = batch
        .rows
        .into_iter()
        .filter_map(|(row, replies)| {
            let replies: Vec<SummaryReply> = replies.into_iter().filter(|reply| !reply.is_closed()).collect();
            (!replies.is_empty()).then_some((row, replies))
        })
        .collect();
    if waiting.is_empty() {
        return;
    }
    let rows: Vec<(StockCode, Venue)> = waiting.iter().map(|(row, _)| *row).collect();
    let req = StockQuotes::of_venues(&rows).expect("묶음은 1~MAX개다");
    let result = pool.page(&req, None, batch.priority, MergeScope::default()).await;
    for ((code, venue), replies) in waiting {
        let answer = match &result {
            Ok(page) => Ok(parse_day_summary(&page.body, code, venue)),
            Err(error) => Err(SourceError::from(error.clone())),
        };
        for reply in replies {
            let _ = reply.send(answer.clone());
        }
    }
}

impl PooledSource {
    pub fn new(pool: Arc<RestPool>) -> PooledSource {
        PooledSource { pool, batches: Arc::default() }
    }

    pub fn pool(&self) -> &Arc<RestPool> {
        &self.pool
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Batches> {
        self.batches.lock().expect("현재가 묶음 잠금")
    }

    fn close_later(&self, id: u64) -> AbortHandle {
        let (pool, batches) = (self.pool.clone(), self.batches.clone());
        tokio::spawn(async move {
            tokio::time::sleep(QUOTE_BATCH_WINDOW).await;
            let due = {
                let mut batches = batches.lock().expect("현재가 묶음 잠금");
                if batches.open.as_ref().is_some_and(|batch| batch.id == id) { batches.open.take() } else { None }
            };
            if let Some(batch) = due {
                tokio::spawn(send_batch(pool, batch));
            }
        })
        .abort_handle()
    }

    async fn batched_day_summary(&self, code: StockCode, venue: Venue, priority: Priority) -> Result<DaySummary, SourceError> {
        let (reply, answer) = oneshot::channel();
        let (opened, full) = {
            let mut batches = self.lock();
            let opened = if batches.open.is_none() {
                batches.opened += 1;
                let id = batches.opened;
                batches.open = Some(Batch { id, priority, rows: Vec::new(), timer: None });
                Some(id)
            } else {
                None
            };
            let batch = batches.open.as_mut().expect("방금 열었거나 열려 있다");
            batch.join((code, venue), priority, reply);
            let full = if batch.is_full() { batches.open.take() } else { None };
            (opened, full)
        };
        if let Some(id) = opened {
            let timer = self.close_later(id);
            match self.lock().open.as_mut().filter(|batch| batch.id == id) {
                Some(batch) => batch.timer = Some(timer),
                None => timer.abort(),
            }
        }
        if let Some(mut batch) = full {
            batch.stop_timer();
            tokio::spawn(send_batch(self.pool.clone(), batch));
        }
        answer.await.unwrap_or_else(|_| {
            Err(SourceError::Failed(failure(ApiErrorCode::Internal, ApiErrorReason::UnknownFailure, "현재가 묶음 작업이 답하지 못하고 끝났습니다")))
        })
    }
}

impl KiwoomPages for PooledSource {
    type Error = PoolError;

    async fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> Result<Paged<R::Response>, PoolError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        self.pool.page(req, cursor, priority, scope).await
    }
}

impl KiwoomSource for PooledSource {
    fn kiwoom_outage(&self) -> Option<SourceError> {
        self.pool.outage().map(SourceError::from)
    }

    fn kiwoom_list_outage(&self) -> Option<SourceError> {
        None
    }

    fn until_kiwoom_outage(&self) -> BoxFuture<'_, SourceError> {
        Box::pin(async move {
            self.pool.until_halted().await;
            PoolError::Halted.into()
        })
    }

    fn until_kiwoom_list_outage(&self) -> BoxFuture<'_, SourceError> {
        Box::pin(std::future::pending())
    }

    fn kiwoom_day_summary(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<DaySummary, SourceError>> {
        Box::pin(self.batched_day_summary(code, venue, priority))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(text: &str) -> (StockCode, Venue) {
        (StockCode::parse(text).unwrap(), Venue::Combined)
    }

    #[test]
    fn a_batch_takes_the_most_urgent_priority_and_keeps_one_row_per_code_and_venue() {
        let mut batch = Batch { id: 1, priority: Priority::Background, rows: Vec::new(), timer: None };
        batch.join(row("005930"), Priority::Background, oneshot::channel().0);
        assert_eq!(batch.priority, Priority::Background);
        batch.join(row("000660"), Priority::Screen, oneshot::channel().0);
        batch.join(row("005930"), Priority::ScreenBulk, oneshot::channel().0);
        batch.join((StockCode::parse("005930").unwrap(), Venue::Krx), Priority::Recovery, oneshot::channel().0);
        assert_eq!(batch.priority, Priority::Screen, "더 급한 요청이 들어오면 묶음이 그 단계로 오른다");
        let rows: Vec<_> = batch.rows.iter().map(|(row, replies)| (*row, replies.len())).collect();
        assert_eq!(rows, [(row("005930"), 2), (row("000660"), 1), ((StockCode::parse("005930").unwrap(), Venue::Krx), 1)]);
    }

    struct Answering;

    impl server::kiwoom::transport::Transport for Answering {
        fn send(&self, _: server::kiwoom::transport::HttpRequest) -> BoxFuture<'static, Result<server::kiwoom::transport::HttpResponse, server::kiwoom::transport::TransportError>> {
            Box::pin(async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                Ok(server::kiwoom::transport::HttpResponse { status: 200, next_key: None, body: r#"{"return_code":0,"return_msg":"정상","atn_stk_infr":[]}"#.to_owned() })
            })
        }
    }

    fn one_lane_source(root: &std::path::Path) -> PooledSource {
        let path = root.join("lane").join("token.json");
        let lock = server::instance::InstanceLock::acquire(&path.with_file_name("collector.lock")).unwrap();
        let credential = server::kiwoom::token_file::credential_id("FAKE-APPKEY-unit");
        let token = server::kiwoom::token_file::SavedToken { value: "FAKE-TOKEN-unit".to_owned(), expires_dt: "20991231000000".to_owned(), issued_at: 1 };
        let saved = server::kiwoom::token_file::Saved { credential: Some(credential.clone()), token: Some(token), last_request_at: 1, ..Default::default() };
        server::kiwoom::token_file::TokenFile::new(path.clone(), &lock).save(&saved).unwrap();
        let clock = server::clock::Clock::fake(server::clock::kst(domain::KstDate::new(2026, 12, 2).unwrap(), 10, 0, 0));
        let spec = crate::LaneSpec { name: "collect-01".to_owned(), token_path: path, credential };
        let pool = Arc::new(RestPool::new(vec![spec], Arc::new(Answering), clock, crate::PoolSettings::default()));
        pool.refresh_tokens();
        PooledSource::new(pool)
    }

    #[tokio::test(start_paused = true)]
    async fn aborting_a_timer_that_already_sent_its_batch_does_not_drop_the_answers() {
        let root = tempfile::tempdir().unwrap();
        let source = one_lane_source(root.path());
        let (reply, answer) = oneshot::channel();
        let mut batch = Batch { id: 1, priority: Priority::Screen, rows: Vec::new(), timer: None };
        batch.join(row("005930"), Priority::Screen, reply);
        source.lock().open = Some(batch);
        let timer = source.close_later(1);
        tokio::time::sleep(QUOTE_BATCH_WINDOW * 2).await;
        assert!(source.lock().open.is_none(), "창이 지나 타이머가 묶음을 꺼내 보냈다");
        timer.abort();
        let answered = tokio::time::timeout(Duration::from_secs(1), answer).await.expect("답이 온다");
        assert!(matches!(answered, Ok(Ok(_))), "{answered:?}");
    }

    #[test]
    fn a_cursor_needs_a_lane_number_and_a_key() {
        assert_eq!(continuation_of(&Cursor::new("2:A005930")), Some((LaneId(2), ContKey::new("A005930"))));
        assert_eq!(continuation_of(&Cursor::new("2:a:b")), Some((LaneId(2), ContKey::new("a:b"))));
        for forged in ["0:", ":key", "+0:key", "x:key", "key", "", "99999999999999999999999:key"] {
            assert_eq!(continuation_of(&Cursor::new(forged)), None, "{forged:?}");
        }
    }
}
