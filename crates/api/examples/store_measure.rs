use api::store::{GroupCommit, IdentityEntry, KeyOwnerBeatOutcome, KeyOwnerClaimOutcome, KeyOwnerRequest, NewOrderIntent, OrderIntentOutcome, OrderResultOutcome, StorageStats, Store, TermsVersion};
use contract::audit::{OrderAuditOrigin, OrderAuditResult};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderNo, OrderPrice, OrderSide, OrderVenue};
use contract::key_owner::{KeyOwnerFingerprint, KeyOwnerHolder, KeyOwnerPlace};
use contract::session::LoginProvider;
use contract::ticket::AccountId;
use contract::{Broker, SymbolCode};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{Connection, PgPool};
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const ACCOUNTS: usize = 200;
const BEATS_PER_SECOND: f64 = 67.0;
const PG_URL_VARIABLE: &str = "TIKK_API_MEASURE_DATABASE_URL";
const M3_DOCUMENTS: i64 = 5_000;
const M3_AUDIT_ROWS: i64 = 100_000;
const M3_EXPIRED_ROWS: i64 = 10_000;

type Failure = Box<dyn std::error::Error + Send + Sync>;

#[derive(Clone, Copy)]
enum Backend {
    Postgres,
    Sqlite(GroupCommit),
}

impl Backend {
    fn parse(name: &str) -> Result<Backend, Failure> {
        let waiting = |millis| Backend::Sqlite(GroupCommit::On { wait: Duration::from_millis(millis) });
        match name {
            "pg" => Ok(Backend::Postgres),
            "off" => Ok(Backend::Sqlite(GroupCommit::Off)),
            "on0" => Ok(waiting(0)),
            "on1" => Ok(waiting(1)),
            "on2" => Ok(waiting(2)),
            other => Err(format!("알 수 없는 저장소: {other}").into()),
        }
    }

    fn label(self) -> String {
        match self {
            Backend::Postgres => "postgres".to_owned(),
            Backend::Sqlite(GroupCommit::Off) => "sqlite 끔".to_owned(),
            Backend::Sqlite(GroupCommit::On { wait }) => format!("sqlite 켬 {}ms", wait.as_millis()),
        }
    }
}

struct Opened {
    store: Store,
    cleanup: Cleanup,
}

enum Cleanup {
    Folder(PathBuf),
    Database { admin: PgPool, name: String },
}

impl Opened {
    async fn new(backend: Backend, folder: &Path, run: usize) -> Result<Opened, Failure> {
        match backend {
            Backend::Sqlite(group_commit) => {
                let run_folder = folder.join(format!("run-{}-{run}", std::process::id()));
                let store = Store::sqlite(&run_folder.join("api.db"), group_commit).await?;
                Ok(Opened { store, cleanup: Cleanup::Folder(run_folder) })
            }
            Backend::Postgres => {
                let url = std::env::var(PG_URL_VARIABLE).map_err(|_| format!("{PG_URL_VARIABLE}가 필요합니다"))?;
                let admin = PgPool::connect(&url).await?;
                let name = format!("tikk_api_measure_{}_{run}", std::process::id());
                sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE {name}"))).execute(&admin).await?;
                let mut target = url::Url::parse(&url)?;
                target.set_path(&name);
                let store = Store::postgres(target.as_str()).await?;
                Ok(Opened { store, cleanup: Cleanup::Database { admin, name } })
            }
        }
    }

    async fn syncs(&self) -> Result<Option<i64>, Failure> {
        let Cleanup::Database { admin, .. } = &self.cleanup else { return Ok(None) };
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        Ok(Some(sqlx::query_scalar("SELECT wal_sync FROM pg_stat_wal").fetch_one(admin).await?))
    }

    async fn close(self) -> Result<(), Failure> {
        drop(self.store);
        match self.cleanup {
            Cleanup::Folder(folder) => std::fs::remove_dir_all(folder)?,
            Cleanup::Database { admin, name } => {
                sqlx::query(sqlx::AssertSqlSafe(format!("DROP DATABASE {name} WITH (FORCE)"))).execute(&admin).await?;
            }
        }
        Ok(())
    }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
}

async fn create_accounts(store: &Store, count: usize) -> Result<Arc<Vec<AccountId>>, Failure> {
    let terms = TermsVersion::parse("2026-12-07").expect("약관 버전");
    let mut accounts = Vec::with_capacity(count);
    for index in 0..count {
        let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, &format!("measure-{index}"), now_ms() / 1_000, u32::MAX, &terms).await? else {
            return Err("계정을 만들지 못했습니다".into());
        };
        accounts.push(account);
    }
    Ok(Arc::new(accounts))
}

#[derive(Clone)]
struct KeySeat {
    account: AccountId,
    fingerprint: KeyOwnerFingerprint,
    holder: KeyOwnerHolder,
}

async fn claim_seats(store: &Store, accounts: &[AccountId]) -> Result<Vec<KeySeat>, Failure> {
    let mut seats = Vec::with_capacity(accounts.len());
    for (index, account) in accounts.iter().enumerate() {
        let seat = KeySeat { account: *account, fingerprint: KeyOwnerFingerprint::parse(&format!("{index:064x}"))?, holder: KeyOwnerHolder::parse(&format!("{index:032x}"))? };
        let request = KeyOwnerRequest { account: seat.account, broker: Broker::Kiwoom, key_fingerprint: seat.fingerprint.clone(), place: KeyOwnerPlace::Web, holder: seat.holder.clone(), takeover: false, device_key: None };
        if !matches!(store.claim_key_owner(request, now_ms()).await?, KeyOwnerClaimOutcome::Owned(_)) {
            return Err("키 자리를 잡지 못했습니다".into());
        }
        seats.push(seat);
    }
    Ok(seats)
}

struct Beats {
    stop: tokio::sync::oneshot::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

impl Beats {
    fn start(store: Store, seats: Vec<KeySeat>) -> Beats {
        let (stop, mut stopped) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            let mut every = tokio::time::interval(Duration::from_secs_f64(1.0 / BEATS_PER_SECOND));
            for seat in seats.iter().cycle() {
                tokio::select! {
                    _ = &mut stopped => break,
                    _ = every.tick() => {}
                }
                let (store, seat) = (store.clone(), seat.clone());
                tokio::spawn(async move {
                    match store.beat_key_owner(seat.account, Broker::Kiwoom, &seat.fingerprint, &seat.holder, now_ms()).await {
                        Ok(KeyOwnerBeatOutcome::Beat { .. }) => {}
                        other => eprintln!("박동 실패: {other:?}"),
                    }
                });
            }
        });
        Beats { stop, task }
    }

    async fn stop(self) -> Result<(), Failure> {
        let _ = self.stop.send(());
        self.task.await?;
        Ok(())
    }
}

#[derive(Default)]
struct Latencies {
    intent: Vec<Duration>,
    result: Vec<Duration>,
}

async fn order_pair(store: &Store, account: AccountId, broker_account: &str, index: usize, since: Instant, latencies: &mut Latencies) -> Result<(), Failure> {
    let key = IdempotencyKey::parse(&format!("measure-{index:014}"))?;
    let target = BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse(broker_account)? };
    let command = OrderCommand::Place { target, symbol: SymbolCode::parse("005930")?, side: OrderSide::Buy, venue: OrderVenue::Krx, price: OrderPrice::Limit { price: 70_000 }, quantity: 1 };
    let outcome = store.record_order_intent(account, None, NewOrderIntent { key: key.clone(), command, origin: OrderAuditOrigin::Web }, now_ms()).await?;
    latencies.intent.push(since.elapsed());
    if outcome != OrderIntentOutcome::Recorded {
        return Err(format!("의도가 기록되지 않았습니다: {outcome:?}").into());
    }
    let result = OrderAuditResult::Accepted { order_no: OrderNo::parse(&format!("{index:07}"))? };
    let asked = Instant::now();
    let outcome = store.record_order_result(account, None, &key, result, now_ms()).await?;
    latencies.result.push(asked.elapsed());
    if outcome != OrderResultOutcome::Recorded {
        return Err(format!("결과가 기록되지 않았습니다: {outcome:?}").into());
    }
    Ok(())
}

fn percentile_ms(sorted: &[Duration], percent: usize) -> f64 {
    let rank = (sorted.len() * percent).div_ceil(100).saturating_sub(1);
    sorted.get(rank).map_or(0.0, |value| value.as_secs_f64() * 1_000.0)
}

struct Measured {
    latencies: Latencies,
    elapsed: Duration,
    before: Option<StorageStats>,
    after: Option<StorageStats>,
    syncs: Option<i64>,
}

struct Row {
    figures: [f64; 5],
    batch: String,
    syncs: String,
}

impl Row {
    fn line(&self, label: &str, load: &str) -> String {
        let [writes, intent_p50, intent_p99, result_p50, result_p99] = self.figures;
        format!("| {label} | {load} | {writes:.0} | {intent_p50:.2} | {intent_p99:.2} | {result_p50:.2} | {result_p99:.2} | {} | {} |", self.batch, self.syncs)
    }

    fn median(rows: &[Row]) -> Row {
        let figures = std::array::from_fn(|column| median(rows.iter().map(|row| row.figures[column]).collect()));
        Row { figures, batch: "-".to_owned(), syncs: "-".to_owned() }
    }
}

fn median(mut values: Vec<f64>) -> f64 {
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    if values.len() % 2 == 1 { values[middle] } else { (values[middle - 1] + values[middle]) / 2.0 }
}

impl Measured {
    fn row(mut self) -> Row {
        self.latencies.intent.sort_unstable();
        self.latencies.result.sort_unstable();
        let pairs = self.latencies.result.len() as f64;
        let (batch, syncs) = match (&self.before, &self.after) {
            (Some(before), Some(after)) => {
                let batches = after.batches - before.batches;
                (format!("{:.1}", (after.jobs - before.jobs) as f64 / batches.max(1) as f64), (after.synced_batches - before.synced_batches).to_string())
            }
            _ => ("-".to_owned(), self.syncs.map_or_else(|| "-".to_owned(), |count| count.to_string())),
        };
        let figures = [
            pairs * 2.0 / self.elapsed.as_secs_f64(),
            percentile_ms(&self.latencies.intent, 50),
            percentile_ms(&self.latencies.intent, 99),
            percentile_ms(&self.latencies.result, 50),
            percentile_ms(&self.latencies.result, 99),
        ];
        Row { figures, batch, syncs }
    }
}

fn header(load: &str) {
    println!("| 저장소 | {load} | 쓰기/초 | 의도 p50 ms | 의도 p99 ms | 결과 p50 ms | 결과 p99 ms | 평균 묶음 | fsync |");
    println!("|---|---|---|---|---|---|---|---|---|");
}

#[derive(Clone, Copy)]
enum Load {
    Closed { concurrency: usize, pairs: usize },
    Paced { writes_per_second: usize, seconds: usize },
}

impl Load {
    fn label(self) -> String {
        match self {
            Load::Closed { concurrency, .. } => concurrency.to_string(),
            Load::Paced { writes_per_second, .. } => format!("{writes_per_second}/초"),
        }
    }
}

async fn closed(store: &Store, accounts: &Arc<Vec<AccountId>>, concurrency: usize, pairs: usize) -> Result<Latencies, Failure> {
    let next = Arc::new(AtomicUsize::new(0));
    let workers: Vec<_> = (0..concurrency)
        .map(|worker| {
            let (store, accounts, next) = (store.clone(), accounts.clone(), next.clone());
            tokio::spawn(async move {
                let broker_account = format!("9{worker:07}");
                let mut latencies = Latencies::default();
                for index in std::iter::from_fn(|| Some(next.fetch_add(1, Ordering::Relaxed))).take_while(|index| *index < pairs) {
                    order_pair(&store, accounts[index % accounts.len()], &broker_account, index, Instant::now(), &mut latencies).await?;
                }
                Ok::<_, Failure>(latencies)
            })
        })
        .collect();
    let mut all = Latencies::default();
    for worker in workers {
        let latencies = worker.await??;
        all.intent.extend(latencies.intent);
        all.result.extend(latencies.result);
    }
    Ok(all)
}

async fn paced(store: &Store, accounts: &Arc<Vec<AccountId>>, writes_per_second: usize, seconds: usize) -> Result<Latencies, Failure> {
    let pairs = writes_per_second * seconds / 2;
    let period = Duration::from_secs_f64(2.0 / writes_per_second as f64);
    let start = tokio::time::Instant::now();
    let mut running = Vec::with_capacity(pairs);
    for index in 0..pairs {
        let due = start + period * u32::try_from(index)?;
        tokio::time::sleep_until(due).await;
        let (store, account) = (store.clone(), accounts[index % accounts.len()]);
        running.push(tokio::spawn(async move {
            let mut latencies = Latencies::default();
            order_pair(&store, account, &format!("7{index:07}"), index, due.into_std(), &mut latencies).await?;
            Ok::<_, Failure>(latencies)
        }));
    }
    let mut all = Latencies::default();
    for pair in running {
        let latencies = pair.await??;
        all.intent.extend(latencies.intent);
        all.result.extend(latencies.result);
    }
    Ok(all)
}

async fn measure(backend: Backend, folder: &Path, run: usize, load: Load) -> Result<Row, Failure> {
    let opened = Opened::new(backend, folder, run).await?;
    let accounts = create_accounts(&opened.store, ACCOUNTS).await?;
    let seats = claim_seats(&opened.store, &accounts).await?;
    let syncs_before = opened.syncs().await?;
    let beats = Beats::start(opened.store.clone(), seats);
    let before = opened.store.storage_stats();
    let started = Instant::now();
    let latencies = match load {
        Load::Closed { concurrency, pairs } => closed(&opened.store, &accounts, concurrency, pairs).await?,
        Load::Paced { writes_per_second, seconds } => paced(&opened.store, &accounts, writes_per_second, seconds).await?,
    };
    let elapsed = started.elapsed();
    let after = opened.store.storage_stats();
    beats.stop().await?;
    let syncs = opened.syncs().await?.zip(syncs_before).map(|(after, before)| after - before);
    opened.close().await?;
    Ok(Measured { latencies, elapsed, before, after, syncs }.row())
}

async fn timed(label: &str, path: &Path, work: impl AsyncFnOnce(&Store) -> Result<(), sqlx::Error>) -> Result<(), Failure> {
    let store = Store::sqlite(path, GroupCommit::On { wait: Duration::ZERO }).await?;
    let started = Instant::now();
    work(&store).await?;
    let elapsed = started.elapsed();
    let stats = store.storage_stats().ok_or("SQLite 통계가 없습니다")?;
    println!("| {label} | {:.1} | {} | {:.1} |", elapsed.as_secs_f64() * 1_000.0, stats.batches, stats.longest_batch_micros as f64 / 1_000.0);
    Ok(())
}

async fn worst_lock(folder: &Path) -> Result<(), Failure> {
    let run_folder = folder.join(format!("lock-{}", std::process::id()));
    let path = run_folder.join("api.db");
    let store = Store::sqlite(&path, GroupCommit::On { wait: Duration::ZERO }).await?;
    let accounts = create_accounts(&store, 2).await?;
    drop(store);
    let mut seeding = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path).foreign_keys(true)).await?;
    for owner in accounts.iter() {
        sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < $2) INSERT INTO documents (account_id, kind, id, version, deleted, body, size, seq, updated_at_ms) SELECT $1, 'layouts', 'd' || i, 1, 0, '{\"v\":\"' || hex(randomblob(256)) || '\"}', 520, i, 0 FROM n")
            .bind(owner.as_bytes().as_slice())
            .bind(M3_DOCUMENTS)
            .execute(&mut seeding)
            .await?;
        sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < $2) INSERT INTO audit_log (account_id, seq, prev_hash, hash, entry, at_ms, event_type) SELECT $1, i, randomblob(32), randomblob(32), hex(randomblob(150)), i, 'login' FROM n")
            .bind(owner.as_bytes().as_slice())
            .bind(M3_AUDIT_ROWS)
            .execute(&mut seeding)
            .await?;
    }
    sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < $2) INSERT INTO sessions (token_hash, account_id, created_at, last_used_at) SELECT randomblob(32), $1, 0, 0 FROM n")
        .bind(accounts[1].as_bytes().as_slice())
        .bind(M3_EXPIRED_ROWS)
        .execute(&mut seeding)
        .await?;
    sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < $1) INSERT INTO ai_events (at_ms, day, quota_key, model, attempt, outcome, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_micros, latency_ms) SELECT 0, 0, randomblob(32), 'measure', 1, 'compiled', 0, 0, 0, 0, 0, 0 FROM n")
        .bind(M3_EXPIRED_ROWS)
        .execute(&mut seeding)
        .await?;
    sqlx::raw_sql("PRAGMA wal_checkpoint(TRUNCATE)").execute(&mut seeding).await?;
    seeding.close().await?;
    let leaving = accounts[0];
    println!("| 작업 | 전체 ms | 트랜잭션 수 | 가장 긴 트랜잭션 ms |");
    println!("|---|---|---|---|");
    timed(&format!("만료 세션 {M3_EXPIRED_ROWS}줄 정리"), &path, async |store| store.purge_expired(now_ms() / 1_000).await).await?;
    timed(&format!("AI 사건 {M3_EXPIRED_ROWS}줄 보관 청소"), &path, async |store| store.ai_expire(now_ms()).await.map(drop)).await?;
    timed(&format!("문서 {M3_DOCUMENTS}개·감사 {M3_AUDIT_ROWS}줄 계정 삭제"), &path, async |store| store.delete_account(leaving).await).await?;
    std::fs::remove_dir_all(run_folder)?;
    Ok(())
}

fn numbers(text: &str) -> Result<Vec<usize>, Failure> {
    text.split(',').map(|part| part.parse().map_err(|_| format!("숫자가 아닙니다: {part}").into())).collect()
}

#[tokio::main]
async fn main() -> Result<(), Failure> {
    let mut args = std::env::args().skip(1);
    let scenario = args.next().ok_or("쓰는 법: store_measure <m1|paced|m3> [--dir 폴더] [--backends pg,off,on0,on1,on2] [--pairs n] [--concurrency 1,16] [--rates 117,1000] [--seconds n] [--repeat n]")?;
    let mut folder = PathBuf::from("target/tmp/store-measure");
    let mut backends = "off,on0".to_owned();
    let mut pairs = 20_000;
    let mut concurrency = vec![1, 16, 64, 256];
    let mut rates = vec![100, 1_000];
    let mut seconds = 30;
    let mut repeat = NonZeroUsize::MIN;
    while let Some(flag) = args.next() {
        let value = args.next().ok_or_else(|| format!("{flag}에 값이 없습니다"))?;
        match flag.as_str() {
            "--dir" => folder = PathBuf::from(value),
            "--backends" => backends = value,
            "--pairs" => pairs = value.parse()?,
            "--concurrency" => concurrency = numbers(&value)?,
            "--rates" => rates = numbers(&value)?,
            "--seconds" => seconds = value.parse()?,
            "--repeat" => repeat = value.parse()?,
            _ => return Err(format!("알 수 없는 옵션: {flag}").into()),
        }
    }
    std::fs::create_dir_all(&folder)?;
    let folder = folder.canonicalize()?;
    let backends: Vec<Backend> = backends.split(',').map(Backend::parse).collect::<Result<_, _>>()?;
    let loads: Vec<Load> = match scenario.as_str() {
        "m1" => concurrency.into_iter().map(|concurrency| Load::Closed { concurrency, pairs }).collect(),
        "paced" => rates.into_iter().map(|writes_per_second| Load::Paced { writes_per_second, seconds }).collect(),
        "m3" => return worst_lock(&folder).await,
        other => return Err(format!("알 수 없는 측정: {other}").into()),
    };
    header(if scenario == "m1" { "동시 호출" } else { "들어오는 쓰기" });
    let mut run = 0;
    for load in &loads {
        let mut rows: Vec<Vec<Row>> = backends.iter().map(|_| Vec::new()).collect();
        for _ in 0..repeat.get() {
            for (backend, measured) in backends.iter().zip(&mut rows) {
                run += 1;
                let row = measure(*backend, &folder, run, *load).await?;
                println!("{}", row.line(&backend.label(), &load.label()));
                measured.push(row);
            }
        }
        if repeat.get() > 1 {
            for (backend, measured) in backends.iter().zip(&rows) {
                println!("{}", Row::median(measured).line(&format!("{} 중앙값({repeat}회)", backend.label()), &load.label()));
            }
        }
    }
    Ok(())
}
