use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use domain::StockCode;

use super::accumulation::{DirWatch, Discovery, discover_days_detailed, read_watched_snapshot};
use super::collect::pdf_dir;
use super::history::{Held, compare};
use super::{EtfChangeKind, EtfRecentActivity};

struct ActivityCacheEntry {
    dir_watch: Arc<DirWatch>,
    catalog_revision: u64,
    activities: Arc<HashMap<StockCode, EtfRecentActivity>>,
}

#[derive(Default)]
pub(super) struct RecentActivityCache {
    entry: Mutex<Option<ActivityCacheEntry>>,
}

fn load_latest_pair(dir: &Path, discovery: &mut Discovery, code: StockCode) -> Option<(Vec<Held>, Vec<Held>)> {
    let file_name = format!("{}.json", code.as_str());
    let mut after: Option<Vec<Held>> = None;
    for &day in discovery.days.iter().rev() {
        if let Some(snapshot) = read_watched_snapshot(pdf_dir(dir, day).join(&file_name), code, day, &mut discovery.watched) {
            match after.take() {
                None => after = Some(snapshot.holdings),
                Some(latest) => return Some((snapshot.holdings, latest)),
            }
        }
    }
    None
}

fn compute_activities(dir: &Path, codes: &[StockCode]) -> (DirWatch, HashMap<StockCode, EtfRecentActivity>) {
    let mut discovery = discover_days_detailed(dir);
    let mut map = HashMap::new();
    for &code in codes {
        let Some((before, after)) = load_latest_pair(dir, &mut discovery, code) else {
            continue;
        };
        let comparison = compare(&before, &after);
        let mut added = 0u32;
        let mut removed = 0u32;
        let mut increased = 0u32;
        let mut decreased = 0u32;
        for row in comparison.rows {
            match row.kind {
                EtfChangeKind::Added => added += 1,
                EtfChangeKind::Removed => removed += 1,
                EtfChangeKind::Increased => increased += 1,
                EtfChangeKind::Decreased => decreased += 1,
                EtfChangeKind::Unchanged => {}
            }
        }
        map.insert(code, EtfRecentActivity { added, removed, increased, decreased });
    }
    (discovery.into_watch(), map)
}

impl RecentActivityCache {
    pub(super) async fn get<H: super::EtfHost>(&self, st: &H) -> Arc<HashMap<StockCode, EtfRecentActivity>> {
        let Some(dir) = st.etf().pdf_dir().map(PathBuf::from) else {
            return Arc::default();
        };
        let catalog = st.etf().catalog();
        let catalog_revision = st.etf().revision();
        let cached = self
            .entry
            .lock()
            .expect("최근 리밸런싱 캐시 잠금")
            .as_ref()
            .filter(|entry| entry.catalog_revision == catalog_revision)
            .map(|entry| (entry.dir_watch.clone(), entry.activities.clone()));
        if let Some((dir_watch, activities)) = cached {
            let check_dir = dir.clone();
            if tokio::task::spawn_blocking(move || dir_watch.is_fresh(&check_dir)).await.unwrap_or(false) {
                return activities;
            }
        }
        let codes: Vec<StockCode> = catalog.funds().iter().map(|f| f.code).collect();
        let Ok((dir_watch, activities)) = tokio::task::spawn_blocking(move || compute_activities(&dir, &codes)).await else {
            return Arc::default();
        };
        let activities = Arc::new(activities);
        *self.entry.lock().expect("최근 리밸런싱 캐시 잠금") = Some(ActivityCacheEntry { dir_watch: Arc::new(dir_watch), catalog_revision, activities: activities.clone() });
        activities
    }
}
