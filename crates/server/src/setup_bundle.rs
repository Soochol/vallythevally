use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::middleware;
use axum::response::Json;
use axum::routing::{get, put};
use domain::Symbol;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use setup::{BUNDLE_LIMIT, Bundle, Document, DocumentKind, FORMAT_VERSION, MAX_CUSTOM_INDICATORS, SINGLETON_ID};

use crate::api::{ApiErrorCode, HeatmapThemes, Layout, LayoutInput, Revision, Screens, UiState, Watchlists, migrate_legacy_watchlists};
use crate::custom_indicators::{self, CustomIndicator, check_custom_indicator, limit_reached_message};
use crate::db::AppDb;
use crate::drawing_api::{Drawing, DrawingInput};
use crate::drawings::{self, DrawingError};
use crate::http::{ApiFailure, AppState};
use crate::similar_patterns::{self, SimilarPattern, check_similar_pattern};
use crate::strategies::{self, Strategy, check_strategy};
use crate::setup_documents::{check_drawing, check_heatmap_themes, check_layout_input, check_nxt_traded, check_screens, check_watchlists};
use crate::user_routes::read_json;
use crate::userdata::{self, StoreError};

pub fn routes(state: Arc<AppState>) -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/setup/export", get(export))
        .route("/api/setup/import", put(import))
        .layer(middleware::from_fn_with_state(state, crate::write_guard::guard_writes))
}

struct Setup {
    watchlists: Watchlists,
    screens: Screens,
    ui_state: UiState,
    ui_state_revision: Revision,
    layouts: Vec<Layout>,
    drawings: Vec<Drawing>,
    heatmap_themes: HeatmapThemes,
    strategies: Vec<Strategy>,
    similar_patterns: Vec<SimilarPattern>,
    custom_indicators: Vec<CustomIndicator>,
}

fn live(kind: DocumentKind, id: &str, revision: Revision, mut body: Value) -> Document {
    if let Value::Object(fields) = &mut body {
        fields.remove("revision");
    }
    Document { kind, id: id.to_owned(), revision: revision.0, deleted: false, body: Some(body) }
}

fn json_of(value: &impl Serialize) -> Value {
    serde_json::to_value(value).expect("셋업 자료는 언제나 직렬화된다")
}

impl Setup {
    async fn read(db: &AppDb) -> Result<Setup, StoreError> {
        let mut tx = db.read().begin().await?;
        Setup::read_in(&mut tx).await
    }

    async fn read_in(tx: &mut sqlx::SqliteConnection) -> Result<Setup, StoreError> {
        let watchlists = userdata::get_watchlists_in(tx).await?;
        let screens = userdata::get_screens_in(tx).await?;
        let ui_state = userdata::get_ui_state_in(tx).await?;
        let ui_state_revision = Revision(ui_state.0.get("revision").and_then(Value::as_i64).expect("저장된 화면 상태에는 revision이 있다"));
        let mut layouts = Vec::new();
        for summary in userdata::list_layouts_in(tx).await? {
            layouts.push(userdata::get_layout_in(tx, &summary.id).await?);
        }
        let drawings = drawings::list_all_drawings_in(tx).await?;
        let heatmap_themes = userdata::get_heatmap_themes_in(tx).await?;
        let strategies = strategies::list_all_strategies_in(tx).await?;
        let similar_patterns = similar_patterns::list_all_similar_patterns_in(tx).await?;
        let custom_indicators = custom_indicators::list_all_custom_indicators_in(tx).await?;
        Ok(Setup { watchlists, screens, ui_state, ui_state_revision, layouts, drawings, heatmap_themes, strategies, similar_patterns, custom_indicators })
    }

    fn into_bundle(self) -> Bundle {
        let mut documents = vec![
            live(DocumentKind::Watchlists, SINGLETON_ID, self.watchlists.revision, json_of(&self.watchlists)),
            live(DocumentKind::Screens, SINGLETON_ID, self.screens.revision, json_of(&self.screens)),
            live(DocumentKind::UiState, SINGLETON_ID, self.ui_state_revision, json_of(&self.ui_state)),
            live(DocumentKind::HeatmapThemes, SINGLETON_ID, self.heatmap_themes.revision, json_of(&self.heatmap_themes)),
        ];
        documents.extend(self.layouts.iter().map(|layout| live(DocumentKind::Layout, &layout.id, layout.revision, json_of(layout))));
        documents.extend(self.drawings.iter().map(|drawing| live(DocumentKind::Drawing, &drawing.id, drawing.revision, json_of(drawing))));
        documents.extend(self.strategies.iter().map(|strategy| live(DocumentKind::Strategy, &strategy.id, strategy.revision, json_of(strategy))));
        documents.extend(self.similar_patterns.iter().map(|pattern| {
            let body = similar_patterns::serialize_without_revision(pattern).expect("유사 패턴은 언제나 직렬화된다");
            Document { kind: DocumentKind::SimilarPattern, id: pattern.id.clone(), revision: pattern.revision.0, deleted: false, body: Some(body) }
        }));
        documents.extend(self.custom_indicators.iter().map(|indicator| live(DocumentKind::CustomIndicator, &indicator.id, indicator.revision, json_of(indicator))));
        Bundle { version: FORMAT_VERSION, documents }
    }
}

async fn export(State(st): State<Arc<AppState>>) -> Result<Json<Bundle>, ApiFailure> {
    let bundle = Setup::read(&st.db).await?.into_bundle();
    bundle.check().map_err(|e| {
        tracing::error!(error = %e, "내보낼 셋업이 형식에 맞지 않습니다");
        ApiFailure::new(ApiErrorCode::Internal, format!("셋업을 내보내지 못했습니다: {e}"))
    })?;
    Ok(Json(bundle))
}

fn refused(document: &Document, why: impl std::fmt::Display) -> ApiFailure {
    ApiFailure::bad_request(format!("문서 {} {:?}: {why}", document.kind.wire_name(), document.id))
}

fn typed<T: DeserializeOwned>(document: &Document) -> Result<T, ApiFailure> {
    let Some(Value::Object(fields)) = &document.body else {
        return Err(refused(document, "본문은 JSON 객체여야 합니다"));
    };
    let mut fields: Map<String, Value> = fields.clone();
    fields.insert("revision".into(), json!(document.revision));
    serde_json::from_value(Value::Object(fields)).map_err(|e| refused(document, format!("본문의 JSON이 틀렸습니다: {e}")))
}

const RETIRED_WINDOW_KINDS: [&str; 4] = ["objects", "indicators", "portfolio", "scanner"];

fn without_retired_windows(document: &Document) -> Document {
    let mut document = document.clone();
    if let Some(Value::Object(fields)) = &mut document.body
        && let Some(Value::Array(windows)) = fields.get_mut("windows")
    {
        windows.retain(|window| !window.get("kind").and_then(Value::as_str).is_some_and(|kind| RETIRED_WINDOW_KINDS.contains(&kind)));
    }
    document
}

struct Checked {
    setup: Setup,
    nxt: Vec<Symbol>,
}

enum Parsed {
    Watchlists(Watchlists),
    Screens(Screens),
    UiState(UiState, Revision),
    Layout(Layout, Vec<Symbol>),
    Drawing(Drawing),
    HeatmapThemes(HeatmapThemes),
    Strategy(Strategy),
    SimilarPattern(SimilarPattern),
    CustomIndicator(CustomIndicator),
}

fn parse_document(document: &Document) -> Result<Parsed, ApiFailure> {
    match document.kind {
        DocumentKind::Watchlists => {
            let mut watchlists: Watchlists = typed(document)?;
            migrate_legacy_watchlists(&mut watchlists);
            check_watchlists(&watchlists).map_err(|e| refused(document, e.reason()))?;
            Ok(Parsed::Watchlists(watchlists))
        }
        DocumentKind::Screens => {
            let screens: Screens = typed(document)?;
            check_screens(&screens).map_err(|e| refused(document, e.reason()))?;
            Ok(Parsed::Screens(screens))
        }
        DocumentKind::UiState => {
            let Some(Value::Object(fields)) = &document.body else {
                return Err(refused(document, "본문은 JSON 객체여야 합니다"));
            };
            Ok(Parsed::UiState(UiState(fields.clone()), Revision(document.revision)))
        }
        DocumentKind::Layout => {
            let layout: Layout = typed(&without_retired_windows(document))?;
            let input = layout_input(&layout);
            let nxt = check_layout_input(&document.id, &input).map_err(|e| refused(document, e.reason()))?;
            Ok(Parsed::Layout(layout, nxt))
        }
        DocumentKind::Drawing => {
            let drawing: Drawing = typed(document)?;
            check_drawing(&document.id, &drawing_input(&drawing)).map_err(|e| refused(document, e.reason()))?;
            Ok(Parsed::Drawing(drawing))
        }
        DocumentKind::HeatmapThemes => {
            let themes: HeatmapThemes = typed(document)?;
            check_heatmap_themes(&themes).map_err(|e| refused(document, e.reason()))?;
            Ok(Parsed::HeatmapThemes(themes))
        }
        DocumentKind::Strategy => {
            let strategy: Strategy = typed(document)?;
            check_strategy(&document.id, &strategy.input()).map_err(|e| refused(document, e.reason()))?;
            Ok(Parsed::Strategy(strategy))
        }
        DocumentKind::SimilarPattern => {
            let pattern: SimilarPattern = typed(document)?;
            check_similar_pattern(&document.id, &pattern.input()).map_err(|e| refused(document, e.reason()))?;
            Ok(Parsed::SimilarPattern(pattern))
        }
        DocumentKind::CustomIndicator => {
            let indicator: CustomIndicator = typed(document)?;
            check_custom_indicator(&document.id, &indicator.input()).map_err(|e| refused(document, e.reason()))?;
            Ok(Parsed::CustomIndicator(indicator))
        }
    }
}

fn layout_input(layout: &Layout) -> LayoutInput {
    LayoutInput { id: layout.id.clone(), name: layout.name.clone(), sync: layout.sync, windows: layout.windows.clone(), placement: layout.placement.clone(), revision: layout.revision }
}

fn check_bundle(bundle: &Bundle) -> Result<Checked, ApiFailure> {
    bundle.check().map_err(|e| ApiFailure::bad_request(e.to_string()))?;
    if let Some(deleted) = bundle.documents.iter().find(|d| d.deleted) {
        return Err(refused(deleted, "삭제 문서는 아직 가져오지 않습니다"));
    }
    let mut watchlists = None;
    let mut screens = None;
    let mut ui_state = None;
    let mut layouts = Vec::new();
    let mut nxt = Vec::new();
    let mut drawings = Vec::new();
    let mut heatmap_themes = HeatmapThemes { themes: Vec::new(), revision: Revision(0) };
    let mut strategies = Vec::new();
    let mut similar_patterns = Vec::new();
    let mut custom_indicators = Vec::new();
    for document in &bundle.documents {
        match parse_document(document)? {
            Parsed::Watchlists(parsed) => watchlists = Some(parsed),
            Parsed::Screens(parsed) => screens = Some(parsed),
            Parsed::UiState(state, revision) => ui_state = Some((state, revision)),
            Parsed::Layout(layout, symbols) => {
                nxt.extend(symbols);
                layouts.push(layout);
            }
            Parsed::Drawing(drawing) => drawings.push(drawing),
            Parsed::HeatmapThemes(parsed) => heatmap_themes = parsed,
            Parsed::Strategy(strategy) => strategies.push(strategy),
            Parsed::SimilarPattern(pattern) => similar_patterns.push(pattern),
            Parsed::CustomIndicator(indicator) => custom_indicators.push(indicator),
        }
    }
    let watchlists = watchlists.ok_or_else(|| ApiFailure::bad_request(format!("묶음에 {} 문서가 없습니다", DocumentKind::Watchlists.wire_name())))?;
    let screens = screens.ok_or_else(|| ApiFailure::bad_request(format!("묶음에 {} 문서가 없습니다", DocumentKind::Screens.wire_name())))?;
    let (ui_state, ui_state_revision) = ui_state.ok_or_else(|| ApiFailure::bad_request(format!("묶음에 {} 문서가 없습니다", DocumentKind::UiState.wire_name())))?;
    if layouts.is_empty() {
        return Err(ApiFailure::bad_request("묶음에 layout 문서가 하나도 없습니다"));
    }
    if custom_indicators.len() > MAX_CUSTOM_INDICATORS {
        return Err(ApiFailure::bad_request(limit_reached_message()));
    }
    Ok(Checked { setup: Setup { watchlists, screens, ui_state, ui_state_revision, layouts, drawings, heatmap_themes, strategies, similar_patterns, custom_indicators }, nxt })
}

fn drawing_input(d: &Drawing) -> DrawingInput {
    DrawingInput {
        id: d.id.clone(),
        symbol: d.symbol.clone(),
        tool: d.tool,
        points: d.points.clone(),
        text: d.text.clone(),
        style: d.style.clone(),
        locked: d.locked,
        hidden: d.hidden,
        periods: d.periods.clone(),
        z: d.z,
        group: d.group.clone(),
        scope: d.scope.clone(),
        panel: d.panel.clone(),
        revision: d.revision,
    }
}

fn store_failure(kind: DocumentKind, id: &str, error: impl Into<StoreFault>) -> ApiFailure {
    match error.into() {
        StoreFault::Rejected(why) => ApiFailure::bad_request(format!("문서 {} {id:?}: {why}", kind.wire_name())),
        StoreFault::Failed(e) => e.into(),
    }
}

enum StoreFault {
    Rejected(String),
    Failed(StoreError),
}

impl From<StoreError> for StoreFault {
    fn from(e: StoreError) -> Self {
        match e {
            StoreError::Conflict(why) => StoreFault::Rejected(why),
            other => StoreFault::Failed(other),
        }
    }
}

impl From<DrawingError> for StoreFault {
    fn from(e: DrawingError) -> Self {
        match e {
            DrawingError::MissingScope(why) => StoreFault::Rejected(why),
            DrawingError::Store(e) => e.into(),
        }
    }
}

async fn replace_all(db: &AppDb, setup: &Setup) -> Result<(), ApiFailure> {
    let internal = |e: sqlx::Error| ApiFailure::from(StoreError::from(e));
    let mut tx = db.begin_write().await.map_err(internal)?;
    replace_all_in(&mut tx, setup).await?;
    tx.commit().await.map_err(internal)?;
    Ok(())
}

async fn replace_all_in(tx: &mut sqlx::Transaction<'static, sqlx::Sqlite>, setup: &Setup) -> Result<(), ApiFailure> {
    let internal = |e: sqlx::Error| ApiFailure::from(StoreError::from(e));
    sqlx::query("DELETE FROM strategies").execute(&mut **tx).await.map_err(internal)?;
    sqlx::query("DELETE FROM similar_patterns").execute(&mut **tx).await.map_err(internal)?;
    sqlx::query("DELETE FROM custom_indicators").execute(&mut **tx).await.map_err(internal)?;
    sqlx::query("DELETE FROM drawings").execute(&mut **tx).await.map_err(internal)?;
    sqlx::query("DELETE FROM layouts").execute(&mut **tx).await.map_err(internal)?;
    userdata::store_watchlists(tx, &setup.watchlists).await.map_err(|e| store_failure(DocumentKind::Watchlists, SINGLETON_ID, e))?;
    userdata::store_screens(tx, &setup.screens).await.map_err(|e| store_failure(DocumentKind::Screens, SINGLETON_ID, e))?;
    userdata::store_ui_state(tx, &setup.ui_state, setup.ui_state_revision).await.map_err(|e| store_failure(DocumentKind::UiState, SINGLETON_ID, e))?;
    userdata::store_heatmap_themes(tx, &setup.heatmap_themes).await.map_err(|e| store_failure(DocumentKind::HeatmapThemes, SINGLETON_ID, e))?;
    for layout in &setup.layouts {
        userdata::store_layout(tx, &layout_input(layout), layout.updated_at).await.map_err(|e| store_failure(DocumentKind::Layout, &layout.id, e))?;
    }
    for drawing in &setup.drawings {
        drawings::store_drawing(tx, &drawing_input(drawing), drawing.updated_at).await.map_err(|e| store_failure(DocumentKind::Drawing, &drawing.id, e))?;
    }
    for strategy in &setup.strategies {
        strategies::store_strategy(tx, &strategy.input(), strategy.updated_at).await.map_err(|e| store_failure(DocumentKind::Strategy, &strategy.id, e))?;
    }
    for pattern in &setup.similar_patterns {
        similar_patterns::store_similar_pattern(tx, &pattern.input(), pattern.updated_at).await.map_err(|e| store_failure(DocumentKind::SimilarPattern, &pattern.id, e))?;
    }
    for indicator in &setup.custom_indicators {
        custom_indicators::store_custom_indicator(tx, &indicator.input(), indicator.updated_at).await.map_err(|e| store_failure(DocumentKind::CustomIndicator, &indicator.id, e))?;
    }
    Ok(())
}

async fn import(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<Value>, ApiFailure> {
    let mut raw: Value = read_json(body, BUNDLE_LIMIT, "셋업 묶음").await?;
    if let Some(documents) = raw.get_mut("documents").and_then(Value::as_array_mut) {
        documents.retain(|doc| doc.get("kind").and_then(Value::as_str) != Some("journal"));
    }
    let bundle: Bundle = serde_json::from_value(raw).map_err(|e| ApiFailure::bad_request(format!("셋업 묶음 형식이 맞지 않습니다: {e}")))?;
    let Checked { setup, nxt } = check_bundle(&bundle)?;
    check_nxt_traded(&st, &nxt).await??;
    replace_all(&st.db, &setup).await?;
    tracing::info!(documents = bundle.documents.len(), "셋업 묶음을 가져왔습니다");
    Ok(Json(json!({ "documents": bundle.documents.len() })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_watchlists_document_migrates_colors_and_icons_on_parse() {
        let document = Document {
            kind: DocumentKind::Watchlists,
            id: SINGLETON_ID.to_owned(),
            revision: 5,
            deleted: false,
            body: Some(json!({
                "lists": [{
                    "id": "W1",
                    "name": "기본",
                    "symbols": ["005930"],
                    "groups": [
                        {"id": "G1", "name": "반도체", "icon": "chip", "color": "purple", "symbols": ["005930"]},
                        {"id": "G2", "name": "전력", "icon": "bolt", "color": "yellow", "symbols": []},
                        {"id": "G3", "name": "배터리", "icon": "battery", "color": "orange", "symbols": []},
                        {"id": "G4", "name": "바이오", "icon": "flask", "color": "green", "symbols": []},
                        {"id": "G5", "name": "금융", "icon": "coin", "color": "teal", "symbols": []},
                        {"id": "G6", "name": "관심", "icon": "star", "color": "pink", "symbols": []},
                        {"id": "G7", "name": "기타", "icon": "flag", "color": "gray", "symbols": []},
                    ]
                }],
                "version": 3
            })),
        };
        let Parsed::Watchlists(parsed) = parse_document(&document).unwrap() else {
            panic!("watchlists 문서를 기대했습니다");
        };
        let got: Vec<_> = parsed.lists[0]
            .groups
            .iter()
            .map(|g| (g.id.as_str(), g.icon.as_deref(), g.color.as_deref()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("G1", Some("cpu"), Some("#6D4EBF")),
                ("G2", Some("zap"), Some("#776100")),
                ("G3", Some("battery-full"), Some("#A44700")),
                ("G4", Some("flask-conical"), Some("#00723A")),
                ("G5", Some("coins"), Some("#007061")),
                ("G6", Some("star"), Some("#A63685")),
                ("G7", Some("flag"), Some("#6F7378")),
            ]
        );
    }
}
