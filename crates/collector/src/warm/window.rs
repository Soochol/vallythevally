use std::fs;
use std::io;
use std::path::Path;

use server::collected_store::manifest::{DayManifest, MANIFEST_FILE_NAME};
use server::collected_store::r2::R2Bucket;
use server::collected_store::remote::is_cache_root;
use server::collected_store::warm::warm_root;

use super::hold_day_placement;
use super::mover::{interrupted_removals, remove_listed_day, require_matching};
use crate::finalize::{COMPLETE_FILE_NAME, list_complete_days, require_sealed, store_dir};
use crate::fs_util::{remove_path_if_exists, sync_dir};

#[derive(Debug, Default)]
pub struct WindowReport {
    pub removed: Vec<u32>,
    pub cleaned: Vec<u32>,
    pub failed: Vec<(u32, String)>,
}

struct ListedInR2 {
    listing: Vec<u8>,
}

impl ListedInR2 {
    async fn confirm(bucket: &R2Bucket, cache: &Path, date: u32) -> io::Result<Self> {
        let key = R2Bucket::object_key(date, MANIFEST_FILE_NAME);
        let listing = bucket.download(&key).await.map_err(io::Error::other)?.ok_or_else(|| refused(format!("R2에 {key}가 없어 지우지 않습니다")))?;
        let cached = store_dir(cache, date);
        if fs::read(cached.join(MANIFEST_FILE_NAME))? != listing || !cached.join(COMPLETE_FILE_NAME).is_file() {
            return Err(refused(format!("{}의 목록이 R2와 달라 지우지 않습니다", cached.display())));
        }
        Ok(Self { listing })
    }

    fn require_same_listing(&self, local_dir: &Path) -> io::Result<()> {
        if fs::read(local_dir.join(MANIFEST_FILE_NAME))? == self.listing {
            return Ok(());
        }
        Err(refused(format!("{}의 목록이 R2와 달라 지우지 않습니다", local_dir.display())))
    }

    fn remove_day(self, local_dir: &Path, date: u32) -> io::Result<()> {
        self.require_same_listing(local_dir)?;
        require_matching(local_dir, date)?;
        remove_listed_day(local_dir, &DayManifest::read(local_dir)?)
    }

    fn remove_leftover(self, leftover: &Path) -> io::Result<()> {
        if leftover.join(MANIFEST_FILE_NAME).try_exists()? {
            self.require_same_listing(leftover)?;
        }
        remove_path_if_exists(leftover)?;
        sync_dir(leftover.parent().expect("남은 폴더에는 부모가 있다"))
    }
}

pub async fn trim_local_days(data_dir: &Path, bucket: &R2Bucket, keep_days: usize) -> io::Result<WindowReport> {
    let Some(cache) = warm_root(data_dir).filter(|root| is_cache_root(root)) else {
        return Err(refused(format!("{}가 R2 캐시를 쓰지 않아 로컬의 날을 지우지 않습니다", data_dir.display())));
    };
    let mut report = WindowReport::default();
    for (date, leftover) in interrupted_removals(data_dir)? {
        match ListedInR2::confirm(bucket, &cache, date).await.and_then(|listed| listed.remove_leftover(&leftover)) {
            Ok(()) => report.cleaned.push(date),
            Err(error) => report.failed.push((date, error.to_string())),
        }
    }
    let local_days = list_complete_days(data_dir)?;
    let older = local_days.len().saturating_sub(keep_days);
    for &date in &local_days[..older] {
        match trim_day(data_dir, bucket, &cache, date).await {
            Ok(()) => report.removed.push(date),
            Err(error) => report.failed.push((date, error.to_string())),
        }
    }
    Ok(report)
}

async fn trim_day(data_dir: &Path, bucket: &R2Bucket, cache: &Path, date: u32) -> io::Result<()> {
    let listed = ListedInR2::confirm(bucket, cache, date).await?;
    let _placement = hold_day_placement(data_dir)?;
    require_sealed(data_dir, date)?;
    listed.remove_day(&store_dir(data_dir, date), date)
}

fn refused(message: String) -> io::Error {
    io::Error::other(message)
}
