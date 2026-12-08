use std::collections::BTreeSet;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use domain::KstDate;
use serde::{Deserialize, Serialize};

pub const WARM_ROOT_MARK_FILE_NAME: &str = ".vally-warm-root";
pub const WARM_POINTER_FILE_NAME: &str = "warm.json";
const WARM_POINTER_FORMAT_VERSION: u32 = 1;
const STORE_FOLDER: &str = "store";
pub const SEAL_FILE_NAME: &str = "complete.json";

#[derive(Serialize, Deserialize)]
struct WarmPointer {
    format_version: u32,
    root: PathBuf,
}

pub fn pointer_path(data_dir: &Path) -> PathBuf {
    data_dir.join(STORE_FOLDER).join(WARM_POINTER_FILE_NAME)
}

pub fn pointer_bytes(root: &Path) -> Vec<u8> {
    let pointer = WarmPointer { format_version: WARM_POINTER_FORMAT_VERSION, root: root.to_path_buf() };
    let mut bytes = serde_json::to_vec_pretty(&pointer).expect("보관 뿌리 표지는 UTF-8 경로면 JSON이 된다");
    bytes.push(b'\n');
    bytes
}

pub fn warm_root(data_dir: &Path) -> Option<PathBuf> {
    let path = pointer_path(data_dir);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return None,
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "보관 뿌리 표지를 읽지 못해 로컬 저장소만 봅니다");
            return None;
        }
    };
    match serde_json::from_slice::<WarmPointer>(&bytes) {
        Ok(pointer) if pointer.format_version == WARM_POINTER_FORMAT_VERSION && pointer.root.is_absolute() => Some(pointer.root),
        _ => {
            tracing::warn!(path = %path.display(), "보관 뿌리 표지를 해석할 수 없어 로컬 저장소만 봅니다");
            None
        }
    }
}

pub fn day_dir(data_dir: &Path, date: &str) -> PathBuf {
    let local = data_dir.join(STORE_FOLDER).join(date);
    if local.join(SEAL_FILE_NAME).is_file() {
        return local;
    }
    match warm_root(data_dir).map(|root| root.join(STORE_FOLDER).join(date)) {
        Some(warm) if warm.is_dir() => warm,
        _ => local,
    }
}

pub fn days_in(root: &Path) -> io::Result<BTreeSet<String>> {
    let entries = match fs::read_dir(root.join(STORE_FOLDER)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(error) => return Err(error),
    };
    let mut days = BTreeSet::new();
    for entry in entries {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if KstDate::parse_yyyymmdd(&name).is_some() && entry.file_type().is_ok_and(|file_type| file_type.is_dir()) {
            days.insert(name);
        }
    }
    Ok(days)
}

pub fn day_names(data_dir: &Path) -> io::Result<BTreeSet<String>> {
    let mut days = days_in(data_dir)?;
    if let Some(root) = warm_root(data_dir) {
        match days_in(&root) {
            Ok(warm) => days.extend(warm),
            Err(error) => tracing::warn!(root = %root.display(), %error, "보관 뿌리를 읽지 못해 옮긴 날을 뺍니다"),
        }
    }
    Ok(days)
}
