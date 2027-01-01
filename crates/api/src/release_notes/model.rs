use serde::{Deserialize, Serialize};

pub(crate) const MAX_ITEMS: usize = 40;
const MAX_TITLE_CHARS: usize = 60;
const MAX_BODY_CHARS: usize = 300;
const MAX_PLACE_CHARS: usize = 40;
const MAX_IMAGE_ID_CHARS: usize = 40;
const MAX_BUILDS_PER_DAY: i64 = 999;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ReleaseItemKind {
    New,
    Changed,
    Fixed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReleaseItem {
    pub(crate) kind: ReleaseItemKind,
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) body: String,
    #[serde(default)]
    pub(crate) place: Option<String>,
    #[serde(default)]
    pub(crate) image_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReleaseNoteWrite {
    #[serde(default)]
    pub(crate) big: bool,
    pub(crate) items: Vec<ReleaseItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseNoteView {
    pub(crate) version: String,
    pub(crate) big: bool,
    pub(crate) items: Vec<ReleaseItem>,
    pub(crate) published_at_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseNotesResponse {
    pub(crate) releases: Vec<ReleaseNoteView>,
    pub(crate) read_through_ms: i64,
    pub(crate) popup_through_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpsReleaseNotesResponse {
    pub(crate) releases: Vec<ReleaseNoteView>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ReleaseMark {
    Read,
    Popup,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReleaseMarkRequest {
    pub(crate) mark: ReleaseMark,
    pub(crate) through_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseImageResponse {
    pub(crate) id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ReleaseVersion {
    pub(crate) text: String,
    pub(crate) order: i64,
}

impl ReleaseVersion {
    pub(crate) fn parse(text: &str) -> Option<ReleaseVersion> {
        let parts: Vec<i64> = text
            .split('.')
            .map(|part| (part.len() <= 4 && !part.starts_with('0') && part.bytes().all(|byte| byte.is_ascii_digit())).then(|| part.parse().ok()).flatten())
            .collect::<Option<_>>()?;
        let (year, month, day, build) = match parts[..] {
            [year, month, day] => (year, month, day, 1),
            [year, month, day, build] if build >= 2 => (year, month, day, build),
            _ => return None,
        };
        if !(2026..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) || build > MAX_BUILDS_PER_DAY {
            return None;
        }
        Some(ReleaseVersion { text: text.to_owned(), order: ((year * 100 + month) * 100 + day) * 1_000 + build })
    }
}

fn is_token(text: &str, max_chars: usize) -> bool {
    (1..=max_chars).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b':' | b'_' | b'-'))
}

pub(crate) fn clean_items(items: Vec<ReleaseItem>) -> Result<Vec<ReleaseItem>, &'static str> {
    if items.len() > MAX_ITEMS {
        return Err("내용은 40개까지입니다");
    }
    items
        .into_iter()
        .map(|item| {
            let title = item.title.trim().to_owned();
            let body = item.body.trim().to_owned();
            if !(1..=MAX_TITLE_CHARS).contains(&title.chars().count()) || title.chars().any(char::is_control) {
                return Err("이름은 1~60자여야 합니다");
            }
            if body.chars().count() > MAX_BODY_CHARS || body.chars().any(char::is_control) {
                return Err("설명은 줄바꿈 없이 300자까지입니다");
            }
            if item.place.as_deref().is_some_and(|place| !is_token(place, MAX_PLACE_CHARS)) {
                return Err("여는 화면 값이 맞지 않습니다");
            }
            if item.image_id.as_deref().is_some_and(|id| !is_token(id, MAX_IMAGE_ID_CHARS)) {
                return Err("그림 값이 맞지 않습니다");
            }
            Ok(ReleaseItem { title, body, ..item })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_dates_and_the_second_build_of_a_day_comes_after_the_first() {
        let order = |text: &str| ReleaseVersion::parse(text).unwrap().order;
        assert!(order("2027.1.2") < order("2027.1.2.2"));
        assert!(order("2027.1.2.10") < order("2027.1.3"));
        assert!(order("2027.9.30") < order("2027.10.1"));
        for wrong in ["", "0.1.0", "2027.1", "2027.01.2", "2027.13.1", "2027.1.2.1", "2027.1.2.3.4", "2027.1.+2", "v2027.1.2"] {
            assert_eq!(ReleaseVersion::parse(wrong), None, "{wrong}");
        }
    }
}
