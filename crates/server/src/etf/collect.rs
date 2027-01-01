use std::collections::{BTreeSet, HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;

use domain::{KstDate, KstTime, StockCode, TimeOfDay};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;

use super::catalog::{Attempt, Catalog, CollectedFund, CollectedHolding, MAX_WEIGHT_BPS, MAX_WEIGHT_SUM_BPS};
use super::universe::{listed_etfs, stays_domestic};
use crate::api::UnixSeconds;
use crate::clock::{Clock, next_daily};
use crate::http::AppState;
use crate::symbols::Directory;

pub const DEFAULT_NAVER_BASE_URL: &str = "https://stock.naver.com";
pub const COLLECT_AT: TimeOfDay = match TimeOfDay::hms(12, 10, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};
pub const AFTER_CLOSE_COLLECT_AT: TimeOfDay = match TimeOfDay::hms(16, 0, 0) {
    Some(at) => at,
    None => panic!("올바른 시각"),
};
pub const CALL_SPACING: Duration = Duration::from_millis(500);
const RETRY_AFTER_SECS: i64 = 30 * 60;
const WON_CASH_ISIN: &str = "KRD010010001";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
pub(super) const STORED_SCHEMA_VERSION: u32 = 1;
pub(super) const PDF_DIR: &str = "pdf";
const ATTEMPTS_FILE: &str = "attempts.json";
pub(super) const RAW_SUFFIX: &str = ".raw.json";

type Listing = Option<Arc<Directory>>;

struct Published {
    catalog: Arc<Catalog>,
    listing: Listing,
    revision: u64,
}

pub struct EtfBook {
    base: Arc<Catalog>,
    current: RwLock<Published>,
    listing: Option<watch::Receiver<Listing>>,
    holdings_read: AtomicBool,
    state: Mutex<Collected>,
    pdf_dir: OnceLock<PathBuf>,
    revision: watch::Sender<u64>,
    shares: super::shares::EtfSharesBook,
    folder_reads: watch::Sender<u64>,
    #[cfg(test)]
    after_merge: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

#[derive(Default)]
struct Collected {
    funds: HashMap<StockCode, CollectedFund>,
    domestic: HashSet<StockCode>,
    attempts: HashMap<StockCode, Attempt>,
}

impl Collected {
    fn hold(&mut self, code: StockCode, fund: CollectedFund) {
        if stays_domestic(self.domestic.contains(&code), &fund) {
            self.domestic.insert(code);
        } else {
            self.domestic.remove(&code);
        }
        self.funds.insert(code, fund);
    }
}

fn same_listing(a: &Listing, b: &Listing) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => Arc::ptr_eq(a, b),
        (None, None) => true,
        _ => false,
    }
}

impl Default for EtfBook {
    fn default() -> Self {
        let base = Catalog::embedded();
        EtfBook { current: RwLock::new(Published { catalog: base.clone(), listing: None, revision: 0 }), base, listing: None, holdings_read: AtomicBool::default(), state: Mutex::default(), pdf_dir: OnceLock::new(), revision: watch::Sender::default(), shares: super::shares::EtfSharesBook::default(), folder_reads: watch::Sender::default(), #[cfg(test)] after_merge: Mutex::default() }
    }
}

impl EtfBook {
    pub fn following(listing: watch::Receiver<Listing>) -> Self {
        EtfBook { listing: Some(listing), ..EtfBook::default() }
    }

    pub fn catalog(&self) -> Arc<Catalog> {
        self.versioned_catalog().1
    }

    pub(super) fn versioned_catalog(&self) -> (u64, Arc<Catalog>) {
        let listing = self.listing();
        {
            let current = self.current.read().expect("ETF 목록 잠금");
            if same_listing(&current.listing, &listing) {
                return (current.revision, current.catalog.clone());
            }
        }
        self.publish()
    }

    fn listing(&self) -> Listing {
        self.listing.as_ref().and_then(|listing| listing.borrow().clone())
    }

    pub(super) fn lists_every_fund(&self) -> bool {
        self.holdings_read.load(Ordering::Acquire) && (self.listing.is_none() || self.listing().is_some())
    }

    pub fn shares(&self) -> &super::shares::EtfSharesBook {
        &self.shares
    }

    pub fn watch_revision(&self) -> watch::Receiver<u64> {
        self.revision.subscribe()
    }

    pub fn pdf_dir(&self) -> Option<&Path> {
        self.pdf_dir.get().map(PathBuf::as_path)
    }

    fn publish(&self) -> (u64, Arc<Catalog>) {
        let state = self.state.lock().expect("ETF 자료 잠금");
        let listing = self.listing();
        let merged = Arc::new(self.base.overlaid(&state.funds, &state.domestic, &state.attempts, listing.as_deref()));
        #[cfg(test)]
        self.pause_after_merge();
        let mut current = self.current.write().expect("ETF 목록 잠금");
        let revision = current.revision + 1;
        *current = Published { catalog: merged.clone(), listing, revision };
        self.revision.send_replace(revision);
        (revision, merged)
    }

    #[cfg(test)]
    fn pause_after_merge(&self) {
        let pause = self.after_merge.lock().expect("시험 멈춤 잠금").take();
        if let Some(pause) = pause {
            pause();
        }
    }

    fn latest_as_of(&self, code: StockCode) -> Option<KstDate> {
        self.state.lock().expect("ETF 자료 잠금").funds.get(&code).map(|fund| fund.as_of)
    }

    fn holds(&self, code: StockCode, fund: &CollectedFund) -> bool {
        self.state.lock().expect("ETF 자료 잠금").funds.get(&code) == Some(fund)
    }

    fn holdings_updated_at(&self, code: StockCode) -> Option<UnixSeconds> {
        self.state.lock().expect("ETF 자료 잠금").attempts.get(&code).and_then(|attempt| attempt.holdings_updated_at)
    }

    fn attempted_on(&self, code: StockCode, day: KstDate) -> bool {
        self.state.lock().expect("ETF 자료 잠금").attempts.get(&code).is_some_and(|attempt| attempt.day == day)
    }

    fn record(&self, code: StockCode, attempt: Attempt, fund: Option<CollectedFund>) -> HashMap<StockCode, Attempt> {
        let mut state = self.state.lock().expect("ETF 자료 잠금");
        state.attempts.insert(code, attempt);
        if let Some(fund) = fund {
            state.hold(code, fund);
        }
        state.attempts.clone()
    }

    pub async fn read_folders(&self, pdf_dir: Option<&Path>, shares_dir: Option<&Path>) {
        if let Some(dir) = pdf_dir {
            self.pdf_dir.set(dir.to_owned()).ok();
            self.restore(load(dir).await);
            self.publish();
        }
        if let Some(dir) = shares_dir {
            self.shares.read_folder(dir).await;
        }
        self.folder_reads.send_modify(|reads| *reads += 1);
    }

    pub fn watch_folder_reads(&self) -> watch::Receiver<u64> {
        self.folder_reads.subscribe()
    }

    fn restore(&self, loaded: Collected) {
        *self.state.lock().expect("ETF 자료 잠금") = loaded;
        self.holdings_read.store(true, Ordering::Release);
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredPdf {
    pub(super) schema_version: u32,
    pub(super) code: String,
    pub(super) as_of: String,
    pub(super) holdings: Vec<StoredHolding>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredHolding {
    pub(super) code: String,
    pub(super) name: String,
    pub(super) cu_quantity: f64,
    pub(super) weight_bps: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRow {
    item_code: Option<String>,
    component_isin_code: Option<String>,
    component_item_code: Option<String>,
    component_name: Option<String>,
    component_count: Option<String>,
    cu_unit_quantity: Option<String>,
    weight: Option<String>,
    reference_date: Option<String>,
}

struct Parsed {
    as_of: KstDate,
    holdings: Vec<StoredHolding>,
}

fn weight_bps(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    let (negative, unsigned) = match trimmed.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, trimmed.strip_prefix('+').unwrap_or(trimmed)),
    };
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    if whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) || !fraction.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut digits = fraction.bytes().map(|b| i64::from(b - b'0'));
    let (tenths, hundredths, third) = (digits.next().unwrap_or(0), digits.next().unwrap_or(0), digits.next().unwrap_or(0));
    let bps = whole.parse::<i64>().ok()?.checked_mul(100)? + tenths * 10 + hundredths + i64::from(third >= 5);
    Some(if negative { -bps } else { bps })
}

fn parse_response(code: StockCode, body: &[u8], today: KstDate, stored_as_of: Option<KstDate>) -> Result<Parsed, String> {
    let rows: Vec<RawRow> = serde_json::from_slice(body).map_err(|e| format!("응답을 읽을 수 없습니다: {e}"))?;
    if rows.is_empty() {
        return Err("빈 응답입니다".into());
    }
    let mut as_of = None;
    let mut holdings = Vec::with_capacity(rows.len());
    let mut borrowed_cash_bps = 0;
    for row in &rows {
        if row.item_code.as_deref() != Some(code.as_str()) {
            return Err(format!("다른 ETF 코드의 행이 있습니다: {}", row.item_code.as_deref().unwrap_or("(없음)")));
        }
        let reference = row.reference_date.as_deref().and_then(|text| text.parse::<crate::api::KstDate>().ok()).ok_or("기준일이 없거나 YYYY-MM-DD가 아닙니다")?.0;
        if *as_of.get_or_insert(reference) != reference {
            return Err("한 응답에 기준일이 둘 이상입니다".into());
        }
        if let Some(declared) = &row.component_count && declared.trim().parse::<usize>().ok() != Some(rows.len()) {
            return Err(format!("선언한 구성 항목 수({declared})와 응답 행 수({})가 다릅니다", rows.len()));
        }
        let Some(stock) = row.component_item_code.as_deref().and_then(|text| StockCode::parse(text).ok()) else {
            if row.component_isin_code.as_deref() == Some(WON_CASH_ISIN) {
                borrowed_cash_bps += row.weight.as_deref().and_then(weight_bps).map_or(0, |weight| weight.min(0).unsigned_abs());
            }
            continue;
        };
        let label = stock.as_str();
        let weight = row.weight.as_deref().and_then(weight_bps).ok_or_else(|| format!("비중을 읽을 수 없습니다: {label}"))?;
        let weight = u32::try_from(weight).ok().filter(|w| *w <= MAX_WEIGHT_BPS).ok_or_else(|| format!("종목 비중이 0~{MAX_WEIGHT_BPS}bps를 벗어납니다: {label} {weight}bps"))?;
        let quantity = row.cu_unit_quantity.as_deref().and_then(|text| text.trim().parse::<f64>().ok()).filter(|q| q.is_finite()).ok_or_else(|| format!("CU 수량을 읽을 수 없습니다: {label}"))?;
        if holdings.iter().any(|h: &StoredHolding| h.code == label) {
            return Err(format!("종목이 중복입니다: {label}"));
        }
        holdings.push(StoredHolding { code: label.into(), name: row.component_name.clone().unwrap_or_default(), cu_quantity: quantity, weight_bps: weight });
    }
    let as_of = as_of.expect("행이 하나 이상이다");
    if as_of > today {
        return Err(format!("기준일 {as_of}이 오늘({today})보다 뒤입니다"));
    }
    if let Some(stored) = stored_as_of.filter(|stored| *stored > as_of) {
        return Err(format!("기준일 {as_of}이 이미 저장한 {stored}보다 앞섭니다"));
    }
    if holdings.is_empty() {
        return Err("구성 종목이 없습니다".into());
    }
    let sum: u64 = holdings.iter().map(|h| u64::from(h.weight_bps)).sum();
    if sum == 0 || sum.saturating_sub(borrowed_cash_bps) > u64::from(MAX_WEIGHT_SUM_BPS) {
        return Err(format!("비중 합이 허용 범위(1~{MAX_WEIGHT_SUM_BPS}bp)를 벗어납니다: 주식 {sum}bps, 빌린 현금 {borrowed_cash_bps}bps"));
    }
    Ok(Parsed { as_of, holdings })
}

pub trait PdfSource: Send + Sync {
    fn components(&self, code: StockCode) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, String>> + Send + '_>>;
}

pub struct NaverClient {
    http: reqwest::Client,
    base: String,
}

impl NaverClient {
    pub fn new(base: String) -> Result<NaverClient, reqwest::Error> {
        let http = reqwest::Client::builder().tls_backend_native().user_agent(concat!("vallythevally/", env!("CARGO_PKG_VERSION"))).timeout(REQUEST_TIMEOUT).redirect(reqwest::redirect::Policy::none()).build()?;
        Ok(NaverClient { http, base })
    }

    pub async fn fetch_components(&self, code: StockCode) -> Result<Vec<u8>, String> {
        let response = self.http.get(format!("{}/api/domestic/detail/{}/ETFComponent", self.base, code.as_str())).send().await.map_err(|e| format!("요청에 실패했습니다: {}", e.without_url()))?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status().as_u16()));
        }
        let body = response.bytes().await.map_err(|e| format!("응답을 끝까지 받지 못했습니다: {}", e.without_url()))?;
        if body.len() > MAX_BODY_BYTES {
            return Err(format!("응답이 {MAX_BODY_BYTES}바이트를 넘습니다"));
        }
        Ok(body.to_vec())
    }
}

impl PdfSource for NaverClient {
    fn components(&self, code: StockCode) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, String>> + Send + '_>> {
        Box::pin(self.fetch_components(code))
    }
}

pub trait PdfCollectHost: Send + Sync + 'static {
    fn book(&self) -> &EtfBook;
    fn clock(&self) -> &Clock;
    fn symbol_updates(&self) -> watch::Receiver<Option<Arc<Directory>>>;

    fn publish_catalog(&self) {
        self.book().publish();
    }
}

impl PdfCollectHost for AppState {
    fn book(&self) -> &EtfBook {
        &self.etf
    }

    fn clock(&self) -> &Clock {
        &self.clock
    }

    fn symbol_updates(&self) -> watch::Receiver<Option<Arc<Directory>>> {
        self.symbols.updates()
    }
}

pub struct StandalonePdfHost {
    book: EtfBook,
    clock: Clock,
    symbols: watch::Receiver<Option<Arc<Directory>>>,
    saves: watch::Sender<u64>,
}

impl StandalonePdfHost {
    pub fn new(clock: Clock, symbols: watch::Receiver<Option<Arc<Directory>>>) -> Self {
        Self { book: EtfBook::default(), clock, symbols, saves: watch::Sender::default() }
    }

    pub fn watch_saves(&self) -> watch::Receiver<u64> {
        self.saves.subscribe()
    }
}

impl PdfCollectHost for StandalonePdfHost {
    fn book(&self) -> &EtfBook {
        &self.book
    }

    fn clock(&self) -> &Clock {
        &self.clock
    }

    fn symbol_updates(&self) -> watch::Receiver<Option<Arc<Directory>>> {
        self.symbols.clone()
    }

    fn publish_catalog(&self) {
        self.saves.send_modify(|saves| *saves += 1);
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PdfSchedule {
    pub collect_at: TimeOfDay,
    pub spacing: Duration,
}

impl PdfSchedule {
    pub fn server_default() -> Self {
        Self { collect_at: COLLECT_AT, spacing: CALL_SPACING }
    }

    pub fn after_close() -> Self {
        Self { collect_at: AFTER_CLOSE_COLLECT_AT, spacing: CALL_SPACING }
    }
}

pub(super) fn pdf_dir(dir: &Path, day: KstDate) -> PathBuf {
    dir.join(PDF_DIR).join(day.yyyymmdd())
}

async fn write_atomically(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("file");
    let temporary = path.with_file_name(format!(".{name}.tmp-{}", std::process::id()));
    let write_result = async {
        let mut file = tokio::fs::File::create(&temporary).await?;
        file.write_all(bytes).await?;
        file.sync_all().await?;
        Ok::<(), std::io::Error>(())
    }
    .await;
    if let Err(error) = write_result {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(error);
    }
    tokio::fs::rename(&temporary, path).await
}

async fn save_pdf(dir: &Path, code: StockCode, raw: &[u8], parsed: &Parsed) -> std::io::Result<()> {
    let day_dir = pdf_dir(dir, parsed.as_of);
    tokio::fs::create_dir_all(&day_dir).await?;
    let stored = StoredPdf { schema_version: STORED_SCHEMA_VERSION, code: code.as_str().into(), as_of: parsed.as_of.to_string(), holdings: parsed.holdings.iter().map(|h| StoredHolding { code: h.code.clone(), name: h.name.clone(), cu_quantity: h.cu_quantity, weight_bps: h.weight_bps }).collect() };
    write_atomically(&day_dir.join(format!("{}{RAW_SUFFIX}", code.as_str())), raw).await?;
    write_atomically(&day_dir.join(format!("{}.json", code.as_str())), &serde_json::to_vec(&stored)?).await
}

#[derive(Serialize, Deserialize)]
struct StoredAttempt {
    at: i64,
    day: String,
    failed: bool,
    #[serde(default)]
    holdings_updated_at: Option<i64>,
}

async fn save_attempts(dir: &Path, attempts: &HashMap<StockCode, Attempt>) -> std::io::Result<()> {
    let stored: std::collections::BTreeMap<&str, StoredAttempt> = attempts.iter().map(|(code, attempt)| (code.as_str(), StoredAttempt { at: attempt.at.0, day: attempt.day.yyyymmdd(), failed: attempt.failed, holdings_updated_at: attempt.holdings_updated_at.map(|at| at.0) })).collect();
    tokio::fs::create_dir_all(dir).await?;
    write_atomically(&dir.join(ATTEMPTS_FILE), &serde_json::to_vec(&stored)?).await
}

async fn load(dir: &Path) -> Collected {
    let mut loaded = Collected::default();
    if let Ok(bytes) = tokio::fs::read(dir.join(ATTEMPTS_FILE)).await {
        match serde_json::from_slice::<HashMap<String, StoredAttempt>>(&bytes) {
            Ok(stored) => {
                for (code, attempt) in stored {
                    if let (Ok(code), Some(day)) = (StockCode::parse(&code), KstDate::parse_yyyymmdd(&attempt.day)) {
                        loaded.attempts.insert(code, Attempt { at: UnixSeconds(attempt.at), day, failed: attempt.failed, holdings_updated_at: attempt.holdings_updated_at.map(UnixSeconds) });
                    }
                }
            }
            Err(e) => tracing::warn!(error = %e, "ETF 자료 시도 기록을 읽지 못했습니다. 비어 있는 것으로 봅니다"),
        }
    }
    let Ok(mut days) = tokio::fs::read_dir(dir.join(PDF_DIR)).await else {
        return loaded;
    };
    let mut day_dirs = BTreeSet::new();
    while let Ok(Some(entry)) = days.next_entry().await {
        if let Some(day) = entry.file_name().to_str().and_then(KstDate::parse_yyyymmdd) {
            day_dirs.insert(day);
        }
    }
    for day in day_dirs {
        let Ok(mut files) = tokio::fs::read_dir(pdf_dir(dir, day)).await else { continue };
        while let Ok(Some(entry)) = files.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(code) = name.strip_suffix(".json").filter(|stem| !name.ends_with(RAW_SUFFIX) && !stem.is_empty()) else { continue };
            match read_stored(&entry.path(), code, day).await {
                Ok(fund) => {
                    let code = StockCode::parse(code).expect("읽기에서 확인했다");
                    loaded.hold(code, fund);
                }
                Err(reason) => tracing::warn!(file = %entry.path().display(), %reason, "저장된 ETF 구성을 싣지 않습니다"),
            }
        }
    }
    loaded
}

async fn read_stored(path: &Path, code: &str, day: KstDate) -> Result<CollectedFund, String> {
    let stored: StoredPdf = serde_json::from_slice(&tokio::fs::read(path).await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    if stored.schema_version != STORED_SCHEMA_VERSION || stored.code != code || stored.as_of != day.to_string() {
        return Err("자료 버전·ETF 코드·기준일이 파일 위치와 다릅니다".into());
    }
    let holdings = stored.holdings.into_iter().map(|h| Ok(CollectedHolding { code: StockCode::parse(&h.code).map_err(|e| e.to_string())?, name: h.name, weight_bps: h.weight_bps })).collect::<Result<Vec<_>, String>>()?;
    if holdings.is_empty() {
        return Err("구성 종목이 없습니다".into());
    }
    Ok(CollectedFund { as_of: day, holdings })
}

pub fn start(state: Arc<AppState>, dir: PathBuf, base_url: String) -> tokio::task::JoinHandle<()> {
    start_with_spacing(state, dir, base_url, CALL_SPACING)
}

pub(super) fn start_with_spacing(state: Arc<AppState>, dir: PathBuf, base_url: String, spacing: Duration) -> tokio::task::JoinHandle<()> {
    state.etf.pdf_dir.set(dir.clone()).ok();
    tokio::spawn(async move {
        match NaverClient::new(base_url) {
            Ok(naver) => {
                let (_keep, stop) = watch::channel(false);
                let schedule = PdfSchedule { spacing, ..PdfSchedule::server_default() };
                run_loop(state, dir, naver, schedule, stop).await;
            }
            Err(e) => tracing::error!(error = %e, "ETF 구성내역용 HTTP 클라이언트를 만들 수 없습니다"),
        }
    })
}

async fn wait_stop(stop: &mut watch::Receiver<bool>) {
    let _ = stop.wait_for(|stopped| *stopped).await;
}

pub async fn run_loop<H: PdfCollectHost, S: PdfSource>(host: Arc<H>, dir: PathBuf, source: S, schedule: PdfSchedule, mut stop: watch::Receiver<bool>) {
    host.book().pdf_dir.set(dir.clone()).ok();
    host.book().restore(load(&dir).await);
    host.publish_catalog();
    let mut listing = host.symbol_updates();
    loop {
        if *stop.borrow() {
            return;
        }
        let listed = tokio::select! {
            biased;
            _ = wait_stop(&mut stop) => return,
            ready = listing.wait_for(Option::is_some) => match ready {
                Ok(dir) => dir.clone().expect("Some을 기다렸다"),
                Err(_) => return,
            },
        };
        let now = host.clock().now();
        let today = now.kst_date();
        if now >= KstTime::from_kst_civil(today, schedule.collect_at) {
            let outcome = collect_day(host.as_ref(), &dir, &source, &listed, today, schedule.spacing, &mut stop).await;
            if *stop.borrow() {
                return;
            }
            if !outcome.unanswered.is_empty() {
                let retry_at = host.clock().now().plus_secs(RETRY_AFTER_SECS);
                tokio::select! {
                    biased;
                    _ = wait_stop(&mut stop) => return,
                    _ = host.clock().sleep_until(retry_at) => {}
                }
                if host.clock().now().kst_date() == today {
                    collect_funds(host.as_ref(), &dir, &source, outcome.unanswered, today, schedule.spacing, &mut stop).await;
                }
                continue;
            }
        }
        let wake_at = next_daily(host.clock().now(), schedule.collect_at);
        tokio::select! {
            biased;
            _ = wait_stop(&mut stop) => return,
            _ = host.clock().sleep_until(wake_at) => {}
        }
    }
}

fn etf_codes(listed: &Directory) -> Vec<StockCode> {
    let mut codes: Vec<StockCode> = listed_etfs(listed).into_keys().collect();
    codes.sort();
    codes
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct PdfDayOutcome {
    pub failed: usize,
    pub unanswered: Vec<StockCode>,
}

pub async fn collect_day<H: PdfCollectHost, S: PdfSource>(host: &H, dir: &Path, source: &S, listed: &Directory, today: KstDate, spacing: Duration, stop: &mut watch::Receiver<bool>) -> PdfDayOutcome {
    let pending = etf_codes(listed).into_iter().filter(|code| !host.book().attempted_on(*code, today)).collect();
    collect_funds(host, dir, source, pending, today, spacing, stop).await
}

async fn collect_funds<H: PdfCollectHost, S: PdfSource>(host: &H, dir: &Path, source: &S, pending: Vec<StockCode>, today: KstDate, spacing: Duration, stop: &mut watch::Receiver<bool>) -> PdfDayOutcome {
    let mut result = PdfDayOutcome::default();
    if pending.is_empty() {
        return result;
    }
    tracing::info!(date = %today, count = pending.len(), "ETF 구성내역을 받습니다");
    let mut last_finished: Option<tokio::time::Instant> = None;
    for code in pending {
        if *stop.borrow() {
            break;
        }
        if let Some(last) = last_finished {
            tokio::select! {
                biased;
                _ = wait_stop(stop) => break,
                _ = tokio::time::sleep_until(last + spacing) => {}
            }
        }
        let raw = tokio::select! {
            biased;
            _ = wait_stop(stop) => break,
            fetched = source.components(code) => fetched,
        };
        if raw.is_err() {
            result.unanswered.push(code);
        }
        let outcome = persist_response(host, dir, code, today, raw).await;
        last_finished = Some(tokio::time::Instant::now());
        let failure = outcome.as_ref().err();
        if let Some(reason) = failure {
            result.failed += 1;
            tracing::warn!(etf = code.as_str(), %reason, "ETF 구성내역을 갱신하지 못했습니다. 이전 자료를 그대로 둡니다");
        }
        let at = UnixSeconds(host.clock().now().unix());
        let changed = outcome.as_ref().is_ok_and(|fund| !host.book().holds(code, fund));
        let holdings_updated_at = if changed { Some(at) } else { host.book().holdings_updated_at(code) };
        let attempt = Attempt { at, day: today, failed: failure.is_some(), holdings_updated_at };
        let attempts = host.book().record(code, attempt, outcome.ok());
        if let Err(e) = save_attempts(dir, &attempts).await {
            tracing::warn!(error = %e, "ETF 자료 시도 기록을 저장하지 못했습니다");
        }
        host.publish_catalog();
    }
    tracing::info!(date = %today, failed = result.failed, unanswered = result.unanswered.len(), "ETF 구성내역 받기를 마쳤습니다");
    result
}

async fn persist_response<H: PdfCollectHost>(host: &H, dir: &Path, code: StockCode, today: KstDate, raw: Result<Vec<u8>, String>) -> Result<CollectedFund, String> {
    let raw = raw?;
    let parsed = parse_response(code, &raw, today, host.book().latest_as_of(code))?;
    save_pdf(dir, code, &raw, &parsed).await.map_err(|e| format!("저장하지 못했습니다: {e}"))?;
    let holdings = parsed.holdings.iter().map(|h| CollectedHolding { code: StockCode::parse(&h.code).expect("파싱에서 확인했다"), name: h.name.clone(), weight_bps: h.weight_bps }).collect();
    Ok(CollectedFund { as_of: parsed.as_of, holdings })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_slower_publish_does_not_overwrite_a_newer_catalog() {
        let book = Arc::new(EtfBook::default());
        let code = StockCode::parse("091160").unwrap();
        let (merged_tx, merged_rx) = std::sync::mpsc::channel();
        let (newer_done_tx, newer_done_rx) = std::sync::mpsc::channel::<()>();
        *book.after_merge.lock().unwrap() = Some(Box::new(move || {
            merged_tx.send(()).unwrap();
            let _ = newer_done_rx.recv_timeout(Duration::from_secs(1));
        }));
        let older = std::thread::spawn({
            let book = book.clone();
            move || book.publish()
        });
        merged_rx.recv().unwrap();
        let newer = std::thread::spawn({
            let book = book.clone();
            move || {
                let as_of = KstDate::new(2026, 11, 19).unwrap();
                let holdings = vec![CollectedHolding { code: StockCode::parse("005930").unwrap(), name: "삼성전자".into(), weight_bps: 6000 }];
                let attempt = Attempt { at: UnixSeconds(1), day: as_of, failed: false, holdings_updated_at: Some(UnixSeconds(1)) };
                book.record(code, attempt, Some(CollectedFund { as_of, holdings }));
                book.publish();
                let _ = newer_done_tx.send(());
            }
        });
        older.join().unwrap();
        newer.join().unwrap();

        assert_eq!(book.catalog().fund(code).unwrap().status.holdings_updated_at, Some(UnixSeconds(1)));
    }

    #[test]
    fn weights_become_basis_points_without_floats() {
        assert_eq!(weight_bps("19.00"), Some(1900));
        assert_eq!(weight_bps("0.34"), Some(34));
        assert_eq!(weight_bps("-0.20"), Some(-20));
        assert_eq!(weight_bps("5"), Some(500));
        assert_eq!(weight_bps("12.3456"), Some(1235));
        assert_eq!(weight_bps("12.3449"), Some(1234));
        assert_eq!(weight_bps(""), None);
        assert_eq!(weight_bps("1e2"), None);
        assert_eq!(weight_bps(".5"), None);
    }

    fn response(stock_weights: &[&str], others: &[(&str, &str)]) -> Vec<u8> {
        let stocks = stock_weights.iter().enumerate().map(|(at, weight)| (format!("KR700000{at:04}"), Some(format!("00000{at}")), *weight));
        let others = others.iter().map(|(isin, weight)| ((*isin).to_owned(), None, *weight));
        let rows: Vec<serde_json::Value> = stocks.chain(others).map(|(isin, stock, weight)| serde_json::json!({"itemCode": "091160", "componentIsinCode": isin, "componentItemCode": stock, "componentName": "가상", "cuUnitQuantity": "1.0000", "weight": weight, "referenceDate": "2026-11-19"})).collect();
        serde_json::to_vec(&rows).unwrap()
    }

    fn accepted(body: &[u8]) -> bool {
        parse_response(StockCode::parse("091160").unwrap(), body, KstDate::new(2026, 11, 19).unwrap(), None).is_ok()
    }

    #[test]
    fn borrowed_cash_offsets_the_stock_weight_sum() {
        assert!(accepted(&response(&["60.00", "51.17"], &[(WON_CASH_ISIN, "-10.14")])), "빌린 현금만큼 주식이 100%를 넘는 ETF다");
        assert!(!accepted(&response(&["60.00", "51.17"], &[])), "빌린 현금이 없으면 넘친 비중이다");
        assert!(!accepted(&response(&["60.00", "61.17"], &[(WON_CASH_ISIN, "-0.50")])), "빌린 현금을 빼도 넘친다");
        assert!(!accepted(&response(&["60.00", "51.17"], &[("KR4101000000", "-10.14")])), "선물의 음수 비중은 빼지 않는다");
    }

    #[test]
    fn futures_and_held_cash_do_not_count_toward_the_stock_weight_sum() {
        assert!(accepted(&response(&["60.00", "44.81"], &[("KR4101000000", "88.20"), (WON_CASH_ISIN, "9.00")])));
    }
}
