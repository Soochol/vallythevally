use std::sync::{Arc, Mutex};
use std::time::Duration;

use contract::Broker;
use contract::envelope::BrokerKeyFingerprint;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayCall, GatewayError, GatewayErrorCode, GatewayOutcome, GatewayReply, GatewayRequest, GatewayResponse};
use serde::de::DeserializeOwned;
use server::kiwoom::api::ApiId;
use server::trading::{KisTradingApiId, TradingApiId};

use crate::account::{self, KisBalancePage, KisOpenOrdersPage, KiwoomAccountNumber, KiwoomBalancePage, KiwoomOpenOrdersPage, Unreadable};
use crate::actor::{CallCredential, Route};
use crate::broker::AccountPort;
use crate::cell::Cell;
use crate::lease::LeaseTable;
use crate::outage::Probe;
use crate::limit::{KIS_WINDOW, Priority};
use crate::live::{CallFailure, KisCredentials, Page};
use crate::tenant::TenantCtx;
use crate::audit::AuditSink;
use crate::watch::{AccountSocket, spawn_kis_watch, spawn_kiwoom_watch};

pub const MAX_WINDOW_WAIT_MS: i64 = 3_000;
pub const MAX_RATE_LIMITED: u8 = 3;
pub const MAX_PAGES: usize = 20;

const KIS_BALANCE_QUERY: [(&str, &str); 7] = [("AFHR_FLPR_YN", "N"), ("OFL_YN", ""), ("INQR_DVSN", "02"), ("UNPR_DVSN", "01"), ("FUND_STTL_ICLD_YN", "N"), ("FNCG_AMT_AUTO_RDPT_YN", "N"), ("PRCS_DVSN", "00")];
pub(crate) const KIS_OPEN_ORDERS_QUERY: [(&str, &str); 2] = [("INQR_DVSN_1", "0"), ("INQR_DVSN_2", "0")];

#[derive(Debug, Clone, PartialEq, Eq)]
enum Query {
    Balance,
    Holdings,
    OpenOrders,
    BuyingPower { symbol: contract::SymbolCode, price: u32 },
    Fills,
    FillsRange { from: domain::KstDate, to: domain::KstDate },
}

fn chart_request(code: domain::StockCode, venue: domain::Venue, period: domain::Period, today: domain::KstDate) -> Option<(ApiId, String)> {
    use server::kiwoom::api::{DailyChart, MinuteChart, MonthlyChart, WeeklyChart, YearlyChart};
    let body = |value: Result<String, serde_json::Error>| value.ok();
    Some(match period {
        domain::Period::Day => (ApiId::Ka10081, body(serde_json::to_string(&DailyChart::new(code, venue, today)))?),
        domain::Period::Week => (ApiId::Ka10082, body(serde_json::to_string(&WeeklyChart::new(code, venue, today)))?),
        domain::Period::Month => (ApiId::Ka10083, body(serde_json::to_string(&MonthlyChart::new(code, venue, today)))?),
        domain::Period::Year => (ApiId::Ka10094, body(serde_json::to_string(&YearlyChart::new(code, venue, today)))?),
        domain::Period::Quarter => return None,
        minute => (ApiId::Ka10080, body(serde_json::to_string(&MinuteChart::new(code, venue, minute, today)?))?),
    })
}

fn chart_rows(tr: ApiId, body: &str, period: domain::Period) -> Result<server::kiwoom::wire::ChartRows, Unreadable> {
    use server::kiwoom::wire::{DailyChartResponse, MinuteChartResponse, MonthlyChartResponse, WeeklyChartResponse, YearlyChartResponse, parse_chart};
    let shape = |_| Unreadable("키움 봉 응답 형식");
    match tr {
        ApiId::Ka10081 => parse_chart(serde_json::from_str::<DailyChartResponse>(body).map_err(shape)?, period),
        ApiId::Ka10082 => parse_chart(serde_json::from_str::<WeeklyChartResponse>(body).map_err(shape)?, period),
        ApiId::Ka10083 => parse_chart(serde_json::from_str::<MonthlyChartResponse>(body).map_err(shape)?, period),
        ApiId::Ka10094 => parse_chart(serde_json::from_str::<YearlyChartResponse>(body).map_err(shape)?, period),
        _ => parse_chart(serde_json::from_str::<MinuteChartResponse>(body).map_err(shape)?, period),
    }
    .map_err(|_| Unreadable("키움 봉 값"))
}

async fn bars<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, symbol: &contract::SymbolCode, venue: contract::gateway::BarVenue, period: &str, cursor: Option<&str>) -> Result<GatewayReply, GatewayError> {
    let code = domain::StockCode::parse(symbol.as_str()).map_err(|_| error(GatewayErrorCode::Unsupported))?;
    let period = domain::Period::parse(period).map_err(|_| error(GatewayErrorCode::Unsupported))?;
    let venue = match venue {
        contract::gateway::BarVenue::Combined => domain::Venue::Combined,
        contract::gateway::BarVenue::Krx => domain::Venue::Krx,
        contract::gateway::BarVenue::Nxt => domain::Venue::Nxt,
    };
    let today = domain::KstTime::from_unix((call.now)().div_euclid(1000)).kst_date();
    let (tr, body) = chart_request(code, venue, period, today).ok_or_else(|| error(GatewayErrorCode::Unsupported))?;
    let route = {
        let cell = call.cell.lock().expect("셀 잠금");
        let actor = cell.actor(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
        actor.key_routes().into_iter().find(|(broker, ..)| *broker == contract::Broker::Kiwoom).map(|(_, _, route, _)| route).ok_or_else(|| error(GatewayErrorCode::Unsupported))?
    };
    let CallCredential::Kiwoom { access_token } = &route.credential else { return Err(error(GatewayErrorCode::Unsupported)) };
    let page = call.send_at(Broker::Kiwoom, &route.fingerprint, tr.as_str(), Priority::Background, || port.kiwoom_chart(tr, access_token, &body, cursor)).await?;
    let rows = chart_rows(tr, &page.body, period).map_err(unreadable)?;
    let now = domain::KstTime::from_unix((call.now)().div_euclid(1000));
    let gateway_bar = |bar: &server::kiwoom::wire::KiwoomBar| contract::gateway::GatewayBar { t: bar.bucket.start().unix(), open_centi: bar.ohlcv.open().centi(), high_centi: bar.ohlcv.high().centi(), low_centi: bar.ohlcv.low().centi(), close_centi: bar.ohlcv.close().centi(), volume: bar.ohlcv.volume().0 };
    let (bars, current, unknown_symbol) = match rows {
        server::kiwoom::wire::ChartRows::UnknownSymbol => (Vec::new(), None, true),
        server::kiwoom::wire::ChartRows::Rows(rows) => {
            let (confirmed, open): (Vec<_>, Vec<_>) = rows.iter().partition(|bar| bar.bucket.is_confirmed_at(now));
            (confirmed.into_iter().map(gateway_bar).collect(), cursor.is_none().then(|| open.last().map(|bar| gateway_bar(bar))).flatten(), false)
        }
    };
    Ok(GatewayReply::Bars { bars, current, next: page.next, unknown_symbol })
}

async fn buying_power<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, target: &BrokerAccountRef, symbol: &contract::SymbolCode, price: u32) -> Result<contract::gateway::BuyingPower, GatewayError> {
    match account_query(call, port, target, Query::BuyingPower { symbol: symbol.clone(), price }).await? {
        GatewayReply::BuyingPower { power } => Ok(power),
        _ => Err(error(GatewayErrorCode::Unknown)),
    }
}

fn amend_extra_won(original: &contract::gateway::OpenOrder, price: u32, quantity: u32) -> u64 {
    let reserved = match original.price {
        contract::gateway::OrderPrice::Limit { price } => u64::from(price) * u64::from(original.remaining_quantity),
        _ => 0,
    };
    (u64::from(price) * u64::from(quantity)).saturating_sub(reserved)
}

pub(crate) async fn within_cash<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, command: &contract::gateway::OrderCommand) -> Result<(), GatewayError> {
    use contract::gateway::{OrderCommand, OrderPrice, OrderSide};
    let over = || error(GatewayErrorCode::OverCashLimit);
    match command {
        OrderCommand::Place { target, symbol, side: OrderSide::Buy, price, quantity, .. } => {
            let OrderPrice::Limit { price } = price else { return Err(over()) };
            let power = buying_power(call, port, target, symbol, *price).await?;
            if u64::from(*quantity) <= power.cash_quantity { Ok(()) } else { Err(over()) }
        }
        OrderCommand::Amend { target, symbol, original_order_no, price, quantity } => {
            let GatewayReply::OpenOrders { items } = account_query(call, port, target, Query::OpenOrders).await? else { return Err(error(GatewayErrorCode::Unknown)) };
            let Some(original) = items.iter().find(|open| open.order_no == *original_order_no) else { return Err(error(GatewayErrorCode::BusinessRejected)) };
            if original.side != OrderSide::Buy {
                return Ok(());
            }
            let OrderPrice::Limit { price } = price else { return Err(over()) };
            let extra = amend_extra_won(original, *price, *quantity);
            if extra == 0 {
                return Ok(());
            }
            let power = buying_power(call, port, target, symbol, *price).await?;
            if extra <= power.cash_won { Ok(()) } else { Err(over()) }
        }
        _ => Ok(()),
    }
}

fn fill_range(from: &str, to: &str, now_ms: i64) -> Option<(domain::KstDate, domain::KstDate)> {
    let (from, to) = (domain::KstDate::parse_yyyymmdd(from)?, domain::KstDate::parse_yyyymmdd(to)?);
    let today = domain::KstTime::from_unix(now_ms.div_euclid(1000)).kst_date();
    let span = to.days_since_epoch() - from.days_since_epoch() + 1;
    (from <= to && to <= today && span <= contract::gateway::MAX_FILL_RANGE_DAYS).then_some((from, to))
}

pub(crate) fn error(code: GatewayErrorCode) -> GatewayError {
    GatewayError { code, retry_at_ms: None, manual_action_required: matches!(code, GatewayErrorCode::TokenInvalid | GatewayErrorCode::AuthBlocked) }
}

pub(crate) fn upstream_unavailable(retry_at_ms: i64) -> GatewayError {
    GatewayError { code: GatewayErrorCode::BrokerUnavailable, retry_at_ms: Some(retry_at_ms), manual_action_required: false }
}

pub(crate) fn unreadable(reason: Unreadable) -> GatewayError {
    tracing::warn!(reason = reason.0, "증권사 응답을 읽지 못했다");
    error(GatewayErrorCode::BrokerUnavailable)
}

pub(crate) struct Call<'a, L: LeaseTable> {
    pub cell: &'a Mutex<Cell<L>>,
    pub ctx: &'a TenantCtx,
    pub now: &'a (dyn Fn() -> i64 + Send + Sync),
}

impl<L: LeaseTable> Call<'_, L> {
    pub(crate) async fn admit(&self, fingerprint: &BrokerKeyFingerprint, window: &str, priority: Priority) -> Result<(), GatewayError> {
        loop {
            let now = (self.now)();
            let ready = {
                let mut cell = self.cell.lock().expect("셀 잠금");
                let limits = cell.actor_mut(self.ctx).and_then(|actor| actor.limits_mut(fingerprint)).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
                limits.try_send(window, priority, now)
            };
            match ready {
                Ok(()) => return Ok(()),
                Err(at) if at - now > MAX_WINDOW_WAIT_MS => return Err(GatewayError { code: GatewayErrorCode::RateLimited, retry_at_ms: Some(at), manual_action_required: false }),
                Err(at) => tokio::time::sleep(Duration::from_millis(u64::try_from(at - now).unwrap_or(0))).await,
            }
        }
    }

    pub(crate) fn held(&self, fingerprint: &BrokerKeyFingerprint, window: &str, allowance: Option<u32>) {
        let now = (self.now)();
        let mut cell = self.cell.lock().expect("셀 잠금");
        if let Some(limits) = cell.actor_mut(self.ctx).and_then(|actor| actor.limits_mut(fingerprint)) {
            limits.rate_limited(window, now);
            if let Some(allowance) = allowance {
                limits.set_limit(window, allowance);
            }
        }
    }

    pub(crate) fn upstream_up(&self) {
        self.cell.lock().expect("셀 잠금").kiwoom_up((self.now)());
    }

    pub(crate) fn upstream_down(&self) -> GatewayError {
        upstream_unavailable(self.cell.lock().expect("셀 잠금").kiwoom_down((self.now)()))
    }

    pub(crate) fn upstream_blocked(&self) -> Option<GatewayError> {
        self.cell.lock().expect("셀 잠금").kiwoom_closed_until((self.now)()).map(upstream_unavailable)
    }

    fn permit_upstream(&self) -> Result<ProbeSlot<'_, L>, GatewayError> {
        let probe = self.cell.lock().expect("셀 잠금").kiwoom_permit((self.now)()).map_err(upstream_unavailable)?;
        Ok(ProbeSlot { cell: self.cell, probe })
    }

    async fn send<F, Fut>(&self, broker: Broker, fingerprint: &BrokerKeyFingerprint, window: &str, send: F) -> Result<Page, GatewayError>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<Page, CallFailure>>,
    {
        self.send_at(broker, fingerprint, window, Priority::Screen, send).await
    }

    async fn send_at<F, Fut>(&self, broker: Broker, fingerprint: &BrokerKeyFingerprint, window: &str, priority: Priority, mut send: F) -> Result<Page, GatewayError>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<Page, CallFailure>>,
    {
        let guards_upstream = broker == Broker::Kiwoom;
        let mut slot = if guards_upstream { Some(self.permit_upstream()?) } else { None };
        let mut limited = 0u8;
        loop {
            self.admit(fingerprint, window, priority).await?;
            match send().await {
                Ok(page) => {
                    if let Some(slot) = slot.take() {
                        slot.answered(self);
                    }
                    return Ok(page);
                }
                Err(CallFailure::UpstreamDown) => {
                    if let Some(slot) = slot.take() {
                        slot.settled();
                    }
                    return Err(self.upstream_down());
                }
                Err(CallFailure::RateLimited { allowance }) => {
                    if let Some(slot) = slot.take() {
                        slot.answered(self);
                    }
                    limited += 1;
                    tracing::warn!(window, limited, "증권사가 한도 초과로 답했다");
                    self.held(fingerprint, window, allowance);
                    if limited >= MAX_RATE_LIMITED {
                        return Err(error(GatewayErrorCode::RateLimited));
                    }
                }
                Err(CallFailure::Refused(code)) => {
                    if let Some(slot) = slot.take() {
                        slot.answered(self);
                    }
                    return Err(error(code));
                }
                Err(CallFailure::Lost) => return Err(error(GatewayErrorCode::BrokerUnavailable)),
            }
        }
    }
}

struct ProbeSlot<'a, L: LeaseTable> {
    cell: &'a Mutex<Cell<L>>,
    probe: Option<Probe>,
}

impl<L: LeaseTable> ProbeSlot<'_, L> {
    fn answered(mut self, call: &Call<'_, L>) {
        self.probe = None;
        call.upstream_up();
    }

    fn settled(mut self) {
        self.probe = None;
    }
}

impl<L: LeaseTable> Drop for ProbeSlot<'_, L> {
    fn drop(&mut self) {
        if let Some(probe) = self.probe.take() {
            self.cell.lock().expect("셀 잠금").kiwoom_abandon(probe);
        }
    }
}

pub(crate) async fn kiwoom_pages<L: LeaseTable, P: AccountPort, T: DeserializeOwned>(call: &Call<'_, L>, port: &P, route: &Route, tr: TradingApiId, body: &str) -> Result<Vec<T>, GatewayError> {
    kiwoom_read(call, port, route, tr, body, Pages::All).await
}

async fn kiwoom_first<L: LeaseTable, P: AccountPort, T: DeserializeOwned>(call: &Call<'_, L>, port: &P, route: &Route, tr: TradingApiId, body: &str) -> Result<T, GatewayError> {
    kiwoom_read(call, port, route, tr, body, Pages::First).await?.pop().ok_or_else(|| unreadable(Unreadable("빈 응답")))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pages {
    All,
    First,
}

async fn kiwoom_read<L: LeaseTable, P: AccountPort, T: DeserializeOwned>(call: &Call<'_, L>, port: &P, route: &Route, tr: TradingApiId, body: &str, wanted: Pages) -> Result<Vec<T>, GatewayError> {
    let CallCredential::Kiwoom { access_token } = &route.credential else { return Err(error(GatewayErrorCode::Unknown)) };
    let mut pages = Vec::new();
    let mut next: Option<String> = None;
    let mut seen = std::collections::HashSet::new();
    for _ in 0..MAX_PAGES {
        let page = call.send(Broker::Kiwoom, &route.fingerprint, tr.as_str(), || port.kiwoom_call(tr, access_token, body, next.as_deref())).await?;
        pages.push(serde_json::from_str::<T>(&page.body).map_err(|_| unreadable(Unreadable("키움 응답 형식")))?);
        if wanted == Pages::First {
            return Ok(pages);
        }
        match page.next {
            Some(key) if seen.insert(key.clone()) => next = Some(key),
            Some(_) => return Err(unreadable(Unreadable("연속조회 키 반복"))),
            None => return Ok(pages),
        }
    }
    Err(unreadable(Unreadable("연속조회 페이지 수 초과")))
}

pub(crate) trait KisPaged: DeserializeOwned {
    fn continuation(&self) -> (String, String);
}

impl KisPaged for KisBalancePage {
    fn continuation(&self) -> (String, String) {
        (self.ctx_area_fk100.clone(), self.ctx_area_nk100.clone())
    }
}

impl KisPaged for account::KisFillsPage {
    fn continuation(&self) -> (String, String) {
        (self.ctx_area_fk100.clone(), self.ctx_area_nk100.clone())
    }
}

impl KisPaged for account::KisBuyingPage {
    fn continuation(&self) -> (String, String) {
        (String::new(), String::new())
    }
}

impl KisPaged for KisOpenOrdersPage {
    fn continuation(&self) -> (String, String) {
        (self.ctx_area_fk100.clone(), self.ctx_area_nk100.clone())
    }
}

pub(crate) async fn kis_pages<L: LeaseTable, P: AccountPort, T: KisPaged>(call: &Call<'_, L>, port: &P, route: &Route, api: KisTradingApiId, target: &BrokerAccountRef, fixed: &[(&'static str, &str)]) -> Result<Vec<T>, GatewayError> {
    kis_read(call, port, route, api, target, fixed, Pages::All).await
}

async fn kis_first<L: LeaseTable, P: AccountPort, T: KisPaged>(call: &Call<'_, L>, port: &P, route: &Route, api: KisTradingApiId, target: &BrokerAccountRef, fixed: &[(&'static str, &str)]) -> Result<T, GatewayError> {
    kis_read(call, port, route, api, target, fixed, Pages::First).await?.pop().ok_or_else(|| unreadable(Unreadable("빈 응답")))
}

async fn kis_read<L: LeaseTable, P: AccountPort, T: KisPaged>(call: &Call<'_, L>, port: &P, route: &Route, api: KisTradingApiId, target: &BrokerAccountRef, fixed: &[(&'static str, &str)], wanted: Pages) -> Result<Vec<T>, GatewayError> {
    let CallCredential::Kis { app_key, app_secret, access_token, .. } = &route.credential else { return Err(error(GatewayErrorCode::Unknown)) };
    let parts = account::kis_account_parts(&target.broker_account).map_err(|_| error(GatewayErrorCode::UnknownBrokerAccount))?;
    let credentials = KisCredentials { app_key, app_secret, access_token };
    let mut pages: Vec<T> = Vec::new();
    let mut context = (String::new(), String::new());
    let mut seen = std::collections::HashSet::new();
    for index in 0..MAX_PAGES {
        let mut query: Vec<(&'static str, String)> = vec![("CANO", parts.cano.clone()), ("ACNT_PRDT_CD", parts.product.clone())];
        query.extend(fixed.iter().map(|(k, v)| (*k, (*v).to_owned())));
        query.extend([("CTX_AREA_FK100", context.0.clone()), ("CTX_AREA_NK100", context.1.clone())]);
        let page = call.send(Broker::Kis, &route.fingerprint, KIS_WINDOW, || port.kis_call(api, credentials, query.clone(), index > 0)).await?;
        let parsed: T = serde_json::from_str(&page.body).map_err(|_| unreadable(Unreadable("한투 응답 형식")))?;
        let next = parsed.continuation();
        pages.push(parsed);
        if page.next.is_none() || wanted == Pages::First {
            return Ok(pages);
        }
        if !seen.insert(next.clone()) {
            return Err(unreadable(Unreadable("연속조회 키 반복")));
        }
        context = next;
    }
    Err(unreadable(Unreadable("연속조회 페이지 수 초과")))
}

pub(crate) async fn kiwoom_serves<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef) -> Result<bool, GatewayError> {
    if route.verified.is_some() {
        return Ok(true);
    }
    let pages: Vec<KiwoomAccountNumber> = kiwoom_pages(call, port, route, TradingApiId::Ka00001, account::KIWOOM_ACCOUNT_NUMBER_BODY).await?;
    let account = pages.first().ok_or_else(|| unreadable(Unreadable("빈 응답")))?.account().map_err(unreadable)?;
    let matches = crate::actor::same_account(&account, &target.broker_account);
    if let Some(actor) = call.cell.lock().expect("셀 잠금").actor_mut(call.ctx) {
        actor.verify(&route.fingerprint, if matches { target.broker_account.clone() } else { account });
    }
    Ok(matches)
}

async fn kiwoom_query<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, query: Query) -> Result<Option<GatewayReply>, GatewayError> {
    if !kiwoom_serves(call, port, route, target).await? {
        return Ok(None);
    }
    let now = (call.now)();
    let reply = match query {
        Query::Balance => GatewayReply::Balance { balance: account::kiwoom_balance(&kiwoom_pages::<L, P, KiwoomBalancePage>(call, port, route, TradingApiId::Kt00018, account::KIWOOM_BALANCE_BODY).await?).map_err(unreadable)? },
        Query::Holdings => GatewayReply::Holdings { items: account::kiwoom_holdings(&kiwoom_pages::<L, P, KiwoomBalancePage>(call, port, route, TradingApiId::Kt00018, account::KIWOOM_BALANCE_BODY).await?).map_err(unreadable)? },
        Query::OpenOrders => GatewayReply::OpenOrders { items: account::kiwoom_open_orders(&kiwoom_pages::<L, P, KiwoomOpenOrdersPage>(call, port, route, TradingApiId::Ka10075, account::KIWOOM_OPEN_ORDERS_BODY).await?, &target.broker_account, now).map_err(unreadable)? },
        Query::BuyingPower { symbol, price } => {
            let page: account::KiwoomBuyingPage = kiwoom_first(call, port, route, TradingApiId::Kt00011, &account::kiwoom_buying_power_body(&symbol, price)).await?;
            GatewayReply::BuyingPower { power: account::kiwoom_buying_power(&page).map_err(unreadable)? }
        }
        Query::Fills => GatewayReply::Fills { items: account::kiwoom_fills(&kiwoom_pages::<L, P, account::KiwoomFillsPage>(call, port, route, TradingApiId::Kt00007, &account::kiwoom_fills_body(&account::kst_day_text(now))).await?, now).map_err(unreadable)? },
        Query::FillsRange { from, to } => {
            let mut days = Vec::new();
            let mut day = from;
            while day <= to {
                if !matches!(day.weekday(), domain::Weekday::Sat | domain::Weekday::Sun) {
                    let pages = match kiwoom_pages::<L, P, account::KiwoomFillsPage>(call, port, route, TradingApiId::Kt00007, &account::kiwoom_fills_body(&day.yyyymmdd())).await {
                        Ok(pages) => pages,
                        Err(failure) if failure.code == GatewayErrorCode::BusinessRejected => {
                            tracing::info!(day = %day.yyyymmdd(), "증권사가 이 날의 체결 조회를 거절해 그날을 건너뛴다");
                            day = day.add_days(1);
                            continue;
                        }
                        Err(failure) => return Err(failure),
                    };
                    let items = account::kiwoom_fills(&pages, account::kst_noon_ms(day)).map_err(unreadable)?;
                    if !items.is_empty() {
                        days.push(contract::gateway::FillDay { day: day.yyyymmdd(), items });
                    }
                }
                day = day.add_days(1);
            }
            GatewayReply::FillsRange { days }
        }
    };
    Ok(Some(reply))
}

async fn kis_query<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, query: Query) -> Result<Option<GatewayReply>, GatewayError> {
    let now = (call.now)();
    let result = match query {
        Query::Balance => kis_pages::<L, P, KisBalancePage>(call, port, route, KisTradingApiId::Balance, target, &KIS_BALANCE_QUERY).await.and_then(|pages| account::kis_balance(&pages).map(|balance| GatewayReply::Balance { balance }).map_err(unreadable)),
        Query::Holdings => kis_pages::<L, P, KisBalancePage>(call, port, route, KisTradingApiId::Balance, target, &KIS_BALANCE_QUERY).await.and_then(|pages| account::kis_holdings(&pages).map(|items| GatewayReply::Holdings { items }).map_err(unreadable)),
        Query::OpenOrders => kis_pages::<L, P, KisOpenOrdersPage>(call, port, route, KisTradingApiId::Revisable, target, &KIS_OPEN_ORDERS_QUERY).await.and_then(|pages| account::kis_open_orders(&pages, now).map(|items| GatewayReply::OpenOrders { items }).map_err(unreadable)),
        Query::BuyingPower { symbol, price } => {
            let price = price.to_string();
            let fixed = [("PDNO", symbol.as_str()), ("ORD_UNPR", price.as_str()), ("ORD_DVSN", account::KIS_BUYABLE_ORDER_KIND), ("CMA_EVLU_AMT_ICLD_YN", "N"), ("OVRS_ICLD_YN", "N")];
            kis_first::<L, P, account::KisBuyingPage>(call, port, route, KisTradingApiId::Buyable, target, &fixed).await.and_then(|page| account::kis_buying_power(&page).map(|power| GatewayReply::BuyingPower { power }).map_err(unreadable))
        }
        Query::FillsRange { from, to } => {
            let only_day = (from == to).then_some(from);
            let (from, to) = (from.yyyymmdd(), to.yyyymmdd());
            let fixed = [("INQR_STRT_DT", from.as_str()), ("INQR_END_DT", to.as_str()), ("SLL_BUY_DVSN_CD", "00"), ("PDNO", ""), ("CCLD_DVSN", "01"), ("INQR_DVSN", "00"), ("INQR_DVSN_3", "00"), ("ORD_GNO_BRNO", ""), ("ODNO", ""), ("INQR_DVSN_1", ""), ("EXCG_ID_DVSN_CD", "ALL")];
            kis_pages::<L, P, account::KisFillsPage>(call, port, route, KisTradingApiId::DailyFills, target, &fixed).await.and_then(|pages| account::kis_fill_days(&pages, only_day).map(|days| GatewayReply::FillsRange { days }).map_err(unreadable))
        }
        Query::Fills => {
            let today = account::kst_day_text(now);
            let fixed = [("INQR_STRT_DT", today.as_str()), ("INQR_END_DT", today.as_str()), ("SLL_BUY_DVSN_CD", "00"), ("PDNO", ""), ("CCLD_DVSN", "01"), ("INQR_DVSN", "00"), ("INQR_DVSN_3", "00"), ("ORD_GNO_BRNO", ""), ("ODNO", ""), ("INQR_DVSN_1", ""), ("EXCG_ID_DVSN_CD", "ALL")];
            kis_pages::<L, P, account::KisFillsPage>(call, port, route, KisTradingApiId::DailyFills, target, &fixed).await.and_then(|pages| account::kis_fills(&pages, now).map(|items| GatewayReply::Fills { items }).map_err(unreadable))
        }
    };
    match result {
        Ok(reply) => {
            if route.verified.is_none()
                && let Some(actor) = call.cell.lock().expect("셀 잠금").actor_mut(call.ctx)
            {
                actor.verify(&route.fingerprint, target.broker_account.clone());
            }
            Ok(Some(reply))
        }
        Err(failure) => Err(failure),
    }
}

async fn account_query<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, target: &BrokerAccountRef, query: Query) -> Result<GatewayReply, GatewayError> {
    let routes = call.cell.lock().expect("셀 잠금").actor(call.ctx).map(|actor| actor.routes(target)).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
    let mut last = None;
    for route in &routes {
        let reply = match target.broker {
            Broker::Kiwoom => kiwoom_query(call, port, route, target, query.clone()).await,
            Broker::Kis => kis_query(call, port, route, target, query.clone()).await,
        };
        match reply {
            Ok(Some(reply)) => return Ok(reply),
            Ok(None) => {}
            Err(failure) if route.verified.is_none() => last = Some(failure),
            Err(failure) => return Err(failure),
        }
    }
    Err(last.unwrap_or_else(|| error(GatewayErrorCode::UnknownBrokerAccount)))
}

async fn watch_kis<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, socket: &Arc<dyn AccountSocket>, target: &BrokerAccountRef) -> Result<GatewayReply, GatewayError> {
    let routes = call.cell.lock().expect("셀 잠금").actor(call.ctx).map(|actor| actor.routes(target)).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
    let single = routes.len() == 1;
    let Some((route, hts_id)) = routes.iter().filter(|route| route.verified.is_some() || single).find_map(|route| match &route.credential {
        CallCredential::Kis { hts_id: Some(hts_id), .. } => Some((route, hts_id.clone())),
        _ => None,
    }) else {
        return Err(error(GatewayErrorCode::InvalidKeys));
    };
    let CallCredential::Kis { app_key, app_secret, .. } = &route.credential else { return Err(error(GatewayErrorCode::Unknown)) };
    if call.cell.lock().expect("셀 잠금").actor_mut(call.ctx).is_some_and(|actor| actor.watching(target)) {
        return Ok(GatewayReply::Done);
    }
    let approval = port.kis_approval(app_key, app_secret).await.map_err(|failure| error(failure.code()))?;
    let mut cell = call.cell.lock().expect("셀 잠금");
    let current = cell.actor(call.ctx).is_some_and(|actor| actor.kis_credentials(&route.fingerprint).is_some_and(|(key, _, _)| key.expose() == app_key.expose()));
    if !current {
        return Err(error(GatewayErrorCode::NotConnected));
    }
    let events = cell.events_of(call.ctx.account());
    let actor = cell.actor_mut(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
    if !actor.watching(target) {
        actor.add_watch(target.clone(), spawn_kis_watch(socket.clone(), approval, hts_id, target.clone(), events));
    }
    Ok(GatewayReply::Done)
}

async fn watch<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, socket: &Arc<dyn AccountSocket>, target: &BrokerAccountRef) -> Result<GatewayReply, GatewayError> {
    if target.broker == Broker::Kis {
        return watch_kis(call, port, socket, target).await;
    }
    let routes = call.cell.lock().expect("셀 잠금").actor(call.ctx).map(|actor| actor.routes(target)).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
    let mut last = None;
    for route in &routes {
        match kiwoom_serves(call, port, route, target).await {
            Ok(true) => {}
            Ok(false) => continue,
            Err(failure) => {
                last = Some(failure);
                continue;
            }
        }
        let CallCredential::Kiwoom { access_token } = &route.credential else { continue };
        let mut cell = call.cell.lock().expect("셀 잠금");
        let current = cell.actor(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?.access_token(&route.fingerprint).is_some_and(|token| token.expose() == access_token.expose());
        if !current {
            return Err(error(GatewayErrorCode::NotConnected));
        }
        let events = cell.events_of(call.ctx.account());
        let actor = cell.actor_mut(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
        if !actor.watching(target) {
            actor.add_watch(target.clone(), spawn_kiwoom_watch(socket.clone(), access_token.clone(), target.clone(), events));
        }
        return Ok(GatewayReply::Done);
    }
    Err(last.unwrap_or_else(|| error(GatewayErrorCode::UnknownBrokerAccount)))
}

async fn kiwoom_account_of<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route) -> Result<BrokerAccountNo, GatewayError> {
    let pages: Vec<KiwoomAccountNumber> = kiwoom_pages(call, port, route, TradingApiId::Ka00001, account::KIWOOM_ACCOUNT_NUMBER_BODY).await?;
    let account = pages.first().ok_or_else(|| unreadable(Unreadable("빈 응답")))?.account().map_err(unreadable)?;
    if let Some(actor) = call.cell.lock().expect("셀 잠금").actor_mut(call.ctx) {
        actor.verify(&route.fingerprint, account.clone());
    }
    Ok(account)
}

async fn accounts<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P) -> Result<GatewayReply, GatewayError> {
    let (keys, order_switch) = {
        let cell = call.cell.lock().expect("셀 잠금");
        let actor = cell.actor(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
        (actor.key_routes(), actor.order_switch())
    };
    let mut items = Vec::new();
    let mut failure = None;
    for (broker, label, route, claimed) in keys {
        let account = match (&route.verified, broker) {
            (Some(account), _) => Some(account.clone()),
            (None, Broker::Kiwoom) => match kiwoom_account_of(call, port, &route).await {
                Ok(account) => Some(account),
                Err(error) => {
                    tracing::warn!(code = ?error.code, "키움 키 하나의 계좌번호를 알지 못해 목록에서 뺐다");
                    failure = Some(error);
                    None
                }
            },
            (None, Broker::Kis) => claimed,
        };
        if let Some(account) = account {
            items.push(contract::gateway::GatewayAccount { target: BrokerAccountRef { broker, broker_account: account }, label, capabilities: broker.profile().trading });
        }
    }
    if let (true, Some(error)) = (items.is_empty(), failure) {
        return Err(error);
    }
    Ok(GatewayReply::Accounts { items, order_switch })
}

pub async fn handle<L: LeaseTable, P: AccountPort>(cell: &Mutex<Cell<L>>, port: &P, socket: &Arc<dyn AccountSocket>, audit: &dyn AuditSink, ctx: &TenantCtx, request: GatewayRequest, now: &(dyn Fn() -> i64 + Send + Sync)) -> GatewayResponse {
    let id = request.id;
    let call = Call { cell, ctx, now };
    let outcome = |result: Result<GatewayReply, GatewayError>| match result {
        Ok(reply) => GatewayOutcome::Ok { reply },
        Err(error) => GatewayOutcome::Err { error },
    };
    match &request.call {
        GatewayCall::Order { order, cash_only } => return GatewayResponse { id, outcome: outcome(crate::order::place(&call, port, audit, order, *cash_only).await) },
        GatewayCall::Accounts => return GatewayResponse { id, outcome: outcome(accounts(&call, port).await) },
        GatewayCall::Bars { symbol, venue, period, cursor } => return GatewayResponse { id, outcome: outcome(bars(&call, port, symbol, *venue, period, cursor.as_deref()).await) },
        GatewayCall::OrderSwitch { switch } => return GatewayResponse { id, outcome: outcome(crate::order::switch(&call, audit, switch).await) },
        GatewayCall::WatchAccount { target } => {
            let outcome = match watch(&call, port, socket, target).await {
                Ok(reply) => GatewayOutcome::Ok { reply },
                Err(error) => GatewayOutcome::Err { error },
            };
            return GatewayResponse { id, outcome };
        }
        GatewayCall::UnwatchAccount { target } => {
            let removed = cell.lock().expect("셀 잠금").actor_mut(ctx).map(|actor| actor.remove_watch(target));
            let outcome = match removed {
                Some(_) => GatewayOutcome::Ok { reply: GatewayReply::Done },
                None => GatewayOutcome::Err { error: error(GatewayErrorCode::NotConnected) },
            };
            return GatewayResponse { id, outcome };
        }
        _ => {}
    }
    let query = match &request.call {
        GatewayCall::Balance { target } => Some((target.clone(), Query::Balance)),
        GatewayCall::Holdings { target } => Some((target.clone(), Query::Holdings)),
        GatewayCall::OpenOrders { target } => Some((target.clone(), Query::OpenOrders)),
        GatewayCall::BuyingPower { target, symbol, price } => Some((target.clone(), Query::BuyingPower { symbol: symbol.clone(), price: *price })),
        GatewayCall::Fills { target } => Some((target.clone(), Query::Fills)),
        GatewayCall::FillsRange { target, from, to } => match fill_range(from, to, now()) {
            Some((from, to)) => Some((target.clone(), Query::FillsRange { from, to })),
            None => return GatewayResponse { id, outcome: GatewayOutcome::Err { error: error(GatewayErrorCode::Unsupported) } },
        },
        _ => None,
    };
    let Some((target, query)) = query else { return cell.lock().expect("셀 잠금").handle(ctx, request) };
    let outcome = match account_query(&call, port, &target, query).await {
        Ok(reply) => GatewayOutcome::Ok { reply },
        Err(error) => GatewayOutcome::Err { error },
    };
    GatewayResponse { id, outcome }
}
