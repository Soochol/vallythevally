use std::collections::HashSet;

use serde_json::{Map, Value};
use setup::{MAX_STORED_WATCH_GROUPS, MAX_WATCHLIST_ID_BYTES};

use crate::api::{self, IndexIntradayView, InvestorView, NewsScope, WatchGrid, WatchView, WindowContent};
use crate::setup_documents::{MAX_SCREEN_ID_BYTES, Refusal, invalid, subject};
use crate::userdata::wire_name;

pub(crate) struct StoredWindow {
    pub(crate) kind: String,
    pub(crate) state: String,
}

impl StoredWindow {
    pub(crate) fn of(content: &WindowContent) -> Self {
        let mut fields = match serde_json::to_value(normalized(content.clone())) {
            Ok(Value::Object(fields)) => fields,
            other => unreachable!("창 내용은 객체로 직렬화된다: {other:?}"),
        };
        let kind = match fields.remove("kind") {
            Some(Value::String(kind)) => kind,
            other => unreachable!("창 내용은 kind 문자열로 갈린다: {other:?}"),
        };
        Self { kind, state: Value::Object(fields).to_string() }
    }

    pub(crate) fn content(&self) -> Result<WindowContent, serde_json::Error> {
        let mut fields: Map<String, Value> = serde_json::from_str(&self.state)?;
        fields.insert("kind".into(), Value::String(self.kind.clone()));
        serde_json::from_value(Value::Object(fields)).map(normalized)
    }
}

fn normalized(content: WindowContent) -> WindowContent {
    match content {
        WindowContent::Watchlist { list, view, grid } => WindowContent::Watchlist { list, view: view.and_then(WatchView::normalized), grid: grid.and_then(WatchGrid::normalized) },
        WindowContent::IndexIntraday { series, view } => {
            WindowContent::IndexIntraday { series: series.map(|items| api::dedup_index_series(&items)), view: view.and_then(IndexIntradayView::normalized) }
        }
        WindowContent::Investors { view } => WindowContent::Investors { view: view.and_then(InvestorView::normalized) },
        WindowContent::News { scope, graph } => WindowContent::News { scope: scope.and_then(NewsScope::normalized), graph: graph.filter(|on| *on) },
        WindowContent::TapeMatrix(settings) => WindowContent::TapeMatrix(settings.normalized()),
        other => other,
    }
}

pub(crate) fn check(window_id: &str, content: &WindowContent) -> Result<(), Refusal> {
    match content {
        WindowContent::Trades { symbol, .. }
        | WindowContent::Book { symbol }
        | WindowContent::Program { symbol, .. }
        | WindowContent::Brokers { symbol, .. }
        | WindowContent::Order { symbol, .. }
        | WindowContent::PreMarket { symbol } => check_pinned_symbol(window_id, symbol),
        WindowContent::Watchlist { list, grid, .. } => {
            check_id_len(window_id, "관심종목 목록 id", list.as_deref(), MAX_WATCHLIST_ID_BYTES)?;
            grid.as_ref().map_or(Ok(()), |grid| check_watch_grid(window_id, grid))
        }
        WindowContent::Screener { screen } => check_id_len(window_id, "조건식 id", screen.as_deref(), MAX_SCREEN_ID_BYTES),
        WindowContent::Similar { last_ref, .. } => check_similar_ref(window_id, last_ref),
        WindowContent::IndexIntraday { series, view } => check_index_intraday(window_id, series, view),
        WindowContent::TapeMatrix(settings) => check_tape_matrix(window_id, settings),
        WindowContent::Chart { chart_settings, .. } => api::validate_chart_day_levels(chart_settings)
            .map_err(|reason| invalid(format!("창 {window_id}의 당일·전일 가격선 설정이 올바르지 않습니다: {reason}"))),
        WindowContent::Ranking { .. }
        | WindowContent::Themes
        | WindowContent::Whale
        | WindowContent::Investors { .. }
        | WindowContent::News { .. }
        | WindowContent::NormalOrder => Ok(()),
    }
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
            return Err(invalid(format!("창 {window_id}의 지수 목록에 {} 두 번 있습니다", subject(&wire_name(dup)))));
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
            return Err(invalid(format!("창 {window_id}의 호가 미니 그리드 종목에 {} 두 번 있습니다", subject(&code.0))));
        }
    }
    Ok(())
}
