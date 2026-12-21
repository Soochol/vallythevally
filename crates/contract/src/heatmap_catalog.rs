use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::SymbolCode;
use crate::documents::DocumentKind;

pub const MAX_CATALOG_NOTE_CHARS: usize = 40;
pub const MAX_CATALOG_REASON_CHARS: usize = 200;
pub const MAX_CATALOG_SOURCE_NAME_CHARS: usize = 40;
pub const MAX_CATALOG_SOURCE_URL_CHARS: usize = 512;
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct CatalogReasonSource {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct CatalogSymbolReason {
    pub theme: String,
    pub symbol: SymbolCode,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<CatalogReasonSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct CatalogThemeChange {
    pub name: String,
    pub added: Vec<SymbolCode>,
    pub removed: Vec<SymbolCode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct HeatmapCatalogChanges {
    #[ts(type = "number")]
    pub since: i64,
    #[ts(type = "number")]
    pub version: i64,
    #[ts(type = "number")]
    pub updated_at_ms: i64,
    pub added_themes: Vec<CatalogTheme>,
    pub removed_themes: Vec<CatalogTheme>,
    pub changed_themes: Vec<CatalogThemeChange>,
    pub reasons: Vec<CatalogSymbolReason>,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasons: Vec<CatalogSymbolReason>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct CatalogConflict {
    pub code: String,
    pub latest: HeatmapCatalog,
}
