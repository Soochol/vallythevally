use std::io;
use std::path::{Path, PathBuf};

use domain::KstDate;
use serde::{Deserialize, Serialize};

use super::{MoveDirection, ReasonDetail};

pub const HISTORY_FOLDER: &str = "move-reason-history";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryDay {
    #[serde(with = "yyyymmdd")]
    pub date: KstDate,
    pub moves: Vec<HistoryMove>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryMove {
    pub direction: MoveDirection,
    pub peak_change_pct: f64,
    pub reasons: Vec<HistoryReason>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryReason {
    pub first_at: i64,
    pub held_secs: u32,
    pub detail: ReasonDetail,
}

mod yyyymmdd {
    use domain::KstDate;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(date: &KstDate, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&date.yyyymmdd())
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<KstDate, D::Error> {
        let text = String::deserialize(deserializer)?;
        KstDate::parse_yyyymmdd(&text).ok_or_else(|| serde::de::Error::custom(format!("날짜는 YYYYMMDD여야 합니다: {text}")))
    }
}

#[derive(Deserialize)]
struct Dated {
    #[serde(with = "yyyymmdd")]
    date: KstDate,
}

pub fn history_dir(shared_dir: &Path) -> PathBuf {
    shared_dir.join(HISTORY_FOLDER)
}

pub fn history_path(shared_dir: &Path, code: &str) -> PathBuf {
    history_dir(shared_dir).join(format!("{code}.jsonl"))
}

pub fn read_history(path: &Path, before: KstDate, limit: usize) -> io::Result<Vec<HistoryDay>> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut days = Vec::new();
    for line in text.lines().rev() {
        if days.len() >= limit {
            break;
        }
        if parse_line::<Dated>(line)?.date >= before {
            continue;
        }
        let mut day = parse_line::<HistoryDay>(line)?;
        day.moves.retain_mut(|moved| {
            moved.reasons.retain(|reason| !reason.detail.is_theme_overview());
            !moved.reasons.is_empty()
        });
        if !day.moves.is_empty() {
            days.push(day);
        }
    }
    Ok(days)
}

pub fn replace_day(text: &str, date: KstDate, day: Option<&HistoryDay>) -> io::Result<String> {
    let mut lines = Vec::new();
    for line in text.lines() {
        let dated = parse_line::<Dated>(line)?.date;
        if dated != date {
            lines.push((dated, line.to_owned()));
        }
    }
    if let Some(day) = day {
        let position = lines.partition_point(|(dated, _)| *dated < date);
        lines.insert(position, (date, serde_json::to_string(day).map_err(io::Error::other)?));
    }
    Ok(lines.into_iter().map(|(_, line)| line + "\n").collect())
}

fn parse_line<'a, T: Deserialize<'a>>(line: &'a str) -> io::Result<T> {
    serde_json::from_str(line).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, format!("이력 줄을 읽지 못했습니다: {error}")))
}
