use axum::http::Method;
use browser_contract::VisitorAccess;
use browser_contract::VisitorAccess::{Charts, Realtime};

const VISITOR_READS: [(Method, &str, VisitorAccess); 37] = [
    (Method::GET, "/api/symbols", Charts),
    (Method::GET, "/api/symbols/{code}", Charts),
    (Method::GET, "/api/index-members", Charts),
    (Method::GET, "/api/bars", Charts),
    (Method::GET, "/api/bars/jump", Charts),
    (Method::GET, "/api/quotes", Charts),
    (Method::POST, "/api/rankings", Charts),
    (Method::POST, "/api/screener/condition-code", Charts),
    (Method::GET, "/api/symbols/{code}/quote-totals", Charts),
    (Method::GET, "/api/symbols/{code}/program-series", Charts),
    (Method::GET, "/api/symbols/{code}/day-summary", Charts),
    (Method::GET, "/api/symbols/{code}/krx-close", Charts),
    (Method::GET, "/api/symbols/{code}/after-hours", Charts),
    (Method::GET, "/api/symbols/{code}/fundamentals", Charts),
    (Method::GET, "/api/symbols/{code}/financials", Charts),
    (Method::GET, "/api/symbols/{code}/company-figures", Charts),
    (Method::GET, "/api/symbols/{code}/tick-cvd", Charts),
    (Method::GET, "/api/symbols/{code}/tape-velocity", Charts),
    (Method::GET, "/api/symbols/{code}/foreign-broker-series", Charts),
    (Method::GET, "/api/symbols/{code}/investor-net-shares", Charts),
    (Method::GET, "/api/symbols/{code}/move-reason", Charts),
    (Method::GET, "/api/symbols/{code}/move-reasons/history", Charts),
    (Method::GET, "/api/symbols/{code}/story", Charts),
    (Method::GET, "/api/symbols/{code}/order-book", Realtime),
    (Method::GET, "/api/symbols/{code}/quote-depth", Realtime),
    (Method::GET, "/api/symbols/{code}/trades", Realtime),
    (Method::GET, "/api/symbols/{code}/trades/older", Realtime),
    (Method::GET, "/api/symbols/{code}/program-trades", Realtime),
    (Method::GET, "/api/symbols/{code}/fresh-walls", Realtime),
    (Method::GET, "/api/symbols/{code}/expected-history", Realtime),
    (Method::GET, "/api/book-replay/access", Realtime),
    (Method::GET, "/api/symbols/{code}/book-replay", Realtime),
    (Method::GET, "/api/symbols/{code}/book-replay/days", Realtime),
    (Method::GET, "/api/symbols/{code}/book-replay/meta", Realtime),
    (Method::GET, "/api/symbols/{code}/book-replay/span", Realtime),
    (Method::GET, "/api/symbols/{code}/book-replay/trades-day", Realtime),
    (Method::GET, "/api/symbols/{code}/book-replay/program", Realtime),
];

pub(crate) fn is_visitor_read(access: VisitorAccess, method: &Method, path: &str) -> bool {
    VISITOR_READS.iter().any(|(allowed_method, route, opens_at)| access >= *opens_at && allowed_method == method && shared_reads::serves(route, path))
}

#[cfg(test)]
mod tests {
    use super::*;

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
            (Method::GET, "/api/symbols/005930/book-replay/trades"),
            (Method::GET, "/api/book-replay/catalog"),
            (Method::GET, "/api/symbols/005930/premarket/days"),
            (Method::GET, "/api/premarket/snapshot"),
            (Method::GET, "/api/symbols/005930/brokers"),
            (Method::GET, "/api/symbols/005930/brokers/days"),
            (Method::GET, "/api/symbols/005930/investor-days"),
            (Method::GET, "/api/symbols/005930/investor-sides"),
            (Method::GET, "/api/symbols/005930/foreign-holdings"),
            (Method::GET, "/api/symbols/005930/micro-events"),
            (Method::GET, "/api/symbols/005930/volume-profile"),
            (Method::GET, "/api/watch/micro"),
            (Method::GET, "/api/watch/day"),
            (Method::GET, "/api/whales/flow"),
            (Method::GET, "/api/whales/lines"),
            (Method::POST, "/api/rankings/flow"),
            (Method::GET, "/api/screener/status"),
            (Method::POST, "/api/screener/run"),
            (Method::POST, "/api/screener/funnel"),
            (Method::POST, "/api/screener/lines"),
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
