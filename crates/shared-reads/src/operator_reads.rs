pub(crate) const PROGRAM_SERIES: &str = "/api/symbols/{code}/program-series";

pub(crate) const QUERY_POOL_READS: [&str; 17] = [
    "/api/bars",
    "/api/bars/jump",
    "/api/quotes",
    "/api/symbols/{code}/day-summary",
    "/api/symbols/{code}/krx-close",
    "/api/symbols/{code}/fundamentals",
    "/api/symbols/{code}/order-book",
    "/api/symbols/{code}/trades",
    "/api/symbols/{code}/trades/older",
    "/api/symbols/{code}/program-trades",
    "/api/symbols/{code}/foreign-holdings",
    "/api/symbols/{code}/investor-net-shares",
    "/api/symbols/{code}/investor-days",
    "/api/kiwoom-themes",
    "/api/kiwoom-themes/{code}",
    "/api/news",
    "/api/news/article",
];

pub fn reaches_operator_key(path: &str) -> bool {
    QUERY_POOL_READS.iter().chain([&PROGRAM_SERIES]).any(|route| serves(route, path))
}

pub fn serves(route: &str, path: &str) -> bool {
    let mut asked = path.split('/');
    let every_part_fits = route.split('/').all(|part| asked.next().is_some_and(|segment| if part.starts_with('{') { !segment.is_empty() } else { part == segment }));
    every_part_fits && asked.next().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_read_the_query_pool_answers_reaches_the_operator_key() {
        for route in QUERY_POOL_READS.iter().chain([&PROGRAM_SERIES]) {
            assert!(reaches_operator_key(&route.replace("{code}", "005930")), "{route}");
        }
    }

    #[test]
    fn a_path_that_only_looks_like_an_operator_read_does_not_reach_the_key() {
        for path in ["/api/barsx", "/api/bars/", "/api/bars/older", "/api/symbols//trades", "/api/symbols/005930", "/api/symbols/005930/trades/x", "/api/symbols/005930/after-hours", "/internal/bars"] {
            assert!(!reaches_operator_key(path), "{path}");
        }
    }
}
