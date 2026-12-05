use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::SymbolCode;

pub const SINGLETON_DOCUMENT_ID: &str = "main";
pub const DOCUMENT_ID_BYTES: std::ops::RangeInclusive<usize> = 1..=64;
pub const ACCOUNT_DOCUMENT_BYTES: usize = 32 * 1024 * 1024;
pub const DRAWING_ITEM_BYTES: usize = 64 * 1024;
pub const MAX_DRAWING_ITEMS: usize = 500;
pub const MAX_DRAWING_OPS: usize = 100;
pub const MAX_CHANGES_PAGE: usize = 500;
pub const MAX_ACCOUNT_DOCUMENTS: usize = 5000;
pub const MAX_STRATEGIES: usize = 200;
pub const MAX_SIMILAR_PATTERNS: usize = 200;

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
    AccumulateRules,
    SimilarPatterns,
    Strategies,
}

impl DocumentKind {
    pub const ALL: [DocumentKind; 9] = [DocumentKind::Watchlists, DocumentKind::Screens, DocumentKind::Layouts, DocumentKind::Drawings, DocumentKind::Settings, DocumentKind::HeatmapThemes, DocumentKind::AccumulateRules, DocumentKind::SimilarPatterns, DocumentKind::Strategies];

    pub const fn wire_name(self) -> &'static str {
        match self {
            DocumentKind::Watchlists => "watchlists",
            DocumentKind::Screens => "screens",
            DocumentKind::Layouts => "layouts",
            DocumentKind::Drawings => "drawings",
            DocumentKind::Settings => "settings",
            DocumentKind::HeatmapThemes => "heatmap_themes",
            DocumentKind::AccumulateRules => "accumulate_rules",
            DocumentKind::SimilarPatterns => "similar_patterns",
            DocumentKind::Strategies => "strategies",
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
            DocumentKind::AccumulateRules => 4 * 1024,
            DocumentKind::SimilarPatterns => 64 * 1024,
            DocumentKind::Strategies => 144 * 1024,
        }
    }

    pub const fn max_live_documents(self) -> Option<usize> {
        match self {
            DocumentKind::SimilarPatterns => Some(MAX_SIMILAR_PATTERNS),
            DocumentKind::Strategies => Some(MAX_STRATEGIES),
            _ => None,
        }
    }

    pub fn accepts_id(self, id: &str) -> bool {
        match self {
            DocumentKind::Watchlists | DocumentKind::Screens | DocumentKind::Settings | DocumentKind::HeatmapThemes => id == SINGLETON_DOCUMENT_ID,
            DocumentKind::Layouts | DocumentKind::SimilarPatterns | DocumentKind::Strategies => DOCUMENT_ID_BYTES.contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
            DocumentKind::Drawings => SymbolCode::parse(id).is_ok(),
            DocumentKind::AccumulateRules => crate::accumulate::AccumulateRuleId::parse(id).is_ok(),
        }
    }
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
