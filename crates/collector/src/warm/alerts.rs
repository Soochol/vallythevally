use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::fs_util::{ArchiveLock, write_atomically};

const ALERTED_FILE_NAME: &str = "alerted.json";
const DATES_PER_KIND: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    OverwriteRefused,
    LocalDay,
    Rejected,
    Unavailable,
    WarmRootUnreachable,
    Setup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct FailureKey {
    pub kind: FailureKind,
    pub date: Option<u32>,
}

impl FailureKind {
    fn label(self) -> &'static str {
        match self {
            FailureKind::OverwriteRefused => "R2 덮어쓰기 거부(올라간 내용과 다름)",
            FailureKind::LocalDay => "날짜 폴더·디스크 문제",
            FailureKind::Rejected => "R2가 요청을 거절",
            FailureKind::Unavailable => "R2에 닿지 않음",
            FailureKind::WarmRootUnreachable => "보관 뿌리에 닿지 않음",
            FailureKind::Setup => "설정·실행 오류",
        }
    }
}

pub(super) fn settle(receipts: &Path, sender: Option<&Path>, failing: &BTreeSet<FailureKey>, resolved: impl Fn(u32) -> bool) -> io::Result<()> {
    update_alerted(receipts, |alerted| {
        alerted.retain(|key| failing.contains(key) || key.date.is_some_and(|date| !resolved(date)));
        let fresh: Vec<FailureKey> = failing.difference(alerted).copied().collect();
        match sender {
            Some(sender) if !fresh.is_empty() => send(sender, &message(&fresh)).map(|()| alerted.extend(fresh)),
            _ => Ok(()),
        }
    })
}

pub(super) fn forget_undated(receipts: &Path) -> io::Result<()> {
    update_alerted(receipts, |alerted| {
        alerted.retain(|key| key.date.is_some());
        Ok(())
    })
}

fn update_alerted(receipts: &Path, change: impl FnOnce(&mut BTreeSet<FailureKey>) -> io::Result<()>) -> io::Result<()> {
    let _lock = ArchiveLock::acquire(receipts)?;
    let path: PathBuf = receipts.join(ALERTED_FILE_NAME);
    let before: BTreeSet<FailureKey> = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => BTreeSet::new(),
        Err(error) => return Err(error),
    };
    let mut alerted = before.clone();
    let outcome = change(&mut alerted);
    if alerted != before {
        write_atomically(&path, &serde_json::to_vec(&alerted).map_err(io::Error::other)?)?;
    }
    outcome
}

fn send(sender: &Path, message: &str) -> io::Result<()> {
    let status = Command::new(sender).arg(message).status()?;
    if status.success() {
        return Ok(());
    }
    Err(io::Error::other(format!("알림 명령이 실패했습니다: {status}")))
}

fn message(fresh: &[FailureKey]) -> String {
    let mut parts = Vec::new();
    for kind in fresh.iter().map(|key| key.kind).collect::<BTreeSet<_>>() {
        let dates: Vec<String> = fresh.iter().filter(|key| key.kind == kind).filter_map(|key| key.date).map(|date| date.to_string()).collect();
        let shown = dates.iter().take(DATES_PER_KIND).cloned().collect::<Vec<_>>().join(", ");
        parts.push(match dates.len() {
            0 => kind.label().to_string(),
            count if count > DATES_PER_KIND => format!("{}: {shown} 외 {}일", kind.label(), count - DATES_PER_KIND),
            _ => format!("{}: {shown}", kind.label()),
        });
    }
    format!("[P2 주의] vally-warm-upload 실패 | {} | 조치: journalctl --user -u vally-warm-upload -n 50, docs/collector-warm.md", parts.join(" / "))
}
