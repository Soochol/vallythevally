use std::collections::HashSet;
use std::fmt;
use std::sync::Arc;

use domain::{IndexCode, KstDate, Price, StockCode};
use futures::{StreamExt, TryFutureExt, TryStreamExt, stream};

use super::Screener;
use super::feed::{CalendarUse, DailyCursor, DailyPage, MAX_HISTORY_PAGES, ScreenerFeed, calendar_last_before, calendar_target};
use super::store::{DayBar, Listed, RefetchRequest, RefetchResolution, RefetchTarget, Store, StoreError, Tail, Write, base_moved_centi};
use crate::api::UpdatePhase;
use crate::bars::BarError;
use crate::clock::Clock;
use crate::kiwoom::api::StockQuotes;

const IN_FLIGHT: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateKind {
    Normal,
    Full,
    RefetchOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Catchup {
    FirstPage { stored_through: Option<KstDate> },
    WholeHistory,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Skip {
    NoDailyBars,
    PastPageLimit,
}

impl fmt::Display for Skip {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Skip::NoDailyBars => f.write_str("키움이 일봉을 주지 않았습니다"),
            Skip::PastPageLimit => write!(f, "일봉이 {MAX_HISTORY_PAGES}페이지를 넘습니다"),
        }
    }
}

fn base_moved(base: Price, stored_close: Price) -> bool {
    base_moved_centi(base.centi(), stored_close.centi())
}

fn unconfirmed(code: StockCode, target: KstDate, reason: &str) {
    tracing::warn!(code = code.as_str(), %target, reason, "확인 안 된 종목이라 최근 채우기에서 건너뜁니다. 다음 업데이트에서 다시 확인합니다");
}

fn stopped_on(code: StockCode, e: &BarError) {
    tracing::error!(code = code.as_str(), reason = %e, "이 종목의 일봉을 받다가 업데이트를 멈춥니다");
}

async fn with_store<T: Send + 'static>(store: &Arc<Store>, f: impl FnOnce(&Store) -> Result<T, StoreError> + Send + 'static) -> Result<T, StoreError> {
    let store = store.clone();
    tokio::task::spawn_blocking(move || f(&store)).await.map_err(|e| StoreError(format!("저장소 작업이 끝나지 못했습니다: {e}")))?
}

pub async fn refill_listing_from_feed(store: &Arc<Store>, feed: &dyn ScreenerFeed) -> Result<Listed, BarError> {
    if !with_store(store, Store::listing_lost).await? {
        return Ok(Listed::Present);
    }
    let listing = feed.listing().await?;
    Ok(with_store(store, move |s| s.fill_lost_listing(&listing)).await?)
}

pub struct UpdateRunner<'a> {
    store: &'a Arc<Store>,
    clock: &'a Clock,
    feed: &'a dyn ScreenerFeed,
    report: &'a (dyn Fn(UpdatePhase, usize, usize) + Send + Sync),
}

impl<'a> UpdateRunner<'a> {
    pub fn new(
        store: &'a Arc<Store>,
        clock: &'a Clock,
        feed: &'a dyn ScreenerFeed,
        report: &'a (dyn Fn(UpdatePhase, usize, usize) + Send + Sync),
    ) -> Self {
        Self { store, clock, feed, report }
    }

    async fn with_store<T: Send + 'static>(&self, f: impl FnOnce(&Store) -> Result<T, StoreError> + Send + 'static) -> Result<T, StoreError> {
        with_store(self.store, f).await
    }

    fn report(&self, phase: UpdatePhase, done: usize, total: usize) {
        (self.report)(phase, done, total);
    }

    pub async fn run(&self, kind: UpdateKind) -> Result<(), BarError> {
        let full = kind == UpdateKind::Full;
        tracing::info!(?kind, "스크리너 업데이트를 시작합니다");
        if kind == UpdateKind::RefetchOnly {
            let summary = self.with_store(Store::summary).await?;
            let days = self.feed.calendar(CalendarUse::Status).await?;
            let target = calendar_target(&days, self.clock.now()).ok_or_else(|| BarError::Internal("코스피 일봉에 관측일이 없어 목표 관측일을 정할 수 없습니다".into()))?;
            let bar_ceiling = summary.last_day.map_or(target, |last| last.min(target));
            let empty = HashSet::new();
            let _ = self.refetch(bar_ceiling, &empty, false, true).await?;
            return Ok(());
        }
        self.report(UpdatePhase::Symbols, 0, 1);
        let listing = self.feed.listing().await?;
        if listing.is_empty() {
            tracing::warn!("서버가 받아 둔 종목 목록이 비어 있어, 스크리너 종목 목록을 바꾸지 않고 업데이트를 멈춥니다");
            return Err(BarError::ListNotReady);
        }
        tracing::info!(count = listing.len(), "서버가 받아 둔 종목 목록으로 스크리너 종목 목록을 바꿉니다");
        self.with_store(move |s| s.replace_listing(&listing)).await?;
        self.report(UpdatePhase::Symbols, 1, 1);
        if full {
            self.with_store(Store::mark_refetch).await?;
        }
        let days = self.feed.calendar(CalendarUse::Update).await?;
        let target = calendar_target(&days, self.clock.now()).ok_or_else(|| BarError::Internal("코스피 일봉에 관측일이 없어 목표 관측일을 정할 수 없습니다".into()))?;
        self.store_calendar(&days, target).await?;
        let mut unavailable = self.recent(target, calendar_last_before(&days, target)).await?;
        let handled = self.refetch(target, &unavailable, true, false).await?;
        unavailable.extend(handled);
        let backfilled = self.backfill(target, &unavailable).await;
        self.store_indexes(target).await;
        backfilled
    }

    async fn store_calendar(&self, recent_days: &[KstDate], target: KstDate) -> Result<(), BarError> {
        let stored_through = self.with_store(Store::calendar_last_day).await?;
        if stored_through.is_some_and(|last| last >= target) {
            return Ok(());
        }
        let recent_reaches_stored = stored_through.is_some_and(|last| recent_days.first().is_some_and(|first| *first <= last));
        let mut days = if recent_reaches_stored {
            recent_days.to_vec()
        } else {
            let mut closes = self.feed.index_closes_back_to(IndexCode::KOSPI, stored_through).await?;
            closes.retain(|(day, _)| *day <= target);
            let days = closes.iter().map(|(day, _)| *day).collect();
            let name = IndexCode::KOSPI.as_str().to_string();
            self.with_store(move |s| s.write_index_days(&name, &closes)).await?;
            days
        };
        days.retain(|d| *d <= target && stored_through.is_none_or(|last| *d > last));
        tracing::info!(count = days.len(), "코스피 일봉 날짜를 관측일 달력에 덧붙입니다");
        Ok(self.with_store(move |s| s.extend_calendar(&days)).await?)
    }

    async fn store_indexes(&self, target: KstDate) {
        for code in [IndexCode::KOSPI, IndexCode::KOSDAQ] {
            if let Err(error) = self.store_index(code, target).await {
                tracing::warn!(index = code.as_str(), %error, "지수 일봉을 저장하지 못했습니다. 백테스트의 kospi·kosdaq 계열은 다음 업데이트까지 그만큼 비어 있습니다");
            }
        }
    }

    async fn store_index(&self, code: IndexCode, target: KstDate) -> Result<(), BarError> {
        let name = code.as_str().to_string();
        let stored = self.with_store({
            let name = name.clone();
            move |s| s.index_last_day(&name)
        }).await?;
        if stored.is_some_and(|last| last >= target) {
            return Ok(());
        }
        let mut closes = self.feed.index_closes_back_to(code, stored).await?;
        closes.retain(|(day, _)| *day <= target && stored.is_none_or(|last| *day > last));
        closes.sort_by_key(|(day, _)| *day);
        closes.dedup_by_key(|(day, _)| *day);
        tracing::info!(index = %name, count = closes.len(), "지수 일봉 종가를 저장합니다");
        Ok(self.with_store(move |s| s.write_index_days(&name, &closes)).await?)
    }

    async fn recent(&self, target: KstDate, day_before_target: Option<KstDate>) -> Result<HashSet<StockCode>, BarError> {
        let tails = self.with_store(Store::tails).await?;
        let unfilled: Vec<Tail> = tails.into_iter().filter(|t| t.listed_on.is_none_or(|listed| listed <= target) && t.last.is_none_or(|(day, _)| day < target)).collect();
        let total = unfilled.len();
        let (mut done, mut skipped) = (0, 0);
        let mut catchups = Vec::new();
        let mut unavailable = HashSet::new();
        self.report(UpdatePhase::Recent, done, total);
        for chunk in unfilled.chunks(StockQuotes::MAX) {
            let codes: Vec<StockCode> = chunk.iter().map(|t| t.code).collect();
            let quotes = self.feed.day_quotes(&codes, target).await?;
            let waiting = catchups.len();
            let mut writes = Vec::new();
            for &Tail { code, last, .. } in chunk {
                let Some(q) = quotes.get(&code) else {
                    unconfirmed(code, target, "ka10095에 행이 없습니다");
                    skipped += 1;
                    continue;
                };
                if q.day < target {
                    unconfirmed(code, target, &format!("ka10095의 dt가 {}입니다", q.day));
                    skipped += 1;
                    continue;
                }
                match last {
                    Some((day, close)) if q.day == target && Some(day) == day_before_target => {
                        if base_moved(q.base, close) {
                            tracing::info!(code = code.as_str(), base = q.base.centi() / 100, stored_close = close.centi() / 100, "기준가가 저장된 종가와 30% 넘게 달라 전체 이력을 다시 받습니다");
                            let req = RefetchRequest { code, observed_day: Some(q.day), base_centi: Some(q.base.centi()) };
                            self.with_store(move |s| s.require_refetch(&[req], None)).await?;
                            catchups.push((code, Catchup::WholeHistory));
                        } else {
                            writes.push(Write::Extend { code, bars: vec![DayBar { day: q.day, ohlcv: q.ohlcv, traded: q.traded }], reached_origin: false });
                        }
                    }
                    last => catchups.push((code, Catchup::FirstPage { stored_through: last.map(|(day, _)| day) })),
                }
            }
            done += chunk.len() - (catchups.len() - waiting);
            self.with_store(move |s| s.write(&writes)).await?;
            self.report(UpdatePhase::Recent, done, total);
        }
        let mut written = stream::iter(catchups).map(|(code, how)| self.catch_up(code, how, target).inspect_err(move |e| stopped_on(code, e)).map_ok(move |write| (code, write))).buffered(IN_FLIGHT);
        while let Some((code, write)) = written.try_next().await? {
            match write {
                Err(skip) => {
                    unavailable.insert(code);
                    self.with_store(move |s| s.finish_refetch_attempt(code)).await?;
                    unconfirmed(code, target, &skip.to_string());
                    skipped += 1;
                }
                Ok(write) => {
                    let short = match write.last_day() {
                        Some(last) if last >= target => None,
                        Some(last) => Some(format!("키움 일봉이 {last}에서 끝납니다")),
                        None => Some("키움 일봉에 저장된 봉 뒤의 새 봉이 없습니다".to_owned()),
                    };
                    if let Some(reason) = short {
                        unconfirmed(code, target, &reason);
                        skipped += 1;
                    }
                    self.with_store(move |s| s.write(&[write])).await?;
                }
            }
            done += 1;
            self.report(UpdatePhase::Recent, done, total);
        }
        self.with_store(move |s| s.set_last_day(target)).await?;
        tracing::info!(%target, filled = total - skipped, unconfirmed = skipped, "최근 채우기를 마쳤습니다");
        Ok(unavailable)
    }

    async fn refetch(
        &self,
        target: KstDate,
        unavailable: &HashSet<StockCode>,
        include_mismatches: bool,
        report_if_empty: bool,
    ) -> Result<HashSet<StockCode>, BarError> {
        let mut queue = self.with_store(move |s| s.refetch_queue(include_mismatches)).await?;
        queue.retain(|item| !unavailable.contains(&item.code));
        let total = queue.len();
        if total == 0 && !report_if_empty {
            return Ok(HashSet::new());
        }
        self.report(UpdatePhase::Refetch, 0, total);
        let mut handled = HashSet::new();
        let mut fetched = stream::iter(queue)
            .map(|item| {
                let code = item.code;
                self.whole_history(code, target)
                    .inspect_err(move |e| stopped_on(code, e))
                    .map_ok(move |bars| (item, bars))
            })
            .buffered(IN_FLIGHT);
        let mut done = 0;
        while let Some((RefetchTarget { code, observed_day, base_centi }, outcome)) = fetched.try_next().await? {
            match outcome {
                Ok(bars) => {
                    let checked_at = self.clock.now().unix();
                    let resolution = self
                        .with_store(move |s| s.resolve_refetch_replace(code, &bars, observed_day, base_centi, checked_at))
                        .await?;
                    if resolution == RefetchResolution::PersistentMismatch {
                        tracing::warn!(code = code.as_str(), observed_day = ?observed_day, base_centi = ?base_centi, "수정 이력을 다시 받았지만 기준가와 여전히 30% 넘게 달라 당일 판정에서 격리합니다");
                        handled.insert(code);
                    }
                }
                Err(skip) => {
                    handled.insert(code);
                    self.with_store(move |s| s.finish_refetch_attempt(code)).await?;
                    tracing::warn!(code = code.as_str(), reason = %skip, "수정 이력 다시 받기에서 이 종목을 건너뜁니다. 다음 업데이트에서 다시 확인합니다");
                }
            }
            done += 1;
            self.report(UpdatePhase::Refetch, done, total);
        }
        Ok(handled)
    }

    async fn backfill(&self, target: KstDate, unavailable: &HashSet<StockCode>) -> Result<(), BarError> {
        let mut queue = self.with_store(move |s| s.backfill_queue(target)).await?;
        queue.retain(|code| !unavailable.contains(code));
        let total = queue.len();
        self.report(UpdatePhase::Backfill, 0, total);
        let mut written = stream::iter(queue).map(|code| self.catch_up(code, Catchup::WholeHistory, target).inspect_err(move |e| stopped_on(code, e)).map_ok(move |write| (code, write))).buffered(IN_FLIGHT);
        let mut done = 0;
        while let Some((code, write)) = written.try_next().await? {
            match write {
                Ok(write) => self.with_store(move |s| s.write(&[write])).await?,
                Err(skip) => {
                    self.with_store(move |s| s.finish_refetch_attempt(code)).await?;
                    tracing::warn!(code = code.as_str(), reason = %skip, "과거 이어 받기에서 이 종목을 건너뜁니다. 다음 업데이트에서 다시 받습니다");
                }
            }
            done += 1;
            self.report(UpdatePhase::Backfill, done, total);
        }
        Ok(self.with_store(Store::end_full_refetch).await?)
    }

    async fn catch_up(&self, code: StockCode, how: Catchup, target: KstDate) -> Result<Result<Write, Skip>, BarError> {
        let Catchup::FirstPage { stored_through } = how else {
            return Ok(self.whole_history(code, target).await?.map(|bars| Write::Replace { code, bars }));
        };
        let base = self.clock.now().kst_date();
        let Some(page) = self.daily_page(code, base, None, target).await?.filter(|p| !p.bars.is_empty()) else {
            return Ok(Err(Skip::NoDailyBars));
        };
        let reached_origin = page.next.is_none();
        let Some(stored_through) = stored_through else {
            return Ok(Ok(Write::Extend { code, bars: page.bars, reached_origin }));
        };
        let reaches_stored = page.bars.first().is_some_and(|b| b.day <= stored_through);
        let (overlap, fresh): (Vec<DayBar>, Vec<DayBar>) = page.bars.into_iter().partition(|b| b.day <= stored_through);
        let matches_stored = reaches_stored && {
            let from = overlap[0].day;
            self.with_store(move |s| s.bars_from(code, from)).await? == overlap
        };
        if matches_stored {
            return Ok(Ok(Write::Extend { code, bars: fresh, reached_origin }));
        }
        tracing::info!(code = code.as_str(), reaches_stored, "최근 일봉이 저장된 봉과 달라 전체 이력을 다시 받습니다");
        let observed_day = self.clock.now().kst_date().max(target);
        let req = RefetchRequest { code, observed_day: Some(observed_day), base_centi: None };
        self.with_store(move |s| s.require_refetch(&[req], None)).await?;
        Ok(self.whole_history(code, target).await?.map(|bars| Write::Replace { code, bars }))
    }

    async fn whole_history(&self, code: StockCode, target: KstDate) -> Result<Result<Vec<DayBar>, Skip>, BarError> {
        let base = self.clock.now().kst_date();
        let mut pages = Vec::new();
        let mut cursor = None;
        for _ in 0..MAX_HISTORY_PAGES {
            let Some(page) = self.daily_page(code, base, cursor.as_ref(), target).await? else {
                return Ok(Err(Skip::NoDailyBars));
            };
            pages.push(page.bars);
            cursor = page.next;
            if cursor.is_none() {
                let mut bars: Vec<DayBar> = pages.into_iter().rev().flatten().collect();
                bars.dedup_by_key(|b| b.day);
                return Ok(Some(bars).filter(|bars| !bars.is_empty()).ok_or(Skip::NoDailyBars));
            }
        }
        Ok(Err(Skip::PastPageLimit))
    }

    async fn daily_page(&self, code: StockCode, base: KstDate, cursor: Option<&DailyCursor>, target: KstDate) -> Result<Option<DailyPage>, BarError> {
        let Some(mut page) = self.feed.daily_page(code, base, cursor).await? else {
            return Ok(None);
        };
        page.bars.retain(|b| b.day <= target);
        Ok(Some(page))
    }
}

impl Screener {
    pub async fn fill_lost_listing(self: &Arc<Self>) {
        if self.is_copy_mode() || !self.is_configured() {
            return;
        }
        let outcome = self.refill_listing().await;
        self.update_changed();
        self.warm_memory();
        match outcome {
            Ok(Listed::Present) => {}
            Ok(Listed::Filled) => tracing::info!("스크리너 저장소에 일봉은 있는데 종목 목록이 비어 있어, 서버가 받은 종목 목록으로 채웠습니다"),
            Ok(Listed::Lost) => tracing::warn!("서버가 받은 종목 목록이 비어 스크리너 종목 목록을 채우지 못했습니다. 비지 않은 목록을 받을 때까지 실행을 막습니다"),
            Err(e) => tracing::warn!(error = %e, "스크리너 종목 목록을 채우지 못했습니다. 실행이나 업데이트 때 다시 채웁니다"),
        }
    }

    pub(super) async fn update(&self, id: u64, kind: UpdateKind) -> Result<(), BarError> {
        let feed = self.kiwoom_feed();
        let report = |phase, done, total| self.report(id, phase, done, total);
        UpdateRunner::new(&self.store, &self.clock, &feed, &report).run(kind).await
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::num::NonZeroU64;
    use std::sync::{Arc, Mutex};

    use domain::{IndexCode, KstDate, KstTime, Ohlcv, Price, StockCode, TimeOfDay, Volume};
    use futures::future::BoxFuture;

    use super::{UpdateKind, UpdateRunner};
    use crate::api::{Market, UpdatePhase};
    use crate::bars::BarError;
    use crate::clock::Clock;
    use crate::kiwoom::wire::{KrxDayQuote, MillionWon};
    use crate::market_source::ScreenerListing;
    use crate::screener::feed::{CalendarUse, DailyCursor, DailyPage, ScreenerFeed};
    use crate::screener::store::{DayBar, RefetchRequest, Store, Write};

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn stock(code: &str) -> StockCode {
        StockCode::parse(code).unwrap()
    }

    fn price(won: u64) -> Price {
        Price::from_centi(won * 100).unwrap()
    }

    fn bar(d: KstDate, close: u64) -> DayBar {
        let p = price(close);
        DayBar { day: d, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(1_000)).unwrap(), traded: MillionWon(100) }
    }

    fn listing_row(code: &str, listed_on: KstDate) -> ScreenerListing {
        ScreenerListing {
            code: stock(code),
            name: format!("종목{code}"),
            listed_on: Some(listed_on),
            excludable_as: Vec::new(),
            market: Market::Kospi,
            listed_shares: NonZeroU64::new(1_000_000),
        }
    }

    fn quote(code: &str, d: KstDate, close: u64, base: u64) -> KrxDayQuote {
        let p = price(close);
        KrxDayQuote { code: stock(code), day: d, ohlcv: Ohlcv::try_new(p, p, p, p, Volume(2_000)).unwrap(), traded: MillionWon(200), base: price(base) }
    }

    struct DailyCall {
        code: StockCode,
        cursor: Option<DailyCursor>,
    }

    struct FakeFeed {
        listing: Vec<ScreenerListing>,
        calendar_days: Vec<KstDate>,
        index_closes: HashMap<IndexCode, Vec<(KstDate, u64)>>,
        quotes: HashMap<StockCode, KrxDayQuote>,
        pages: HashMap<(StockCode, Option<String>), DailyPage>,
        daily_calls: Mutex<Vec<DailyCall>>,
        index_calls: Mutex<Vec<(IndexCode, Option<KstDate>)>>,
    }

    impl ScreenerFeed for FakeFeed {
        fn listing(&self) -> BoxFuture<'_, Result<Vec<ScreenerListing>, BarError>> {
            let listing = self.listing.clone();
            Box::pin(async move { Ok(listing) })
        }

        fn calendar(&self, _using: CalendarUse) -> BoxFuture<'_, Result<Vec<KstDate>, BarError>> {
            let days = self.calendar_days.clone();
            Box::pin(async move { Ok(days) })
        }

        fn index_closes_back_to(&self, code: IndexCode, stored_through: Option<KstDate>) -> BoxFuture<'_, Result<Vec<(KstDate, u64)>, BarError>> {
            self.index_calls.lock().unwrap().push((code, stored_through));
            let closes = self.index_closes.get(&code).cloned().unwrap_or_default();
            Box::pin(async move { Ok(closes) })
        }

        fn day_quotes<'a>(&'a self, codes: &'a [StockCode], _target: KstDate) -> BoxFuture<'a, Result<HashMap<StockCode, KrxDayQuote>, BarError>> {
            let map = codes.iter().filter_map(|c| self.quotes.get(c).map(|q| (*c, *q))).collect();
            Box::pin(async move { Ok(map) })
        }

        fn daily_page<'a>(&'a self, code: StockCode, _base: KstDate, cursor: Option<&'a DailyCursor>) -> BoxFuture<'a, Result<Option<DailyPage>, BarError>> {
            self.daily_calls.lock().unwrap().push(DailyCall { code, cursor: cursor.cloned() });
            let page = self.pages.get(&(code, cursor.map(|c| c.key.clone()))).cloned();
            Box::pin(async move { Ok(page) })
        }
    }

    #[tokio::test]
    async fn fake_feed_drives_calendar_recent_refetch_and_backfill_identically() {
        let d1 = day(2026, 11, 2);
        let d2 = day(2026, 11, 3);
        let d3 = day(2026, 11, 4);
        let d4 = day(2026, 11, 5);
        let d5 = day(2026, 11, 6);
        let c_extend = stock("005930");
        let c_split = stock("000660");
        let c_backfill = stock("035420");

        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open_with_threads(&tmp.path().join("screener.duckdb"), 1).unwrap());
        let listing = vec![listing_row("005930", d1), listing_row("000660", d1), listing_row("035420", d1)];
        store.replace_listing(&listing).unwrap();
        store.write(&[
            Write::Extend { code: c_extend, bars: vec![bar(d4, 1_000)], reached_origin: true },
            Write::Extend { code: c_split, bars: vec![bar(d4, 1_000)], reached_origin: true },
        ]).unwrap();

        let mut pages = HashMap::new();
        pages.insert((c_split, None), DailyPage { bars: vec![bar(d4, 500), bar(d5, 510)], next: None });
        pages.insert((c_backfill, None), DailyPage {
            bars: vec![bar(d4, 2_000), bar(d5, 2_100)],
            next: Some(DailyCursor::with_lane("p2", "lane-3")),
        });
        pages.insert((c_backfill, Some("p2".into())), DailyPage { bars: vec![bar(d1, 1_700), bar(d2, 1_800), bar(d3, 1_900)], next: None });

        let mut quotes = HashMap::new();
        quotes.insert(c_extend, quote("005930", d5, 1_050, 1_000));
        quotes.insert(c_split, quote("000660", d5, 510, 500));
        quotes.insert(c_backfill, quote("035420", d5, 2_100, 2_000));

        let mut index_closes = HashMap::new();
        index_closes.insert(IndexCode::KOSPI, vec![(d1, 250_000), (d2, 251_000), (d3, 252_000), (d4, 253_000), (d5, 254_000)]);
        index_closes.insert(IndexCode::KOSDAQ, vec![(d1, 80_000), (d5, 81_000)]);

        let feed = FakeFeed {
            listing,
            calendar_days: vec![d1, d2, d3, d4, d5],
            index_closes,
            quotes,
            pages,
            daily_calls: Mutex::new(Vec::new()),
            index_calls: Mutex::new(Vec::new()),
        };

        let clock = Clock::frozen(KstTime::from_kst_civil(d5, TimeOfDay::hms(20, 30, 0).unwrap()));
        let phases = Mutex::new(Vec::new());
        let report = |phase: UpdatePhase, done: usize, total: usize| {
            phases.lock().unwrap().push((phase, done, total));
        };

        UpdateRunner::new(&store, &clock, &feed, &report).run(UpdateKind::Normal).await.unwrap();

        assert_eq!(store.summary().unwrap().last_day, Some(d5));
        assert_eq!(store.summary().unwrap().complete, 3);
        assert_eq!(store.calendar_last_day().unwrap(), Some(d5));
        assert_eq!(store.index_last_day("001").unwrap(), Some(d5));
        assert_eq!(store.index_last_day("101").unwrap(), Some(d5));
        let extended_d5 = DayBar { day: d5, ohlcv: Ohlcv::try_new(price(1_050), price(1_050), price(1_050), price(1_050), Volume(2_000)).unwrap(), traded: MillionWon(200) };
        assert_eq!(store.bars_from(c_extend, d4).unwrap(), vec![bar(d4, 1_000), extended_d5]);
        assert_eq!(store.bars_from(c_split, d4).unwrap(), vec![bar(d4, 500), bar(d5, 510)]);
        assert_eq!(store.bars_from(c_backfill, d1).unwrap(), vec![bar(d1, 1_700), bar(d2, 1_800), bar(d3, 1_900), bar(d4, 2_000), bar(d5, 2_100)]);

        let calls = feed.daily_calls.lock().unwrap();
        assert!(!calls.iter().any(|call| call.code == c_extend), "최근 채우기 직접 연장 종목은 daily_page를 부르지 않는다");
        assert!(calls.iter().any(|call| call.code == c_backfill && call.cursor == Some(DailyCursor::with_lane("p2", "lane-3"))), "이어받기 커서의 lane이 유지된다");
        let index_calls = feed.index_calls.lock().unwrap();
        assert_eq!(index_calls.iter().filter(|(code, _)| *code == IndexCode::KOSPI).count(), 1, "코스피 종가는 달력 적재 때 한 번만 받는다");
        assert_eq!(index_calls.iter().filter(|(code, _)| *code == IndexCode::KOSDAQ).count(), 1);
    }

    #[tokio::test]
    async fn fake_feed_refetch_only_replaces_pending_symbol_and_clears_queue() {
        let d4 = day(2026, 11, 5);
        let d5 = day(2026, 11, 6);
        let code = stock("005930");
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open_with_threads(&tmp.path().join("screener.duckdb"), 1).unwrap());
        let listing = vec![listing_row("005930", d4)];
        store.replace_listing(&listing).unwrap();
        store.write(&[Write::Extend { code, bars: vec![bar(d4, 1_000)], reached_origin: true }]).unwrap();
        store.set_last_day(d4).unwrap();
        store.require_refetch(&[RefetchRequest { code, observed_day: Some(d5), base_centi: Some(50_000) }], None).unwrap();

        let mut pages = HashMap::new();
        pages.insert((code, None), DailyPage { bars: vec![bar(d4, 500), bar(d5, 510)], next: None });
        let feed = FakeFeed {
            listing,
            calendar_days: vec![d4, d5],
            index_closes: HashMap::new(),
            quotes: HashMap::new(),
            pages,
            daily_calls: Mutex::new(Vec::new()),
            index_calls: Mutex::new(Vec::new()),
        };

        let clock = Clock::frozen(KstTime::from_kst_civil(d5, TimeOfDay::hms(10, 0, 0).unwrap()));
        let report = |_phase: UpdatePhase, _done: usize, _total: usize| {};
        UpdateRunner::new(&store, &clock, &feed, &report).run(UpdateKind::RefetchOnly).await.unwrap();

        assert_eq!(store.bars_from(code, d4).unwrap(), vec![bar(d4, 500)]);
        assert!(store.refetch_summary().unwrap().pending_codes.is_empty());
    }
}
