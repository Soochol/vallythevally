use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use axum::body::Bytes;

const VAULT_CONFIG_FILE: &str = "vault-config.json";
const INDEX: &str = "index.html";

#[derive(Debug, Clone)]
pub struct File {
    pub bytes: Bytes,
    pub content_type: &'static str,
}

#[derive(Debug, Default)]
pub struct Snapshot {
    files: HashMap<String, File>,
    vault_config: Option<File>,
}

fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn read_file(path: &Path, name: &str) -> Result<File, String> {
    let bytes = fs::read(path).map_err(|error| format!("{}를 읽지 못했다: {error}", path.display()))?;
    Ok(File { bytes: Bytes::from(bytes), content_type: content_type(name) })
}

fn read_tree(directory: &Path, prefix: &str, files: &mut HashMap<String, File>) -> Result<(), String> {
    let entries = fs::read_dir(directory).map_err(|error| format!("{}를 열지 못했다: {error}", directory.display()))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("{}를 읽지 못했다: {error}", directory.display()))?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        let relative = format!("{prefix}{name}");
        let kind = entry.file_type().map_err(|error| format!("{}를 읽지 못했다: {error}", entry.path().display()))?;
        if kind.is_dir() {
            read_tree(&entry.path(), &format!("{relative}/"), files)?;
        } else if kind.is_file() {
            files.insert(relative.clone(), read_file(&entry.path(), &relative)?);
        }
    }
    Ok(())
}

fn read_vault_config(directory: &Path) -> Result<Option<File>, String> {
    let path: PathBuf = directory.join(VAULT_CONFIG_FILE);
    match path.is_file() {
        true => read_file(&path, VAULT_CONFIG_FILE).map(Some),
        false => Ok(None),
    }
}

impl Snapshot {
    pub fn load(web_dir: &Path, vault_config_dir: &Path) -> Result<Snapshot, String> {
        let mut files = HashMap::new();
        read_tree(web_dir, "", &mut files)?;
        if !files.contains_key(INDEX) {
            return Err(format!("{}에 {INDEX}가 없다. web을 먼저 빌드하세요", web_dir.display()));
        }
        Ok(Snapshot { files, vault_config: read_vault_config(vault_config_dir)? })
    }

    pub fn file(&self, relative: &str) -> Option<&File> {
        self.files.get(relative)
    }

    pub fn page(&self, relative: &str) -> Option<&File> {
        let names_file = relative.starts_with("assets/") || relative.rsplit('/').next().is_some_and(|last| last.contains('.'));
        match names_file {
            true => self.file(relative),
            false => self.file(INDEX),
        }
    }

    pub fn vault_config(&self) -> Option<&File> {
        self.vault_config.as_ref()
    }

    pub fn file_count(&self) -> usize {
        self.files.len()
    }
}
