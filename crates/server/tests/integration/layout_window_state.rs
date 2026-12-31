use crate::common;

use std::path::{Path, PathBuf};

use common::{ScriptedTransport, Server};
use serde_json::{Value, json};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

const LAYOUT: &str = "0193cccc-0000-7000-8000-000000000001";
const BLANK_LAYOUT: &str = "0193cccc-0000-7000-8000-000000000002";
const LAST_MIGRATION_WITH_STATE_COLUMNS: i64 = 54;

pub(crate) fn every_kind_windows() -> Vec<Value> {
    vec![
        json!({"id": "w-chart", "link": "a", "kind": "chart", "symbol": "005930", "venue": "krx", "period": "5m", "chartSettings": {"v": 1, "future": {"dock": null}, "marks": [1, null]}}),
        json!({"id": "w-index", "link": null, "kind": "chart", "symbol": "IDX:001", "venue": null, "period": "D", "chartSettings": {"v": 1}}),
        json!({"id": "w-watchlist", "link": "b", "kind": "watchlist", "list": "L-등락", "view": {"arrange": "board", "columns": "auto"},
               "grid": {"cols": 2, "rows": 2, "cells": [["g1"], [], ["g2", "g3"]], "hidden": ["g4"], "slots": ["l1", null, "l2"]}}),
        json!({"id": "w-screener", "link": null, "kind": "screener", "screen": "S1"}),
        json!({"id": "w-trades", "link": "j", "kind": "trades", "symbol": "000660"}),
        json!({"id": "w-book", "link": null, "kind": "book", "symbol": "0000D0"}),
        json!({"id": "w-program", "link": null, "kind": "program", "symbol": "035720"}),
        json!({"id": "w-brokers", "link": "c", "kind": "brokers", "symbol": "005930", "view": "transfer", "cards": "numbers"}),
        json!({"id": "w-order", "link": null, "kind": "order", "venue": "nxt", "symbol": "373220"}),
        json!({"id": "w-normal-order", "link": "d", "kind": "normal_order"}),
        json!({"id": "w-ranking", "link": "e", "kind": "ranking", "ranking": {"kind": "mostViewed", "span": "minute1", "excludes": {"etfEtn": true, "preferred": false}}}),
        json!({"id": "w-premarket", "link": null, "kind": "premarket", "symbol": "068270"}),
        json!({"id": "w-themes", "link": "f", "kind": "themes"}),
        json!({"id": "w-tape-matrix", "link": null, "kind": "tape_matrix",
               "grid": {"cols": 3, "rows": 2, "cells": [null, {"symbol": "005930", "venue": "nxt"}, {"symbol": "000660"}]},
               "symbols": ["005930", "000660"], "cols": "3", "depth": "10", "show": {"rate": false, "bars": true, "totals": true, "vi": false, "skip": true, "divider": false}}),
        json!({"id": "w-whale", "link": "g", "kind": "whale"}),
        json!({"id": "w-similar", "link": null, "kind": "similar", "lastRef": {"code": "005930", "start": "2026-03-02", "end": "2026-03-20"},
               "filters": {"align": false, "pos": true, "dtw": true, "vol": "spike", "slope": "same", "slope60": true, "barPosition": true, "dir": "most", "period": "1y", "scope": "market"}}),
        json!({"id": "w-index-intraday", "link": "h", "kind": "index_intraday", "series": ["kosdaq", "kospi200Futures"],
               "view": {"span": "extended", "scale": "tight", "arrangement": "grid", "styles": {"kosdaq": {"color": "ind-7", "width": 3}}}}),
        json!({"id": "w-investors", "link": null, "kind": "investors", "view": {"unit": "shares", "period": "d60", "party": "all", "graph": false}}),
        json!({"id": "w-news", "link": "i", "kind": "news", "scope": "all"}),
    ]
}

fn blank_kind_windows() -> Vec<Value> {
    let chart = json!({"id": "b-chart", "link": null, "kind": "chart", "symbol": "000660", "venue": "combined", "period": "W", "chartSettings": {}});
    let order = json!({"id": "b-order", "link": null, "kind": "order", "venue": "krx"});
    let ranking = json!({"id": "b-ranking", "link": null, "kind": "ranking", "ranking": {"kind": "mostViewed", "span": "minute1", "excludes": {"etfEtn": true, "preferred": false}}});
    let fieldless = ["watchlist", "screener", "trades", "book", "program", "brokers", "normal_order", "premarket", "themes", "tape_matrix", "whale", "similar", "index_intraday", "investors", "news"]
        .map(|kind| json!({"id": format!("b-{}", kind.replace('_', "-")), "link": null, "kind": kind}));
    [chart, order, ranking].into_iter().chain(fieldless).collect()
}

const OLD_STATE_COLUMNS: [&str; 16] = [
    "symbol", "venue", "period", "chart_settings", "list", "screen", "ranking", "broker_view", "broker_cards", "similar", "watch_view", "watch_grid", "index_intraday", "investor_view", "tape_matrix", "news_scope",
];

struct OldRow {
    id: &'static str,
    kind: &'static str,
    link: Option<&'static str>,
    columns: &'static [(&'static str, &'static str)],
}

const EVERY_KIND_OLD_ROWS: &[OldRow] = &[
    OldRow { id: "w-chart", kind: "chart", link: Some("a"), columns: &[("symbol", "005930"), ("venue", "krx"), ("period", "5m"), ("chart_settings", r#"{"v":1,"future":{"dock":null},"marks":[1,null]}"#)] },
    OldRow { id: "w-index", kind: "chart", link: None, columns: &[("symbol", "IDX:001"), ("period", "D"), ("chart_settings", r#"{"v":1}"#)] },
    OldRow {
        id: "w-watchlist",
        kind: "watchlist",
        link: Some("b"),
        columns: &[("list", "L-등락"), ("watch_view", r#"{"arrange":"board","columns":"auto"}"#), ("watch_grid", r#"{"cols":2,"rows":2,"cells":[["g1"],[],["g2","g3"]],"hidden":["g4"],"slots":["l1",null,"l2"]}"#)],
    },
    OldRow { id: "w-screener", kind: "screener", link: None, columns: &[("screen", "S1")] },
    OldRow { id: "w-trades", kind: "trades", link: Some("j"), columns: &[("symbol", "000660")] },
    OldRow { id: "w-book", kind: "book", link: None, columns: &[("symbol", "0000D0")] },
    OldRow { id: "w-program", kind: "program", link: None, columns: &[("symbol", "035720")] },
    OldRow { id: "w-brokers", kind: "brokers", link: Some("c"), columns: &[("symbol", "005930"), ("broker_view", "transfer"), ("broker_cards", "numbers")] },
    OldRow { id: "w-order", kind: "order", link: None, columns: &[("venue", "nxt"), ("symbol", "373220")] },
    OldRow { id: "w-normal-order", kind: "normal_order", link: Some("d"), columns: &[] },
    OldRow { id: "w-ranking", kind: "ranking", link: Some("e"), columns: &[("ranking", r#"{"kind":"mostViewed","span":"minute1","excludes":{"etfEtn":true,"preferred":false}}"#)] },
    OldRow { id: "w-premarket", kind: "premarket", link: None, columns: &[("symbol", "068270")] },
    OldRow { id: "w-themes", kind: "themes", link: Some("f"), columns: &[] },
    OldRow {
        id: "w-tape-matrix",
        kind: "tape_matrix",
        link: None,
        columns: &[(
            "tape_matrix",
            r#"{"grid":{"cols":3,"rows":2,"cells":[null,{"symbol":"005930","venue":"nxt"},{"symbol":"000660"}]},"symbols":["005930","000660"],"cols":"3","depth":"10","show":{"rate":false,"bars":true,"totals":true,"vi":false,"skip":true,"divider":false}}"#,
        )],
    },
    OldRow { id: "w-whale", kind: "whale", link: Some("g"), columns: &[] },
    OldRow {
        id: "w-similar",
        kind: "similar",
        link: None,
        columns: &[(
            "similar",
            r#"{"lastRef":{"code":"005930","start":"2026-03-02","end":"2026-03-20"},"filters":{"align":false,"pos":true,"dtw":true,"vol":"spike","slope":"same","slope60":true,"barPosition":true,"dir":"most","period":"1y","scope":"market"}}"#,
        )],
    },
    OldRow {
        id: "w-index-intraday",
        kind: "index_intraday",
        link: Some("h"),
        columns: &[("index_intraday", r#"{"series":["kosdaq","kospi200Futures"],"view":{"span":"extended","scale":"tight","arrangement":"grid","styles":{"kosdaq":{"color":"ind-7","width":3}}}}"#)],
    },
    OldRow { id: "w-investors", kind: "investors", link: None, columns: &[("investor_view", r#"{"unit":"shares","preset":"major","period":"d60"}"#)] },
    OldRow { id: "w-news", kind: "news", link: Some("i"), columns: &[("news_scope", "all")] },
];

const BLANK_OLD_ROWS: &[OldRow] = &[
    OldRow { id: "b-chart", kind: "chart", link: None, columns: &[("symbol", "000660"), ("venue", "combined"), ("period", "W"), ("chart_settings", "{}")] },
    OldRow { id: "b-order", kind: "order", link: None, columns: &[("venue", "krx")] },
    OldRow { id: "b-ranking", kind: "ranking", link: None, columns: &[("ranking", r#"{"kind":"mostViewed","span":"minute1","excludes":{"etfEtn":true,"preferred":false}}"#)] },
    OldRow { id: "b-watchlist", kind: "watchlist", link: None, columns: &[] },
    OldRow { id: "b-screener", kind: "screener", link: None, columns: &[] },
    OldRow { id: "b-trades", kind: "trades", link: None, columns: &[] },
    OldRow { id: "b-book", kind: "book", link: None, columns: &[] },
    OldRow { id: "b-program", kind: "program", link: None, columns: &[] },
    OldRow { id: "b-brokers", kind: "brokers", link: None, columns: &[] },
    OldRow { id: "b-normal-order", kind: "normal_order", link: None, columns: &[] },
    OldRow { id: "b-premarket", kind: "premarket", link: None, columns: &[] },
    OldRow { id: "b-themes", kind: "themes", link: None, columns: &[] },
    OldRow { id: "b-tape-matrix", kind: "tape_matrix", link: None, columns: &[] },
    OldRow { id: "b-whale", kind: "whale", link: None, columns: &[] },
    OldRow { id: "b-similar", kind: "similar", link: None, columns: &[] },
    OldRow { id: "b-index-intraday", kind: "index_intraday", link: None, columns: &[] },
    OldRow { id: "b-investors", kind: "investors", link: None, columns: &[] },
    OldRow { id: "b-news", kind: "news", link: None, columns: &[] },
];

struct Machine {
    _tmp: tempfile::TempDir,
    _server: Server,
    base: String,
    db_path: PathBuf,
    http: reqwest::Client,
}

async fn machine_on(tmp: tempfile::TempDir) -> Machine {
    let dist = tmp.path().join("dist");
    std::fs::create_dir_all(&dist).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html>").unwrap();
    let lock = tmp.path().join("state/vallythevally/server.lock");
    let db_path = tmp.path().join("vally.db");
    let key_path = tmp.path().join("keys/vallythevally/kiwoom-key.json");
    let pairs = [
        ("VALLY_KIWOOM_CONNECT", "off"),
        ("VALLY_KIWOOM_APP_KEY", ""),
        ("VALLY_KIWOOM_KEY_PATH", key_path.to_str().unwrap()),
        ("VALLY_SCREENER_MODE", "copy"),
        ("VALLY_DB_PATH", db_path.to_str().unwrap()),
    ];
    let overrides: Vec<(&str, &std::ffi::OsStr)> = pairs.iter().map(|(key, value)| (*key, std::ffi::OsStr::new(*value))).collect();
    let server = Server::spawn_with(&ScriptedTransport::new(), &lock, &dist, &overrides);
    let addr = server.addr().await;
    Machine { _tmp: tmp, _server: server, base: format!("http://{addr}"), db_path, http: common::http_client() }
}

impl Machine {
    async fn layout_windows(&self, id: &str) -> Value {
        let response = self.http.get(format!("{}/api/layouts/{id}", self.base)).send().await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        let layout: Value = response.json().await.unwrap();
        layout["windows"].clone()
    }

    async fn put_layout(&self, id: &str, revision: i64, windows: &[Value]) {
        let body = json!({"id": id, "name": id, "revision": revision, "sync": {"crosshair": false, "scroll": true}, "placement": {}, "windows": windows});
        let response = self.http.put(format!("{}/api/layouts/{id}", self.base)).header("content-type", "application/json").body(body.to_string()).send().await.unwrap();
        let status = response.status().as_u16();
        assert_eq!(status, 200, "{}", response.text().await.unwrap());
    }
}

async fn database_before_window_state(path: &Path) {
    let options = SqliteConnectOptions::new().filename(path).create_if_missing(true).foreign_keys(true);
    let pool = SqlitePoolOptions::new().connect_with(options).await.unwrap();
    sqlx::migrate!("./migrations").run_to(LAST_MIGRATION_WITH_STATE_COLUMNS, &pool).await.unwrap();
    for (position, (layout, rows)) in [(LAYOUT, EVERY_KIND_OLD_ROWS), (BLANK_LAYOUT, BLANK_OLD_ROWS)].into_iter().enumerate() {
        sqlx::query("INSERT INTO layouts (id, name, sync, placement, position, updated_at, revision) VALUES (?, ?, '{}', '{}', ?, 50, 7)")
            .bind(layout).bind(layout).bind(position as i64 + 1).execute(&pool).await.unwrap();
        for (position, row) in rows.iter().enumerate() {
            let mut insert = sqlx::query(
                "INSERT INTO layout_windows (layout_id, id, position, kind, link, symbol, venue, period, chart_settings, list, screen, ranking, broker_view, broker_cards, similar, watch_view, watch_grid, index_intraday, investor_view, tape_matrix, news_scope)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(layout)
            .bind(row.id)
            .bind(position as i64)
            .bind(row.kind)
            .bind(row.link);
            for column in OLD_STATE_COLUMNS {
                insert = insert.bind(row.columns.iter().find(|(name, _)| *name == column).map(|(_, value)| *value));
            }
            insert.execute(&pool).await.unwrap();
        }
    }
    sqlx::query(
        "INSERT INTO drawings (id, symbol, tool, points, style, z, scope, layout_id, window_id, updated_at, revision)
         VALUES ('D1', '005930', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 0, 'cell', ?, 'w-chart', 40, 41)",
    )
    .bind(LAYOUT)
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;
}

async fn foreign_key_pool(path: &Path) -> sqlx::SqlitePool {
    SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(path).foreign_keys(true)).await.unwrap()
}

#[tokio::test]
async fn every_kind_saved_in_the_old_columns_reads_back_the_same_after_the_migration() {
    let tmp = tempfile::tempdir().unwrap();
    database_before_window_state(&tmp.path().join("vally.db")).await;
    let machine = machine_on(tmp).await;

    assert_eq!(machine.layout_windows(LAYOUT).await, Value::Array(every_kind_windows()));
    assert_eq!(machine.layout_windows(BLANK_LAYOUT).await, Value::Array(blank_kind_windows()));

    let pool = foreign_key_pool(&machine.db_path).await;
    assert!(sqlx::query("PRAGMA foreign_key_check").fetch_all(&pool).await.unwrap().is_empty(), "외래 키 위반이 없다");
    let drawing_window: Option<String> = sqlx::query_scalar("SELECT window_id FROM drawings WHERE id = 'D1'").fetch_one(&pool).await.unwrap();
    assert_eq!(drawing_window.as_deref(), Some("w-chart"), "이 칸 드로잉이 그대로 차트 창을 가리킨다");
    pool.close().await;
}

#[tokio::test]
async fn a_cell_drawing_still_needs_its_window_after_the_migration() {
    let tmp = tempfile::tempdir().unwrap();
    database_before_window_state(&tmp.path().join("vally.db")).await;
    let machine = machine_on(tmp).await;
    let pool = foreign_key_pool(&machine.db_path).await;

    let mut tx = pool.begin().await.unwrap();
    sqlx::query(
        "INSERT INTO drawings (id, symbol, tool, points, style, z, scope, layout_id, window_id, updated_at, revision)
         VALUES ('D2', '005930', 'hline', '[{\"t\":1,\"price\":2}]', '{}', 0, 'cell', ?, 'no-such-window', 40, 41)",
    )
    .bind(LAYOUT)
    .execute(&mut *tx)
    .await
    .unwrap();
    let orphan = tx.commit().await.unwrap_err();
    assert!(orphan.to_string().contains("FOREIGN KEY"), "{orphan}");

    let mut tx = pool.begin().await.unwrap();
    sqlx::query("DELETE FROM layout_windows WHERE layout_id = ? AND id = 'w-chart'").bind(LAYOUT).execute(&mut *tx).await.unwrap();
    let removed = tx.commit().await.unwrap_err();
    assert!(removed.to_string().contains("FOREIGN KEY"), "{removed}");
    pool.close().await;
}

#[tokio::test]
async fn every_kind_round_trips_through_the_layout_api() {
    let machine = machine_on(tempfile::tempdir().unwrap()).await;
    let chart = every_kind_windows()[0].clone();
    for (revision, window) in every_kind_windows().into_iter().chain(blank_kind_windows()).enumerate() {
        let windows = if window["kind"] == "chart" { vec![window.clone()] } else { vec![chart.clone(), window.clone()] };
        machine.put_layout(LAYOUT, revision as i64 + 1, &windows).await;
        assert_eq!(machine.layout_windows(LAYOUT).await, Value::Array(windows), "{}", window["id"]);
    }
}
