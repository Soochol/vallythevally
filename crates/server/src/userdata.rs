
use sqlx::Row;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteRow;

use crate::api::{HeatmapTheme, HeatmapThemes, InvestorView, Layout, LayoutInput, LayoutSummary, LayoutWindow, NewsScope, Revision, Screens, SymbolCode, TapeMatrixSettings, UiState, UnixSeconds, WatchGrid, WatchGroup, WatchView, Watchlist, Watchlists, WindowContent, WindowId, is_legacy_watchlist_merge, parse_layout_feed};
use crate::db::{AppDb, DbError};

#[derive(Debug)]
pub enum StoreError {
    NotFound,
    Conflict(String),
    Stale(Revision),
    LegacyWatchlistMerge,
    Db(DbError),
}

impl From<sqlx::Error> for StoreError {
    fn from(e: sqlx::Error) -> Self {
        StoreError::Db(e.into())
    }
}

pub(crate) fn corrupt(what: &str, e: impl std::fmt::Display) -> StoreError {
    StoreError::Db(DbError(format!("저장된 {what}를 읽지 못했습니다: {e}")))
}

pub(crate) fn wire_name<T: serde::Serialize>(v: &T) -> String {
    match serde_json::to_value(v) {
        Ok(serde_json::Value::String(s)) => s,
        other => unreachable!("계약 enum은 문자열로 직렬화된다: {other:?}"),
    }
}

pub(crate) fn from_wire_name<T: serde::de::DeserializeOwned>(what: &str, s: String) -> Result<T, StoreError> {
    serde_json::from_value(serde_json::Value::String(s)).map_err(|e| corrupt(what, e))
}

pub(crate) fn check_newer(stored: Option<i64>, sent: Revision) -> Result<(), StoreError> {
    match stored {
        Some(r) if sent.0 <= r => Err(StoreError::Stale(Revision(r))),
        _ => Ok(()),
    }
}

pub async fn get_watchlists(db: &AppDb) -> Result<Watchlists, StoreError> {
    let mut tx = db.read().begin().await?;
    get_watchlists_in(&mut tx).await
}

pub(crate) async fn get_watchlists_in(tx: &mut SqliteConnection) -> Result<Watchlists, StoreError> {
    let mut lists: Vec<Watchlist> = sqlx::query("SELECT id, name FROM watchlists ORDER BY position")
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .map(|r| Watchlist { id: r.get("id"), name: r.get("name"), symbols: Vec::new(), groups: Vec::new() })
        .collect();
    let items = sqlx::query("SELECT list_id, symbol FROM watchlist_items ORDER BY list_id, position").fetch_all(&mut *tx).await?;
    for item in items {
        let list_id: String = item.get("list_id");
        let list = lists.iter_mut().find(|l| l.id == list_id).ok_or_else(|| corrupt("watchlist_items", &list_id))?;
        list.symbols.push(SymbolCode(item.get("symbol")));
    }
    let groups = sqlx::query("SELECT id, list_id, name, icon, color FROM watch_groups ORDER BY list_id, position").fetch_all(&mut *tx).await?;
    for group in groups {
        let list_id: String = group.get("list_id");
        let list = lists.iter_mut().find(|l| l.id == list_id).ok_or_else(|| corrupt("watch_groups", &list_id))?;
        list.groups.push(WatchGroup { id: group.get("id"), name: group.get("name"), icon: group.get("icon"), color: group.get("color"), symbols: Vec::new() });
    }
    let grouped = sqlx::query("SELECT group_id, list_id, symbol FROM watch_group_items ORDER BY group_id, position").fetch_all(&mut *tx).await?;
    for item in grouped {
        let (group_id, list_id): (String, String) = (item.get("group_id"), item.get("list_id"));
        let group = lists
            .iter_mut()
            .find(|l| l.id == list_id)
            .and_then(|l| l.groups.iter_mut().find(|g| g.id == group_id))
            .ok_or_else(|| corrupt("watch_group_items", &group_id))?;
        group.symbols.push(SymbolCode(item.get("symbol")));
    }
    let meta = sqlx::query("SELECT revision, version FROM watchlist_revision WHERE singleton = 1").fetch_one(&mut *tx).await?;
    let revision: i64 = meta.get("revision");
    let version = meta.get::<Option<i64>, _>("version").and_then(|v| u8::try_from(v).ok());
    Ok(Watchlists { lists, revision: Revision(revision), version })
}

pub async fn put_watchlists(db: &AppDb, all: &Watchlists) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM watchlist_revision WHERE singleton = 1").fetch_optional(&mut *tx).await?;
    check_newer(stored, all.revision)?;
    let stored_lists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM watchlists").fetch_one(&mut *tx).await?;
    if is_legacy_watchlist_merge(stored_lists as usize, all.lists.len(), all.version) {
        return Err(StoreError::LegacyWatchlistMerge);
    }
    store_watchlists(&mut tx, all).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn store_watchlists(tx: &mut SqliteConnection, all: &Watchlists) -> Result<(), StoreError> {
    sqlx::query("UPDATE watchlist_revision SET revision = ?, version = ? WHERE singleton = 1").bind(all.revision.0).bind(all.version.map(i64::from)).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM watchlists").execute(&mut *tx).await?;
    for (list_position, list) in all.lists.iter().enumerate() {
        sqlx::query("INSERT INTO watchlists (id, name, position) VALUES (?, ?, ?)")
            .bind(&list.id)
            .bind(&list.name)
            .bind(list_position as i64)
            .execute(&mut *tx)
            .await?;
        for (position, symbol) in list.symbols.iter().enumerate() {
            sqlx::query("INSERT INTO watchlist_items (list_id, symbol, position) VALUES (?, ?, ?)")
                .bind(&list.id)
                .bind(&symbol.0)
                .bind(position as i64)
                .execute(&mut *tx)
                .await?;
        }
        for (group_position, group) in list.groups.iter().enumerate() {
            sqlx::query("INSERT INTO watch_groups (id, list_id, name, icon, color, position) VALUES (?, ?, ?, ?, ?, ?)")
                .bind(&group.id)
                .bind(&list.id)
                .bind(&group.name)
                .bind(&group.icon)
                .bind(&group.color)
                .bind(group_position as i64)
                .execute(&mut *tx)
                .await?;
            for (position, symbol) in group.symbols.iter().enumerate() {
                sqlx::query("INSERT INTO watch_group_items (group_id, list_id, symbol, position) VALUES (?, ?, ?, ?)")
                    .bind(&group.id)
                    .bind(&list.id)
                    .bind(&symbol.0)
                    .bind(position as i64)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }
    Ok(())
}

pub async fn get_heatmap_themes(db: &AppDb) -> Result<HeatmapThemes, StoreError> {
    get_heatmap_themes_in(&mut *db.read().acquire().await?).await
}

pub(crate) async fn get_heatmap_themes_in(conn: &mut SqliteConnection) -> Result<HeatmapThemes, StoreError> {
    let mut themes: Vec<HeatmapTheme> = sqlx::query("SELECT id, name FROM heatmap_themes ORDER BY position")
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|r| HeatmapTheme { id: r.get("id"), name: r.get("name"), symbols: Vec::new() })
        .collect();
    let items = sqlx::query("SELECT theme_id, symbol FROM heatmap_theme_items ORDER BY theme_id, position").fetch_all(&mut *conn).await?;
    for item in items {
        let theme_id: String = item.get("theme_id");
        let theme = themes.iter_mut().find(|t| t.id == theme_id).ok_or_else(|| corrupt("heatmap_theme_items", &theme_id))?;
        theme.symbols.push(SymbolCode(item.get("symbol")));
    }
    let revision: i64 = sqlx::query_scalar("SELECT revision FROM heatmap_theme_revision WHERE singleton = 1").fetch_one(&mut *conn).await?;
    Ok(HeatmapThemes { themes, revision: Revision(revision) })
}

pub async fn put_heatmap_themes(db: &AppDb, all: &HeatmapThemes) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM heatmap_theme_revision WHERE singleton = 1").fetch_optional(&mut *tx).await?;
    check_newer(stored, all.revision)?;
    store_heatmap_themes(&mut tx, all).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn store_heatmap_themes(tx: &mut SqliteConnection, all: &HeatmapThemes) -> Result<(), StoreError> {
    sqlx::query("UPDATE heatmap_theme_revision SET revision = ? WHERE singleton = 1").bind(all.revision.0).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM heatmap_themes").execute(&mut *tx).await?;
    for (theme_position, theme) in all.themes.iter().enumerate() {
        sqlx::query("INSERT INTO heatmap_themes (id, name, position) VALUES (?, ?, ?)")
            .bind(&theme.id)
            .bind(&theme.name)
            .bind(theme_position as i64)
            .execute(&mut *tx)
            .await?;
        for (position, symbol) in theme.symbols.iter().enumerate() {
            sqlx::query("INSERT INTO heatmap_theme_items (theme_id, symbol, position) VALUES (?, ?, ?)")
                .bind(&theme.id)
                .bind(&symbol.0)
                .bind(position as i64)
                .execute(&mut *tx)
                .await?;
        }
    }
    Ok(())
}

pub async fn get_screens(db: &AppDb) -> Result<Screens, StoreError> {
    get_screens_in(&mut *db.read().acquire().await?).await
}

pub(crate) async fn get_screens_in(conn: &mut SqliteConnection) -> Result<Screens, StoreError> {
    let row = sqlx::query("SELECT list, revision FROM screens WHERE singleton = 1").fetch_one(conn).await?;
    let screens = serde_json::from_str(row.get("list")).map_err(|e| corrupt("screens", e))?;
    Ok(Screens { screens, revision: Revision(row.get("revision")) })
}

pub async fn put_screens(db: &AppDb, all: &Screens) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM screens WHERE singleton = 1").fetch_optional(&mut *tx).await?;
    check_newer(stored, all.revision)?;
    store_screens(&mut tx, all).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn store_screens(tx: &mut SqliteConnection, all: &Screens) -> Result<(), StoreError> {
    let list = serde_json::to_string(&all.screens).expect("Screen은 언제나 직렬화된다");
    sqlx::query("UPDATE screens SET list = ?, revision = ? WHERE singleton = 1").bind(list).bind(all.revision.0).execute(&mut *tx).await?;
    Ok(())
}

pub async fn list_layouts(db: &AppDb) -> Result<Vec<LayoutSummary>, StoreError> {
    list_layouts_in(&mut *db.read().acquire().await?).await
}

pub(crate) async fn list_layouts_in(conn: &mut SqliteConnection) -> Result<Vec<LayoutSummary>, StoreError> {
    let rows = sqlx::query("SELECT id, name, updated_at FROM layouts ORDER BY position, rowid").fetch_all(conn).await?;
    Ok(rows.into_iter().map(|r| LayoutSummary { id: r.get("id"), name: r.get("name"), updated_at: UnixSeconds(r.get("updated_at")) }).collect())
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSimilarWindow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_ref: Option<crate::api::SimilarLastRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    filters: Option<crate::api::SimilarWindowFilters>,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredIndexIntradayWindow {
    #[serde(default, deserialize_with = "crate::api::deserialize_index_series", skip_serializing_if = "Option::is_none")]
    series: Option<Vec<crate::api::IndexSeries>>,
    #[serde(default, deserialize_with = "crate::api::deserialize_index_intraday_view", skip_serializing_if = "crate::api::is_default_index_intraday_view")]
    view: Option<crate::api::IndexIntradayView>,
}

fn read_window(r: &SqliteRow) -> Result<LayoutWindow, StoreError> {
    let id = WindowId::try_from(r.get::<String, _>("id")).map_err(|e| corrupt("창 id", e))?;
    let link: Option<String> = r.get("link");
    let kind: String = r.get("kind");
    let content = match kind.as_str() {
        "chart" => {
            let venue: Option<String> = r.get("venue");
            let (symbol, period, chart_settings): (Option<String>, Option<String>, Option<String>) = (r.get("symbol"), r.get("period"), r.get("chart_settings"));
            let (Some(symbol), Some(period), Some(chart_settings)) = (symbol, period, chart_settings) else {
                return Err(corrupt("차트 창", id.as_str()));
            };
            let venue = venue.map(|v| from_wire_name("venue", v)).transpose()?;
            WindowContent::Chart {
                feed: parse_layout_feed(&symbol, venue).map_err(|e| corrupt("차트 창", e))?,
                period: from_wire_name("period", period)?,
                chart_settings: serde_json::from_str(&chart_settings).map_err(|e| corrupt("chart_settings", e))?,
            }
        }
        "order" => {
            let venue: Option<String> = r.get("venue");
            let Some(venue) = venue else { return Err(corrupt("호가주문 창", id.as_str())) };
            WindowContent::Order { venue: from_wire_name("venue", venue)?, symbol: r.get::<Option<String>, _>("symbol").map(SymbolCode) }
        }
        "watchlist" => {
            let view = r
                .get::<Option<String>, _>("watch_view")
                .map(|raw| serde_json::from_str::<WatchView>(&raw).map_err(|e| corrupt("관심종목 보기", e)))
                .transpose()?
                .and_then(WatchView::normalized);
            let grid = r
                .get::<Option<String>, _>("watch_grid")
                .map(|raw| serde_json::from_str::<WatchGrid>(&raw).map_err(|e| corrupt("관심종목 배열", e)))
                .transpose()?
                .and_then(WatchGrid::normalized);
            WindowContent::Watchlist { list: r.get("list"), view, grid }
        }
        "screener" => WindowContent::Screener { screen: r.get("screen") },
        "ranking" => {
            let Some(ranking) = r.get::<Option<String>, _>("ranking") else { return Err(corrupt("순위 창", id.as_str())) };
            WindowContent::Ranking { ranking: serde_json::from_str(&ranking).map_err(|e| corrupt("순위 창", e))? }
        }
        "brokers" => {
            let symbol: Option<String> = r.get("symbol");
            let view: Option<String> = r.get("broker_view");
            let cards: Option<String> = r.get("broker_cards");
            WindowContent::Brokers {
                symbol: symbol.map(SymbolCode),
                view: view.map(|v| from_wire_name("broker_view", v)).transpose()?,
                cards: cards.map(|c| from_wire_name("broker_cards", c)).transpose()?,
            }
        }
        "similar" => match r.get::<Option<String>, _>("similar") {
            Some(raw) => {
                let stored: StoredSimilarWindow = serde_json::from_str(&raw).map_err(|e| corrupt("유사 패턴 창", e))?;
                WindowContent::Similar { last_ref: stored.last_ref, filters: stored.filters }
            }
            None => WindowContent::Similar { last_ref: None, filters: None },
        },
        "index_intraday" => match r.get::<Option<String>, _>("index_intraday") {
            Some(raw) => {
                let stored: StoredIndexIntradayWindow = serde_json::from_str(&raw).map_err(|e| corrupt("지수 당일 창", e))?;
                WindowContent::IndexIntraday { series: stored.series, view: stored.view }
            }
            None => WindowContent::IndexIntraday { series: None, view: None },
        },
        "investors" => {
            let view = r
                .get::<Option<String>, _>("investor_view")
                .map(|raw| serde_json::from_str::<InvestorView>(&raw).map_err(|e| corrupt("일별 투자자 보기", e)))
                .transpose()?
                .and_then(InvestorView::normalized);
            WindowContent::Investors { view }
        }
        "news" => {
            let scope = r
                .get::<Option<String>, _>("news_scope")
                .map(|raw| from_wire_name::<NewsScope>("news_scope", raw))
                .transpose()?
                .and_then(NewsScope::normalized);
            WindowContent::News { scope }
        }
        "tape_matrix" => match r.get::<Option<String>, _>("tape_matrix") {
            Some(raw) => {
                let stored = serde_json::from_str::<TapeMatrixSettings>(&raw).map_err(|e| corrupt("호가 미니 그리드 창", e))?;
                WindowContent::TapeMatrix(stored.normalized())
            }
            None => WindowContent::TapeMatrix(TapeMatrixSettings::default()),
        },
        "trades" | "book" | "program" | "premarket" => {
            let symbol: Option<String> = r.get("symbol");
            serde_json::from_value(serde_json::json!({ "kind": kind, "symbol": symbol })).map_err(|e| corrupt("창 종류", e))?
        }
        _ => serde_json::from_value(serde_json::json!({ "kind": kind })).map_err(|e| corrupt("창 종류", e))?,
    };
    Ok(LayoutWindow { id, link: link.map(|l| from_wire_name("link", l)).transpose()?, content })
}

pub async fn get_layout(db: &AppDb, id: &str) -> Result<Layout, StoreError> {
    let mut tx = db.read().begin().await?;
    get_layout_in(&mut tx, id).await
}

pub(crate) async fn get_layout_in(tx: &mut SqliteConnection, id: &str) -> Result<Layout, StoreError> {
    let row = sqlx::query("SELECT name, sync, placement, updated_at, revision FROM layouts WHERE id = ?")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(StoreError::NotFound)?;
    let windows = sqlx::query("SELECT * FROM layout_windows WHERE layout_id = ? ORDER BY position")
        .bind(id)
        .fetch_all(&mut *tx)
        .await?
        .iter()
        .map(read_window)
        .collect::<Result<Vec<_>, StoreError>>()?;
    Ok(Layout {
        id: id.to_owned(),
        name: row.get("name"),
        sync: serde_json::from_str(row.get("sync")).map_err(|e| corrupt("sync", e))?,
        windows,
        placement: serde_json::from_str(row.get("placement")).map_err(|e| corrupt("placement", e))?,
        updated_at: UnixSeconds(row.get("updated_at")),
        revision: Revision(row.get("revision")),
    })
}

pub async fn put_layout(db: &AppDb, input: &LayoutInput, now: UnixSeconds) -> Result<Layout, StoreError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM layouts WHERE id = ?").bind(&input.id).fetch_optional(&mut *tx).await?;
    check_newer(stored, input.revision)?;
    store_layout(&mut tx, input, now).await?;
    tx.commit().await?;
    Ok(Layout {
        id: input.id.clone(),
        name: input.name.clone(),
        sync: input.sync,
        windows: input.windows.clone(),
        placement: input.placement.clone(),
        updated_at: now,
        revision: input.revision,
    })
}

#[derive(Default)]
struct WindowRowColumns {
    symbol: Option<String>,
    venue: Option<String>,
    period: Option<String>,
    chart_settings: Option<String>,
    list: Option<String>,
    screen: Option<String>,
    ranking: Option<String>,
    broker_view: Option<String>,
    broker_cards: Option<String>,
    similar: Option<String>,
    watch_view: Option<String>,
    watch_grid: Option<String>,
    index_intraday: Option<String>,
    investor_view: Option<String>,
    tape_matrix: Option<String>,
    news_scope: Option<String>,
}

impl WindowRowColumns {
    fn from_content(content: &WindowContent) -> Self {
        match content {
            WindowContent::Chart { feed, period, chart_settings } => Self {
                symbol: Some(feed.0.symbol().as_wire()),
                venue: feed.0.venue().map(|v| v.as_wire().to_owned()),
                period: Some(wire_name(period)),
                chart_settings: Some(chart_settings.to_string()),
                ..Self::default()
            },
            WindowContent::Order { venue, symbol } => Self {
                symbol: symbol.as_ref().map(|s| s.0.clone()),
                venue: Some(wire_name(venue)),
                ..Self::default()
            },
            WindowContent::Watchlist { list, view, grid } => Self {
                list: list.clone(),
                watch_view: view
                    .and_then(WatchView::normalized)
                    .map(|v| serde_json::to_string(&v).expect("WatchView는 언제나 직렬화된다")),
                watch_grid: grid
                    .clone()
                    .and_then(WatchGrid::normalized)
                    .map(|g| serde_json::to_string(&g).expect("WatchGrid는 언제나 직렬화된다")),
                ..Self::default()
            },
            WindowContent::Screener { screen } => Self { screen: screen.clone(), ..Self::default() },
            WindowContent::Ranking { ranking } => Self {
                ranking: Some(serde_json::to_string(ranking).expect("Ranking은 언제나 직렬화된다")),
                ..Self::default()
            },
            WindowContent::Brokers { symbol, view, cards } => Self {
                symbol: symbol.as_ref().map(|s| s.0.clone()),
                broker_view: view.as_ref().map(wire_name),
                broker_cards: cards.as_ref().map(wire_name),
                ..Self::default()
            },
            WindowContent::Similar { last_ref, filters } => Self {
                similar: if last_ref.is_none() && filters.is_none() {
                    None
                } else {
                    Some(
                        serde_json::to_string(&StoredSimilarWindow { last_ref: last_ref.clone(), filters: *filters })
                            .expect("StoredSimilarWindow는 언제나 직렬화된다"),
                    )
                },
                ..Self::default()
            },
            WindowContent::IndexIntraday { series, view } => {
                let normalized_series = series.as_ref().map(|items| crate::api::dedup_index_series(items));
                let normalized_view = view.clone().and_then(crate::api::IndexIntradayView::normalized);
                Self {
                    index_intraday: if normalized_series.is_none() && normalized_view.is_none() {
                        None
                    } else {
                        Some(
                            serde_json::to_string(&StoredIndexIntradayWindow {
                                series: normalized_series,
                                view: normalized_view,
                            })
                            .expect("StoredIndexIntradayWindow는 언제나 직렬화된다"),
                        )
                    },
                    ..Self::default()
                }
            }
            WindowContent::Investors { view } => Self {
                investor_view: view
                    .and_then(InvestorView::normalized)
                    .map(|v| serde_json::to_string(&v).expect("InvestorView는 언제나 직렬화된다")),
                ..Self::default()
            },
            WindowContent::News { scope } => Self {
                news_scope: scope.and_then(NewsScope::normalized).map(|s| wire_name(&s)),
                ..Self::default()
            },
            WindowContent::TapeMatrix(settings) => {
                let settings = settings.clone().normalized();
                Self {
                    tape_matrix: (!settings.is_empty()).then(|| serde_json::to_string(&settings).expect("TapeMatrixSettings는 언제나 직렬화된다")),
                    ..Self::default()
                }
            }
            WindowContent::Trades { symbol }
            | WindowContent::Book { symbol }
            | WindowContent::Program { symbol }
            | WindowContent::PreMarket { symbol } => Self {
                symbol: symbol.as_ref().map(|s| s.0.clone()),
                ..Self::default()
            },
            WindowContent::Themes | WindowContent::Whale | WindowContent::NormalOrder => Self::default(),
        }
    }
}

pub(crate) async fn store_layout(tx: &mut SqliteConnection, input: &LayoutInput, now: UnixSeconds) -> Result<(), StoreError> {
    let taken: Option<String> = sqlx::query_scalar("SELECT id FROM layouts WHERE name = ? AND id <> ?")
        .bind(&input.name)
        .bind(&input.id)
        .fetch_optional(&mut *tx)
        .await?;
    if taken.is_some() {
        return Err(StoreError::Conflict(format!("같은 이름의 레이아웃이 이미 있습니다: {}", input.name)));
    }
    let sync = serde_json::to_string(&input.sync).expect("LayoutSync는 언제나 직렬화된다");
    let placement = serde_json::to_string(&input.placement).expect("JSON 객체는 언제나 직렬화된다");
    sqlx::query(
        "INSERT INTO layouts (id, name, sync, placement, position, updated_at, revision)
         VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM layouts), ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, sync = excluded.sync, placement = excluded.placement,
                                       updated_at = excluded.updated_at, revision = excluded.revision",
    )
    .bind(&input.id)
    .bind(&input.name)
    .bind(sync)
    .bind(placement)
    .bind(now.0)
    .bind(input.revision.0)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM layout_windows WHERE layout_id = ?").bind(&input.id).execute(&mut *tx).await?;
    for (position, w) in input.windows.iter().enumerate() {
        let cols = WindowRowColumns::from_content(&w.content);
        sqlx::query(
            "INSERT INTO layout_windows (layout_id, id, position, kind, link, symbol, venue, period, chart_settings, list, screen, ranking, broker_view, broker_cards, similar, watch_view, index_intraday, investor_view, tape_matrix, watch_grid, news_scope) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&input.id)
        .bind(w.id.as_str())
        .bind(position as i64)
        .bind(window_kind(&w.content))
        .bind(w.link.as_ref().map(wire_name))
        .bind(cols.symbol)
        .bind(cols.venue)
        .bind(cols.period)
        .bind(cols.chart_settings)
        .bind(cols.list)
        .bind(cols.screen)
        .bind(cols.ranking)
        .bind(cols.broker_view)
        .bind(cols.broker_cards)
        .bind(cols.similar)
        .bind(cols.watch_view)
        .bind(cols.index_intraday)
        .bind(cols.investor_view)
        .bind(cols.tape_matrix)
        .bind(cols.watch_grid)
        .bind(cols.news_scope)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "UPDATE drawings SET scope = 'layout', window_id = NULL, updated_at = ?
         WHERE scope = 'cell' AND layout_id = ?
           AND window_id NOT IN (SELECT id FROM layout_windows WHERE layout_id = ? AND kind = 'chart')",
    )
    .bind(now.0)
    .bind(&input.id)
    .bind(&input.id)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub(crate) fn window_kind(content: &WindowContent) -> String {
    match serde_json::to_value(content) {
        Ok(serde_json::Value::Object(mut fields)) => match fields.remove("kind") {
            Some(serde_json::Value::String(kind)) => kind,
            other => unreachable!("창 내용은 kind 문자열로 갈린다: {other:?}"),
        },
        other => unreachable!("창 내용은 객체로 직렬화된다: {other:?}"),
    }
}

pub async fn delete_layout(db: &AppDb, id: &str, _now: UnixSeconds) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM layouts WHERE id = ?").bind(id).fetch_optional(&mut *tx).await?;
    if exists.is_none() {
        return Err(StoreError::NotFound);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM layouts").fetch_one(&mut *tx).await?;
    if count <= 1 {
        return Err(StoreError::Conflict("마지막 레이아웃은 지울 수 없습니다".into()));
    }
    sqlx::query("DELETE FROM layouts WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn get_ui_state(db: &AppDb) -> Result<UiState, StoreError> {
    get_ui_state_in(&mut *db.read().acquire().await?).await
}

pub(crate) async fn get_ui_state_in(conn: &mut SqliteConnection) -> Result<UiState, StoreError> {
    let row = sqlx::query("SELECT state, revision FROM ui_state WHERE singleton = 1").fetch_one(conn).await?;
    let mut state: UiState = serde_json::from_str(row.get("state")).map_err(|e| corrupt("ui_state", e))?;
    state.0.insert("revision".into(), row.get::<i64, _>("revision").into());
    Ok(state)
}

pub async fn put_ui_state(db: &AppDb, state: &UiState, revision: Revision) -> Result<(), StoreError> {
    let mut tx = db.begin_write().await?;
    let stored: Option<i64> = sqlx::query_scalar("SELECT revision FROM ui_state WHERE singleton = 1").fetch_optional(&mut *tx).await?;
    check_newer(stored, revision)?;
    store_ui_state(&mut tx, state, revision).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn store_ui_state(tx: &mut SqliteConnection, state: &UiState, revision: Revision) -> Result<(), StoreError> {
    let mut fields = state.0.clone();
    fields.remove("revision");
    let text = serde_json::to_string(&fields).expect("UiState는 언제나 직렬화된다");
    sqlx::query(
        "INSERT INTO ui_state (singleton, state, revision) VALUES (1, ?, ?)
         ON CONFLICT(singleton) DO UPDATE SET state = excluded.state, revision = excluded.revision",
    )
    .bind(text)
    .bind(revision.0)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions, SqliteSynchronous};

    use super::*;
    use crate::api::{
        BalanceSort, CrosshairScope, Excludes, ExpectedSort, LayoutSync, LinkColor, Market, MinTradeAmount, NetDirection, Period, Ranking, RankingInvestor, RankingMarket, SurgeBaseline, SurgeSort, TradeUnit,
        TradingSession, Venue, ViewSpan,
    };

    const DEFAULT_ID: &str = "01900000-0000-7000-8000-000000000001";

    const FIRST_LIST_ID: &str = "01900000-0000-7000-8000-000000000002";

    fn codes(all: &Watchlists) -> Vec<(&str, Vec<&str>)> {
        all.lists.iter().map(|l| (l.name.as_str(), l.symbols.iter().map(|s| s.0.as_str()).collect())).collect()
    }

    fn list(id: &str, name: &str, codes: &[&str]) -> Watchlist {
        Watchlist { id: id.into(), name: name.into(), symbols: symbols(codes), groups: Vec::new() }
    }

    fn symbols(codes: &[&str]) -> Vec<SymbolCode> {
        codes.iter().map(|c| SymbolCode((*c).into())).collect()
    }

    fn group(id: &str, name: &str, codes: &[&str]) -> WatchGroup {
        WatchGroup { id: id.into(), name: name.into(), icon: None, color: None, symbols: symbols(codes) }
    }

    fn watch(lists: Vec<Watchlist>, revision: i64) -> Watchlists {
        Watchlists { lists, revision: Revision(revision), version: None }
    }

    fn window_id(id: &str) -> WindowId {
        WindowId::try_from(id.to_owned()).unwrap()
    }

    fn chart(id: &str, symbol: &str, venue: Option<Venue>) -> LayoutWindow {
        let content = WindowContent::Chart { feed: parse_layout_feed(symbol, venue).unwrap(), period: Period::M5, chart_settings: json!({"v": 1, "future": [id]}) };
        LayoutWindow { id: window_id(id), link: None, content }
    }

    fn side(content: WindowContent) -> LayoutWindow {
        LayoutWindow { id: window_id(&window_kind(&content)), link: None, content }
    }

    fn layout(id: &str, name: &str, windows: Vec<LayoutWindow>) -> LayoutInput {
        layout_at(id, name, windows, 1)
    }

    fn layout_at(id: &str, name: &str, windows: Vec<LayoutWindow>, revision: i64) -> LayoutInput {
        let placement = json!({"v": 1, "windows": windows.len(), "future": {"dock": null}}).as_object().unwrap().clone();
        LayoutInput { id: id.into(), name: name.into(), sync: LayoutSync { crosshair: false, scroll: true, crosshair_scope: CrosshairScope::Symbol }, windows, placement, revision: Revision(revision) }
    }

    fn kinds(layout: &Layout) -> Vec<(&str, String, Option<LinkColor>)> {
        layout.windows.iter().map(|w| (w.id.as_str(), window_kind(&w.content), w.link)).collect()
    }

    #[tokio::test]
    async fn watchlists_round_trip_in_order_and_replace_whole() {
        let db = AppDb::test_temp().await;
        let seeded = get_watchlists(&db).await.unwrap();
        assert_eq!((codes(&seeded), seeded.lists[0].id.as_str(), seeded.revision), (vec![("기본", vec![])], FIRST_LIST_ID, Revision(0)));

        let three = watch(vec![list("B", "둘", &["000660", "005930"]), list(FIRST_LIST_ID, "기본", &["005930", "IDX:001"]), list("C", "셋", &[])], 1);
        put_watchlists(&db, &three).await.unwrap();
        assert_eq!(get_watchlists(&db).await.unwrap(), three, "목록 사이 순서와 목록 안 순서를 그대로 돌려준다");

        let two = watch(vec![list(FIRST_LIST_ID, "기본", &["IDX:001"]), list("C", "셋 바꿈", &["005930"])], 2);
        put_watchlists(&db, &two).await.unwrap();
        assert_eq!(get_watchlists(&db).await.unwrap(), two, "지운 목록과 그 종목은 남지 않는다");
        let orphans: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM watchlist_items WHERE list_id = 'B'").fetch_one(db.read()).await.unwrap();
        assert_eq!(orphans, 0);
    }

    #[tokio::test]
    async fn watch_groups_round_trip_in_order_and_go_with_their_list() {
        let db = AppDb::test_temp().await;
        let mut first = list(FIRST_LIST_ID, "기본", &["005930", "000660", "IDX:001", "035420", "051910"]);
        first.groups = vec![group("G2", "관찰", &["051910", "005930"]), group("G1", "반도체", &["000660", "005930"]), group("G3", "빈 그룹", &[])];
        let mut second = list("B", "둘", &["005930", "000660"]);
        second.groups = vec![group("G4", "반도체", &["000660", "005930"])];
        let grouped = watch(vec![first, second], 1);
        put_watchlists(&db, &grouped).await.unwrap();
        assert_eq!(get_watchlists(&db).await.unwrap(), grouped, "그룹 사이 순서와 그룹 안 순서를 그대로 돌려준다");

        let mut regrouped = list(FIRST_LIST_ID, "기본", &["005930", "000660"]);
        regrouped.groups = vec![group("G1", "반도체", &["005930", "000660"])];
        let after = Watchlists { version: Some(crate::api::WATCHLISTS_CELL_LIST_VERSION), ..watch(vec![regrouped], 2) };
        put_watchlists(&db, &after).await.unwrap();
        assert_eq!(get_watchlists(&db).await.unwrap(), after, "지운 목록·그룹과 그 종목은 남지 않는다");
        let groups: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM watch_groups").fetch_one(db.read()).await.unwrap();
        let items: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM watch_group_items").fetch_one(db.read()).await.unwrap();
        assert_eq!((groups, items), (1, 2));
    }

    #[tokio::test]
    async fn db_rejects_a_grouped_symbol_outside_its_list_or_twice_in_one_group() {
        let db = AppDb::test_temp().await;
        let saved = watch(vec![list(FIRST_LIST_ID, "기본", &["005930"])], 1);
        put_watchlists(&db, &saved).await.unwrap();
        let mut outside = list(FIRST_LIST_ID, "기본", &["005930"]);
        outside.groups = vec![group("G1", "가", &["000660"])];
        let mut twice = list(FIRST_LIST_ID, "기본", &["005930"]);
        twice.groups = vec![group("G1", "가", &["005930", "005930"])];
        for (i, bad) in [outside, twice].into_iter().enumerate() {
            let err = put_watchlists(&db, &watch(vec![bad], 2 + i as i64)).await.unwrap_err();
            assert!(matches!(&err, StoreError::Db(e) if e.0.contains("constraint")), "{err:?}");
        }
        assert_eq!(get_watchlists(&db).await.unwrap(), saved, "실패한 트랜잭션은 아무것도 바꾸지 않는다");
    }

    #[tokio::test]
    async fn migration_preserves_single_group_data_and_revision_then_allows_overlap() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(9, &pool).await.unwrap();
            sqlx::query("INSERT INTO watchlist_items (list_id, symbol, position) VALUES (?, '0158S0', 0), (?, '005930', 1)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO watch_groups (id, list_id, name, position) VALUES ('G2', ?, '관찰', 0), ('G1', ?, '빈 그룹', 1)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO watch_group_items (group_id, list_id, symbol, position) VALUES ('G2', ?, '005930', 0), ('G2', ?, '0158S0', 1)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("UPDATE watchlist_revision SET revision = 41").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let mut original = list(FIRST_LIST_ID, "기본", &["0158S0", "005930"]);
        original.groups = vec![group("G2", "관찰", &["005930", "0158S0"]), group("G1", "빈 그룹", &[])];
        assert_eq!(get_watchlists(&db).await.unwrap(), watch(vec![original.clone()], 41));
        original.groups[1].symbols.push(SymbolCode("0158S0".into()));
        let overlap = watch(vec![original], 42);
        put_watchlists(&db, &overlap).await.unwrap();
        assert_eq!(get_watchlists(&db).await.unwrap(), overlap);
        assert!(matches!(put_watchlists(&db, &overlap).await, Err(StoreError::Stale(Revision(42)))));
        drop(db);
        assert_eq!(get_watchlists(&AppDb::open(&path).await.unwrap()).await.unwrap(), overlap);
    }

    #[tokio::test]
    async fn the_memo_migration_keeps_groups_and_their_symbols_then_allows_blank_and_repeated_memos() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true))
                .await
                .unwrap();
            sqlx::migrate!("./migrations").run_to(50, &pool).await.unwrap();
            sqlx::query("INSERT INTO watchlist_items (list_id, symbol, position) VALUES (?, '0158S0', 0), (?, '005930', 1)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO watch_groups (id, list_id, name, position) VALUES ('G2', ?, '관찰', 0), ('G1', ?, '반도체', 1)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO watch_group_items (group_id, list_id, symbol, position) VALUES ('G2', ?, '005930', 0), ('G2', ?, '0158S0', 1), ('G1', ?, '005930', 0)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("UPDATE watchlist_revision SET revision = 41").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let mut original = list(FIRST_LIST_ID, "기본", &["0158S0", "005930"]);
        original.groups = vec![group("G2", "관찰", &["005930", "0158S0"]), group("G1", "반도체", &["005930"])];
        assert_eq!(get_watchlists(&db).await.unwrap(), watch(vec![original.clone()], 41));

        original.groups[0].name = String::new();
        original.groups[1].icon = Some("star".into());
        original.groups[1].color = Some("purple".into());
        original.groups.push(group("G3", "", &[]));
        original.groups.push(group("G4", "반도체", &["0158S0"]));
        let memos = watch(vec![original], 42);
        put_watchlists(&db, &memos).await.unwrap();
        assert_eq!(get_watchlists(&db).await.unwrap(), memos);
    }

    #[tokio::test]
    async fn the_memo_color_migration_preserves_existing_memos_without_color_and_round_trips_colors() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true))
                .await
                .unwrap();
            sqlx::migrate!("./migrations").run_to(52, &pool).await.unwrap();
            sqlx::query("INSERT INTO watchlist_items (list_id, symbol, position) VALUES (?, '0158S0', 0), (?, '005930', 1)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO watch_groups (id, list_id, name, icon, position) VALUES ('G1', ?, '반도체', 'chip', 0), ('G2', ?, '', NULL, 1)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO watch_group_items (group_id, list_id, symbol, position) VALUES ('G1', ?, '005930', 0), ('G2', ?, '0158S0', 0)")
                .bind(FIRST_LIST_ID).bind(FIRST_LIST_ID).execute(&pool).await.unwrap();
            sqlx::query("UPDATE watchlist_revision SET revision = 7, version = 3").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let mut expected = list(FIRST_LIST_ID, "기본", &["0158S0", "005930"]);
        expected.groups = vec![
            WatchGroup { id: "G1".into(), name: "반도체".into(), icon: Some("chip".into()), color: None, symbols: symbols(&["005930"]) },
            WatchGroup { id: "G2".into(), name: String::new(), icon: None, color: None, symbols: symbols(&["0158S0"]) },
        ];
        assert_eq!(get_watchlists(&db).await.unwrap(), Watchlists { lists: vec![expected.clone()], revision: Revision(7), version: Some(3) });

        expected.groups[0].color = Some("yellow".into());
        expected.groups[1].color = Some("teal".into());
        let colored = Watchlists { lists: vec![expected], revision: Revision(8), version: Some(3) };
        put_watchlists(&db, &colored).await.unwrap();
        assert_eq!(get_watchlists(&db).await.unwrap(), colored);
    }

    #[tokio::test]
    async fn the_memo_migration_blanks_only_a_sole_default_group_whose_name_was_never_shown() {
        for (names, expected) in [(vec!["기본"], vec![""]), (vec!["반도체"], vec!["반도체"]), (vec!["기본", "기타"], vec!["기본", "기타"])] {
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().join("vally.db");
            {
                let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
                sqlx::migrate!("./migrations").run_to(50, &pool).await.unwrap();
                for (position, name) in names.iter().enumerate() {
                    sqlx::query("INSERT INTO watch_groups (id, list_id, name, position) VALUES (?, ?, ?, ?)")
                        .bind(format!("G{position}")).bind(FIRST_LIST_ID).bind(name).bind(position as i64).execute(&pool).await.unwrap();
                }
                pool.close().await;
            }
            let db = AppDb::open(&path).await.unwrap();
            let migrated = get_watchlists(&db).await.unwrap();
            assert_eq!(migrated.lists[0].groups.iter().map(|group| group.name.as_str()).collect::<Vec<_>>(), expected);
        }
    }

    #[tokio::test]
    async fn the_heatmap_theme_migration_adds_an_empty_theme_document() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(23, &pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        assert_eq!(get_heatmap_themes(&db).await.unwrap(), HeatmapThemes { themes: Vec::new(), revision: Revision(0) });
        let saved = HeatmapThemes { themes: vec![HeatmapTheme { id: "T1".into(), name: "반도체".into(), symbols: vec![SymbolCode("042700".into()), SymbolCode("005930".into())] }], revision: Revision(1) };
        put_heatmap_themes(&db, &saved).await.unwrap();
        assert_eq!(get_heatmap_themes(&db).await.unwrap(), saved);
        assert!(matches!(put_heatmap_themes(&db, &saved).await, Err(StoreError::Stale(Revision(1)))));
    }

    #[tokio::test]
    async fn migration_moves_the_single_watchlist_into_the_first_list() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(2, &pool).await.unwrap();
            for (symbol, position) in [("005930", 0), ("IDX:001", 1), ("000660", 2)] {
                sqlx::query("INSERT INTO watchlist (symbol, position) VALUES (?, ?)").bind(symbol).bind(position).execute(&pool).await.unwrap();
            }
            sqlx::query("UPDATE watchlist_revision SET revision = 1794222949877").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_watchlists(&db).await.unwrap();
        assert_eq!(migrated, watch(vec![list(FIRST_LIST_ID, "기본", &["005930", "IDX:001", "000660"])], 1_794_222_949_877));
        assert!(matches!(put_watchlists(&db, &watch(vec![list(FIRST_LIST_ID, "기본", &[])], 1_794_222_949_877)).await, Err(StoreError::Stale(_))), "옛 탭의 늦은 저장은 여전히 막힌다");
    }

    #[tokio::test]
    async fn layout_migration_turns_cells_into_chart_windows_and_adds_the_side_windows() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(10, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, arrangement, sync, position, updated_at, revision) VALUES ('L2', '둘', '2h', '{}', 1, 50, 7)")
                .execute(&pool).await.unwrap();
            sqlx::query(
                "INSERT INTO layout_cells (layout_id, slot, symbol, venue, period, symbol_link, chart_settings) VALUES
                 ('L2', 0, '005930', 'nxt', '5m', 0, '{\"v\":1,\"left\":true}'), ('L2', 1, 'IDX:101', NULL, 'W', 1, '{\"v\":1}')",
            )
            .execute(&pool).await.unwrap();
            sqlx::query(
                "INSERT INTO drawings (id, symbol, tool, points, style, z, scope, layout_id, slot, updated_at, revision) VALUES
                 ('D1', 'IDX:101', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 0, 'cell', 'L2', 1, 40, 41),
                 ('D2', 'IDX:101', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 1, 'cell', 'L2', 3, 40, 42),
                 ('D3', 'IDX:101', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 2, 'layout', 'L2', NULL, 40, 43)",
            )
            .execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_layout(&db, "L2").await.unwrap();
        assert_eq!(
            kinds(&migrated),
            [
                ("cell-0", "chart".into(), None),
                ("cell-1", "chart".into(), Some(LinkColor::A)),
                ("watchlist", "watchlist".into(), None),
                ("screener", "screener".into(), None),
            ]
        );
        assert_eq!(
            migrated.windows[0].content,
            WindowContent::Chart { feed: parse_layout_feed("005930", Some(Venue::Nxt)).unwrap(), period: Period::M5, chart_settings: json!({"v": 1, "left": true}) }
        );
        assert!(matches!(&migrated.windows[1].content, WindowContent::Chart { feed: crate::api::ChartFeed(domain::Feed::Index(code)), period: Period::Week, .. } if code.as_str() == "101"));
        assert_eq!((migrated.placement.is_empty(), migrated.revision, migrated.updated_at), (true, Revision(7), UnixSeconds(50)));
        assert_eq!(kinds(&get_layout(&db, DEFAULT_ID).await.unwrap()).len(), 3, "기본 레이아웃도 차트 창 하나와 오른쪽 창 둘");

        let drawings = crate::drawings::list_drawings_of(&db, "IDX:101").await.unwrap();
        let scopes: Vec<_> = drawings.iter().map(|d| (d.id.as_str(), d.scope.clone(), d.revision)).collect();
        let layout_scope = crate::drawing_api::DrawingScope::Layout { layout_id: "L2".into() };
        assert_eq!(
            scopes,
            [
                ("D1", crate::drawing_api::DrawingScope::Cell { layout_id: "L2".into(), window_id: window_id("cell-1") }, Revision(41)),
                ("D2", layout_scope.clone(), Revision(42)),
                ("D3", layout_scope, Revision(43)),
            ],
            "slot 1은 창 cell-1, 없는 칸을 가리키던 드로잉은 이 레이아웃으로 넓힌다"
        );
    }

    #[tokio::test]
    async fn objects_window_migration_drops_only_that_window_and_unhides_drawings_keeping_revisions() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(18, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L3', '셋', '{}', 1, 50, 7)").execute(&pool).await.unwrap();
            for (position, id, kind) in [(0, "c", "chart"), (1, "w", "watchlist"), (2, "s", "screener"), (3, "o", "objects")] {
                let (symbol, period, settings) = if kind == "chart" { (Some("005930"), Some("D"), Some("{}")) } else { (None, None, None) };
                let venue = if kind == "chart" { Some("combined") } else { None };
                sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L3', ?, ?, ?, ?, ?, ?, ?)")
                    .bind(id).bind(position).bind(kind).bind(symbol).bind(venue).bind(period).bind(settings).execute(&pool).await.unwrap();
            }
            sqlx::query(
                "INSERT INTO drawings (id, symbol, tool, points, style, locked, hidden, z, scope, layout_id, window_id, updated_at, revision) VALUES
                 ('D1', '005930', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 0, 1, 0, 'cell', 'L3', 'c', 40, 41),
                 ('D2', '005930', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 1, 0, 1, 'layout', 'L3', NULL, 40, 42)",
            )
            .execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_layout(&db, "L3").await.unwrap();
        assert_eq!(kinds(&migrated), [("c", "chart".into(), None), ("w", "watchlist".into(), None), ("s", "screener".into(), None)], "개체 목록 창만 없어진다");
        let drawings = crate::drawings::list_drawings_of(&db, "005930").await.unwrap();
        let seen: Vec<_> = drawings.iter().map(|d| (d.id.as_str(), d.hidden, d.locked, d.revision)).collect();
        assert_eq!(seen, [("D1", false, false, Revision(41)), ("D2", false, true, Revision(42))], "숨겼던 드로잉도 보이고 revision은 그대로다");
        assert_eq!(drawings[0].scope, crate::drawing_api::DrawingScope::Cell { layout_id: "L3".into(), window_id: window_id("c") });
    }

    #[tokio::test]
    async fn removed_windows_migration_drops_only_those_windows_and_keeps_the_layout_revision() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(48, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L3', '셋', '{}', 1, 50, 7)").execute(&pool).await.unwrap();
            for (position, id, kind) in [(0, "i", "indicators"), (1, "c", "chart"), (2, "p", "portfolio"), (3, "w", "watchlist"), (4, "s1", "scanner"), (5, "s2", "scanner"), (6, "t", "themes")] {
                let (symbol, period, settings) = if kind == "chart" { (Some("005930"), Some("D"), Some("{}")) } else { (None, None, None) };
                let venue = if kind == "chart" { Some("combined") } else { None };
                sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L3', ?, ?, ?, ?, ?, ?, ?)")
                    .bind(id).bind(position).bind(kind).bind(symbol).bind(venue).bind(period).bind(settings).execute(&pool).await.unwrap();
            }
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_layout(&db, "L3").await.unwrap();
        assert_eq!(kinds(&migrated), [("c", "chart".into(), None), ("w", "watchlist".into(), None), ("t", "themes".into(), None)], "지표·계좌 모아보기·스캐너 창만 없어진다");
        assert_eq!(migrated.revision, Revision(7));
    }

    #[test]
    fn a_layout_body_with_a_removed_window_kind_is_rejected_as_an_unknown_kind() {
        for kind in ["objects", "indicators", "portfolio", "scanner"] {
            let body = json!({"id": "L2", "name": "둘", "sync": {}, "revision": 1, "placement": {}, "windows": [
                {"id": "c", "link": null, "kind": "chart", "symbol": "005930", "venue": "krx", "period": "D", "chartSettings": {}},
                {"id": "o", "link": null, "kind": kind}
            ]});
            assert!(serde_json::from_value::<LayoutInput>(body).is_err(), "{kind}");
        }
    }

    fn stateful_windows() -> Vec<LayoutWindow> {
        let pinned = |content: WindowContent| side(content);
        let mut windows = vec![chart("c", "005930", Some(Venue::Krx))];
        windows.push(pinned(WindowContent::Watchlist { list: Some("L-등락".into()), view: None, grid: None }));
        windows.push(pinned(WindowContent::Screener { screen: Some("S1".into()) }));
        windows.push(pinned(WindowContent::Trades { symbol: Some(SymbolCode("000660".into())) }));
        windows.push(pinned(WindowContent::Book { symbol: Some(SymbolCode("0000D0".into())) }));
        windows.push(pinned(WindowContent::Program { symbol: Some(SymbolCode("035720".into())) }));
        windows.push(pinned(WindowContent::Brokers { symbol: Some(SymbolCode("005930".into())), view: None, cards: None }));
        windows.push(pinned(WindowContent::Order { venue: Venue::Nxt, symbol: Some(SymbolCode("373220".into())) }));
        windows
    }

    #[tokio::test]
    async fn window_state_fields_round_trip_through_the_database() {
        let db = AppDb::test_temp().await;
        let windows = stateful_windows();
        put_layout(&db, &layout("L2", "창별 상태", windows.clone()), UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "L2").await.unwrap().windows, windows);

        let blank: Vec<_> = stateful_windows()
            .into_iter()
            .map(|mut w| {
                w.content = serde_json::from_value(json!({"kind": window_kind(&w.content), "symbol": "005930", "period": "D", "venue": "krx", "chartSettings": {}})).unwrap();
                w
            })
            .collect();
        put_layout(&db, &layout_at("L2", "창별 상태", blank.clone(), 2), UnixSeconds(101)).await.unwrap();
        assert_eq!(get_layout(&db, "L2").await.unwrap().windows, blank);
    }

    #[test]
    fn window_json_without_the_state_fields_reads_as_none() {
        let read = |w: serde_json::Value| serde_json::from_value::<LayoutWindow>(w).unwrap().content;
        assert_eq!(read(json!({"id": "w", "link": null, "kind": "watchlist"})), WindowContent::Watchlist { list: None, view: None, grid: None });
        assert_eq!(read(json!({"id": "w", "link": null, "kind": "screener"})), WindowContent::Screener { screen: None });
        assert_eq!(read(json!({"id": "w", "link": null, "kind": "book"})), WindowContent::Book { symbol: None });
        assert_eq!(read(json!({"id": "w", "link": null, "kind": "order", "venue": "nxt"})), WindowContent::Order { venue: Venue::Nxt, symbol: None });
        assert_eq!(read(json!({"id": "w", "link": null, "kind": "trades", "symbol": null})), WindowContent::Trades { symbol: None });
        let written = serde_json::to_value(LayoutWindow { id: window_id("w"), link: None, content: WindowContent::Watchlist { list: None, view: None, grid: None } }).unwrap();
        assert_eq!(written, json!({"id": "w", "link": null, "kind": "watchlist"}), "비어 있으면 JSON에 쓰지 않는다");
    }

    #[test]
    fn a_state_field_on_another_kind_is_dropped_on_reading_not_stored() {
        let read = |w: serde_json::Value| serde_json::from_value::<LayoutWindow>(w).unwrap().content;
        assert_eq!(read(json!({"id": "w", "link": null, "kind": "trades", "list": "L1", "screen": "S1"})), WindowContent::Trades { symbol: None });
        assert_eq!(read(json!({"id": "w", "link": null, "kind": "watchlist", "symbol": "005930", "screen": "S1"})), WindowContent::Watchlist { list: None, view: None, grid: None });
        assert_eq!(read(json!({"id": "w", "link": null, "kind": "screener", "list": "L1"})), WindowContent::Screener { screen: None });
    }

    #[test]
    fn check_layout_rejects_an_index_pin_and_malformed_ids_but_not_unknown_ones() {
        let with = |content: WindowContent| {
            let mut windows = vec![chart("c", "005930", Some(Venue::Krx))];
            windows.push(LayoutWindow { id: window_id("w"), link: None, content });
            layout("L2", "검사", windows)
        };
        let check = |content: WindowContent| crate::setup_documents::check_layout("L2", &with(content));
        for kind in [
            WindowContent::Trades { symbol: Some(SymbolCode("IDX:001".into())) },
            WindowContent::Book { symbol: Some(SymbolCode("IDX:101".into())) },
            WindowContent::Order { venue: Venue::Krx, symbol: Some(SymbolCode("IDX:001".into())) },
            WindowContent::Program { symbol: Some(SymbolCode("5930".into())) },
            WindowContent::Brokers { symbol: Some(SymbolCode("abcdef".into())), view: None, cards: None },
            WindowContent::Watchlist { list: Some(String::new()), view: None, grid: None },
            WindowContent::Watchlist { list: Some("x".repeat(setup::MAX_WATCHLIST_ID_BYTES + 1)), view: None, grid: None },
            WindowContent::Screener { screen: Some(String::new()) },
            WindowContent::Screener { screen: Some("x".repeat(65)) },
        ] {
            let failure = check(kind.clone()).expect_err(&format!("{kind:?}"));
            assert!(matches!(failure, crate::setup_documents::Refusal::Invalid(_)), "{kind:?}");
        }
        assert!(check(WindowContent::Trades { symbol: Some(SymbolCode("005930".into())) }).is_ok());
        assert!(check(WindowContent::Watchlist { list: Some("지워진 목록".into()), view: None, grid: None }).is_ok(), "없는 id여도 형식만 맞으면 받는다");
        assert!(check(WindowContent::Screener { screen: Some("x".repeat(64)) }).is_ok());
    }

    #[tokio::test]
    async fn window_state_migration_keeps_windows_and_cell_drawings_and_adds_null_columns() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(19, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L3', '셋', '{}', 1, 50, 7)").execute(&pool).await.unwrap();
            for (position, id, kind, link, venue) in [
                (0, "c", "chart", Some("b"), Some("nxt")),
                (1, "w", "watchlist", None, None),
                (2, "s", "screener", None, None),
                (3, "t", "trades", Some("j"), None),
                (4, "o", "order", None, Some("krx")),
            ] {
                let chart = kind == "chart";
                sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, link, symbol, venue, period, chart_settings) VALUES ('L3', ?, ?, ?, ?, ?, ?, ?, ?)")
                    .bind(id).bind(position).bind(kind).bind(link).bind(chart.then_some("005930")).bind(venue).bind(chart.then_some("D")).bind(chart.then_some("{\"v\":1}"))
                    .execute(&pool).await.unwrap();
            }
            sqlx::query(
                "INSERT INTO drawings (id, symbol, tool, points, style, z, scope, layout_id, window_id, updated_at, revision) VALUES
                 ('D1', '005930', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 0, 'cell', 'L3', 'c', 40, 41)",
            )
            .execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_layout(&db, "L3").await.unwrap();
        assert_eq!(
            kinds(&migrated),
            [
                ("c", "chart".into(), Some(LinkColor::B)),
                ("w", "watchlist".into(), None),
                ("s", "screener".into(), None),
                ("t", "trades".into(), Some(LinkColor::J)),
                ("o", "order".into(), None)
            ]
        );
        assert_eq!(migrated.windows[1].content, WindowContent::Watchlist { list: None, view: None, grid: None });
        assert_eq!(migrated.windows[2].content, WindowContent::Screener { screen: None });
        assert_eq!(migrated.windows[3].content, WindowContent::Trades { symbol: None });
        assert_eq!(migrated.windows[4].content, WindowContent::Order { venue: Venue::Krx, symbol: None });
        assert_eq!(migrated.windows[0].content, WindowContent::Chart { feed: parse_layout_feed("005930", Some(Venue::Nxt)).unwrap(), period: Period::Day, chart_settings: json!({"v": 1}) });
        let state: (Option<String>, Option<String>, Option<String>) =
            sqlx::query_as("SELECT symbol, list, screen FROM layout_windows WHERE layout_id = 'L3' AND kind IN ('watchlist', 'screener', 'trades', 'order') AND (symbol IS NOT NULL OR list IS NOT NULL OR screen IS NOT NULL)")
                .fetch_optional(db.read()).await.unwrap().unwrap_or_default();
        assert_eq!(state, (None, None, None), "새 열은 NULL이다");

        let drawings = crate::drawings::list_drawings_of(&db, "005930").await.unwrap();
        assert_eq!(drawings.iter().map(|d| (d.id.as_str(), d.revision)).collect::<Vec<_>>(), [("D1", Revision(41))]);
        assert_eq!(drawings[0].scope, crate::drawing_api::DrawingScope::Cell { layout_id: "L3".into(), window_id: window_id("c") });
        let check = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).foreign_keys(true)).await.unwrap();
        assert!(sqlx::query("PRAGMA foreign_key_check").fetch_all(&check).await.unwrap().is_empty(), "외래 키 위반이 없다");

        let windows = stateful_windows();
        put_layout(&db, &layout_at("L3", "셋", windows.clone(), 8), UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "L3").await.unwrap().windows, windows);
        for bad in [
            "INSERT INTO layout_windows (layout_id, id, position, kind, symbol) VALUES ('L3', 'x', 90, 'trades', 'IDX:001')",
            "INSERT INTO layout_windows (layout_id, id, position, kind, symbol) VALUES ('L3', 'x', 90, 'watchlist', '005930')",
            "INSERT INTO layout_windows (layout_id, id, position, kind, list) VALUES ('L3', 'x', 90, 'trades', 'L1')",
            "INSERT INTO layout_windows (layout_id, id, position, kind, screen) VALUES ('L3', 'x', 90, 'watchlist', 'S1')",
            "INSERT INTO layout_windows (layout_id, id, position, kind, period) VALUES ('L3', 'x', 90, 'book', 'D')",
        ] {
            assert!(sqlx::query(bad).execute(&check).await.is_err(), "{bad}");
        }
        check.close().await;
    }

    #[tokio::test]
    async fn link_colors_ten_migration_keeps_windows_and_cell_drawings_and_widens_the_link_check() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(13, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L3', '셋', '{}', 1, 50, 7)").execute(&pool).await.unwrap();
            for (position, id, link) in [(0, "w-a", Some("a")), (1, "w-b", Some("b")), (2, "w-c", Some("c")), (3, "w-none", None)] {
                sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, link, symbol, venue, period, chart_settings) VALUES ('L3', ?, ?, 'chart', ?, '005930', 'combined', 'D', '{}')")
                    .bind(id).bind(position).bind(link).execute(&pool).await.unwrap();
            }
            sqlx::query(
                "INSERT INTO drawings (id, symbol, tool, points, style, z, scope, layout_id, window_id, updated_at, revision) VALUES
                 ('D1', '005930', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 0, 'cell', 'L3', 'w-b', 40, 41),
                 ('D2', '005930', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 1, 'cell', 'L3', 'w-none', 40, 42)",
            )
            .execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_layout(&db, "L3").await.unwrap();
        assert_eq!(
            kinds(&migrated),
            [("w-a", "chart".into(), Some(LinkColor::A)), ("w-b", "chart".into(), Some(LinkColor::B)), ("w-c", "chart".into(), Some(LinkColor::C)), ("w-none", "chart".into(), None)]
        );
        let drawings = crate::drawings::list_drawings_of(&db, "005930").await.unwrap();
        let scopes: Vec<_> = drawings.iter().map(|d| (d.id.as_str(), d.scope.clone())).collect();
        assert_eq!(
            scopes,
            [
                ("D1", crate::drawing_api::DrawingScope::Cell { layout_id: "L3".into(), window_id: window_id("w-b") }),
                ("D2", crate::drawing_api::DrawingScope::Cell { layout_id: "L3".into(), window_id: window_id("w-none") }),
            ],
            "이 칸 드로잉이 그대로 창을 가리킨다"
        );

        let check = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).foreign_keys(true)).await.unwrap();
        let violations = sqlx::query("PRAGMA foreign_key_check").fetch_all(&check).await.unwrap();
        assert!(violations.is_empty(), "외래 키 위반이 없다");

        let colors = [LinkColor::D, LinkColor::E, LinkColor::F, LinkColor::G, LinkColor::H, LinkColor::I, LinkColor::J];
        let windows: Vec<_> = colors
            .iter()
            .enumerate()
            .map(|(i, color)| LayoutWindow { link: Some(*color), ..chart(&format!("w{i}"), "005930", Some(Venue::Combined)) })
            .collect();
        put_layout(&db, &layout_at("L3", "셋", windows.clone(), 8), UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "L3").await.unwrap().windows, windows, "d~j도 저장해 다시 읽는다");

        let rejected = sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, link) VALUES ('L3', 'bad', 99, 'watchlist', 'k')").execute(&check).await;
        assert!(rejected.is_err(), "k는 CHECK가 거부한다");
        check.close().await;
    }

    #[tokio::test]
    async fn quarterly_and_yearly_chart_periods_survive_storage() {
        let db = AppDb::test_temp().await;
        let with_period = |mut w: LayoutWindow, p: Period| {
            if let WindowContent::Chart { period, .. } = &mut w.content {
                *period = p;
            }
            w
        };
        let windows = vec![with_period(chart("q", "005930", Some(Venue::Combined)), Period::Quarter), with_period(chart("y", "IDX:001", None), Period::Year)];
        let input = layout("QY", "분기·연간", windows.clone());
        let saved = put_layout(&db, &input, UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "QY").await.unwrap(), saved);
        assert_eq!(saved.windows, windows);
    }

    #[tokio::test]
    async fn layout_upsert_replaces_windows_and_lists_in_position_order() {
        let db = AppDb::test_temp().await;
        let seeded = get_layout(&db, DEFAULT_ID).await.unwrap();
        assert_eq!(seeded.name, "기본");
        assert_eq!(
            kinds(&seeded),
            [("cell-0", "chart".into(), None), ("watchlist", "watchlist".into(), None), ("screener", "screener".into(), None)]
        );
        assert!(matches!(&seeded.windows[0].content, WindowContent::Chart { feed: crate::api::ChartFeed(domain::Feed::Index(code)), .. } if code.as_str() == "001"));
        assert!(seeded.placement.is_empty());

        let mut linked = chart("right", "005930", Some(Venue::Nxt));
        linked.link = Some(LinkColor::B);
        let mut screener = side(WindowContent::Screener { screen: None });
        screener.link = Some(LinkColor::C);
        let mut last = chart("last", "000660", Some(Venue::Krx));
        last.link = Some(LinkColor::J);
        let windows = vec![screener, linked, side(WindowContent::Themes), chart("left", "IDX:101", None), side(WindowContent::Trades { symbol: None }), last];
        let saved = put_layout(&db, &layout("L2", "둘", windows.clone()), UnixSeconds(100)).await.unwrap();
        let read = get_layout(&db, "L2").await.unwrap();
        assert_eq!(saved, read);
        assert_eq!(read.windows, windows, "창의 순서, 연동 색, 차트 창의 내용을 그대로 돌려준다");
        assert_eq!(serde_json::Value::Object(read.placement.clone()), json!({"v": 1, "windows": 6, "future": {"dock": null}}), "배치는 모르는 키도 그대로");
        assert_eq!(read.sync, LayoutSync { crosshair: false, scroll: true, crosshair_scope: CrosshairScope::Symbol });

        let one = layout_at("L2", "둘 바꿈", vec![chart("only", "000660", Some(Venue::Krx))], 2);
        put_layout(&db, &one, UnixSeconds(200)).await.unwrap();
        let read = get_layout(&db, "L2").await.unwrap();
        assert_eq!((read.windows.len(), read.updated_at, read.name.as_str()), (1, UnixSeconds(200), "둘 바꿈"), "창을 통째로 바꾼다");

        let names: Vec<_> = list_layouts(&db).await.unwrap().into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["기본", "둘 바꿈"], "바꿔도 자리는 그대로");
        assert!(matches!(get_layout(&db, "nope").await, Err(StoreError::NotFound)));
    }

    fn market_windows() -> Vec<LayoutWindow> {
        vec![side(WindowContent::Trades { symbol: None }), side(WindowContent::Book { symbol: None }), side(WindowContent::Program { symbol: None }), side(WindowContent::Brokers { symbol: None, view: None, cards: None }), side(WindowContent::Order { venue: Venue::Nxt, symbol: None })]
    }

    #[tokio::test]
    async fn market_window_kinds_round_trip_with_their_link_colors() {
        let db = AppDb::test_temp().await;
        let mut windows = vec![chart("c", "005930", Some(Venue::Krx))];
        windows.extend(market_windows());
        windows[1].link = Some(LinkColor::A);
        windows[4].link = Some(LinkColor::J);
        windows[5].link = Some(LinkColor::B);
        put_layout(&db, &layout("L2", "시세 창", windows.clone()), UnixSeconds(100)).await.unwrap();
        let read = get_layout(&db, "L2").await.unwrap();
        assert_eq!(read.windows, windows);
        assert_eq!(kinds(&read).iter().map(|(_, kind, _)| kind.as_str()).collect::<Vec<_>>(), ["chart", "trades", "book", "program", "brokers", "order"]);
    }

    #[tokio::test]
    async fn normal_order_window_round_trips() {
        let db = AppDb::test_temp().await;
        let windows = vec![chart("c", "005930", Some(Venue::Krx)), LayoutWindow { id: window_id("no1"), link: Some(LinkColor::A), content: WindowContent::NormalOrder }];
        put_layout(&db, &layout("L-NO", "일반주문", windows.clone()), UnixSeconds(100)).await.unwrap();
        let read = get_layout(&db, "L-NO").await.unwrap();
        assert_eq!(read.windows, windows);
        assert_eq!(kinds(&read).iter().map(|(_, kind, _)| kind.as_str()).collect::<Vec<_>>(), ["chart", "normal_order"]);
    }

    fn every_ranking() -> Vec<Ranking> {
        let excludes = Excludes { etf_etn: true, preferred: false };
        let kept = Excludes { etf_etn: false, preferred: true };
        vec![
            Ranking::TradeAmount { market: RankingMarket::All, venue: Venue::Krx, excludes, exclude_managed: false },
            Ranking::TradeVolume { market: RankingMarket::Kospi, venue: Venue::Nxt, session: TradingSession::AfterHours, excludes: kept, exclude_managed: true },
            Ranking::Turnover { market: RankingMarket::Kosdaq, venue: Venue::Combined, excludes, exclude_managed: true },
            Ranking::VolumeSurge { market: RankingMarket::All, venue: Venue::Krx, baseline: SurgeBaseline::Minutes5, sort: SurgeSort::DropRate, excludes, exclude_managed: false },
            Ranking::Gainers { market: RankingMarket::Kospi, venue: Venue::Krx, include_limit: true, min_trade_amount: MinTradeAmount::AtLeast1Billion, excludes, exclude_managed: true },
            Ranking::Losers { market: RankingMarket::Kosdaq, venue: Venue::Nxt, include_limit: false, min_trade_amount: MinTradeAmount::AtLeast10Billion, excludes: kept, exclude_managed: false },
            Ranking::Expected { market: RankingMarket::All, venue: Venue::Combined, sort: ExpectedSort::Losers, excludes, exclude_managed: true },
            Ranking::InvestorNetBuy { market: RankingMarket::Kosdaq, investor: RankingInvestor::PensionFund, direction: NetDirection::NetSell, unit: TradeUnit::Quantity, excludes },
            Ranking::ForeignStreak { market: RankingMarket::Kospi, venue: Venue::Krx, direction: NetDirection::NetSell, excludes: kept },
            Ranking::Program { market: Market::Kosdaq, venue: Venue::Nxt, direction: NetDirection::NetBuy, excludes },
            Ranking::BidAskBalance { market: Market::Kospi, venue: Venue::Combined, sort: BalanceSort::SellRatio, excludes, exclude_managed: true },
            Ranking::CreditRatio { market: RankingMarket::All, venue: Venue::Krx, excludes: kept, exclude_managed: false },
            Ranking::MostViewed { span: ViewSpan::Hour1, excludes },
        ]
    }

    fn ranking_window(id: &str, ranking: Ranking) -> LayoutWindow {
        LayoutWindow { id: window_id(id), link: Some(LinkColor::C), content: WindowContent::Ranking { ranking } }
    }

    #[tokio::test]
    async fn every_ranking_kind_round_trips_through_a_layout_with_its_conditions() {
        let db = AppDb::test_temp().await;
        let rankings = every_ranking();
        assert_eq!(rankings.len(), 13);
        let kinds_seen: std::collections::BTreeSet<_> = rankings.iter().map(|r| serde_json::to_value(r).unwrap()["kind"].as_str().unwrap().to_owned()).collect();
        assert_eq!(kinds_seen.len(), 13, "순위 종류마다 하나씩이다");
        let mut windows = vec![chart("c", "005930", Some(Venue::Krx))];
        windows.extend(rankings.iter().enumerate().map(|(n, ranking)| ranking_window(&format!("ranking-{n}"), *ranking)));
        put_layout(&db, &layout("L2", "순위 창", windows.clone()), UnixSeconds(100)).await.unwrap();
        let read = get_layout(&db, "L2").await.unwrap();
        assert_eq!(read.windows, windows);
        assert!(kinds(&read).iter().skip(1).all(|(_, kind, link)| kind == "ranking" && *link == Some(LinkColor::C)));
        let stored: Vec<(String, Option<String>)> = sqlx::query_as("SELECT kind, ranking FROM layout_windows WHERE layout_id = 'L2' AND kind <> 'chart' ORDER BY position").fetch_all(db.read()).await.unwrap();
        assert_eq!(stored.len(), 13);
        assert!(stored.iter().all(|(kind, ranking)| kind == "ranking" && ranking.is_some()));

        let replaced = vec![chart("c", "005930", Some(Venue::Krx)), side(WindowContent::Trades { symbol: None })];
        put_layout(&db, &layout_at("L2", "순위 창", replaced.clone(), 2), UnixSeconds(101)).await.unwrap();
        assert_eq!(get_layout(&db, "L2").await.unwrap().windows, replaced);
        let leftovers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM layout_windows WHERE ranking IS NOT NULL").fetch_one(db.read()).await.unwrap();
        assert_eq!(leftovers, 0, "순위 창을 바꿔 치우면 순위 열도 남지 않는다");
    }

    #[tokio::test]
    async fn a_stored_ranking_that_cannot_be_read_makes_the_layout_read_fail_as_corrupt() {
        let db = AppDb::test_temp().await;
        let windows = vec![chart("c", "005930", Some(Venue::Krx)), ranking_window("r", every_ranking().remove(0))];
        put_layout(&db, &layout("L2", "손상", windows), UnixSeconds(100)).await.unwrap();
        for broken in [r#"{"kind":"nope"}"#, r#"{"kind":"tradeAmount"}"#, r#"{"kind":"tradeAmount","market":"all","venue":"krx","excludes":{"etfEtn":true,"preferred":false},"excludeManaged":"yes"}"#, "[]", "null", "7"] {
            let mut tx = db.begin_write().await.unwrap();
            sqlx::query("UPDATE layout_windows SET ranking = ? WHERE layout_id = 'L2' AND id = 'r'").bind(broken).execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();
            let err = get_layout(&db, "L2").await.unwrap_err();
            assert!(matches!(&err, StoreError::Db(e) if e.0.contains("순위 창")), "{broken}: {err:?}");
        }
    }

    #[tokio::test]
    async fn layout_db_checks_that_only_ranking_windows_carry_a_ranking() {
        let db = AppDb::test_temp().await;
        let ranking = serde_json::to_string(&every_ranking()[0]).unwrap();
        let mut tx = db.begin_write().await.unwrap();
        sqlx::query("INSERT INTO layouts (id, name, sync, placement, position, updated_at, revision) VALUES ('L2', '검사', '{}', '{}', 1, 1, 1)").execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
        for (kind, ranking) in [
            ("ranking", None),
            ("watchlist", Some(ranking.as_str())),
            ("chart", Some(ranking.as_str())),
            ("trades", Some(ranking.as_str())),
            ("ranking", Some("{not json")),
        ] {
            let mut tx = db.begin_write().await.unwrap();
            let err = sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, ranking) VALUES ('L2', 'x', 0, ?, ?)").bind(kind).bind(ranking).execute(&mut *tx).await.unwrap_err();
            assert!(matches!(&err, sqlx::Error::Database(e) if e.message().contains("CHECK")), "{kind} {ranking:?}: {err:?}");
            tx.rollback().await.unwrap();
        }
        let mut tx = db.begin_write().await.unwrap();
        sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, ranking) VALUES ('L2', 'x', 0, 'ranking', ?)").bind(&ranking).execute(&mut *tx).await.unwrap();
        for (symbol, venue, list) in [(Some("005930"), None, None), (None, Some("krx"), None), (None, None, Some("L1"))] {
            let err = sqlx::query("UPDATE layout_windows SET symbol = ?, venue = ?, list = ? WHERE layout_id = 'L2' AND id = 'x'").bind(symbol).bind(venue).bind(list).execute(&mut *tx).await.unwrap_err();
            assert!(matches!(&err, sqlx::Error::Database(e) if e.message().contains("CHECK")), "{symbol:?} {venue:?} {list:?}: {err:?}");
        }
        tx.rollback().await.unwrap();
    }

    #[tokio::test]
    async fn ranking_window_migration_keeps_every_existing_window_and_its_state() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        let windows = stateful_windows();
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(20, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L3', '셋', '{}', 1, 50, 7)").execute(&pool).await.unwrap();
            for (position, w) in windows.iter().enumerate() {
                let (symbol, venue, period, chart_settings, list, screen) = match &w.content {
                    WindowContent::Chart { feed, period, chart_settings } => (Some(feed.0.symbol().as_wire()), feed.0.venue().map(|v| v.as_wire().to_owned()), Some(wire_name(period)), Some(chart_settings.to_string()), None, None),
                    WindowContent::Order { venue, symbol } => (symbol.as_ref().map(|s| s.0.clone()), Some(wire_name(venue)), None, None, None, None),
                    WindowContent::Watchlist { list, .. } => (None, None, None, None, list.clone(), None),
                    WindowContent::Screener { screen } => (None, None, None, None, None, screen.clone()),
                    WindowContent::Trades { symbol } | WindowContent::Book { symbol } | WindowContent::Program { symbol } | WindowContent::Brokers { symbol, .. } => (symbol.as_ref().map(|s| s.0.clone()), None, None, None, None, None),
                    WindowContent::Ranking { .. } | WindowContent::PreMarket { .. } | WindowContent::Themes | WindowContent::TapeMatrix { .. } | WindowContent::Whale | WindowContent::Similar { .. } | WindowContent::IndexIntraday { .. } | WindowContent::Investors { .. } | WindowContent::News { .. } | WindowContent::NormalOrder => unreachable!(),
                };
                sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, link, symbol, venue, period, chart_settings, list, screen) VALUES ('L3', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
                    .bind(w.id.as_str()).bind(position as i64).bind(window_kind(&w.content)).bind(w.link.as_ref().map(wire_name)).bind(symbol).bind(venue).bind(period).bind(chart_settings).bind(list).bind(screen)
                    .execute(&pool).await.unwrap();
            }
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        assert_eq!(get_layout(&db, "L3").await.unwrap().windows, windows);
        let ranked: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM layout_windows WHERE ranking IS NOT NULL").fetch_one(db.read()).await.unwrap();
        assert_eq!(ranked, 0);
        let check = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).foreign_keys(true)).await.unwrap();
        assert!(sqlx::query("PRAGMA foreign_key_check").fetch_all(&check).await.unwrap().is_empty());
        check.close().await;

        let mut with_ranking = windows.clone();
        with_ranking.push(ranking_window("ranking", every_ranking().remove(4)));
        put_layout(&db, &layout_at("L3", "셋", with_ranking.clone(), 8), UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "L3").await.unwrap().windows, with_ranking);
    }

    #[test]
    fn check_layout_accepts_ranking_windows_up_to_the_window_limit() {
        let mut windows = vec![chart("c", "005930", Some(Venue::Krx))];
        windows.extend(every_ranking().into_iter().enumerate().map(|(n, ranking)| ranking_window(&format!("ranking-{n}"), ranking)));
        assert!(crate::setup_documents::check_layout("L2", &layout("L2", "순위", windows)).is_ok());
    }

    #[test]
    fn a_ranking_window_body_without_its_conditions_is_rejected() {
        let body = |window: serde_json::Value| json!({"id": "L2", "name": "둘", "sync": {}, "revision": 1, "placement": {}, "windows": [window]});
        assert!(serde_json::from_value::<LayoutInput>(body(json!({"id": "r", "link": null, "kind": "ranking"}))).is_err());
        assert!(serde_json::from_value::<LayoutInput>(body(json!({"id": "r", "link": null, "kind": "ranking", "ranking": {"kind": "nope"}}))).is_err());
        let ok = json!({"id": "r", "link": "a", "kind": "ranking", "ranking": {"kind": "mostViewed", "span": "minute1", "excludes": {"etfEtn": true, "preferred": false}}});
        assert!(serde_json::from_value::<LayoutInput>(body(ok)).is_ok());
        let kospi_only = json!({"id": "r", "link": null, "kind": "ranking", "ranking": {"kind": "program", "market": "all", "venue": "krx", "direction": "netBuy", "excludes": {"etfEtn": true, "preferred": false}}});
        assert!(serde_json::from_value::<LayoutInput>(body(kospi_only)).is_err(), "프로그램 순위에는 시장 전체가 없다");
    }

    fn same_kind_contents() -> Vec<WindowContent> {
        vec![
            WindowContent::Watchlist { list: None, view: None, grid: None },
            WindowContent::Screener { screen: None },
            WindowContent::Trades { symbol: None },
            WindowContent::Book { symbol: None },
            WindowContent::Program { symbol: None },
            WindowContent::Brokers { symbol: None, view: None, cards: None },
            WindowContent::Order { venue: Venue::Krx, symbol: None },
            WindowContent::Ranking { ranking: every_ranking().remove(0) },
            WindowContent::PreMarket { symbol: None },
        ]
    }

    fn windows_of(kinds: &[WindowContent], extra_ids: &str) -> Vec<LayoutWindow> {
        let mut windows = vec![chart("c", "005930", Some(Venue::Krx))];
        windows.extend(kinds.iter().cloned().map(side));
        windows.extend(kinds.iter().cloned().map(|content| LayoutWindow { id: window_id(&format!("{}-{extra_ids}", window_kind(&content))), link: Some(LinkColor::B), content }));
        windows
    }

    #[test]
    fn two_windows_of_a_kind_are_accepted() {
        let twice = windows_of(&same_kind_contents(), "2");
        assert!(crate::setup_documents::check_layout("L2", &layout("L2", "둘", twice)).is_ok());    }

    #[test]
    fn a_layout_holds_up_to_fifty_windows() {
        let layout_of = |count: usize| {
            let mut windows = vec![chart("c", "005930", Some(Venue::Krx))];
            windows.extend((1..count).map(|n| LayoutWindow { id: window_id(&format!("trades-{n}")), link: None, content: WindowContent::Trades { symbol: None } }));
            layout("L2", "많음", windows)
        };
        assert!(crate::setup_documents::check_layout("L2", &layout_of(50)).is_ok());
        assert!(crate::setup_documents::check_layout("L2", &layout_of(51)).is_err());
    }

    #[tokio::test]
    async fn windows_of_the_same_kind_round_trip_with_their_own_link_colors() {
        let db = AppDb::test_temp().await;
        let mut windows = windows_of(&same_kind_contents(), "2");
        windows[1].link = Some(LinkColor::A);
        let second_order = windows.iter().position(|w| w.id.as_str() == "order-2").unwrap();
        windows[second_order] = LayoutWindow { id: window_id("order-2"), link: Some(LinkColor::J), content: WindowContent::Order { venue: Venue::Nxt, symbol: None } };
        put_layout(&db, &layout("L2", "같은 종류", windows.clone()), UnixSeconds(100)).await.unwrap();
        let read = get_layout(&db, "L2").await.unwrap();
        assert_eq!(read.windows, windows);
        let kinds = kinds(&read);
        assert_eq!(kinds.iter().filter(|(_, kind, _)| kind == "trades").count(), 2);
        assert_eq!(kinds.iter().filter(|(_, kind, _)| kind == "order").count(), 2);
        assert_eq!(kinds.iter().filter(|(_, kind, _)| kind == "ranking").count(), 2);
    }

    #[tokio::test]
    async fn duplicate_name_conflicts_and_last_layout_cannot_be_deleted() {
        let db = AppDb::test_temp().await;
        let dup = layout("L2", "기본", vec![chart("c", "005930", Some(Venue::Combined))]);
        assert!(matches!(put_layout(&db, &dup, UnixSeconds(1)).await, Err(StoreError::Conflict(_))));
        assert!(matches!(delete_layout(&db, DEFAULT_ID, UnixSeconds(1)).await, Err(StoreError::Conflict(_))));
        assert!(matches!(delete_layout(&db, "nope", UnixSeconds(1)).await, Err(StoreError::NotFound)));

        put_layout(&db, &layout("L2", "둘", vec![chart("c", "005930", Some(Venue::Combined))]), UnixSeconds(1)).await.unwrap();
        delete_layout(&db, DEFAULT_ID, UnixSeconds(1)).await.unwrap();
        let windows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM layout_windows WHERE layout_id = ?").bind(DEFAULT_ID).fetch_one(db.read()).await.unwrap();
        assert_eq!(windows, 0, "foreign_keys가 켜져 있어 창도 함께 지워진다");
        assert!(matches!(delete_layout(&db, "L2", UnixSeconds(1)).await, Err(StoreError::Conflict(_))));
    }

    #[tokio::test]
    async fn layout_db_rejects_venue_on_an_index_and_a_stock_without_venue() {
        let db = AppDb::test_temp().await;
        let before = get_layout(&db, DEFAULT_ID).await.unwrap();
        for (symbol, venue) in [("IDX:001", Some("krx")), ("005930", None)] {
            let mut tx = db.begin_write().await.unwrap();
            let err = sqlx::query("UPDATE layout_windows SET symbol = ?, venue = ? WHERE layout_id = ? AND kind = 'chart'")
                .bind(symbol).bind(venue).bind(DEFAULT_ID).execute(&mut *tx).await.unwrap_err();
            assert!(matches!(&err, sqlx::Error::Database(e) if e.message().contains("CHECK")), "{err:?}");
            tx.rollback().await.unwrap();
            assert_eq!(get_layout(&db, DEFAULT_ID).await.unwrap(), before);
        }
    }

    #[tokio::test]
    async fn crosshair_scope_round_trips_and_a_stored_sync_without_it_reads_all() {
        let db = AppDb::test_temp().await;
        for (scope, revision) in [(CrosshairScope::Symbol, 1), (CrosshairScope::Link, 2), (CrosshairScope::All, 3)] {
            let mut input = layout_at("L2", "둘", vec![chart("only", "000660", Some(Venue::Krx))], revision);
            input.sync.crosshair_scope = scope;
            put_layout(&db, &input, UnixSeconds(100)).await.unwrap();
            assert_eq!(get_layout(&db, "L2").await.unwrap().sync.crosshair_scope, scope);
        }
        let mut tx = db.begin_write().await.unwrap();
        sqlx::query("UPDATE layouts SET sync = ? WHERE id = ?").bind(r#"{"crosshair":true,"scroll":true}"#).bind("L2").execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
        let read = get_layout(&db, "L2").await.unwrap();
        assert_eq!(read.sync, LayoutSync { crosshair: true, scroll: true, crosshair_scope: CrosshairScope::All });
    }

    #[tokio::test]
    async fn layout_reads_existing_flat_stock_and_index_rows() {
        let db = AppDb::test_temp().await;
        let cases = [("005930", Some("combined")), ("0158S0", Some("krx")), ("000660", Some("nxt")), ("IDX:101", None)];
        let mut tx = db.begin_write().await.unwrap();
        sqlx::query("DELETE FROM layout_windows WHERE layout_id = ?").bind(DEFAULT_ID).execute(&mut *tx).await.unwrap();
        for (position, (symbol, venue)) in cases.iter().enumerate() {
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES (?, ?, ?, 'chart', ?, ?, '5m', '{\"future\":[1,2]}')")
                .bind(DEFAULT_ID).bind(format!("saved-{position}")).bind(position as i64).bind(symbol).bind(venue).execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
        let read = get_layout(&db, DEFAULT_ID).await.unwrap();
        assert_eq!(read.windows.len(), cases.len());
        for (position, ((symbol, venue), window)) in cases.iter().zip(&read.windows).enumerate() {
            let WindowContent::Chart { feed, .. } = &window.content else { panic!("{window:?}") };
            assert_eq!(feed.0.symbol().as_wire(), *symbol);
            assert_eq!(feed.0.venue().map(|v| v.as_wire()), *venue);
            assert_eq!(serde_json::to_value(window).unwrap(), json!({
                "id": format!("saved-{position}"), "link": null, "kind": "chart", "symbol": symbol, "venue": venue,
                "period": "5m", "chartSettings": {"future": [1, 2]}
            }));
        }
    }

    #[tokio::test]
    async fn layout_read_rejects_malformed_stored_symbols() {
        let db = AppDb::test_temp().await;
        for (symbol, venue) in [("bad", Some("krx")), ("IDX:bad", None)] {
            let mut tx = db.begin_write().await.unwrap();
            sqlx::query("UPDATE layout_windows SET symbol = ?, venue = ? WHERE layout_id = ? AND kind = 'chart'")
                .bind(symbol).bind(venue).bind(DEFAULT_ID).execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();
            let err = get_layout(&db, DEFAULT_ID).await.unwrap_err();
            assert!(matches!(&err, StoreError::Db(e) if e.0.contains("차트 창")), "{symbol}: {err:?}");
        }
    }

    #[tokio::test]
    async fn older_or_equal_revisions_never_overwrite() {
        let db = AppDb::test_temp().await;
        let newest = watch(vec![list(FIRST_LIST_ID, "기본", &["005930", "000660"])], 20);
        put_watchlists(&db, &newest).await.unwrap();
        for stale in [19, 20] {
            let old = watch(vec![list(FIRST_LIST_ID, "기본", &["005930"])], stale);
            assert!(matches!(put_watchlists(&db, &old).await, Err(StoreError::Stale(Revision(20)))), "{stale}");
        }
        assert_eq!(get_watchlists(&db).await.unwrap(), newest);

        let new = layout_at("L2", "새", vec![chart("c", "005930", Some(Venue::Krx))], 20);
        put_layout(&db, &new, UnixSeconds(1)).await.unwrap();
        let old = layout_at("L2", "옛", vec![chart("c", "000660", Some(Venue::Krx))], 19);
        assert!(matches!(put_layout(&db, &old, UnixSeconds(2)).await, Err(StoreError::Stale(Revision(20)))));
        let read = get_layout(&db, "L2").await.unwrap();
        assert_eq!((read.name.as_str(), read.revision, read.updated_at), ("새", Revision(20), UnixSeconds(1)));

        let ui = |theme: &str| -> UiState { serde_json::from_value(json!({"lastLayoutId": null, "theme": theme})).unwrap() };
        put_ui_state(&db, &ui("light"), Revision(20)).await.unwrap();
        assert!(matches!(put_ui_state(&db, &ui("dark"), Revision(20)).await, Err(StoreError::Stale(Revision(20)))));
        let read = get_ui_state(&db).await.unwrap();
        assert_eq!(serde_json::to_value(read).unwrap(), json!({"lastLayoutId": null, "theme": "light", "revision": 20}));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn get_layout_never_mixes_two_commits() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        AppDb::copy_test_template(&path);
        let db = AppDb::open(&path).await.unwrap();
        let one = layout("R", "race", vec![chart("a", "005930", Some(Venue::Krx))]);
        let two = layout("R", "race", vec![chart("a", "005930", Some(Venue::Krx)), chart("b", "000660", Some(Venue::Krx)), side(WindowContent::Watchlist { list: None, view: None, grid: None })]);
        put_layout(&db, &one, UnixSeconds(0)).await.unwrap();
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let writer = {
            let (db, stop) = (db.clone(), stop.clone());
            tokio::spawn(async move {
                for i in 0..400 {
                    let next = LayoutInput { revision: Revision(i + 2), ..if i % 2 == 0 { two.clone() } else { one.clone() } };
                    put_layout(&db, &next, UnixSeconds(i)).await.unwrap();
                }
                stop.store(true, std::sync::atomic::Ordering::SeqCst);
            })
        };
        let readers: Vec<_> = (0..4)
            .map(|_| {
                let (db, stop) = (db.clone(), stop.clone());
                tokio::spawn(async move {
                    let (mut reads, mut torn) = (0, Vec::new());
                    while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                        let l = get_layout(&db, "R").await.unwrap();
                        reads += 1;
                        if l.placement["windows"] != l.windows.len() {
                            torn.push((l.placement["windows"].clone(), l.windows.len()));
                        }
                    }
                    (reads, torn)
                })
            })
            .collect();
        writer.await.unwrap();
        let (mut reads, mut torn) = (0, Vec::new());
        for r in readers {
            let (n, t) = r.await.unwrap();
            reads += n;
            torn.extend(t);
        }
        assert!(reads > 0);
        assert!(torn.is_empty(), "쓰기 400회 중 읽기 {reads}회에서 섞인 응답 {}개: {:?}", torn.len(), &torn[..torn.len().min(3)]);
    }

    #[tokio::test]
    async fn ui_state_keeps_unknown_keys() {
        let db = AppDb::test_temp().await;
        let seeded = serde_json::to_value(get_ui_state(&db).await.unwrap()).unwrap();
        assert_eq!(seeded, json!({"lastLayoutId": DEFAULT_ID, "theme": "dark", "revision": 0}));
        let state: UiState = serde_json::from_value(json!({"lastLayoutId": null, "theme": "light", "watchCollapsed": true, "nested": {"a": [1]}, "revision": 1})).unwrap();
        put_ui_state(&db, &state, Revision(1)).await.unwrap();
        assert_eq!(get_ui_state(&db).await.unwrap(), state);
    }

    #[tokio::test]
    async fn brokers_window_view_and_cards_round_trip_and_old_rows_have_none() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(24, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L4', '거래원', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L4', 'c', 0, 'chart', '005930', 'krx', 'D', '{}')").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol) VALUES ('L4', 'b-old', 1, 'brokers', '005930')").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_layout(&db, "L4").await.unwrap();
        assert_eq!(
            migrated.windows[1].content,
            WindowContent::Brokers { symbol: Some(SymbolCode("005930".into())), view: None, cards: None }
        );

        let updated = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow {
                id: window_id("b1"),
                link: None,
                content: WindowContent::Brokers { symbol: Some(SymbolCode("005930".into())), view: Some(crate::api::BrokerView::List), cards: Some(crate::api::BrokerCards::Numbers) },
            },
            LayoutWindow {
                id: window_id("b2"),
                link: Some(LinkColor::A),
                content: WindowContent::Brokers { symbol: None, view: Some(crate::api::BrokerView::Board), cards: Some(crate::api::BrokerCards::Bars) },
            },
            LayoutWindow {
                id: window_id("b3"),
                link: None,
                content: WindowContent::Brokers { symbol: None, view: Some(crate::api::BrokerView::Table), cards: None },
            },
            LayoutWindow {
                id: window_id("b4"),
                link: None,
                content: WindowContent::Brokers { symbol: None, view: Some(crate::api::BrokerView::Transfer), cards: None },
            },
            LayoutWindow {
                id: window_id("b5"),
                link: None,
                content: WindowContent::Brokers { symbol: None, view: None, cards: None },
            },
        ];
        put_layout(&db, &layout_at("L4", "거래원", updated.clone(), 2), UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "L4").await.unwrap().windows, updated);

        let mut tx = db.begin_write().await.unwrap();
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, broker_view) VALUES ('L4', 'bad1', 90, 'trades', 'list')").execute(&mut *tx).await.is_err());
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, broker_cards) VALUES ('L4', 'bad2', 91, 'brokers', 'pie')").execute(&mut *tx).await.is_err());
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, broker_view) VALUES ('L4', 'bad3', 92, 'brokers', 'grid')").execute(&mut *tx).await.is_err());
    }

    #[tokio::test]
    async fn premarket_window_round_trips_and_validates_symbol() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(25, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L5', '장전', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L5', 'c', 0, 'chart', '005930', 'krx', 'D', '{}')").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, broker_view, broker_cards) VALUES ('L5', 'b', 1, 'brokers', '005930', 'list', 'numbers')").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_layout(&db, "L5").await.unwrap();
        assert_eq!(
            migrated.windows[1].content,
            WindowContent::Brokers { symbol: Some(SymbolCode("005930".into())), view: Some(crate::api::BrokerView::List), cards: Some(crate::api::BrokerCards::Numbers) }
        );

        let updated = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow {
                id: window_id("pm1"),
                link: Some(LinkColor::A),
                content: WindowContent::PreMarket { symbol: None },
            },
            LayoutWindow {
                id: window_id("pm2"),
                link: None,
                content: WindowContent::PreMarket { symbol: Some(SymbolCode("005930".into())) },
            },
        ];
        assert!(crate::setup_documents::check_layout("L5", &layout_at("L5", "장전", updated.clone(), 2)).is_ok());
        put_layout(&db, &layout_at("L5", "장전", updated.clone(), 2), UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "L5").await.unwrap().windows, updated);

        let bad_index = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow {
                id: window_id("pm-bad"),
                link: None,
                content: WindowContent::PreMarket { symbol: Some(SymbolCode("IDX:001".into())) },
            },
        ];
        assert!(crate::setup_documents::check_layout("L5", &layout_at("L5", "장전", bad_index, 3)).is_err());

        let mut tx = db.begin_write().await.unwrap();
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol) VALUES ('L5', 'pm-idx', 90, 'premarket', 'IDX:001')").execute(&mut *tx).await.is_err());
    }

    #[tokio::test]
    async fn similar_window_round_trips_and_enforces_column_constraint() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(37, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L6', '유사', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L6', 'c', 0, 'chart', '005930', 'krx', 'D', '{}')").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let filters = crate::api::SimilarWindowFilters {
            align: true,
            pos: true,
            dtw: true,
            vol: crate::api::SimilarVolumeFilter::Similar,
            slope: crate::api::SimilarSlopeFilter::Same,
            slope60: true,
            bar_position: false,
            dir: crate::api::SimilarDirectionFilter::Most,
            period: crate::api::SimilarPeriodFilter::OneYear,
            scope: crate::api::SimilarScopeFilter::Market,
        };
        let updated = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow {
                id: window_id("sim1"),
                link: Some(LinkColor::A),
                content: WindowContent::Similar { last_ref: None, filters: None },
            },
            LayoutWindow {
                id: window_id("sim2"),
                link: Some(LinkColor::B),
                content: WindowContent::Similar {
                    last_ref: Some(crate::api::SimilarLastRef {
                        code: SymbolCode("005930".into()),
                        start: "2024-03-04".parse().unwrap(),
                        end: "2024-03-11".parse().unwrap(),
                    }),
                    filters: Some(filters),
                },
            },
            LayoutWindow {
                id: window_id("sim3"),
                link: None,
                content: WindowContent::Similar { last_ref: None, filters: Some(crate::api::SimilarWindowFilters::default()) },
            },
        ];
        assert!(crate::setup_documents::check_layout("L6", &layout_at("L6", "유사", updated.clone(), 2)).is_ok());
        put_layout(&db, &layout_at("L6", "유사", updated.clone(), 2), UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "L6").await.unwrap().windows, updated);

        let stored_null: Option<String> = sqlx::query_scalar("SELECT similar FROM layout_windows WHERE layout_id = 'L6' AND id = 'sim1'").fetch_one(db.read()).await.unwrap();
        assert!(stored_null.is_none());

        let mut tx = db.begin_write().await.unwrap();
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, similar) VALUES ('L6', 'bad1', 90, 'trades', '{}')").execute(&mut *tx).await.is_err());
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, similar) VALUES ('L6', 'bad2', 91, 'similar', 'not-json')").execute(&mut *tx).await.is_err());
    }

    #[tokio::test]
    async fn watchlist_view_round_trips_normalizes_default_and_rejects_bad_json() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(39, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L7', '다열', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L7', 'c', 0, 'chart', '005930', 'krx', 'D', '{}')").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, list) VALUES ('L7', 'w-old', 1, 'watchlist', 'L1')").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let migrated = get_layout(&db, "L7").await.unwrap();
        assert_eq!(migrated.windows[1].content, WindowContent::Watchlist { list: Some("L1".into()), view: None, grid: None });

        let flow4 = WatchView { arrange: crate::api::WatchArrange::Flow, columns: crate::api::WatchColumnCount::Four };
        let flow_auto = WatchView { arrange: crate::api::WatchArrange::Flow, columns: crate::api::WatchColumnCount::Auto };
        let board1 = WatchView { arrange: crate::api::WatchArrange::Board, columns: crate::api::WatchColumnCount::One };
        let board3 = WatchView { arrange: crate::api::WatchArrange::Board, columns: crate::api::WatchColumnCount::Three };
        let updated = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow { id: window_id("w-none"), link: None, content: WindowContent::Watchlist { list: Some("L1".into()), view: None, grid: None } },
            LayoutWindow { id: window_id("w-default"), link: None, content: WindowContent::Watchlist { list: None, view: Some(WatchView::DEFAULT), grid: None } },
            LayoutWindow { id: window_id("w-flow4"), link: Some(LinkColor::A), content: WindowContent::Watchlist { list: Some("L2".into()), view: Some(flow4), grid: None } },
            LayoutWindow { id: window_id("w-auto"), link: None, content: WindowContent::Watchlist { list: None, view: Some(flow_auto), grid: None } },
            LayoutWindow { id: window_id("w-board1"), link: None, content: WindowContent::Watchlist { list: None, view: Some(board1), grid: None } },
            LayoutWindow { id: window_id("w-board3"), link: None, content: WindowContent::Watchlist { list: None, view: Some(board3), grid: None } },
        ];
        assert!(crate::setup_documents::check_layout("L7", &layout_at("L7", "다열", updated.clone(), 2)).is_ok());
        put_layout(&db, &layout_at("L7", "다열", updated.clone(), 2), UnixSeconds(100)).await.unwrap();

        let mut expected = updated.clone();
        expected[2].content = WindowContent::Watchlist { list: None, view: None, grid: None };
        assert_eq!(get_layout(&db, "L7").await.unwrap().windows, expected);

        let stored_none: Option<String> = sqlx::query_scalar("SELECT watch_view FROM layout_windows WHERE layout_id = 'L7' AND id = 'w-none'").fetch_one(db.read()).await.unwrap();
        let stored_default: Option<String> = sqlx::query_scalar("SELECT watch_view FROM layout_windows WHERE layout_id = 'L7' AND id = 'w-default'").fetch_one(db.read()).await.unwrap();
        let stored_flow4: Option<String> = sqlx::query_scalar("SELECT watch_view FROM layout_windows WHERE layout_id = 'L7' AND id = 'w-flow4'").fetch_one(db.read()).await.unwrap();
        assert_eq!((stored_none, stored_default), (None, None));
        assert_eq!(stored_flow4.as_deref(), Some(r#"{"arrange":"flow","columns":4}"#));

        {
            let mut tx = db.begin_write().await.unwrap();
            assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, watch_view) VALUES ('L7', 'bad1', 90, 'trades', '{\"arrange\":\"flow\",\"columns\":2}')").execute(&mut *tx).await.is_err());
            assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, watch_view) VALUES ('L7', 'bad2', 91, 'watchlist', 'not-json')").execute(&mut *tx).await.is_err());
        }

        {
            let mut tx = db.begin_write().await.unwrap();
            sqlx::query("UPDATE layout_windows SET watch_view = '{\"arrange\":\"flow\",\"columns\":1}' WHERE layout_id = 'L7' AND id = 'w-none'").execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();
        }
        assert_eq!(get_layout(&db, "L7").await.unwrap().windows[1].content, WindowContent::Watchlist { list: Some("L1".into()), view: None, grid: None });

        for corrupt_json in [
            r#"{"arrange":"grid","columns":2}"#,
            r#"{"arrange":"flow","columns":5}"#,
            r#"{"arrange":"flow","columns":"2"}"#,
            r#"{}"#,
        ] {
            let mut tx = db.begin_write().await.unwrap();
            sqlx::query("UPDATE layout_windows SET watch_view = ? WHERE layout_id = 'L7' AND id = 'w-none'").bind(corrupt_json).execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();
            assert!(matches!(get_layout(&db, "L7").await, Err(StoreError::Db(_))), "{corrupt_json}");
        }
    }

    fn watch_grid_window(id: &str, cols: u8, rows: u8, cells: &[&[&str]], hidden: &[&str]) -> LayoutWindow {
        let cells = cells.iter().map(|groups| groups.iter().map(|group| group.to_string()).collect()).collect();
        LayoutWindow { id: window_id(id), link: None, content: WindowContent::Watchlist { list: Some("L1".into()), view: None, grid: Some(WatchGrid { cols, rows, cells, hidden: Some(hidden.iter().map(|group| group.to_string()).collect()), slots: None }) } }
    }

    #[tokio::test]
    async fn watchlist_grid_round_trips_hidden_cells_and_omits_the_default() {
        let tmp = tempfile::tempdir().unwrap();
        let db = AppDb::open(&tmp.path().join("vally.db")).await.unwrap();
        let windows = vec![
            chart("c", "005930", Some(Venue::Krx)),
            watch_grid_window("w-sparse", 2, 2, &[&["g1", "g3"], &[], &["g2"], &[]], &["g3"]),
            watch_grid_window("w-hidden", 1, 1, &[&["g1"], &["g2"]], &[]),
            watch_grid_window("w-widest", 12, 4, &[], &[]),
            watch_grid_window("w-default", 1, 1, &[&[]], &[]),
            watch_grid_window("w-group-hidden", 1, 1, &[], &["g1"]),
        ];
        let layout = layout_at("L-grid", "칸", windows, 2);
        assert!(crate::setup_documents::check_layout("L-grid", &layout).is_ok());
        put_layout(&db, &layout, UnixSeconds(100)).await.unwrap();

        let reloaded = get_layout(&db, "L-grid").await.unwrap().windows;
        assert_eq!(reloaded[1], watch_grid_window("w-sparse", 2, 2, &[&["g1", "g3"], &[], &["g2"]], &["g3"]));
        for (index, cols, rows) in [(2, 1, 1), (3, 12, 4)] {
            let WindowContent::Watchlist { grid: Some(grid), .. } = &reloaded[index].content else { panic!("배열이 남아야 한다") };
            assert_eq!((grid.cols, grid.rows, &grid.hidden), (cols, rows, &None));
        }
        assert_eq!(reloaded[5], watch_grid_window("w-group-hidden", 1, 1, &[], &["g1"]));
        assert_eq!(reloaded[4].content, WindowContent::Watchlist { list: Some("L1".into()), view: None, grid: None });
        let stored: Vec<Option<String>> =
            sqlx::query_scalar("SELECT watch_grid FROM layout_windows WHERE layout_id = 'L-grid' ORDER BY position").fetch_all(db.read()).await.unwrap();
        assert_eq!(stored[1].as_deref(), Some(r#"{"cols":2,"rows":2,"cells":[["g1","g3"],[],["g2"]],"hidden":["g3"]}"#));
        let long = "g".repeat(setup::MAX_WATCHLIST_ID_BYTES + 1);
        for hidden in [&["g1", "g1"][..], &[""], &[long.as_str()]] {
            let refused = layout_at("L-bad", "칸", vec![chart("c", "005930", Some(Venue::Krx)), watch_grid_window("w", 1, 1, &[], hidden)], 2);
            assert!(crate::setup_documents::check_layout("L-bad", &refused).is_err(), "{hidden:?}");
        }
        assert_eq!((stored[0].as_deref(), stored[4].as_deref()), (None, None));

        let mut tx = db.begin_write().await.unwrap();
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, watch_grid) VALUES ('L-grid', 'bad', 90, 'trades', '{}')").execute(&mut *tx).await.is_err());
    }

    #[tokio::test]
    async fn index_intraday_window_round_trips_normalizes_defaults_and_enforces_column_constraint() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(40, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L8', '지수', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L8', 'c', 0, 'chart', '005930', 'krx', 'D', '{}')").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();

        let mut custom_styles = std::collections::BTreeMap::new();
        custom_styles.insert(
            crate::api::IndexSeries::Kospi,
            crate::api::IndexSeriesStyle { color: Some("ind-7".into()), width: Some(3) },
        );
        custom_styles.insert(
            crate::api::IndexSeries::Kosdaq,
            crate::api::IndexSeriesStyle { color: Some("#FF6B78".into()), width: Some(2) },
        );
        let custom_view = crate::api::IndexIntradayView {
            span: Some(crate::api::IndexSpan::Extended),
            scale: Some(crate::api::IndexScale::Tight),
            arrangement: Some(crate::api::IndexArrangement::Grid),
            styles: Some(custom_styles),
        };

        let mut default_styles = std::collections::BTreeMap::new();
        default_styles.insert(
            crate::api::IndexSeries::Kospi,
            crate::api::IndexSeriesStyle { color: Some("ind-1".into()), width: Some(2) },
        );
        let default_view = crate::api::IndexIntradayView {
            span: Some(crate::api::IndexSpan::Regular),
            scale: Some(crate::api::IndexScale::Symmetric),
            arrangement: Some(crate::api::IndexArrangement::Overlay),
            styles: Some(default_styles),
        };

        let updated = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow {
                id: window_id("idx-default"),
                link: Some(LinkColor::A),
                content: WindowContent::IndexIntraday { series: None, view: Some(default_view) },
            },
            LayoutWindow {
                id: window_id("idx-empty"),
                link: None,
                content: WindowContent::IndexIntraday { series: Some(vec![]), view: None },
            },
            LayoutWindow {
                id: window_id("idx-custom"),
                link: Some(LinkColor::B),
                content: WindowContent::IndexIntraday {
                    series: Some(vec![crate::api::IndexSeries::Kospi, crate::api::IndexSeries::Kosdaq]),
                    view: Some(custom_view),
                },
            },
        ];
        assert!(crate::setup_documents::check_layout("L8", &layout_at("L8", "지수", updated.clone(), 2)).is_ok());
        put_layout(&db, &layout_at("L8", "지수", updated.clone(), 2), UnixSeconds(100)).await.unwrap();

        let loaded = get_layout(&db, "L8").await.unwrap();
        assert_eq!(loaded.windows[1].content, WindowContent::IndexIntraday { series: None, view: None });
        assert_eq!(loaded.windows[2].content, WindowContent::IndexIntraday { series: Some(vec![]), view: None });

        let mut expected_styles = std::collections::BTreeMap::new();
        expected_styles.insert(
            crate::api::IndexSeries::Kospi,
            crate::api::IndexSeriesStyle { color: Some("ind-7".into()), width: Some(3) },
        );
        expected_styles.insert(
            crate::api::IndexSeries::Kosdaq,
            crate::api::IndexSeriesStyle { color: Some("#FF6B78".into()), width: None },
        );
        assert_eq!(
            loaded.windows[3].content,
            WindowContent::IndexIntraday {
                series: Some(vec![crate::api::IndexSeries::Kospi, crate::api::IndexSeries::Kosdaq]),
                view: Some(crate::api::IndexIntradayView {
                    span: Some(crate::api::IndexSpan::Extended),
                    scale: Some(crate::api::IndexScale::Tight),
                    arrangement: Some(crate::api::IndexArrangement::Grid),
                    styles: Some(expected_styles),
                }),
            }
        );

        let stored_null: Option<String> = sqlx::query_scalar("SELECT index_intraday FROM layout_windows WHERE layout_id = 'L8' AND id = 'idx-default'").fetch_one(db.read()).await.unwrap();
        assert!(stored_null.is_none());

        let mut tx = db.begin_write().await.unwrap();
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, index_intraday) VALUES ('L8', 'bad1', 90, 'trades', '{}')").execute(&mut *tx).await.is_err());
        assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, index_intraday) VALUES ('L8', 'bad2', 91, 'index_intraday', 'not-json')").execute(&mut *tx).await.is_err());
    }

    #[tokio::test]
    async fn investors_window_round_trips_normalizes_default_and_enforces_column_constraint() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(41, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L9', '투자자', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L9', 'c', 0, 'chart', '005930', 'krx', 'D', '{}')").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();

        let million_major_60 = InvestorView {
            unit: crate::api::InvestorViewUnit::Million,
            preset: crate::api::InvestorPreset::Major,
            period: crate::api::InvestorPeriod::D60,
        };
        let shares_all_5 = InvestorView {
            unit: crate::api::InvestorViewUnit::Shares,
            preset: crate::api::InvestorPreset::All,
            period: crate::api::InvestorPeriod::D5,
        };
        let updated = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow { id: window_id("inv-none"), link: Some(LinkColor::A), content: WindowContent::Investors { view: None } },
            LayoutWindow { id: window_id("inv-default"), link: None, content: WindowContent::Investors { view: Some(InvestorView::DEFAULT) } },
            LayoutWindow { id: window_id("inv-custom1"), link: Some(LinkColor::B), content: WindowContent::Investors { view: Some(million_major_60) } },
            LayoutWindow { id: window_id("inv-custom2"), link: None, content: WindowContent::Investors { view: Some(shares_all_5) } },
        ];
        assert!(crate::setup_documents::check_layout("L9", &layout_at("L9", "투자자", updated.clone(), 2)).is_ok());
        put_layout(&db, &layout_at("L9", "투자자", updated.clone(), 2), UnixSeconds(100)).await.unwrap();

        let mut expected = updated.clone();
        expected[2].content = WindowContent::Investors { view: None };
        assert_eq!(get_layout(&db, "L9").await.unwrap().windows, expected);

        let stored_none: Option<String> = sqlx::query_scalar("SELECT investor_view FROM layout_windows WHERE layout_id = 'L9' AND id = 'inv-none'").fetch_one(db.read()).await.unwrap();
        let stored_default: Option<String> = sqlx::query_scalar("SELECT investor_view FROM layout_windows WHERE layout_id = 'L9' AND id = 'inv-default'").fetch_one(db.read()).await.unwrap();
        let stored_custom: Option<String> = sqlx::query_scalar("SELECT investor_view FROM layout_windows WHERE layout_id = 'L9' AND id = 'inv-custom1'").fetch_one(db.read()).await.unwrap();
        assert_eq!((stored_none, stored_default), (None, None));
        assert_eq!(stored_custom.as_deref(), Some(r#"{"unit":"million","preset":"major","period":"d60"}"#));

        {
            let mut tx = db.begin_write().await.unwrap();
            assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, investor_view) VALUES ('L9', 'bad1', 90, 'trades', '{\"unit\":\"shares\",\"preset\":\"all\",\"period\":\"d5\"}')").execute(&mut *tx).await.is_err());
            assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, investor_view) VALUES ('L9', 'bad2', 91, 'investors', 'not-json')").execute(&mut *tx).await.is_err());
        }

        {
            let mut tx = db.begin_write().await.unwrap();
            sqlx::query("UPDATE layout_windows SET investor_view = '{\"unit\":\"eok\",\"preset\":\"auto\",\"period\":\"d20\"}' WHERE layout_id = 'L9' AND id = 'inv-none'").execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();
        }
        assert_eq!(get_layout(&db, "L9").await.unwrap().windows[1].content, WindowContent::Investors { view: None });

        for corrupt_json in [
            r#"{"unit":"won","preset":"auto","period":"d20"}"#,
            r#"{"unit":"eok","preset":"full","period":"d20"}"#,
            r#"{"unit":"eok","preset":"auto","period":"d10"}"#,
            r#"{}"#,
        ] {
            let mut tx = db.begin_write().await.unwrap();
            sqlx::query("UPDATE layout_windows SET investor_view = ? WHERE layout_id = 'L9' AND id = 'inv-none'").bind(corrupt_json).execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();
            assert!(matches!(get_layout(&db, "L9").await, Err(StoreError::Db(_))), "{corrupt_json}");
        }
    }

    #[tokio::test]
    async fn news_window_round_trips_normalizes_default_and_enforces_column_constraint() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        let db = AppDb::open(&path).await.unwrap();

        let windows = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow { id: window_id("news-none"), link: Some(LinkColor::A), content: WindowContent::News { scope: None } },
            LayoutWindow { id: window_id("news-symbol"), link: None, content: WindowContent::News { scope: Some(NewsScope::Symbol) } },
            LayoutWindow { id: window_id("news-all"), link: Some(LinkColor::B), content: WindowContent::News { scope: Some(NewsScope::All) } },
        ];
        assert!(crate::setup_documents::check_layout("L-news", &layout_at("L-news", "뉴스", windows.clone(), 1)).is_ok());
        put_layout(&db, &layout_at("L-news", "뉴스", windows.clone(), 1), UnixSeconds(100)).await.unwrap();

        let mut expected = windows.clone();
        expected[2].content = WindowContent::News { scope: None };
        assert_eq!(get_layout(&db, "L-news").await.unwrap().windows, expected);

        let stored_none: Option<String> = sqlx::query_scalar("SELECT news_scope FROM layout_windows WHERE layout_id = 'L-news' AND id = 'news-none'").fetch_one(db.read()).await.unwrap();
        let stored_symbol: Option<String> = sqlx::query_scalar("SELECT news_scope FROM layout_windows WHERE layout_id = 'L-news' AND id = 'news-symbol'").fetch_one(db.read()).await.unwrap();
        let stored_all: Option<String> = sqlx::query_scalar("SELECT news_scope FROM layout_windows WHERE layout_id = 'L-news' AND id = 'news-all'").fetch_one(db.read()).await.unwrap();
        assert_eq!((stored_none, stored_symbol), (None, None));
        assert_eq!(stored_all.as_deref(), Some("all"));

        {
            let mut tx = db.begin_write().await.unwrap();
            assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, news_scope) VALUES ('L-news', 'bad1', 90, 'trades', 'all')").execute(&mut *tx).await.is_err());
            assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, news_scope) VALUES ('L-news', 'bad2', 91, 'news', 'sector')").execute(&mut *tx).await.is_err());
            sqlx::query("UPDATE layout_windows SET news_scope = 'symbol' WHERE layout_id = 'L-news' AND id = 'news-none'").execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();
        }
        assert_eq!(get_layout(&db, "L-news").await.unwrap().windows[1].content, WindowContent::News { scope: None });
    }

    #[test]
    fn tape_matrix_settings_normalize_defaults_and_read_legacy_json() {
        use crate::api::{TapeMatrixCols, TapeMatrixDepth, TapeMatrixShow};
        let defaults = TapeMatrixSettings {
            grid: None,
            symbols: None,
            cols: Some(TapeMatrixCols::Auto),
            depth: Some(TapeMatrixDepth::Fit),
            show: Some(TapeMatrixShow::DEFAULT),
        };
        assert!(defaults.clone().normalized().is_empty());
        let legacy: TapeMatrixSettings = serde_json::from_str(r#"{"symbols":["005930"],"cols":"auto","depth":"10","show":{"rate":true,"bars":true,"totals":true,"vi":true,"skip":false}}"#).unwrap();
        let normalized = legacy.normalized();
        assert_eq!(normalized.depth, Some(TapeMatrixDepth::Ten));
        assert_eq!((normalized.cols, normalized.show), (None, None));
        let partial: TapeMatrixSettings = serde_json::from_str(r#"{"show":{"rate":false}}"#).unwrap();
        assert_eq!(partial.show, Some(TapeMatrixShow { rate: false, bars: true, totals: true, vi: true, skip: false }));
        assert_eq!(serde_json::to_string(&defaults.normalized()).unwrap(), "{}");
    }

    #[tokio::test]
    async fn tape_matrix_window_settings_roundtrip_and_default_show_is_omitted() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(42, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L-tm', '호가그리드', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L-tm', 'c', 0, 'chart', '005930', 'krx', 'D', '{}')").execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind) VALUES ('L-tm', 'tm-legacy', 1, 'tape_matrix')").execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        assert_eq!(
            get_layout(&db, "L-tm").await.unwrap().windows[1].content,
            WindowContent::TapeMatrix(TapeMatrixSettings::default())
        );
        let custom_show = crate::api::TapeMatrixShow { rate: false, bars: true, totals: false, vi: true, skip: true };
        let windows = vec![
            chart("c", "005930", Some(Venue::Krx)),
            LayoutWindow {
                id: window_id("tm-none"),
                link: None,
                content: WindowContent::TapeMatrix(TapeMatrixSettings::default()),
            },
            LayoutWindow {
                id: window_id("tm-default-show"),
                link: None,
                content: WindowContent::TapeMatrix(TapeMatrixSettings {
                    show: Some(crate::api::TapeMatrixShow::DEFAULT),
                    ..Default::default()
                }),
            },
            LayoutWindow {
                id: window_id("tm-empty"),
                link: None,
                content: WindowContent::TapeMatrix(TapeMatrixSettings { symbols: Some(vec![]), ..Default::default() }),
            },
            LayoutWindow {
                id: window_id("tm-custom"),
                link: Some(LinkColor::A),
                content: WindowContent::TapeMatrix(TapeMatrixSettings {
                    grid: None,
                    symbols: Some(vec![SymbolCode("005930".into()), SymbolCode("000660".into())]),
                    cols: Some(crate::api::TapeMatrixCols::Three),
                    depth: Some(crate::api::TapeMatrixDepth::Ten),
                    show: Some(custom_show),
                }),
            },
        ];
        let layout = layout_at("L-tm", "호가그리드", windows.clone(), 2);
        assert!(crate::setup_documents::check_layout("L-tm", &layout).is_ok());
        put_layout(&db, &layout, UnixSeconds(100)).await.unwrap();

        let mut expected = windows;
        expected[2].content = WindowContent::TapeMatrix(TapeMatrixSettings::default());
        assert_eq!(get_layout(&db, "L-tm").await.unwrap().windows, expected);

        let stored_none: Option<String> = sqlx::query_scalar("SELECT tape_matrix FROM layout_windows WHERE layout_id = 'L-tm' AND id = 'tm-none'").fetch_one(db.read()).await.unwrap();
        let stored_default: Option<String> = sqlx::query_scalar("SELECT tape_matrix FROM layout_windows WHERE layout_id = 'L-tm' AND id = 'tm-default-show'").fetch_one(db.read()).await.unwrap();
        assert_eq!((stored_none, stored_default), (None, None));

        {
            let mut tx = db.begin_write().await.unwrap();
            assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, tape_matrix) VALUES ('L-tm', 'bad1', 90, 'trades', '{}')").execute(&mut *tx).await.is_err());
            assert!(sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, tape_matrix) VALUES ('L-tm', 'bad2', 91, 'tape_matrix', 'not-json')").execute(&mut *tx).await.is_err());
        }
    }

    fn tape_cell(symbol: &str, venue: Option<Venue>) -> Option<crate::api::TapeMatrixCell> {
        Some(crate::api::TapeMatrixCell { symbol: SymbolCode(symbol.into()), venue })
    }

    fn tape_grid_window(id: &str, cols: u8, rows: u8, cells: Vec<Option<crate::api::TapeMatrixCell>>) -> LayoutWindow {
        LayoutWindow {
            id: window_id(id),
            link: None,
            content: WindowContent::TapeMatrix(TapeMatrixSettings { grid: Some(crate::api::TapeMatrixGrid { cols, rows, cells }), ..Default::default() }),
        }
    }

    #[tokio::test]
    async fn tape_matrix_grid_roundtrips_empty_cells_duplicates_venues_and_hidden_cells() {
        let tmp = tempfile::tempdir().unwrap();
        let db = AppDb::open(&tmp.path().join("vally.db")).await.unwrap();
        let hidden_beyond_two_by_two = vec![tape_cell("005930", None), None, tape_cell("005930", Some(Venue::Nxt)), tape_cell("000660", Some(Venue::Krx)), None, tape_cell("035720", Some(Venue::Combined))];
        let windows = vec![
            chart("c", "005930", Some(Venue::Krx)),
            tape_grid_window("tm-sparse", 3, 2, vec![None, tape_cell("005930", Some(Venue::Nxt)), None, tape_cell("005930", None)]),
            tape_grid_window("tm-hidden", 2, 2, hidden_beyond_two_by_two.clone()),
            tape_grid_window("tm-all-empty", 10, 5, vec![]),
            LayoutWindow {
                id: window_id("tm-grid-and-show"),
                link: Some(LinkColor::A),
                content: WindowContent::TapeMatrix(TapeMatrixSettings {
                    grid: Some(crate::api::TapeMatrixGrid { cols: 1, rows: 1, cells: vec![tape_cell("005930", None)] }),
                    show: Some(crate::api::TapeMatrixShow { rate: false, bars: true, totals: true, vi: true, skip: true }),
                    ..Default::default()
                }),
            },
        ];
        let layout = layout_at("L-grid", "격자", windows.clone(), 2);
        assert!(crate::setup_documents::check_layout("L-grid", &layout).is_ok());
        put_layout(&db, &layout, UnixSeconds(100)).await.unwrap();
        assert_eq!(get_layout(&db, "L-grid").await.unwrap().windows, windows);

        let shrunk = layout_at("L-grid", "격자", vec![chart("c", "005930", Some(Venue::Krx)), tape_grid_window("tm-hidden", 1, 1, hidden_beyond_two_by_two.clone())], 3);
        put_layout(&db, &shrunk, UnixSeconds(101)).await.unwrap();
        let reloaded = get_layout(&db, "L-grid").await.unwrap().windows;
        assert_eq!(reloaded[1], tape_grid_window("tm-hidden", 1, 1, hidden_beyond_two_by_two));
    }

    #[tokio::test]
    async fn tape_matrix_grid_drops_trailing_empty_cells_and_keeps_inner_ones() {
        let tmp = tempfile::tempdir().unwrap();
        let db = AppDb::open(&tmp.path().join("vally.db")).await.unwrap();
        let padded = tape_grid_window("tm-padded", 2, 2, vec![None, tape_cell("005930", None), None, None]);
        put_layout(&db, &layout_at("L-pad", "여백", vec![chart("c", "005930", Some(Venue::Krx)), padded], 2), UnixSeconds(100)).await.unwrap();
        assert_eq!(
            get_layout(&db, "L-pad").await.unwrap().windows[1],
            tape_grid_window("tm-padded", 2, 2, vec![None, tape_cell("005930", None)])
        );
        let stored: Option<String> = sqlx::query_scalar("SELECT tape_matrix FROM layout_windows WHERE layout_id = 'L-pad' AND id = 'tm-padded'").fetch_one(db.read()).await.unwrap();
        assert_eq!(stored.as_deref(), Some(r#"{"grid":{"cols":2,"rows":2,"cells":[null,{"symbol":"005930"}]}}"#));
    }

    #[tokio::test]
    async fn tape_matrix_legacy_documents_with_every_cols_and_depth_still_load() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(43, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L-old', '옛 호가', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            let rows = [
                ("auto-fit", r#"{"symbols":["005930","000660"]}"#),
                ("c2", r#"{"symbols":["005930"],"cols":"2"}"#),
                ("c3-d5", r#"{"symbols":["005930","000660","035720"],"cols":"3","depth":"5"}"#),
                ("c4-d10", r#"{"cols":"4","depth":"10"}"#),
                ("shown", r#"{"symbols":[],"show":{"rate":false,"bars":true,"totals":true,"vi":true,"skip":true}}"#),
            ];
            for (position, (id, json)) in rows.iter().enumerate() {
                sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, tape_matrix) VALUES ('L-old', ?, ?, 'tape_matrix', ?)").bind(id).bind(position as i64).bind(json).execute(&pool).await.unwrap();
            }
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        let symbols = |codes: &[&str]| Some(codes.iter().map(|c| SymbolCode((*c).into())).collect::<Vec<_>>());
        let legacy = |id: &str, settings: TapeMatrixSettings| LayoutWindow { id: window_id(id), link: None, content: WindowContent::TapeMatrix(settings) };
        let expected = vec![
            legacy("auto-fit", TapeMatrixSettings { symbols: symbols(&["005930", "000660"]), ..Default::default() }),
            legacy("c2", TapeMatrixSettings { symbols: symbols(&["005930"]), cols: Some(crate::api::TapeMatrixCols::Two), ..Default::default() }),
            legacy(
                "c3-d5",
                TapeMatrixSettings {
                    symbols: symbols(&["005930", "000660", "035720"]),
                    cols: Some(crate::api::TapeMatrixCols::Three),
                    depth: Some(crate::api::TapeMatrixDepth::Five),
                    ..Default::default()
                },
            ),
            legacy("c4-d10", TapeMatrixSettings { cols: Some(crate::api::TapeMatrixCols::Four), depth: Some(crate::api::TapeMatrixDepth::Ten), ..Default::default() }),
            legacy(
                "shown",
                TapeMatrixSettings {
                    symbols: symbols(&[]),
                    show: Some(crate::api::TapeMatrixShow { rate: false, bars: true, totals: true, vi: true, skip: true }),
                    ..Default::default()
                },
            ),
        ];
        let loaded = get_layout(&db, "L-old").await.unwrap().windows;
        assert_eq!(loaded, expected);
        assert!(loaded.iter().all(|w| matches!(&w.content, WindowContent::TapeMatrix(s) if s.grid.is_none())));
    }

    #[tokio::test]
    async fn tape_matrix_corrupt_grid_json_is_refused_on_load() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true)).await.unwrap();
            sqlx::migrate!("./migrations").run_to(43, &pool).await.unwrap();
            sqlx::query("INSERT INTO layouts (id, name, sync, position, updated_at, revision) VALUES ('L-bad', '깨짐', '{}', 1, 50, 1)").execute(&pool).await.unwrap();
            sqlx::query(r#"INSERT INTO layout_windows (layout_id, id, position, kind, tape_matrix) VALUES ('L-bad', 'tm', 0, 'tape_matrix', '{"grid":{"cols":"x","rows":2,"cells":[]}}')"#).execute(&pool).await.unwrap();
            pool.close().await;
        }
        let db = AppDb::open(&path).await.unwrap();
        assert!(matches!(get_layout(&db, "L-bad").await, Err(StoreError::Db(_))));
    }

    async fn query_plan_details(pool: &sqlx::SqlitePool, sql: &'static str) -> Vec<String> {
        sqlx::query(sql)
            .fetch_all(pool)
            .await
            .unwrap()
            .into_iter()
            .map(|row| row.get::<String, _>("detail"))
            .collect()
    }

    #[tokio::test]
    async fn migration_0048_adds_fk_child_indexes_and_eliminates_autosave_scans() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("vally.db");
        let queries = [
            (
                "EXPLAIN QUERY PLAN DELETE FROM layout_windows WHERE layout_id = ?",
                "drawings_by_window",
                "SCAN drawings",
            ),
            (
                "EXPLAIN QUERY PLAN UPDATE drawings SET scope = 'layout', window_id = NULL, updated_at = 2
                 WHERE scope = 'cell' AND layout_id = ?
                   AND window_id NOT IN (SELECT id FROM layout_windows WHERE layout_id = ? AND kind = 'chart')",
                "drawings_by_window",
                "SCAN drawings",
            ),
            (
                "EXPLAIN QUERY PLAN DELETE FROM layouts WHERE id = ?",
                "drawings_by_window",
                "SCAN drawings",
            ),
            (
                "EXPLAIN QUERY PLAN DELETE FROM watchlist_items WHERE list_id = ?",
                "watch_group_items_by_item",
                "SCAN watch_group_items",
            ),
        ];

        {
            let pool = SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true).synchronous(SqliteSynchronous::Off).foreign_keys(true))
                .await
                .unwrap();
            sqlx::migrate!("./migrations").run_to(47, &pool).await.unwrap();

            sqlx::query("INSERT INTO layouts (id, name, sync, placement, position, updated_at, revision) VALUES ('L48', '사팔', '{}', '{}', 1, 1, 1)")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO layout_windows (layout_id, id, position, kind, symbol, venue, period, chart_settings) VALUES ('L48', 'c1', 0, 'chart', '005930', 'krx', 'D', '{}')")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO drawings (id, symbol, tool, points, style, z, scope, layout_id, window_id, updated_at, revision)
                 VALUES ('d1', '005930', 'trendline', '[]', '{}', 0.0, 'cell', 'L48', 'c1', 1, 1),
                        ('d2', '005930', 'hline', '[]', '{}', 1.0, 'layout', 'L48', NULL, 1, 1)",
            )
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query("INSERT INTO watchlist_items (list_id, symbol, position) VALUES (?, '005930', 0)")
                .bind(FIRST_LIST_ID)
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO watch_groups (id, list_id, name, position) VALUES ('G1', ?, '가', 0), ('G2', ?, '나', 1)")
                .bind(FIRST_LIST_ID)
                .bind(FIRST_LIST_ID)
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO watch_group_items (group_id, list_id, symbol, position) VALUES ('G1', ?, '005930', 0), ('G2', ?, '005930', 0)")
                .bind(FIRST_LIST_ID)
                .bind(FIRST_LIST_ID)
                .execute(&pool)
                .await
                .unwrap();

            for (sql, _, expected_scan) in queries {
                let details = query_plan_details(&pool, sql).await;
                assert!(details.iter().any(|d| d.contains(expected_scan)), "0048 전에는 {expected_scan} 이어야 한다: {details:?}");
            }
            pool.close().await;
        }

        let db = AppDb::open(&path).await.expect("겹치는 그룹 항목과 드로잉이 있는 기존 DB가 0048을 통과한다");

        let index_names: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('drawings_by_window', 'watch_group_items_by_item') ORDER BY name",
        )
        .fetch_all(db.read())
        .await
        .unwrap();
        assert_eq!(index_names, vec!["drawings_by_window", "watch_group_items_by_item"]);

        let dropped_table_indexes: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND tbl_name IN (
                'order_command_audit', 'order_commands', 'order_batches',
                'auto_order_events', 'auto_order_rules', 'auto_order_settings',
                'trading_executions', 'trading_execution_days',
                'accumulate_runs', 'accumulate_rules', 'accumulate_settings',
                'accumulate_closed_days', 'trading_entry_contexts'
            )",
        )
        .fetch_one(db.read())
        .await
        .unwrap();
        assert_eq!(dropped_table_indexes, 0);

        let is_unique: i64 = sqlx::query_scalar("SELECT \"unique\" FROM pragma_index_list('watch_group_items') WHERE name = 'watch_group_items_by_item'")
            .fetch_one(db.read())
            .await
            .unwrap();
        assert_eq!(is_unique, 0, "ADR 0018 겹침 허용을 위해 비고유 인덱스여야 한다");

        for (sql, expected_index, forbidden_scan) in queries {
            let details = query_plan_details(db.read(), sql).await;
            assert!(
                details.iter().any(|d| d.contains("SEARCH") && d.contains(expected_index)),
                "0048 뒤에는 {expected_index} 인덱스를 써야 한다: {details:?}"
            );
            assert!(
                details.iter().all(|d| !d.contains(forbidden_scan)),
                "0048 뒤에는 {forbidden_scan} 이 사라져야 한다: {details:?}"
            );
        }

        let mut list_one = list(FIRST_LIST_ID, "기본", &["005930"]);
        list_one.groups = vec![group("G1", "가", &["005930"]), group("G2", "나", &["005930"])];
        assert_eq!(get_watchlists(&db).await.unwrap(), watch(vec![list_one.clone()], 0));
        put_watchlists(&db, &watch(vec![list_one], 1)).await.unwrap();
        put_layout(&db, &layout_at("L48", "사팔", vec![side(WindowContent::Watchlist { list: None, view: None, grid: None })], 2), UnixSeconds(10))
            .await
            .unwrap();
        let widened_scope: String = sqlx::query_scalar("SELECT scope FROM drawings WHERE id = 'd1'").fetch_one(db.read()).await.unwrap();
        assert_eq!(widened_scope, "layout");
    }
}
