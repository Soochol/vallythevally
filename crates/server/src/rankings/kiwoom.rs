use std::collections::HashMap;
use domain::{StockCode, Venue};
use futures::future::BoxFuture;

use crate::api::{self, Percent, RankingFigures, Shares, Won};
use crate::kiwoom::api::{
    BalanceOrder, CreditRatioRanking, ExpectedExecutionRanking, ExpectedOrder, ForeignStreakRanking, InvestorGroup, InvestorNetRanking, InvestorUnit, LimitMoves, ListedMarket, ManagedIssues,
    MarketRequest, MinimumTradeValue, MostViewedRanking, NetSide, OrderBookBalanceRanking, PriceChangeRanking, PriceDirection, ProgramNetRanking, ProgramSide, RankMarket, StockQuotes, StreakSide,
    SurgeBaseline, SurgeOrder, TradeValueRanking, TradingSession, TradingVolumeRanking, ViewWindow, VolumeOrder, VolumeSurgeRanking,
};
use crate::kiwoom::market_source::{KiwoomPages, Paged};
use crate::kiwoom::rest::{KiwoomRest, MergeScope};
use crate::kiwoom::wire::{CreditRatioColumns, ExpectedExecutionColumns, ForeignStreakColumns, InvestorNetColumns, MostViewedColumns, OrderBookBalanceColumns, ParsedRows, PriceChangeColumns, ProgramNetColumns, RankRow, TradeValueColumns, TradingVolumeColumns, VolumeSurgeColumns, parse_quotes};
use crate::market_source::rankings::{Demand, RankedRow, RankingChoices, RankingError, RankingFetch, RankingKind, RankingSource};
use crate::market_source::{Cursor, SourceError};

pub struct KiwoomRankings<P = KiwoomRest> {
    pages: P,
}

impl<P: KiwoomPages> KiwoomRankings<P> {
    pub fn new(pages: P) -> Self {
        KiwoomRankings { pages }
    }
}

impl<P: KiwoomPages + 'static> RankingSource for KiwoomRankings<P> {
    fn name(&self) -> &'static str {
        "kiwoom"
    }

    fn kinds(&self) -> &'static [RankingKind] {
        &RankingKind::ALL
    }

    fn choices(&self, _kind: RankingKind) -> RankingChoices {
        RankingChoices {
            venues: vec![api::Venue::Combined, api::Venue::Krx, api::Venue::Nxt],
            sessions: vec![api::TradingSession::All, api::TradingSession::Regular, api::TradingSession::PreMarket, api::TradingSession::AfterHours],
            baselines: vec![api::SurgeBaseline::PreviousDay, api::SurgeBaseline::Minutes1, api::SurgeBaseline::Minutes5, api::SurgeBaseline::Minutes10],
            surge_sorts: vec![api::SurgeSort::SurgeVolume, api::SurgeSort::SurgeRate, api::SurgeSort::DropRate],
            min_trade_amounts: vec![api::MinTradeAmount::Any, api::MinTradeAmount::AtLeast100Million, api::MinTradeAmount::AtLeast1Billion, api::MinTradeAmount::AtLeast10Billion],
            investors: vec![
                api::RankingInvestor::Foreign,
                api::RankingInvestor::ForeignFirm,
                api::RankingInvestor::FinancialInvestment,
                api::RankingInvestor::InvestmentTrust,
                api::RankingInvestor::OtherFinancial,
                api::RankingInvestor::Bank,
                api::RankingInvestor::Insurance,
                api::RankingInvestor::PensionFund,
                api::RankingInvestor::State,
                api::RankingInvestor::OtherCorporation,
                api::RankingInvestor::Institution,
            ],
            spans: vec![api::ViewSpan::Seconds30, api::ViewSpan::Minute1, api::ViewSpan::Minutes10, api::ViewSpan::Hour1, api::ViewSpan::Today],
            excludes_managed: true,
        }
    }

    fn page<'a>(&'a self, ranking: &'a api::Ranking, cursor: Option<&'a Cursor>, demand: &'a mut Demand) -> BoxFuture<'a, Result<RankingFetch, RankingError>> {
        Box::pin(async move {
            let fetched = plan(*ranking).fetch(&self.pages, cursor.cloned(), demand).await;
            fetched.map_err(|error| match error {
                KiwoomFailure::Call(e) if cursor.is_some() && key_was_refused(&e) => RankingError::CursorRefused(e),
                KiwoomFailure::Call(e) => RankingError::Source(e),
                KiwoomFailure::Unreadable => RankingError::Unreadable,
            })
        })
    }
}

fn key_was_refused(error: &SourceError) -> bool {
    matches!(error, SourceError::Failed(failure) if failure.retry_at.is_none() && !failure.manual_action_required && matches!(failure.reason, api::ApiErrorReason::InvalidRequest | api::ApiErrorReason::UnknownFailure))
}

enum KiwoomFailure {
    Call(SourceError),
    Unreadable,
}

impl From<SourceError> for KiwoomFailure {
    fn from(error: SourceError) -> Self {
        KiwoomFailure::Call(error)
    }
}

pub enum Query {
    TradeAmount(TradeValueRanking),
    TradeVolume(TradingVolumeRanking),
    Turnover(TradingVolumeRanking),
    VolumeSurge(VolumeSurgeRanking),
    Movers(PriceChangeRanking),
    Expected(ExpectedExecutionRanking),
    InvestorNet(InvestorNetRanking, InvestorUnit),
    ForeignStreak(ForeignStreakRanking),
    Program(ProgramNetRanking),
    BidAskBalance(OrderBookBalanceRanking),
    CreditRatio(CreditRatioRanking),
    MostViewed(MostViewedRanking),
}

fn plan(ranking: api::Ranking) -> Query {
    use api::Ranking as R;
    match ranking {
        R::TradeAmount { market, venue, exclude_managed, .. } => Query::TradeAmount(TradeValueRanking::new(rank_market(market), venue.into(), managed(exclude_managed))),
        R::TradeVolume { market, venue, session, exclude_managed, .. } => {
            Query::TradeVolume(TradingVolumeRanking::new(VolumeOrder::Volume, rank_market(market), venue.into(), trading_session(session), managed(exclude_managed)))
        }
        R::Turnover { market, venue, exclude_managed, .. } => {
            Query::Turnover(TradingVolumeRanking::new(VolumeOrder::Turnover, rank_market(market), venue.into(), TradingSession::All, managed(exclude_managed)))
        }
        R::VolumeSurge { market, venue, baseline, sort, exclude_managed, .. } => {
            Query::VolumeSurge(VolumeSurgeRanking::new(rank_market(market), venue.into(), surge_baseline(baseline), surge_order(sort), managed(exclude_managed)))
        }
        R::Gainers { market, venue, include_limit, min_trade_amount, exclude_managed, .. } => {
            Query::Movers(PriceChangeRanking::new(PriceDirection::Rising, rank_market(market), venue.into(), limit_moves(include_limit), minimum_trade_value(min_trade_amount), managed(exclude_managed)))
        }
        R::Losers { market, venue, include_limit, min_trade_amount, exclude_managed, .. } => {
            Query::Movers(PriceChangeRanking::new(PriceDirection::Falling, rank_market(market), venue.into(), limit_moves(include_limit), minimum_trade_value(min_trade_amount), managed(exclude_managed)))
        }
        R::Expected { market, venue, sort, exclude_managed, .. } => {
            let order = match sort {
                api::ExpectedSort::Gainers => ExpectedOrder::Rising,
                api::ExpectedSort::Losers => ExpectedOrder::Falling,
            };
            Query::Expected(ExpectedExecutionRanking::new(order, rank_market(market), venue.into(), managed(exclude_managed)))
        }
        R::InvestorNetBuy { market, investor, direction, unit, .. } => {
            let unit = match unit {
                api::TradeUnit::Amount => InvestorUnit::Amount,
                api::TradeUnit::Quantity => InvestorUnit::Quantity,
            };
            let side = match direction {
                api::NetDirection::NetBuy => NetSide::Buying,
                api::NetDirection::NetSell => NetSide::Selling,
            };
            Query::InvestorNet(InvestorNetRanking::new(investor_group(investor), side, unit, rank_market(market)), unit)
        }
        R::ForeignStreak { market, venue, direction, .. } => {
            let side = match direction {
                api::NetDirection::NetBuy => StreakSide::Buying,
                api::NetDirection::NetSell => StreakSide::Selling,
            };
            Query::ForeignStreak(ForeignStreakRanking::new(side, rank_market(market), venue.into()))
        }
        R::Program { market, venue, direction, .. } => {
            let side = match direction {
                api::NetDirection::NetBuy => ProgramSide::NetBuying,
                api::NetDirection::NetSell => ProgramSide::NetSelling,
            };
            Query::Program(ProgramNetRanking::new(side, listed_market(market), venue.into()))
        }
        R::BidAskBalance { market, venue, sort, exclude_managed, .. } => {
            let order = match sort {
                api::BalanceSort::NetBuyRemaining => BalanceOrder::NetBuyBalance,
                api::BalanceSort::NetSellRemaining => BalanceOrder::NetSellBalance,
                api::BalanceSort::BuyRatio => BalanceOrder::BuyRatio,
                api::BalanceSort::SellRatio => BalanceOrder::SellRatio,
            };
            Query::BidAskBalance(OrderBookBalanceRanking::new(order, listed_market(market), venue.into(), managed(exclude_managed)))
        }
        R::CreditRatio { market, venue, exclude_managed, .. } => Query::CreditRatio(CreditRatioRanking::new(rank_market(market), venue.into(), managed(exclude_managed))),
        R::MostViewed { span, .. } => {
            let window = match span {
                api::ViewSpan::Seconds30 => ViewWindow::ThirtySeconds,
                api::ViewSpan::Minute1 => ViewWindow::OneMinute,
                api::ViewSpan::Minutes10 => ViewWindow::TenMinutes,
                api::ViewSpan::Hour1 => ViewWindow::OneHour,
                api::ViewSpan::Today => ViewWindow::Today,
            };
            Query::MostViewed(MostViewedRanking::new(window))
        }
    }
}

fn rank_market(market: api::RankingMarket) -> RankMarket {
    match market {
        api::RankingMarket::All => RankMarket::All,
        api::RankingMarket::Kospi => RankMarket::Kospi,
        api::RankingMarket::Kosdaq => RankMarket::Kosdaq,
    }
}

fn listed_market(market: api::Market) -> ListedMarket {
    match market {
        api::Market::Kospi => ListedMarket::Kospi,
        api::Market::Kosdaq => ListedMarket::Kosdaq,
    }
}

fn managed(exclude: bool) -> ManagedIssues {
    if exclude { ManagedIssues::Exclude } else { ManagedIssues::Include }
}

fn limit_moves(include: bool) -> LimitMoves {
    if include { LimitMoves::Include } else { LimitMoves::Exclude }
}

fn trading_session(session: api::TradingSession) -> TradingSession {
    match session {
        api::TradingSession::All => TradingSession::All,
        api::TradingSession::Regular => TradingSession::Regular,
        api::TradingSession::PreMarket => TradingSession::PreMarket,
        api::TradingSession::AfterHours => TradingSession::AfterMarket,
    }
}

fn surge_baseline(baseline: api::SurgeBaseline) -> SurgeBaseline {
    match baseline {
        api::SurgeBaseline::PreviousDay => SurgeBaseline::PreviousDay,
        api::SurgeBaseline::Minutes1 => SurgeBaseline::OneMinute,
        api::SurgeBaseline::Minutes5 => SurgeBaseline::FiveMinutes,
        api::SurgeBaseline::Minutes10 => SurgeBaseline::TenMinutes,
    }
}

fn surge_order(sort: api::SurgeSort) -> SurgeOrder {
    match sort {
        api::SurgeSort::SurgeVolume => SurgeOrder::Volume,
        api::SurgeSort::SurgeRate => SurgeOrder::Rate,
        api::SurgeSort::DropRate => SurgeOrder::DropRate,
    }
}

fn minimum_trade_value(minimum: api::MinTradeAmount) -> MinimumTradeValue {
    match minimum {
        api::MinTradeAmount::Any => MinimumTradeValue::Any,
        api::MinTradeAmount::AtLeast100Million => MinimumTradeValue::OneHundredMillion,
        api::MinTradeAmount::AtLeast1Billion => MinimumTradeValue::OneBillion,
        api::MinTradeAmount::AtLeast10Billion => MinimumTradeValue::TenBillion,
    }
}

pub(crate) fn investor_group(investor: api::RankingInvestor) -> InvestorGroup {
    match investor {
        api::RankingInvestor::Foreign => InvestorGroup::Foreigner,
        api::RankingInvestor::ForeignFirm => InvestorGroup::ForeignFirm,
        api::RankingInvestor::FinancialInvestment => InvestorGroup::FinancialInvestment,
        api::RankingInvestor::InvestmentTrust => InvestorGroup::InvestmentTrust,
        api::RankingInvestor::OtherFinancial => InvestorGroup::OtherFinance,
        api::RankingInvestor::Bank => InvestorGroup::Bank,
        api::RankingInvestor::Insurance => InvestorGroup::Insurance,
        api::RankingInvestor::PensionFund => InvestorGroup::Pension,
        api::RankingInvestor::State => InvestorGroup::State,
        api::RankingInvestor::OtherCorporation => InvestorGroup::OtherCorporation,
        api::RankingInvestor::Institution => InvestorGroup::Institution,
    }
}

impl Query {
    async fn fetch<P: KiwoomPages>(&self, rest: &P, cont: Option<Cursor>, demand: &mut Demand) -> Result<RankingFetch, KiwoomFailure> {
        match self {
            Query::TradeAmount(r) => page(rest, r, cont, demand, |body| rows(body.rows(), trade_amount)).await,
            Query::TradeVolume(r) => page(rest, r, cont, demand, |body| rows(body.rows(), trade_volume)).await,
            Query::Turnover(r) => page(rest, r, cont, demand, |body| rows(body.rows(), turnover)).await,
            Query::VolumeSurge(r) => page(rest, r, cont, demand, |body| rows(body.rows(), volume_surge)).await,
            Query::Movers(r) => page(rest, r, cont, demand, |body| rows(body.rows(), movers)).await,
            Query::Expected(r) => page(rest, r, cont, demand, |body| rows(body.rows(), expected)).await,
            Query::InvestorNet(r, unit) => {
                let mut fetched = page(rest, r, cont, demand, |body| rows(body.rows(*unit), |c| investor_net(*unit, c))).await?;
                fill_quotes(rest, &mut fetched.rows, demand).await;
                Ok(fetched)
            }
            Query::ForeignStreak(r) => page(rest, r, cont, demand, |body| rows(body.rows(), foreign_streak)).await,
            Query::Program(r) => page(rest, r, cont, demand, |body| rows(body.rows(), program)).await,
            Query::BidAskBalance(r) => page(rest, r, cont, demand, |body| rows(body.rows(), bid_ask_balance)).await,
            Query::CreditRatio(r) => page(rest, r, cont, demand, |body| rows(body.rows(), credit_ratio)).await,
            Query::MostViewed(r) => page(rest, r, cont, demand, |body| rows(body.rows(), most_viewed)).await,
        }
    }
}

async fn call<P: KiwoomPages, R: MarketRequest>(pages: &P, request: &R, cursor: Option<Cursor>, demand: &mut Demand) -> Result<Paged<R::Response>, SourceError>
where
    R::Response: Send,
{
    demand
        .run(|priority| {
            let cursor = cursor.clone();
            async move { pages.page(request, cursor, priority, MergeScope::default()).await.map_err(Into::into) }
        })
        .await
}

async fn page<P: KiwoomPages, R: MarketRequest>(pages: &P, request: &R, cursor: Option<Cursor>, demand: &mut Demand, read: impl FnOnce(R::Response) -> ReadRows) -> Result<RankingFetch, KiwoomFailure>
where
    R::Response: Send,
{
    let page = call(pages, request, cursor, demand).await?;
    let read = read(page.body);
    if read.all_unreadable {
        return Err(KiwoomFailure::Unreadable);
    }
    Ok(RankingFetch { rows: read.rows, next: page.next, continues_without_cursor: page.continues_without_cursor })
}

struct ReadRows {
    rows: Vec<RankedRow>,
    all_unreadable: bool,
}

struct Fields {
    price: Option<u64>,
    change_rate: Option<f64>,
    figures: Option<RankingFigures>,
}

fn rows<C>(parsed: ParsedRows<RankRow<C>>, read: impl Fn(&C) -> Fields) -> ReadRows {
    let received = parsed.rows.len() + parsed.skipped as usize;
    let rows: Vec<RankedRow> = parsed
        .rows
        .into_iter()
        .filter_map(|row| {
            let Fields { price, change_rate, figures } = read(&row.columns);
            let Some(figures) = figures else {
                tracing::warn!(code = row.code.as_str(), "순위 행의 값이 너무 커서 그 행만 빼고 받습니다");
                return None;
            };
            Some(RankedRow { code: row.code, name: row.name, price: price.and_then(won), change_rate: change_rate.map(Percent), figures })
        })
        .collect();
    ReadRows { all_unreadable: received > 0 && rows.is_empty(), rows }
}

fn won(value: u64) -> Option<Won> {
    i64::try_from(value).ok().map(Won)
}

fn shares(value: u64) -> Option<Shares> {
    i64::try_from(value).ok().map(Shares)
}

fn places_gained(now: Option<u32>, before: Option<u32>) -> Option<i32> {
    i32::try_from(i64::from(before?) - i64::from(now?)).ok()
}

fn trade_amount(c: &TradeValueColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: Some(c.change_rate),
        figures: shares(c.volume).map(|volume| RankingFigures::TradeAmount { trade_amount: Won(c.trade_value_won), volume, places_gained: places_gained(c.rank, c.previous_rank) }),
    }
}

fn trade_volume(c: &TradingVolumeColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: Some(c.change_rate),
        figures: shares(c.volume).map(|volume| RankingFigures::TradeVolume { volume, previous_day_volume_rate: Some(Percent(c.previous_day_ratio)) }),
    }
}

fn turnover(c: &TradingVolumeColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: Some(c.change_rate),
        figures: shares(c.volume).map(|volume| RankingFigures::Turnover { turnover_rate: Percent(c.turnover_rate), volume }),
    }
}

fn volume_surge(c: &VolumeSurgeColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: Some(c.change_rate),
        figures: shares(c.volume).map(|volume| RankingFigures::VolumeSurge { surge_rate: Percent(c.surge_rate), surge_volume: Shares(c.surge_volume), volume }),
    }
}

fn movers(c: &PriceChangeColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: Some(c.change_rate),
        figures: shares(c.volume).map(|volume| RankingFigures::Movers { price_change: Won(c.change_won), volume }),
    }
}

fn expected(c: &ExpectedExecutionColumns) -> Fields {
    Fields {
        price: None,
        change_rate: None,
        figures: won(c.expected_price)
            .zip(shares(c.expected_volume))
            .map(|(expected_price, expected_volume)| RankingFigures::Expected { expected_price, expected_change_rate: Percent(c.expected_change_rate), expected_volume }),
    }
}

fn investor_net(unit: InvestorUnit, c: &InvestorNetColumns) -> Fields {
    let figures = match unit {
        InvestorUnit::Amount => RankingFigures::NetAmounts { net: Won(c.net), buy: Won(c.bought), sell: Won(c.sold) },
        InvestorUnit::Quantity => RankingFigures::NetQuantities { net: Shares(c.net), buy: Shares(c.bought), sell: Shares(c.sold) },
    };
    Fields { price: None, change_rate: None, figures: Some(figures) }
}

fn foreign_streak(c: &ForeignStreakColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: None,
        figures: Some(RankingFigures::ForeignStreak {
            net_d1: Shares(c.day_before_1),
            net_d2: Shares(c.day_before_2),
            net_d3: Shares(c.day_before_3),
            net_total: Shares(c.total),
            limit_exhaustion_rate: Percent(c.limit_exhaustion_rate),
        }),
    }
}

fn program(c: &ProgramNetColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: Some(c.change_rate),
        figures: Some(RankingFigures::NetAmounts { net: Won(c.net_won), buy: Won(c.bought_won), sell: Won(c.sold_won) }),
    }
}

fn bid_ask_balance(c: &OrderBookBalanceColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: None,
        figures: shares(c.total_sell).zip(shares(c.total_buy)).map(|(total_sell_remaining, total_buy_remaining)| RankingFigures::BidAskBalance {
            total_sell_remaining,
            total_buy_remaining,
            net_buy_remaining: Shares(c.net_buy),
            buy_ratio: Percent(c.buy_ratio),
        }),
    }
}

fn credit_ratio(c: &CreditRatioColumns) -> Fields {
    Fields {
        price: Some(c.price),
        change_rate: Some(c.change_rate),
        figures: shares(c.volume).map(|volume| RankingFigures::CreditRatio { credit_ratio: Percent(c.credit_ratio), volume }),
    }
}

fn most_viewed(c: &MostViewedColumns) -> Fields {
    Fields {
        price: None,
        change_rate: None,
        figures: won(c.base_price).map(|reference_price| RankingFigures::MostViewed {
            reference_price,
            change_from_reference_rate: Percent(c.base_change_rate),
            places_gained: Some(c.rank_change),
        }),
    }
}

async fn fill_quotes<P: KiwoomPages>(rest: &P, rows: &mut [RankedRow], demand: &mut Demand) {
    let mut codes: Vec<StockCode> = Vec::new();
    for row in rows.iter() {
        if codes.len() < StockQuotes::MAX && !codes.contains(&row.code) {
            codes.push(row.code);
        }
    }
    let Some(request) = StockQuotes::new(&codes, Venue::Krx) else { return };
    let page = match call(rest, &request, None, demand).await {
        Ok(page) => page,
        Err(reason) => {
            tracing::warn!(%reason, "투자자별 순매수의 현재가·등락률을 받지 못해 비워 둡니다");
            return;
        }
    };
    let quotes: HashMap<StockCode, (Won, Percent)> = parse_quotes(page.body)
        .into_iter()
        .filter(|quote| quote.venue == Venue::Krx && quote.price_centi > 0 && quote.base_centi > 0)
        .filter_map(|quote| {
            let price = i64::try_from(quote.price_centi / 100).ok()?;
            let rate = (quote.price_centi as f64 - quote.base_centi as f64) / quote.base_centi as f64 * 100.0;
            Some((quote.code, (Won(price), Percent(rate))))
        })
        .collect();
    for row in rows {
        if let Some((price, rate)) = quotes.get(&row.code) {
            row.price = Some(*price);
            row.change_rate = Some(*rate);
        }
    }
}

#[cfg(test)]
mod tests {
    use domain::KstTime;

    use super::*;
    use crate::market_source::SourceFailure;

    fn failure(reason: api::ApiErrorReason, retry_at: Option<KstTime>, manual_action_required: bool) -> SourceError {
        SourceError::Failed(SourceFailure::new(api::ApiErrorCode::KiwoomUnavailable, reason, String::new()).retrying_at(retry_at).requiring_manual_action_if(manual_action_required))
    }

    #[test]
    fn only_a_plain_refusal_counts_as_a_refused_cursor_and_not_a_closed_gate_or_a_stopped_path() {
        assert!(key_was_refused(&failure(api::ApiErrorReason::InvalidRequest, None, false)));
        assert!(key_was_refused(&failure(api::ApiErrorReason::UnknownFailure, None, false)));
        assert!(!key_was_refused(&failure(api::ApiErrorReason::UnknownFailure, Some(KstTime::from_unix(1_800_000_000)), false)), "관문이 닫혀 있으면 1쪽부터 다시 받아도 같은 답이다");
        assert!(!key_was_refused(&failure(api::ApiErrorReason::InvalidRequest, None, true)), "경로가 멈췄으면 사람이 고쳐야 한다");
        assert!(!key_was_refused(&failure(api::ApiErrorReason::RateLimited, None, false)));
    }
}
