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
fn a_refusal_joins_the_particle_that_fits_the_word_before_it() {
    assert_eq!(too_large_text("유사 패턴 본문", 2048), "유사 패턴 본문은 2KB를 넘을 수 없습니다");
    assert_eq!(too_large_text("전략 코드", 2048), "전략 코드는 2KB를 넘을 수 없습니다");
    assert_eq!([subject("005930"), subject("035422")], ["005930이", "035422가"]);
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
    for hue in ["red", "orange", "yellow", "lime", "green", "teal", "sky", "blue", "purple", "pink"] {
        for tone in ["strong", "base", "soft"] {
            valid_colors.push(format!("pal-{hue}-{tone}"));
        }
    }
    valid_colors.extend((1..=10).map(|step| format!("pal-gray-{step}")));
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

    for bad_color in [
        "",
        "ind-0",
        "ind-01",
        "ind-25",
        "up",
        "down",
        "#fff",
        "#GGGGGG",
        "ff6b78",
        "red",
        "pal-",
        "pal-red",
        "pal-red-light",
        "pal-cyan-base",
        "pal-gray-0",
        "pal-gray-01",
        "pal-gray-11",
        "pal-red-base-1",
        "$pal-red-base",
    ] {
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
        for party in [api::InvestorParty::All, api::InvestorParty::Individual, api::InvestorParty::Foreign, api::InvestorParty::Institution] {
            for period in [api::InvestorPeriod::D5, api::InvestorPeriod::D20, api::InvestorPeriod::D60, api::InvestorPeriod::Y1] {
                for graph in [false, true] {
                    let view = api::InvestorView { unit, period, party, graph };
                    assert!(check_layout("L1", &make_layout(WindowContent::Investors { view: Some(view) })).is_ok());
                }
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
                period: api::InvestorPeriod::D60,
                party: api::InvestorParty::All,
                graph: false,
            }),
        }
    );
    assert_eq!(
        serde_json::to_value(&custom_win).unwrap(),
        serde_json::json!({"id": "inv1", "link": null, "kind": "investors", "view": {"unit": "shares", "period": "d60", "party": "all", "graph": false}})
    );

    let explicit_default = api::LayoutWindow {
        id: api::WindowId::try_from("inv1".to_string()).unwrap(),
        link: None,
        content: WindowContent::Investors { view: Some(api::InvestorView::DEFAULT) },
    };
    assert_eq!(serde_json::to_value(&explicit_default).unwrap(), serde_json::json!({"id": "inv1", "link": null, "kind": "investors"}));

    for bad in [
        serde_json::json!({"unit": "won", "period": "d20"}),
        serde_json::json!({"unit": "eok", "period": "d20", "party": "bank"}),
        serde_json::json!({"unit": "eok", "period": "d10"}),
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
        "show": {"rate": false, "bars": true, "totals": true, "vi": true, "skip": false, "divider": true}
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
            show: Some(api::TapeMatrixShow { rate: false, bars: true, totals: true, vi: false, skip: true, divider: true }),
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

#[test]
fn chart_window_validates_day_levels_in_top_level_and_by_period() {
    let make_layout = |chart_settings: serde_json::Value| LayoutInput {
        id: "L1".into(),
        name: "가격선".into(),
        sync: serde_json::from_value(serde_json::json!({})).unwrap(),
        windows: vec![api::LayoutWindow {
            id: api::WindowId::try_from("c1".to_string()).unwrap(),
            link: None,
            content: WindowContent::Chart {
                feed: api::ChartFeed(Feed::Stock(domain::StockCode::parse("005930").unwrap(), Venue::Krx)),
                period: api::Period::M5,
                chart_settings,
            },
        }],
        placement: serde_json::Map::new(),
        revision: api::Revision(1),
    };
    let valid_day_levels = serde_json::json!({
        "lines": {
            "todayOpen": {"on": true, "color": "pal-orange-base", "width": 1, "dash": "solid"},
            "todayHigh": {"on": true, "color": "pal-red-strong", "width": 2, "dash": "dashed"},
            "todayLow": {"on": false, "color": "pal-blue-soft", "width": 3, "dash": "dotted"},
            "prevOpen": {"on": false, "color": "pal-gray-5", "width": 4, "dash": "solid"},
            "prevHigh": {"on": true, "color": "#ff6b78", "width": 5, "dash": "dashed"},
            "prevLow": {"on": false, "color": "#ABCDEF", "width": 1, "dash": "dotted"},
            "prevBase": {"on": true, "color": "#112233", "width": 2, "dash": "solid"}
        },
        "showAxisLabels": true,
        "fitToScale": false
    });

    assert!(check_layout("L1", &make_layout(serde_json::json!({"dayLevels": valid_day_levels}))).is_ok());
    assert!(
        check_layout("L1", &make_layout(serde_json::json!({"byPeriod": {"minute": {"dayLevels": valid_day_levels}}}))).is_ok()
    );

    let mut bad_color = valid_day_levels.clone();
    bad_color["lines"]["todayOpen"]["color"] = serde_json::json!("ind-1");
    assert_eq!(
        as_http(&check_layout("L1", &make_layout(serde_json::json!({"dayLevels": bad_color}))).unwrap_err()).0,
        StatusCode::BAD_REQUEST
    );

    let mut bad_width = valid_day_levels;
    bad_width["lines"]["prevBase"]["width"] = serde_json::json!(1.5);
    assert_eq!(
        as_http(&check_layout("L1", &make_layout(serde_json::json!({"byPeriod": {"minute": {"dayLevels": bad_width}}}))).unwrap_err()).0,
        StatusCode::BAD_REQUEST
    );
}

fn watchlists_with_group(group: api::WatchGroup) -> Watchlists {
    Watchlists {
        lists: vec![Watchlist {
            id: "W1".into(),
            name: "기본".into(),
            symbols: vec![api::SymbolCode("005930".into())],
            groups: vec![group],
        }],
        revision: api::Revision(1),
        version: Some(api::WATCHLISTS_CELL_LIST_VERSION),
    }
}

#[test]
fn watch_groups_validate_lucide_icons_hex_colors_opacity_and_effects() {
    for icon in ["star", "building-2", "gamepad-2", "dice-5", "separator-horizontal", "zap"] {
        let group = api::WatchGroup {
            id: "G1".into(),
            name: "메모".into(),
            icon: Some(icon.into()),
            color: Some("#215FC4".into()),
            opacity: Some(35),
            effect: Some(api::MemoEffect::Flat),
            icon_tint: Some(true),
            symbols: vec![api::SymbolCode("005930".into())],
        };
        assert!(check_watchlists(&watchlists_with_group(group)).is_ok(), "{icon}");
    }

    for color in ["#000000", "#ffffff", "#FFFFFF", "#215FC4", "#a63685"] {
        for opacity in [10u8, 35, 100] {
            for effect in [
                api::MemoEffect::Flat,
                api::MemoEffect::Fade,
                api::MemoEffect::Edge,
                api::MemoEffect::Line,
                api::MemoEffect::Chip,
                api::MemoEffect::Sheen,
                api::MemoEffect::Hatch,
            ] {
                let group = api::WatchGroup {
                    id: "G1".into(),
                    name: String::new(),
                    icon: None,
                    color: Some(color.into()),
                    opacity: Some(opacity),
                    effect: Some(effect),
                    icon_tint: Some(false),
                    symbols: vec![],
                };
                assert!(check_watchlists(&watchlists_with_group(group)).is_ok(), "{color} {opacity} {effect:?}");
            }
        }
    }

    for bad_icon in ["", "chip", "bolt", "battery", "flask", "coin", "unknown-icon", "<svg>", "STAR"] {
        let group = api::WatchGroup {
            id: "G1".into(),
            name: String::new(),
            icon: Some(bad_icon.into()),
            color: None,
            opacity: None,
            effect: None,
            icon_tint: None,
            symbols: vec![],
        };
        assert_eq!(as_http(&check_watchlists(&watchlists_with_group(group)).unwrap_err()).0, StatusCode::BAD_REQUEST, "{bad_icon}");
    }

    for bad_color in ["", "gray", "yellow", "orange", "green", "teal", "purple", "pink", "red", "#fff", "#1234567", "#GGGGGG", "215FC4"] {
        let group = api::WatchGroup {
            id: "G1".into(),
            name: String::new(),
            icon: None,
            color: Some(bad_color.into()),
            opacity: None,
            effect: None,
            icon_tint: None,
            symbols: vec![],
        };
        assert_eq!(as_http(&check_watchlists(&watchlists_with_group(group)).unwrap_err()).0, StatusCode::BAD_REQUEST, "{bad_color}");
    }

    for bad_opacity in [0u8, 1, 9, 101, 255] {
        let group = api::WatchGroup {
            id: "G1".into(),
            name: String::new(),
            icon: None,
            color: Some("#215FC4".into()),
            opacity: Some(bad_opacity),
            effect: None,
            icon_tint: None,
            symbols: vec![],
        };
        assert_eq!(as_http(&check_watchlists(&watchlists_with_group(group)).unwrap_err()).0, StatusCode::BAD_REQUEST, "{bad_opacity}");
    }

    for bad_effect in ["", "glow", "FLAT", "solid"] {
        let raw = serde_json::json!({
            "id": "G1",
            "name": "",
            "effect": bad_effect,
            "symbols": []
        });
        assert!(serde_json::from_value::<api::WatchGroup>(raw).is_err(), "{bad_effect}");
    }
}
