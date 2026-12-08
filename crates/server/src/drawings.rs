use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::{get, put};
use serde::Deserialize;
use sqlx::Row;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteRow;

use crate::api::{Revision, SymbolCode, UnixSeconds, WindowId};
use crate::db::AppDb;
use crate::drawing_api::{Drawing, DrawingInput, DrawingScope};
use crate::http::{ApiFailure, AppState};
use crate::setup_documents::check_drawing;
use crate::user_routes::{parse_symbol, read_json};
use setup::{DocumentKind, JSON_LIMIT};
use crate::sync_log;
use crate::userdata::{StoreError, check_newer, corrupt, from_wire_name, wire_name};

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/drawings", get(list_drawings))
        .route("/api/drawings/{id}", put(put_drawing).delete(delete_drawing))
}

#[derive(Debug)]
pub enum DrawingError {
    MissingScope(String),
    Store(StoreError),
}

impl From<StoreError> for DrawingError {
    fn from(e: StoreError) -> Self {
        DrawingError::Store(e)
    }
}

impl From<sqlx::Error> for DrawingError {
    fn from(e: sqlx::Error) -> Self {
        DrawingError::Store(e.into())
    }
}

impl From<DrawingError> for ApiFailure {
    fn from(e: DrawingError) -> Self {
        match e {
            DrawingError::MissingScope(m) => ApiFailure::bad_request(m),
            DrawingError::Store(e) => e.into(),
        }
    }
}

fn read_drawing(r: &SqliteRow) -> Result<Drawing, StoreError> {
    let layout_id: Option<String> = r.get("layout_id");
    let window_id: Option<String> = r.get("window_id");
    let scope = match (r.get::<String, _>("scope").as_str(), layout_id, window_id) {
        ("symbol", None, None) => DrawingScope::Symbol,
        ("layout", Some(layout_id), None) => DrawingScope::Layout { layout_id },
        ("cell", Some(layout_id), Some(window_id)) => DrawingScope::Cell { layout_id, window_id: WindowId::try_from(window_id).map_err(|e| corrupt("창 id", e))? },
        (scope, ..) => return Err(corrupt("scope", scope)),
    };
    let periods: Option<String> = r.get("periods");
    let panel: Option<String> = r.get("panel");
    Ok(Drawing {
        id: r.get("id"),
        symbol: SymbolCode(r.get("symbol")),
        tool: from_wire_name("tool", r.get("tool"))?,
        points: serde_json::from_str(r.get("points")).map_err(|e| corrupt("points", e))?,
        text: r.get("text"),
        style: serde_json::from_str(r.get("style")).map_err(|e| corrupt("style", e))?,
        locked: r.get::<i64, _>("locked") == 1,
        hidden: r.get::<i64, _>("hidden") == 1,
        periods: periods.map(|p| serde_json::from_str(&p).map_err(|e| corrupt("periods", e))).transpose()?,
        z: r.get("z"),
        group: r.get("group_name"),
        scope,
        panel: panel.map(|p| serde_json::from_str(&p).map_err(|e| corrupt("panel", e))).transpose()?,
        revision: Revision(r.get("revision")),
        updated_at: UnixSeconds(r.get("updated_at")),
    })
}

pub async fn list_drawings_of(db: &AppDb, symbol: &str) -> Result<Vec<Drawing>, StoreError> {
    let rows = sqlx::query("SELECT * FROM drawings WHERE symbol = ? ORDER BY z, id").bind(symbol).fetch_all(db.read()).await?;
    rows.iter().map(read_drawing).collect()
}

pub(crate) async fn list_all_drawings_in(conn: &mut SqliteConnection) -> Result<Vec<Drawing>, StoreError> {
    let rows = sqlx::query("SELECT * FROM drawings ORDER BY id").fetch_all(conn).await?;
    rows.iter().map(read_drawing).collect()
}

pub async fn upsert_drawing(db: &AppDb, input: DrawingInput, now: UnixSeconds) -> Result<Drawing, DrawingError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM drawings WHERE id = ?").bind(&input.id).fetch_optional(&mut *tx).await?;
    let tombstone = sync_log::tombstone_revision(&mut tx, DocumentKind::Drawing, &input.id).await?;
    check_newer(stored.max(tombstone), input.revision)?;
    store_drawing(&mut tx, &input, now).await?;
    tx.commit().await?;
    Ok(input.saved_at(now))
}

pub(crate) async fn store_drawing(tx: &mut SqliteConnection, input: &DrawingInput, updated_at: UnixSeconds) -> Result<(), DrawingError> {
    let (scope, layout_id, window_id) = match &input.scope {
        DrawingScope::Symbol => ("symbol", None, None),
        DrawingScope::Layout { layout_id } => ("layout", Some(layout_id), None),
        DrawingScope::Cell { layout_id, window_id } => ("cell", Some(layout_id), Some(window_id.as_str())),
    };
    if let Some(layout_id) = layout_id {
        let found: Option<i64> = match window_id {
            None => sqlx::query_scalar("SELECT 1 FROM layouts WHERE id = ?").bind(layout_id).fetch_optional(&mut *tx).await?,
            Some(window_id) => {
                sqlx::query_scalar("SELECT 1 FROM layout_windows WHERE layout_id = ? AND id = ? AND kind = 'chart'")
                    .bind(layout_id)
                    .bind(window_id)
                    .fetch_optional(&mut *tx)
                    .await?
            }
        };
        if found.is_none() {
            return Err(DrawingError::MissingScope(match window_id {
                None => format!("드로잉 범위의 레이아웃이 없습니다: {layout_id}"),
                Some(window_id) => format!("드로잉 범위의 차트 창이 없습니다: 레이아웃 {layout_id}, 창 {window_id}"),
            }));
        }
    }
    sqlx::query(
        "INSERT INTO drawings (id, symbol, tool, points, text, style, locked, hidden, periods, z, group_name, scope, layout_id, window_id, panel, updated_at, revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET symbol = excluded.symbol, tool = excluded.tool, points = excluded.points, text = excluded.text,
                                       style = excluded.style, locked = excluded.locked, hidden = excluded.hidden, periods = excluded.periods,
                                       z = excluded.z, group_name = excluded.group_name, scope = excluded.scope, layout_id = excluded.layout_id,
                                       window_id = excluded.window_id, panel = excluded.panel, updated_at = excluded.updated_at, revision = excluded.revision",
    )
    .bind(&input.id)
    .bind(&input.symbol.0)
    .bind(wire_name(&input.tool))
    .bind(serde_json::to_string(&input.points).expect("점은 언제나 직렬화된다"))
    .bind(&input.text)
    .bind(input.style.to_string())
    .bind(i64::from(input.locked))
    .bind(0_i64)
    .bind(input.periods.as_ref().map(|p| serde_json::to_string(p).expect("봉 주기는 언제나 직렬화된다")))
    .bind(input.z)
    .bind(&input.group)
    .bind(scope)
    .bind(layout_id)
    .bind(window_id)
    .bind(input.panel.as_ref().map(|p| serde_json::to_string(p).expect("패널은 언제나 직렬화된다")))
    .bind(updated_at.0)
    .bind(input.revision.0)
    .execute(&mut *tx)
    .await?;
    sync_log::saved(tx, DocumentKind::Drawing, &input.id, input.revision.0).await?;
    Ok(())
}

pub async fn delete_drawing_by_id(db: &AppDb, id: &str, now: UnixSeconds) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    let removed = sqlx::query("DELETE FROM drawings WHERE id = ?").bind(id).execute(&mut *tx).await?.rows_affected();
    if removed > 0 {
        sync_log::deleted(&mut tx, DocumentKind::Drawing, id, now.millis()).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[derive(Deserialize)]
struct SymbolQuery {
    symbol: Option<String>,
}

async fn list_drawings(State(st): State<Arc<AppState>>, Query(q): Query<SymbolQuery>) -> Result<Json<Vec<Drawing>>, ApiFailure> {
    let code = q.symbol.ok_or_else(|| ApiFailure::bad_request("symbol이 필요합니다"))?;
    parse_symbol(&code)?;
    Ok(Json(list_drawings_of(&st.db, &code).await?))
}

async fn put_drawing(State(st): State<Arc<AppState>>, Path(id): Path<String>, body: Body) -> Result<Json<Drawing>, ApiFailure> {
    let input: DrawingInput = read_json(body, JSON_LIMIT, "드로잉 본문").await?;
    check_drawing(&id, &input)?;
    let now = UnixSeconds(st.clock.now().unix());
    Ok(Json(upsert_drawing(&st.db, input, now).await?))
}

async fn delete_drawing(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<StatusCode, ApiFailure> {
    let now = UnixSeconds(st.clock.now().unix());
    delete_drawing_by_id(&st.db, &id, now).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use axum::http::Request;
    use http_body_util::BodyExt;
    use serde_json::{Value, json};
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use tower::ServiceExt;

    use super::*;
    use crate::api::{ChartFeed, LayoutInput, LayoutSync, LayoutWindow, Period, WindowContent};
    use crate::app::{ApplicationInputs, application};
    use crate::clock::{Clock, kst};
    use crate::config::Secret;
    use crate::drawing_api::{DrawingPanel, DrawingPoint, DrawingTool, IndicatorKindName, ScaleDomainName};
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::FakeTransport;
    use crate::kiwoom::stream::KiwoomStream;
    use crate::market_source::stream::StreamEvent;
    use crate::symbols::SymbolDirectory;
    use crate::userdata;

    const DEFAULT_ID: &str = "01900000-0000-7000-8000-000000000001";

    fn window_id(id: &str) -> WindowId {
        WindowId::try_from(id.to_owned()).unwrap()
    }

    fn chart_window(id: &str) -> LayoutWindow {
        let content = WindowContent::Chart { feed: ChartFeed(domain::Feed::Stock(domain::StockCode::parse("005930").unwrap(), domain::Venue::Krx)), period: Period::Day, chart_settings: json!({}) };
        LayoutWindow { id: window_id(id), link: None, content }
    }

    fn layout(id: &str, windows: Vec<LayoutWindow>, revision: i64) -> LayoutInput {
        LayoutInput { id: id.into(), name: id.into(), sync: LayoutSync { crosshair: true, scroll: true, crosshair_scope: Default::default() }, windows, placement: serde_json::Map::new(), revision: Revision(revision) }
    }

    fn cell(layout_id: &str, window: &str) -> DrawingScope {
        DrawingScope::Cell { layout_id: layout_id.into(), window_id: window_id(window) }
    }

    fn rsi_panel() -> DrawingPanel {
        DrawingPanel {
            indicator: IndicatorKindName::try_from("rsi".to_owned()).unwrap(),
            scale: ScaleDomainName::try_from("bound_0_100".to_owned()).unwrap(),
            indicator_id: Some("rsi-1".to_owned()),
        }
    }

    fn input(id: &str, symbol: &str, z: f64, scope: DrawingScope, revision: i64) -> DrawingInput {
        DrawingInput {
            id: id.into(),
            symbol: SymbolCode(symbol.into()),
            tool: DrawingTool::Trendline,
            points: vec![DrawingPoint { t: UnixSeconds(1_794_100_000), price: 193_400.5 }, DrawingPoint { t: UnixSeconds(1_794_200_000), price: 201_500.0 }],
            text: Some("목표".into()),
            style: json!({"v": 1, "line": {"color": "$draw", "width": 2}, "future": [1]}),
            locked: true,
            hidden: false,
            periods: Some(vec![Period::Day, Period::M5]),
            z,
            group: Some("그룹 1".into()),
            scope,
            panel: None,
            revision: Revision(revision),
        }
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn drawings_round_trip_every_field_and_list_by_z_within_one_symbol(_: SqlitePoolOptions, opts: SqliteConnectOptions) {
        let db = AppDb::connect(opts).await.unwrap();
        let top = upsert_drawing(&db, DrawingInput { panel: Some(rsi_panel()), ..input("A", "005930", 2.5, DrawingScope::Symbol, 1) }, UnixSeconds(100)).await.unwrap();
        let bottom = upsert_drawing(&db, DrawingInput { group: None, periods: None, text: None, ..input("B", "005930", -1.0, cell(DEFAULT_ID, "cell-0"), 1) }, UnixSeconds(200)).await.unwrap();
        let layout = DrawingScope::Layout { layout_id: DEFAULT_ID.into() };
        upsert_drawing(&db, input("C", "000660", 0.0, layout.clone(), 1), UnixSeconds(300)).await.unwrap();
        let listed = list_drawings_of(&db, "005930").await.unwrap();
        assert_eq!(listed, [bottom.clone(), top.clone()], "z 오름차순, 다른 종목은 빠진다");
        assert_eq!((&listed[0].panel, &listed[1].panel), (&None, &Some(rsi_panel())));
        assert_eq!(top.updated_at, UnixSeconds(100));

        let moved = upsert_drawing(&db, DrawingInput { z: 9.0, locked: false, panel: None, ..input("A", "005930", 0.0, layout, 2) }, UnixSeconds(400)).await.unwrap();
        let listed = list_drawings_of(&db, "005930").await.unwrap();
        assert_eq!(listed.last(), Some(&moved), "같은 id는 바꾼다");
        assert_eq!(listed.last().unwrap().panel, None);
        assert_eq!(listed.len(), 2);
        assert!(list_drawings_of(&db, "IDX:001").await.unwrap().is_empty());
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn older_or_equal_revision_never_overwrites_and_delete_is_idempotent(_: SqlitePoolOptions, opts: SqliteConnectOptions) {
        let db = AppDb::connect(opts).await.unwrap();
        let saved = upsert_drawing(&db, input("A", "005930", 1.0, DrawingScope::Symbol, 20), UnixSeconds(1)).await.unwrap();
        for stale in [19, 20] {
            let err = upsert_drawing(&db, input("A", "005930", 5.0, DrawingScope::Symbol, stale), UnixSeconds(2)).await.unwrap_err();
            assert!(matches!(err, DrawingError::Store(StoreError::Stale(Revision(20)))), "{stale}: {err:?}");
        }
        assert_eq!(list_drawings_of(&db, "005930").await.unwrap(), [saved]);

        delete_drawing_by_id(&db, "A", UnixSeconds(1)).await.unwrap();
        delete_drawing_by_id(&db, "A", UnixSeconds(1)).await.unwrap();
        delete_drawing_by_id(&db, "never", UnixSeconds(1)).await.unwrap();
        assert!(list_drawings_of(&db, "005930").await.unwrap().is_empty());
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn a_drawing_save_and_delete_share_a_transaction_with_their_sync_record(_: SqlitePoolOptions, opts: SqliteConnectOptions) {
        let db = AppDb::connect(opts).await.unwrap();
        let record = |db: AppDb| async move { sqlx::query_as::<_, (i64, i64)>("SELECT revision, deleted FROM sync_documents WHERE kind = 'drawing' AND id = 'A'").fetch_optional(db.read()).await.unwrap() };
        upsert_drawing(&db, input("A", "005930", 1.0, DrawingScope::Symbol, 10), UnixSeconds(1)).await.unwrap();
        assert_eq!(record(db.clone()).await, Some((10, 0)));
        delete_drawing_by_id(&db, "never", UnixSeconds(2)).await.unwrap();
        assert!(sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sync_documents WHERE id = 'never'").fetch_one(db.read()).await.unwrap() == 0, "없던 드로잉은 삭제 표시를 남기지 않는다");
        delete_drawing_by_id(&db, "A", UnixSeconds(1_800_000_000)).await.unwrap();
        assert_eq!(record(db.clone()).await, Some((1_800_000_000_000, 1)));
        let err = upsert_drawing(&db, input("A", "005930", 1.0, DrawingScope::Symbol, 10), UnixSeconds(3)).await.unwrap_err();
        assert!(matches!(err, DrawingError::Store(StoreError::Stale(_))), "{err:?}");

        upsert_drawing(&db, input("A", "005930", 1.0, DrawingScope::Symbol, 1_800_000_000_001), UnixSeconds(4)).await.unwrap();
        crate::sync_log::break_for_test(&db).await;
        assert!(upsert_drawing(&db, input("A", "005930", 9.0, DrawingScope::Symbol, 1_800_000_000_002), UnixSeconds(5)).await.is_err());
        assert!(delete_drawing_by_id(&db, "A", UnixSeconds(6)).await.is_err());
        let kept = list_drawings_of(&db, "005930").await.unwrap();
        assert_eq!((kept.len(), kept[0].z, kept[0].revision), (1, 1.0, Revision(1_800_000_000_001)), "기록을 쓰지 못하면 저장도 삭제도 되돌려진다");
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn a_hidden_drawing_is_saved_and_read_back_as_visible(_: SqlitePoolOptions, opts: SqliteConnectOptions) {
        let db = AppDb::connect(opts).await.unwrap();
        let mut hidden = input("A", "005930", 0.0, DrawingScope::Symbol, 1);
        hidden.hidden = true;
        let saved = upsert_drawing(&db, hidden, UnixSeconds(1)).await.unwrap();
        assert!(!saved.hidden, "응답도 보이는 드로잉이다");
        let read = list_drawings_of(&db, "005930").await.unwrap();
        assert!(!read[0].hidden, "숨김으로 들어와도 보이는 채로 저장한다");
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn scope_must_name_an_existing_layout_and_chart_window(_: SqlitePoolOptions, opts: SqliteConnectOptions) {
        let db = AppDb::connect(opts).await.unwrap();
        for scope in [
            DrawingScope::Layout { layout_id: "nope".into() },
            cell("nope", "cell-0"),
            cell(DEFAULT_ID, "cell-1"),
            cell(DEFAULT_ID, "watchlist"),
        ] {
            let err = upsert_drawing(&db, input("A", "005930", 0.0, scope.clone(), 1), UnixSeconds(1)).await.unwrap_err();
            assert!(matches!(err, DrawingError::MissingScope(_)), "{scope:?}: {err:?}");
        }
        assert!(list_drawings_of(&db, "005930").await.unwrap().is_empty(), "거절한 PUT은 남기지 않는다");
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn a_layout_scoped_drawing_blocks_deleting_its_layout(_: SqlitePoolOptions, opts: SqliteConnectOptions) {
        let db = AppDb::connect(opts).await.unwrap();
        userdata::put_layout(&db, &layout("L2", vec![chart_window("c")], 1), UnixSeconds(1)).await.unwrap();
        upsert_drawing(&db, input("A", "005930", 0.0, DrawingScope::Layout { layout_id: "L2".into() }, 1), UnixSeconds(1)).await.unwrap();
        let err = userdata::delete_layout(&db, "L2", UnixSeconds(1)).await.unwrap_err();
        assert!(matches!(&err, StoreError::Db(e) if e.0.contains("FOREIGN KEY")), "{err:?}");
        delete_drawing_by_id(&db, "A", UnixSeconds(1)).await.unwrap();
        userdata::delete_layout(&db, "L2", UnixSeconds(1)).await.unwrap();
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn saving_a_layout_without_a_chart_window_widens_its_drawings_to_the_layout(_: SqlitePoolOptions, opts: SqliteConnectOptions) {
        let db = AppDb::connect(opts).await.unwrap();
        userdata::put_layout(&db, &layout("L", vec![chart_window("left"), chart_window("right")], 1), UnixSeconds(1)).await.unwrap();
        let kept = upsert_drawing(&db, input("K", "005930", 0.0, cell("L", "left"), 10), UnixSeconds(1)).await.unwrap();
        upsert_drawing(&db, input("W", "005930", 1.0, cell("L", "right"), 20), UnixSeconds(1)).await.unwrap();

        let watchlist = LayoutWindow { id: window_id("right"), link: None, content: WindowContent::Watchlist { list: None, view: None } };
        userdata::put_layout(&db, &layout("L", vec![chart_window("left"), watchlist], 2), UnixSeconds(5)).await.unwrap();
        let listed = list_drawings_of(&db, "005930").await.unwrap();
        assert_eq!(listed[0], kept, "남은 차트 창의 드로잉은 그대로다");
        assert_eq!((&listed[1].scope, listed[1].revision, listed[1].updated_at), (&DrawingScope::Layout { layout_id: "L".into() }, Revision(20), UnixSeconds(5)));

        userdata::put_layout(&db, &layout("L", vec![chart_window("other")], 3), UnixSeconds(6)).await.unwrap();
        assert!(list_drawings_of(&db, "005930").await.unwrap().iter().all(|d| d.scope == DrawingScope::Layout { layout_id: "L".into() }), "창이 없어지면 모두 넓힌다");

        let next = upsert_drawing(&db, input("W", "005930", 1.0, DrawingScope::Layout { layout_id: "L".into() }, 21), UnixSeconds(7)).await.unwrap();
        assert_eq!(next.revision, Revision(21), "넓힌 뒤 브라우저의 다음 번호를 받는다");
        let err = upsert_drawing(&db, input("W", "005930", 1.0, cell("L", "right"), 22), UnixSeconds(8)).await.unwrap_err();
        assert!(matches!(err, DrawingError::MissingScope(_)), "{err:?}");
    }

    #[test]
    fn point_counts_follow_the_tool_table() {
        use DrawingTool::*;
        let table = [
            (Trendline, 2, 2), (Ray, 2, 2), (Extline, 2, 2), (Arrow, 2, 2),
            (Hline, 1, 1), (Hray, 1, 1), (Vline, 1, 1),
            (Channel, 3, 3), (Fib, 2, 2), (Fibext, 3, 3),
            (Rect, 2, 2), (Ellipse, 2, 2), (Path, 2, 100), (Brush, 2, 1000),
            (Text, 1, 1), (Pricelabel, 1, 1), (Callout, 2, 2),
            (Pricerange, 2, 2), (Daterange, 2, 2), (Long, 3, 3), (Short, 3, 3),
            (Crossline, 1, 1), (Regression, 2, 2), (Pitchfork, 3, 3),
            (Fibfan, 2, 2), (Fibtime, 2, 2), (Gannfan, 2, 2), (Gannbox, 2, 2),
            (Triangle, 3, 3), (Datepricerange, 2, 2), (Avwap, 1, 1), (Volprofile, 2, 2),
            (Elliott, 6, 6), (Elliottabc, 4, 4), (Xabcd, 5, 5), (Headshoulders, 7, 7),
            (Highlighter, 2, 1000), (Anchoredtext, 1, 1), (Curve, 3, 3), (Disjointchannel, 3, 3),
            (Pricenote, 2, 2), (Arrowup, 1, 1), (Arrowdown, 1, 1), (Barspattern, 3, 3),
        ];
        assert_eq!(table.len(), 44);
        for (tool, min, max) in table {
            let with = |n: usize| DrawingInput { tool, points: vec![DrawingPoint { t: UnixSeconds(0), price: 1.0 }; n], ..input("A", "005930", 0.0, DrawingScope::Symbol, 1) };
            for n in [min, max] {
                assert!(check_drawing("A", &with(n)).is_ok(), "{tool:?} {n}");
            }
            for n in [min - 1, max + 1] {
                assert!(check_drawing("A", &with(n)).is_err(), "{tool:?} {n}");
            }
        }
    }

    #[test]
    fn wire_shape_matches_the_contract() {
        let mut d = input("A", "005930", 1.5, cell("L", "cell-2"), 7);
        d.periods = Some(vec![Period::M60]);
        let v = serde_json::to_value(d.clone().saved_at(UnixSeconds(9))).unwrap();
        assert_eq!(v["tool"], "trendline");
        assert_eq!(v["scope"], json!({"kind": "cell", "layoutId": "L", "windowId": "cell-2"}));
        assert_eq!(v["points"][0], json!({"t": 1_794_100_000, "price": 193_400.5}));
        assert_eq!((v["periods"].clone(), v["group"].clone(), v["revision"].clone(), v["updatedAt"].clone()), (json!(["60m"]), json!("그룹 1"), json!(7), json!(9)));
        assert!(!v.as_object().unwrap().contains_key("panel"), "panel이 None이면 JSON 키가 없다");
        d.panel = Some(rsi_panel());
        let with_panel = serde_json::to_value(d.clone().saved_at(UnixSeconds(9))).unwrap();
        assert_eq!(with_panel["panel"], json!({"indicator": "rsi", "scale": "bound_0_100", "indicatorId": "rsi-1"}));
        d.panel = Some(DrawingPanel { indicator_id: None, ..rsi_panel() });
        let without_id = serde_json::to_value(d.saved_at(UnixSeconds(9))).unwrap();
        assert_eq!(without_id["panel"], json!({"indicator": "rsi", "scale": "bound_0_100", "indicatorId": null}));
        assert_eq!(serde_json::to_value(DrawingScope::Symbol).unwrap(), json!({"kind": "symbol"}));
        assert_eq!(serde_json::to_value(DrawingScope::Layout { layout_id: "L".into() }).unwrap(), json!({"kind": "layout", "layoutId": "L"}));
        assert_eq!(serde_json::to_value(DrawingTool::Pricelabel).unwrap(), json!("pricelabel"));
    }

    #[test]
    fn legacy_drawing_json_without_panel_or_with_null_panel_deserializes_as_none() {
        let legacy: DrawingInput = serde_json::from_value(body(1)).unwrap();
        assert_eq!(legacy.panel, None);

        let mut with_null = body(1);
        with_null["panel"] = Value::Null;
        let parsed: DrawingInput = serde_json::from_value(with_null).unwrap();
        assert_eq!(parsed.panel, None);

        let mut without_indicator_id = body(1);
        without_indicator_id["panel"] = json!({"indicator": "rsi", "scale": "bound_0_100"});
        let parsed: DrawingInput = serde_json::from_value(without_indicator_id).unwrap();
        assert_eq!(parsed.panel, Some(DrawingPanel { indicator_id: None, ..rsi_panel() }));
    }

    #[test]
    fn panel_rejects_malformed_fields_and_pins_the_six_price_only_tools() {
        let max_name = "a".repeat(32);
        let too_long_name = "a".repeat(33);
        for good in ["a", "rsi", "bound_0_100", "A_z_9", max_name.as_str()] {
            assert_eq!(IndicatorKindName::try_from(good.to_owned()).unwrap().as_str(), good);
            assert_eq!(ScaleDomainName::try_from(good.to_owned()).unwrap().as_str(), good);
        }
        for bad in ["", too_long_name.as_str(), "rsi-1", "rsi 1", "rsi.1", "rsi/1", "한글"] {
            assert!(IndicatorKindName::try_from(bad.to_owned()).is_err(), "{bad:?}");
            assert!(ScaleDomainName::try_from(bad.to_owned()).is_err(), "{bad:?}");
            let mut bad_ind = body(1);
            bad_ind["panel"] = json!({"indicator": bad, "scale": "bound_0_100", "indicatorId": null});
            assert!(serde_json::from_value::<DrawingInput>(bad_ind).is_err(), "indicator {bad:?}");
            let mut bad_scale = body(1);
            bad_scale["panel"] = json!({"indicator": "rsi", "scale": bad, "indicatorId": null});
            assert!(serde_json::from_value::<DrawingInput>(bad_scale).is_err(), "scale {bad:?}");
        }

        let max_id = "x".repeat(64);
        let too_long_id = "x".repeat(65);
        for good_id in [None, Some("rsi-1"), Some(max_id.as_str())] {
            let mut d = input("A", "005930", 0.0, DrawingScope::Symbol, 1);
            d.panel = Some(DrawingPanel { indicator_id: good_id.map(str::to_owned), ..rsi_panel() });
            assert!(check_drawing("A", &d).is_ok(), "{good_id:?}");
        }
        for bad_id in ["", too_long_id.as_str()] {
            let mut d = input("A", "005930", 0.0, DrawingScope::Symbol, 1);
            d.panel = Some(DrawingPanel { indicator_id: Some(bad_id.to_owned()), ..rsi_panel() });
            assert!(check_drawing("A", &d).is_err(), "{bad_id:?}");
        }

        use DrawingTool::*;
        let price_only = [Long, Short, Avwap, Volprofile, Regression, Barspattern];
        let all_tools = [
            Trendline, Ray, Extline, Hline, Hray, Vline, Channel, Fib, Fibext, Rect, Ellipse, Arrow,
            Path, Brush, Text, Callout, Pricelabel, Pricerange, Daterange, Long, Short, Crossline,
            Regression, Pitchfork, Fibfan, Fibtime, Gannfan, Gannbox, Triangle, Datepricerange,
            Avwap, Volprofile, Elliott, Elliottabc, Xabcd, Headshoulders, Highlighter, Anchoredtext,
            Curve, Disjointchannel, Pricenote, Arrowup, Arrowdown, Barspattern,
        ];
        assert_eq!(price_only.len(), 6);
        assert_eq!(all_tools.len(), 44);
        let mut price_only_count = 0;
        for tool in all_tools {
            let expected_price_only = price_only.contains(&tool);
            assert_eq!(tool.price_only(), expected_price_only, "{tool:?}");
            if expected_price_only {
                price_only_count += 1;
            }
            let points = vec![DrawingPoint { t: UnixSeconds(0), price: 50.0 }; *tool.point_count().start()];
            let d = DrawingInput { tool, points, panel: Some(rsi_panel()), ..input("A", "005930", 0.0, DrawingScope::Symbol, 1) };
            assert_eq!(check_drawing("A", &d).is_err(), expected_price_only, "{tool:?}");
        }
        assert_eq!(price_only_count, 6);
    }

    #[tokio::test]
    async fn migration_0033_preserves_existing_drawings_and_enforces_panel_json_check() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(32, &pool).await.unwrap();
            sqlx::query(
                "INSERT INTO drawings (id, symbol, tool, points, text, style, locked, hidden, periods, z, group_name, scope, layout_id, window_id, updated_at, revision)
                 VALUES ('A', '005930', 'trendline', '[{\"t\":1794100000,\"price\":193400.5},{\"t\":1794200000,\"price\":201500.0}]', '목표', '{\"v\":1}', 1, 0, '[\"D\"]', 2.5, '그룹 1', 'symbol', NULL, NULL, 100, 7)",
            )
            .execute(&pool)
            .await
            .unwrap();
            pool.close().await;
        }

        let migrated = AppDb::open(&path).await.unwrap();
        let raw_panel: Option<String> = sqlx::query_scalar("SELECT panel FROM drawings WHERE id = 'A'").fetch_one(migrated.read()).await.unwrap();
        assert_eq!(raw_panel, None);
        let listed = list_drawings_of(&migrated, "005930").await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!((listed[0].id.as_str(), &listed[0].panel, listed[0].revision, listed[0].updated_at), ("A", &None, Revision(7), UnixSeconds(100)));

        let mut tx = migrated.begin_write().await.unwrap();
        let bad = sqlx::query("UPDATE drawings SET panel = '{bad' WHERE id = 'A'").execute(&mut *tx).await.unwrap_err();
        assert!(bad.to_string().contains("CHECK"), "{bad}");
    }

    struct Fixture {
        app: Router,
        kiwoom: Arc<FakeTransport>,
        _events: tokio::sync::mpsc::Sender<StreamEvent>,
        _dir: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let kiwoom = Arc::new(FakeTransport::new(Duration::ZERO, |s| panic!("드로잉 경로가 키움을 불렀다: {:?}", s.api_id)));
        let clock = Clock::frozen(kst(domain::KstDate::new(2026, 11, 9).unwrap(), 0, 34, 0));
        let rest = KiwoomRest::new(Arc::new(kiwoom.clone()), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let (stream, _desired) = KiwoomStream::detached();
        let (events, receiver) = tokio::sync::mpsc::channel(64);
        let screener_store = crate::screener::store::Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let state = application(ApplicationInputs { rest: rest.clone(), clock, symbols, db, screener_store, stream: (stream, receiver), static_dir: dir.path().to_owned(), screener_update_on_connect: false });
        rest.set_access(crate::kiwoom::rest::Access::Open);
        let app = crate::http::router(state);
        Fixture { app, kiwoom, _events: events, _dir: dir }
    }

    async fn send(app: &Router, method: &str, uri: &str, body: impl Into<Body>) -> (StatusCode, Value) {
        let req = Request::builder().method(method).uri(uri).header("content-type", "application/json").body(body.into()).unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap() })
    }

    fn code(v: &Value) -> &str {
        v["error"]["code"].as_str().unwrap_or("")
    }

    fn body(revision: i64) -> Value {
        json!({"id": "D1", "symbol": "005930", "tool": "channel", "text": null, "style": {"v": 1, "x": [1]},
               "locked": false, "hidden": false, "periods": null, "z": 1.5, "group": null, "scope": {"kind": "symbol"}, "revision": revision,
               "points": [{"t": 1_794_100_000, "price": 100.0}, {"t": 1_794_200_000, "price": 110.0}, {"t": 1_794_100_000, "price": 105.0}]})
    }

    #[tokio::test]
    async fn drawings_round_trip_and_rejections_over_http() {
        let f = fixture().await;
        let (s, saved) = send(&f.app, "PUT", "/api/drawings/D1", body(1).to_string()).await;
        assert_eq!(s, StatusCode::OK, "{saved}");
        let mut want = body(1);
        want["updatedAt"] = json!(1_794_152_040);
        assert_eq!(saved, want, "서버 시계(2026-11-09 00:34 KST)가 updatedAt이다");
        assert_eq!(send(&f.app, "GET", "/api/drawings?symbol=005930", Body::empty()).await, (StatusCode::OK, json!([want])));

        let with = |f: &dyn Fn(&mut Value)| {
            let mut v = body(2);
            f(&mut v);
            v.to_string()
        };
        for (uri, sent, status, want) in [
            ("/api/drawings/OTHER", with(&|_| {}), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["symbol"] = json!("bad")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["tool"] = json!("notatool")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["points"].as_array_mut().unwrap().truncate(2)), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["points"][0]["t"] = json!(1.5)), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["points"][0]["price"] = json!("1")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["periods"] = json!([])), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["periods"] = json!(["2m"])), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["z"] = json!(null)), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["group"] = json!("")), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["group"] = json!("가".repeat(101))), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["scope"] = json!({"kind": "layout", "layoutId": "nope"})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["scope"] = json!({"kind": "cell", "layoutId": DEFAULT_ID, "windowId": "cell-3"})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["scope"] = json!({"kind": "cell", "layoutId": DEFAULT_ID, "windowId": "screener"})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["scope"] = json!({"kind": "cell", "layoutId": DEFAULT_ID, "windowId": "cell 0"})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["scope"] = json!({"kind": "cell", "layoutId": DEFAULT_ID, "slot": 0})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["scope"] = json!({"kind": "cell", "layoutId": DEFAULT_ID})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["panel"] = json!({"indicator": "", "scale": "bound_0_100", "indicatorId": null})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["panel"] = json!({"indicator": "rsi-1", "scale": "bound_0_100", "indicatorId": null})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["panel"] = json!({"indicator": "rsi", "scale": "bound_0_100", "indicatorId": ""})), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| {
                v["tool"] = json!("long");
                v["panel"] = json!({"indicator": "rsi", "scale": "bound_0_100", "indicatorId": "rsi-1"});
            }), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["revision"] = json!(null)), StatusCode::BAD_REQUEST, "bad_request"),
            ("/api/drawings/D1", with(&|v| v["style"] = json!({"pad": "x".repeat(JSON_LIMIT)})), StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"),
            ("/api/drawings/D1", with(&|v| v["revision"] = json!(1)), StatusCode::CONFLICT, "stale_revision"),
            ("/api/drawings/D1", "{\"id\": ".to_owned(), StatusCode::BAD_REQUEST, "bad_request"),
        ] {
            let (s, v) = send(&f.app, "PUT", uri, sent).await;
            assert_eq!((s, code(&v)), (status, want), "{uri} {v}");
            assert!(!v["error"]["message"].as_str().unwrap().is_empty());
        }
        assert_eq!(send(&f.app, "GET", "/api/drawings?symbol=005930", Body::empty()).await.1[0]["revision"], 1, "거절한 PUT은 저장하지 않는다");

        let brush: Vec<Value> = (0..1000).map(|i| json!({"t": 1_794_100_000 + i, "price": 193_400.5 + f64::from(i)})).collect();
        let near_limit = with(&|v| {
            v["tool"] = json!("brush");
            v["points"] = json!(brush);
            v["group"] = json!("가".repeat(100));
            v["scope"] = json!({"kind": "cell", "layoutId": DEFAULT_ID, "windowId": "cell-0"});
            v["panel"] = json!({"indicator": "rsi", "scale": "bound_0_100", "indicatorId": "rsi-1"});
        });
        assert!(near_limit.len() < JSON_LIMIT, "{}", near_limit.len());
        let (s, v) = send(&f.app, "PUT", "/api/drawings/D1", near_limit).await;
        assert_eq!((s, v["points"].as_array().map(Vec::len)), (StatusCode::OK, Some(1000)), "붓 1,000점과 한글 100자 그룹은 받는다");
        assert_eq!(v["panel"], json!({"indicator": "rsi", "scale": "bound_0_100", "indicatorId": "rsi-1"}));
        assert_eq!(send(&f.app, "GET", "/api/drawings?symbol=005930", Body::empty()).await.1[0]["panel"], v["panel"]);

        for uri in ["/api/drawings", "/api/drawings?symbol=", "/api/drawings?symbol=abc"] {
            let (s, v) = send(&f.app, "GET", uri, Body::empty()).await;
            assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "bad_request"), "{uri} {v}");
        }
        for _ in 0..2 {
            assert_eq!(send(&f.app, "DELETE", "/api/drawings/D1", Body::empty()).await, (StatusCode::NO_CONTENT, Value::Null));
        }
        assert_eq!(send(&f.app, "GET", "/api/drawings?symbol=005930", Body::empty()).await, (StatusCode::OK, json!([])));
        assert!(f.kiwoom.sent().is_empty(), "드로잉 경로는 키움에 아무것도 보내지 않는다");
    }

    #[test]
    fn json_cannot_carry_a_non_finite_price() {
        let parsed: Result<DrawingPoint, _> = serde_json::from_str(r#"{"t": 1, "price": 1e999}"#);
        assert!(parsed.is_err(), "{parsed:?}");
    }
}
