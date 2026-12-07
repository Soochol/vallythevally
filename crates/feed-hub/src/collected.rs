use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use contract::SymbolCode;
use feed_ingest::{KeyName, TapKeyPlan, TapPlan};
use serde::Deserialize;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::server::HubHandle;

pub const PLAN_FORMAT_VERSION: u32 = 1;
pub const COLLECTED_POLL: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyStocks {
    pub name: String,
    pub stocks: Vec<SymbolCode>,
    pub market_types: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CollectedStocks {
    pub all: Arc<HashSet<SymbolCode>>,
    pub by_key: Vec<KeyStocks>,
}

#[derive(Deserialize)]
struct PlanDocument {
    format_version: u32,
    date: u32,
    keys: Vec<PlanKey>,
}

#[derive(Deserialize)]
struct PlanKey {
    name: String,
    stocks: Vec<String>,
    #[serde(default)]
    market_types: Vec<String>,
}

const INDEX_MARKET_TYPE: &str = "0J";
const VI_MARKET_TYPE: &str = "1h";

fn plan_path(dir: &Path, date: u32) -> PathBuf {
    dir.join(format!("{date}.json"))
}

fn read_document(dir: &Path, date: u32) -> Result<Option<CollectedStocks>, String> {
    let path = plan_path(dir, date);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("{}를 읽지 못했다: {error}", path.display())),
    };
    let document: PlanDocument = serde_json::from_slice(&bytes).map_err(|error| format!("{}를 해석하지 못했다: {error}", path.display()))?;
    if document.format_version != PLAN_FORMAT_VERSION {
        return Err(format!("{}의 형식 버전 {}은 지원하지 않는다", path.display(), document.format_version));
    }
    if document.date != date {
        return Err(format!("{}의 날짜 {}이 파일 이름과 다르다", path.display(), document.date));
    }
    let mut all = HashSet::new();
    let mut by_key = Vec::with_capacity(document.keys.len());
    for key in document.keys {
        let stocks: Vec<SymbolCode> = key.stocks.iter().filter_map(|stock| SymbolCode::parse(stock).ok()).collect();
        all.extend(stocks.iter().cloned());
        by_key.push(KeyStocks { name: key.name, stocks, market_types: key.market_types });
    }
    Ok(Some(CollectedStocks { all: Arc::new(all), by_key }))
}

impl CollectedStocks {
    pub fn tap_plan(&self) -> TapPlan {
        let carries = |key: &KeyStocks, market_type: &str| key.market_types.iter().any(|carried| carried == market_type);
        let keys = self
            .by_key
            .iter()
            .map(|key| TapKeyPlan { name: KeyName(key.name.clone()), stocks: key.stocks.clone(), carries_index: carries(key, INDEX_MARKET_TYPE), carries_vi: carries(key, VI_MARKET_TYPE) })
            .collect();
        TapPlan { keys }
    }
}

pub struct CollectedReader {
    dir: PathBuf,
    current: CollectedStocks,
    last_problem: Option<String>,
}

impl CollectedReader {
    pub fn new(dir: PathBuf) -> CollectedReader {
        CollectedReader { dir, current: CollectedStocks::default(), last_problem: None }
    }

    pub fn current(&self) -> &CollectedStocks {
        &self.current
    }

    pub fn refresh(&mut self, date: u32) -> bool {
        match read_document(&self.dir, date) {
            Ok(None) => {
                self.last_problem = None;
                false
            }
            Ok(Some(next)) => {
                self.last_problem = None;
                let changed = next != self.current;
                self.current = next;
                changed
            }
            Err(problem) => {
                if self.last_problem.as_ref() != Some(&problem) {
                    tracing::warn!("수집 종목 배정을 읽지 않는다: {problem}");
                    self.last_problem = Some(problem);
                }
                false
            }
        }
    }
}

async fn refreshed(mut reader: CollectedReader, date: u32) -> (CollectedReader, bool) {
    tokio::task::spawn_blocking(move || {
        let changed = reader.refresh(date);
        (reader, changed)
    })
    .await
    .expect("수집 종목 읽기 작업은 중단되지 않는다")
}

pub struct CollectedWatcher {
    pub task: JoinHandle<()>,
    pub plan: watch::Receiver<Arc<TapPlan>>,
}

pub async fn spawn_collected_watcher(dir: PathBuf, today: impl Fn() -> u32 + Send + 'static, hub: HubHandle, poll: Duration) -> CollectedWatcher {
    let (reader, _) = refreshed(CollectedReader::new(dir), today()).await;
    let delivered = hub.send_collected(Arc::clone(&reader.current().all)).await;
    let (plan_tx, plan) = watch::channel(Arc::new(reader.current().tap_plan()));
    let task = tokio::spawn(async move {
        let mut reader = reader;
        if !delivered {
            return;
        }
        loop {
            tokio::time::sleep(poll).await;
            let (next, changed) = refreshed(reader, today()).await;
            reader = next;
            if changed {
                plan_tx.send_replace(Arc::new(reader.current().tap_plan()));
                if !hub.send_collected(Arc::clone(&reader.current().all)).await {
                    return;
                }
            }
        }
    });
    CollectedWatcher { task, plan }
}
