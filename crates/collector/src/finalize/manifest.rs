use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

use serde::Deserialize;
use serde::de::IgnoredAny;
use server::collected_store::manifest::{DayManifest, Difference, MANIFEST_FILE_NAME, day_files};

use super::check::VERIFY_FILE_NAME;
use super::complete::read_verified_complete_json;
use super::store_dir;
use crate::fs_util::write_atomically_in_existing_folder;
use crate::warm::hold_day_placement;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManifestOutcome {
    Written,
    Present,
}

#[derive(Deserialize)]
struct VerifiedFiles {
    files: Vec<VerifiedFile>,
}

#[derive(Deserialize)]
struct VerifiedFile {
    path: String,
    bytes: u64,
}

pub fn write_manifest(day_dir: &Path, date: u32) -> io::Result<()> {
    write_atomically_in_existing_folder(&day_dir.join(MANIFEST_FILE_NAME), &DayManifest::of_folder(day_dir, date)?.to_bytes())
}

pub fn require_sealed(data_dir: &Path, date: u32) -> io::Result<()> {
    read_verified_complete_json::<IgnoredAny>(data_dir, date).map(|_| ())
}

fn has_manifest(data_dir: &Path, date: u32) -> io::Result<bool> {
    require_sealed(data_dir, date)?;
    store_dir(data_dir, date).join(MANIFEST_FILE_NAME).try_exists()
}

pub fn fill_manifest(data_dir: &Path, date: u32) -> io::Result<ManifestOutcome> {
    if has_manifest(data_dir, date)? {
        return Ok(ManifestOutcome::Present);
    }
    let _placement = hold_day_placement(data_dir)?;
    if has_manifest(data_dir, date)? {
        return Ok(ManifestOutcome::Present);
    }
    let day_dir = store_dir(data_dir, date);
    require_verified_sizes(&day_dir)?;
    write_manifest(&day_dir, date)?;
    Ok(ManifestOutcome::Written)
}

pub fn check_manifest(day_dir: &Path, date: u32) -> io::Result<Vec<Difference>> {
    let manifest = DayManifest::read(day_dir)?;
    if manifest.date != date {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("목록의 날짜가 {}입니다. 폴더는 {date}입니다", manifest.date)));
    }
    manifest.differences(day_dir)
}

fn require_verified_sizes(day_dir: &Path) -> io::Result<()> {
    let bytes = fs::read(day_dir.join(VERIFY_FILE_NAME))?;
    let verified: VerifiedFiles = serde_json::from_slice(&bytes).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    let expected: BTreeMap<String, u64> = verified.files.into_iter().map(|file| (file.path, file.bytes)).collect();
    let mut found = BTreeMap::new();
    for (path, full_path) in day_files(day_dir)? {
        if path.ends_with(".parquet") {
            found.insert(path, fs::metadata(full_path)?.len());
        }
    }
    if expected != found {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{VERIFY_FILE_NAME}이 적은 Parquet 파일·크기와 지금 폴더가 달라 목록을 쓰지 않습니다"),
        ));
    }
    Ok(())
}
