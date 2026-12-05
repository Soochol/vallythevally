use std::sync::Arc;

use contract::Broker;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint, BrokerToken};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, BrokerRefusal, GatewayError, GatewayErrorCode, GatewayReply, OrderCommand, OrderPrice, OrderSide};
use contract::secret::SecretText;
use serde::de::DeserializeOwned;
use serde_json::json;
use server::config::Secret;
use server::kiwoom::api::{ApiId, Endpoint};
use server::kiwoom::error::{Category as KiwoomCategory, CodeKey, judge};
use server::kiwoom::rest::ContKey;
use server::kiwoom::transport::HttpRequest as KiwoomRequest;
use server::kiwoom::wire::{AccountKind, KiwoomBar, RealItem, TokenResponse, WsControl, WsFrame, account_reg_message, login_message, parse_ws_frame};
use server::trading::TradingApiId;
use tokio::sync::broadcast;

use super::{BarRequest, BrokerAdapter, CallSession, Pages, Query, Sent, Session, ack_of, kst_unix, origin_of, refused, venue_code, write};
use crate::account::{self, KiwoomAccountNumber, KiwoomBalancePage, KiwoomOpenOrdersPage, Unreadable};
use crate::actor::{KeySlot, Route};
use crate::broker::{AccountPort, BrokerFailure, IssuedToken};
use crate::desk::{Call, MAX_PAGES, error, unreadable};
use crate::lease::{LeaseKey, LeaseTable};
use crate::limit::{Priority, RateWindows};
use crate::live::{CallFailure, Page, Transports};
use crate::proof::KeyDigest;
use crate::watch::{ACK_TIMEOUT, AccountLink, AccountSocket, Ended, IDLE_TIMEOUT, RECONNECT_DELAYS, WatchTask};

const KIWOOM_LIMIT: &str = "0";
const KIWOOM_MARKET: &str = "3";
const KIWOOM_BEST_LIMIT: &str = "6";

#[derive(Debug, Clone, Copy)]
pub(crate) struct KiwoomAdapter;

pub fn kiwoom_code(category: KiwoomCategory) -> GatewayErrorCode {
    match category {
        KiwoomCategory::RateLimit => GatewayErrorCode::RateLimited,
        KiwoomCategory::TokenInvalid => GatewayErrorCode::TokenInvalid,
        KiwoomCategory::AuthBlocked => GatewayErrorCode::AuthBlocked,
        KiwoomCategory::AuthIndeterminate => GatewayErrorCode::AuthUncertain,
        KiwoomCategory::BusinessRejected => GatewayErrorCode::BusinessRejected,
        KiwoomCategory::Unsupported => GatewayErrorCode::Unsupported,
        KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::UpstreamDown => GatewayErrorCode::BrokerUnavailable,
        _ => GatewayErrorCode::Unknown,
    }
}

pub fn kiwoom_refusal(failure: &server::kiwoom::error::Failure) -> Option<BrokerRefusal> {
    match failure.category() {
        KiwoomCategory::AuthBlocked if failure.detail() == Some(CodeKey::Rest(8050)) => Some(BrokerRefusal::IpNotRegistered),
        KiwoomCategory::AuthBlocked => Some(BrokerRefusal::KeyRejected),
        KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::UpstreamDown => Some(BrokerRefusal::BrokerDown),
        _ if failure.http_status().is_some_and(|status| status >= 500) => Some(BrokerRefusal::BrokerDown),
        _ => None,
    }
}

fn is_maintenance_reply(failure: &server::kiwoom::error::Failure, status: u16, body: &str) -> bool {
    let body = body.trim_start();
    match failure.category() {
        KiwoomCategory::UpstreamDown => true,
        KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::Unknown => matches!(status, 502..=504) || body.is_empty() || body.starts_with('<'),
        _ => false,
    }
}

impl Transports {
    pub(crate) async fn issue_kiwoom(&self, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        let body = serde_json::json!({ "grant_type": "client_credentials", "appkey": key.app_key.expose(), "secretkey": key.app_secret.expose() }).to_string();
        let request = KiwoomRequest { api_id: Endpoint::ISSUE, token: None, cont: None, body: Secret::new(body) };
        let response = self.kiwoom.send(request).await.map_err(|_| BrokerFailure::Unavailable)?;
        if let Err(failure) = judge(Endpoint::ISSUE, response.status, &response.body) {
            if is_maintenance_reply(&failure, response.status, &response.body) {
                return Err(BrokerFailure::UpstreamDown);
            }
            let code = if failure.category() == KiwoomCategory::Unknown && failure.http_status().is_some_and(|status| status >= 500) {
                GatewayErrorCode::BrokerUnavailable
            } else {
                kiwoom_code(failure.category())
            };
            return Err(BrokerFailure::Rejected { code, refusal: kiwoom_refusal(&failure) });
        }
        let parsed: TokenResponse = serde_json::from_str(&response.body).map_err(|_| BrokerFailure::Unavailable)?;
        let expires_at = kst_unix(&parsed.expires_dt).ok_or(BrokerFailure::Unavailable)?;
        if parsed.token.is_empty() {
            return Err(BrokerFailure::Unavailable);
        }
        Ok(IssuedToken { access_token: SecretText::new(parsed.token), approval_key: None, expires_at })
    }

    pub async fn send_kiwoom(&self, tr: TradingApiId, token: &SecretText, body: &str, next: Option<&str>) -> Result<Page, CallFailure> {
        self.send_kiwoom_to(Endpoint::Trading(tr), token, body, next).await
    }

    pub async fn send_kiwoom_to(&self, endpoint: Endpoint, token: &SecretText, body: &str, next: Option<&str>) -> Result<Page, CallFailure> {
        let request = KiwoomRequest { api_id: endpoint, token: Some(Secret::new(token.expose().to_owned())), cont: next.map(ContKey::new), body: Secret::new(body.to_owned()) };
        let response = self.kiwoom.send(request).await.map_err(|_| CallFailure::Lost)?;
        match judge(endpoint, response.status, &response.body) {
            Ok(_) => Ok(Page { body: response.body, next: response.next_key.filter(|key| !key.is_empty()) }),
            Err(failure) if failure.category() == KiwoomCategory::RateLimit => Err(CallFailure::RateLimited { allowance: failure.rate_allowance() }),
            Err(failure) if is_maintenance_reply(&failure, response.status, &response.body) => Err(CallFailure::UpstreamDown),
            Err(failure) if matches!(failure.category(), KiwoomCategory::Transient | KiwoomCategory::Protocol | KiwoomCategory::Unknown) => Err(CallFailure::Lost),
            Err(failure) => Err(CallFailure::Refused(kiwoom_code(failure.category()))),
        }
    }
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

pub(crate) async fn kiwoom_pages<L: LeaseTable, P: AccountPort, T: DeserializeOwned>(call: &Call<'_, L>, port: &P, route: &Route, tr: TradingApiId, body: &str) -> Result<Vec<T>, GatewayError> {
    kiwoom_read(call, port, route, tr, body, Pages::All).await
}

async fn kiwoom_first<L: LeaseTable, P: AccountPort, T: DeserializeOwned>(call: &Call<'_, L>, port: &P, route: &Route, tr: TradingApiId, body: &str) -> Result<T, GatewayError> {
    kiwoom_read(call, port, route, tr, body, Pages::First).await?.pop().ok_or_else(|| unreadable(Unreadable("빈 응답")))
}

async fn kiwoom_read<L: LeaseTable, P: AccountPort, T: DeserializeOwned>(call: &Call<'_, L>, port: &P, route: &Route, tr: TradingApiId, body: &str, wanted: Pages) -> Result<Vec<T>, GatewayError> {
    let CallSession::Kiwoom { access_token } = &route.session else { return Err(error(GatewayErrorCode::Unknown)) };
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

async fn kiwoom_serves<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef) -> Result<bool, GatewayError> {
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

async fn kiwoom_account_of<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route) -> Result<BrokerAccountNo, GatewayError> {
    let pages: Vec<KiwoomAccountNumber> = kiwoom_pages(call, port, route, TradingApiId::Ka00001, account::KIWOOM_ACCOUNT_NUMBER_BODY).await?;
    let account = pages.first().ok_or_else(|| unreadable(Unreadable("빈 응답")))?.account().map_err(unreadable)?;
    if let Some(actor) = call.cell.lock().expect("셀 잠금").actor_mut(call.ctx) {
        actor.verify(&route.fingerprint, account.clone());
    }
    Ok(account)
}

async fn kiwoom_execute<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route, command: &OrderCommand) -> Result<Sent, Sent> {
    let CallSession::Kiwoom { access_token } = &route.session else { return Err(refused(GatewayErrorCode::Unknown)) };
    let (tr, body) = match command {
        OrderCommand::Place { symbol, side, venue, price, quantity, .. } => {
            let (trade_type, unit_price) = match price {
                OrderPrice::Limit { price } => (KIWOOM_LIMIT, price.to_string()),
                OrderPrice::Market => (KIWOOM_MARKET, String::new()),
                OrderPrice::BestLimit => (KIWOOM_BEST_LIMIT, String::new()),
            };
            let tr = if *side == OrderSide::Buy { TradingApiId::Kt10000 } else { TradingApiId::Kt10001 };
            (tr, json!({ "dmst_stex_tp": venue_code(*venue), "stk_cd": symbol.as_str(), "ord_qty": quantity.to_string(), "ord_uv": unit_price, "trde_tp": trade_type }))
        }
        OrderCommand::Amend { symbol, original_order_no, price, quantity, .. } => {
            let OrderPrice::Limit { price } = price else { return Err(refused(GatewayErrorCode::Unsupported)) };
            let pages: Vec<KiwoomOpenOrdersPage> = kiwoom_pages(call, port, route, TradingApiId::Ka10075, account::KIWOOM_OPEN_ORDERS_BODY).await.map_err(Sent::Refused)?;
            let origin = origin_of(account::kiwoom_order_origins(&pages).map_err(|reason| Sent::Refused(unreadable(reason)))?, original_order_no)?;
            (TradingApiId::Kt10002, json!({ "dmst_stex_tp": origin.route, "orig_ord_no": origin.order_no.as_str(), "stk_cd": symbol.as_str(), "mdfy_qty": quantity.to_string(), "mdfy_uv": price.to_string() }))
        }
        OrderCommand::Cancel { symbol, original_order_no, quantity, .. } => {
            let pages: Vec<KiwoomOpenOrdersPage> = kiwoom_pages(call, port, route, TradingApiId::Ka10075, account::KIWOOM_OPEN_ORDERS_BODY).await.map_err(Sent::Refused)?;
            let origin = origin_of(account::kiwoom_order_origins(&pages).map_err(|reason| Sent::Refused(unreadable(reason)))?, original_order_no)?;
            (TradingApiId::Kt10003, json!({ "dmst_stex_tp": origin.route, "orig_ord_no": origin.order_no.as_str(), "stk_cd": symbol.as_str(), "cncl_qty": quantity.unwrap_or(origin.remaining).to_string() }))
        }
    };
    let body = body.to_string();
    let page = write(call, route, tr.as_str(), || port.kiwoom_call(tr, access_token, &body, None)).await?;
    Ok(ack_of::<account::KiwoomOrderAck>(&page, account::KiwoomOrderAck::order_no))
}


fn same_account_text(text: &str, target: &BrokerAccountRef) -> bool {
    text.trim().replace('-', "") == target.broker_account.as_str().replace('-', "")
}

fn update_of(event: &server::kiwoom::wire::AccountEvent) -> contract::gateway::AccountUpdate {
    use contract::gateway::{AccountUpdate, OrderNo};
    match event.kind {
        AccountKind::Balance => AccountUpdate::BalanceChanged,
        AccountKind::OrderFill => {
            let fill = event.fill.as_ref();
            AccountUpdate::OrderChanged { order_no: fill.and_then(|fill| fill.order_no.as_deref()).and_then(|text| OrderNo::parse(text).ok()), filled_quantity: fill.and_then(|fill| fill.quantity) }
        }
    }
}

async fn acked(link: &mut dyn AccountLink, control: WsControl) -> Result<(), Ended> {
    let wait = async {
        loop {
            let text = link.recv().await.ok_or(Ended::Lost)?;
            match parse_ws_frame(&text) {
                Ok(WsFrame::Ack { control: got, result }) if got == control => {
                    return match result {
                        Ok(()) => Ok(()),
                        Err(rejection) if matches!(rejection.category, KiwoomCategory::AuthBlocked | KiwoomCategory::TokenInvalid | KiwoomCategory::AuthIndeterminate) => Err(Ended::Blocked),
                        Err(_) => Err(Ended::Lost),
                    };
                }
                Ok(WsFrame::Ping) if !link.send(text).await => return Err(Ended::Lost),
                _ => {}
            }
        }
    };
    tokio::time::timeout(ACK_TIMEOUT, wait).await.unwrap_or(Err(Ended::Lost))
}

async fn session(link: &mut dyn AccountLink, token: &SecretText, target: &BrokerAccountRef, events: &broadcast::Sender<contract::gateway::GatewayEvent>, connected: &mut bool) -> Ended {
    use contract::gateway::{BrokerSessionState, GatewayEvent};
    if !link.send(login_message(&Secret::new(token.expose().to_owned())).expose().clone()).await {
        return Ended::Lost;
    }
    if let Err(ended) = acked(link, WsControl::Login).await {
        return ended;
    }
    if !link.send(account_reg_message()).await {
        return Ended::Lost;
    }
    if let Err(ended) = acked(link, WsControl::Reg).await {
        return ended;
    }
    *connected = true;
    let _ = events.send(GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::Connected });
    while let Ok(Some(text)) = tokio::time::timeout(IDLE_TIMEOUT, link.recv()).await {
        match parse_ws_frame(&text) {
            Ok(WsFrame::Ping) => {
                if !link.send(text).await {
                    return Ended::Lost;
                }
            }
            Ok(WsFrame::Real(items)) => {
                for item in items {
                    if let Ok(RealItem::Account(event)) = item
                        && same_account_text(event.account.expose(), target)
                    {
                        let _ = events.send(GatewayEvent::Account { target: target.clone(), update: update_of(&event) });
                    }
                }
            }
            Ok(_) => {}
            Err(_) => tracing::warn!("키움 계좌 실시간 메시지를 읽지 못했다"),
        }
    }
    Ended::Lost
}

fn spawn_watch(socket: Arc<dyn AccountSocket>, token: SecretText, target: BrokerAccountRef, events: broadcast::Sender<contract::gateway::GatewayEvent>) -> WatchTask {
    use contract::gateway::{BrokerSessionState, GatewayEvent};
    WatchTask::spawn(async move {
        let mut attempt = 0usize;
        loop {
            let ended = match socket.connect(Broker::Kiwoom).await {
                Some(mut link) => {
                    let mut connected = false;
                    let ended = session(link.as_mut(), &token, &target, &events, &mut connected).await;
                    if connected {
                        attempt = 0;
                    }
                    ended
                }
                None => Ended::Lost,
            };
            if let Ended::Blocked = ended {
                tracing::warn!("키움 계좌 실시간 로그인이 막혔다");
                let _ = events.send(GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::AuthBlocked });
                return;
            }
            let _ = events.send(GatewayEvent::Session { broker: Broker::Kiwoom, state: BrokerSessionState::Reconnecting });
            tokio::time::sleep(RECONNECT_DELAYS[attempt.min(RECONNECT_DELAYS.len() - 1)]).await;
            attempt += 1;
        }
    })
}

impl BrokerAdapter for KiwoomAdapter {
    fn broker(&self) -> Broker {
        Broker::Kiwoom
    }

    fn guards_upstream(&self) -> bool {
        true
    }

    fn supplies_bars(&self) -> bool {
        true
    }

    fn open(&self, key: BrokerKey, fingerprint: BrokerKeyFingerprint, digest: KeyDigest, token: BrokerToken) -> KeySlot {
        let BrokerKey { broker, label, .. } = key;
        let BrokerToken { access_token, expires_at, .. } = token;
        KeySlot { broker, label, fingerprint, lease: LeaseKey::of(&fingerprint), digest, session: Session::Kiwoom { access_token, expires_at }, limits: RateWindows::default(), verified_account: None, claimed_account: None }
    }

    async fn issue_token(&self, io: &Transports, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        io.issue_kiwoom(key).await
    }

    async fn route_check<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, _sole: bool) -> Result<bool, GatewayError> {
        kiwoom_serves(call, port, route, target).await
    }

    async fn read<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, query: Query) -> Result<Option<GatewayReply>, GatewayError> {
        kiwoom_query(call, port, route, target, query).await
    }

    async fn account_of<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, _claimed: Option<BrokerAccountNo>) -> Result<Option<BrokerAccountNo>, GatewayError> {
        kiwoom_account_of(call, port, route).await.map(Some)
    }

    async fn watch<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, socket: &Arc<dyn AccountSocket>, target: &BrokerAccountRef) -> Result<GatewayReply, GatewayError> {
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
            let CallSession::Kiwoom { access_token } = &route.session else { continue };
            let mut cell = call.cell.lock().expect("셀 잠금");
            let current = cell.actor(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?.access_token(&route.fingerprint).is_some_and(|token| token.expose() == access_token.expose());
            if !current {
                return Err(error(GatewayErrorCode::NotConnected));
            }
            let events = cell.events_of(call.ctx.account());
            let actor = cell.actor_mut(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
            if !actor.watching(target) {
                actor.add_watch(target.clone(), spawn_watch(socket.clone(), access_token.clone(), target.clone(), events));
            }
            return Ok(GatewayReply::Done);
        }
        Err(last.unwrap_or_else(|| error(GatewayErrorCode::UnknownBrokerAccount)))
    }

    async fn execute<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, command: &OrderCommand) -> Result<Sent, Sent> {
        kiwoom_execute(call, port, route, command).await
    }

    async fn bars<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, request: BarRequest<'_>) -> Result<GatewayReply, GatewayError> {
        let BarRequest { code, venue, period, today, cursor } = request;
        let (tr, body) = chart_request(code, venue, period, today).ok_or_else(|| error(GatewayErrorCode::Unsupported))?;
        let route = {
            let cell = call.cell.lock().expect("셀 잠금");
            let actor = cell.actor(call.ctx).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
            actor.key_routes().into_iter().find(|(broker, ..)| *broker == Broker::Kiwoom).map(|(_, _, route, _)| route).ok_or_else(|| error(GatewayErrorCode::Unsupported))?
        };
        let CallSession::Kiwoom { access_token } = &route.session else { return Err(error(GatewayErrorCode::Unsupported)) };
        let page = call.send_at(Broker::Kiwoom, &route.fingerprint, tr.as_str(), Priority::Background, || port.kiwoom_chart(tr, access_token, &body, cursor)).await?;
        let rows = chart_rows(tr, &page.body, period).map_err(unreadable)?;
        let now = domain::KstTime::from_unix((call.now)().div_euclid(1000));
        let gateway_bar = |bar: &KiwoomBar| contract::gateway::GatewayBar { t: bar.bucket.start().unix(), open_centi: bar.ohlcv.open().centi(), high_centi: bar.ohlcv.high().centi(), low_centi: bar.ohlcv.low().centi(), close_centi: bar.ohlcv.close().centi(), volume: bar.ohlcv.volume().0 };
        let (bars, current, unknown_symbol) = match rows {
            server::kiwoom::wire::ChartRows::UnknownSymbol => (Vec::new(), None, true),
            server::kiwoom::wire::ChartRows::Rows(rows) => {
                let (confirmed, open): (Vec<_>, Vec<_>) = rows.iter().partition(|bar| bar.bucket.is_confirmed_at(now));
                (confirmed.into_iter().map(gateway_bar).collect(), cursor.is_none().then(|| open.last().map(|bar| gateway_bar(bar))).flatten(), false)
            }
        };
        Ok(GatewayReply::Bars { bars, current, next: page.next, unknown_symbol })
    }
}
