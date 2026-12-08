use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const MANIFEST_FILE_NAME: &str = "manifest.json";
pub const MANIFEST_FORMAT_VERSION: u32 = 1;
const HASH_BUFFER_BYTES: usize = 1 << 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestEntry {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DayManifest {
    pub format_version: u32,
    pub date: u32,
    pub files: Vec<ManifestEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Difference {
    Missing { path: String },
    Unlisted { path: String },
    Size { path: String, listed: u64, found: u64 },
    Content { path: String },
}

impl fmt::Display for Difference {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Difference::Missing { path } => write!(formatter, "{path}: 파일이 없습니다"),
            Difference::Unlisted { path } => write!(formatter, "{path}: 목록에 없는 파일입니다"),
            Difference::Size { path, listed, found } => write!(formatter, "{path}: 크기가 다릅니다(목록 {listed}, 실제 {found})"),
            Difference::Content { path } => write!(formatter, "{path}: 내용(sha256)이 다릅니다"),
        }
    }
}

impl DayManifest {
    pub fn of_folder(day_dir: &Path, date: u32) -> io::Result<Self> {
        let mut files = Vec::new();
        for (path, full_path) in day_files(day_dir)? {
            let (bytes, sha256) = hash_file(&full_path)?;
            files.push(ManifestEntry { path, bytes, sha256 });
        }
        Ok(Self { format_version: MANIFEST_FORMAT_VERSION, date, files })
    }

    pub fn read(day_dir: &Path) -> io::Result<Self> {
        let bytes = fs::read(day_dir.join(MANIFEST_FILE_NAME))?;
        let manifest: Self = serde_json::from_slice(&bytes).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        if manifest.format_version != MANIFEST_FORMAT_VERSION {
            return Err(io::Error::new(io::ErrorKind::InvalidData, format!("목록 형식 버전이 맞지 않습니다: {}", manifest.format_version)));
        }
        Ok(manifest)
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut bytes = serde_json::to_vec_pretty(self).expect("봉인일 목록은 항상 JSON이 된다");
        bytes.push(b'\n');
        bytes
    }

    pub fn differences(&self, day_dir: &Path) -> io::Result<Vec<Difference>> {
        let found: BTreeMap<String, PathBuf> = day_files(day_dir)?.into_iter().collect();
        let listed: BTreeSet<&str> = self.files.iter().map(|entry| entry.path.as_str()).collect();
        let mut differences = Vec::new();
        for entry in &self.files {
            let path = entry.path.clone();
            let Some(full_path) = found.get(&entry.path) else {
                differences.push(Difference::Missing { path });
                continue;
            };
            let length = fs::metadata(full_path)?.len();
            if length != entry.bytes {
                differences.push(Difference::Size { path, listed: entry.bytes, found: length });
            } else if hash_file(full_path)?.1 != entry.sha256 {
                differences.push(Difference::Content { path });
            }
        }
        differences.extend(found.keys().filter(|path| !listed.contains(path.as_str())).map(|path| Difference::Unlisted { path: path.clone() }));
        Ok(differences)
    }
}

pub fn day_files(day_dir: &Path) -> io::Result<Vec<(String, PathBuf)>> {
    let mut files = Vec::new();
    collect_files(day_dir, "", &mut files)?;
    files.sort_unstable();
    Ok(files)
}

fn collect_files(folder: &Path, prefix: &str, files: &mut Vec<(String, PathBuf)>) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, format!("UTF-8이 아닌 파일 이름입니다: {}", path.display())))?;
        let relative = format!("{prefix}{name}");
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            collect_files(&path, &format!("{relative}/"), files)?;
        } else if !file_type.is_file() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, format!("일반 파일이 아닙니다: {}", path.display())));
        } else if relative != MANIFEST_FILE_NAME {
            files.push((relative, path));
        }
    }
    Ok(())
}

fn hash_file(path: &Path) -> io::Result<(u64, String)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; HASH_BUFFER_BYTES];
    let mut length = 0u64;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        length += read as u64;
    }
    Ok((length, format!("{:x}", hasher.finalize())))
}
