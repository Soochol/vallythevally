use axum::http::Method;
use browser_contract::VisitorAccess;
use browser_contract::VisitorAccess::{Charts, Realtime};

const VISITOR_READS: [(Method, &str, VisitorAccess); 26] = [
    (Method::GET, "/api/symbols", Charts),
    (Method::GET, "/api/symbols/{code}", Charts),
    (Method::GET, "/api/symbol-logos", Charts),
    (Method::GET, "/api/bars", Charts),
    (Method::GET, "/api/bars/jump", Charts),
    (Method::GET, "/api/quotes", Charts),
    (Method::POST, "/api/rankings", Charts),
    (Method::GET, "/api/symbols/{code}/quote-totals", Charts),
    (Method::GET, "/api/symbols/{code}/program-series", Charts),
    (Method::GET, "/api/symbols/{code}/day-summary", Charts),
    (Method::GET, "/api/symbols/{code}/krx-close", Charts),
    (Method::GET, "/api/symbols/{code}/after-hours", Charts),
    (Method::GET, "/api/symbols/{code}/fundamentals", Charts),
    (Method::GET, "/api/symbols/{code}/financials", Charts),
    (Method::GET, "/api/symbols/{code}/tick-cvd", Charts),
    (Method::GET, "/api/symbols/{code}/tape-velocity", Charts),
    (Method::GET, "/api/symbols/{code}/foreign-broker-series", Charts),
    (Method::GET, "/api/symbols/{code}/investor-net-shares", Charts),
    (Method::GET, "/api/symbols/{code}/move-reason", Charts),
    (Method::GET, "/api/symbols/{code}/order-book", Realtime),
    (Method::GET, "/api/symbols/{code}/quote-depth", Realtime),
    (Method::GET, "/api/symbols/{code}/trades", Realtime),
    (Method::GET, "/api/symbols/{code}/trades/older", Realtime),
    (Method::GET, "/api/symbols/{code}/program-trades", Realtime),
    (Method::GET, "/api/symbols/{code}/fresh-walls", Realtime),
    (Method::GET, "/api/symbols/{code}/expected-history", Realtime),
];

pub(crate) fn is_visitor_read(access: VisitorAccess, method: &Method, path: &str) -> bool {
    VISITOR_READS.iter().any(|(allowed_method, route, opens_at)| access >= *opens_at && allowed_method == method && shared_reads::serves(route, path))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHART_READS: [&str; 18] = [
        "/api/symbols",
        "/api/symbols/005930",
        "/api/symbol-logos",
        "/api/bars",
        "/api/bars/jump",
        "/api/quotes",
        "/api/symbols/005930/quote-totals",
        "/api/symbols/005930/program-series",
        "/api/symbols/005930/day-summary",
        "/api/symbols/005930/krx-close",
        "/api/symbols/005930/after-hours",
        "/api/symbols/005930/fundamentals",
        "/api/symbols/005930/financials",
        "/api/symbols/005930/tick-cvd",
        "/api/symbols/005930/tape-velocity",
        "/api/symbols/005930/foreign-broker-series",
        "/api/symbols/005930/investor-net-shares",
        "/api/symbols/005930/move-reason",
    ];

    const REALTIME_READS: [&str; 7] = [
        "/api/symbols/005930/order-book",
        "/api/symbols/005930/quote-depth",
        "/api/symbols/005930/trades",
        "/api/symbols/005930/trades/older",
        "/api/symbols/005930/program-trades",
        "/api/symbols/005930/fresh-walls",
        "/api/symbols/005930/expected-history",
    ];

    fn opened(access: VisitorAccess, path: &str) -> bool {
        is_visitor_read(access, &Method::GET, path)
    }

    #[test]
    fn each_level_opens_its_own_reads_and_the_levels_below() {
        for path in CHART_READS {
            assert_eq!((opened(VisitorAccess::Closed, path), opened(VisitorAccess::Charts, path), opened(VisitorAccess::Realtime, path)), (false, true, true), "{path}");
        }
        for path in REALTIME_READS {
            assert_eq!((opened(VisitorAccess::Closed, path), opened(VisitorAccess::Charts, path), opened(VisitorAccess::Realtime, path)), (false, false, true), "{path}");
        }
        assert!(is_visitor_read(VisitorAccess::Charts, &Method::POST, "/api/rankings"));
        assert_eq!(CHART_READS.len() + REALTIME_READS.len() + 1, VISITOR_READS.len());
    }

    #[test]
    fn everything_outside_the_table_stays_closed() {
        for (method, path) in [
            (Method::GET, "/api/rankings"),
            (Method::POST, "/api/quotes"),
            (Method::HEAD, "/api/bars"),
            (Method::GET, "/api/bars/older"),
            (Method::GET, "/api/symbols/"),
            (Method::GET, "/api/symbols/005930/"),
            (Method::GET, "/api/symbols/005930/trades/x"),
            (Method::GET, "/api/symbols/005930/book-replay"),
            (Method::GET, "/api/symbols/005930/book-replay/days"),
            (Method::GET, "/api/book-replay/access"),
            (Method::GET, "/api/symbols/005930/premarket/days"),
            (Method::GET, "/api/premarket/snapshot"),
            (Method::GET, "/api/symbols/005930/brokers"),
            (Method::GET, "/api/symbols/005930/brokers/days"),
            (Method::GET, "/api/symbols/005930/investor-days"),
            (Method::GET, "/api/symbols/005930/foreign-holdings"),
            (Method::GET, "/api/symbols/005930/micro-events"),
            (Method::GET, "/api/symbols/005930/volume-profile"),
            (Method::GET, "/api/watch/micro"),
            (Method::GET, "/api/screener/status"),
            (Method::POST, "/api/screener/run"),
            (Method::POST, "/api/backtest/run"),
            (Method::POST, "/api/patterns/similar"),
            (Method::GET, "/api/news"),
            (Method::GET, "/api/news/article"),
            (Method::GET, "/api/move-reasons"),
            (Method::GET, "/api/kiwoom-themes"),
        ] {
            assert!(!is_visitor_read(VisitorAccess::Realtime, &method, path), "{method} {path}");
        }
    }
}
