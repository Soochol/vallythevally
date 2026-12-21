use std::future::Future;
use std::sync::Arc;

use domain::{Feed, KstDate, Period, SeriesKey, StockCode, Venue};
use futures::future::BoxFuture;

use super::api::{
    DailyChart, IndexDailyChart, IndexMinuteChart, IndexMonthlyChart, IndexWeeklyChart, IndexYearlyChart, KiwoomChartPeriod, MarketRequest, MinuteChart, MonthlyChart, RegularDailyChart,
    RegularMinuteChart, RegularMonthlyChart, RegularWeeklyChart, RegularYearlyChart, StockBasicInfo, StockList, StockOrderBook, StockProgramTrades, StockQuotes, StockTrades, WeeklyChart, YearlyChart,
    kiwoom_chart_period, uses_regular_chart_tr,
};
use super::rest::{Access, ContKey, KiwoomError, KiwoomRest};
use super::wire::{ChartBody, ChartRows, StockBasicInfoResponse, StockQuotesResponse, parse_chart, parse_day_summary, parse_quotes, parse_regular_close};
use browser_contract as api;
use crate::market_source::{
    ChartPage, Cursor, DaySummary, Directory, MAX_LIST_PAGES, MarketFeatures, MarketSource, MergeScope, OrderBookSnapshot, Priority, QuoteRow, RegularClose, SourceError, SourceFailure, StockFundamentals,
    TapePage, directory_of,
};

impl From<&KiwoomError> for SourceFailure {
    fn from(e: &KiwoomError) -> Self {
        let shown = e.shown();
        SourceFailure::new(shown.code, shown.reason, e.to_string()).retrying_at(shown.retry_at).requiring_manual_action_if(shown.manual_action_required).closed_as(e.link_closure())
    }
}

impl From<&KiwoomError> for SourceError {
    fn from(e: &KiwoomError) -> Self {
        SourceError::Failed(e.into())
    }
}

impl From<KiwoomError> for SourceError {
    fn from(e: KiwoomError) -> Self {
        (&e).into()
    }
}

impl From<KiwoomRest> for Arc<dyn MarketSource> {
    fn from(rest: KiwoomRest) -> Self {
        Arc::new(rest)
    }
}

fn cursor_of(key: ContKey) -> Cursor {
    Cursor::new(key.as_str())
}

fn cont_key_of(cursor: Option<Cursor>) -> Option<ContKey> {
    cursor.map(|c| ContKey::new(c.as_str()))
}

pub struct Paged<T> {
    pub body: T,
    pub next: Option<Cursor>,
    pub continues_without_cursor: bool,
}

pub trait KiwoomPages: Send + Sync {
    type Error: Send + Into<SourceError>;

    fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> impl Future<Output = Result<Paged<R::Response>, Self::Error>> + Send + 'a
    where
        R: MarketRequest,
        R::Response: Send;

    fn accepts_requests(&self) -> bool;
}

impl KiwoomPages for KiwoomRest {
    type Error = KiwoomError;

    async fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> Result<Paged<R::Response>, KiwoomError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        let page = self.call(req, cont_key_of(cursor).as_ref(), priority, scope).await?;
        Ok(Paged { body: page.body, next: page.next.map(cursor_of), continues_without_cursor: page.continues_without_key })
    }

    fn accepts_requests(&self) -> bool {
        self.access() == Access::Open
    }
}

impl<P: KiwoomPages> KiwoomPages for Arc<P> {
    type Error = P::Error;

    async fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> Result<Paged<R::Response>, P::Error>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        self.as_ref().page(req, cursor, priority, scope).await
    }

    fn accepts_requests(&self) -> bool {
        self.as_ref().accepts_requests()
    }
}

pub struct ListingPages {
    pub rows: Vec<domain::ListingRow>,
    pub stopped_at_page_limit_with_pages_left: bool,
}

pub async fn fetch_listing_rows<P: KiwoomPages>(pages: &P, priority: Priority) -> Result<ListingPages, P::Error> {
    let mut rows = Vec::new();
    let mut stopped_at_page_limit_with_pages_left = false;
    for req in [StockList::EXCHANGE, StockList::KOSDAQ] {
        let mut cursor = None;
        for _ in 0..MAX_LIST_PAGES {
            let page = pages.page(&req, cursor, priority, MergeScope::default()).await?;
            rows.extend(page.body.list);
            cursor = page.next;
            if cursor.is_none() {
                break;
            }
        }
        stopped_at_page_limit_with_pages_left |= cursor.is_some();
    }
    Ok(ListingPages { rows, stopped_at_page_limit_with_pages_left })
}

/// ka10099를 `mrkt_tp=0`, `10`으로 불러 목록을 만든다.
pub async fn fetch_directory<P: KiwoomPages>(pages: &P, priority: Priority) -> Result<Directory, P::Error> {
    let dir = directory_of(&fetch_listing_rows(pages, priority).await?.rows);
    tracing::info!(count = dir.len(), "종목 목록을 받았습니다");
    Ok(dir)
}

async fn chart<P, R>(pages: &P, req: &R, cursor: Option<Cursor>, period: Period, priority: Priority, scope: MergeScope) -> Result<ChartPage, SourceError>
where
    P: KiwoomPages,
    R: MarketRequest,
    R::Response: ChartBody + Send,
{
    let page = pages.page(req, cursor, priority, scope).await.map_err(Into::into)?;
    match parse_chart(page.body, period) {
        Ok(ChartRows::Rows(bars)) => Ok(ChartPage { bars, next: page.next }),
        Ok(ChartRows::UnknownSymbol) => Err(SourceError::UnknownSymbol),
        Err(e) => {
            tracing::error!(api_id = R::API_ID.as_str(), error = %e, "키움 봉 응답을 읽지 못했습니다");
            Err(SourceError::Malformed(format!("키움 응답을 읽지 못했습니다: {e}")))
        }
    }
}

async fn directory<P: KiwoomPages>(pages: &P, priority: Priority) -> Result<Directory, SourceError>
{
    fetch_directory(pages, priority).await.map_err(Into::into)
}

async fn fundamentals<P: KiwoomPages>(pages: &P, code: StockCode, priority: Priority) -> Result<Option<StockFundamentals>, SourceError>
{
    let page = pages.page(&StockBasicInfo::new(code), None, priority, MergeScope::default()).await.map_err(Into::into)?;
    Ok(match page.body {
        StockBasicInfoResponse::UnknownSymbol => None,
        StockBasicInfoResponse::Found { fundamentals, .. } => Some(*fundamentals),
    })
}

fn quote_rows(body: StockQuotesResponse) -> impl Iterator<Item = QuoteRow> {
    parse_quotes(body).into_iter().map(|q| QuoteRow {
        code: q.code,
        venue: q.venue,
        price_centi: q.price_centi,
        base_centi: q.base_centi,
        open_centi: q.open_centi,
        high_centi: q.high_centi,
        low_centi: q.low_centi,
        volume: q.volume,
        traded_million_won: q.traded.map(|t| t.0),
        at: q.at,
    })
}

async fn quotes<P: KiwoomPages>(pages: &P, rows: Vec<(StockCode, Venue)>, priority: Priority) -> Result<Vec<QuoteRow>, SourceError>
{
    let mut out = Vec::new();
    for chunk in rows.chunks(StockQuotes::MAX) {
        let req = StockQuotes::of_venues(chunk).expect("chunks는 1~MAX개다");
        let page = pages.page(&req, None, priority, MergeScope::default()).await.map_err(Into::into)?;
        out.extend(quote_rows(page.body));
    }
    Ok(out)
}

async fn day_summary<P: KiwoomPages>(pages: &P, code: StockCode, venue: Venue, priority: Priority) -> Result<DaySummary, SourceError>
{
    let req = StockQuotes::of_venues(&[(code, venue)]).expect("종목 하나다");
    let page = pages.page(&req, None, priority, MergeScope::default()).await.map_err(Into::into)?;
    Ok(parse_day_summary(&page.body, code, venue))
}

async fn regular_close<P: KiwoomPages>(pages: &P, code: StockCode, base: KstDate, priority: Priority) -> Result<Option<RegularClose>, SourceError>
{
    let page = pages.page(&RegularDailyChart::new(code, Venue::Krx, base), None, priority, MergeScope::default()).await.map_err(Into::into)?;
    Ok(parse_regular_close(&page.body, base))
}

fn unsupported_direct_period(period: Period) -> SourceError {
    SourceError::Malformed(format!("키움은 {} 봉을 직접 조회하지 않습니다", period.as_wire()))
}

async fn chart_page<P: KiwoomPages>(pages: &P, key: SeriesKey, base: KstDate, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> Result<ChartPage, SourceError>
{
    let p = key.period;
    let Some(chart_period) = kiwoom_chart_period(p) else {
        return Err(unsupported_direct_period(p));
    };
    match key.feed {
        Feed::Stock(c, v) if uses_regular_chart_tr(key.feed, key.session) => match chart_period {
            KiwoomChartPeriod::Day => chart(pages, &RegularDailyChart::new(c, v, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Week => chart(pages, &RegularWeeklyChart::new(c, v, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Month => chart(pages, &RegularMonthlyChart::new(c, v, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Year => chart(pages, &RegularYearlyChart::new(c, v, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Minute(m) => {
                let req = RegularMinuteChart::new(c, v, m, base).ok_or_else(|| unsupported_direct_period(m))?;
                chart(pages, &req, cursor, m, priority, scope).await
            }
        },
        Feed::Stock(c, v) => match chart_period {
            KiwoomChartPeriod::Day => chart(pages, &DailyChart::new(c, v, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Week => chart(pages, &WeeklyChart::new(c, v, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Month => chart(pages, &MonthlyChart::new(c, v, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Year => chart(pages, &YearlyChart::new(c, v, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Minute(m) => {
                let req = MinuteChart::new(c, v, m, base).ok_or_else(|| unsupported_direct_period(m))?;
                chart(pages, &req, cursor, m, priority, scope).await
            }
        },
        Feed::Index(c) => match chart_period {
            KiwoomChartPeriod::Day => chart(pages, &IndexDailyChart::new(c, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Week => chart(pages, &IndexWeeklyChart::new(c, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Month => chart(pages, &IndexMonthlyChart::new(c, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Year => chart(pages, &IndexYearlyChart::new(c, base), cursor, p, priority, scope).await,
            KiwoomChartPeriod::Minute(m) => {
                let req = IndexMinuteChart::new(c, m, base).ok_or_else(|| unsupported_direct_period(m))?;
                chart(pages, &req, cursor, m, priority, scope).await
            }
        },
    }
}

async fn order_book<P: KiwoomPages>(pages: &P, code: StockCode, venue: Venue, priority: Priority) -> Result<OrderBookSnapshot, SourceError>
{
    let book = pages.page(&StockOrderBook::new(code, venue), None, priority, MergeScope::default()).await.map_err(Into::into)?.body;
    Ok(OrderBookSnapshot {
        asks: book.asks,
        bids: book.bids,
        total_ask_quantity: book.total_ask_quantity,
        total_bid_quantity: book.total_bid_quantity,
        after_hours_ask_quantity: book.after_hours_ask_quantity,
        after_hours_bid_quantity: book.after_hours_bid_quantity,
        book_time: book.book_time,
        expected: book.expected,
    })
}

async fn trades_page<P: KiwoomPages>(pages: &P, code: StockCode, venue: Venue, cursor: Option<Cursor>, priority: Priority) -> Result<TapePage<api::TradePrint>, SourceError>
{
    let page = pages.page(&StockTrades::new(code, venue), cursor, priority, MergeScope::default()).await.map_err(Into::into)?;
    let parsed = page.body.trades();
    Ok(TapePage { rows: parsed.rows, skipped: parsed.skipped, next: page.next })
}

async fn program_trades_page<P: KiwoomPages>(pages: &P, code: StockCode, today: KstDate, cursor: Option<Cursor>, priority: Priority) -> Result<TapePage<api::ProgramTradePoint>, SourceError>
{
    let page = pages.page(&StockProgramTrades::new(code, today), cursor, priority, MergeScope::default()).await.map_err(Into::into)?;
    let parsed = page.body.points();
    Ok(TapePage { rows: parsed.rows, skipped: parsed.skipped, next: page.next })
}

pub trait KiwoomSource: KiwoomPages + Sized + 'static {
    fn kiwoom_outage(&self) -> Option<SourceError>;
    fn kiwoom_list_outage(&self) -> Option<SourceError>;
    fn until_kiwoom_outage(&self) -> BoxFuture<'_, SourceError>;
    fn until_kiwoom_list_outage(&self) -> BoxFuture<'_, SourceError>;

    fn kiwoom_day_summary(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<DaySummary, SourceError>> {
        Box::pin(day_summary(self, code, venue, priority))
    }
}

impl KiwoomSource for KiwoomRest {
    fn kiwoom_outage(&self) -> Option<SourceError> {
        self.blocked().as_ref().map(SourceError::from)
    }

    fn kiwoom_list_outage(&self) -> Option<SourceError> {
        self.stopped(super::api::ApiId::Ka10099).as_ref().map(SourceError::from)
    }

    fn until_kiwoom_outage(&self) -> BoxFuture<'_, SourceError> {
        Box::pin(async move { self.until_halted().await.into() })
    }

    fn until_kiwoom_list_outage(&self) -> BoxFuture<'_, SourceError> {
        Box::pin(async move { self.until_stopped(super::api::ApiId::Ka10099).await.into() })
    }
}

impl<S: KiwoomSource> MarketSource for S {
    fn features(&self) -> MarketFeatures {
        MarketFeatures::ALL
    }

    fn outage(&self) -> Option<SourceError> {
        self.kiwoom_outage()
    }

    fn list_outage(&self) -> Option<SourceError> {
        self.kiwoom_list_outage()
    }

    fn until_outage(&self) -> BoxFuture<'_, SourceError> {
        self.until_kiwoom_outage()
    }

    fn until_list_outage(&self) -> BoxFuture<'_, SourceError> {
        self.until_kiwoom_list_outage()
    }

    fn directory(&self, priority: Priority) -> BoxFuture<'_, Result<Directory, SourceError>> {
        Box::pin(directory(self, priority))
    }

    fn fundamentals(&self, code: StockCode, priority: Priority) -> BoxFuture<'_, Result<Option<StockFundamentals>, SourceError>> {
        Box::pin(fundamentals(self, code, priority))
    }

    fn quotes(&self, rows: Vec<(StockCode, Venue)>, priority: Priority) -> BoxFuture<'_, Result<Vec<QuoteRow>, SourceError>> {
        Box::pin(quotes(self, rows, priority))
    }

    fn day_summary(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<DaySummary, SourceError>> {
        self.kiwoom_day_summary(code, venue, priority)
    }

    fn regular_close(&self, code: StockCode, base: KstDate, priority: Priority) -> BoxFuture<'_, Result<Option<RegularClose>, SourceError>> {
        Box::pin(regular_close(self, code, base, priority))
    }

    fn chart_page(&self, key: SeriesKey, base: KstDate, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> BoxFuture<'_, Result<ChartPage, SourceError>> {
        Box::pin(chart_page(self, key, base, cursor, priority, scope))
    }

    fn order_book(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<OrderBookSnapshot, SourceError>> {
        Box::pin(order_book(self, code, venue, priority))
    }

    fn trades_page(&self, code: StockCode, venue: Venue, cursor: Option<Cursor>, priority: Priority) -> BoxFuture<'_, Result<TapePage<api::TradePrint>, SourceError>> {
        Box::pin(trades_page(self, code, venue, cursor, priority))
    }

    fn program_trades_page(&self, code: StockCode, today: KstDate, cursor: Option<Cursor>, priority: Priority) -> BoxFuture<'_, Result<TapePage<api::ProgramTradePoint>, SourceError>> {
        Box::pin(program_trades_page(self, code, today, cursor, priority))
    }

    fn supports_past_program_trades(&self) -> bool {
        true
    }
}
