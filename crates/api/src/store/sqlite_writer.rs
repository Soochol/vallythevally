use super::change_hub::ChangeHub;
use super::service_settings_sqlite::VisitorAccessCell;
use super::session_cache::{Forget, SessionCache};
use super::sqlite::BUSY_TIMEOUT;
use super::sqlite_stats::{BatchEnd, BatchSample, Recorder, StorageStats};
use super::AccountChange;
use contract::ops::VisitorAccess;
use futures_util::FutureExt;
use futures_util::future::BoxFuture;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};
use std::collections::VecDeque;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};

const QUEUE_CAPACITY: usize = 1024;
const MAX_BATCH_JOBS: usize = 64;
const MAX_BATCH_TIME: Duration = Duration::from_millis(20);
const RESTART_BUSY_TIMEOUT: Duration = Duration::from_millis(50);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GroupCommit {
    Off,
    On { wait: Duration },
}

impl GroupCommit {
    fn batch_limit(self) -> usize {
        match self {
            GroupCommit::Off => 1,
            GroupCommit::On { .. } => MAX_BATCH_JOBS,
        }
    }

    fn wait(self) -> Duration {
        match self {
            GroupCommit::Off => Duration::ZERO,
            GroupCommit::On { wait } => wait,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Durability {
    Synced,
    Relaxed,
}

impl Durability {
    const fn pragma(self) -> &'static str {
        match self {
            Durability::Synced => "PRAGMA synchronous = FULL",
            Durability::Relaxed => "PRAGMA synchronous = NORMAL",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Batching {
    Grouped,
    Alone,
}

pub(crate) enum Verdict<T> {
    Commit(T),
    CommitAndAnnounce(T, AccountChange),
    CommitAndForget(T, Forget),
    CommitAndShow(T, VisitorAccess),
    Rollback(T),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Savepoint {
    Keep,
    Undo,
}

type Work<T> = Box<dyn for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<T>, sqlx::Error>> + Send>;

pub(super) struct AfterCommit {
    pub(super) changes: ChangeHub,
    pub(super) change_deliveries: Arc<AtomicU64>,
    pub(super) sessions: SessionCache,
    pub(super) visitor_access: VisitorAccessCell,
}

trait Job: Send {
    fn run<'a>(&'a mut self, connection: &'a mut SqliteConnection) -> BoxFuture<'a, Savepoint>;
    fn answer(self: Box<Self>, committed: Result<(), &str>, after: &AfterCommit);
}

struct Pending<T> {
    work: Option<Work<T>>,
    outcome: Option<Result<Verdict<T>, sqlx::Error>>,
    reply: oneshot::Sender<Result<T, sqlx::Error>>,
}

impl<T: Send + 'static> Job for Pending<T> {
    fn run<'a>(&'a mut self, connection: &'a mut SqliteConnection) -> BoxFuture<'a, Savepoint> {
        Box::pin(async move {
            let Some(work) = self.work.take() else { return Savepoint::Undo };
            let outcome = AssertUnwindSafe(async move { work(connection).await }).catch_unwind().await.unwrap_or(Err(sqlx::Error::WorkerCrashed));
            let savepoint = match &outcome {
                Ok(Verdict::Commit(_) | Verdict::CommitAndAnnounce(..) | Verdict::CommitAndForget(..) | Verdict::CommitAndShow(..)) => Savepoint::Keep,
                Ok(Verdict::Rollback(_)) | Err(_) => Savepoint::Undo,
            };
            self.outcome = Some(outcome);
            savepoint
        })
    }

    fn answer(self: Box<Self>, committed: Result<(), &str>, after: &AfterCommit) {
        let answer = match (self.outcome, committed) {
            (Some(Err(error)), _) => Err(error),
            (_, Err(reason)) => Err(sqlx::Error::Protocol(format!("저장소 묶음 확정에 실패했다: {reason}"))),
            (Some(Ok(Verdict::Commit(value) | Verdict::Rollback(value))), Ok(())) => Ok(value),
            (Some(Ok(Verdict::CommitAndAnnounce(value, change))), Ok(())) => {
                let delivered = after.changes.announce(change);
                after.change_deliveries.fetch_add(u64::try_from(delivered).unwrap_or(u64::MAX), Ordering::Relaxed);
                Ok(value)
            }
            (Some(Ok(Verdict::CommitAndForget(value, what))), Ok(())) => {
                after.sessions.forget(what);
                Ok(value)
            }
            (Some(Ok(Verdict::CommitAndShow(value, access))), Ok(())) => {
                after.visitor_access.set(Some(access));
                Ok(value)
            }
            (None, Ok(())) => Err(sqlx::Error::WorkerCrashed),
        };
        let _ = self.reply.send(answer);
    }
}

struct Queued {
    durability: Durability,
    batching: Batching,
    since: Instant,
    job: Box<dyn Job>,
}

#[derive(Clone)]
struct Meter {
    origin: Instant,
    recorder: Arc<Mutex<Recorder>>,
}

impl Meter {
    fn recorder(&self) -> MutexGuard<'_, Recorder> {
        self.recorder.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[derive(Clone)]
pub(super) struct Writer {
    queue: mpsc::Sender<Queued>,
    meter: Meter,
    restart_due: Arc<AtomicBool>,
}

pub(super) struct LogKeeper {
    queue: mpsc::WeakSender<Queued>,
    restart_due: Arc<AtomicBool>,
}

impl LogKeeper {
    pub(super) fn alive(&self) -> bool {
        self.queue.upgrade().is_some()
    }

    pub(super) fn request_restart(&self) {
        self.restart_due.store(true, Ordering::Relaxed);
    }
}

impl Writer {
    pub(super) fn start(connection: SqliteConnection, options: SqliteConnectOptions, group_commit: GroupCommit, after: AfterCommit) -> Writer {
        let (queue, jobs) = mpsc::channel(QUEUE_CAPACITY);
        let meter = Meter { origin: Instant::now(), recorder: Arc::default() };
        let restart_due: Arc<AtomicBool> = Arc::default();
        let worker = Worker { connection: Some(connection), options, group_commit, after, jobs, waiting: VecDeque::new(), meter: meter.clone(), restart_due: restart_due.clone() };
        tokio::spawn(worker.run());
        Writer { queue, meter, restart_due }
    }

    pub(super) fn stats(&self) -> StorageStats {
        self.meter.recorder().snapshot(self.meter.origin.elapsed())
    }

    pub(super) fn log_keeper(&self) -> LogKeeper {
        LogKeeper { queue: self.queue.downgrade(), restart_due: self.restart_due.clone() }
    }

    pub(super) async fn submit<T, F>(&self, durability: Durability, batching: Batching, work: F) -> Result<T, sqlx::Error>
    where
        T: Send + 'static,
        F: for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<T>, sqlx::Error>> + Send + 'static,
    {
        let (reply, answered) = oneshot::channel();
        let job = Box::new(Pending { work: Some(Box::new(work)), outcome: None, reply });
        self.queue.send(Queued { durability, batching, since: Instant::now(), job }).await.map_err(|_| sqlx::Error::WorkerCrashed)?;
        answered.await.map_err(|_| sqlx::Error::WorkerCrashed)?
    }
}

struct Worker {
    connection: Option<SqliteConnection>,
    options: SqliteConnectOptions,
    group_commit: GroupCommit,
    after: AfterCommit,
    jobs: mpsc::Receiver<Queued>,
    waiting: VecDeque<Queued>,
    meter: Meter,
    restart_due: Arc<AtomicBool>,
}

impl Worker {
    async fn run(mut self) {
        loop {
            if self.waiting.is_empty() {
                let Some(first) = self.jobs.recv().await else { break };
                self.waiting.push_back(first);
                if !self.group_commit.wait().is_zero() {
                    tokio::time::sleep(self.group_commit.wait()).await;
                }
            }
            let batch = self.next_batch();
            self.commit(batch).await;
            self.restart_log_if_due().await;
        }
    }

    fn next_batch(&mut self) -> Vec<Queued> {
        let limit = self.group_commit.batch_limit();
        while self.waiting.len() < limit {
            let Ok(queued) = self.jobs.try_recv() else { break };
            self.waiting.push_back(queued);
        }
        let mut batch: Vec<Queued> = Vec::new();
        while batch.len() < limit {
            let joins = self.waiting.front().is_some_and(|next| batch.is_empty() || (next.batching == Batching::Grouped && batch[0].batching == Batching::Grouped));
            if !joins {
                break;
            }
            batch.extend(self.waiting.pop_front());
        }
        batch
    }

    async fn commit(&mut self, batch: Vec<Queued>) {
        let durability = if batch.iter().any(|queued| queued.durability == Durability::Synced) { Durability::Synced } else { Durability::Relaxed };
        let started = self.meter.origin.elapsed();
        let mut connection = match self.begin(durability).await {
            Ok(connection) => connection,
            Err(error) => {
                tracing::error!(%error, "저장소 쓰기를 시작하지 못했다");
                let reason = error.to_string();
                let waits = batch.iter().map(|queued| queued.since.elapsed()).collect();
                self.meter.recorder().record(BatchSample { started, ended: self.meter.origin.elapsed(), waits, end: BatchEnd::Failed });
                for queued in batch {
                    queued.job.answer(Err(&reason), &self.after);
                }
                return;
            }
        };
        let running = Instant::now();
        let mut waits = Vec::with_capacity(batch.len());
        let mut ran: Vec<Box<dyn Job>> = Vec::with_capacity(batch.len());
        let mut rest = batch.into_iter();
        let mut committed = Ok(());
        for mut queued in rest.by_ref() {
            waits.push(queued.since.elapsed());
            let outcome = run_in_savepoint(&mut connection, queued.job.as_mut()).await;
            ran.push(queued.job);
            if let Err(error) = outcome {
                committed = Err(error);
                break;
            }
            if running.elapsed() >= MAX_BATCH_TIME {
                break;
            }
        }
        for queued in rest.rev() {
            self.waiting.push_front(queued);
        }
        let committing = Instant::now();
        if committed.is_ok() {
            committed = execute(&mut connection, "COMMIT").await;
        }
        let commit = committing.elapsed();
        let end = match (&committed, durability) {
            (Ok(()), Durability::Synced) => BatchEnd::Synced { commit },
            (Ok(()), Durability::Relaxed) => BatchEnd::Relaxed { commit },
            (Err(_), _) => BatchEnd::Failed,
        };
        self.meter.recorder().record(BatchSample { started, ended: self.meter.origin.elapsed(), waits, end });
        match &committed {
            Ok(()) => self.connection = Some(connection),
            Err(error) => {
                tracing::error!(%error, "저장소 묶음 확정에 실패했다");
                let _ = execute(&mut connection, "ROLLBACK").await;
                let _ = connection.close().await;
            }
        }
        let reason = committed.map_err(|error| error.to_string());
        for job in ran {
            job.answer(reason.as_ref().map(|_| ()).map_err(String::as_str), &self.after);
        }
    }

    async fn restart_log_if_due(&mut self) {
        if !self.restart_due.swap(false, Ordering::Relaxed) {
            return;
        }
        let Some(mut connection) = self.connection.take() else { return };
        match restart_log(&mut connection).await {
            Ok(()) => self.connection = Some(connection),
            Err(error) => {
                tracing::warn!(%error, "WAL을 되감지 못했다");
                let _ = connection.close().await;
            }
        }
    }

    async fn begin(&mut self, durability: Durability) -> Result<SqliteConnection, sqlx::Error> {
        let mut connection = match self.connection.take() {
            Some(connection) => connection,
            None => SqliteConnection::connect_with(&self.options).await?,
        };
        sqlx::raw_sql(durability.pragma()).execute(&mut connection).await?;
        execute(&mut connection, "BEGIN IMMEDIATE").await?;
        Ok(connection)
    }
}

async fn restart_log(connection: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    let wait = |timeout: Duration| sqlx::AssertSqlSafe(format!("PRAGMA busy_timeout = {}", timeout.as_millis()));
    sqlx::raw_sql(wait(RESTART_BUSY_TIMEOUT)).execute(&mut *connection).await?;
    sqlx::raw_sql("PRAGMA wal_checkpoint(RESTART)").execute(&mut *connection).await?;
    sqlx::raw_sql(wait(BUSY_TIMEOUT)).execute(connection).await.map(drop)
}

async fn execute(connection: &mut SqliteConnection, statement: &'static str) -> Result<(), sqlx::Error> {
    sqlx::query(statement).execute(connection).await.map(drop)
}

async fn run_in_savepoint(connection: &mut SqliteConnection, job: &mut dyn Job) -> Result<(), sqlx::Error> {
    execute(connection, "SAVEPOINT job").await?;
    if job.run(connection).await == Savepoint::Undo {
        execute(connection, "ROLLBACK TO job").await?;
    }
    execute(connection, "RELEASE job").await
}

#[cfg(test)]
mod tests {
    use super::super::change_hub::ChangeSubscription;
    use super::*;
    use contract::documents::{DocumentChange, DocumentKind};
    use contract::ticket::AccountId;
    use sqlx::sqlite::SqliteJournalMode;
    use tokio::sync::broadcast;
    use tokio::task::JoinHandle;

    const ON: GroupCommit = GroupCommit::On { wait: Duration::ZERO };

    struct Bench {
        writer: Writer,
        outside: SqliteConnection,
        changes: ChangeSubscription,
        sessions: SessionCache,
        _folder: tempfile::TempDir,
    }

    struct Gate {
        open: oneshot::Sender<()>,
        job: JoinHandle<Result<(), sqlx::Error>>,
    }

    impl Bench {
        async fn start(group_commit: GroupCommit) -> Bench {
            let folder = tempfile::tempdir().unwrap();
            let options = SqliteConnectOptions::new().filename(folder.path().join("writer.db")).create_if_missing(true).journal_mode(SqliteJournalMode::Wal).foreign_keys(true);
            let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
            sqlx::raw_sql("CREATE TABLE marks (name TEXT NOT NULL); CREATE TABLE parents (id INTEGER PRIMARY KEY); CREATE TABLE children (parent INTEGER NOT NULL REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED)").execute(&mut connection).await.unwrap();
            let hub = ChangeHub::default();
            let changes = hub.subscribe(AccountId::from_bytes([1; 16]));
            let sessions = SessionCache::default();
            let writer = Writer::start(connection, options.clone(), group_commit, AfterCommit { changes: hub, change_deliveries: Arc::default(), sessions: sessions.clone(), visitor_access: VisitorAccessCell::default() });
            let outside = SqliteConnection::connect_with(&options).await.unwrap();
            Bench { writer, outside, changes, sessions, _folder: folder }
        }

        async fn hold(&self) -> Gate {
            let (open, opened) = oneshot::channel::<()>();
            let (entered, running) = oneshot::channel::<()>();
            let writer = self.writer.clone();
            let job = tokio::spawn(async move {
                writer
                    .submit(Durability::Synced, Batching::Alone, move |_| {
                        Box::pin(async move {
                            let _ = entered.send(());
                            let _ = opened.await;
                            Ok(Verdict::Commit(()))
                        })
                    })
                    .await
            });
            running.await.unwrap();
            Gate { open, job }
        }

        async fn queued<T: Send + 'static>(&self, durability: Durability, batching: Batching, work: impl for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<T>, sqlx::Error>> + Send + 'static) -> JoinHandle<Result<T, sqlx::Error>> {
            let waiting = self.writer.queue.capacity();
            let writer = self.writer.clone();
            let job = tokio::spawn(async move { writer.submit(durability, batching, work).await });
            while self.writer.queue.capacity() == waiting {
                tokio::task::yield_now().await;
            }
            job
        }

        async fn marks(&mut self) -> Vec<String> {
            sqlx::query_scalar("SELECT name FROM marks ORDER BY rowid").fetch_all(&mut self.outside).await.unwrap()
        }
    }

    impl Gate {
        async fn release(self) {
            self.open.send(()).unwrap();
            self.job.await.unwrap().unwrap();
        }
    }

    async fn insert(connection: &mut SqliteConnection, name: &'static str) -> Result<(), sqlx::Error> {
        sqlx::query("INSERT INTO marks (name) VALUES ($1)").bind(name).execute(connection).await.map(drop)
    }

    fn mark(name: &'static str) -> impl for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<()>, sqlx::Error>> + Send + 'static {
        move |connection| {
            Box::pin(async move {
                insert(connection, name).await?;
                Ok(Verdict::Commit(()))
            })
        }
    }

    fn count_outside(path: SqliteConnectOptions) -> impl for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<i64>, sqlx::Error>> + Send + 'static {
        move |_| {
            Box::pin(async move {
                let mut outside = SqliteConnection::connect_with(&path).await?;
                let visible = sqlx::query_scalar("SELECT COUNT(*) FROM marks").fetch_one(&mut outside).await?;
                Ok(Verdict::Commit(visible))
            })
        }
    }

    fn options_of(bench: &Bench) -> SqliteConnectOptions {
        SqliteConnectOptions::new().filename(bench._folder.path().join("writer.db"))
    }

    async fn visible_to_others_while_the_next_job_runs(group_commit: GroupCommit, batching: Batching) -> i64 {
        let bench = Bench::start(group_commit).await;
        let gate = bench.hold().await;
        let first = bench.queued(Durability::Synced, Batching::Grouped, mark("first")).await;
        let second = bench.queued(Durability::Synced, batching, count_outside(options_of(&bench))).await;
        gate.release().await;
        first.await.unwrap().unwrap();
        second.await.unwrap().unwrap()
    }

    #[tokio::test]
    async fn queued_jobs_share_one_transaction_unless_grouping_is_off_or_a_job_runs_alone() {
        assert_eq!(visible_to_others_while_the_next_job_runs(ON, Batching::Grouped).await, 0);
        assert_eq!(visible_to_others_while_the_next_job_runs(GroupCommit::Off, Batching::Grouped).await, 1);
        assert_eq!(visible_to_others_while_the_next_job_runs(ON, Batching::Alone).await, 1);
    }

    #[tokio::test]
    async fn a_refused_a_failing_and_a_panicking_job_undo_only_their_own_writes() {
        let mut bench = Bench::start(ON).await;
        let gate = bench.hold().await;
        let kept = bench.queued(Durability::Synced, Batching::Grouped, mark("kept")).await;
        let refused = bench
            .queued(Durability::Synced, Batching::Grouped, |connection| {
                Box::pin(async move {
                    insert(connection, "refused").await?;
                    Ok(Verdict::Rollback("거절"))
                })
            })
            .await;
        let failing = bench
            .queued::<()>(Durability::Synced, Batching::Grouped, |connection| {
                Box::pin(async move {
                    insert(connection, "failing").await?;
                    Err(sqlx::Error::RowNotFound)
                })
            })
            .await;
        let panicking = bench
            .queued::<()>(Durability::Synced, Batching::Grouped, |connection| {
                Box::pin(async move {
                    insert(connection, "panicking").await?;
                    panic!("작업 하나의 패닉")
                })
            })
            .await;
        let after = bench.queued(Durability::Synced, Batching::Grouped, mark("after")).await;
        gate.release().await;
        kept.await.unwrap().unwrap();
        assert_eq!(refused.await.unwrap().unwrap(), "거절");
        assert!(matches!(failing.await.unwrap(), Err(sqlx::Error::RowNotFound)));
        assert!(matches!(panicking.await.unwrap(), Err(sqlx::Error::WorkerCrashed)));
        after.await.unwrap().unwrap();
        assert_eq!(bench.marks().await, ["kept", "after"]);
    }

    #[tokio::test]
    async fn a_failed_commit_fails_every_job_in_the_batch_announces_nothing_and_the_worker_goes_on() {
        let mut bench = Bench::start(ON).await;
        let gate = bench.hold().await;
        let announced = bench
            .queued(Durability::Synced, Batching::Grouped, |connection| {
                Box::pin(async move {
                    insert(connection, "lost").await?;
                    Ok(Verdict::CommitAndAnnounce((), AccountChange { account: AccountId::from_bytes([1; 16]), change: DocumentChange { seq: 1, kind: DocumentKind::Layouts, id: "lost".to_owned(), version: 1, deleted: false } }))
                })
            })
            .await;
        let orphan = bench
            .queued(Durability::Synced, Batching::Grouped, |connection| {
                Box::pin(async move {
                    sqlx::query("INSERT INTO children (parent) VALUES (7)").execute(connection).await?;
                    Ok(Verdict::Commit(()))
                })
            })
            .await;
        gate.release().await;
        assert!(announced.await.unwrap().is_err());
        assert!(orphan.await.unwrap().is_err());
        assert_eq!(bench.changes.try_recv(), Err(broadcast::error::TryRecvError::Empty));
        bench.writer.submit(Durability::Synced, Batching::Grouped, mark("next")).await.unwrap();
        assert_eq!(bench.marks().await, ["next"]);
    }

    fn bulk() -> impl for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<()>, sqlx::Error>> + Send + 'static {
        |connection| {
            Box::pin(async move {
                sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50) INSERT INTO marks (name) SELECT hex(zeroblob(2000)) FROM n").execute(connection).await?;
                Ok(Verdict::Commit(()))
            })
        }
    }

    async fn log_frames(connection: &mut SqliteConnection) -> i64 {
        sqlx::Row::try_get(&sqlx::raw_sql("PRAGMA wal_checkpoint(PASSIVE)").fetch_one(connection).await.unwrap(), 1).unwrap()
    }

    #[tokio::test]
    async fn the_writer_restarts_the_log_between_batches_when_asked_and_a_reader_only_delays_it_briefly() {
        for reader_holds_the_log in [true, false] {
            let mut bench = Bench::start(ON).await;
            let mut reader = SqliteConnection::connect_with(&options_of(&bench)).await.unwrap();
            let mut reading = reader.begin().await.unwrap();
            sqlx::query("SELECT COUNT(*) FROM marks").fetch_one(&mut *reading).await.unwrap();
            if !reader_holds_the_log {
                reading.commit().await.unwrap();
            }
            let asked = Instant::now();
            bench.writer.submit(Durability::Synced, Batching::Grouped, bulk()).await.unwrap();
            bench.writer.log_keeper().request_restart();
            bench.writer.submit(Durability::Synced, Batching::Grouped, mark("asked")).await.unwrap();
            bench.writer.submit(Durability::Synced, Batching::Grouped, mark("after")).await.unwrap();
            assert!(asked.elapsed() < BUSY_TIMEOUT);
            let frames = log_frames(&mut bench.outside).await;
            assert_eq!(frames < 10, !reader_holds_the_log, "{frames}");
        }
    }

    fn synchronous() -> impl for<'c> FnOnce(&'c mut SqliteConnection) -> BoxFuture<'c, Result<Verdict<i64>, sqlx::Error>> + Send + 'static {
        |connection| {
            Box::pin(async move {
                let level = sqlx::raw_sql("PRAGMA synchronous").fetch_one(connection).await?;
                Ok(Verdict::Commit(sqlx::Row::try_get(&level, 0)?))
            })
        }
    }

    #[tokio::test]
    async fn the_stats_count_batches_jobs_syncs_and_failures_before_the_reply_arrives() {
        let bench = Bench::start(ON).await;
        let gate = bench.hold().await;
        let first = bench.queued(Durability::Relaxed, Batching::Grouped, mark("a")).await;
        let second = bench.queued(Durability::Relaxed, Batching::Grouped, mark("b")).await;
        gate.release().await;
        first.await.unwrap().unwrap();
        second.await.unwrap().unwrap();
        let stats = bench.writer.stats();
        assert_eq!((stats.batches, stats.synced_batches, stats.failed_batches, stats.jobs), (2, 1, 0, 3));
        assert_eq!(stats.batch_jobs.counts[..2], [1, 1]);
        assert_eq!(stats.write_wait_micros.counts.iter().sum::<u64>(), 3);
        assert_eq!(stats.commit_micros.counts.iter().sum::<u64>(), 2);
        let orphan = bench.writer.submit(Durability::Synced, Batching::Grouped, |connection| {
            Box::pin(async move {
                sqlx::query("INSERT INTO children (parent) VALUES (7)").execute(connection).await?;
                Ok(Verdict::Commit(()))
            })
        });
        assert!(orphan.await.is_err());
        assert_eq!(bench.writer.stats().failed_batches, 1);
    }

    #[tokio::test]
    async fn a_batch_syncs_fully_as_soon_as_one_job_needs_it() {
        const NORMAL: i64 = 1;
        const FULL: i64 = 2;
        let bench = Bench::start(ON).await;
        for (second, expected) in [(Durability::Relaxed, NORMAL), (Durability::Synced, FULL), (Durability::Relaxed, NORMAL)] {
            let gate = bench.hold().await;
            let first = bench.queued(Durability::Relaxed, Batching::Grouped, synchronous()).await;
            let other = bench.queued(second, Batching::Grouped, synchronous()).await;
            gate.release().await;
            assert_eq!((first.await.unwrap().unwrap(), other.await.unwrap().unwrap()), (expected, expected));
        }
    }

    fn cache_sample(sessions: &SessionCache, hash: [u8; 32]) {
        use crate::store::{AccountProfile, SessionRecord};
        use contract::session::LoginProvider;
        let record = SessionRecord {
            account: AccountId::from_bytes([7; 16]),
            provider: LoginProvider::Google,
            linked_providers: vec![LoginProvider::Google],
            created_at: 10,
            device_key: None,
            profile: AccountProfile::default(),
            chosen_nickname: None,
        };
        let ticket = sessions.begin_fill();
        sessions.fill(ticket, hash, &record, 10, 10);
    }

    #[tokio::test]
    async fn commit_and_forget_invalidates_only_on_commit_before_reply() {
        let bench = Bench::start(ON).await;
        let hash = [4; 32];
        cache_sample(&bench.sessions, hash);

        bench.writer.submit(Durability::Synced, Batching::Grouped, |_| Box::pin(async move { Ok(Verdict::Rollback(())) })).await.unwrap();
        assert!(bench.sessions.get(&hash, 10).is_some());

        let gate = bench.hold().await;
        let forget = bench
            .queued(Durability::Synced, Batching::Grouped, move |connection| {
                Box::pin(async move {
                    insert(connection, "forget-fail").await?;
                    Ok(Verdict::CommitAndForget((), Forget::Session(hash)))
                })
            })
            .await;
        let orphan = bench
            .queued(Durability::Synced, Batching::Grouped, |connection| {
                Box::pin(async move {
                    sqlx::query("INSERT INTO children (parent) VALUES (7)").execute(connection).await?;
                    Ok(Verdict::Commit(()))
                })
            })
            .await;
        gate.release().await;
        assert!(forget.await.unwrap().is_err());
        assert!(orphan.await.unwrap().is_err());
        assert!(bench.sessions.get(&hash, 10).is_some());

        bench
            .writer
            .submit(Durability::Synced, Batching::Grouped, move |_| Box::pin(async move { Ok(Verdict::CommitAndForget((), Forget::Session(hash))) }))
            .await
            .unwrap();
        assert!(bench.sessions.get(&hash, 10).is_none());
    }

    #[tokio::test]
    async fn dropped_caller_still_invalidates_session_cache_after_commit() {
        let mut bench = Bench::start(ON).await;
        let hash = [5; 32];
        cache_sample(&bench.sessions, hash);

        let gate = bench.hold().await;
        let mut dropped_submit = Box::pin(
            bench
                .writer
                .submit(Durability::Synced, Batching::Grouped, move |connection| {
                    Box::pin(async move {
                        insert(connection, "cancelled-caller").await?;
                        Ok(Verdict::CommitAndForget((), Forget::Session(hash)))
                    })
                }),
        );
        assert!(futures_util::poll!(&mut dropped_submit).is_pending());
        drop(dropped_submit);

        gate.release().await;
        bench.writer.submit(Durability::Synced, Batching::Grouped, mark("after")).await.unwrap();
        assert_eq!(bench.marks().await, ["cancelled-caller", "after"]);
        assert!(bench.sessions.get(&hash, 10).is_none());
    }
}
