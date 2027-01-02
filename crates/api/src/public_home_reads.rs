use axum::http::Method;
use std::borrow::Cow;

fn is_public_index_symbol(symbol: &str) -> bool {
    matches!(symbol, "IDX:001" | "IDX:101")
}

fn unique_query_param<'a>(query: Option<&'a str>, name: &str) -> Option<Cow<'a, str>> {
    let mut found = None;
    for (key, value) in url::form_urlencoded::parse(query?.as_bytes()) {
        if key == name {
            if found.is_some() {
                return None;
            }
            found = Some(value);
        }
    }
    found
}

fn is_single_symbol_path(path: &str) -> bool {
    path.strip_prefix("/api/symbols/").is_some_and(|code| !code.is_empty() && !code.contains('/'))
}

fn is_public_bars_query(query: Option<&str>) -> bool {
    unique_query_param(query, "symbol").is_some_and(|symbol| is_public_index_symbol(&symbol))
}

fn is_public_quotes_query(query: Option<&str>) -> bool {
    let Some(symbols) = unique_query_param(query, "symbols") else {
        return false;
    };
    let mut count = 0usize;
    for token in symbols.split(',') {
        if !is_public_index_symbol(token.trim()) {
            return false;
        }
        count += 1;
    }
    count > 0
}

fn is_public_heatmap_board_query(query: Option<&str>) -> bool {
    unique_query_param(query, "source").is_some_and(|source| matches!(source.as_ref(), "kiwoom" | "recommended"))
}

fn is_public_move_reasons_query(query: Option<&str>) -> bool {
    unique_query_param(query, "kind").is_some_and(|kind| kind == "news")
}

pub(crate) fn is_public_home_read(method: &Method, path: &str, query: Option<&str>) -> bool {
    match *method {
        Method::GET => match path {
            "/api/market-overview/index"
            | "/api/market-overview/breadth"
            | "/api/market-overview/fear-greed"
            | "/api/market-overview/flow"
            | "/api/market-overview/sectors"
            | "/api/market-overview/us-index-futures"
            | "/api/market-overview/calendar"
            | "/api/market-overview/featured"
            | "/api/etf/flows"
            | "/api/etf/river"
            | "/api/heatmap/leading-sectors"
            | "/api/watch/day"
            | "/api/symbol-logos" => true,
            "/api/bars" => is_public_bars_query(query),
            "/api/quotes" => is_public_quotes_query(query),
            "/api/heatmap/board" => is_public_heatmap_board_query(query),
            "/api/move-reasons" => is_public_move_reasons_query(query),
            _ => is_single_symbol_path(path),
        },
        Method::POST => path == "/api/rankings",
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_closed_set_of_public_home_reads() {
        for (method, path, query) in [
            (Method::GET, "/api/market-overview/index", None),
            (Method::GET, "/api/market-overview/breadth", None),
            (Method::GET, "/api/market-overview/fear-greed", None),
            (Method::GET, "/api/market-overview/index", Some("market=kospi")),
            (Method::GET, "/api/market-overview/flow", Some("market=kospi")),
            (Method::GET, "/api/market-overview/sectors", Some("market=kosdaq")),
            (Method::GET, "/api/market-overview/us-index-futures", None),
            (Method::GET, "/api/market-overview/calendar", None),
            (Method::POST, "/api/rankings", None),
            (Method::GET, "/api/symbols/005930", None),
            (Method::GET, "/api/symbols/IDX:001", None),
            (Method::GET, "/api/bars", Some("symbol=IDX:001")),
            (Method::GET, "/api/bars", Some("symbol=IDX:101&period=1m")),
            (Method::GET, "/api/bars", Some("period=5m&symbol=IDX%3A001")),
            (Method::GET, "/api/quotes", Some("symbols=IDX:001")),
            (Method::GET, "/api/quotes", Some("symbols=IDX:101")),
            (Method::GET, "/api/quotes", Some("symbols=IDX:001,IDX:101")),
            (Method::GET, "/api/quotes", Some("symbols=IDX:001,%20IDX:101")),
            (Method::GET, "/api/quotes", Some("symbols=IDX%3A001%2CIDX%3A101")),
            (Method::GET, "/api/heatmap/board", Some("source=kiwoom")),
            (Method::GET, "/api/heatmap/board", Some("source=kiwoom&venue=krx&order=rate")),
            (Method::GET, "/api/heatmap/board", Some("venue=combined&order=traded&source=kiwoom")),
            (Method::GET, "/api/heatmap/board", Some("venue=combined&order=rate&source=recommended")),
            (Method::GET, "/api/symbol-logos", Some("symbols=005930,000660")),
            (Method::GET, "/api/etf/flows", None),
            (Method::GET, "/api/etf/flows", Some("window=5&direction=inflow&scope=all&sort=amount&limit=20")),
            (Method::GET, "/api/etf/river", None),
            (Method::GET, "/api/heatmap/leading-sectors", Some("venue=combined")),
            (Method::GET, "/api/market-overview/featured", None),
            (Method::GET, "/api/move-reasons", Some("direction=up&kind=news&day=latest&limit=300")),
            (Method::GET, "/api/watch/day", Some("symbols=005930,000660&venue=combined")),
        ] {
            assert!(is_public_home_read(&method, path, query), "{method} {path}?{query:?}");
        }
    }

    #[test]
    fn rejects_stock_symbols_mixed_lists_and_malformed_queries() {
        for (path, query) in [
            ("/api/bars", None),
            ("/api/bars", Some("")),
            ("/api/bars", Some("symbol=")),
            ("/api/bars", Some("symbol=005930")),
            ("/api/bars", Some("symbol=005930&period=D")),
            ("/api/bars", Some("symbol=IDX:201")),
            ("/api/bars", Some("symbol=IDX:001&symbol=005930")),
            ("/api/bars", Some("symbol=IDX:001&symbol=IDX:001")),
            ("/api/bars", Some("symbol= IDX:001")),
            ("/api/quotes", None),
            ("/api/quotes", Some("")),
            ("/api/quotes", Some("symbols=")),
            ("/api/quotes", Some("symbols=005930")),
            ("/api/quotes", Some("symbols=IDX:001,005930")),
            ("/api/quotes", Some("symbols=005930,IDX:101")),
            ("/api/quotes", Some("symbols=IDX:001,")),
            ("/api/quotes", Some("symbols=,IDX:001")),
            ("/api/quotes", Some("symbols=IDX:001,,IDX:101")),
            ("/api/quotes", Some("symbols=IDX:001&symbols=005930")),
            ("/api/quotes", Some("symbols=IDX:001&symbols=IDX:101")),
            ("/api/heatmap/board", None),
            ("/api/heatmap/board", Some("venue=krx&order=rate")),
            ("/api/heatmap/board", Some("source=mine")),
            ("/api/heatmap/board", Some("source=other")),
            ("/api/heatmap/board", Some("source=")),
            ("/api/heatmap/board", Some("source=kiwoom&source=mine")),
            ("/api/heatmap/board", Some("source=kiwoom&source=kiwoom")),
            ("/api/heatmap/board", Some("source=KIWOOM")),
            ("/api/heatmap/board", Some("source=recommended&source=mine")),
            ("/api/move-reasons", Some("direction=up&kind=")),
            ("/api/move-reasons", Some("direction=up&kind=news&kind=theme")),
        ] {
            assert!(!is_public_home_read(&Method::GET, path, query), "GET {path}?{query:?}");
        }
    }

    #[test]
    fn rejects_symbol_subpaths_wrong_methods_and_protected_routes() {
        for (method, path, query) in [
            (Method::GET, "/api/symbols", None),
            (Method::GET, "/api/symbols/", None),
            (Method::GET, "/api/symbols/005930/", None),
            (Method::GET, "/api/symbols/005930/order-book", None),
            (Method::GET, "/api/symbols/005930/trades", None),
            (Method::GET, "/api/symbols/005930/quote-totals", None),
            (Method::GET, "/api/symbols/005930/quote-depth", None),
            (Method::GET, "/api/symbols/005930/day-summary", None),
            (Method::GET, "/api/symbols/005930/book-replay", None),
            (Method::GET, "/api/bars/jump", Some("symbol=IDX:001")),
            (Method::GET, "/api/rankings", None),
            (Method::POST, "/api/rankings/", None),
            (Method::PUT, "/api/rankings", None),
            (Method::DELETE, "/api/rankings", None),
            (Method::HEAD, "/api/market-overview/index", None),
            (Method::POST, "/api/market-overview/index", None),
            (Method::POST, "/api/symbols/005930", None),
            (Method::POST, "/api/bars", Some("symbol=IDX:001")),
            (Method::POST, "/api/quotes", Some("symbols=IDX:001")),
            (Method::GET, "/api/screener/status", None),
            (Method::POST, "/api/backtest/run", None),
            (Method::POST, "/api/patterns/similar", None),
            (Method::GET, "/api/heatmap/board", None),
            (Method::POST, "/api/heatmap/board", Some("source=kiwoom")),
            (Method::GET, "/api/heatmap/flow", None),
            (Method::GET, "/api/etf/funds", None),
            (Method::GET, "/api/etf/funds/091160", None),
            (Method::GET, "/api/etf/funds/091160/shares", None),
            (Method::GET, "/api/etf/funds/091160/history", None),
            (Method::GET, "/api/etf/funds/091160/changes", None),
            (Method::GET, "/api/etf/funds/091160/similar", None),
            (Method::GET, "/api/etf/stocks/005930", None),
            (Method::GET, "/api/etf/accumulation", None),
            (Method::GET, "/api/etf/flows/", None),
            (Method::POST, "/api/etf/flows", None),
            (Method::GET, "/api/etf/river/", None),
            (Method::POST, "/api/etf/river", None),
            (Method::POST, "/api/watch/day", None),
            (Method::GET, "/api/market-overview/turnover", Some("market=kospi")),
            (Method::GET, "/api/market-overview/flow/intraday", Some("market=kospi")),
            (Method::GET, "/api/market-overview/pro", Some("market=kospi")),
            (Method::GET, "/api/market-overview/global-indices", None),
            (Method::GET, "/api/market-overview/us-index-futures/", None),
            (Method::POST, "/api/market-overview/us-index-futures", None),
            (Method::POST, "/api/market-overview/calendar", None),
            (Method::HEAD, "/api/market-overview/us-index-futures", None),
            (Method::GET, "/api/news", None),
            (Method::GET, "/api/kiwoom-themes", None),
            (Method::GET, "/api/move-reasons", None),
            (Method::GET, "/api/symbols/005930/move-reasons/history", None),
            (Method::GET, "/api/move-reasons", Some("direction=up&limit=5")),
        ] {
            assert!(!is_public_home_read(&method, path, query), "{method} {path}?{query:?}");
        }
    }
}
