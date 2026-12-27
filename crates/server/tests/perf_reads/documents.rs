use std::path::Path;

use serde_json::{Value, json};

use crate::common::{self, ScriptedTransport, Server};
use crate::market;
use crate::scene::Launch;
use crate::table::Read;

pub const WATCHLISTS: usize = 5;
pub const WATCHLIST_SYMBOLS: usize = 50;
pub const LAYOUTS: usize = 6;
pub const SCREENS: usize = 20;
pub const DRAWINGS: usize = 60;
pub const STRATEGIES: usize = 20;
pub const CUSTOM_INDICATORS: usize = 20;
pub const SIMILAR_PATTERNS: usize = 20;
pub const HEATMAP_THEMES: usize = 30;
pub const THEME_SYMBOLS: usize = 20;
const DOCUMENTS_DIR: &str = "documents";
const DATABASE_FILE: &str = "vally.db";
const REVISION: i64 = 1_794_152_040_000;

pub fn build(dir: &Path) {
    let dir = dir.join(DOCUMENTS_DIR);
    std::fs::create_dir_all(&dir).unwrap();
    std::thread::spawn(move || tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(save_all(&dir))).join().unwrap();
}

pub fn arm(seed: &Path, _: &Read, launch: &mut Launch) {
    for entry in std::fs::read_dir(seed.join(DOCUMENTS_DIR)).unwrap() {
        let entry = entry.unwrap();
        if entry.file_name().to_string_lossy().starts_with(DATABASE_FILE) {
            std::fs::copy(entry.path(), launch.run_dir.join(entry.file_name())).unwrap();
        }
    }
}

async fn save_all(dir: &Path) {
    let transport = ScriptedTransport::new();
    let server = Server::spawn_with(&transport, &dir.join("server.lock"), dir, &[("VALLY_KIWOOM_CONNECT", "off".as_ref())]);
    let base = format!("http://{}", server.addr().await);
    let client = common::http_client();
    for (path, body) in documents() {
        let response = client.put(format!("{base}{path}")).header("content-type", "application/json").body(body.to_string()).send().await.unwrap();
        let status = response.status();
        assert!(status.is_success(), "{path} 저장 실패: {status} {}", response.text().await.unwrap());
    }
    server.stop().await;
}

fn documents() -> Vec<(String, Value)> {
    let codes = market::codes();
    let pick = |from: usize, count: usize| codes.iter().skip(from).take(count).cloned().collect::<Vec<_>>();
    let lists: Vec<Value> = (0..WATCHLISTS).map(|i| json!({"id": format!("W{i}"), "name": format!("묶음 {i}"), "symbols": pick(i * WATCHLIST_SYMBOLS, WATCHLIST_SYMBOLS), "groups": []})).collect();
    let screens: Vec<Value> = (0..SCREENS).map(|i| json!({"id": format!("S{i}"), "name": format!("조건식 {i}"), "markets": [], "exclude": [], "conditions": [{"kind": "new_high", "period": "D", "field": "high", "n": 20 + i, "recentBars": 1}]})).collect();
    let themes: Vec<Value> = (0..HEATMAP_THEMES).map(|i| json!({"id": format!("T{i}"), "name": format!("테마 {i}"), "symbols": pick(i * THEME_SYMBOLS, THEME_SYMBOLS)})).collect();
    let mut documents = vec![
        ("/api/watchlists".to_owned(), json!({"lists": lists, "revision": REVISION})),
        ("/api/screens".to_owned(), json!({"screens": screens, "revision": REVISION})),
        ("/api/heatmap/themes".to_owned(), json!({"themes": themes, "revision": REVISION})),
        ("/api/ui-state".to_owned(), json!({"lastLayoutId": "L1", "theme": "light", "watchCollapsed": false, "revision": REVISION})),
    ];
    let windows = json!([
        {"id": "cell-0", "link": "a", "kind": "chart", "symbol": market::CHART_CODE, "venue": "krx", "period": "15m", "chartSettings": {"v": 1, "indicators": ["ma"]}},
        {"id": "cell-1", "link": null, "kind": "chart", "symbol": "IDX:001", "venue": null, "period": "W", "chartSettings": {"v": 1}},
        {"id": "watchlist", "link": "a", "kind": "watchlist"},
    ]);
    documents.extend((0..LAYOUTS).map(|i| (format!("/api/layouts/L{}", i + 1), json!({"id": format!("L{}", i + 1), "name": format!("배치 {i}"), "revision": REVISION, "sync": {"crosshair": true, "scroll": false}, "placement": {"v": 1, "dock": null, "canvas": {"w": 3}}, "windows": windows}))));
    documents.extend((0..DRAWINGS).map(|i| (format!("/api/drawings/D{i}"), json!({"id": format!("D{i}"), "symbol": market::CHART_CODE, "tool": "channel", "text": null, "style": {"v": 1, "color": "#fa0"}, "locked": false, "hidden": false, "periods": ["D", "W"], "z": 1.5, "group": "묶음", "scope": {"kind": "symbol"}, "revision": REVISION,
        "points": [{"t": 1_794_100_000, "price": 100.0}, {"t": 1_794_200_000, "price": 110.5}, {"t": 1_794_100_000, "price": 105.0}]}))));
    documents.extend((1..=STRATEGIES).map(|i| (format!("/api/strategies/ST{i}"), json!({"id": format!("ST{i}"), "name": format!("전략 {i}"), "source": "strategy(\"60일 신고가\")\nbuy(when=close > shift(highest(high, 60), 1))\nstop_loss(8)\n", "lastRun": null, "revision": REVISION}))));
    documents.extend((1..=CUSTOM_INDICATORS).map(|i| (format!("/api/setup/custom-indicators/CI{i}"), json!({"id": format!("CI{i}"), "name": format!("지표 {i}"), "source": "plot(sma(close, 20), \"이평\")\n", "look": {"place": "price", "plots": [{"label": "이평", "color": "#fa0", "width": 2.0, "view": "line"}]}, "revision": REVISION, "description": "20일 평균선", "originSource": null}))));
    documents.extend((1..=SIMILAR_PATTERNS).map(|i| (format!("/api/setup/similar-patterns/SP{i}"), similar_pattern(i))));
    documents
}

fn similar_pattern(number: usize) -> Value {
    let feature = json!({"body": 0.6, "upperTail": 0.2, "lowerTail": 0.1, "gap": 0.05, "volRatio": 0.3, "ma5Dist": 0.4, "ma20Dist": 0.8, "dir": "up"});
    let bar = json!({"date": "2026-10-01", "open": 10000.0, "high": 10400.0, "low": 9900.0, "close": 10300.0, "volume": 100000, "ma5": 10100.0, "ma20": 9800.0, "ma60": 9400.0, "atr20": 300.0, "vma20": 90000.0});
    json!({
        "id": format!("SP{number}"),
        "name": format!("패턴 {number}"),
        "memo": "정배열 눌림 뒤 반등",
        "tags": ["정배열"],
        "ref": {"code": market::CHART_CODE, "name": "삼성전자", "start": "2026-10-01", "end": "2026-10-05", "market": "kospi", "barCount": 3, "features": [feature, feature, feature], "frame": {"alignment": "full_bullish", "slope20": "up", "slope60": "up", "position": "above5"}, "bars": [bar, bar, bar], "coreStartIndex": 0},
        "filters": {"align": true, "pos": false, "dtw": false, "vol": "off", "slope": "off", "slope60": false, "barPosition": false, "dir": "all", "period": "all", "scope": "all"},
        "bookmarks": [],
        "snapshot": [],
        "savedLastDay": "2026-10-05",
        "revision": REVISION
    })
}
