use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use domain::KstDate;
use serde::de::DeserializeOwned;

use super::board::Signature;
use super::format::{DataKind, Envelope, FORMAT_VERSION, Header, HeaderOnly};

pub(crate) struct Part<B> {
    pub(crate) key_name: String,
    pub(crate) header: Header,
    pub(crate) body: B,
}

pub(crate) struct ChangedParts<B> {
    pub(crate) observation_date: String,
    pub(crate) parts: Vec<Arc<Part<B>>>,
}

struct CachedPart<B> {
    signature: Signature,
    loaded: Option<Arc<Part<B>>>,
}

struct Seen<B> {
    date: Option<String>,
    parts: HashMap<PathBuf, CachedPart<B>>,
}

pub(crate) struct PartFolder<B> {
    kind: DataKind,
    unreadable: &'static str,
    seen: Mutex<Seen<B>>,
    errors: AtomicU64,
}

impl<B: DeserializeOwned> PartFolder<B> {
    pub(crate) fn new(kind: DataKind, unreadable: &'static str) -> Self {
        PartFolder { kind, unreadable, seen: Mutex::new(Seen { date: None, parts: HashMap::new() }), errors: AtomicU64::new(0) }
    }

    pub(crate) fn errors(&self) -> u64 {
        self.errors.load(Ordering::Relaxed)
    }

    pub(crate) fn poll(&self, dir: &Path) -> Option<ChangedParts<B>> {
        let (date, folder) = newest_date_folder(dir, self.kind)?;
        let files = part_files(&folder);
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        let same_date = seen.date.as_deref() == Some(date.as_str());
        let mut changed = !same_date;
        if !same_date {
            seen.parts.clear();
            seen.date = Some(date.clone());
        }
        let before = seen.parts.len();
        seen.parts.retain(|path, _| files.iter().any(|(candidate, _)| candidate == path));
        changed |= seen.parts.len() != before;
        for (path, key_name) in &files {
            let Ok(meta) = std::fs::metadata(path) else { continue };
            let signature = Signature::of(path.clone(), &meta);
            if seen.parts.get(path).is_some_and(|cached| cached.signature == signature) {
                continue;
            }
            changed = true;
            let previous = seen.parts.get(path).and_then(|cached| cached.loaded.clone());
            let loaded = match read_part(path, self.kind, key_name) {
                Ok(loaded) => Some(Arc::new(loaded)),
                Err(reason) => {
                    self.errors.fetch_add(1, Ordering::Relaxed);
                    tracing::warn!(path = %path.display(), %reason, "{}", self.unreadable);
                    previous
                }
            };
            seen.parts.insert(path.clone(), CachedPart { signature, loaded });
        }
        if !changed {
            return None;
        }
        let mut parts: Vec<Arc<Part<B>>> = seen.parts.values().filter_map(|cached| cached.loaded.clone()).collect();
        parts.sort_by(|a, b| a.key_name.cmp(&b.key_name));
        Some(ChangedParts { observation_date: date, parts })
    }
}

fn newest_date_folder(dir: &Path, kind: DataKind) -> Option<(String, PathBuf)> {
    let entries = std::fs::read_dir(dir.join(kind.folder())).ok()?;
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            KstDate::parse_yyyymmdd(&name)?;
            entry.file_type().ok()?.is_dir().then(|| (name, entry.path()))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
}

fn part_files(folder: &Path) -> Vec<(PathBuf, String)> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let key_name = name.strip_suffix(".json")?;
            (!key_name.is_empty() && !key_name.starts_with('.')).then(|| (entry.path(), key_name.to_owned()))
        })
        .collect()
}

pub(crate) fn read_part<B: DeserializeOwned>(path: &Path, kind: DataKind, key_name: &str) -> Result<Part<B>, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let peek: HeaderOnly = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if peek.header.format_version != FORMAT_VERSION {
        return Err(format!("모르는 형식 버전 {}", peek.header.format_version));
    }
    if peek.header.kind != kind {
        return Err("폴더와 자료 종류가 다릅니다".to_owned());
    }
    let Envelope { header, body } = serde_json::from_slice::<Envelope<B>>(&bytes).map_err(|e| e.to_string())?;
    Ok(Part { key_name: key_name.to_owned(), header, body })
}
