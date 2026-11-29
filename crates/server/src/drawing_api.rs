use std::ops::RangeInclusive;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{Period, Revision, SymbolCode, UnixSeconds, WindowId};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum DrawingTool {
    Trendline,
    Ray,
    Extline,
    Hline,
    Hray,
    Vline,
    Channel,
    Fib,
    Fibext,
    Rect,
    Ellipse,
    Arrow,
    Path,
    Brush,
    Text,
    Callout,
    Pricelabel,
    Pricerange,
    Daterange,
    Long,
    Short,
    Crossline,
    Regression,
    Pitchfork,
    Fibfan,
    Fibtime,
    Gannfan,
    Gannbox,
    Triangle,
    Datepricerange,
    Avwap,
    Volprofile,
    Elliott,
    Elliottabc,
    Xabcd,
    Headshoulders,
    Highlighter,
    Anchoredtext,
    Curve,
    Disjointchannel,
    Pricenote,
    Arrowup,
    Arrowdown,
    Barspattern,
}

impl DrawingTool {
    pub const fn point_count(self) -> RangeInclusive<usize> {
        use DrawingTool::*;
        match self {
            Hline | Hray | Vline | Text | Pricelabel | Crossline | Avwap | Anchoredtext | Arrowup | Arrowdown => 1..=1,
            Trendline | Ray | Extline | Arrow | Fib | Rect | Ellipse | Callout | Pricerange | Daterange
            | Regression | Fibfan | Fibtime | Gannfan | Gannbox | Datepricerange | Volprofile | Pricenote => 2..=2,
            Channel | Fibext | Long | Short | Pitchfork | Triangle | Curve | Disjointchannel | Barspattern => 3..=3,
            Elliottabc => 4..=4,
            Xabcd => 5..=5,
            Elliott => 6..=6,
            Headshoulders => 7..=7,
            Path => 2..=100,
            Brush | Highlighter => 2..=1000,
        }
    }

    pub const fn price_only(self) -> bool {
        use DrawingTool::*;
        matches!(self, Long | Short | Avwap | Volprofile | Regression | Barspattern)
    }
}

pub const PANEL_NAME_BYTES: RangeInclusive<usize> = 1..=32;
pub const PANEL_INDICATOR_ID_BYTES: RangeInclusive<usize> = 1..=64;

fn is_panel_name(text: &str) -> bool {
    PANEL_NAME_BYTES.contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(type = "string")]
pub struct IndicatorKindName(String);

impl IndicatorKindName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for IndicatorKindName {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        if is_panel_name(&text) {
            Ok(IndicatorKindName(text))
        } else {
            Err(format!("지표 종류 이름은 {}~{}바이트의 A-Z a-z 0-9 _여야 합니다: {text:?}", PANEL_NAME_BYTES.start(), PANEL_NAME_BYTES.end()))
        }
    }
}

impl From<IndicatorKindName> for String {
    fn from(name: IndicatorKindName) -> String {
        name.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(type = "string")]
pub struct ScaleDomainName(String);

impl ScaleDomainName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for ScaleDomainName {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        if is_panel_name(&text) {
            Ok(ScaleDomainName(text))
        } else {
            Err(format!("축 도메인 이름은 {}~{}바이트의 A-Z a-z 0-9 _여야 합니다: {text:?}", PANEL_NAME_BYTES.start(), PANEL_NAME_BYTES.end()))
        }
    }
}

impl From<ScaleDomainName> for String {
    fn from(name: ScaleDomainName) -> String {
        name.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DrawingPanel {
    #[ts(type = "string")]
    pub indicator: IndicatorKindName,
    #[ts(type = "string")]
    pub scale: ScaleDomainName,
    #[serde(default)]
    pub indicator_id: Option<String>,
}

/// 봉 순서가 아니라 시각과 붙은 축의 값(가격 패널은 가격). `t`는 봉 시작과 맞을 필요가 없다.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DrawingPoint {
    pub t: UnixSeconds,
    pub price: f64,
}

/// 드로잉이 보이는 곳. 어느 범위든 드로잉은 종목에 붙는다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "lowercase")]
#[ts(export)]
pub enum DrawingScope {
    Symbol,
    Layout {
        #[serde(rename = "layoutId")]
        layout_id: String,
    },
    Cell {
        #[serde(rename = "layoutId")]
        layout_id: String,
        #[serde(rename = "windowId")]
        window_id: WindowId,
    },
}

/// `GET /api/drawings?symbol=` 원소, `PUT /api/drawings/:id`의 응답.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Drawing {
    pub id: String,
    pub symbol: SymbolCode,
    pub tool: DrawingTool,
    pub points: Vec<DrawingPoint>,
    pub text: Option<String>,
    /// 도구가 모양을 정한다. 서버는 모르는 키까지 그대로 저장한다.
    #[ts(type = "unknown")]
    pub style: serde_json::Value,
    pub locked: bool,
    pub hidden: bool,
    /// null이면 모든 봉 주기에 보인다. 빈 배열은 받지 않는다.
    pub periods: Option<Vec<Period>>,
    /// 큰 것이 위다.
    pub z: f64,
    /// 그룹 이름. 같은 종목에서 이름이 같으면 한 그룹이다.
    pub group: Option<String>,
    pub scope: DrawingScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub panel: Option<DrawingPanel>,
    pub revision: Revision,
    pub updated_at: UnixSeconds,
}

/// `PUT /api/drawings/:id` 본문(없으면 만들고 있으면 바꾼다). 본문 전체가 64KB 이하.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DrawingInput {
    pub id: String,
    pub symbol: SymbolCode,
    pub tool: DrawingTool,
    pub points: Vec<DrawingPoint>,
    pub text: Option<String>,
    #[ts(type = "unknown")]
    pub style: serde_json::Value,
    pub locked: bool,
    pub hidden: bool,
    pub periods: Option<Vec<Period>>,
    pub z: f64,
    pub group: Option<String>,
    pub scope: DrawingScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub panel: Option<DrawingPanel>,
    pub revision: Revision,
}

impl DrawingInput {
    pub fn saved_at(self, updated_at: UnixSeconds) -> Drawing {
        let DrawingInput { id, symbol, tool, points, text, style, locked, hidden: _, periods, z, group, scope, panel, revision } = self;
        Drawing { id, symbol, tool, points, text, style, locked, hidden: false, periods, z, group, scope, panel, revision, updated_at }
    }
}
