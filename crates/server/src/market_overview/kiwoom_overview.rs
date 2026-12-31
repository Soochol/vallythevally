use std::collections::HashSet;

use domain::{KstDate, KstTime, StockCode, Symbol, Venue};
use futures::future::BoxFuture;

use crate::api::{self, Market};
use browser_contract::market_overview::NetLeaderInvestor;
use crate::investor_days::{InvestorDay, InvestorUnit};
use crate::kiwoom::api::{
    AllIndices, ExtremeSide, IndexDailyChart, InstitutionForeignStreak, InvestorNetRanking, InvestorPeriodRanking, LimitPriceSide, LimitPriceStocks, ListedMarket, ManagedIssues, MarketRequest, NetSide, NewHighLowStocks, ProgramTrendByDay,
    ProgramTrendByMinute, RankMarket, SectorInvestorNet, StockForeignHoldings, StockInvestorDays, StockProgramDaily, SurgeBaseline, SurgeOrder, ViTriggeredStocks, VolumeSurgeRanking,
};
use crate::kiwoom::market_source::KiwoomPages;
use crate::kiwoom::wire::{DayPage, IndexBreadthRow, InstitutionForeignStreakRow, ProgramNetMillionWon, StreakColumns, index_trade_days};
use crate::market_source::{
    Cursor, DayRange, FeaturedKind, FeaturedList, FeaturedNote, FeaturedStock, IndexBreadth, IndexLevel, IntradayProgram, InvestorNetEok, KiwoomHandle, MarketIndexSnapshot, MergeScope, NetLeader, NetLeaderSide,
    OverviewFeature, OverviewFeatures, OverviewSource, Priority, ProgramDay, ProgramSplit, SectorFlow, SourceError, StreakColumn, StreakRow, StreakSide, TradingDay, VolatilityLevel, protocol,
};

const MILLION_WON_PER_EOK: f64 = 100.0;
const WON_PER_EOK: f64 = 100_000_000.0;
const FEATURED_MAX_PAGES: usize = 3;
const VOLATILITY_INDEX_CODE: &str = "603";

pub fn listed(market: Market) -> ListedMarket {
    match market {
        Market::Kospi => ListedMarket::Kospi,
        Market::Kosdaq => ListedMarket::Kosdaq,
    }
}

fn rank_market(market: Market) -> RankMarket {
    match market {
        Market::Kospi => RankMarket::Kospi,
        Market::Kosdaq => RankMarket::Kosdaq,
    }
}

fn net_side(side: NetLeaderSide) -> NetSide {
    match side {
        NetLeaderSide::Buying => NetSide::Buying,
        NetLeaderSide::Selling => NetSide::Selling,
    }
}

fn distinct(stocks: Vec<FeaturedStock>) -> Vec<FeaturedStock> {
    let mut seen = HashSet::new();
    stocks.into_iter().filter(|stock| seen.insert(stock.code)).collect()
}

fn ranked_stock(code: StockCode, name: String, price: u64, change_rate: f64, note: FeaturedNote) -> FeaturedStock {
    FeaturedStock { code, name, price: i64::try_from(price).ok(), change_rate: Some(change_rate), note }
}

fn whole_index_code(market: Market) -> &'static str {
    match market {
        Market::Kospi => "001",
        Market::Kosdaq => "101",
    }
}

fn eok(million_won: i64) -> f64 {
    million_won as f64 / MILLION_WON_PER_EOK
}

fn count(n: u64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

struct WalkedPages<T> {
    bodies: Vec<T>,
    truncated: bool,
}

#[derive(Clone)]
pub struct KiwoomOverview<P = KiwoomHandle> {
    pages: P,
}

impl<P: KiwoomPages> KiwoomOverview<P> {
    pub fn new(pages: P) -> Self {
        KiwoomOverview { pages }
    }

    async fn ask<R>(&self, request: &R, priority: Priority) -> Result<R::Response, SourceError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        Ok(self.pages.page(request, None, priority, MergeScope::default()).await.map_err(Into::into)?.body)
    }

    async fn pages_up_to_limit<R>(&self, request: &R, priority: Priority) -> Result<WalkedPages<R::Response>, SourceError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        let mut bodies = Vec::new();
        let mut cursor: Option<Cursor> = None;
        let mut seen_keys = HashSet::new();
        let mut truncated = false;
        for page_index in 0..FEATURED_MAX_PAGES {
            let page_priority = if cursor.is_none() { priority } else { priority.continuation() };
            let page = self.pages.page(request, cursor.clone(), page_priority, MergeScope::default()).await.map_err(Into::into)?;
            bodies.push(page.body);
            match page.next {
                Some(next) if seen_keys.insert(next.clone()) => {
                    if page_index + 1 == FEATURED_MAX_PAGES {
                        truncated = true;
                        break;
                    }
                    cursor = Some(next);
                }
                None if page.continues_without_cursor => {
                    truncated = true;
                    break;
                }
                _ => break,
            }
        }
        Ok(WalkedPages { bodies, truncated })
    }

    async fn featured_stocks<R>(&self, request: &R, priority: Priority, stocks_of: impl Fn(&R::Response) -> Vec<FeaturedStock>) -> Result<FeaturedList, SourceError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        let walked = self.pages_up_to_limit(request, priority).await?;
        Ok(FeaturedList { stocks: distinct(walked.bodies.iter().flat_map(stocks_of).collect()), truncated: walked.truncated })
    }

    async fn limit_stocks(&self, side: LimitPriceSide, priority: Priority) -> Result<FeaturedList, SourceError> {
        let request = LimitPriceStocks::new(side, RankMarket::All, Venue::Krx);
        self.featured_stocks(&request, priority, |body| {
            body.rows().rows.into_iter().map(|row| ranked_stock(row.code, row.name, row.columns.price, row.columns.change_rate, FeaturedNote::LimitStreak { days: row.columns.streak_days })).collect()
        })
        .await
    }

    async fn extreme_stocks(&self, side: ExtremeSide, priority: Priority) -> Result<FeaturedList, SourceError> {
        let request = NewHighLowStocks::new(side, RankMarket::All, Venue::Krx);
        self.featured_stocks(&request, priority, |body| {
            body.rows().rows.into_iter().map(|row| ranked_stock(row.code, row.name, row.columns.price, row.columns.change_rate, FeaturedNote::NewExtreme { days: NewHighLowStocks::WINDOW_DAYS })).collect()
        })
        .await
    }

    async fn volume_surge_stocks(&self, priority: Priority) -> Result<FeaturedList, SourceError> {
        let request = VolumeSurgeRanking::new(RankMarket::All, Venue::Krx, SurgeBaseline::PreviousDay, SurgeOrder::Rate, ManagedIssues::Include);
        self.featured_stocks(&request, priority, |body| {
            body.rows().rows.into_iter().map(|row| ranked_stock(row.code, row.name, row.columns.price, row.columns.change_rate, FeaturedNote::VolumeSurge { surge_rate: row.columns.surge_rate })).collect()
        })
        .await
    }

    async fn vi_stocks(&self, priority: Priority) -> Result<FeaturedList, SourceError> {
        let walked = self.pages_up_to_limit(&ViTriggeredStocks::KRX_TODAY, priority).await?;
        let mut rows: Vec<_> = walked.bodies.iter().flat_map(|body| body.featured().rows).collect();
        rows.sort_by(|a, b| b.columns.triggered.cmp(&a.columns.triggered).then_with(|| a.code.as_str().cmp(b.code.as_str())));
        let stocks = rows
            .into_iter()
            .map(|row| FeaturedStock {
                code: row.code,
                name: row.name,
                price: None,
                change_rate: None,
                note: FeaturedNote::Vi { vi_kind: row.columns.kind, at: row.columns.triggered, count: row.columns.count },
            })
            .collect();
        Ok(FeaturedList { stocks: distinct(stocks), truncated: walked.truncated })
    }

    async fn whole_market_flow(&self, market: Market, day: KstDate, priority: Priority) -> Result<Option<crate::kiwoom::wire::SectorInvestorRow>, SourceError> {
        let body = self.ask(&SectorInvestorNet::new(listed(market), day), priority).await?;
        Ok(body.rows().rows.into_iter().find(|r| r.code == whole_index_code(market)))
    }
}

fn index_snapshot(market: Market, rows: &[IndexBreadthRow]) -> Result<MarketIndexSnapshot, SourceError> {
    let code = whole_index_code(market);
    let whole = rows.iter().find(|r| r.code == code).ok_or_else(|| protocol(format!("키움 전업종지수 응답에 종합지수({code}) 행이 없습니다")))?;
    let volatility = rows.iter().find(|r| r.code == VOLATILITY_INDEX_CODE).map(|r| VolatilityLevel { level: r.level, change_rate: r.change_rate });
    Ok(MarketIndexSnapshot {
        whole: index_level(whole),
        breadth: IndexBreadth {
            rising: Some(count(whole.rising)),
            flat: Some(count(whole.flat)),
            falling: Some(count(whole.falling)),
            upper_limit: Some(count(whole.upper_limit)),
            lower_limit: Some(count(whole.lower_limit)),
        },
        volatility,
    })
}

fn index_level(row: &IndexBreadthRow) -> IndexLevel {
    IndexLevel { code: row.code.clone(), name: row.name.clone(), level: row.level, change_rate: row.change_rate, trade_value_eok: eok(i64::try_from(row.trade_million_won).unwrap_or(i64::MAX)) }
}

fn program_eok(net: ProgramNetMillionWon) -> (f64, f64, f64) {
    (eok(net.arbitrage), eok(net.non_arbitrage), eok(net.total))
}

fn streak_column(columns: StreakColumns) -> StreakColumn {
    StreakColumn { days: columns.days, net_eok: eok(columns.net_million_won), net_shares: columns.net_shares }
}

fn streak_row(row: InstitutionForeignStreakRow) -> StreakRow {
    StreakRow { code: row.code, name: row.name, foreign: streak_column(row.foreign), institution: streak_column(row.institution), period_change_rate: row.period_change_rate }
}

impl<P: KiwoomPages + 'static> OverviewSource for KiwoomOverview<P> {
    fn broker(&self) -> crate::api::Broker {
        crate::api::Broker::Kiwoom
    }

    fn features(&self) -> OverviewFeatures {
        OverviewFeatures::of(OverviewFeature::ALL)
    }

    fn is_open(&self) -> bool {
        self.pages.accepts_requests()
    }

    fn index(&self, market: Market, priority: Priority) -> BoxFuture<'_, Result<MarketIndexSnapshot, SourceError>> {
        Box::pin(async move {
            let body = self.ask(&AllIndices::new(listed(market)), priority).await?;
            index_snapshot(market, &body.rows().rows)
        })
    }

    fn sector_levels(&self, market: Market, priority: Priority) -> BoxFuture<'_, Result<Vec<IndexLevel>, SourceError>> {
        Box::pin(async move {
            let body = self.ask(&AllIndices::new(listed(market)), priority).await?;
            Ok(body.rows().rows.iter().filter(|r| r.code != whole_index_code(market) && r.code != VOLATILITY_INDEX_CODE).map(index_level).collect())
        })
    }

    fn sector_flows(&self, market: Market, today: KstDate, priority: Priority) -> BoxFuture<'_, Result<Vec<SectorFlow>, SourceError>> {
        Box::pin(async move {
            let body = self.ask(&SectorInvestorNet::new(listed(market), today), priority).await?;
            Ok(body
                .rows()
                .rows
                .into_iter()
                .map(|r| SectorFlow {
                    whole_market: r.code == whole_index_code(market),
                    code: r.code,
                    name: r.name,
                    net: InvestorNetEok { individual: r.individual_eok, foreign: r.foreign_eok, institution: r.institution_eok, institution_detail: r.institution_detail },
                })
                .collect())
        })
    }

    fn trading_days(&self, market: Market, today: KstDate, priority: Priority) -> BoxFuture<'_, Result<Vec<TradingDay>, SourceError>> {
        Box::pin(async move {
            let body = self.ask(&IndexDailyChart::new(listed(market).index_code(), today), priority).await?;
            Ok(index_trade_days(body).rows.into_iter().map(|d| TradingDay { date: d.day, trade_value_eok: eok(i64::try_from(d.trade_million_won).unwrap_or(i64::MAX)) }).collect())
        })
    }

    fn investor_day(&self, market: Market, day: KstDate, priority: Priority) -> BoxFuture<'_, Result<Option<InvestorNetEok>, SourceError>> {
        Box::pin(async move {
            let whole = self.whole_market_flow(market, day, priority).await?;
            Ok(whole.map(|row| InvestorNetEok { individual: row.individual_eok, foreign: row.foreign_eok, institution: row.institution_eok, institution_detail: row.institution_detail }))
        })
    }

    fn program_days(&self, market: Market, today: KstDate, priority: Priority) -> BoxFuture<'_, Result<Vec<ProgramDay>, SourceError>> {
        Box::pin(async move {
            let body = self.ask(&ProgramTrendByDay::new(listed(market), today), priority).await?;
            let mut rows = body.rows().rows;
            rows.sort_by_key(|r| r.day);
            Ok(rows
                .into_iter()
                .map(|r| {
                    let (arbitrage_eok, non_arbitrage_eok, total_eok) = program_eok(r.net);
                    ProgramDay { date: r.day, arbitrage_eok, non_arbitrage_eok, total_eok }
                })
                .collect())
        })
    }

    fn intraday_investors(&self, market: Market, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<Option<InvestorNetEok>, SourceError>> {
        Box::pin(async move {
            let whole = self.whole_market_flow(market, super::session::observation_day(now), priority).await?;
            if whole.is_none() {
                tracing::info!(?market, "키움이 종합 행을 주지 않아 이 분의 투자자 표본을 비웁니다(휴장일이거나 장이 시작되지 않았을 수 있습니다)");
            }
            Ok(whole.map(|r| InvestorNetEok { individual: r.individual_eok, foreign: r.foreign_eok, institution: r.institution_eok, institution_detail: r.institution_detail }))
        })
    }

    fn intraday_program(&self, market: Market, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<Option<IntradayProgram>, SourceError>> {
        Box::pin(async move {
            let body = self.ask(&ProgramTrendByMinute::new(listed(market), now.kst_date()), priority).await?;
            let latest = body.rows().rows.into_iter().max_by_key(|r| r.time.secs());
            if latest.is_none() {
                tracing::info!(?market, "키움이 프로그램 매매 행을 주지 않아 이 분의 표본을 비웁니다");
            }
            Ok(latest.map(|r| {
                let (arbitrage_eok, non_arbitrage_eok, total_eok) = program_eok(r.net);
                IntradayProgram { total_eok, split: Some(ProgramSplit { arbitrage_eok, non_arbitrage_eok }) }
            }))
        })
    }

    fn streaks(&self, side: StreakSide, market: Market, priority: Priority) -> BoxFuture<'_, Result<Vec<StreakRow>, SourceError>> {
        Box::pin(async move {
            let side = match side {
                StreakSide::Buying => crate::kiwoom::api::StreakSide::Buying,
                StreakSide::Selling => crate::kiwoom::api::StreakSide::Selling,
            };
            let body = self.ask(&InstitutionForeignStreak::new(side, listed(market)), priority).await?;
            Ok(body.rows().rows.into_iter().map(streak_row).collect())
        })
    }

    fn net_leaders(&self, investor: api::RankingInvestor, market: Market, side: NetLeaderSide, priority: Priority) -> BoxFuture<'_, Result<Vec<NetLeader>, SourceError>> {
        Box::pin(async move {
            let side = net_side(side);
            let unit = crate::kiwoom::api::InvestorUnit::Amount;
            let body = self.ask(&InvestorNetRanking::new(crate::rankings::investor_group(investor), side, unit, rank_market(market)), priority).await?;
            Ok(body.rows(unit).rows.into_iter().map(|row| NetLeader { code: row.code, name: row.name, net_eok: row.columns.net as f64 / WON_PER_EOK }).collect())
        })
    }

    fn net_leaders_between(&self, investor: NetLeaderInvestor, market: Market, side: NetLeaderSide, range: DayRange, priority: Priority) -> BoxFuture<'_, Result<Vec<NetLeader>, SourceError>> {
        Box::pin(async move {
            let body = self.ask(&InvestorPeriodRanking::new(investor, net_side(side), listed(market), range.from(), range.to()), priority).await?;
            Ok(body.rows().rows.into_iter().map(|row| NetLeader { code: row.code, name: row.name, net_eok: eok(row.columns.net_million_won) }).collect())
        })
    }

    fn featured_list(&self, kind: FeaturedKind, priority: Priority) -> BoxFuture<'_, Result<FeaturedList, SourceError>> {
        Box::pin(async move {
            match kind {
                FeaturedKind::LimitUp => self.limit_stocks(LimitPriceSide::Upper, priority).await,
                FeaturedKind::LimitDown => self.limit_stocks(LimitPriceSide::Lower, priority).await,
                FeaturedKind::NewHigh => self.extreme_stocks(ExtremeSide::High, priority).await,
                FeaturedKind::NewLow => self.extreme_stocks(ExtremeSide::Low, priority).await,
                FeaturedKind::VolumeSurge => self.volume_surge_stocks(priority).await,
                FeaturedKind::Vi => self.vi_stocks(priority).await,
            }
        })
    }

    fn stock_investor_days(&self, code: StockCode, unit: InvestorUnit, range: DayRange, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<api::DayHistory<InvestorDay>, SourceError>> {
        Box::pin(async move {
            let today = now.kst_date();
            if range.from() > today {
                return Ok(api::DayHistory {
                    symbol: api::SymbolCode(Symbol::Stock(code).as_wire()),
                    from: api::KstDate(range.from()),
                    to: api::KstDate(range.to()),
                    coverage: api::RangeCoverage::WholeRange,
                    days: Vec::new(),
                    source: crate::api::Broker::Kiwoom,
                    skipped_days: Vec::new(),
                    undated_rows: Vec::new(),
                    estimated_days: None,
                });
            }
            let anchor = range.to().min(today);
            let mut answer = Err(SourceError::UnknownSymbol);
            for (index, request) in StockInvestorDays::attempts(code, anchor, today, unit).iter().enumerate() {
                answer = self.walk(request, code, range, if index == 0 { priority } else { priority.continuation() }).await;
                if !matches!(answer, Err(SourceError::UnknownSymbol)) {
                    break;
                }
            }
            answer
        })
    }

    fn foreign_holdings(&self, code: StockCode, range: DayRange, _now: KstTime, priority: Priority) -> BoxFuture<'_, Result<api::DayHistory<api::ForeignHoldingDay>, SourceError>> {
        Box::pin(async move { self.walk(&StockForeignHoldings::new(code), code, range, priority).await })
    }

    fn stock_program_daily(&self, code: StockCode, range: DayRange, now: KstTime, priority: Priority) -> BoxFuture<'_, Result<api::DayHistory<api::StockProgramDailyDay>, SourceError>> {
        Box::pin(async move {
            let today = now.kst_date();
            if range.from() > today {
                return Ok(api::DayHistory {
                    symbol: api::SymbolCode(Symbol::Stock(code).as_wire()),
                    from: api::KstDate(range.from()),
                    to: api::KstDate(range.to()),
                    coverage: api::RangeCoverage::WholeRange,
                    days: Vec::new(),
                    source: crate::api::Broker::Kiwoom,
                    skipped_days: Vec::new(),
                    undated_rows: Vec::new(),
                    estimated_days: None,
                });
            }
            let anchor = range.to().min(today);
            self.walk(&StockProgramDaily::new(code, anchor), code, range, priority).await
        })
    }
}

impl<P: KiwoomPages> KiwoomOverview<P> {
    async fn walk<R>(&self, req: &R, code: StockCode, range: DayRange, priority: Priority) -> Result<api::DayHistory<<R::Response as DayPage>::Day>, SourceError>
    where
        R: MarketRequest,
        R::Response: DayPage + Send,
    {
        let (mut days, mut skipped, mut undated) = (Vec::new(), Vec::new(), Vec::new());
        let mut undated_pages = Vec::new();
        let mut seen_keys = HashSet::new();
        let mut reached: Option<KstDate> = None;
        let mut cont: Option<Cursor> = None;
        loop {
            let page_priority = if cont.is_none() { priority } else { priority.continuation() };
            let page = self.pages.page(req, cont.clone(), page_priority, MergeScope::default()).await.map_err(Into::into)?;
            if undated_pages.contains(&page.body) {
                tracing::warn!(api_id = R::API_ID.as_str(), code = code.as_str(), "키움 연속조회가 날짜 없는 페이지를 반복해 여기서 멈춥니다");
                break;
            }
            let rows = page.body.days();
            let oldest = rows.oldest();
            if rows.rows.is_empty() && rows.undated.is_empty() {
                if reached.is_none() && undated.is_empty() {
                    return Err(SourceError::UnknownSymbol);
                }
                break;
            }
            if oldest.is_none() {
                undated_pages.push(page.body);
            }
            for row in rows.undated {
                tracing::warn!(api_id = R::API_ID.as_str(), code = code.as_str(), dt = %row.dt, reason = %row.reason, "키움 행을 읽지 못해 그 행만 빼고 받습니다");
                undated.push(api::UndatedRow { dt: row.dt, reason: row.reason.to_string() });
            }
            if let Some(oldest) = oldest {
                if reached.is_some_and(|r| oldest >= r) {
                    tracing::warn!(api_id = R::API_ID.as_str(), code = code.as_str(), %oldest, "키움 연속조회가 더 오래된 날을 주지 않아 여기서 멈춥니다");
                    break;
                }
                reached = Some(oldest);
            }
            for (day, row) in rows.rows {
                match row {
                    Ok(row) if range.contains(day) => days.push((day, row)),
                    Ok(_) => {}
                    Err(e) => {
                        tracing::warn!(api_id = R::API_ID.as_str(), code = code.as_str(), dt = %day.yyyymmdd(), field = e.field, reason = %e.reason, "키움 행을 읽지 못해 그 행만 빼고 받습니다");
                        if range.contains(day) {
                            skipped.push(api::SkippedDay { day: api::KstDate(day), field: e.field.to_owned(), reason: e.reason.to_string() });
                        }
                    }
                }
            }
            if oldest.is_some_and(|d| d <= range.from()) {
                break;
            }
            match page.next {
                Some(next) if seen_keys.insert(next.clone()) => cont = Some(next),
                Some(_) => {
                    tracing::warn!(api_id = R::API_ID.as_str(), code = code.as_str(), "키움 연속조회가 next-key를 반복해 여기서 멈춥니다");
                    break;
                }
                None => break,
            }
        }
        days.sort_by_key(|(day, _)| *day);
        days.dedup_by_key(|(day, _)| *day);
        skipped.sort_by_key(|s| s.day);
        skipped.dedup_by_key(|s| s.day);
        skipped.retain(|s| days.binary_search_by_key(&s.day.0, |(day, _)| *day).is_err());
        let coverage = match reached {
            Some(first_day) if first_day <= range.from() => api::RangeCoverage::WholeRange,
            Some(first_day) => api::RangeCoverage::KiwoomStartsLater { first_day: api::KstDate(first_day) },
            None => api::RangeCoverage::NoReadableDates,
        };
        Ok(api::DayHistory {
            symbol: api::SymbolCode(Symbol::Stock(code).as_wire()),
            from: api::KstDate(range.from()),
            to: api::KstDate(range.to()),
            coverage,
            days: days.into_iter().map(|(_, day)| day).collect(),
            source: crate::api::Broker::Kiwoom,
            skipped_days: skipped,
            undated_rows: undated,
            estimated_days: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use domain::TimeOfDay;
    use serde_json::{Value, json};

    use crate::kiwoom::api::ApiId;
    use crate::kiwoom::market_source::Paged;

    use super::*;

    #[derive(Debug, PartialEq, Eq)]
    struct RecordedPageCall {
        api_id: ApiId,
        dt: Option<String>,
        cursor: Option<Cursor>,
        priority: Priority,
    }

    struct RecordingPages {
        responses: Mutex<VecDeque<(Value, Option<Cursor>)>>,
        calls: Mutex<Vec<RecordedPageCall>>,
    }

    impl RecordingPages {
        fn new(responses: Vec<(Value, Option<Cursor>)>) -> Self {
            RecordingPages { responses: Mutex::new(responses.into()), calls: Mutex::new(Vec::new()) }
        }

        fn calls(&self) -> Vec<RecordedPageCall> {
            self.calls.lock().unwrap().drain(..).collect()
        }
    }

    impl KiwoomPages for RecordingPages {
        type Error = SourceError;

        async fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, priority: Priority, _scope: MergeScope) -> Result<Paged<R::Response>, SourceError>
        where
            R: MarketRequest,
            R::Response: Send,
        {
            let serialized = serde_json::to_value(req).unwrap();
            let dt = serialized.get("dt").or_else(|| serialized.get("date")).and_then(Value::as_str).map(str::to_owned);
            self.calls.lock().unwrap().push(RecordedPageCall { api_id: R::API_ID, dt, cursor, priority });
            let (raw, next) = self.responses.lock().unwrap().pop_front().expect("scripted page");
            let body = serde_json::from_value(raw).unwrap();
            Ok(Paged { body, next, continues_without_cursor: false })
        }

        fn accepts_requests(&self) -> bool {
            true
        }
    }

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn now_at(date: KstDate) -> KstTime {
        KstTime::from_kst_civil(date, TimeOfDay::hms(10, 0, 0).unwrap())
    }

    fn investor_page(dates: &[&str]) -> Value {
        let rows: Vec<Value> = dates
            .iter()
            .map(|dt| {
                json!({
                    "dt": dt,
                    "cur_prc": "70000",
                    "flu_rt": "100",
                    "acc_trde_qty": "1000",
                    "acc_trde_prica": "70",
                    "ind_invsr": "1",
                    "frgnr_invsr": "2",
                    "orgn": "3",
                    "fnnc_invt": "0",
                    "insrnc": "0",
                    "invtrt": "0",
                    "etc_fnnc": "0",
                    "bank": "0",
                    "penfnd_etc": "0",
                    "samo_fund": "0",
                    "natn": "0",
                    "etc_corp": "0",
                    "natfor": "0"
                })
            })
            .collect();
        json!({ "stk_invsr_orgn": rows })
    }

    fn program_page(dates: &[&str]) -> Value {
        let rows: Vec<Value> = dates
            .iter()
            .map(|dt| {
                json!({
                    "dt": dt,
                    "cur_prc": "70000",
                    "trde_qty": "1000",
                    "prm_sell_amt": "10",
                    "prm_buy_amt": "20",
                    "prm_netprps_amt": "10",
                    "prm_sell_qty": "100",
                    "prm_buy_qty": "200",
                    "prm_netprps_qty": "100"
                })
            })
            .collect();
        json!({ "stk_daly_prm_trde_trnsn": rows })
    }

    fn foreign_page(dates: &[&str]) -> Value {
        let rows: Vec<Value> = dates
            .iter()
            .map(|dt| json!({ "dt": dt, "poss_stkcnt": "1000", "wght": "50.25" }))
            .collect();
        json!({ "stk_frgnr": rows })
    }

    #[tokio::test]
    async fn stock_investor_days_sends_first_page_at_screen_and_continuation_pages_at_screen_bulk() {
        let overview = KiwoomOverview::new(RecordingPages::new(vec![
            (investor_page(&["20261109"]), Some(Cursor::new("k1"))),
            (investor_page(&["20261106"]), Some(Cursor::new("k2"))),
            (investor_page(&["20261105"]), None),
        ]));
        let code = StockCode::parse("005930").unwrap();
        let range = DayRange::new(day(2026, 11, 5), day(2026, 11, 9)).unwrap();
        let history = overview.stock_investor_days(code, InvestorUnit::Amount, range, now_at(day(2026, 11, 9)), Priority::Screen).await.unwrap();
        assert_eq!(history.days.len(), 3);
        assert_eq!(
            overview.pages.calls(),
            vec![
                RecordedPageCall { api_id: ApiId::Ka10059, dt: Some("20261109".to_owned()), cursor: None, priority: Priority::Screen },
                RecordedPageCall { api_id: ApiId::Ka10059, dt: Some("20261109".to_owned()), cursor: Some(Cursor::new("k1")), priority: Priority::ScreenBulk },
                RecordedPageCall { api_id: ApiId::Ka10059, dt: Some("20261109".to_owned()), cursor: Some(Cursor::new("k2")), priority: Priority::ScreenBulk },
            ]
        );
    }

    #[tokio::test]
    async fn stock_investor_days_fallback_walk_on_unknown_symbol_uses_screen_bulk() {
        let overview = KiwoomOverview::new(RecordingPages::new(vec![
            (investor_page(&[]), None),
            (investor_page(&["20261106"]), Some(Cursor::new("fb1"))),
            (investor_page(&["20261105"]), None),
        ]));
        let code = StockCode::parse("005930").unwrap();
        let range = DayRange::new(day(2026, 11, 5), day(2026, 11, 6)).unwrap();
        let history = overview.stock_investor_days(code, InvestorUnit::Shares, range, now_at(day(2026, 11, 9)), Priority::Screen).await.unwrap();
        assert_eq!(history.days.len(), 2);
        assert_eq!(
            overview.pages.calls(),
            vec![
                RecordedPageCall { api_id: ApiId::Ka10059, dt: Some("20261106".to_owned()), cursor: None, priority: Priority::Screen },
                RecordedPageCall { api_id: ApiId::Ka10059, dt: Some("20261109".to_owned()), cursor: None, priority: Priority::ScreenBulk },
                RecordedPageCall { api_id: ApiId::Ka10059, dt: Some("20261109".to_owned()), cursor: Some(Cursor::new("fb1")), priority: Priority::ScreenBulk },
            ]
        );
    }

    #[tokio::test]
    async fn stock_program_daily_sends_first_page_at_screen_and_continuation_pages_at_screen_bulk() {
        let overview = KiwoomOverview::new(RecordingPages::new(vec![
            (program_page(&["20261109"]), Some(Cursor::new("p1"))),
            (program_page(&["20261106"]), Some(Cursor::new("p2"))),
            (program_page(&["20261105"]), None),
        ]));
        let code = StockCode::parse("005930").unwrap();
        let range = DayRange::new(day(2026, 11, 5), day(2026, 11, 9)).unwrap();
        let history = overview.stock_program_daily(code, range, now_at(day(2026, 11, 9)), Priority::Screen).await.unwrap();
        assert_eq!(history.days.len(), 3);
        assert_eq!(
            overview.pages.calls(),
            vec![
                RecordedPageCall { api_id: ApiId::Ka90013, dt: Some("20261109".to_owned()), cursor: None, priority: Priority::Screen },
                RecordedPageCall { api_id: ApiId::Ka90013, dt: Some("20261109".to_owned()), cursor: Some(Cursor::new("p1")), priority: Priority::ScreenBulk },
                RecordedPageCall { api_id: ApiId::Ka90013, dt: Some("20261109".to_owned()), cursor: Some(Cursor::new("p2")), priority: Priority::ScreenBulk },
            ]
        );
    }

    fn limit_page(code: &str) -> Value {
        json!({ "updown_pric": [{ "stk_cd": code, "stk_nm": code, "cur_prc": "+1000", "flu_rt": "+30.00", "cnt": "1" }] })
    }

    fn extreme_page() -> Value {
        json!({ "ntl_pric": [] })
    }

    #[tokio::test]
    async fn featured_walks_each_list_for_at_most_three_pages_and_sends_continuations_one_step_below_the_first_page() {
        let overview = KiwoomOverview::new(RecordingPages::new(vec![
            (limit_page("005930"), Some(Cursor::new("u1"))),
            (limit_page("000660"), Some(Cursor::new("u2"))),
            (limit_page("035420"), Some(Cursor::new("u3"))),
            (limit_page("005380"), None),
            (extreme_page(), None),
            (extreme_page(), None),
            (json!({ "trde_qty_sdnin": [] }), None),
            (json!({ "motn_stk": [] }), None),
        ]));
        let limit_up = overview.featured_list(FeaturedKind::LimitUp, Priority::Screen).await.unwrap();
        let limit_down = overview.featured_list(FeaturedKind::LimitDown, Priority::Screen).await.unwrap();
        let new_high = overview.featured_list(FeaturedKind::NewHigh, Priority::Screen).await.unwrap();
        let new_low = overview.featured_list(FeaturedKind::NewLow, Priority::Screen).await.unwrap();
        let volume_surge = overview.featured_list(FeaturedKind::VolumeSurge, Priority::Screen).await.unwrap();
        let vi = overview.featured_list(FeaturedKind::Vi, Priority::Screen).await.unwrap();
        assert_eq!(limit_up.stocks.iter().map(|stock| stock.code.as_str().to_owned()).collect::<Vec<_>>(), ["005930", "000660", "035420"]);
        assert!(limit_up.truncated);
        assert_eq!(limit_down.stocks.iter().map(|stock| stock.code.as_str().to_owned()).collect::<Vec<_>>(), ["005380"]);
        assert!(!limit_down.truncated);
        assert!(new_high.stocks.is_empty() && !new_high.truncated);
        assert!(new_low.stocks.is_empty() && !new_low.truncated);
        assert!(volume_surge.stocks.is_empty() && !volume_surge.truncated);
        assert!(vi.stocks.is_empty() && !vi.truncated);
        let calls: Vec<_> = overview.pages.calls().into_iter().map(|call| (call.api_id, call.cursor.map(|cursor| cursor.as_str().to_owned()), call.priority)).collect();
        assert_eq!(
            calls,
            vec![
                (ApiId::Ka10017, None, Priority::Screen),
                (ApiId::Ka10017, Some("u1".to_owned()), Priority::ScreenBulk),
                (ApiId::Ka10017, Some("u2".to_owned()), Priority::ScreenBulk),
                (ApiId::Ka10017, None, Priority::Screen),
                (ApiId::Ka10016, None, Priority::Screen),
                (ApiId::Ka10016, None, Priority::Screen),
                (ApiId::Ka10023, None, Priority::Screen),
                (ApiId::Ka10054, None, Priority::Screen),
            ]
        );
    }

    #[tokio::test]
    async fn featured_three_pages_ending_without_cursor_is_not_truncated() {
        let overview = KiwoomOverview::new(RecordingPages::new(vec![
            (limit_page("005930"), Some(Cursor::new("u1"))),
            (limit_page("000660"), Some(Cursor::new("u2"))),
            (limit_page("035420"), None),
        ]));
        let list = overview.featured_list(FeaturedKind::LimitUp, Priority::Screen).await.unwrap();
        assert_eq!(list.stocks.len(), 3);
        assert!(!list.truncated);
    }

    #[tokio::test]
    async fn investor_day_preserves_institution_detail_columns() {
        let page = json!({
            "inds_netprps": [{
                "inds_cd": "001_AL",
                "inds_nm": "종합(KOSPI)",
                "cur_prc": "+265000",
                "flu_rt": "100",
                "ind_netprps": "-100",
                "frgnr_netprps": "+200",
                "orgn_netprps": "-100",
                "sc_netprps": "11",
                "invtrt_netprps": "-12",
                "endw_netprps": "13",
                "samo_fund_netprps": "-14",
                "insrnc_netprps": "15",
                "bank_netprps": "-16",
                "jnsinkm_netprps": "17",
                "natn_netprps": "-18",
                "etc_corp_netprps": "19"
            }]
        });
        let overview = KiwoomOverview::new(RecordingPages::new(vec![(page, None)]));
        let net = overview.investor_day(Market::Kospi, day(2026, 11, 9), Priority::Background).await.unwrap().unwrap();
        assert_eq!(
            net.institution_detail,
            Some(api::market_overview::MarketInstitutionDetailEok {
                financial_investment: 11,
                investment_trust: -12,
                pension_fund: 13,
                private_fund: -14,
                insurance: 15,
                bank: -16,
                other_financial: 17,
                state: -18,
                other_corporation: 19,
            })
        );
    }

    #[tokio::test]
    async fn foreign_holdings_keeps_background_across_all_pages() {
        let overview = KiwoomOverview::new(RecordingPages::new(vec![
            (foreign_page(&["20261109"]), Some(Cursor::new("f1"))),
            (foreign_page(&["20261105"]), None),
        ]));
        let code = StockCode::parse("005930").unwrap();
        let range = DayRange::new(day(2026, 11, 5), day(2026, 11, 9)).unwrap();
        let history = overview.foreign_holdings(code, range, now_at(day(2026, 11, 9)), Priority::Background).await.unwrap();
        assert_eq!(history.days.len(), 2);
        assert_eq!(
            overview.pages.calls(),
            vec![
                RecordedPageCall { api_id: ApiId::Ka10008, dt: None, cursor: None, priority: Priority::Background },
                RecordedPageCall { api_id: ApiId::Ka10008, dt: None, cursor: Some(Cursor::new("f1")), priority: Priority::Background },
            ]
        );
    }
}
