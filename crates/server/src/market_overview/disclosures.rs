use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use domain::{KstDate, StockCode, Symbol};

use super::derived::StockCatalog;
use super::dto::{
    MarketOverviewDisclosureCategory, MarketOverviewDisclosureCounts, MarketOverviewDisclosureItem, MarketOverviewDisclosureRadar,
    MarketOverviewScope,
};
use crate::api::SymbolCode;
use crate::financials::store::{MARKET_DISCLOSURE_RETENTION_DAYS, MarketDisclosure, Store};

const MAX_DISCLOSURES: usize = 30;
const CONTRACT_KEYWORDS: [&str; 5] = ["단일판매", "공급계약", "수주", "기술이전", "라이선스"];
const SHAREHOLDER_KEYWORDS: [&str; 7] = ["자기주식", "자사주", "소각", "배당", "현금배당", "주식배당", "무상증자"];
const EARNINGS_KEYWORDS: [&str; 4] = ["잠정실적", "영업(잠정)실적", "매출액또는손익구조", "실적"];
const CAPITAL_KEYWORDS: [&str; 8] = ["유무상증자", "유상증자", "전환사채", "신주인수권부사채", "합병", "분할", "공개매수", "제3자배정"];

pub fn classify_report(report_name: &str) -> Option<MarketOverviewDisclosureCategory> {
    let trimmed = report_name.trim();
    if trimmed.is_empty() {
        return None;
    }
    if CONTRACT_KEYWORDS.iter().any(|kw| trimmed.contains(kw)) {
        return Some(MarketOverviewDisclosureCategory::Contract);
    }
    if CAPITAL_KEYWORDS.iter().any(|kw| trimmed.contains(kw)) {
        return Some(MarketOverviewDisclosureCategory::Capital);
    }
    if SHAREHOLDER_KEYWORDS.iter().any(|kw| trimmed.contains(kw)) {
        return Some(MarketOverviewDisclosureCategory::Shareholder);
    }
    if EARNINGS_KEYWORDS.iter().any(|kw| trimmed.contains(kw)) {
        return Some(MarketOverviewDisclosureCategory::Earnings);
    }
    None
}

pub fn build_disclosure_radar(
    records: Option<&[MarketDisclosure]>,
    today: KstDate,
    scope: MarketOverviewScope,
    catalog: &StockCatalog,
    live_rates: &HashMap<StockCode, f64>,
) -> Option<MarketOverviewDisclosureRadar> {
    let records = records?;
    if records.is_empty() {
        return None;
    }
    let cutoff = today.add_days(-MARKET_DISCLOSURE_RETENTION_DAYS).yyyymmdd();
    let mut counts = MarketOverviewDisclosureCounts { contract: 0, shareholder: 0, earnings: 0, capital: 0 };
    let mut items = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for row in records {
        let receipt_date = row.rcept_dt.trim();
        if receipt_date.len() != 8 || !receipt_date.bytes().all(|b| b.is_ascii_digit()) || receipt_date < cutoff.as_str() {
            continue;
        }
        let Ok(code) = StockCode::parse(row.stock_code.trim()) else { continue };
        if !catalog.includes_stock(code, scope) {
            continue;
        }
        let report_name = row.report_nm.trim();
        let Some(category) = classify_report(report_name) else { continue };
        let receipt_no = row.rcept_no.trim().to_owned();
        if !receipt_no.is_empty() && !seen.insert(receipt_no.clone()) {
            continue;
        }
        match category {
            MarketOverviewDisclosureCategory::Contract => counts.contract += 1,
            MarketOverviewDisclosureCategory::Shareholder => counts.shareholder += 1,
            MarketOverviewDisclosureCategory::Earnings => counts.earnings += 1,
            MarketOverviewDisclosureCategory::Capital => counts.capital += 1,
        }
        let corp_name = row.corp_name.trim();
        let name = if !corp_name.is_empty() {
            corp_name.to_owned()
        } else {
            catalog.names.get(&code).cloned().unwrap_or_else(|| code.as_str().to_owned())
        };
        let market = catalog.markets.get(&code).copied();
        let change_rate = live_rates.get(&code).copied().filter(|r| r.is_finite());
        let wire_code = SymbolCode(Symbol::Stock(code).as_wire());
        items.push(MarketOverviewDisclosureItem {
            code: wire_code,
            name,
            market,
            category,
            report_name: report_name.to_owned(),
            receipt_no,
            receipt_date: receipt_date.to_owned(),
            filer: row.flr_nm.trim().to_owned(),
            remarks: row.rm.trim().to_owned(),
            change_rate,
        });
    }
    let total_matched = counts.contract + counts.shareholder + counts.earnings + counts.capital;
    items.sort_by(|a, b| {
        b.receipt_date
            .cmp(&a.receipt_date)
            .then_with(|| b.receipt_no.cmp(&a.receipt_no))
            .then_with(|| a.code.0.cmp(&b.code.0))
    });
    items.truncate(MAX_DISCLOSURES);
    Some(MarketOverviewDisclosureRadar { total_matched, counts, items })
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified_nanos: u128,
    identity: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DbStamp {
    path: PathBuf,
    main: FileStamp,
    wal: Option<FileStamp>,
}

#[cfg(unix)]
fn file_identity(meta: &std::fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::ino(meta)
}

#[cfg(not(unix))]
fn file_identity(_meta: &std::fs::Metadata) -> u64 {
    0
}

async fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    let modified_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    Some(FileStamp { len: meta.len(), modified_nanos, identity: file_identity(&meta) })
}

async fn db_stamp(path: &Path) -> Option<DbStamp> {
    let main = file_stamp(path).await?;
    let mut wal_os = path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let wal = file_stamp(Path::new(&wal_os)).await;
    Some(DbStamp { path: path.to_owned(), main, wal })
}

struct CachedDisclosures {
    stamp: DbStamp,
    revision: Option<i64>,
    rows: Arc<Vec<MarketDisclosure>>,
}

struct OpenStore {
    path: PathBuf,
    main_identity: u64,
    store: Store,
}

#[derive(Default)]
pub(crate) struct DisclosureCache {
    cached: Mutex<Option<CachedDisclosures>>,
    store: Mutex<Option<OpenStore>>,
    reload_lock: tokio::sync::Mutex<()>,
}

impl DisclosureCache {
    pub(crate) fn clear(&self) {
        *self.cached.lock().expect("공시 캐시 잠금") = None;
        *self.store.lock().expect("공시 저장소 잠금") = None;
    }

    fn fast_hit(&self, stamp: &DbStamp) -> Option<Arc<Vec<MarketDisclosure>>> {
        let guard = self.cached.lock().expect("공시 캐시 잠금");
        let entry = guard.as_ref()?;
        if entry.stamp == *stamp {
            return Some(entry.rows.clone());
        }
        None
    }

    async fn open_or_reuse_store(&self, path: &Path, main_identity: u64) -> Option<Store> {
        if let Some(open) = self.store.lock().expect("공시 저장소 잠금").as_ref()
            && open.path == path
            && open.main_identity == main_identity
        {
            return Some(open.store.clone());
        }
        let store = match Store::open_read_only(path).await {
            Ok(Some(store)) => store,
            Ok(None) => return None,
            Err(error) => {
                tracing::warn!(path = %path.display(), ?error, "공시 레이더용 재무 DB를 열지 못했습니다");
                return None;
            }
        };
        *self.store.lock().expect("공시 저장소 잠금") = Some(OpenStore {
            path: path.to_owned(),
            main_identity,
            store: store.clone(),
        });
        Some(store)
    }

    pub(crate) async fn load(&self, path: &Path) -> Option<Arc<Vec<MarketDisclosure>>> {
        let initial_stamp = db_stamp(path).await?;
        if let Some(rows) = self.fast_hit(&initial_stamp) {
            return Some(rows);
        }
        let _reload = self.reload_lock.lock().await;
        let stamp = db_stamp(path).await?;
        if let Some(rows) = self.fast_hit(&stamp) {
            return Some(rows);
        }
        let store = self.open_or_reuse_store(path, stamp.main.identity).await?;
        let cached_rev = {
            let guard = self.cached.lock().expect("공시 캐시 잠금");
            guard
                .as_ref()
                .filter(|entry| entry.stamp.path == stamp.path && entry.stamp.main.identity == stamp.main.identity)
                .map(|entry| entry.revision)
        };
        if let Some(known_rev) = cached_rev
            && let Ok(current_rev) = store.market_disclosures_revision().await
            && current_rev == known_rev
        {
            let mut guard = self.cached.lock().expect("공시 캐시 잠금");
            if let Some(entry) = guard.as_mut() {
                entry.stamp = stamp;
                return Some(entry.rows.clone());
            }
        }
        let (rows, revision) = match store.market_disclosures_with_meta().await {
            Ok((rows, revision)) => (Arc::new(rows), revision),
            Err(error) => {
                tracing::warn!(path = %path.display(), ?error, "공시 레이더용 공시 목록을 읽지 못했습니다");
                let guard = self.cached.lock().expect("공시 캐시 잠금");
                return guard
                    .as_ref()
                    .filter(|entry| entry.stamp.path == stamp.path)
                    .map(|entry| entry.rows.clone());
            }
        };
        *self.cached.lock().expect("공시 캐시 잠금") = Some(CachedDisclosures {
            stamp,
            revision,
            rows: rows.clone(),
        });
        Some(rows)
    }
}
