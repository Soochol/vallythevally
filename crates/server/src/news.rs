use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, Mutex, Weak};

use axum::extract::{Query, State};
use axum::response::Json;
use axum::routing::get;
use axum::{Extension, Router};
use domain::{KstDate, KstTime, StockCode};
use futures::future::BoxFuture;
use kiwoom_core::market::news::{
    NewsArticleRequest, NewsListRequest, is_valid_news_part, news_article_from_response, news_items_from_response,
};

use crate::api::{NewsArticle, NewsPage};
use crate::bars::BarError;
use crate::clock::Clock;
use crate::http::{ApiFailure, AppState, Lookup};
use crate::kiwoom::market_source::KiwoomPages;
use crate::kiwoom::rest::{MergeScope, Priority};
use crate::market_source::Cursor;

pub const TODAY_LIST_TTL_SECS: i64 = 30;
pub const PAST_LIST_TTL_SECS: i64 = 600;
pub const ARTICLE_TTL_SECS: i64 = 24 * 60 * 60;
pub const MAX_CACHED_LISTS: usize = 512;
pub const MAX_CACHED_ARTICLES: usize = 1024;
const MAX_CURSOR_BYTES: usize = 320;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct NewsListQuery {
    date: KstDate,
    symbol: Option<StockCode>,
    cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct NewsArticleQuery {
    date: KstDate,
    seq: String,
    press_code: String,
    category_code: String,
}

fn parse_date_param(q: &HashMap<String, String>) -> Result<KstDate, ApiFailure> {
    let raw = q.get("date").ok_or_else(|| ApiFailure::bad_request("date가 없습니다"))?;
    raw.parse::<crate::api::KstDate>().map(|d| d.0).map_err(ApiFailure::bad_request)
}

fn required_news_part(q: &HashMap<String, String>, name: &str) -> Result<String, ApiFailure> {
    let raw = q.get(name).ok_or_else(|| ApiFailure::bad_request(format!("{name}{} 없습니다", josa::particle(name, "이", "가"))))?;
    if raw.trim() != raw || !is_valid_news_part(raw) {
        return Err(ApiFailure::bad_request(format!("{name} 형식이 올바르지 않습니다")));
    }
    Ok(raw.clone())
}

pub fn parse_list_query(q: &HashMap<String, String>) -> Result<NewsListQuery, ApiFailure> {
    let date = parse_date_param(q)?;
    let symbol = q.get("symbol").map(|raw| StockCode::parse(raw).map_err(|e| ApiFailure::bad_request(e.to_string()))).transpose()?;
    let cursor = match q.get("cursor") {
        None => None,
        Some(raw) => {
            if raw.is_empty() || raw.trim() != raw || raw.len() > MAX_CURSOR_BYTES || raw.chars().any(char::is_control) {
                return Err(ApiFailure::bad_request("cursor 형식이 올바르지 않습니다"));
            }
            Some(raw.clone())
        }
    };
    Ok(NewsListQuery { date, symbol, cursor })
}

pub fn parse_article_query(q: &HashMap<String, String>) -> Result<NewsArticleQuery, ApiFailure> {
    let date = parse_date_param(q)?;
    let seq = required_news_part(q, "seq")?;
    let press_code = required_news_part(q, "pressCode")?;
    let category_code = required_news_part(q, "categoryCode")?;
    Ok(NewsArticleQuery { date, seq, press_code, category_code })
}

struct Cached<V> {
    fetched_at: KstTime,
    value: V,
}

type FlightTable<K> = Mutex<HashMap<K, Weak<tokio::sync::Mutex<()>>>>;

struct FlightCache<K, V> {
    entries: Mutex<HashMap<K, Cached<Arc<V>>>>,
    flights: FlightTable<K>,
    cap: usize,
}

impl<K: Eq + Hash + Clone, V: Clone> FlightCache<K, V> {
    fn new(cap: usize) -> Self {
        Self { entries: Mutex::default(), flights: Mutex::default(), cap }
    }

    fn fresh(&self, key: &K, now: KstTime, is_fresh: impl Fn(&K, KstTime, KstTime) -> bool) -> Option<Arc<V>> {
        let map = self.entries.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        map.get(key).filter(|entry| is_fresh(key, entry.fetched_at, now)).map(|entry| entry.value.clone())
    }

    fn store(&self, key: K, fetched_at: KstTime, value: Arc<V>, is_fresh: impl Fn(&K, KstTime, KstTime) -> bool) {
        let mut map = self.entries.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !map.contains_key(&key) && map.len() >= self.cap {
            map.retain(|k, entry| is_fresh(k, entry.fetched_at, fetched_at));
            if map.len() >= self.cap
                && let Some(oldest) = map.iter().min_by_key(|(_, entry)| entry.fetched_at.unix()).map(|(k, _)| k.clone())
            {
                map.remove(&oldest);
            }
        }
        map.insert(key, Cached { fetched_at, value });
    }

    fn flight(&self, key: &K) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = self.flights.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(existing) = map.get(key).and_then(Weak::upgrade) {
            return existing;
        }
        if map.len() >= self.cap {
            map.retain(|_, weak| weak.strong_count() > 0);
        }
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        map.insert(key.clone(), Arc::downgrade(&lock));
        lock
    }

    async fn get_or_fetch<E, Fut>(
        &self,
        key: K,
        clock: &Clock,
        is_fresh: impl Fn(&K, KstTime, KstTime) -> bool,
        fetch: impl FnOnce(K) -> Fut,
    ) -> Result<V, E>
    where
        Fut: std::future::Future<Output = Result<V, E>>,
    {
        if let Some(hit) = self.fresh(&key, clock.now(), &is_fresh) {
            return Ok((*hit).clone());
        }
        let flight = self.flight(&key);
        let _guard = flight.lock().await;
        if let Some(hit) = self.fresh(&key, clock.now(), &is_fresh) {
            return Ok((*hit).clone());
        }
        let value = Arc::new(fetch(key.clone()).await?);
        self.store(key, clock.now(), value.clone(), &is_fresh);
        Ok((*value).clone())
    }
}

pub struct NewsCache {
    lists: FlightCache<NewsListQuery, NewsPage>,
    articles: FlightCache<NewsArticleQuery, NewsArticle>,
}

impl Default for NewsCache {
    fn default() -> Self {
        Self { lists: FlightCache::new(MAX_CACHED_LISTS), articles: FlightCache::new(MAX_CACHED_ARTICLES) }
    }
}

fn list_is_fresh(key: &NewsListQuery, fetched_at: KstTime, now: KstTime) -> bool {
    let age = now.unix() - fetched_at.unix();
    if age < 0 {
        return false;
    }
    if key.date >= now.kst_date() {
        age < TODAY_LIST_TTL_SECS
    } else if fetched_at.kst_date() == key.date {
        false
    } else {
        age < PAST_LIST_TTL_SECS
    }
}

fn article_is_fresh(_key: &NewsArticleQuery, fetched_at: KstTime, now: KstTime) -> bool {
    let age = now.unix() - fetched_at.unix();
    (0..ARTICLE_TTL_SECS).contains(&age)
}

pub trait NewsPages: Send + Sync {
    fn list<'a>(&'a self, cache: &'a NewsCache, clock: &'a Clock, query: NewsListQuery) -> BoxFuture<'a, Result<NewsPage, ApiFailure>>;
    fn article<'a>(&'a self, cache: &'a NewsCache, clock: &'a Clock, query: NewsArticleQuery) -> BoxFuture<'a, Result<NewsArticle, ApiFailure>>;
}

impl<P: KiwoomPages + 'static> NewsPages for P {
    fn list<'a>(&'a self, cache: &'a NewsCache, clock: &'a Clock, query: NewsListQuery) -> BoxFuture<'a, Result<NewsPage, ApiFailure>> {
        Box::pin(news_list(self, cache, clock, query))
    }

    fn article<'a>(&'a self, cache: &'a NewsCache, clock: &'a Clock, query: NewsArticleQuery) -> BoxFuture<'a, Result<NewsArticle, ApiFailure>> {
        Box::pin(news_article(self, cache, clock, query))
    }
}

pub async fn news_list<P: KiwoomPages>(pages: &P, cache: &NewsCache, clock: &Clock, query: NewsListQuery) -> Result<NewsPage, ApiFailure> {
    cache
        .lists
        .get_or_fetch(query, clock, list_is_fresh, |query| async move {
            let stock_code = query.symbol.map(|code| code.as_str().to_owned()).unwrap_or_default();
            let sent_cursor = query.cursor.as_deref().map(Cursor::new);
            let paged = pages
                .page(&NewsListRequest::new(query.date.yyyymmdd(), stock_code), sent_cursor, Priority::Screen, MergeScope::default())
                .await
                .map_err(|err| Lookup::News.failure(BarError::from(err.into()), clock.now()))?;
            let items = news_items_from_response(paged.body);
            let next_cursor = paged
                .next
                .map(|c| c.as_str().trim().to_owned())
                .filter(|next| !next.is_empty() && Some(next.as_str()) != query.cursor.as_deref());
            Ok(NewsPage { items, next_cursor })
        })
        .await
}

pub async fn news_article<P: KiwoomPages>(pages: &P, cache: &NewsCache, clock: &Clock, query: NewsArticleQuery) -> Result<NewsArticle, ApiFailure> {
    cache
        .articles
        .get_or_fetch(query, clock, article_is_fresh, |query| async move {
            let yyyymmdd = query.date.yyyymmdd();
            let paged = pages
                .page(&NewsArticleRequest::new(&yyyymmdd, &query.seq, &query.press_code, &query.category_code), None, Priority::Screen, MergeScope::default())
                .await
                .map_err(|err| Lookup::News.failure(BarError::from(err.into()), clock.now()))?;
            let id = format!("{}:{}:{}:{}", yyyymmdd, query.seq, query.press_code, query.category_code);
            Ok(news_article_from_response(id, paged.body))
        })
        .await
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/news", get(list))
        .route("/api/news/article", get(article))
        .layer(Extension(Arc::new(NewsCache::default())))
}

async fn list(State(st): State<Arc<AppState>>, Extension(cache): Extension<Arc<NewsCache>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<NewsPage>, ApiFailure> {
    news_list(&st.rest, &cache, &st.clock, parse_list_query(&q)?).await.map(Json)
}

async fn article(State(st): State<Arc<AppState>>, Extension(cache): Extension<Arc<NewsCache>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<NewsArticle>, ApiFailure> {
    news_article(&st.rest, &cache, &st.clock, parse_article_query(&q)?).await.map(Json)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use domain::TimeOfDay;
    use kiwoom_core::market::MarketRequest;
    use tokio::sync::Notify;

    use super::*;
    use crate::api::{ApiErrorCode, ApiErrorReason};
    use crate::kiwoom::market_source::Paged;
    use crate::market_source::{SourceError, SourceFailure};

    fn map(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
    }

    fn time_at(y: i32, m: u8, d: u8, h: u32, min: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(KstDate::new(y, m, d).unwrap(), TimeOfDay::hms(h, min, s).unwrap())
    }

    struct StubPages {
        calls: AtomicUsize,
        fail_next: AtomicBool,
        next_cursor: Mutex<Option<String>>,
        gate: Option<Arc<Notify>>,
    }

    impl StubPages {
        fn new() -> Self {
            Self {
                calls: AtomicUsize::new(0),
                fail_next: AtomicBool::new(false),
                next_cursor: Mutex::new(None),
                gate: None,
            }
        }

        fn gated() -> (Arc<Self>, Arc<Notify>) {
            let gate = Arc::new(Notify::new());
            let stub = Arc::new(Self {
                calls: AtomicUsize::new(0),
                fail_next: AtomicBool::new(false),
                next_cursor: Mutex::new(None),
                gate: Some(gate.clone()),
            });
            (stub, gate)
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl KiwoomPages for StubPages {
        type Error = SourceError;

        async fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, _priority: Priority, _scope: MergeScope) -> Result<Paged<R::Response>, SourceError>
        where
            R: MarketRequest,
            R::Response: Send,
        {
            let call = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(gate) = &self.gate {
                gate.notified().await;
            }
            if self.fail_next.swap(false, Ordering::SeqCst) {
                return Err(SourceError::Failed(SourceFailure::new(
                    ApiErrorCode::KiwoomUnavailable,
                    ApiErrorReason::KiwoomUnreachable,
                    "upstream error",
                )));
            }
            let payload = serde_json::to_value(req).unwrap();
            let raw = match R::API_ID.as_str() {
                "ka07020" => {
                    let ssil = payload["ssil"].as_str().unwrap();
                    let stk_cd = payload["stk_cd"].as_str().unwrap();
                    let seq = format!("{:04}", call);
                    let suffix = cursor.as_ref().map(|c| c.as_str()).unwrap_or("p1");
                    serde_json::json!({
                        "result_list": [{
                            "ssil": ssil,
                            "ctim": "091530",
                            "nwck": seq,
                            "nwgbcd": "24",
                            "ngbcd": "02",
                            "stk_cd": stk_cd,
                            "nwobj": format!("Headline {suffix} #{call}"),
                            "nwissr": "PressA",
                            "hnam": "Alpha"
                        }]
                    })
                }
                "ka07021" => {
                    let seq = payload["nwck"].as_str().unwrap();
                    serde_json::json!({
                        "nwissr": "PressA",
                        "nwobj": format!("Article {seq}"),
                        "nwbdy": format!("<p>Body #{call}</p>")
                    })
                }
                other => panic!("unexpected api_id: {other}"),
            };
            let body: R::Response = serde_json::from_value(raw).unwrap();
            let next = self.next_cursor.lock().unwrap().clone().map(Cursor::new);
            Ok(Paged { body, next, continues_without_cursor: false })
        }

        fn accepts_requests(&self) -> bool {
            true
        }
    }

    #[test]
    fn parse_list_query_accepts_valid_and_rejects_malformed_inputs() {
        let all = parse_list_query(&map(&[("date", "2026-11-09")])).unwrap();
        assert_eq!(all, NewsListQuery { date: KstDate::new(2026, 11, 9).unwrap(), symbol: None, cursor: None });

        let scoped = parse_list_query(&map(&[("date", "2026-11-09"), ("symbol", "005930"), ("cursor", "0:NEXT-1")])).unwrap();
        assert_eq!(
            scoped,
            NewsListQuery {
                date: KstDate::new(2026, 11, 9).unwrap(),
                symbol: Some(StockCode::parse("005930").unwrap()),
                cursor: Some("0:NEXT-1".into()),
            }
        );

        let too_long = "x".repeat(MAX_CURSOR_BYTES + 1);
        for invalid in [
            map(&[]),
            map(&[("date", "20261109")]),
            map(&[("date", "2026-02-30")]),
            map(&[("date", "2026-11-09"), ("symbol", "")]),
            map(&[("date", "2026-11-09"), ("symbol", "IDX:001")]),
            map(&[("date", "2026-11-09"), ("symbol", "00593a")]),
            map(&[("date", "2026-11-09"), ("cursor", "")]),
            map(&[("date", "2026-11-09"), ("cursor", " 0:NEXT")]),
            map(&[("date", "2026-11-09"), ("cursor", "bad\ncursor")]),
            map(&[("date", "2026-11-09"), ("cursor", &too_long)]),
        ] {
            let err = parse_list_query(&invalid).unwrap_err();
            assert_eq!(err.into_status_and_body().1.code, ApiErrorCode::BadRequest, "{invalid:?}");
        }
    }

    #[test]
    fn parse_article_query_accepts_valid_and_rejects_malformed_inputs() {
        let parsed = parse_article_query(&map(&[
            ("date", "2026-11-09"),
            ("seq", "0001"),
            ("pressCode", "24"),
            ("categoryCode", "02"),
        ]))
        .unwrap();
        assert_eq!(
            parsed,
            NewsArticleQuery {
                date: KstDate::new(2026, 11, 9).unwrap(),
                seq: "0001".into(),
                press_code: "24".into(),
                category_code: "02".into(),
            }
        );

        let too_long = "a".repeat(kiwoom_core::market::news::MAX_NEWS_PART_BYTES + 1);
        for invalid in [
            map(&[("seq", "0001"), ("pressCode", "24"), ("categoryCode", "02")]),
            map(&[("date", "20261109"), ("seq", "0001"), ("pressCode", "24"), ("categoryCode", "02")]),
            map(&[("date", "2026-11-09"), ("pressCode", "24"), ("categoryCode", "02")]),
            map(&[("date", "2026-11-09"), ("seq", ""), ("pressCode", "24"), ("categoryCode", "02")]),
            map(&[("date", "2026-11-09"), ("seq", " 0001 "), ("pressCode", "24"), ("categoryCode", "02")]),
            map(&[("date", "2026-11-09"), ("seq", "00:01"), ("pressCode", "24"), ("categoryCode", "02")]),
            map(&[("date", "2026-11-09"), ("seq", "0001"), ("pressCode", "24\r"), ("categoryCode", "02")]),
            map(&[("date", "2026-11-09"), ("seq", "0001"), ("pressCode", "24"), ("categoryCode", &too_long)]),
        ] {
            let err = parse_article_query(&invalid).unwrap_err();
            assert_eq!(err.into_status_and_body().1.code, ApiErrorCode::BadRequest, "{invalid:?}");
        }
    }

    #[tokio::test]
    async fn concurrent_list_requests_coalesce_and_respect_today_past_and_midnight_ttls() {
        let (pages, gate) = StubPages::gated();
        let cache = Arc::new(NewsCache::default());
        let clock = Clock::frozen(time_at(2026, 11, 9, 10, 0, 0));
        let today_query = parse_list_query(&map(&[("date", "2026-11-09")])).unwrap();

        let mut tasks = Vec::new();
        for _ in 0..50 {
            let (pages, cache, clock, query) = (pages.clone(), cache.clone(), clock.clone(), today_query.clone());
            tasks.push(tokio::spawn(async move { news_list(&pages, &cache, &clock, query).await.unwrap() }));
        }
        while pages.calls() == 0 {
            tokio::task::yield_now().await;
        }
        gate.notify_waiters();
        let mut results = Vec::new();
        for task in tasks {
            results.push(task.await.unwrap());
        }
        assert_eq!(pages.calls(), 1);
        assert!(results.iter().all(|page| page == &results[0]));

        let plain = Arc::new(StubPages::new());
        let cache = NewsCache::default();
        let clock = Clock::frozen(time_at(2026, 11, 9, 10, 0, 0));
        news_list(&plain, &cache, &clock, today_query.clone()).await.unwrap();
        assert_eq!(plain.calls(), 1);

        clock.jump(TODAY_LIST_TTL_SECS - 1);
        news_list(&plain, &cache, &clock, today_query.clone()).await.unwrap();
        assert_eq!(plain.calls(), 1);

        clock.jump(1);
        news_list(&plain, &cache, &clock, today_query.clone()).await.unwrap();
        assert_eq!(plain.calls(), 2);

        let past_query = parse_list_query(&map(&[("date", "2026-11-06")])).unwrap();
        news_list(&plain, &cache, &clock, past_query.clone()).await.unwrap();
        assert_eq!(plain.calls(), 3);

        clock.jump(270);
        news_list(&plain, &cache, &clock, past_query.clone()).await.unwrap();
        assert_eq!(plain.calls(), 3);

        clock.jump(PAST_LIST_TTL_SECS - 270);
        news_list(&plain, &cache, &clock, past_query).await.unwrap();
        assert_eq!(plain.calls(), 4);

        let rollover_cache = NewsCache::default();
        let rollover_pages = Arc::new(StubPages::new());
        let rollover_clock = Clock::frozen(time_at(2026, 11, 9, 23, 59, 50));
        news_list(&rollover_pages, &rollover_cache, &rollover_clock, today_query.clone()).await.unwrap();
        assert_eq!(rollover_pages.calls(), 1);

        rollover_clock.jump(15);
        news_list(&rollover_pages, &rollover_cache, &rollover_clock, today_query.clone()).await.unwrap();
        assert_eq!(rollover_pages.calls(), 2);

        rollover_clock.jump(295);
        news_list(&rollover_pages, &rollover_cache, &rollover_clock, today_query.clone()).await.unwrap();
        assert_eq!(rollover_pages.calls(), 2);

        rollover_clock.jump(PAST_LIST_TTL_SECS - 295);
        news_list(&rollover_pages, &rollover_cache, &rollover_clock, today_query).await.unwrap();
        assert_eq!(rollover_pages.calls(), 3);
    }

    #[tokio::test]
    async fn concurrent_article_requests_coalesce_and_expire_after_24_hours() {
        let (pages, gate) = StubPages::gated();
        let cache = Arc::new(NewsCache::default());
        let clock = Clock::frozen(time_at(2026, 11, 9, 10, 0, 0));
        let query = parse_article_query(&map(&[
            ("date", "2026-11-09"),
            ("seq", "0001"),
            ("pressCode", "24"),
            ("categoryCode", "02"),
        ]))
        .unwrap();

        let mut tasks = Vec::new();
        for _ in 0..50 {
            let (pages, cache, clock, query) = (pages.clone(), cache.clone(), clock.clone(), query.clone());
            tasks.push(tokio::spawn(async move { news_article(&pages, &cache, &clock, query).await.unwrap() }));
        }
        while pages.calls() == 0 {
            tokio::task::yield_now().await;
        }
        gate.notify_waiters();
        let mut results = Vec::new();
        for task in tasks {
            results.push(task.await.unwrap());
        }
        assert_eq!(pages.calls(), 1);
        assert!(results.iter().all(|article| article == &results[0]));

        let plain = Arc::new(StubPages::new());
        let cache = NewsCache::default();
        let clock = Clock::frozen(time_at(2026, 11, 9, 10, 0, 0));
        let first = news_article(&plain, &cache, &clock, query.clone()).await.unwrap();
        assert_eq!(first.id, "20261109:0001:24:02");
        assert_eq!(plain.calls(), 1);

        clock.jump(ARTICLE_TTL_SECS - 1);
        let cached = news_article(&plain, &cache, &clock, query.clone()).await.unwrap();
        assert_eq!(cached, first);
        assert_eq!(plain.calls(), 1);

        clock.jump(1);
        news_article(&plain, &cache, &clock, query).await.unwrap();
        assert_eq!(plain.calls(), 2);
    }

    #[tokio::test]
    async fn pagination_uses_distinct_cache_keys_and_drops_repeating_cursor() {
        let pages = Arc::new(StubPages::new());
        *pages.next_cursor.lock().unwrap() = Some("0:NEXT-1".into());
        let cache = NewsCache::default();
        let clock = Clock::fake(time_at(2026, 11, 9, 10, 0, 0));

        let q1 = parse_list_query(&map(&[("date", "2026-11-09"), ("symbol", "005930")])).unwrap();
        let p1 = news_list(&pages, &cache, &clock, q1).await.unwrap();
        assert_eq!(p1.next_cursor.as_deref(), Some("0:NEXT-1"));
        assert_eq!(pages.calls(), 1);

        let q2 = parse_list_query(&map(&[("date", "2026-11-09"), ("symbol", "005930"), ("cursor", "0:NEXT-1")])).unwrap();
        let p2 = news_list(&pages, &cache, &clock, q2.clone()).await.unwrap();
        assert_eq!(p2.next_cursor, None);
        assert_eq!(pages.calls(), 2);

        let p2_again = news_list(&pages, &cache, &clock, q2).await.unwrap();
        assert_eq!(p2_again, p2);
        assert_eq!(pages.calls(), 2);
    }

    #[tokio::test]
    async fn errors_are_never_cached_and_retries_reach_upstream() {
        let pages = Arc::new(StubPages::new());
        pages.fail_next.store(true, Ordering::SeqCst);
        let cache = NewsCache::default();
        let clock = Clock::fake(time_at(2026, 11, 9, 10, 0, 0));
        let query = parse_list_query(&map(&[("date", "2026-11-09")])).unwrap();

        let err = news_list(&pages, &cache, &clock, query.clone()).await.unwrap_err();
        assert_eq!(err.into_status_and_body().1.code, ApiErrorCode::KiwoomUnavailable);
        assert_eq!(pages.calls(), 1);

        let ok = news_list(&pages, &cache, &clock, query).await.unwrap();
        assert_eq!(ok.items.len(), 1);
        assert_eq!(pages.calls(), 2);

        pages.fail_next.store(true, Ordering::SeqCst);
        let article_query = parse_article_query(&map(&[
            ("date", "2026-11-09"),
            ("seq", "0001"),
            ("pressCode", "24"),
            ("categoryCode", "02"),
        ]))
        .unwrap();
        assert!(news_article(&pages, &cache, &clock, article_query.clone()).await.is_err());
        assert_eq!(pages.calls(), 3);
        assert!(news_article(&pages, &cache, &clock, article_query).await.is_ok());
        assert_eq!(pages.calls(), 4);
    }

    #[test]
    fn bounded_cache_prunes_expired_entries_and_evicts_oldest_at_cap() {
        let cache = NewsCache::default();
        let start = time_at(2026, 11, 9, 10, 0, 0);
        let empty_page = Arc::new(NewsPage { items: Vec::new(), next_cursor: None });

        for idx in 0..MAX_CACHED_LISTS {
            let key = NewsListQuery {
                date: KstDate::new(2026, 11, 9).unwrap(),
                symbol: None,
                cursor: Some(format!("c{idx}")),
            };
            cache.lists.store(key, start.plus_secs((idx % 10) as i64), empty_page.clone(), list_is_fresh);
        }
        assert_eq!(cache.lists.entries.lock().unwrap().len(), MAX_CACHED_LISTS);

        let extra = NewsListQuery {
            date: KstDate::new(2026, 11, 9).unwrap(),
            symbol: None,
            cursor: Some("extra".into()),
        };
        cache.lists.store(extra.clone(), start.plus_secs(11), empty_page.clone(), list_is_fresh);
        assert_eq!(cache.lists.entries.lock().unwrap().len(), MAX_CACHED_LISTS);
        assert!(cache.lists.entries.lock().unwrap().contains_key(&extra));

        let later = NewsListQuery {
            date: KstDate::new(2026, 11, 9).unwrap(),
            symbol: None,
            cursor: Some("after-ttl".into()),
        };
        cache.lists.store(later.clone(), start.plus_secs(11 + TODAY_LIST_TTL_SECS), empty_page, list_is_fresh);
        let keys: Vec<_> = cache.lists.entries.lock().unwrap().keys().cloned().collect();
        assert_eq!(keys, vec![later]);

        let empty_article = Arc::new(NewsArticle {
            id: "id".into(),
            press_name: None,
            title: None,
            body_html: String::new(),
        });
        for idx in 0..MAX_CACHED_ARTICLES + 5 {
            let key = NewsArticleQuery {
                date: KstDate::new(2026, 11, 9).unwrap(),
                seq: format!("{idx}"),
                press_code: "24".into(),
                category_code: "02".into(),
            };
            cache.articles.store(key, start.plus_secs(idx as i64), empty_article.clone(), article_is_fresh);
        }
        let articles = cache.articles.entries.lock().unwrap();
        assert_eq!(articles.len(), MAX_CACHED_ARTICLES);
        for dropped in 0..5 {
            let key = NewsArticleQuery {
                date: KstDate::new(2026, 11, 9).unwrap(),
                seq: format!("{dropped}"),
                press_code: "24".into(),
                category_code: "02".into(),
            };
            assert!(!articles.contains_key(&key), "oldest entry {dropped} should be evicted");
        }
    }
}
