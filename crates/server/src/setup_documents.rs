use std::collections::HashSet;

use domain::{Feed, Symbol, Venue};
use setup::{DocumentKind, JSON_LIMIT, MAX_CHART_WINDOWS, MAX_HEATMAP_THEME_ID_BYTES, MAX_HEATMAP_THEME_NAME_CHARS, MAX_HEATMAP_THEME_SYMBOLS, MAX_HEATMAP_THEMES, MAX_WATCHLIST_ID_BYTES, MAX_WATCH_ICON_BYTES, MAX_WATCH_MEMO_CHARS, MAX_WATCHLIST_NAME_CHARS, MAX_WATCHLISTS, MAX_STORED_WATCH_GROUPS};

use crate::api::{self, ApiErrorCode, HeatmapThemes, LayoutInput, Screen, Screens, Watchlist, Watchlists, WindowContent};
use crate::drawing_api::{DrawingInput, PANEL_INDICATOR_ID_BYTES};
use crate::http::{ApiFailure, AppState, symbol_list};
use crate::screener::{RunnableScreen, parse_screen};
use crate::userdata::wire_name;

pub const MAX_WINDOWS: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    Invalid(String),
    TooLarge { what: &'static str, limit: usize },
}

impl Refusal {
    pub fn reason(&self) -> String {
        match self {
            Refusal::Invalid(why) => why.clone(),
            Refusal::TooLarge { what, limit } => too_large_text(what, *limit),
        }
    }
}

impl From<Refusal> for ApiFailure {
    fn from(refusal: Refusal) -> Self {
        match refusal {
            Refusal::Invalid(why) => ApiFailure::bad_request(why),
            Refusal::TooLarge { what, limit } => ApiFailure::new(ApiErrorCode::PayloadTooLarge, too_large_text(what, limit)),
        }
    }
}

pub(crate) fn too_large_text(what: &str, limit: usize) -> String {
    format!("{what}는 {}KB를 넘을 수 없습니다", limit / 1024)
}

fn invalid(why: impl Into<String>) -> Refusal {
    Refusal::Invalid(why.into())
}

fn parse_symbol(code: &str) -> Result<Symbol, Refusal> {
    Symbol::parse(code).map_err(|e| invalid(format!("{e}: {code}")))
}

/// 종목 목록에 없는 코드도 받는다. 상장폐지된 종목이 목록에서 사라져도 관심종목은 남아야 한다.
pub(crate) fn check_watchlists(all: &Watchlists) -> Result<(), Refusal> {
    if all.lists.is_empty() || all.lists.len() > MAX_WATCHLISTS {
        return Err(invalid(format!("관심종목 목록은 1~{MAX_WATCHLISTS}개여야 합니다: {}개", all.lists.len())));
    }
    let (mut ids, mut names, mut group_ids) = (HashSet::new(), HashSet::new(), HashSet::new());
    for list in &all.lists {
        if list.id.is_empty() || list.id.len() > MAX_WATCHLIST_ID_BYTES || !ids.insert(list.id.as_str()) {
            return Err(invalid(format!("관심종목 목록 id가 비었거나 길거나 겹칩니다: {}", list.id)));
        }
        let name = list.name.trim();
        if name.is_empty() || name != list.name || name.chars().count() > MAX_WATCHLIST_NAME_CHARS {
            return Err(invalid(format!("관심종목 목록 이름은 앞뒤 공백 없이 1~{MAX_WATCHLIST_NAME_CHARS}자여야 합니다: {:?}", list.name)));
        }
        if !names.insert(name) {
            return Err(invalid(format!("같은 이름의 관심종목 목록이 두 개 있습니다: {name}")));
        }
        let mut seen = HashSet::new();
        for code in &list.symbols {
            if !seen.insert(parse_symbol(&code.0)?) {
                return Err(invalid(format!("관심종목 목록 {name}에 같은 종목이 두 번 있습니다: {}", code.0)));
            }
        }
        check_watch_groups(list, &mut group_ids)?;
    }
    Ok(())
}

fn check_watch_groups<'a>(list: &'a Watchlist, ids: &mut HashSet<&'a str>) -> Result<(), Refusal> {
    let list_name = &list.name;
    if list.groups.len() > MAX_STORED_WATCH_GROUPS {
        return Err(invalid(format!("관심종목 목록 {list_name}의 그룹은 {MAX_STORED_WATCH_GROUPS}개까지입니다: {}개", list.groups.len())));
    }
    let members: HashSet<&str> = list.symbols.iter().map(|c| c.0.as_str()).collect();
    for group in &list.groups {
        if group.id.is_empty() || group.id.len() > MAX_WATCHLIST_ID_BYTES || !ids.insert(group.id.as_str()) {
            return Err(invalid(format!("관심종목 그룹 id가 비었거나 길거나 겹칩니다: {}", group.id)));
        }
        let name = group.name.trim();
        if name != group.name || name.chars().count() > MAX_WATCH_MEMO_CHARS {
            return Err(invalid(format!("관심종목 메모는 앞뒤 공백 없이 {MAX_WATCH_MEMO_CHARS}자까지입니다: {:?}", group.name)));
        }
        if let Some(icon) = &group.icon
            && (icon.is_empty() || icon.len() > MAX_WATCH_ICON_BYTES || !icon.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'))
        {
            return Err(invalid(format!("관심종목 메모 아이콘은 영어 소문자와 - 1~{MAX_WATCH_ICON_BYTES}자여야 합니다: {icon:?}")));
        }
        if let Some(color) = &group.color
            && !matches!(color.as_str(), "gray" | "yellow" | "orange" | "green" | "teal" | "purple" | "pink")
        {
            return Err(invalid(format!("관심종목 메모 배경색은 정해진 색 이름이어야 합니다: {color:?}")));
        }
        let mut grouped = HashSet::new();
        for code in &group.symbols {
            if !members.contains(code.0.as_str()) {
                return Err(invalid(format!("관심종목 그룹 {name}의 종목이 목록 {list_name}에 없습니다: {}", code.0)));
            }
            if !grouped.insert(code.0.as_str()) {
                return Err(invalid(format!("관심종목 그룹 {name}에 같은 종목이 두 번 있습니다: {}", code.0)));
            }
        }
    }
    Ok(())
}

pub fn validate_heatmap_themes<'a, S>(themes: impl ExactSizeIterator<Item = (&'a str, &'a str, S)>) -> Result<(), Refusal>
where
    S: ExactSizeIterator<Item = &'a str>,
{
    if themes.len() > MAX_HEATMAP_THEMES {
        return Err(invalid(format!("테마는 {MAX_HEATMAP_THEMES}개까지입니다: {}개", themes.len())));
    }
    let (mut ids, mut names) = (HashSet::new(), HashSet::new());
    for (id, raw_name, symbols) in themes {
        if id.is_empty() || id.len() > MAX_HEATMAP_THEME_ID_BYTES || !ids.insert(id) {
            return Err(invalid(format!("테마 id가 비었거나 길거나 겹칩니다: {id}")));
        }
        let name = raw_name.trim();
        if name.is_empty() || name != raw_name || name.chars().count() > MAX_HEATMAP_THEME_NAME_CHARS {
            return Err(invalid(format!("테마 이름은 앞뒤 공백 없이 1~{MAX_HEATMAP_THEME_NAME_CHARS}자여야 합니다: {raw_name:?}")));
        }
        if !names.insert(name) {
            return Err(invalid(format!("같은 이름의 테마가 두 개 있습니다: {name}")));
        }
        if symbols.len() > MAX_HEATMAP_THEME_SYMBOLS {
            return Err(invalid(format!("테마 {name}의 종목은 {MAX_HEATMAP_THEME_SYMBOLS}개까지입니다: {}개", symbols.len())));
        }
        let mut seen = HashSet::new();
        for code in symbols {
            let symbol = parse_symbol(code)?;
            if matches!(symbol, Symbol::Index(_)) {
                return Err(invalid(format!("테마 {name}에는 지수를 넣을 수 없습니다: {code}")));
            }
            if !seen.insert(symbol) {
                return Err(invalid(format!("테마 {name}에 같은 종목이 두 번 있습니다: {code}")));
            }
        }
    }
    Ok(())
}

pub fn check_heatmap_themes(all: &HeatmapThemes) -> Result<(), Refusal> {
    validate_heatmap_themes(
        all.themes.iter().map(|theme| (theme.id.as_str(), theme.name.as_str(), theme.symbols.iter().map(|code| code.0.as_str()))),
    )
}

const MAX_SCREENS: usize = 50;
const MAX_SCREEN_NAME_CHARS: usize = 40;
const MAX_SCREEN_CONDITIONS: usize = 10;
const MAX_SCREEN_ID_BYTES: usize = 64;

pub(crate) fn check_screens(all: &Screens) -> Result<(), Refusal> {
    if all.screens.len() > MAX_SCREENS {
        return Err(invalid(format!("조건식은 {MAX_SCREENS}개까지 저장할 수 있습니다: {}개", all.screens.len())));
    }
    let mut ids = HashSet::new();
    for screen in &all.screens {
        parse_stored_screen(screen)?;
        if !ids.insert(screen.id.as_str()) {
            return Err(invalid(format!("조건식 id가 겹칩니다: {}", screen.id)));
        }
    }
    Ok(())
}

pub(crate) fn parse_stored_screen(screen: &Screen) -> Result<RunnableScreen, Refusal> {
    if screen.id.is_empty() || screen.id.len() > MAX_SCREEN_ID_BYTES {
        return Err(invalid(format!("조건식 id는 1~{MAX_SCREEN_ID_BYTES}바이트여야 합니다: {}", screen.id)));
    }
    let name = &screen.name;
    if !(1..=MAX_SCREEN_NAME_CHARS).contains(&name.trim().chars().count()) {
        return Err(invalid(format!("조건식 이름은 공백을 빼고 1~{MAX_SCREEN_NAME_CHARS}자여야 합니다: {name:?}")));
    }
    if screen.conditions.len() > MAX_SCREEN_CONDITIONS {
        return Err(invalid(format!("조건식 {name}의 조건은 0~{MAX_SCREEN_CONDITIONS}줄이어야 합니다: {}줄", screen.conditions.len())));
    }
    let runnable = parse_screen(screen).map_err(|e| Refusal::Invalid(e.to_string()))?;
    let mut markets = HashSet::new();
    if let Some(market) = screen.markets.iter().find(|m| !markets.insert(**m)) {
        return Err(invalid(format!("조건식 {name}의 시장 목록에 {}가 두 번 있습니다", wire_name(market))));
    }
    let mut kinds = HashSet::new();
    if let Some(kind) = screen.exclude.iter().find(|k| !kinds.insert(**k)) {
        return Err(invalid(format!("조건식 {name}의 제외 목록에 {}가 두 번 있습니다", wire_name(kind))));
    }
    Ok(runnable)
}

fn listed_without_nxt<'a>(dir: &'a crate::symbols::Directory, symbol: &Symbol) -> Option<&'a domain::SymbolInfo> {
    dir.get(*symbol).filter(|info| !info.nxt_enabled)
}

pub(crate) async fn check_nxt_traded(st: &AppState, nxt: &[Symbol]) -> Result<Result<(), Refusal>, ApiFailure> {
    if nxt.is_empty() {
        return Ok(Ok(()));
    }
    let dir = symbol_list(st).await?;
    Ok(match nxt.iter().find_map(|s| listed_without_nxt(&dir, s)) {
        Some(info) => Err(invalid(format!("NXT에서 거래되지 않는 종목입니다: {}({})", info.name, info.symbol.as_wire()))),
        None => Ok(()),
    })
}

pub(crate) fn check_layout_input(path_id: &str, input: &LayoutInput) -> Result<Vec<Symbol>, Refusal> {
    let oversized_chart = input.windows.iter().any(|w| matches!(&w.content, WindowContent::Chart { chart_settings, .. } if chart_settings.to_string().len() > JSON_LIMIT));
    if oversized_chart {
        return Err(Refusal::TooLarge { what: "차트 창의 chartSettings", limit: JSON_LIMIT });
    }
    if serde_json::to_string(&input.placement).expect("JSON 객체는 언제나 직렬화된다").len() > JSON_LIMIT {
        return Err(Refusal::TooLarge { what: "placement", limit: JSON_LIMIT });
    }
    check_layout(path_id, input)
}

pub(crate) fn check_layout(path_id: &str, input: &LayoutInput) -> Result<Vec<Symbol>, Refusal> {
    if !DocumentKind::Layout.accepts_id(path_id) {
        return Err(invalid(format!("레이아웃 id는 영문자·숫자·`-`·`_`로 1~64바이트여야 합니다: {path_id}")));
    }
    if input.id != path_id {
        return Err(invalid(format!("주소의 id({path_id})와 본문의 id({})가 다릅니다", input.id)));
    }
    if input.name.trim().is_empty() {
        return Err(invalid("레이아웃 이름이 비어 있습니다"));
    }
    if !(1..=MAX_WINDOWS).contains(&input.windows.len()) {
        return Err(invalid(format!("창은 1~{MAX_WINDOWS}개여야 합니다: {}개", input.windows.len())));
    }
    let mut ids = HashSet::new();
    if let Some(w) = input.windows.iter().find(|w| !ids.insert(&w.id)) {
        return Err(invalid(format!("창 id가 겹칩니다: {}", w.id.as_str())));
    }
    let charts = input.windows.iter().filter(|w| w.content.is_chart()).count();
    if !(1..=MAX_CHART_WINDOWS).contains(&charts) {
        return Err(invalid(format!("차트 창은 1~{MAX_CHART_WINDOWS}개여야 합니다: {charts}개")));
    }
    for w in &input.windows {
        check_window_state(w)?;
    }
    let mut nxt = Vec::new();
    for w in &input.windows {
        if let WindowContent::Chart { feed: api::ChartFeed(Feed::Stock(code, Venue::Nxt)), .. } = &w.content {
            nxt.push(Symbol::Stock(*code));
        }
    }
    Ok(nxt)
}

fn check_pinned_symbol(window_id: &str, symbol: &Option<api::SymbolCode>) -> Result<(), Refusal> {
    if let Some(symbol) = symbol.as_ref().filter(|s| domain::StockCode::parse(&s.0).is_err()) {
        return Err(invalid(format!("창 {window_id}의 고정 종목은 주식 코드여야 합니다: {}", symbol.0)));
    }
    Ok(())
}

fn check_id_len(window_id: &str, label: &str, value: Option<&str>, max_bytes: usize) -> Result<(), Refusal> {
    if let Some(id) = value.filter(|v| v.is_empty() || v.len() > max_bytes) {
        return Err(invalid(format!("창 {window_id}의 {label}는 1~{max_bytes}바이트여야 합니다: {id}")));
    }
    Ok(())
}

fn check_similar_ref(window_id: &str, last_ref: &Option<api::SimilarLastRef>) -> Result<(), Refusal> {
    let Some(last) = last_ref else {
        return Ok(());
    };
    if domain::StockCode::parse(&last.code.0).is_err() {
        return Err(invalid(format!("창 {window_id}의 기준 종목은 주식 코드여야 합니다: {}", last.code.0)));
    }
    if last.start > last.end {
        return Err(invalid(format!("창 {window_id}의 기준 시작일({})이 종료일({})보다 늦습니다", last.start.0, last.end.0)));
    }
    Ok(())
}

fn check_index_intraday(
    window_id: &str,
    series: &Option<Vec<api::IndexSeries>>,
    view: &Option<api::IndexIntradayView>,
) -> Result<(), Refusal> {
    if let Some(items) = series {
        let mut seen = HashSet::new();
        if let Some(dup) = items.iter().find(|s| !seen.insert(**s)) {
            return Err(invalid(format!("창 {window_id}의 지수 목록에 {}가 두 번 있습니다", wire_name(dup))));
        }
    }
    if let Some(styles) = view.as_ref().and_then(|v| v.styles.as_ref()) {
        for (item, style) in styles {
            if let Some(color) = &style.color
                && !api::is_valid_index_series_color(color)
            {
                return Err(invalid(format!("창 {window_id}의 {} 선 색이 올바르지 않습니다: {color}", wire_name(item))));
            }
            if let Some(width) = style.width
                && !(1..=4).contains(&width)
            {
                return Err(invalid(format!("창 {window_id}의 {} 선 굵기는 1~4여야 합니다: {width}", wire_name(item))));
            }
        }
    }
    Ok(())
}

const MAX_WATCH_GRID_COLS: u8 = 12;
const MAX_WATCH_GRID_ROWS: u8 = 4;
const MAX_WATCH_GRID_CELLS: usize = 48;
const MAX_WATCH_GRID_GROUPS: usize = MAX_STORED_WATCH_GROUPS;

fn check_watch_grid(window_id: &str, grid: &api::WatchGrid) -> Result<(), Refusal> {
    if !(1..=MAX_WATCH_GRID_COLS).contains(&grid.cols) {
        return Err(invalid(format!("창 {window_id}의 관심종목 배열 열은 1~{MAX_WATCH_GRID_COLS}여야 합니다: {}", grid.cols)));
    }
    if !(1..=MAX_WATCH_GRID_ROWS).contains(&grid.rows) {
        return Err(invalid(format!("창 {window_id}의 관심종목 배열 행은 1~{MAX_WATCH_GRID_ROWS}여야 합니다: {}", grid.rows)));
    }
    if grid.cells.len() > MAX_WATCH_GRID_CELLS {
        return Err(invalid(format!("창 {window_id}의 관심종목 칸은 최대 {MAX_WATCH_GRID_CELLS}개입니다: {}개", grid.cells.len())));
    }
    let mut seen = HashSet::new();
    for group in grid.cells.iter().flatten() {
        if group.is_empty() || group.len() > MAX_WATCHLIST_ID_BYTES || !seen.insert(group.as_str()) {
            return Err(invalid(format!("창 {window_id}의 칸에 놓은 그룹 id가 비었거나 길거나 겹칩니다: {group}")));
        }
    }
    if seen.len() > MAX_WATCH_GRID_GROUPS {
        return Err(invalid(format!("창 {window_id}의 칸에 놓은 그룹은 최대 {MAX_WATCH_GRID_GROUPS}개입니다: {}개", seen.len())));
    }
    let hidden = grid.hidden.as_deref().unwrap_or_default();
    let mut seen_hidden = HashSet::new();
    if hidden.len() > MAX_WATCH_GRID_GROUPS || hidden.iter().any(|group| group.is_empty() || group.len() > MAX_WATCHLIST_ID_BYTES || !seen_hidden.insert(group.as_str())) {
        return Err(invalid(format!("창 {window_id}에서 숨긴 그룹 id가 비었거나 길거나 겹치거나 {MAX_WATCH_GRID_GROUPS}개를 넘습니다")));
    }
    if let Some(slots) = &grid.slots {
        if slots.len() > MAX_WATCH_GRID_CELLS {
            return Err(invalid(format!("창 {window_id}의 관심종목 칸 목록은 최대 {MAX_WATCH_GRID_CELLS}개입니다: {}개", slots.len())));
        }
        let mut seen_slots = HashSet::new();
        for list_id in slots.iter().flatten() {
            if list_id.is_empty() || list_id.len() > MAX_WATCHLIST_ID_BYTES || !seen_slots.insert(list_id.as_str()) {
                return Err(invalid(format!("창 {window_id}의 칸에 놓은 목록 id가 비었거나 길거나 겹칩니다: {list_id}")));
            }
        }
    }
    Ok(())
}

const MAX_TAPE_MATRIX_SYMBOLS: usize = 12;

const MAX_TAPE_MATRIX_COLS: u8 = 10;
const MAX_TAPE_MATRIX_ROWS: u8 = 5;
const MAX_TAPE_MATRIX_CELLS: usize = 50;

fn check_tape_matrix(window_id: &str, settings: &api::TapeMatrixSettings) -> Result<(), Refusal> {
    if let Some(grid) = &settings.grid {
        check_tape_matrix_grid(window_id, grid)?;
    }
    check_tape_matrix_symbols(window_id, &settings.symbols)
}

fn check_tape_matrix_grid(window_id: &str, grid: &api::TapeMatrixGrid) -> Result<(), Refusal> {
    if !(1..=MAX_TAPE_MATRIX_COLS).contains(&grid.cols) {
        return Err(invalid(format!("창 {window_id}의 호가 미니 그리드 열은 1~{MAX_TAPE_MATRIX_COLS}여야 합니다: {}", grid.cols)));
    }
    if !(1..=MAX_TAPE_MATRIX_ROWS).contains(&grid.rows) {
        return Err(invalid(format!("창 {window_id}의 호가 미니 그리드 행은 1~{MAX_TAPE_MATRIX_ROWS}여야 합니다: {}", grid.rows)));
    }
    if grid.cells.len() > MAX_TAPE_MATRIX_CELLS {
        return Err(invalid(format!("창 {window_id}의 호가 미니 그리드 칸은 최대 {MAX_TAPE_MATRIX_CELLS}개입니다: {}개", grid.cells.len())));
    }
    for cell in grid.cells.iter().flatten() {
        if domain::StockCode::parse(&cell.symbol.0).is_err() {
            return Err(invalid(format!("창 {window_id}의 호가 미니 그리드 종목은 주식 코드여야 합니다: {}", cell.symbol.0)));
        }
    }
    Ok(())
}

fn check_tape_matrix_symbols(window_id: &str, symbols: &Option<Vec<api::SymbolCode>>) -> Result<(), Refusal> {
    let Some(items) = symbols else {
        return Ok(());
    };
    if items.len() > MAX_TAPE_MATRIX_SYMBOLS {
        return Err(invalid(format!("창 {window_id}의 호가 미니 그리드 종목은 최대 {MAX_TAPE_MATRIX_SYMBOLS}개입니다: {}개", items.len())));
    }
    let mut seen = HashSet::new();
    for code in items {
        if domain::StockCode::parse(&code.0).is_err() {
            return Err(invalid(format!("창 {window_id}의 호가 미니 그리드 종목은 주식 코드여야 합니다: {}", code.0)));
        }
        if !seen.insert(code.0.as_str()) {
            return Err(invalid(format!("창 {window_id}의 호가 미니 그리드 종목에 {}가 두 번 있습니다", code.0)));
        }
    }
    Ok(())
}

fn check_window_state(w: &api::LayoutWindow) -> Result<(), Refusal> {
    let id = w.id.as_str();
    match &w.content {
        WindowContent::Trades { symbol }
        | WindowContent::Book { symbol }
        | WindowContent::Program { symbol }
        | WindowContent::Brokers { symbol, .. }
        | WindowContent::Order { symbol, .. }
        | WindowContent::PreMarket { symbol } => check_pinned_symbol(id, symbol),
        WindowContent::Watchlist { list, grid, .. } => {
            check_id_len(id, "관심종목 목록 id", list.as_deref(), MAX_WATCHLIST_ID_BYTES)?;
            grid.as_ref().map_or(Ok(()), |grid| check_watch_grid(id, grid))
        }
        WindowContent::Screener { screen } => check_id_len(id, "조건식 id", screen.as_deref(), MAX_SCREEN_ID_BYTES),
        WindowContent::Similar { last_ref, .. } => check_similar_ref(id, last_ref),
        WindowContent::IndexIntraday { series, view } => check_index_intraday(id, series, view),
        WindowContent::TapeMatrix(settings) => check_tape_matrix(id, settings),
        WindowContent::Chart { .. }
        | WindowContent::Ranking { .. }
        | WindowContent::Themes
        | WindowContent::Whale
        | WindowContent::Investors { .. }
        | WindowContent::News { .. }
        | WindowContent::NormalOrder => Ok(()),
    }
}

const GROUP_CHARS: std::ops::RangeInclusive<usize> = 1..=100;

pub(crate) fn check_drawing(path_id: &str, d: &DrawingInput) -> Result<(), Refusal> {
    if !DocumentKind::Drawing.accepts_id(path_id) {
        return Err(invalid(format!("드로잉 id는 영문자·숫자·`-`·`_`로 1~64바이트여야 합니다: {path_id}")));
    }
    if d.id != path_id {
        return Err(invalid(format!("주소의 id({path_id})와 본문의 id({})가 다릅니다", d.id)));
    }
    parse_symbol(&d.symbol.0)?;
    let range = d.tool.point_count();
    if !range.contains(&d.points.len()) {
        return Err(invalid(format!(
            "{}의 점은 {}~{}개여야 합니다: {}개",
            wire_name(&d.tool),
            range.start(),
            range.end(),
            d.points.len()
        )));
    }
    if d.points.iter().any(|p| !p.price.is_finite()) {
        return Err(invalid("점의 가격은 유한한 수여야 합니다"));
    }
    if d.periods.as_ref().is_some_and(Vec::is_empty) {
        return Err(invalid("periods는 null이거나 봉 주기가 하나 이상이어야 합니다"));
    }
    if !d.z.is_finite() {
        return Err(invalid("z는 유한한 수여야 합니다"));
    }
    if let Some(group) = &d.group
        && !GROUP_CHARS.contains(&group.chars().count())
    {
        return Err(invalid(format!("그룹 이름은 {}~{}자여야 합니다", GROUP_CHARS.start(), GROUP_CHARS.end())));
    }
    if let Some(panel) = &d.panel {
        if d.tool.price_only() {
            return Err(invalid(format!("{} 도구는 가격 패널에서만 그릴 수 있습니다", wire_name(&d.tool))));
        }
        if let Some(indicator_id) = &panel.indicator_id
            && !PANEL_INDICATOR_ID_BYTES.contains(&indicator_id.len())
        {
            return Err(invalid(format!(
                "패널 indicatorId는 {}~{}바이트여야 합니다",
                PANEL_INDICATOR_ID_BYTES.start(),
                PANEL_INDICATOR_ID_BYTES.end()
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    use super::*;

    fn as_http(refusal: &Refusal) -> (StatusCode, String) {
        let failure = ApiFailure::from(refusal.clone());
        let message = failure.message().to_owned();
        (failure.into_response().status(), message)
    }

    #[test]
    fn a_refusal_reads_the_same_as_a_bundle_reason_and_as_an_http_failure() {
        let too_large = Refusal::TooLarge { what: "placement", limit: JSON_LIMIT };
        assert_eq!(as_http(&too_large), (StatusCode::PAYLOAD_TOO_LARGE, too_large.reason()));
        let invalid = invalid("레이아웃 이름이 비어 있습니다");
        assert_eq!(as_http(&invalid), (StatusCode::BAD_REQUEST, invalid.reason()));
    }

    #[test]
    fn similar_window_validates_last_ref_code_and_dates() {
        let base_chart = api::LayoutWindow {
            id: api::WindowId::try_from("c1".to_string()).unwrap(),
            link: Some(api::LinkColor::A),
            content: WindowContent::Chart {
                feed: api::ChartFeed(Feed::Stock(domain::StockCode::parse("005930").unwrap(), Venue::Krx)),
                period: api::Period::Day,
                chart_settings: serde_json::json!({}),
            },
        };
        let make_layout = |content: WindowContent| LayoutInput {
            id: "L1".into(),
            name: "유사".into(),
            sync: serde_json::from_value(serde_json::json!({})).unwrap(),
            windows: vec![
                base_chart.clone(),
                api::LayoutWindow {
                    id: api::WindowId::try_from("sim1".to_string()).unwrap(),
                    link: Some(api::LinkColor::A),
                    content,
                },
            ],
            placement: serde_json::Map::new(),
            revision: api::Revision(1),
        };

        let d = |s: &str| s.parse::<api::KstDate>().unwrap();
        assert!(check_layout("L1", &make_layout(WindowContent::Similar { last_ref: None, filters: None })).is_ok());
        assert!(check_layout("L1", &make_layout(WindowContent::Similar {
            last_ref: Some(api::SimilarLastRef { code: api::SymbolCode("005930".into()), start: d("2024-03-04"), end: d("2024-03-08") }),
            filters: Some(api::SimilarWindowFilters::default()),
        })).is_ok());
        assert!(check_layout("L1", &make_layout(WindowContent::Similar {
            last_ref: Some(api::SimilarLastRef { code: api::SymbolCode("IDX:001".into()), start: d("2024-03-04"), end: d("2024-03-08") }),
            filters: None,
        })).is_err());
        assert!(serde_json::from_value::<api::SimilarLastRef>(serde_json::json!({ "code": "005930", "start": "2024-02-30", "end": "2024-03-08" })).is_err());
        assert!(serde_json::from_value::<api::SimilarLastRef>(serde_json::json!({ "code": "005930", "start": "20240304", "end": "2024-03-08" })).is_err());
        assert!(check_layout("L1", &make_layout(WindowContent::Similar {
            last_ref: Some(api::SimilarLastRef { code: api::SymbolCode("005930".into()), start: d("2024-03-10"), end: d("2024-03-08") }),
            filters: None,
        })).is_err());
    }

    #[test]
    fn watchlist_window_validates_view_and_normalizes_default() {
        let base_chart = api::LayoutWindow {
            id: api::WindowId::try_from("c1".to_string()).unwrap(),
            link: Some(api::LinkColor::A),
            content: WindowContent::Chart {
                feed: api::ChartFeed(Feed::Stock(domain::StockCode::parse("005930").unwrap(), Venue::Krx)),
                period: api::Period::Day,
                chart_settings: serde_json::json!({}),
            },
        };
        let make_layout = |content: WindowContent| LayoutInput {
            id: "L1".into(),
            name: "다열".into(),
            sync: serde_json::from_value(serde_json::json!({})).unwrap(),
            windows: vec![
                base_chart.clone(),
                api::LayoutWindow { id: api::WindowId::try_from("w1".to_string()).unwrap(), link: None, content },
            ],
            placement: serde_json::Map::new(),
            revision: api::Revision(1),
        };

        for arrange in [api::WatchArrange::Flow, api::WatchArrange::Board] {
            for columns in [
                api::WatchColumnCount::One,
                api::WatchColumnCount::Two,
                api::WatchColumnCount::Three,
                api::WatchColumnCount::Four,
                api::WatchColumnCount::Auto,
            ] {
                let view = api::WatchView { arrange, columns };
                assert!(check_layout("L1", &make_layout(WindowContent::Watchlist { list: None, view: Some(view), grid: None })).is_ok());
            }
        }

        let default_win: api::LayoutWindow = serde_json::from_str(r#"{"id":"w1","link":null,"kind":"watchlist","view":{"arrange":"flow","columns":1}}"#).unwrap();
        assert_eq!(default_win.content, WindowContent::Watchlist { list: None, view: None, grid: None });
        assert_eq!(serde_json::to_value(&default_win).unwrap(), serde_json::json!({"id": "w1", "link": null, "kind": "watchlist"}));

        let non_default: api::LayoutWindow = serde_json::from_value(serde_json::json!({
            "id": "w1", "link": null, "kind": "watchlist",
            "view": {"arrange": "board", "columns": "auto", "future": true}
        })).unwrap();
        assert_eq!(
            non_default.content,
            WindowContent::Watchlist {
                list: None,
                view: Some(api::WatchView { arrange: api::WatchArrange::Board, columns: api::WatchColumnCount::Auto }),
                grid: None,
            }
        );
        assert_eq!(
            serde_json::to_value(&non_default).unwrap(),
            serde_json::json!({"id": "w1", "link": null, "kind": "watchlist", "view": {"arrange": "board", "columns": "auto"}})
        );

        let explicit_default = api::LayoutWindow {
            id: api::WindowId::try_from("w1".to_string()).unwrap(),
            link: None,
            content: WindowContent::Watchlist { list: None, view: Some(api::WatchView::DEFAULT), grid: None },
        };
        assert_eq!(serde_json::to_value(&explicit_default).unwrap(), serde_json::json!({"id": "w1", "link": null, "kind": "watchlist"}));

        for bad in [
            serde_json::json!({"arrange": "grid", "columns": 2}),
            serde_json::json!({"arrange": "", "columns": 2}),
            serde_json::json!({"arrange": 1, "columns": 2}),
            serde_json::json!({"arrange": "flow", "columns": 0}),
            serde_json::json!({"arrange": "flow", "columns": 5}),
            serde_json::json!({"arrange": "flow", "columns": -1}),
            serde_json::json!({"arrange": "flow", "columns": "1"}),
            serde_json::json!({"arrange": "flow", "columns": "2"}),
            serde_json::json!({"arrange": "flow", "columns": "full"}),
            serde_json::json!({"arrange": "flow", "columns": 1.5}),
            serde_json::json!({"arrange": "flow", "columns": true}),
            serde_json::json!({"arrange": "flow"}),
            serde_json::json!({"columns": 2}),
            serde_json::json!({}),
            serde_json::json!("flow"),
            serde_json::json!(2),
        ] {
            let win = serde_json::json!({"id": "w1", "link": null, "kind": "watchlist", "view": bad});
            assert!(serde_json::from_value::<api::LayoutWindow>(win.clone()).is_err(), "{win}");
            assert!(serde_json::from_str::<api::LayoutWindow>(&win.to_string()).is_err(), "{win}");
        }
    }

    #[test]
    fn index_intraday_deserializes_tolerantly_normalizes_defaults_and_validates_styles() {
        let make_layout = |content: WindowContent| LayoutInput {
            id: "L1".into(),
            name: "기본".into(),
            sync: serde_json::from_value(serde_json::json!({})).unwrap(),
            windows: vec![
                api::LayoutWindow {
                    id: api::WindowId::try_from("c1".to_string()).unwrap(),
                    link: None,
                    content: WindowContent::Chart {
                        feed: api::ChartFeed(Feed::Stock(domain::StockCode::parse("005930").unwrap(), Venue::Krx)),
                        period: api::Period::Day,
                        chart_settings: serde_json::json!({}),
                    },
                },
                api::LayoutWindow { id: api::WindowId::try_from("w1".to_string()).unwrap(), link: None, content },
            ],
            placement: serde_json::Map::new(),
            revision: api::Revision(1),
        };

        let tolerant: api::LayoutWindow = serde_json::from_str(
            r#"{"id":"w1","link":null,"kind":"index_intraday","series":["kospi","futureSeries","kospi","kosdaq"],"view":{"span":"regular","scale":"symmetric","arrangement":"overlay","styles":{"kospi":{"color":"ind-1","width":2},"futureSeries":{"color":"ind-5","width":3}}}}"#,
        )
        .unwrap();
        assert_eq!(
            tolerant.content,
            WindowContent::IndexIntraday {
                series: Some(vec![api::IndexSeries::Kospi, api::IndexSeries::Kosdaq]),
                view: None,
            }
        );
        assert_eq!(
            serde_json::to_value(&tolerant).unwrap(),
            serde_json::json!({"id": "w1", "link": null, "kind": "index_intraday", "series": ["kospi", "kosdaq"]})
        );

        let empty_series: api::LayoutWindow = serde_json::from_str(
            r#"{"id":"w1","link":null,"kind":"index_intraday","series":[]}"#,
        )
        .unwrap();
        assert_eq!(empty_series.content, WindowContent::IndexIntraday { series: Some(vec![]), view: None });
        assert_eq!(
            serde_json::to_value(&empty_series).unwrap(),
            serde_json::json!({"id": "w1", "link": null, "kind": "index_intraday", "series": []})
        );

        let mut valid_colors: Vec<String> = (1..=24).map(|n| format!("ind-{n}")).collect();
        valid_colors.extend(["#000000", "#ff6b78", "#ABCDEF"].map(String::from));
        for color in valid_colors {
            let mut styles = std::collections::BTreeMap::new();
            styles.insert(
                api::IndexSeries::Kospi200,
                api::IndexSeriesStyle { color: Some(color.clone()), width: Some(4) },
            );
            let content = WindowContent::IndexIntraday {
                series: None,
                view: Some(api::IndexIntradayView { styles: Some(styles), ..Default::default() }),
            };
            assert!(check_layout("L1", &make_layout(content)).is_ok(), "{color}");
        }

        for bad_color in ["", "ind-0", "ind-01", "ind-25", "up", "down", "#fff", "#GGGGGG", "ff6b78", "red"] {
            let mut styles = std::collections::BTreeMap::new();
            styles.insert(
                api::IndexSeries::Kospi,
                api::IndexSeriesStyle { color: Some(bad_color.into()), width: None },
            );
            let content = WindowContent::IndexIntraday {
                series: None,
                view: Some(api::IndexIntradayView { styles: Some(styles), ..Default::default() }),
            };
            assert_eq!(as_http(&check_layout("L1", &make_layout(content)).unwrap_err()).0, StatusCode::BAD_REQUEST, "{bad_color}");
        }

        for bad_width in [0u8, 5u8, 255u8] {
            let mut styles = std::collections::BTreeMap::new();
            styles.insert(
                api::IndexSeries::Kospi,
                api::IndexSeriesStyle { color: None, width: Some(bad_width) },
            );
            let content = WindowContent::IndexIntraday {
                series: None,
                view: Some(api::IndexIntradayView { styles: Some(styles), ..Default::default() }),
            };
            assert_eq!(as_http(&check_layout("L1", &make_layout(content)).unwrap_err()).0, StatusCode::BAD_REQUEST, "{bad_width}");
        }
    }

    #[test]
    fn investors_view_round_trips_and_omits_defaults() {
        let make_layout = |content: WindowContent| LayoutInput {
            id: "L1".into(),
            name: "기본".into(),
            sync: serde_json::from_value(serde_json::json!({})).unwrap(),
            windows: vec![
                api::LayoutWindow {
                    id: api::WindowId::try_from("c1".to_string()).unwrap(),
                    link: None,
                    content: WindowContent::Chart {
                        feed: api::ChartFeed(Feed::Stock(domain::StockCode::parse("005930").unwrap(), Venue::Krx)),
                        period: api::Period::Day,
                        chart_settings: serde_json::json!({}),
                    },
                },
                api::LayoutWindow {
                    id: api::WindowId::try_from("inv1".to_string()).unwrap(),
                    link: Some(api::LinkColor::A),
                    content,
                },
            ],
            placement: serde_json::Map::new(),
            revision: api::Revision(1),
        };

        for unit in [api::InvestorViewUnit::Eok, api::InvestorViewUnit::Million, api::InvestorViewUnit::Shares] {
            for preset in [api::InvestorPreset::Auto, api::InvestorPreset::Summary, api::InvestorPreset::Major, api::InvestorPreset::All] {
                for period in [api::InvestorPeriod::D5, api::InvestorPeriod::D20, api::InvestorPeriod::D60] {
                    let view = api::InvestorView { unit, preset, period };
                    assert!(check_layout("L1", &make_layout(WindowContent::Investors { view: Some(view) })).is_ok());
                }
            }
        }

        let default_win: api::LayoutWindow = serde_json::from_str(r#"{"id":"inv1","link":"a","kind":"investors","view":{"unit":"eok","preset":"auto","period":"d20"}}"#).unwrap();
        assert_eq!(default_win.content, WindowContent::Investors { view: None });
        assert_eq!(serde_json::to_value(&default_win).unwrap(), serde_json::json!({"id": "inv1", "link": "a", "kind": "investors"}));

        let custom_win: api::LayoutWindow = serde_json::from_value(serde_json::json!({
            "id": "inv1", "link": null, "kind": "investors",
            "view": {"unit": "shares", "preset": "major", "period": "d60"}
        })).unwrap();
        assert_eq!(
            custom_win.content,
            WindowContent::Investors {
                view: Some(api::InvestorView {
                    unit: api::InvestorViewUnit::Shares,
                    preset: api::InvestorPreset::Major,
                    period: api::InvestorPeriod::D60,
                }),
            }
        );
        assert_eq!(
            serde_json::to_value(&custom_win).unwrap(),
            serde_json::json!({"id": "inv1", "link": null, "kind": "investors", "view": {"unit": "shares", "preset": "major", "period": "d60"}})
        );

        let explicit_default = api::LayoutWindow {
            id: api::WindowId::try_from("inv1".to_string()).unwrap(),
            link: None,
            content: WindowContent::Investors { view: Some(api::InvestorView::DEFAULT) },
        };
        assert_eq!(serde_json::to_value(&explicit_default).unwrap(), serde_json::json!({"id": "inv1", "link": null, "kind": "investors"}));

        for bad in [
            serde_json::json!({"unit": "won", "preset": "auto", "period": "d20"}),
            serde_json::json!({"unit": "eok", "preset": "wide", "period": "d20"}),
            serde_json::json!({"unit": "eok", "preset": "auto", "period": "d10"}),
            serde_json::json!({"unit": "eok"}),
            serde_json::json!({}),
        ] {
            let win = serde_json::json!({"id": "inv1", "link": null, "kind": "investors", "view": bad});
            assert!(serde_json::from_value::<api::LayoutWindow>(win).is_err());
        }
    }

    #[test]
    fn tape_matrix_window_keeps_its_flat_wire_shape() {
        let populated = serde_json::json!({
            "id": "tm1", "link": null, "kind": "tape_matrix",
            "symbols": ["005930", "000660"], "cols": "3", "depth": "10",
            "show": {"rate": false, "bars": true, "totals": true, "vi": true, "skip": false}
        });
        let window: api::LayoutWindow = serde_json::from_value(populated.clone()).unwrap();
        assert_eq!(serde_json::to_value(&window).unwrap(), populated);

        let defaults: api::LayoutWindow = serde_json::from_value(serde_json::json!({
            "id": "tm1", "link": null, "kind": "tape_matrix", "cols": "auto", "depth": "fit",
            "show": {"rate": true, "bars": true, "totals": true, "vi": true, "skip": false}
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&defaults).unwrap(),
            serde_json::json!({"id": "tm1", "link": null, "kind": "tape_matrix", "cols": "auto", "depth": "fit"})
        );
    }

    #[test]
    fn tape_matrix_window_validates_symbols_and_reads_legacy_documents() {
        let legacy: api::LayoutWindow = serde_json::from_str(r#"{"id":"tm1","link":null,"kind":"tape_matrix"}"#).unwrap();
        assert_eq!(
            legacy.content,
            WindowContent::TapeMatrix(api::TapeMatrixSettings::default())
        );
        assert_eq!(serde_json::to_value(&legacy).unwrap(), serde_json::json!({"id": "tm1", "link": null, "kind": "tape_matrix"}));

        let make_layout = |content: WindowContent| api::LayoutInput {
            id: "L1".to_string(),
            name: "호가".to_string(),
            sync: serde_json::from_value(serde_json::json!({})).unwrap(),
            windows: vec![
                api::LayoutWindow {
                    id: api::WindowId::try_from("c1".to_string()).unwrap(),
                    link: Some(api::LinkColor::A),
                    content: WindowContent::Chart {
                        feed: api::ChartFeed(domain::Feed::Stock(domain::StockCode::parse("005930").unwrap(), domain::Venue::Combined)),
                        period: api::Period::Day,
                        chart_settings: serde_json::json!({}),
                    },
                },
                api::LayoutWindow {
                    id: api::WindowId::try_from("tm1".to_string()).unwrap(),
                    link: None,
                    content,
                },
            ],
            placement: serde_json::Map::new(),
            revision: api::Revision(1),
        };

        let twelve: Vec<api::SymbolCode> = (0..12).map(|i| api::SymbolCode(format!("{:06}", 100_000 + i))).collect();
        assert!(check_layout(
            "L1",
            &make_layout(WindowContent::TapeMatrix(api::TapeMatrixSettings {
                grid: None,
                symbols: Some(twelve.clone()),
                cols: Some(api::TapeMatrixCols::Three),
                depth: Some(api::TapeMatrixDepth::Five),
                show: Some(api::TapeMatrixShow { rate: false, bars: true, totals: true, vi: false, skip: true }),
            }))
        )
        .is_ok());

        let mut thirteen = twelve;
        thirteen.push(api::SymbolCode("100012".into()));
        assert!(check_layout(
            "L1",
            &make_layout(WindowContent::TapeMatrix(api::TapeMatrixSettings { symbols: Some(thirteen), ..Default::default() }))
        )
        .is_err());

        for bad_symbols in [
            vec![api::SymbolCode("IDX:001".into())],
            vec![api::SymbolCode("BAD".into())],
            vec![api::SymbolCode("005930".into()), api::SymbolCode("005930".into())],
        ] {
            assert!(check_layout(
                "L1",
                &make_layout(WindowContent::TapeMatrix(api::TapeMatrixSettings { symbols: Some(bad_symbols), ..Default::default() }))
            )
            .is_err());
        }
    }

    fn tape_matrix_layout_with(settings: api::TapeMatrixSettings) -> api::LayoutInput {
        api::LayoutInput {
            id: "L1".to_string(),
            name: "호가".to_string(),
            sync: serde_json::from_value(serde_json::json!({})).unwrap(),
            windows: vec![
                api::LayoutWindow {
                    id: api::WindowId::try_from("c1".to_string()).unwrap(),
                    link: Some(api::LinkColor::A),
                    content: WindowContent::Chart {
                        feed: api::ChartFeed(domain::Feed::Stock(domain::StockCode::parse("005930").unwrap(), domain::Venue::Combined)),
                        period: api::Period::Day,
                        chart_settings: serde_json::json!({}),
                    },
                },
                api::LayoutWindow {
                    id: api::WindowId::try_from("tm1".to_string()).unwrap(),
                    link: None,
                    content: WindowContent::TapeMatrix(settings),
                },
            ],
            placement: serde_json::Map::new(),
            revision: api::Revision(1),
        }
    }

    fn tape_cell(symbol: &str, venue: Option<api::Venue>) -> Option<api::TapeMatrixCell> {
        Some(api::TapeMatrixCell { symbol: api::SymbolCode(symbol.into()), venue })
    }

    fn watch_grid_layout_with(cols: u8, rows: u8, cells: Vec<Vec<String>>) -> api::LayoutInput {
        serde_json::from_value(serde_json::json!({
            "id": "L1", "name": "칸", "sync": {}, "placement": {}, "revision": 1,
            "windows": [
                {"id": "c1", "link": null, "kind": "chart", "symbol": "005930", "venue": "krx", "period": "D", "chartSettings": {}},
                {"id": "w1", "link": null, "kind": "watchlist", "grid": {"cols": cols, "rows": rows, "cells": cells}},
            ],
        }))
        .unwrap()
    }

    #[test]
    fn watchlist_grid_accepts_its_limits_and_refuses_bad_sizes_and_group_ids() {
        let group = |id: &str| vec![id.to_owned()];
        assert!(check_layout("L1", &watch_grid_layout_with(12, 4, (0..48).map(|at| group(&format!("g{at}"))).collect())).is_ok());
        assert!(check_layout("L1", &watch_grid_layout_with(1, 1, vec![group("a"), vec![], group("b")])).is_ok());
        for (cols, rows, cells) in [
            (0, 1, vec![group("a")]),
            (13, 1, vec![]),
            (2, 0, vec![]),
            (2, 5, vec![]),
            (12, 4, (0..49).map(|at| group(&format!("g{at}"))).collect()),
            (2, 1, vec![group("")]),
            (2, 1, vec![group(&"x".repeat(MAX_WATCHLIST_ID_BYTES + 1))]),
            (2, 1, vec![group("a"), group("a")]),
        ] {
            assert!(check_layout("L1", &watch_grid_layout_with(cols, rows, cells.clone())).is_err(), "{cols} x {rows} {cells:?}");
        }
    }

    fn watch_grid_slots_layout(cols: u8, rows: u8, slots: Option<Vec<Option<String>>>) -> api::LayoutInput {
        let mut grid = serde_json::json!({"cols": cols, "rows": rows});
        if let Some(slots) = slots {
            grid["slots"] = serde_json::to_value(slots).unwrap();
        }
        serde_json::from_value(serde_json::json!({
            "id": "L1", "name": "칸", "sync": {}, "placement": {}, "revision": 1,
            "windows": [
                {"id": "c1", "link": null, "kind": "chart", "symbol": "005930", "venue": "krx", "period": "D", "chartSettings": {}},
                {"id": "w1", "link": null, "kind": "watchlist", "grid": grid},
            ],
        }))
        .unwrap()
    }

    #[test]
    fn watchlist_grid_slots_normalize_and_validate() {
        let slot = |id: &str| Some(id.to_owned());
        let valid = watch_grid_slots_layout(2, 2, Some(vec![slot("l1"), None, slot("l2"), None, None]));
        assert!(check_layout("L1", &valid).is_ok());
        let WindowContent::Watchlist { grid: Some(trimmed), .. } = &valid.windows[1].content else { panic!() };
        assert_eq!(trimmed.slots, Some(vec![slot("l1"), None, slot("l2")]));
        assert!(trimmed.cells.is_empty());

        let emptied = watch_grid_slots_layout(1, 1, Some(vec![None, None]));
        assert!(check_layout("L1", &emptied).is_ok());
        let WindowContent::Watchlist { grid: Some(kept), .. } = &emptied.windows[1].content else { panic!() };
        assert_eq!(kept.slots, Some(vec![]));

        let legacy_default = watch_grid_slots_layout(1, 1, None);
        assert!(matches!(legacy_default.windows[1].content, WindowContent::Watchlist { grid: None, .. }));

        let forty_eight: Vec<Option<String>> = (0..48).map(|at| slot(&format!("l{at}"))).collect();
        assert!(check_layout("L1", &watch_grid_slots_layout(12, 4, Some(forty_eight))).is_ok());

        for bad_slots in [
            (0..49).map(|at| slot(&format!("l{at}"))).collect::<Vec<_>>(),
            vec![slot("")],
            vec![slot(&"x".repeat(MAX_WATCHLIST_ID_BYTES + 1))],
            vec![slot("a"), None, slot("a")],
        ] {
            assert!(check_layout("L1", &watch_grid_slots_layout(2, 2, Some(bad_slots.clone()))).is_err(), "{bad_slots:?}");
        }
    }

    fn tape_grid_settings(cols: u8, rows: u8, cells: Vec<Option<api::TapeMatrixCell>>) -> api::TapeMatrixSettings {
        api::TapeMatrixSettings { grid: Some(api::TapeMatrixGrid { cols, rows, cells }), ..Default::default() }
    }

    #[test]
    fn tape_matrix_grid_keeps_its_wire_shape() {
        let wire = serde_json::json!({
            "id": "tm1", "link": null, "kind": "tape_matrix",
            "grid": {"cols": 3, "rows": 2, "cells": [
                {"symbol": "005930", "venue": "nxt"}, null, {"symbol": "005930"}
            ]}
        });
        let window: api::LayoutWindow = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(
            window.content,
            WindowContent::TapeMatrix(tape_grid_settings(3, 2, vec![tape_cell("005930", Some(api::Venue::Nxt)), None, tape_cell("005930", None)]))
        );
        assert_eq!(serde_json::to_value(&window).unwrap(), wire);
    }

    #[test]
    fn tape_matrix_grid_accepts_empty_cells_duplicates_venues_and_hidden_cells() {
        let accepted = [
            tape_grid_settings(1, 1, vec![]),
            tape_grid_settings(10, 5, vec![None; 50]),
            tape_grid_settings(2, 2, vec![tape_cell("005930", None), None, tape_cell("005930", Some(api::Venue::Krx)), tape_cell("005930", Some(api::Venue::Nxt))]),
            tape_grid_settings(1, 1, vec![tape_cell("005930", None), tape_cell("000660", None), None, tape_cell("035720", Some(api::Venue::Combined))]),
        ];
        for settings in accepted {
            assert!(check_layout("L1", &tape_matrix_layout_with(settings.clone())).is_ok(), "{settings:?}");
        }
        let fifty: Vec<_> = (0..50).map(|i| tape_cell(&format!("{:06}", 100_000 + i), None)).collect();
        assert!(check_layout("L1", &tape_matrix_layout_with(tape_grid_settings(10, 5, fifty))).is_ok());
    }

    #[test]
    fn tape_matrix_grid_refuses_bad_sizes_and_symbols() {
        let fifty_one: Vec<_> = (0..51).map(|i| tape_cell(&format!("{:06}", 100_000 + i), None)).collect();
        let refused = [
            tape_grid_settings(0, 2, vec![]),
            tape_grid_settings(11, 2, vec![]),
            tape_grid_settings(2, 0, vec![]),
            tape_grid_settings(2, 6, vec![]),
            tape_grid_settings(10, 5, fifty_one),
            tape_grid_settings(2, 2, vec![tape_cell("IDX:001", None)]),
            tape_grid_settings(2, 2, vec![None, tape_cell("BAD", None)]),
            tape_grid_settings(2, 2, vec![tape_cell("", None)]),
        ];
        for settings in refused {
            assert!(check_layout("L1", &tape_matrix_layout_with(settings.clone())).is_err(), "{settings:?}");
        }
        let unknown_venue = serde_json::json!({
            "id": "tm1", "link": null, "kind": "tape_matrix",
            "grid": {"cols": 2, "rows": 2, "cells": [{"symbol": "005930", "venue": "bogus"}]}
        });
        assert!(serde_json::from_value::<api::LayoutWindow>(unknown_venue).is_err());
    }

    #[test]
    fn tape_matrix_legacy_fields_still_validate_beside_a_grid() {
        let legacy = api::TapeMatrixSettings {
            symbols: Some(vec![api::SymbolCode("005930".into()), api::SymbolCode("000660".into())]),
            cols: Some(api::TapeMatrixCols::Four),
            depth: Some(api::TapeMatrixDepth::Ten),
            ..Default::default()
        };
        assert!(check_layout("L1", &tape_matrix_layout_with(legacy)).is_ok());
        let legacy_duplicate = api::TapeMatrixSettings {
            symbols: Some(vec![api::SymbolCode("005930".into()), api::SymbolCode("005930".into())]),
            ..tape_grid_settings(2, 2, vec![tape_cell("005930", None)])
        };
        assert!(check_layout("L1", &tape_matrix_layout_with(legacy_duplicate)).is_err());
    }
}
