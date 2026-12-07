use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use futures::stream::{self, StreamExt, TryStreamExt};
use serde::{Deserialize, Serialize};
use server::collected_store::manifest::{DayManifest, MANIFEST_FILE_NAME, ManifestEntry};
use server::collected_store::warm::{WARM_ROOT_MARK_FILE_NAME, days_in, warm_root};

use super::alerts::{FailureKey, FailureKind};
use super::r2::{ObjectDigest, R2Bucket, R2Error, sha256_hex};
use super::{hold_day_placement, root_holding};
use crate::finalize::{check_manifest, list_complete_days, require_sealed, store_dir};
use crate::fs_util::{ArchiveLock, write_atomically};

const OBJECT_PREFIX: &str = "store/v1";
const RECEIPT_FOLDER: &str = "uploads";
const RECEIPT_FORMAT_VERSION: u32 = 1;
const PARALLEL_FILES: usize = 4;

#[derive(Debug, Default)]
pub struct UploadReport {
    pub uploaded: Vec<u32>,
    pub failed: Vec<DayFailure>,
    pub unreachable_warm_root: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayFailure {
    pub date: u32,
    pub kind: FailureKind,
    pub detail: String,
}

struct Cause {
    kind: FailureKind,
    detail: String,
}

impl From<io::Error> for Cause {
    fn from(error: io::Error) -> Cause {
        Cause { kind: FailureKind::LocalDay, detail: error.to_string() }
    }
}

impl From<R2Error> for Cause {
    fn from(error: R2Error) -> Cause {
        let kind = match error {
            R2Error::Rejected(_) => FailureKind::Rejected,
            R2Error::Unavailable(_) => FailureKind::Unavailable,
        };
        Cause { kind, detail: error.to_string() }
    }
}

impl UploadReport {
    pub(super) fn failing(&self) -> BTreeSet<FailureKey> {
        let days = self.failed.iter().map(|failure| FailureKey { kind: failure.kind, date: Some(failure.date) });
        let warm = self.unreachable_warm_root.iter().map(|_| FailureKey { kind: FailureKind::WarmRootUnreachable, date: None });
        days.chain(warm).collect()
    }
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Receipt {
    format_version: u32,
    date: u32,
    destination: String,
    manifest_sha256: String,
    files: usize,
    bytes: u64,
}

pub async fn upload_sealed_days(data_dir: &Path, bucket: &R2Bucket, only: Option<u32>) -> io::Result<UploadReport> {
    let _lock = ArchiveLock::acquire(&receipt_folder(data_dir))?;
    let destination = bucket.destination();
    let mut report = UploadReport::default();
    let mut attempted = BTreeSet::new();
    loop {
        let (days, unreachable) = sealed_days(data_dir)?;
        report.unreachable_warm_root = unreachable;
        let pending = |date: &u32| !attempted.contains(date) && !is_uploaded(data_dir, *date, &destination);
        let next = match only {
            Some(date) => Some(date).filter(|date| !attempted.contains(date)),
            None => days.into_iter().rev().find(pending),
        };
        let Some(date) = next else { return Ok(report) };
        attempted.insert(date);
        match upload_day(data_dir, bucket, date).await {
            Ok(()) => {
                tracing::info!(date, "봉인일을 R2에 올리고 대조했습니다");
                report.uploaded.push(date);
            }
            Err(Cause { kind, detail }) => report.failed.push(DayFailure { date, kind, detail }),
        }
    }
}

async fn upload_day(data_dir: &Path, bucket: &R2Bucket, date: u32) -> Result<(), Cause> {
    let _placement = hold_day_placement(data_dir)?;
    let root = root_holding(data_dir, date);
    require_sealed(&root, date)?;
    let day_dir = store_dir(&root, date);
    if !day_dir.join(MANIFEST_FILE_NAME).is_file() {
        return Err(io::Error::other(format!("목록({MANIFEST_FILE_NAME})이 없습니다. collector warm manifest를 먼저 돌립니다")).into());
    }
    let manifest_bytes = fs::read(day_dir.join(MANIFEST_FILE_NAME))?;
    let manifest = DayManifest::read(&day_dir)?;
    let listing = ManifestEntry {
        path: MANIFEST_FILE_NAME.to_string(),
        bytes: manifest_bytes.len() as u64,
        sha256: sha256_hex(&manifest_bytes),
    };
    if let Some(remote) = bucket.digest_of(&object_key(date, MANIFEST_FILE_NAME)).await? {
        require_same(&listing, &remote)?;
    }
    let differences = check_manifest(&day_dir, date)?;
    if let Some(first) = differences.first() {
        return Err(io::Error::other(format!("목록과 {}곳 달라 올리지 않습니다: {first}", differences.len())).into());
    }
    stream::iter(&manifest.files)
        .map(|entry| upload_file(&day_dir, bucket, date, entry))
        .buffer_unordered(PARALLEL_FILES)
        .try_collect::<()>()
        .await?;
    upload_file(&day_dir, bucket, date, &listing).await?;
    let receipt = Receipt {
        format_version: RECEIPT_FORMAT_VERSION,
        date,
        destination: bucket.destination(),
        manifest_sha256: listing.sha256,
        files: manifest.files.len(),
        bytes: manifest.files.iter().map(|entry| entry.bytes).sum(),
    };
    let bytes = serde_json::to_vec(&receipt).map_err(io::Error::other)?;
    Ok(write_atomically(&receipt_path(data_dir, date), &bytes)?)
}

async fn upload_file(day_dir: &Path, bucket: &R2Bucket, date: u32, entry: &ManifestEntry) -> Result<(), Cause> {
    let body = fs::read(day_dir.join(&entry.path))?;
    if body.len() as u64 != entry.bytes || sha256_hex(&body) != entry.sha256 {
        return Err(io::Error::other(format!("{}가 대조 뒤에 바뀌어 올리지 않습니다", entry.path)).into());
    }
    let key = object_key(date, &entry.path);
    bucket.put_if_absent(&key, body, &entry.sha256).await?;
    let remote = bucket.digest_of(&key).await?.ok_or_else(|| R2Error::Unavailable(format!("{key}를 올렸지만 R2에 없습니다")))?;
    require_same(entry, &remote)
}

fn require_same(entry: &ManifestEntry, remote: &ObjectDigest) -> Result<(), Cause> {
    if remote.bytes == entry.bytes && remote.sha256 == entry.sha256 {
        return Ok(());
    }
    let detail = format!("R2의 {}가 목록과 다릅니다. 덮어쓰지 않습니다", entry.path);
    Err(Cause { kind: FailureKind::OverwriteRefused, detail })
}

fn sealed_days(data_dir: &Path) -> io::Result<(Vec<u32>, Option<PathBuf>)> {
    let mut days: BTreeSet<u32> = list_complete_days(data_dir)?.into_iter().collect();
    let mut unreachable = None;
    if let Some(warm) = warm_root(data_dir) {
        if warm.join(WARM_ROOT_MARK_FILE_NAME).is_file() {
            days.extend(days_in(&warm)?.iter().filter_map(|day| day.parse::<u32>().ok()));
        } else {
            unreachable = Some(warm);
        }
    }
    Ok((days.into_iter().collect(), unreachable))
}

pub(super) fn is_uploaded(data_dir: &Path, date: u32, destination: &str) -> bool {
    let Ok(bytes) = fs::read(receipt_path(data_dir, date)) else { return false };
    let Ok(receipt) = serde_json::from_slice::<Receipt>(&bytes) else { return false };
    if receipt.format_version != RECEIPT_FORMAT_VERSION || receipt.destination != destination {
        return false;
    }
    match fs::read(store_dir(data_dir, date).join(MANIFEST_FILE_NAME)) {
        Ok(local) => sha256_hex(&local) == receipt.manifest_sha256,
        Err(_) => !store_dir(data_dir, date).exists(),
    }
}

fn object_key(date: u32, relative: &str) -> String {
    format!("{OBJECT_PREFIX}/{date}/{relative}")
}

pub(super) fn receipt_folder(data_dir: &Path) -> PathBuf {
    data_dir.join("store").join(RECEIPT_FOLDER)
}

fn receipt_path(data_dir: &Path, date: u32) -> PathBuf {
    receipt_folder(data_dir).join(format!("{date}.json"))
}
