use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::SymbolCode;

pub const SINGLETON_DOCUMENT_ID: &str = "main";
pub const SCREEN_ACCOUNT_HEADER: &str = "x-vally-account";
pub const DOCUMENT_ID_BYTES: std::ops::RangeInclusive<usize> = 1..=64;
pub const ACCOUNT_DOCUMENT_BYTES: usize = 32 * 1024 * 1024;
pub const DRAWING_ITEM_BYTES: usize = 64 * 1024;
pub const MAX_DRAWING_ITEMS: usize = 500;
pub const MAX_DRAWING_OPS: usize = 100;
pub const MAX_CHANGES_PAGE: usize = 500;
pub const MAX_ACCOUNT_DOCUMENTS: usize = 5000;
pub const MAX_STRATEGIES: usize = 200;
pub const MAX_SIMILAR_PATTERNS: usize = 200;
pub const MAX_CUSTOM_INDICATORS: usize = 100;
pub const JOURNAL_MONTH_BYTES: usize = 256 * 1024;
pub const MAX_JOURNAL_ENTRIES: usize = 500;
pub const MAX_JOURNAL_MEMO_CHARS: usize = 2_000;
pub const MAX_JOURNAL_TAGS: usize = 16;
pub const MAX_JOURNAL_TAG_CHARS: usize = 40;
pub const MAX_JOURNAL_INDICATORS: usize = 24;
pub const MAX_JOURNAL_INDICATOR_CHARS: usize = 64;
pub const MAX_JOURNAL_PERIOD_CHARS: usize = 16;
pub const MAX_JOURNAL_ACCOUNT_REF_BYTES: usize = 128;
pub const MAX_JOURNAL_ORDER_NO_BYTES: usize = 64;

pub const JOURNAL_FORBIDDEN_FIELDS: &[&str] = &[
    "price",
    "entryPrice",
    "entry_price",
    "quantity",
    "amount",
    "accountNo",
    "account_no",
    "accountNumber",
    "account_number",
    "daily",
    "size",
    "volume",
    "market",
    "intraday",
    "flow",
    "book",
    "mfePct",
    "mfe_pct",
    "maePct",
    "mae_pct",
    "slippageTicks",
    "slippage_ticks",
    "ohlcv",
    "bars",
    "candles",
    "quotes",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum DocumentKind {
    Watchlists,
    Screens,
    Layouts,
    Drawings,
    Settings,
    HeatmapThemes,
    SimilarPatterns,
    Strategies,
    Journal,
    CustomIndicators,
}

impl DocumentKind {
    pub const ALL: [DocumentKind; 10] = [DocumentKind::Watchlists, DocumentKind::Screens, DocumentKind::Layouts, DocumentKind::Drawings, DocumentKind::Settings, DocumentKind::HeatmapThemes, DocumentKind::SimilarPatterns, DocumentKind::Strategies, DocumentKind::Journal, DocumentKind::CustomIndicators];

    pub const fn wire_name(self) -> &'static str {
        match self {
            DocumentKind::Watchlists => "watchlists",
            DocumentKind::Screens => "screens",
            DocumentKind::Layouts => "layouts",
            DocumentKind::Drawings => "drawings",
            DocumentKind::Settings => "settings",
            DocumentKind::HeatmapThemes => "heatmap_themes",
            DocumentKind::SimilarPatterns => "similar_patterns",
            DocumentKind::Strategies => "strategies",
            DocumentKind::Journal => "journal",
            DocumentKind::CustomIndicators => "custom_indicators",
        }
    }

    pub fn parse(text: &str) -> Option<DocumentKind> {
        DocumentKind::ALL.into_iter().find(|kind| kind.wire_name() == text)
    }

    pub const fn body_limit(self) -> usize {
        match self {
            DocumentKind::Watchlists => 512 * 1024,
            DocumentKind::Screens => 128 * 1024,
            DocumentKind::Layouts => 640 * 1024,
            DocumentKind::Drawings => 1024 * 1024,
            DocumentKind::Settings => 64 * 1024,
            DocumentKind::HeatmapThemes => 160 * 1024,
            DocumentKind::SimilarPatterns => 64 * 1024,
            DocumentKind::Strategies => 144 * 1024,
            DocumentKind::Journal => JOURNAL_MONTH_BYTES,
            DocumentKind::CustomIndicators => 144 * 1024,
        }
    }

    pub const fn max_live_documents(self) -> Option<usize> {
        match self {
            DocumentKind::SimilarPatterns => Some(MAX_SIMILAR_PATTERNS),
            DocumentKind::Strategies => Some(MAX_STRATEGIES),
            DocumentKind::CustomIndicators => Some(MAX_CUSTOM_INDICATORS),
            _ => None,
        }
    }

    pub fn accepts_id(self, id: &str) -> bool {
        match self {
            DocumentKind::Watchlists | DocumentKind::Screens | DocumentKind::Settings | DocumentKind::HeatmapThemes => id == SINGLETON_DOCUMENT_ID,
            DocumentKind::Layouts | DocumentKind::SimilarPatterns | DocumentKind::Strategies | DocumentKind::CustomIndicators => DOCUMENT_ID_BYTES.contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
            DocumentKind::Drawings => SymbolCode::parse(id).is_ok(),
            DocumentKind::Journal => is_valid_journal_month_id(id),
        }
    }
}

pub fn is_valid_journal_month_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() != 7 || bytes[4] != b'-' || !bytes[0..4].iter().all(u8::is_ascii_digit) || !bytes[5..7].iter().all(u8::is_ascii_digit) {
        return false;
    }
    let Ok(year) = id[0..4].parse::<u16>() else { return false };
    let Ok(month) = id[5..7].parse::<u8>() else { return false };
    (1970..=2999).contains(&year) && (1..=12).contains(&month)
}

fn is_valid_iso_day(day: &str) -> bool {
    let bytes = day.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[0..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return false;
    }
    let Ok(year) = day[0..4].parse::<u16>() else { return false };
    let Ok(month) = day[5..7].parse::<u8>() else { return false };
    let Ok(date) = day[8..10].parse::<u8>() else { return false };
    if !(1970..=2999).contains(&year) || !(1..=12).contains(&month) || date == 0 {
        return false;
    }
    let leap = (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    date <= max_day
}

fn looks_like_raw_account_number(value: &str) -> bool {
    let trimmed = value.trim();
    if (8..=12).contains(&trimmed.len()) && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }
    let parts: Vec<&str> = trimmed.split('-').collect();
    parts.len() == 2 && parts[0].len() == 8 && parts[1].len() == 2 && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
}

fn find_forbidden_field(value: &serde_json::Value) -> Option<&'static str> {
    match value {
        serde_json::Value::Object(map) => {
            for (key, nested) in map {
                if let Some(forbidden) = JOURNAL_FORBIDDEN_FIELDS.iter().copied().find(|f| *f == key.as_str()) {
                    return Some(forbidden);
                }
                if let Some(forbidden) = find_forbidden_field(nested) {
                    return Some(forbidden);
                }
            }
            None
        }
        serde_json::Value::Array(items) => items.iter().find_map(find_forbidden_field),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct JournalChartContext {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub period: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub indicators: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct JournalEntry {
    pub account_ref: String,
    pub day: String,
    pub order_no: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub code: Option<String>,
    #[serde(default)]
    pub memo: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub chart: Option<JournalChartContext>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct JournalMonth {
    #[ts(type = "number")]
    pub revision: i64,
    #[serde(default)]
    pub entries: Vec<JournalEntry>,
}

pub fn check_journal_month(id: &str, body: &serde_json::Value) -> Result<JournalMonth, String> {
    if !is_valid_journal_month_id(id) {
        return Err(format!("일지 문서 id는 YYYY-MM 형식이어야 합니다: {id}"));
    }
    if let Some(forbidden) = find_forbidden_field(body) {
        return Err(format!("일지 문서에 허용되지 않는 칸이 있습니다: {forbidden}"));
    }
    let parsed: JournalMonth = serde_json::from_value(body.clone()).map_err(|_| "일지 문서 형식이 맞지 않습니다".to_owned())?;
    if parsed.revision < 0 {
        return Err("일지 문서 revision은 0 이상이어야 합니다".to_owned());
    }
    if parsed.entries.len() > MAX_JOURNAL_ENTRIES {
        return Err(format!("일지 항목은 월 {MAX_JOURNAL_ENTRIES}건까지 저장할 수 있습니다"));
    }
    let mut keys = std::collections::HashSet::with_capacity(parsed.entries.len());
    for entry in &parsed.entries {
        if entry.account_ref.trim().is_empty()
            || entry.account_ref.len() > MAX_JOURNAL_ACCOUNT_REF_BYTES
            || entry.account_ref.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
        {
            return Err("일지 항목의 accountRef 길이가 맞지 않습니다".to_owned());
        }
        if looks_like_raw_account_number(&entry.account_ref) {
            return Err("일지 문서에는 계좌번호 원문을 넣을 수 없습니다".to_owned());
        }
        if !is_valid_iso_day(&entry.day) || !entry.day.starts_with(id) {
            return Err(format!("일지 항목의 날짜({})가 문서 월({id})과 맞지 않습니다", entry.day));
        }
        if entry.order_no.is_empty() || entry.order_no.len() > MAX_JOURNAL_ORDER_NO_BYTES || entry.order_no.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace()) {
            return Err("일지 항목의 주문 번호 형식이 맞지 않습니다".to_owned());
        }
        if let Some(code) = &entry.code
            && SymbolCode::parse(code).is_err()
        {
            return Err(format!("일지 항목의 종목 코드가 올바르지 않습니다: {code}"));
        }
        if entry.memo.chars().count() > MAX_JOURNAL_MEMO_CHARS {
            return Err(format!("일지 메모는 {MAX_JOURNAL_MEMO_CHARS}자를 넘을 수 없습니다"));
        }
        if entry.tags.len() > MAX_JOURNAL_TAGS {
            return Err(format!("일지 태그는 {MAX_JOURNAL_TAGS}개까지 넣을 수 있습니다"));
        }
        for tag in &entry.tags {
            let trimmed = tag.trim();
            if trimmed.is_empty() || trimmed.chars().count() > MAX_JOURNAL_TAG_CHARS {
                return Err(format!("일지 태그는 1~{MAX_JOURNAL_TAG_CHARS}자여야 합니다"));
            }
        }
        if let Some(chart) = &entry.chart {
            if let Some(period) = &chart.period {
                let trimmed = period.trim();
                if trimmed.is_empty() || trimmed.chars().count() > MAX_JOURNAL_PERIOD_CHARS {
                    return Err(format!("진입 맥락 주기는 1~{MAX_JOURNAL_PERIOD_CHARS}자여야 합니다"));
                }
            }
            if chart.indicators.len() > MAX_JOURNAL_INDICATORS {
                return Err(format!("진입 맥락 지표는 {MAX_JOURNAL_INDICATORS}개까지 넣을 수 있습니다"));
            }
            for ind in &chart.indicators {
                let trimmed = ind.trim();
                if trimmed.is_empty() || trimmed.chars().count() > MAX_JOURNAL_INDICATOR_CHARS {
                    return Err(format!("진입 맥락 지표 이름은 1~{MAX_JOURNAL_INDICATOR_CHARS}자여야 합니다"));
                }
            }
        }
        if !keys.insert((entry.account_ref.as_str(), entry.day.as_str(), entry.order_no.as_str())) {
            return Err(format!("같은 체결 항목이 중복되었습니다: {} {}", entry.day, entry.order_no));
        }
    }
    Ok(parsed)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct StoredDocument {
    pub kind: DocumentKind,
    pub id: String,
    #[ts(type = "number")]
    pub version: i64,
    pub deleted: bool,
    #[ts(type = "unknown")]
    pub body: Option<serde_json::Value>,
    #[ts(type = "number")]
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct DocumentWrite {
    #[ts(type = "number")]
    pub read_version: i64,
    #[ts(type = "unknown")]
    pub body: serde_json::Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct DocumentDelete {
    #[ts(type = "number")]
    pub read_version: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "op", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub enum DrawingOp {
    Put {
        item_id: String,
        #[ts(type = "unknown")]
        item: serde_json::Value,
    },
    Remove {
        item_id: String,
    },
}

impl DrawingOp {
    pub fn item_id(&self) -> &str {
        match self {
            DrawingOp::Put { item_id, .. } | DrawingOp::Remove { item_id } => item_id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct DrawingPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub base_version: Option<i64>,
    pub ops: Vec<DrawingOp>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct DocumentConflict {
    pub code: String,
    pub latest: Option<StoredDocument>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct DocumentChange {
    #[ts(type = "number")]
    pub seq: i64,
    pub kind: DocumentKind,
    pub id: String,
    #[ts(type = "number")]
    pub version: i64,
    pub deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct DocumentChanges {
    pub changes: Vec<DocumentChange>,
    #[ts(type = "number")]
    pub cursor: i64,
    pub more: bool,
    #[ts(type = "number")]
    pub head: i64,
    pub resync: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn journal_month_id_accepts_only_valid_yyyy_mm() {
        assert!(DocumentKind::Journal.accepts_id("2026-01"));
        assert!(DocumentKind::Journal.accepts_id("2026-12"));
        for bad in ["2026-00", "2026-13", "2026-1", "202611", "main", "1969-12", "abcd-01", "2026-11-01", "2026-+1", "+202-01"] {
            assert!(!DocumentKind::Journal.accepts_id(bad), "{bad}");
        }
        assert_eq!(DocumentKind::parse("journal"), Some(DocumentKind::Journal));
        assert_eq!(DocumentKind::Journal.body_limit(), JOURNAL_MONTH_BYTES);
    }

    #[test]
    fn check_journal_month_accepts_valid_body_and_refuses_forbidden_or_oversized_fields() {
        let valid = json!({
            "revision": 1,
            "entries": [{
                "accountRef": "acc_opaque_9a8b7c",
                "day": "2026-11-09",
                "orderNo": "0001234",
                "code": "005930",
                "memo": "돌파 진입 후 분할 청산",
                "tags": ["돌파", "오전장"],
                "chart": { "period": "5m", "indicators": ["vwap", "ema20"] }
            }]
        });
        assert!(check_journal_month("2026-11", &valid).is_ok());

        assert!(check_journal_month("2026-13", &valid).is_err());

        for forbidden in ["price", "quantity", "amount", "daily", "intraday", "flow", "book", "mfePct", "accountNo"] {
            let mut bad = valid.clone();
            bad["entries"][0][forbidden] = json!(100);
            let err = check_journal_month("2026-11", &bad).unwrap_err();
            assert!(err.contains(forbidden), "{forbidden}: {err}");
        }

        let mut raw_acc = valid.clone();
        raw_acc["entries"][0]["accountRef"] = json!("12345678-01");
        assert!(check_journal_month("2026-11", &raw_acc).is_err());

        for bad_ref in ["   ", "\t", "acc ref", "acc\n1"] {
            let mut blank_acc = valid.clone();
            blank_acc["entries"][0]["accountRef"] = json!(bad_ref);
            assert!(check_journal_month("2026-11", &blank_acc).is_err(), "{bad_ref:?}");
        }

        for bad_day in ["2026-11-+5", "2026-+1-05", "+202-11-05"] {
            let mut plus_day = valid.clone();
            plus_day["entries"][0]["day"] = json!(bad_day);
            assert!(check_journal_month("2026-11", &plus_day).is_err(), "{bad_day}");
        }

        let mut wrong_month = valid.clone();
        wrong_month["entries"][0]["day"] = json!("2026-12-01");
        assert!(check_journal_month("2026-11", &wrong_month).is_err());

        let mut long_memo = valid.clone();
        long_memo["entries"][0]["memo"] = json!("가".repeat(MAX_JOURNAL_MEMO_CHARS + 1));
        assert!(check_journal_month("2026-11", &long_memo).is_err());

        let mut dup = valid.clone();
        let first = dup["entries"][0].clone();
        dup["entries"].as_array_mut().unwrap().push(first);
        assert!(check_journal_month("2026-11", &dup).is_err());

        let too_many_entries: Vec<_> = (0..=MAX_JOURNAL_ENTRIES)
            .map(|i| json!({ "accountRef": "acc_opaque", "day": "2026-11-09", "orderNo": format!("ord-{i}"), "memo": "", "tags": [] }))
            .collect();
        assert!(check_journal_month("2026-11", &json!({ "revision": 1, "entries": too_many_entries })).is_err());
    }
}
