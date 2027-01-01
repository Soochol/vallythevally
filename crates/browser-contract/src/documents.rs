use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{KstDate, Period, Revision, SymbolCode, UnixSeconds, Venue};
use crate::screener::ExcludeKind;
pub use crate::memo::*;
use crate::news::NewsScope;
use crate::rankings::Ranking;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchGroup {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub opacity: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub effect: Option<MemoEffect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub icon_tint: Option<bool>,
    pub symbols: Vec<SymbolCode>,
}

/// 관심종목 목록 하나. `symbols`는 전체 종목이고 중복이 없다. `groups`는 겹칠 수 있는 부분집합을 묶는다(ADR 0018).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Watchlist {
    pub id: String,
    pub name: String,
    pub symbols: Vec<SymbolCode>,
    #[serde(default)]
    pub groups: Vec<WatchGroup>,
}

pub const WATCHLISTS_CELL_LIST_VERSION: u8 = 3;

pub fn is_legacy_watchlist_merge(stored_lists: usize, incoming_lists: usize, incoming_version: Option<u8>) -> bool {
    stored_lists > 1 && incoming_lists == 1 && incoming_version.unwrap_or(0) < WATCHLISTS_CELL_LIST_VERSION
}

/// `GET /api/watchlists` 응답이자 `PUT /api/watchlists` 본문. `lists`는 표시 순서대로이고 1~20개다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Watchlists {
    pub lists: Vec<Watchlist>,
    pub revision: Revision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HeatmapTheme {
    pub id: String,
    pub name: String,
    pub symbols: Vec<SymbolCode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HeatmapThemes {
    pub themes: Vec<HeatmapTheme>,
    pub revision: Revision,
}

/// 칸 동기화. 저장된 값에 키가 빠져 있으면 true로 읽는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LayoutSync {
    #[serde(default = "yes")]
    pub crosshair: bool,
    #[serde(default = "yes")]
    pub scroll: bool,
    #[serde(default)]
    pub crosshair_scope: CrosshairScope,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum CrosshairScope {
    #[default]
    All,
    Symbol,
    Link,
}

const fn yes() -> bool {
    true
}

pub const WINDOW_ID_BYTES: std::ops::RangeInclusive<usize> = 1..=64;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(export, type = "string")]
pub struct WindowId(String);

impl WindowId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for WindowId {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        let valid = WINDOW_ID_BYTES.contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if valid {
            Ok(WindowId(text))
        } else {
            Err(format!("창 id는 {}~{}바이트의 A-Z a-z 0-9 _ -여야 합니다: {text:?}", WINDOW_ID_BYTES.start(), WINDOW_ID_BYTES.end()))
        }
    }
}

impl From<WindowId> for String {
    fn from(id: WindowId) -> String {
        id.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum LinkColor {
    A,
    B,
    C,
    D,
    E,
    F,
    G,
    H,
    I,
    J,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "LayoutFeedFields", into = "LayoutFeedFields")]
pub struct ChartFeed(pub domain::Feed);

#[derive(Serialize, Deserialize, TS)]
struct LayoutFeedFields {
    symbol: SymbolCode,
    venue: Option<Venue>,
}

pub fn parse_layout_feed(symbol: &str, venue: Option<Venue>) -> Result<ChartFeed, String> {
    match (domain::Symbol::parse(symbol).map_err(|e| e.to_string())?, venue) {
        (domain::Symbol::Stock(code), Some(venue)) => Ok(ChartFeed(domain::Feed::Stock(code, venue.into()))),
        (domain::Symbol::Index(code), None) => Ok(ChartFeed(domain::Feed::Index(code))),
        (domain::Symbol::Stock(_), None) => Err(format!("주식 차트 창에는 거래소가 있어야 합니다: {symbol}")),
        (domain::Symbol::Index(_), Some(_)) => Err(format!("지수에는 거래소가 없습니다: {symbol}")),
    }
}

impl TryFrom<LayoutFeedFields> for ChartFeed {
    type Error = String;

    fn try_from(fields: LayoutFeedFields) -> Result<Self, Self::Error> {
        parse_layout_feed(&fields.symbol.0, fields.venue)
    }
}

impl From<ChartFeed> for LayoutFeedFields {
    fn from(feed: ChartFeed) -> Self {
        Self { symbol: SymbolCode(feed.0.symbol().as_wire()), venue: feed.0.venue().map(Into::into) }
    }
}

impl TS for ChartFeed {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;

    fn decl() -> String {
        LayoutFeedFields::decl()
    }

    fn decl_concrete() -> String {
        LayoutFeedFields::decl_concrete()
    }

    fn name() -> String {
        LayoutFeedFields::name()
    }

    fn inline() -> String {
        LayoutFeedFields::inline()
    }

    fn inline_flattened() -> String {
        LayoutFeedFields::inline_flattened()
    }

    fn visit_dependencies(visitor: &mut impl ts_rs::TypeVisitor) {
        LayoutFeedFields::visit_dependencies(visitor);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum BrokerView {
    Board,
    List,
    Table,
    Transfer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum BrokerCards {
    Bars,
    Both,
    Numbers,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum TradesFigure {
    Strength,
    Cumulative,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum ProgramNetUnit {
    Qty,
    Amount,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum WatchArrange {
    #[default]
    Flow,
    Board,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, TS)]
#[ts(export, type = r#"1 | 2 | 3 | 4 | "auto""#)]
pub enum WatchColumnCount {
    #[default]
    One,
    Two,
    Three,
    Four,
    Auto,
}

impl Serialize for WatchColumnCount {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::One => serializer.serialize_u8(1),
            Self::Two => serializer.serialize_u8(2),
            Self::Three => serializer.serialize_u8(3),
            Self::Four => serializer.serialize_u8(4),
            Self::Auto => serializer.serialize_str("auto"),
        }
    }
}

impl<'de> Deserialize<'de> for WatchColumnCount {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct WatchColumnCountVisitor;

        impl serde::de::Visitor<'_> for WatchColumnCountVisitor {
            type Value = WatchColumnCount;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("1, 2, 3, 4, or \"auto\"")
            }

            fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<Self::Value, E> {
                match v {
                    1 => Ok(WatchColumnCount::One),
                    2 => Ok(WatchColumnCount::Two),
                    3 => Ok(WatchColumnCount::Three),
                    4 => Ok(WatchColumnCount::Four),
                    _ => Err(E::invalid_value(serde::de::Unexpected::Unsigned(v), &self)),
                }
            }

            fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<Self::Value, E> {
                match v {
                    1 => Ok(WatchColumnCount::One),
                    2 => Ok(WatchColumnCount::Two),
                    3 => Ok(WatchColumnCount::Three),
                    4 => Ok(WatchColumnCount::Four),
                    _ => Err(E::invalid_value(serde::de::Unexpected::Signed(v), &self)),
                }
            }

            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                match v {
                    "auto" => Ok(WatchColumnCount::Auto),
                    _ => Err(E::invalid_value(serde::de::Unexpected::Str(v), &self)),
                }
            }
        }

        deserializer.deserialize_any(WatchColumnCountVisitor)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchView {
    pub arrange: WatchArrange,
    pub columns: WatchColumnCount,
}

impl WatchView {
    pub const DEFAULT: Self = Self { arrange: WatchArrange::Flow, columns: WatchColumnCount::One };

    pub const fn is_default(self) -> bool {
        matches!(self, Self { arrange: WatchArrange::Flow, columns: WatchColumnCount::One })
    }

    pub const fn normalized(self) -> Option<Self> {
        if self.is_default() { None } else { Some(self) }
    }
}

fn is_default_watch_view(view: &Option<WatchView>) -> bool {
    view.is_none_or(WatchView::is_default)
}

fn deserialize_watch_view<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<WatchView>, D::Error> {
    Ok(Option::<WatchView>::deserialize(deserializer)?.and_then(WatchView::normalized))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchGrid {
    pub cols: u8,
    pub rows: u8,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<Vec<String>>>", optional)]
    pub cells: Vec<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hidden: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub slots: Option<Vec<Option<String>>>,
}

impl WatchGrid {
    pub fn normalized(mut self) -> Option<Self> {
        while self.cells.last().is_some_and(Vec::is_empty) {
            self.cells.pop();
        }
        self.hidden = self.hidden.filter(|groups| !groups.is_empty());
        if let Some(slots) = &mut self.slots {
            while slots.last().is_some_and(Option::is_none) {
                slots.pop();
            }
        }
        if self.cols == 1 && self.rows == 1 && self.cells.is_empty() && self.hidden.is_none() && self.slots.is_none() { None } else { Some(self) }
    }
}

fn deserialize_watch_grid<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<WatchGrid>, D::Error> {
    Ok(Option::<WatchGrid>::deserialize(deserializer)?.and_then(WatchGrid::normalized))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum SimilarVolumeFilter {
    #[default]
    Off,
    Similar,
    Spike,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum SimilarSlopeFilter {
    #[default]
    Off,
    Same,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum SimilarDirectionFilter {
    #[default]
    All,
    Most,
    Any,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum SimilarPeriodFilter {
    #[serde(rename = "1y", alias = "6m")]
    OneYear,
    #[serde(rename = "2y")]
    TwoYears,
    #[serde(rename = "3y")]
    ThreeYears,
    #[default]
    #[serde(rename = "5y", alias = "all")]
    FiveYears,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum SimilarScopeFilter {
    #[default]
    #[serde(rename = "all")]
    All,
    #[serde(rename = "market")]
    Market,
    #[serde(rename = "self")]
    SelfOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SimilarLastRef {
    pub code: SymbolCode,
    pub start: KstDate,
    pub end: KstDate,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SimilarWindowFilters {
    pub align: bool,
    pub pos: bool,
    pub dtw: bool,
    pub vol: SimilarVolumeFilter,
    pub slope: SimilarSlopeFilter,
    pub slope60: bool,
    pub bar_position: bool,
    pub dir: SimilarDirectionFilter,
    pub period: SimilarPeriodFilter,
    pub scope: SimilarScopeFilter,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub same_dates: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub exclude: Option<Vec<ExcludeKind>>,
}

impl Default for SimilarWindowFilters {
    fn default() -> Self {
        Self {
            align: true,
            pos: false,
            dtw: false,
            vol: SimilarVolumeFilter::Off,
            slope: SimilarSlopeFilter::Off,
            slope60: false,
            bar_position: false,
            dir: SimilarDirectionFilter::All,
            period: SimilarPeriodFilter::FiveYears,
            scope: SimilarScopeFilter::All,
            same_dates: false,
            exclude: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IndexSeries {
    Kospi,
    Kospi200,
    Kosdaq,
    Kospi200Futures,
}

impl IndexSeries {
    pub const fn default_color(self) -> &'static str {
        match self {
            Self::Kospi => "ind-1",
            Self::Kospi200 => "ind-2",
            Self::Kosdaq => "ind-3",
            Self::Kospi200Futures => "ind-4",
        }
    }

    pub const fn default_width(self) -> u8 {
        2
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IndexSpan {
    #[default]
    Regular,
    Extended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IndexScale {
    #[default]
    Symmetric,
    Tight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IndexArrangement {
    #[default]
    Overlay,
    Grid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IndexRange {
    #[default]
    Today,
    FiveDays,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexSeriesStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub width: Option<u8>,
}

impl IndexSeriesStyle {
    pub fn normalized(self, series: IndexSeries) -> Option<Self> {
        let color = self.color.filter(|c| c != series.default_color());
        let width = self.width.filter(|w| *w != series.default_width());
        if color.is_none() && width.is_none() {
            None
        } else {
            Some(Self { color, width })
        }
    }
}

pub fn is_valid_palette_color(color: &str) -> bool {
    let Some(rest) = color.strip_prefix("pal-") else {
        return false;
    };
    let Some((hue, tail)) = rest.split_once('-') else {
        return false;
    };
    match hue {
        "gray" => matches!(tail, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10"),
        "red" | "orange" | "yellow" | "lime" | "green" | "teal" | "sky" | "blue" | "purple" | "pink" => {
            matches!(tail, "strong" | "base" | "soft")
        }
        _ => false,
    }
}

pub fn is_valid_index_series_color(color: &str) -> bool {
    if let Some(rest) = color.strip_prefix("ind-") {
        return matches!(
            rest,
            "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10" | "11" | "12"
                | "13" | "14" | "15" | "16" | "17" | "18" | "19" | "20" | "21" | "22" | "23" | "24"
        );
    }
    crate::chart_day_levels::is_valid_day_level_color(color)
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexIntradayView {
    #[serde(default, skip_serializing_if = "is_default_index_span")]
    #[ts(optional)]
    pub span: Option<IndexSpan>,
    #[serde(default, skip_serializing_if = "is_default_index_scale")]
    #[ts(optional)]
    pub scale: Option<IndexScale>,
    #[serde(default, skip_serializing_if = "is_default_index_arrangement")]
    #[ts(optional)]
    pub arrangement: Option<IndexArrangement>,
    #[serde(default, skip_serializing_if = "is_default_index_range")]
    #[ts(optional)]
    pub range: Option<IndexRange>,
    #[serde(default, skip_serializing_if = "is_default_index_stock")]
    #[ts(optional)]
    pub stock: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_index_styles", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub styles: Option<std::collections::BTreeMap<IndexSeries, IndexSeriesStyle>>,
}

impl IndexIntradayView {
    pub fn is_default(&self) -> bool {
        self.clone().normalized().is_none()
    }

    pub fn normalized(self) -> Option<Self> {
        let span = self.span.filter(|s| *s != IndexSpan::Regular);
        let scale = self.scale.filter(|s| *s != IndexScale::Symmetric);
        let arrangement = self.arrangement.filter(|a| *a != IndexArrangement::Overlay);
        let range = self.range.filter(|r| *r != IndexRange::Today);
        let stock = self.stock.filter(|on| *on);
        let styles = self.styles.and_then(|map| {
            let cleaned: std::collections::BTreeMap<IndexSeries, IndexSeriesStyle> = map
                .into_iter()
                .filter_map(|(series, style)| style.normalized(series).map(|s| (series, s)))
                .collect();
            if cleaned.is_empty() { None } else { Some(cleaned) }
        });
        if span.is_none() && scale.is_none() && arrangement.is_none() && range.is_none() && stock.is_none() && styles.is_none() {
            None
        } else {
            Some(Self { span, scale, arrangement, range, stock, styles })
        }
    }
}

fn is_default_index_span(span: &Option<IndexSpan>) -> bool {
    matches!(span, None | Some(IndexSpan::Regular))
}

fn is_default_index_scale(scale: &Option<IndexScale>) -> bool {
    matches!(scale, None | Some(IndexScale::Symmetric))
}

fn is_default_index_arrangement(arrangement: &Option<IndexArrangement>) -> bool {
    matches!(arrangement, None | Some(IndexArrangement::Overlay))
}

fn is_default_index_range(range: &Option<IndexRange>) -> bool {
    matches!(range, None | Some(IndexRange::Today))
}

fn is_default_index_stock(stock: &Option<bool>) -> bool {
    !matches!(stock, Some(true))
}

pub fn is_default_index_intraday_view(view: &Option<IndexIntradayView>) -> bool {
    view.as_ref().is_none_or(IndexIntradayView::is_default)
}

pub fn dedup_index_series(items: &[IndexSeries]) -> Vec<IndexSeries> {
    let mut seen = std::collections::HashSet::new();
    items.iter().copied().filter(|item| seen.insert(*item)).collect()
}

pub fn deserialize_index_series<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<Vec<IndexSeries>>, D::Error> {
    let raw = Option::<Vec<String>>::deserialize(deserializer)?;
    Ok(raw.map(|items| {
        let mut seen = std::collections::HashSet::new();
        items
            .into_iter()
            .filter_map(|name| serde_json::from_value::<IndexSeries>(serde_json::Value::String(name)).ok())
            .filter(|item| seen.insert(*item))
            .collect()
    }))
}

fn deserialize_index_styles<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<std::collections::BTreeMap<IndexSeries, IndexSeriesStyle>>, D::Error> {
    let raw = Option::<std::collections::BTreeMap<String, IndexSeriesStyle>>::deserialize(deserializer)?;
    Ok(raw.and_then(|map| {
        let cleaned: std::collections::BTreeMap<IndexSeries, IndexSeriesStyle> = map
            .into_iter()
            .filter_map(|(name, style)| {
                let series = serde_json::from_value::<IndexSeries>(serde_json::Value::String(name)).ok()?;
                style.normalized(series).map(|s| (series, s))
            })
            .collect();
        if cleaned.is_empty() { None } else { Some(cleaned) }
    }))
}

pub fn deserialize_index_intraday_view<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<IndexIntradayView>, D::Error> {
    Ok(Option::<IndexIntradayView>::deserialize(deserializer)?.and_then(IndexIntradayView::normalized))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum InvestorViewUnit {
    #[default]
    Eok,
    Million,
    Shares,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum InvestorParty {
    #[default]
    All,
    Individual,
    Foreign,
    Institution,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum InvestorPeriod {
    D5,
    #[default]
    D20,
    D60,
    Y1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorView {
    pub unit: InvestorViewUnit,
    pub period: InvestorPeriod,
    #[serde(default)]
    pub party: InvestorParty,
    #[serde(default)]
    pub graph: bool,
}

impl InvestorView {
    pub const DEFAULT: Self = Self {
        unit: InvestorViewUnit::Eok,
        period: InvestorPeriod::D20,
        party: InvestorParty::All,
        graph: false,
    };

    pub const fn is_default(self) -> bool {
        matches!(
            self,
            Self {
                unit: InvestorViewUnit::Eok,
                period: InvestorPeriod::D20,
                party: InvestorParty::All,
                graph: false,
            }
        )
    }

    pub const fn normalized(self) -> Option<Self> {
        if self.is_default() { None } else { Some(self) }
    }
}

fn is_default_investor_view(view: &Option<InvestorView>) -> bool {
    view.is_none_or(InvestorView::is_default)
}

fn deserialize_investor_view<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<InvestorView>, D::Error> {
    Ok(Option::<InvestorView>::deserialize(deserializer)?.and_then(InvestorView::normalized))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum TapeMatrixCols {
    #[default]
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "2")]
    Two,
    #[serde(rename = "3")]
    Three,
    #[serde(rename = "4")]
    Four,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum TapeMatrixDepth {
    #[default]
    #[serde(rename = "fit")]
    Fit,
    #[serde(rename = "5")]
    Five,
    #[serde(rename = "10")]
    Ten,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct TapeMatrixShow {
    pub rate: bool,
    pub bars: bool,
    pub totals: bool,
    pub vi: bool,
    pub skip: bool,
    pub divider: bool,
}

impl TapeMatrixShow {
    pub const DEFAULT: Self = Self { rate: true, bars: true, totals: true, vi: true, skip: false, divider: true };

    pub fn is_default(self) -> bool {
        self == Self::DEFAULT
    }

    pub fn normalized(self) -> Option<Self> {
        if self.is_default() { None } else { Some(self) }
    }
}

impl Default for TapeMatrixShow {
    fn default() -> Self {
        Self::DEFAULT
    }
}

fn is_default_tape_matrix_show(show: &Option<TapeMatrixShow>) -> bool {
    show.is_none_or(TapeMatrixShow::is_default)
}

fn deserialize_tape_matrix_show<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<TapeMatrixShow>, D::Error> {
    Ok(Option::<TapeMatrixShow>::deserialize(deserializer)?.and_then(TapeMatrixShow::normalized))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TapeMatrixCell {
    pub symbol: SymbolCode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub venue: Option<Venue>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TapeMatrixGrid {
    pub cols: u8,
    pub rows: u8,
    pub cells: Vec<Option<TapeMatrixCell>>,
}

impl TapeMatrixGrid {
    pub fn normalized(mut self) -> Self {
        while matches!(self.cells.last(), Some(None)) {
            self.cells.pop();
        }
        self
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TapeMatrixSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub grid: Option<TapeMatrixGrid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub symbols: Option<Vec<SymbolCode>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cols: Option<TapeMatrixCols>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub depth: Option<TapeMatrixDepth>,
    #[serde(default, deserialize_with = "deserialize_tape_matrix_show", skip_serializing_if = "is_default_tape_matrix_show")]
    #[ts(optional)]
    pub show: Option<TapeMatrixShow>,
}

impl TapeMatrixSettings {
    pub fn normalized(self) -> Self {
        Self {
            grid: self.grid.map(TapeMatrixGrid::normalized),
            symbols: self.symbols,
            cols: self.cols.filter(|c| *c != TapeMatrixCols::default()),
            depth: self.depth.filter(|d| *d != TapeMatrixDepth::default()),
            show: self.show.and_then(TapeMatrixShow::normalized),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.grid.is_none() && self.symbols.is_none() && self.cols.is_none() && self.depth.is_none() && self.show.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "lowercase")]
#[ts(export)]
pub enum WindowContent {
    Chart {
        #[serde(flatten)]
        feed: ChartFeed,
        period: Period,
        #[serde(rename = "chartSettings")]
        #[ts(type = "unknown")]
        chart_settings: serde_json::Value,
    },
    Watchlist {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        list: Option<String>,
        #[serde(default, deserialize_with = "deserialize_watch_view", skip_serializing_if = "is_default_watch_view")]
        #[ts(optional)]
        view: Option<WatchView>,
        #[serde(default, deserialize_with = "deserialize_watch_grid", skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        grid: Option<WatchGrid>,
    },
    Screener {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        screen: Option<String>,
    },
    Trades {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        symbol: Option<SymbolCode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, inline)]
        figure: Option<TradesFigure>,
    },
    Book {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        symbol: Option<SymbolCode>,
    },
    Program {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        symbol: Option<SymbolCode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, inline)]
        unit: Option<ProgramNetUnit>,
    },
    Brokers {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        symbol: Option<SymbolCode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, inline)]
        view: Option<BrokerView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, inline)]
        cards: Option<BrokerCards>,
    },
    Order {
        #[serde(default = "default_order_venue")]
        venue: Venue,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        symbol: Option<SymbolCode>,
    },
    Ranking {
        ranking: Ranking,
    },
    PreMarket {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        symbol: Option<SymbolCode>,
    },
    Themes,
    #[serde(rename = "tape_matrix")]
    TapeMatrix(TapeMatrixSettings),
    Whale,
    Similar {
        #[serde(default, rename = "lastRef", skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        last_ref: Option<SimilarLastRef>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        filters: Option<SimilarWindowFilters>,
    },
    #[serde(rename = "index_intraday")]
    IndexIntraday {
        #[serde(default, deserialize_with = "deserialize_index_series", skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        series: Option<Vec<IndexSeries>>,
        #[serde(default, deserialize_with = "deserialize_index_intraday_view", skip_serializing_if = "is_default_index_intraday_view")]
        #[ts(optional)]
        view: Option<IndexIntradayView>,
    },
    Investors {
        #[serde(default, deserialize_with = "deserialize_investor_view", skip_serializing_if = "is_default_investor_view")]
        #[ts(optional)]
        view: Option<InvestorView>,
    },
    News {
        #[serde(default, skip_serializing_if = "is_default_news_scope")]
        #[ts(optional)]
        scope: Option<NewsScope>,
        #[serde(default, skip_serializing_if = "is_graph_off")]
        #[ts(optional)]
        graph: Option<bool>,
    },
    #[serde(rename = "normal_order")]
    NormalOrder,
}

fn is_graph_off(graph: &Option<bool>) -> bool {
    *graph != Some(true)
}

fn is_default_news_scope(scope: &Option<NewsScope>) -> bool {
    matches!(scope, None | Some(NewsScope::Symbol))
}

fn default_order_venue() -> Venue {
    Venue::Krx
}

impl WindowContent {
    pub const fn is_chart(&self) -> bool {
        matches!(self, WindowContent::Chart { .. })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LayoutWindow {
    pub id: WindowId,
    pub link: Option<LinkColor>,
    #[serde(flatten)]
    pub content: WindowContent,
}

/// `GET /api/layouts` → `LayoutSummary[]`(표시 순서).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LayoutSummary {
    pub id: String,
    pub name: String,
    pub updated_at: UnixSeconds,
}

/// `GET /api/layouts/:id` → `Layout`. `PUT /api/layouts/:id`의 응답.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Layout {
    /// 브라우저가 만드는 UUID v7.
    pub id: String,
    pub name: String,
    pub sync: LayoutSync,
    pub windows: Vec<LayoutWindow>,
    #[ts(type = "unknown")]
    pub placement: serde_json::Map<String, serde_json::Value>,
    pub updated_at: UnixSeconds,
    pub revision: Revision,
}

/// `PUT /api/layouts/:id` 본문(없으면 만들고 있으면 바꾼다). `id`는 주소의 id와 같아야 한다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LayoutInput {
    pub id: String,
    pub name: String,
    pub sync: LayoutSync,
    pub windows: Vec<LayoutWindow>,
    #[ts(type = "unknown")]
    pub placement: serde_json::Map<String, serde_json::Value>,
    pub revision: Revision,
}

/// `GET /api/ui-state`, `PUT /api/ui-state`. 64KB 이하. 서버는 객체인지만 보고 모르는 키까지 그대로 왕복시킨다.
/// `revision`(저장 순서 번호, `Revision`)만은 서버가 읽는다. PUT에 없거나 정수가 아니면 400이다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, type = r#"{ lastLayoutId: string | null; theme: "dark" | "light"; revision: number; [k: string]: unknown }"#)]
pub struct UiState(pub serde_json::Map<String, serde_json::Value>);
