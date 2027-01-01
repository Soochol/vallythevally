use std::collections::{HashMap, HashSet, VecDeque};

use broker_io::kiwoom::api::{NewsArticleRequest, NewsListRequest};
use broker_io::kiwoom::market_source::KiwoomPages;
use broker_io::kiwoom::rest::{MergeScope, Priority};
use broker_io::kiwoom::wire::{news_article_from_response, news_items_from_response};
use broker_io::market_source::SourceError;
use browser_contract::{ApiErrorCode, ApiErrorReason, NewsItem};
use domain::{KstDate, KstTime, TimeOfDay};

use super::config::MoveReasonConfig;
use super::model::{CommonStockQuote, NewsTickStats, meets_abs_threshold};
use super::rules::{ExtractedNews, StockNameIndex, extract_news_from_item, is_surge_summary, needs_article_body};

const MAX_BODY_ATTEMPTS: u8 = 2;

#[derive(Debug, Clone)]
pub struct NewsBudget {
    minute_key: i64,
    max_calls: u32,
    stats: NewsTickStats,
}

impl NewsBudget {
    pub fn new(at: i64, max_calls: u32) -> Self {
        Self {
            minute_key: at.div_euclid(60),
            max_calls,
            stats: NewsTickStats::default(),
        }
    }

    pub fn sync_minute(&mut self, at: i64, max_calls: u32) {
        let key = at.div_euclid(60);
        self.max_calls = max_calls;
        if key != self.minute_key {
            self.minute_key = key;
            self.stats = NewsTickStats::default();
        }
    }

    pub fn total_calls(&self) -> u32 {
        self.stats.list_calls + self.stats.article_calls
    }

    pub fn remaining(&self) -> u32 {
        self.max_calls.saturating_sub(self.total_calls())
    }

    pub fn can_call(&self) -> bool {
        self.remaining() > 0 && self.stats.rate_limited == 0
    }

    pub fn record_list_call(&mut self) {
        self.stats.list_calls += 1;
    }

    pub fn record_article_call(&mut self) {
        self.stats.article_calls += 1;
    }

    pub fn record_failure(&mut self, rate_limited: bool) {
        self.stats.failures += 1;
        if rate_limited {
            self.stats.rate_limited += 1;
        }
    }

    pub fn stats(&self) -> NewsTickStats {
        self.stats
    }
}

#[derive(Debug, Default)]
pub struct NewsFetchOutput {
    pub hits: Vec<ExtractedNews>,
    pub stats: NewsTickStats,
}

pub struct NewsPollContext<'a> {
    pub date: KstDate,
    pub now: KstTime,
    pub fresh_since: KstTime,
    pub quotes: &'a HashMap<String, CommonStockQuote>,
    pub explained_news_codes: &'a HashSet<String>,
    pub stock_index: &'a StockNameIndex,
    pub config: &'a MoveReasonConfig,
}

#[derive(Debug)]
pub struct NewsFetcher {
    day: Option<KstDate>,
    seen_article_ids: HashSet<String>,
    fetched_body_ids: HashSet<String>,
    queued_body_ids: HashSet<String>,
    body_attempts: HashMap<String, u8>,
    pending_body: VecDeque<NewsItem>,
    stock_last_fetched_at: HashMap<String, i64>,
    budget: NewsBudget,
}

impl Default for NewsFetcher {
    fn default() -> Self {
        Self {
            day: None,
            seen_article_ids: HashSet::new(),
            fetched_body_ids: HashSet::new(),
            queued_body_ids: HashSet::new(),
            body_attempts: HashMap::new(),
            pending_body: VecDeque::new(),
            stock_last_fetched_at: HashMap::new(),
            budget: NewsBudget::new(0, 10),
        }
    }
}

impl NewsFetcher {
    pub fn reset_for_day(&mut self, date: KstDate) {
        self.day = Some(date);
        self.seen_article_ids.clear();
        self.fetched_body_ids.clear();
        self.queued_body_ids.clear();
        self.body_attempts.clear();
        self.pending_body.clear();
        self.stock_last_fetched_at.clear();
    }

    pub async fn poll_minute<P: KiwoomPages>(&mut self, pages: &P, ctx: NewsPollContext<'_>) -> NewsFetchOutput {
        if self.day != Some(ctx.date) {
            self.reset_for_day(ctx.date);
        }
        self.budget.sync_minute(ctx.now.unix(), ctx.config.max_news_calls_per_minute);
        let before = self.budget.stats();

        let mut output = NewsFetchOutput::default();
        if !pages.accepts_requests() || !self.budget.can_call() {
            return output;
        }

        let today = ctx.date.yyyymmdd();
        let mut newly_explained: HashSet<String> = HashSet::new();

        if let Some(market_items) = self.fetch_list(pages, &today, "").await {
            self.process_items(pages, fresh_items(market_items, &ctx), ctx.stock_index, &mut newly_explained, &mut output)
                .await;
        } else {
            output.stats = stats_delta(self.budget.stats(), before);
            return output;
        }

        if self.budget.can_call() {
            let candidates = prioritized_unexplained_movers(
                ctx.quotes,
                ctx.explained_news_codes,
                &newly_explained,
                &self.stock_last_fetched_at,
                ctx.now.unix(),
                ctx.config,
            );

            for code in candidates {
                if !self.budget.can_call() {
                    break;
                }
                self.stock_last_fetched_at.insert(code.clone(), ctx.now.unix());
                let Some(items) = self.fetch_list(pages, &today, &code).await else {
                    if self.budget.stats().rate_limited > 0 {
                        break;
                    }
                    continue;
                };
                self.process_items(pages, fresh_items(items, &ctx), ctx.stock_index, &mut newly_explained, &mut output)
                    .await;
            }
        }

        output.stats = stats_delta(self.budget.stats(), before);
        output
    }

    fn record_http_error(&mut self, kind: &str, target: &str, error: SourceError) {
        let rate_limited = is_rate_limited(&error);
        self.budget.record_failure(rate_limited);
        tracing::warn!(kind, target, rate_limited, error = %error, "뉴스 조회에 실패했습니다");
    }

    async fn fetch_list<P: KiwoomPages>(&mut self, pages: &P, today: &str, stock_code: &str) -> Option<Vec<NewsItem>> {
        if !self.budget.can_call() {
            return None;
        }
        self.budget.record_list_call();
        let req = NewsListRequest::new(today, stock_code);
        match pages
            .page(&req, None, Priority::Background, MergeScope::default())
            .await
        {
            Ok(paged) => Some(news_items_from_response(paged.body)),
            Err(error) => {
                self.record_http_error("list", stock_code, error.into());
                None
            }
        }
    }

    async fn fetch_article_body<P: KiwoomPages>(&mut self, pages: &P, item: &NewsItem) -> Option<String> {
        if !self.budget.can_call() || self.fetched_body_ids.contains(&item.id) {
            return None;
        }
        self.budget.record_article_call();
        let req = NewsArticleRequest::new(item.date.0.yyyymmdd(), &item.seq, &item.press_code, &item.category_code);
        match pages
            .page(&req, None, Priority::Background, MergeScope::default())
            .await
        {
            Ok(paged) => {
                self.fetched_body_ids.insert(item.id.clone());
                Some(news_article_from_response(item.id.clone(), paged.body).body_html)
            }
            Err(error) => {
                self.record_http_error("article", &item.id, error.into());
                None
            }
        }
    }

    async fn process_items<P: KiwoomPages>(
        &mut self,
        pages: &P,
        items: Vec<NewsItem>,
        stock_index: &StockNameIndex,
        newly_explained: &mut HashSet<String>,
        output: &mut NewsFetchOutput,
    ) {
        for item in items {
            if !self.seen_article_ids.insert(item.id.clone()) {
                continue;
            }
            if needs_article_body(&item, stock_index) {
                if !self.fetched_body_ids.contains(&item.id) && self.queued_body_ids.insert(item.id.clone()) {
                    self.pending_body.push_back(item);
                }
            } else {
                record_hits(extract_news_from_item(&item, None, stock_index), newly_explained, &mut output.hits);
            }
        }
        self.drain_pending_bodies(pages, stock_index, newly_explained, output)
            .await;
    }

    async fn drain_pending_bodies<P: KiwoomPages>(
        &mut self,
        pages: &P,
        stock_index: &StockNameIndex,
        newly_explained: &mut HashSet<String>,
        output: &mut NewsFetchOutput,
    ) {
        let mut attempts_remaining = self.pending_body.len();
        while attempts_remaining > 0 && self.budget.can_call() {
            attempts_remaining -= 1;
            let Some(item) = self.pending_body.pop_front() else { break };
            if self.fetched_body_ids.contains(&item.id) {
                self.queued_body_ids.remove(&item.id);
                continue;
            }
            match self.fetch_article_body(pages, &item).await {
                Some(body_html) => {
                    self.queued_body_ids.remove(&item.id);
                    record_hits(extract_news_from_item(&item, Some(&body_html), stock_index), newly_explained, &mut output.hits);
                }
                None => {
                    let count = self.body_attempts.entry(item.id.clone()).or_insert(0);
                    *count += 1;
                    if *count < MAX_BODY_ATTEMPTS {
                        self.pending_body.push_back(item);
                    } else {
                        self.queued_body_ids.remove(&item.id);
                    }
                }
            }
        }
    }
}

fn fresh_items(items: Vec<NewsItem>, ctx: &NewsPollContext<'_>) -> Vec<NewsItem> {
    items.into_iter().filter(|item| is_fresh(item, ctx.date, ctx.fresh_since)).collect()
}

fn is_fresh(item: &NewsItem, today: KstDate, fresh_since: KstTime) -> bool {
    if is_surge_summary(&item.press_name, &item.title) {
        return item.date.0 == today;
    }
    match time_of_day(&item.time) {
        Some(time) => KstTime::from_kst_civil(item.date.0, time) >= fresh_since,
        None => item.date.0 == today,
    }
}

fn time_of_day(text: &str) -> Option<TimeOfDay> {
    let mut parts = text.splitn(3, ':').map(|part| part.parse::<u32>().ok());
    TimeOfDay::hms(parts.next()??, parts.next()??, parts.next()??)
}

fn stats_delta(after: NewsTickStats, before: NewsTickStats) -> NewsTickStats {
    NewsTickStats {
        list_calls: after.list_calls.saturating_sub(before.list_calls),
        article_calls: after.article_calls.saturating_sub(before.article_calls),
        failures: after.failures.saturating_sub(before.failures),
        rate_limited: after.rate_limited.saturating_sub(before.rate_limited),
    }
}

fn record_hits(hits: Vec<ExtractedNews>, newly_explained: &mut HashSet<String>, target: &mut Vec<ExtractedNews>) {
    for hit in hits {
        newly_explained.insert(hit.code.clone());
        target.push(hit);
    }
}

fn prioritized_unexplained_movers(
    quotes: &HashMap<String, CommonStockQuote>,
    explained_news_codes: &HashSet<String>,
    newly_explained: &HashSet<String>,
    stock_last_fetched_at: &HashMap<String, i64>,
    now_unix: i64,
    config: &MoveReasonConfig,
) -> Vec<String> {
    let mut movers: Vec<&CommonStockQuote> = quotes
        .values()
        .filter(|q| {
            meets_abs_threshold(q.change_pct, config.min_news_change_pct)
                && !explained_news_codes.contains(&q.code)
                && !newly_explained.contains(&q.code)
                && stock_last_fetched_at
                    .get(&q.code)
                    .is_none_or(|&last| now_unix - last >= config.stock_news_cooldown_secs)
        })
        .collect();

    movers.sort_by(|a, b| {
        let a_major = meets_abs_threshold(a.change_pct, config.report_min_change_pct);
        let b_major = meets_abs_threshold(b.change_pct, config.report_min_change_pct);
        b_major
            .cmp(&a_major)
            .then_with(|| b.traded_million_won.cmp(&a.traded_million_won))
            .then_with(|| b.change_pct.abs().total_cmp(&a.change_pct.abs()))
            .then_with(|| a.code.cmp(&b.code))
    });

    movers.into_iter().map(|q| q.code.clone()).collect()
}

fn is_rate_limited(error: &SourceError) -> bool {
    match error {
        SourceError::Failed(failure) => {
            failure.code == ApiErrorCode::RateLimited
                || failure.reason == ApiErrorReason::RateLimited
                || failure.retry_at.is_some()
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn budget_caps_combined_calls_per_minute_and_resets_next_minute() {
        let mut budget = NewsBudget::new(600, 10);
        for _ in 0..4 {
            assert!(budget.can_call());
            budget.record_list_call();
        }
        for _ in 0..6 {
            assert!(budget.can_call());
            budget.record_article_call();
        }
        assert_eq!(budget.total_calls(), 10);
        assert_eq!(budget.remaining(), 0);
        assert!(!budget.can_call());

        budget.sync_minute(659, 10);
        assert!(!budget.can_call());

        budget.sync_minute(660, 10);
        assert!(budget.can_call());
        assert_eq!(budget.remaining(), 10);
    }
}
