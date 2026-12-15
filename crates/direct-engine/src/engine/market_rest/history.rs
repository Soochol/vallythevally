use std::collections::{BTreeSet, HashSet};

use broker_core::limit::Priority;
use browser_contract::{
    Broker, DayHistory, ForeignHoldingDay, InvestorDay, InvestorDayHistory, InvestorUnit, KiwoomTheme, KiwoomThemeList, KiwoomThemeMember, KiwoomThemeMembers, RangeCoverage, SkippedDay,
    SymbolCode, UndatedRow, UnixSeconds,
};
use domain::{KstDate, KstTime, StockCode, Symbol};
use kiwoom_core::market::investors::{StockForeignHoldings, StockInvestorDays, into_net_shares_history, is_intraday_session};
use kiwoom_core::market::themes::{ThemeGroups, ThemeGroupsResponse, ThemeMembers, ThemeMembersResponse};
use kiwoom_core::market::{DayPage, MarketRequest};

use crate::event::MarketQueryError;

use super::intraday::parse_stock;
use super::{JobStep, MarketAnswer, MarketHttpSpec, encode_json};

const MAX_THEME_PAGES: usize = 20;

fn parse_range(from: &str, to: &str) -> Result<(KstDate, KstDate), MarketQueryError> {
    let from = from.parse::<browser_contract::KstDate>().map_err(|_| MarketQueryError::InvalidRequest)?.0;
    let to = to.parse::<browser_contract::KstDate>().map_err(|_| MarketQueryError::InvalidRequest)?.0;
    if from > to {
        return Err(MarketQueryError::InvalidRequest);
    }
    Ok((from, to))
}

fn empty_day_history<T>(stock: StockCode, from: KstDate, to: KstDate) -> DayHistory<T> {
    DayHistory {
        symbol: SymbolCode(Symbol::Stock(stock).as_wire()),
        from: browser_contract::KstDate(from),
        to: browser_contract::KstDate(to),
        coverage: RangeCoverage::WholeRange,
        days: Vec::new(),
        source: Broker::Kiwoom,
        skipped_days: Vec::new(),
        undated_rows: Vec::new(),
        estimated_days: None,
    }
}

enum WalkOutcome<T> {
    Next(MarketHttpSpec),
    Done(DayHistory<T>),
    UnknownSymbol,
    Error(MarketQueryError),
}

struct DayHistoryWalk<R: MarketRequest>
where
    R::Response: DayPage,
{
    stock: StockCode,
    from: KstDate,
    to: KstDate,
    body: String,
    days: Vec<(KstDate, <R::Response as DayPage>::Day)>,
    skipped: Vec<SkippedDay>,
    undated: Vec<UndatedRow>,
    undated_pages: Vec<R::Response>,
    seen_keys: HashSet<String>,
    reached: Option<KstDate>,
}

impl<R: MarketRequest> DayHistoryWalk<R>
where
    R::Response: DayPage,
{
    fn start(stock: StockCode, from: KstDate, to: KstDate, request: &R) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let body = serde_json::to_string(request).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: R::API_ID, body: body.clone(), continue_key: None, priority: Priority::Background, pin_key: None };
        let walk = DayHistoryWalk {
            stock,
            from,
            to,
            body,
            days: Vec::new(),
            skipped: Vec::new(),
            undated: Vec::new(),
            undated_pages: Vec::new(),
            seen_keys: HashSet::new(),
            reached: None,
        };
        Ok((walk, spec))
    }

    fn on_answer(&mut self, answer: MarketAnswer) -> WalkOutcome<<R::Response as DayPage>::Day> {
        let Ok(page) = serde_json::from_str::<R::Response>(&answer.body) else {
            return WalkOutcome::Error(MarketQueryError::BrokerUnavailable);
        };
        if self.undated_pages.contains(&page) {
            return WalkOutcome::Done(self.finish());
        }
        let rows = page.days();
        let oldest = rows.oldest();
        if rows.rows.is_empty() && rows.undated.is_empty() {
            if self.reached.is_none() && self.undated.is_empty() {
                return WalkOutcome::UnknownSymbol;
            }
            return WalkOutcome::Done(self.finish());
        }
        if oldest.is_none() {
            self.undated_pages.push(page);
        }
        for row in rows.undated {
            self.undated.push(UndatedRow { dt: row.dt, reason: row.reason.to_string() });
        }
        if let Some(oldest) = oldest {
            if self.reached.is_some_and(|r| oldest >= r) {
                return WalkOutcome::Done(self.finish());
            }
            self.reached = Some(oldest);
        }
        for (day, row) in rows.rows {
            let in_range = day >= self.from && day <= self.to;
            match row {
                Ok(row) if in_range => self.days.push((day, row)),
                Ok(_) => {}
                Err(error) if in_range => {
                    self.skipped.push(SkippedDay { day: browser_contract::KstDate(day), field: error.field.to_owned(), reason: error.reason.to_string() });
                }
                Err(_) => {}
            }
        }
        if oldest.is_some_and(|d| d <= self.from) {
            return WalkOutcome::Done(self.finish());
        }
        match answer.next_key {
            Some(next) if self.seen_keys.insert(next.clone()) => WalkOutcome::Next(MarketHttpSpec {
                api: R::API_ID,
                body: self.body.clone(),
                continue_key: Some(next),
                priority: Priority::Background,
                pin_key: Some(answer.key),
            }),
            _ => WalkOutcome::Done(self.finish()),
        }
    }

    fn finish(&mut self) -> DayHistory<<R::Response as DayPage>::Day> {
        let mut days = std::mem::take(&mut self.days);
        let mut skipped = std::mem::take(&mut self.skipped);
        let undated = std::mem::take(&mut self.undated);
        days.sort_by_key(|(day, _)| *day);
        days.dedup_by_key(|(day, _)| *day);
        skipped.sort_by_key(|s| s.day);
        skipped.dedup_by_key(|s| s.day);
        skipped.retain(|s| days.binary_search_by_key(&s.day.0, |(day, _)| *day).is_err());
        let coverage = match self.reached {
            Some(first_day) if first_day <= self.from => RangeCoverage::WholeRange,
            Some(first_day) => RangeCoverage::KiwoomStartsLater { first_day: browser_contract::KstDate(first_day) },
            None => RangeCoverage::NoReadableDates,
        };
        DayHistory {
            symbol: SymbolCode(Symbol::Stock(self.stock).as_wire()),
            from: browser_contract::KstDate(self.from),
            to: browser_contract::KstDate(self.to),
            coverage,
            days: days.into_iter().map(|(_, day)| day).collect(),
            source: Broker::Kiwoom,
            skipped_days: skipped,
            undated_rows: undated,
            estimated_days: None,
        }
    }
}

pub(super) struct ForeignHoldingsJob {
    walk: DayHistoryWalk<StockForeignHoldings>,
}

impl ForeignHoldingsJob {
    pub(super) fn start(symbol: &str, from: &str, to: &str) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let stock = parse_stock(symbol)?;
        let (from, to) = parse_range(from, to)?;
        let (walk, spec) = DayHistoryWalk::start(stock, from, to, &StockForeignHoldings::new(stock))?;
        Ok((ForeignHoldingsJob { walk }, spec))
    }

    pub(super) fn on_answer(&mut self, answer: MarketAnswer) -> JobStep {
        match self.walk.on_answer(answer) {
            WalkOutcome::Next(spec) => JobStep::Call(spec),
            WalkOutcome::Done(history) => JobStep::Done(encode_json::<DayHistory<ForeignHoldingDay>>(&history)),
            WalkOutcome::UnknownSymbol => JobStep::Done(Err(MarketQueryError::UnknownSymbol)),
            WalkOutcome::Error(error) => JobStep::Done(Err(error)),
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum InvestorKind {
    Days,
    NetShares,
}

pub(super) struct InvestorHistoryJob {
    stock: StockCode,
    from: KstDate,
    to: KstDate,
    today: KstDate,
    anchor: KstDate,
    unit: InvestorUnit,
    kind: InvestorKind,
    retried_today: bool,
    walk: Option<DayHistoryWalk<StockInvestorDays>>,
}

impl InvestorHistoryJob {
    pub(super) fn start(now_ms: i64, symbol: &str, from: &str, to: &str, unit: InvestorUnit, kind: InvestorKind) -> Result<(Self, JobStep), MarketQueryError> {
        let stock = parse_stock(symbol)?;
        let (from, to) = parse_range(from, to)?;
        let today = KstTime::from_unix(now_ms.div_euclid(1000)).kst_date();
        if from > today {
            let empty = empty_day_history::<InvestorDay>(stock, from, to);
            let encoded = encode_investor(empty, unit, kind);
            let job = InvestorHistoryJob { stock, from, to, today, anchor: today, unit, kind, retried_today: false, walk: None };
            return Ok((job, JobStep::Done(encoded)));
        }
        let anchor = to.min(today);
        let (walk, spec) = DayHistoryWalk::start(stock, from, to, &StockInvestorDays::new(stock, anchor, unit))?;
        let job = InvestorHistoryJob { stock, from, to, today, anchor, unit, kind, retried_today: false, walk: Some(walk) };
        Ok((job, JobStep::Call(spec)))
    }

    pub(super) fn on_answer(&mut self, now_ms: i64, answer: MarketAnswer) -> JobStep {
        let Some(walk) = self.walk.as_mut() else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        match walk.on_answer(answer) {
            WalkOutcome::Next(spec) => JobStep::Call(spec),
            WalkOutcome::Done(mut history) => {
                let now = KstTime::from_unix(now_ms.div_euclid(1000));
                if matches!(self.kind, InvestorKind::Days) && history.days.iter().any(|day| day.day.0 == self.today) && is_intraday_session(now) {
                    history.estimated_days = Some(vec![browser_contract::KstDate(self.today)]);
                }
                JobStep::Done(encode_investor(history, self.unit, self.kind))
            }
            WalkOutcome::UnknownSymbol if self.anchor < self.today && !self.retried_today => {
                self.retried_today = true;
                self.anchor = self.today;
                match DayHistoryWalk::start(self.stock, self.from, self.to, &StockInvestorDays::new(self.stock, self.today, self.unit)) {
                    Ok((next_walk, spec)) => {
                        self.walk = Some(next_walk);
                        JobStep::Call(spec)
                    }
                    Err(error) => JobStep::Done(Err(error)),
                }
            }
            WalkOutcome::UnknownSymbol => JobStep::Done(Err(MarketQueryError::UnknownSymbol)),
            WalkOutcome::Error(error) => JobStep::Done(Err(error)),
        }
    }
}

fn encode_investor(history: DayHistory<InvestorDay>, unit: InvestorUnit, kind: InvestorKind) -> Result<String, MarketQueryError> {
    match kind {
        InvestorKind::Days => encode_json(&InvestorDayHistory { history, unit }),
        InvestorKind::NetShares => encode_json(&into_net_shares_history(history)),
    }
}

pub(super) struct KiwoomThemesJob {
    period_days: u8,
    body: String,
    bodies: Vec<ThemeGroupsResponse>,
    used_keys: Vec<String>,
}

impl KiwoomThemesJob {
    pub(super) fn start(period_days: u8, venue: browser_contract::Venue) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let request = ThemeGroups::by_change_rate(period_days, venue.into()).ok_or(MarketQueryError::InvalidRequest)?;
        let body = serde_json::to_string(&request).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: ThemeGroups::API_ID, body: body.clone(), continue_key: None, priority: Priority::Screen, pin_key: None };
        Ok((KiwoomThemesJob { period_days, body, bodies: Vec::new(), used_keys: Vec::new() }, spec))
    }

    pub(super) fn on_answer(&mut self, now_ms: i64, answer: MarketAnswer) -> JobStep {
        let Ok(page) = serde_json::from_str::<ThemeGroupsResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        self.bodies.push(page);
        match answer.next_key {
            Some(next) if self.used_keys.contains(&next) => JobStep::Done(Err(MarketQueryError::BrokerUnavailable)),
            Some(next) if self.bodies.len() < MAX_THEME_PAGES => {
                self.used_keys.push(next.clone());
                JobStep::Call(MarketHttpSpec {
                    api: ThemeGroups::API_ID,
                    body: self.body.clone(),
                    continue_key: Some(next),
                    priority: Priority::Screen,
                    pin_key: Some(answer.key),
                })
            }
            Some(_) => self.finish(now_ms, false),
            None if answer.continues_without_key => JobStep::Done(Err(MarketQueryError::BrokerUnavailable)),
            None => self.finish(now_ms, true),
        }
    }

    fn finish(&self, now_ms: i64, complete: bool) -> JobStep {
        let mut seen = BTreeSet::new();
        let (mut themes, mut skipped) = (Vec::new(), 0);
        for body in &self.bodies {
            let parsed = body.rows();
            skipped += parsed.skipped;
            for row in parsed.rows {
                if seen.insert(row.code.clone()) {
                    themes.push(KiwoomTheme {
                        code: row.code,
                        name: row.name,
                        stock_count: row.stock_count,
                        change_rate: row.change_rate,
                        period_return: row.period_return,
                        rising: row.rising,
                        falling: row.falling,
                        leaders: row.leaders,
                    });
                }
            }
        }
        let list = KiwoomThemeList {
            period_days: self.period_days,
            fetched_at: UnixSeconds(now_ms.div_euclid(1000)),
            themes,
            pages: u32::try_from(self.bodies.len()).unwrap_or(u32::MAX),
            complete,
            skipped,
        };
        JobStep::Done(encode_json(&list))
    }
}

pub(super) struct KiwoomThemeMembersJob {
    code: String,
    period_days: u8,
    body: String,
    bodies: Vec<ThemeMembersResponse>,
    used_keys: Vec<String>,
}

impl KiwoomThemeMembersJob {
    pub(super) fn start(code: &str, period_days: u8, venue: browser_contract::Venue) -> Result<(Self, MarketHttpSpec), MarketQueryError> {
        let request = ThemeMembers::new(code, period_days, venue.into()).ok_or(MarketQueryError::InvalidRequest)?;
        let body = serde_json::to_string(&request).map_err(|_| MarketQueryError::InvalidRequest)?;
        let spec = MarketHttpSpec { api: ThemeMembers::API_ID, body: body.clone(), continue_key: None, priority: Priority::Screen, pin_key: None };
        Ok((KiwoomThemeMembersJob { code: code.trim().to_owned(), period_days, body, bodies: Vec::new(), used_keys: Vec::new() }, spec))
    }

    pub(super) fn on_answer(&mut self, now_ms: i64, answer: MarketAnswer) -> JobStep {
        let Ok(page) = serde_json::from_str::<ThemeMembersResponse>(&answer.body) else {
            return JobStep::Done(Err(MarketQueryError::BrokerUnavailable));
        };
        self.bodies.push(page);
        match answer.next_key {
            Some(next) if self.used_keys.contains(&next) => JobStep::Done(Err(MarketQueryError::BrokerUnavailable)),
            Some(next) if self.bodies.len() < MAX_THEME_PAGES => {
                self.used_keys.push(next.clone());
                JobStep::Call(MarketHttpSpec {
                    api: ThemeMembers::API_ID,
                    body: self.body.clone(),
                    continue_key: Some(next),
                    priority: Priority::Screen,
                    pin_key: Some(answer.key),
                })
            }
            Some(_) => self.finish(now_ms, false),
            None if answer.continues_without_key => JobStep::Done(Err(MarketQueryError::BrokerUnavailable)),
            None => self.finish(now_ms, true),
        }
    }

    fn finish(&self, now_ms: i64, complete: bool) -> JobStep {
        let mut seen = BTreeSet::new();
        let (mut members, mut skipped) = (Vec::new(), 0);
        for body in &self.bodies {
            let parsed = body.rows();
            skipped += parsed.skipped;
            for row in parsed.rows {
                if seen.insert(row.code) {
                    members.push(KiwoomThemeMember {
                        symbol: SymbolCode(Symbol::Stock(row.code).as_wire()),
                        name: row.name,
                        price: row.price_won,
                        change_rate: row.change_rate,
                        volume: row.volume,
                        period_return: row.period_return,
                        limit: row.limit.map(Into::into),
                    });
                }
            }
        }
        let first = self.bodies.first();
        let response = KiwoomThemeMembers {
            code: self.code.clone(),
            period_days: self.period_days,
            fetched_at: UnixSeconds(now_ms.div_euclid(1000)),
            change_rate: first.and_then(ThemeMembersResponse::theme_change_rate),
            period_return: first.and_then(ThemeMembersResponse::theme_period_return),
            members,
            pages: u32::try_from(self.bodies.len()).unwrap_or(u32::MAX),
            complete,
            skipped,
        };
        JobStep::Done(encode_json(&response))
    }
}
