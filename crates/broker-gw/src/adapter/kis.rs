use std::sync::Arc;

use contract::Broker;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint, BrokerToken};
use contract::gateway::{AccountUpdate, BrokerAccountNo, BrokerAccountRef, BrokerRefusal, BrokerSessionState, GatewayError, GatewayErrorCode, GatewayEvent, GatewayReply, OrderCommand, OrderNo, OrderPrice, OrderSide};
use contract::secret::SecretText;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::json;
use server::config::Secret;
use server::kis::error::{Category as KisCategory, judge_control, judge_issue, judge_market};
use server::kis::notice::{NoticeCipher, read_notices};
use server::kis::stream::parse_sealed;
use server::kis::transport::{HttpRequest as KisRequest, Method};
use server::trading::KisTradingApiId;
use tokio::sync::broadcast;

use super::{BarRequest, BrokerAdapter, CallSession, Pages, Query, Sent, Session, ack_of, kst_unix, origin_of, refused, venue_code, write};
use crate::account::{self, KisBalancePage, KisOpenOrdersPage, KisOrderAck, OrderOrigin, Unreadable, kis_account_parts};
use crate::actor::{KeySlot, Route};
use crate::broker::{AccountPort, BrokerFailure, IssuedToken};
use crate::desk::{Call, MAX_PAGES, error, unreadable};
use crate::lease::{LeaseKey, LeaseTable};
use crate::limit::{KIS_SENDS_PER_WINDOW, KIS_WINDOW, RateWindows};
use crate::live::{CallFailure, KisCredentials, Page, Transports};
use crate::proof::KeyDigest;
use crate::watch::{ACK_TIMEOUT, AccountLink, AccountSocket, Ended, IDLE_TIMEOUT, RECONNECT_DELAYS, WatchTask};

pub const KIS_TOKEN_PATH: &str = "/oauth2/tokenP";
pub const KIS_APPROVAL_PATH: &str = "/oauth2/Approval";
const KIS_CUSTOMER_TYPE: &str = "P";
const KIS_MORE_PAGES: [&str; 2] = ["F", "M"];
const KIS_LIMIT: &str = "00";
const KIS_MARKET: &str = "01";
const KIS_BEST_LIMIT: &str = "03";
const KIS_REVISE: &str = "01";
const KIS_CANCEL: &str = "02";
const KIS_BALANCE_QUERY: [(&str, &str); 7] = [("AFHR_FLPR_YN", "N"), ("OFL_YN", ""), ("INQR_DVSN", "02"), ("UNPR_DVSN", "01"), ("FUND_STTL_ICLD_YN", "N"), ("FNCG_AMT_AUTO_RDPT_YN", "N"), ("PRCS_DVSN", "00")];
pub(crate) const KIS_OPEN_ORDERS_QUERY: [(&str, &str); 2] = [("INQR_DVSN_1", "0"), ("INQR_DVSN_2", "0")];

#[derive(Debug, Clone, Copy)]
pub(crate) struct KisAdapter;

pub fn kis_code(category: KisCategory) -> GatewayErrorCode {
    match category {
        KisCategory::RateLimited => GatewayErrorCode::RateLimited,
        KisCategory::TokenInvalid => GatewayErrorCode::TokenInvalid,
        KisCategory::IssueLimited => GatewayErrorCode::RateLimited,
        KisCategory::AuthBlocked => GatewayErrorCode::AuthBlocked,
        KisCategory::BusinessRejected => GatewayErrorCode::BusinessRejected,
        KisCategory::InUseElsewhere => GatewayErrorCode::KeyInUse,
        KisCategory::Unknown | KisCategory::SeatsExceeded => GatewayErrorCode::Unknown,
    }
}

pub fn kis_refusal(failure: &server::kis::error::Failure) -> Option<BrokerRefusal> {
    match failure.category() {
        KisCategory::AuthBlocked => Some(BrokerRefusal::KeyRejected),
        _ if failure.status().is_some_and(|status| status >= 500) => Some(BrokerRefusal::BrokerDown),
        _ => None,
    }
}

#[derive(Deserialize)]
struct KisToken {
    access_token: String,
    #[serde(default)]
    access_token_token_expired: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
}

fn now_unix() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |elapsed| i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX))
}

impl Transports {
    pub(crate) async fn issue_kis(&self, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        let body = serde_json::json!({ "grant_type": "client_credentials", "appkey": key.app_key.expose(), "appsecret": key.app_secret.expose() }).to_string();
        let request = KisRequest { method: Method::Post, path: KIS_TOKEN_PATH, headers: Vec::new(), query: Vec::new(), body: Some(Secret::new(body)) };
        let response = self.kis.send(request).await.map_err(|_| BrokerFailure::Unavailable)?;
        if let Some(failure) = judge_issue(response.status, &response.body) {
            let code = if failure.category() == KisCategory::Unknown && failure.status().is_some_and(|status| status >= 500) {
                GatewayErrorCode::BrokerUnavailable
            } else {
                kis_code(failure.category())
            };
            return Err(BrokerFailure::Rejected { code, refusal: kis_refusal(&failure) });
        }
        let parsed: KisToken = serde_json::from_str(&response.body).map_err(|_| BrokerFailure::Unavailable)?;
        let expires_at = parsed.access_token_token_expired.as_deref().and_then(kst_unix).or_else(|| parsed.expires_in.filter(|secs| *secs > 0).map(|secs| now_unix() + secs)).ok_or(BrokerFailure::Unavailable)?;
        if parsed.access_token.is_empty() {
            return Err(BrokerFailure::Unavailable);
        }
        Ok(IssuedToken { access_token: SecretText::new(parsed.access_token), approval_key: None, expires_at })
    }

    pub async fn send_kis(&self, api: KisTradingApiId, credentials: KisCredentials<'_>, query: Vec<(&'static str, String)>, next_page: bool, body: Option<String>) -> Result<Page, CallFailure> {
        let headers = vec![
            ("appkey", Secret::new(credentials.app_key.expose().to_owned())),
            ("appsecret", Secret::new(credentials.app_secret.expose().to_owned())),
            ("authorization", Secret::new(format!("Bearer {}", credentials.access_token.expose()))),
            ("tr_id", Secret::new(api.tr_id().to_owned())),
            ("custtype", Secret::new(KIS_CUSTOMER_TYPE.to_owned())),
            ("tr_cont", Secret::new(if next_page { "N" } else { "" }.to_owned())),
        ];
        let method = if body.is_some() { Method::Post } else { Method::Get };
        let request = KisRequest { method, path: api.path(), headers, query, body: body.map(Secret::new) };
        let response = self.kis.send(request).await.map_err(|_| CallFailure::Lost)?;
        match judge_market(response.status, &response.body) {
            None => {
                let more = response.tr_cont.as_deref().is_some_and(|flag| KIS_MORE_PAGES.contains(&flag));
                Ok(Page { body: response.body, next: more.then(String::new) })
            }
            Some(failure) if failure.category() == KisCategory::RateLimited => Err(CallFailure::RateLimited { allowance: None }),
            Some(failure) if failure.category() == KisCategory::Unknown => Err(CallFailure::Lost),
            Some(failure) => Err(CallFailure::Refused(kis_code(failure.category()))),
        }
    }

    pub(crate) async fn approve_kis(&self, app_key: &SecretText, app_secret: &SecretText) -> Result<SecretText, CallFailure> {
        let body = serde_json::json!({ "grant_type": "client_credentials", "appkey": app_key.expose(), "secretkey": app_secret.expose() }).to_string();
        let request = KisRequest { method: Method::Post, path: KIS_APPROVAL_PATH, headers: Vec::new(), query: Vec::new(), body: Some(Secret::new(body)) };
        let response = self.kis.send(request).await.map_err(|_| CallFailure::Lost)?;
        if let Some(failure) = judge_issue(response.status, &response.body) {
            return Err(CallFailure::Refused(kis_code(failure.category())));
        }
        #[derive(Deserialize)]
        struct Approval {
            approval_key: String,
        }
        let parsed: Approval = serde_json::from_str(&response.body).map_err(|_| CallFailure::Lost)?;
        if parsed.approval_key.is_empty() {
            return Err(CallFailure::Lost);
        }
        Ok(SecretText::new(parsed.approval_key))
    }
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
    let CallSession::Kis { app_key, app_secret, access_token, .. } = &route.session else { return Err(error(GatewayErrorCode::Unknown)) };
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

async fn watch_kis<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, socket: &Arc<dyn AccountSocket>, target: &BrokerAccountRef) -> Result<GatewayReply, GatewayError> {
    let routes = call.cell.lock().expect("셀 잠금").actor(call.ctx).map(|actor| actor.routes(target)).ok_or_else(|| error(GatewayErrorCode::NotConnected))?;
    let single = routes.len() == 1;
    let Some((route, hts_id)) = routes.iter().filter(|route| route.verified.is_some() || single).find_map(|route| match &route.session {
        CallSession::Kis { hts_id: Some(hts_id), .. } => Some((route, hts_id.clone())),
        _ => None,
    }) else {
        return Err(error(GatewayErrorCode::InvalidKeys));
    };
    let CallSession::Kis { app_key, app_secret, .. } = &route.session else { return Err(error(GatewayErrorCode::Unknown)) };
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

async fn kis_execute<L: LeaseTable, P: AccountPort>(call: &Call<'_, L>, port: &P, route: &Route, command: &OrderCommand) -> Result<Sent, Sent> {
    let CallSession::Kis { app_key, app_secret, access_token, .. } = &route.session else { return Err(refused(GatewayErrorCode::Unknown)) };
    let parts = kis_account_parts(&command.target().broker_account).map_err(|_| refused(GatewayErrorCode::UnknownBrokerAccount))?;
    let credentials = KisCredentials { app_key, app_secret, access_token };
    let revise = |origin: &OrderOrigin, kind: &str, quantity: u32, price: u32| {
        let whole = if quantity >= origin.remaining { "Y" } else { "N" };
        json!({ "CANO": parts.cano, "ACNT_PRDT_CD": parts.product, "KRX_FWDG_ORD_ORGNO": origin.branch.clone().unwrap_or_default(), "ORGN_ODNO": origin.order_no.as_str(), "ORD_DVSN": KIS_LIMIT, "RVSE_CNCL_DVSN_CD": kind, "ORD_QTY": quantity.to_string(), "ORD_UNPR": price.to_string(), "QTY_ALL_ORD_YN": whole, "EXCG_ID_DVSN_CD": origin.route })
    };
    let (api, body) = match command {
        OrderCommand::Place { symbol, side, venue, price, quantity, .. } => {
            let (division, unit_price) = match price {
                OrderPrice::Limit { price } => (KIS_LIMIT, price.to_string()),
                OrderPrice::Market => (KIS_MARKET, "0".to_owned()),
                OrderPrice::BestLimit => (KIS_BEST_LIMIT, "0".to_owned()),
            };
            let api = if *side == OrderSide::Buy { KisTradingApiId::CashBuy } else { KisTradingApiId::CashSell };
            (api, json!({ "CANO": parts.cano, "ACNT_PRDT_CD": parts.product, "PDNO": symbol.as_str(), "ORD_DVSN": division, "ORD_QTY": quantity.to_string(), "ORD_UNPR": unit_price, "EXCG_ID_DVSN_CD": venue_code(*venue), "SLL_TYPE": if *side == OrderSide::Sell { "01" } else { "" }, "CNDT_PRIC": "" }))
        }
        OrderCommand::Amend { original_order_no, price, quantity, target, .. } => {
            let OrderPrice::Limit { price } = price else { return Err(refused(GatewayErrorCode::Unsupported)) };
            let pages: Vec<KisOpenOrdersPage> = kis_pages(call, port, route, KisTradingApiId::Revisable, target, &KIS_OPEN_ORDERS_QUERY).await.map_err(Sent::NotSent)?;
            let origin = origin_of(account::kis_order_origins(&pages).map_err(|reason| Sent::NotSent(unreadable(reason)))?, original_order_no)?;
            (KisTradingApiId::ReviseCancel, revise(&origin, KIS_REVISE, *quantity, *price))
        }
        OrderCommand::Cancel { original_order_no, quantity, target, .. } => {
            let pages: Vec<KisOpenOrdersPage> = kis_pages(call, port, route, KisTradingApiId::Revisable, target, &KIS_OPEN_ORDERS_QUERY).await.map_err(Sent::NotSent)?;
            let origin = origin_of(account::kis_order_origins(&pages).map_err(|reason| Sent::NotSent(unreadable(reason)))?, original_order_no)?;
            let quantity = quantity.unwrap_or(origin.remaining);
            (KisTradingApiId::ReviseCancel, revise(&origin, KIS_CANCEL, quantity, 0))
        }
    };
    let body = body.to_string();
    let page = write(call, route, KIS_WINDOW, || port.kis_write(api, credentials, body.clone())).await?;
    Ok(ack_of::<KisOrderAck>(&page, KisOrderAck::order_no))
}

pub const KIS_FILL_NOTICE_TR: &str = "H0STCNI0";
const KIS_PINGPONG: &str = "PINGPONG";

fn kis_control(approval: &SecretText, hts_id: &str) -> String {
    serde_json::json!({
        "header": { "approval_key": approval.expose(), "custtype": "P", "tr_type": "1", "content-type": "utf-8" },
        "body": { "input": { "tr_id": KIS_FILL_NOTICE_TR, "tr_key": hts_id } },
    })
    .to_string()
}

fn digits(text: &str) -> String {
    text.chars().filter(char::is_ascii_digit).collect()
}

fn kis_account_matches(notice: &str, target: &BrokerAccountRef) -> bool {
    let (notice, target) = (digits(notice), digits(target.broker_account.as_str()));
    !notice.is_empty() && (notice == target || (notice.len() == 8 && target.starts_with(&notice)))
}

enum KisControl {
    Ping,
    Ready(NoticeCipher),
    Ended(Ended),
    Other,
}

fn kis_control_of(text: &str) -> KisControl {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else { return KisControl::Other };
    if value["header"]["tr_id"].as_str() == Some(KIS_PINGPONG) {
        return KisControl::Ping;
    }
    let body = &value["body"];
    let (Some(rt_cd), Some(msg_cd)) = (body["rt_cd"].as_str(), body["msg_cd"].as_str()) else { return KisControl::Other };
    match judge_control(rt_cd, msg_cd) {
        Some(failure) if matches!(failure.category(), KisCategory::AuthBlocked | KisCategory::TokenInvalid | KisCategory::InUseElsewhere) => KisControl::Ended(Ended::Blocked),
        Some(_) => KisControl::Ended(Ended::Lost),
        None => match (body["output"]["key"].as_str(), body["output"]["iv"].as_str()) {
            (Some(key), Some(iv)) => NoticeCipher::new(key.to_owned(), iv.to_owned()).map_or(KisControl::Ended(Ended::Lost), KisControl::Ready),
            _ => KisControl::Other,
        },
    }
}

async fn kis_session(link: &mut dyn AccountLink, approval: &SecretText, hts_id: &str, target: &BrokerAccountRef, events: &broadcast::Sender<GatewayEvent>, connected: &mut bool) -> Ended {
    if !link.send(kis_control(approval, hts_id)).await {
        return Ended::Lost;
    }
    let ready = async {
        loop {
            let text = link.recv().await.ok_or(Ended::Lost)?;
            match kis_control_of(&text) {
                KisControl::Ping if !link.send(text).await => return Err(Ended::Lost),
                KisControl::Ready(cipher) => return Ok(cipher),
                KisControl::Ended(ended) => return Err(ended),
                KisControl::Ping | KisControl::Other => {}
            }
        }
    };
    let cipher = match tokio::time::timeout(ACK_TIMEOUT, ready).await {
        Ok(Ok(cipher)) => cipher,
        Ok(Err(ended)) => return ended,
        Err(_) => return Ended::Lost,
    };
    *connected = true;
    let _ = events.send(GatewayEvent::Session { broker: Broker::Kis, state: BrokerSessionState::Connected });
    while let Ok(Some(text)) = tokio::time::timeout(IDLE_TIMEOUT, link.recv()).await {
        if text.starts_with('{') {
            if let KisControl::Ping = kis_control_of(&text)
                && !link.send(text).await
            {
                return Ended::Lost;
            }
            continue;
        }
        let Some(sealed) = parse_sealed(&text) else { continue };
        if sealed.tr_id != KIS_FILL_NOTICE_TR {
            continue;
        }
        let Some(plain) = cipher.open(&sealed.payload) else {
            tracing::warn!("한투 체결통보를 풀지 못했다");
            continue;
        };
        for notice in read_notices(&plain, sealed.count) {
            if kis_account_matches(notice.account.expose(), target) {
                let update = AccountUpdate::OrderChanged { order_no: OrderNo::parse(&notice.order_no).ok(), filled_quantity: notice.quantity };
                let _ = events.send(GatewayEvent::Account { target: target.clone(), update });
            }
        }
    }
    Ended::Lost
}

fn spawn_kis_watch(socket: Arc<dyn AccountSocket>, approval: SecretText, hts_id: String, target: BrokerAccountRef, events: broadcast::Sender<GatewayEvent>) -> WatchTask {
    WatchTask::spawn(async move {
        let mut attempt = 0usize;
        loop {
            let ended = match socket.connect(Broker::Kis).await {
                Some(mut link) => {
                    let mut connected = false;
                    let ended = kis_session(link.as_mut(), &approval, &hts_id, &target, &events, &mut connected).await;
                    if connected {
                        attempt = 0;
                    }
                    ended
                }
                None => Ended::Lost,
            };
            if let Ended::Blocked = ended {
                tracing::warn!("한투 체결통보 등록이 막혔다");
                let _ = events.send(GatewayEvent::Session { broker: Broker::Kis, state: BrokerSessionState::AuthBlocked });
                return;
            }
            let _ = events.send(GatewayEvent::Session { broker: Broker::Kis, state: BrokerSessionState::Reconnecting });
            tokio::time::sleep(RECONNECT_DELAYS[attempt.min(RECONNECT_DELAYS.len() - 1)]).await;
            attempt += 1;
        }
    })
}

impl BrokerAdapter for KisAdapter {
    fn broker(&self) -> Broker {
        Broker::Kis
    }

    fn guards_upstream(&self) -> bool {
        false
    }

    fn supplies_bars(&self) -> bool {
        false
    }

    fn open(&self, key: BrokerKey, fingerprint: BrokerKeyFingerprint, digest: KeyDigest, token: BrokerToken) -> KeySlot {
        let BrokerKey { broker, label, app_key, app_secret, hts_id, account_no } = key;
        let BrokerToken { access_token, approval_key, expires_at, .. } = token;
        KeySlot {
            broker,
            label,
            fingerprint,
            lease: LeaseKey::of(&fingerprint),
            digest,
            session: Session::Kis { app_key, app_secret, access_token, approval_key, expires_at, hts_id },
            limits: RateWindows::new(KIS_SENDS_PER_WINDOW),
            verified_account: None,
            claimed_account: account_no,
        }
    }

    async fn issue_token(&self, io: &Transports, key: &BrokerKey) -> Result<IssuedToken, BrokerFailure> {
        io.issue_kis(key).await
    }

    async fn route_check<L: LeaseTable, P: AccountPort>(&self, _call: &Call<'_, L>, _port: &P, route: &Route, _target: &BrokerAccountRef, sole: bool) -> Result<bool, GatewayError> {
        Ok(route.verified.is_some() || sole)
    }

    async fn read<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, target: &BrokerAccountRef, query: Query) -> Result<Option<GatewayReply>, GatewayError> {
        kis_query(call, port, route, target, query).await
    }

    async fn account_of<L: LeaseTable, P: AccountPort>(&self, _call: &Call<'_, L>, _port: &P, _route: &Route, claimed: Option<BrokerAccountNo>) -> Result<Option<BrokerAccountNo>, GatewayError> {
        Ok(claimed)
    }

    async fn watch<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, socket: &Arc<dyn AccountSocket>, target: &BrokerAccountRef) -> Result<GatewayReply, GatewayError> {
        watch_kis(call, port, socket, target).await
    }

    async fn execute<L: LeaseTable, P: AccountPort>(&self, call: &Call<'_, L>, port: &P, route: &Route, command: &OrderCommand) -> Result<Sent, Sent> {
        kis_execute(call, port, route, command).await
    }

    async fn bars<L: LeaseTable, P: AccountPort>(&self, _call: &Call<'_, L>, _port: &P, _request: BarRequest<'_>) -> Result<GatewayReply, GatewayError> {
        Err(error(GatewayErrorCode::Unsupported))
    }
}
