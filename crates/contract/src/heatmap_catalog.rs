use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::SymbolCode;
use crate::documents::DocumentKind;

pub const MAX_CATALOG_NOTE_CHARS: usize = 40;
pub const MAX_CATALOG_BODY_BYTES: usize = DocumentKind::HeatmapThemes.body_limit();

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct CatalogTheme {
    pub id: String,
    pub name: String,
    pub symbols: Vec<SymbolCode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct HeatmapCatalog {
    #[ts(type = "number")]
    pub version: i64,
    #[ts(type = "number")]
    pub updated_at_ms: i64,
    pub themes: Vec<CatalogTheme>,
}

impl HeatmapCatalog {
    pub fn empty() -> Self {
        Self { version: 0, updated_at_ms: 0, themes: Vec::new() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct HeatmapCatalogPublish {
    #[ts(type = "number")]
    pub base_version: i64,
    pub themes: Vec<CatalogTheme>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct CatalogConflict {
    pub code: String,
    pub latest: HeatmapCatalog,
}
