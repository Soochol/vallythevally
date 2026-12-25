use broker_core::account::Unreadable;
use broker_core::seats::{BlockReason, KeyId};
use contract::Broker;
use contract::SymbolCode;
use contract::envelope::BrokerKey;
use contract::gateway::{BrokerAccountNo, Fill, GatewayErrorCode, GatewayReply, IdempotencyKey, OpenOrder, OrderNo, OrderPrice, OrderSide, same_account_digits};
use contract::secret::SecretText;
use toss_core::account::{TossAccount, parse_accounts, parse_buying_power, parse_closed_orders, parse_funds, parse_holdings, parse_open_orders};
use toss_core::auth::{parse_token_response, token_request_body};
use toss_core::error::{TossError, TossErrorCategory, classify_http_error};
use toss_core::order::{cancel_request_body, client_order_id_for, modify_request_body, place_request_body};
use toss_core::wire::{TOSS_ACCOUNTS_PATH, TOSS_BUYING_POWER_PATH, TOSS_HOLDINGS_PATH, TOSS_ORDERS_PATH, TOSS_TOKEN_PATH, cancel_order_path, modify_order_path, percent_encode, rest_headers};

use crate::call::{HttpCall, HttpHeader, HttpResult, Output};
use crate::command::AccountQuery;

use super::Engine;
use super::history::{DaySpan, kst_iso_date, kst_today};
use super::key::{TokenOutcome, scheduled_refresh};
use super::orders::OutboundApi;
use super::reads::{Purpose, Read};

pub(super) const TOSS_REST_SENDS_PER_WINDOW: u32 = 15;
pub(super) const TOSS_WINDOW: &str = "toss";
const TOSS_PLACE_API_ID: &str = "toss_place_order";
const TOSS_MODIFY_API_ID: &str = "toss_modify_order";
const TOSS_CANCEL_API_ID: &str = "toss_cancel_order";
const TOSS_TOKEN_API_ID: &str = "oauth2_token";
const TOSS_OPPOSITE_PENDING_FALLBACK: &str = "반대 방향 미체결 주문이 있습니다";

pub(super) enum TossReadKind {
    Accounts,
    Holdings,
    OpenOrders,
    ClosedOrders { from: String, to: String },
    BuyingPower,
}

impl TossReadKind {
    pub(super) fn api_id(&self) -> &'static str {
        match self {
            TossReadKind::Accounts => "toss_accounts",
            TossReadKind::Holdings => "toss_holdings",
            TossReadKind::OpenOrders => "toss_open_orders",
            TossReadKind::ClosedOrders { .. } => "toss_closed_orders",
            TossReadKind::BuyingPower => "toss_buying_power",
        }
    }

    pub(super) fn path(&self, cursor: Option<&str>) -> String {
        match self {
            TossReadKind::Accounts => TOSS_ACCOUNTS_PATH.to_owned(),
            TossReadKind::Holdings => TOSS_HOLDINGS_PATH.to_owned(),
            TossReadKind::OpenOrders => match cursor {
                Some(cursor) => format!("{TOSS_ORDERS_PATH}?status=OPEN&limit=100&cursor={}", percent_encode(cursor)),
                None => format!("{TOSS_ORDERS_PATH}?status=OPEN&limit=100"),
            },
            TossReadKind::ClosedOrders { from, to } => match cursor {
                Some(cursor) => format!("{TOSS_ORDERS_PATH}?status=CLOSED&from={from}&to={to}&limit=100&cursor={}", percent_encode(cursor)),
                None => format!("{TOSS_ORDERS_PATH}?status=CLOSED&from={from}&to={to}&limit=100"),
            },
            TossReadKind::BuyingPower => format!("{TOSS_BUYING_POWER_PATH}?currency=KRW"),
        }
    }
}

pub(super) enum TossHttpOutcome {
    AuthHandled(GatewayErrorCode),
    RateLimited { retry_after_ms: Option<i64>, text: Option<String> },
    BusinessRejected { text: Option<String> },
    Transient { text: Option<String> },
    Unknown { text: Option<String> },
}

pub(super) fn get_headers(token: &str, account_seq: Option<i64>) -> Vec<HttpHeader> {
    let seq_text = account_seq.map(|seq| seq.to_string());
    rest_headers(token, seq_text.as_deref()).into_iter().map(|(name, value)| HttpHeader::new(name, value)).collect()
}

pub(super) fn json_headers(token: &str, account_seq: Option<i64>) -> Vec<HttpHeader> {
    let mut headers = get_headers(token, account_seq);
    headers.push(HttpHeader::new("Content-Type", "application/json"));
    headers
}

pub(super) fn token_call(call_id: u64, key: &BrokerKey) -> HttpCall {
    let body = token_request_body(key.app_key.expose(), key.app_secret.expose());
    let headers = vec![HttpHeader::new("Content-Type", "application/x-www-form-urlencoded")];
    HttpCall::toss_post(call_id, TOSS_TOKEN_PATH.to_owned(), TOSS_TOKEN_API_ID.to_owned(), None, headers, SecretText::new(body), None)
}

fn block_reason(category: TossErrorCategory) -> Option<BlockReason> {
    match category {
        TossErrorCategory::AuthRevoked => Some(BlockReason::TokenLost),
        TossErrorCategory::AuthRejected => Some(BlockReason::TokenRejected),
        TossErrorCategory::IpBlocked => Some(BlockReason::IpBlocked),
        _ => None,
    }
}

fn token_error_outcome(err: TossError, retry_ms: i64) -> TokenOutcome {
    if let Some(reason) = block_reason(err.category) {
        return TokenOutcome::Block(reason);
    }
    TokenOutcome::Retry { delay_ms: err.retry_after_ms.filter(|&ms| ms > 0).unwrap_or(retry_ms) }
}

pub(super) fn token_outcome(now_ms: i64, retry_ms: i64, result: HttpResult) -> TokenOutcome {
    match result {
        HttpResult::Answered { status, body, .. } if (200..300).contains(&status) => match parse_token_response(&body, now_ms) {
            Ok(issued) => TokenOutcome::Issued {
                token: SecretText::new(issued.access_token().to_owned()),
                refresh: scheduled_refresh(now_ms, issued.expires_at_ms, retry_ms),
            },
            Err(err) => token_error_outcome(err, retry_ms),
        },
        HttpResult::Answered { status, body, .. } => token_error_outcome(classify_http_error(status, &body), retry_ms),
        HttpResult::Failed { .. } => TokenOutcome::Retry { delay_ms: retry_ms },
    }
}

pub(super) fn open_orders_from_pages(bodies: &[String]) -> Option<Vec<OpenOrder>> {
    let mut all = Vec::new();
    for body in bodies {
        let (orders, _) = parse_open_orders(body).ok()?;
        all.extend(orders);
    }
    Some(all)
}

pub(super) fn fills_from_pages(bodies: &[String]) -> Option<Vec<Fill>> {
    let mut all = Vec::new();
    for body in bodies {
        let (fills, _) = parse_closed_orders(body).ok()?;
        all.extend(fills);
    }
    Some(all)
}

pub(super) fn next_page_cursor(kind: &TossReadKind, body: &str) -> Result<Option<String>, Unreadable> {
    match kind {
        TossReadKind::OpenOrders => parse_open_orders(body).map(|(_, next)| next),
        TossReadKind::ClosedOrders { .. } => parse_closed_orders(body).map(|(_, next)| next),
        TossReadKind::Accounts | TossReadKind::Holdings | TossReadKind::BuyingPower => Ok(None),
    }
}

pub(super) fn select_account(bodies: &[String], existing: Option<&BrokerAccountNo>) -> Option<TossAccount> {
    let accounts = bodies.first().and_then(|body| parse_accounts(body).ok()).unwrap_or_default();
    existing
        .and_then(|no| accounts.iter().find(|acc| same_account_digits(no.as_str(), acc.account_no.as_str())))
        .or_else(|| accounts.first())
        .cloned()
}

pub(super) fn account_reply(query: &AccountQuery, bodies: &[String]) -> Option<GatewayReply> {
    match query {
        AccountQuery::Balance => Some(GatewayReply::Balance { balance: parse_holdings(bodies.first()?).ok()?.balance }),
        AccountQuery::Holdings => Some(GatewayReply::Holdings { items: parse_holdings(bodies.first()?).ok()?.holdings }),
        AccountQuery::OpenOrders => Some(GatewayReply::OpenOrders { items: open_orders_from_pages(bodies)? }),
        AccountQuery::Fills => Some(GatewayReply::Fills { items: fills_from_pages(bodies)? }),
        AccountQuery::BuyingPower { price, .. } => Some(GatewayReply::BuyingPower { power: parse_buying_power(bodies.first()?, *price).ok()? }),
        AccountQuery::Funds => Some(GatewayReply::Funds { funds: parse_funds(bodies.first()?).ok()? }),
        AccountQuery::FillsRange { .. } | AccountQuery::CreditBuyingPower { .. } | AccountQuery::OrderEvents { .. } | AccountQuery::RealizedSales { .. } => None,
    }
}

pub(super) fn read_for_query(owner: KeyId, account_seq: i64, request: u64, account: BrokerAccountNo, query: AccountQuery, now_ms: i64) -> Option<Read> {
    match &query {
        AccountQuery::CreditBuyingPower { .. } | AccountQuery::OrderEvents { .. } | AccountQuery::RealizedSales { .. } => None,
        AccountQuery::Balance | AccountQuery::Holdings => {
            Some(Read::toss(owner, Some(account_seq), TossReadKind::Holdings, Purpose::asked(request, None, query, Broker::Toss, account)))
        }
        AccountQuery::OpenOrders => {
            Some(Read::toss(owner, Some(account_seq), TossReadKind::OpenOrders, Purpose::asked(request, None, query, Broker::Toss, account)))
        }
        AccountQuery::Fills => {
            let today = kst_iso_date(kst_today(now_ms));
            Some(Read::toss(owner, Some(account_seq), TossReadKind::ClosedOrders { from: today.clone(), to: today }, Purpose::asked(request, None, query, Broker::Toss, account)))
        }
        AccountQuery::FillsRange { from, to } => {
            let span = DaySpan::parse(from, to, now_ms)?;
            let kind = TossReadKind::ClosedOrders { from: kst_iso_date(span.from), to: kst_iso_date(span.to) };
            Some(Read::toss(owner, Some(account_seq), kind, Purpose::History { request, span }))
        }
        AccountQuery::BuyingPower { .. } | AccountQuery::Funds => {
            Some(Read::toss(owner, Some(account_seq), TossReadKind::BuyingPower, Purpose::asked(request, None, query, Broker::Toss, account)))
        }
    }
}

pub(super) fn place_spec(key: &IdempotencyKey, symbol: &SymbolCode, side: OrderSide, price: OrderPrice, quantity: u32, confirm_high_value: bool) -> Option<(OutboundApi, String)> {
    let client_order_id = client_order_id_for(key);
    let body = place_request_body(symbol, side, price, quantity, &client_order_id, confirm_high_value)?;
    Some((OutboundApi::Toss { path: TOSS_ORDERS_PATH.to_owned(), api_id: TOSS_PLACE_API_ID }, body))
}

pub(super) fn amend_spec(original_order_no: &OrderNo, price: OrderPrice, quantity: u32, confirm_high_value: bool) -> Option<(OutboundApi, String)> {
    let body = modify_request_body(price, quantity, confirm_high_value)?;
    Some((OutboundApi::Toss { path: modify_order_path(original_order_no.as_str()), api_id: TOSS_MODIFY_API_ID }, body))
}

pub(super) fn cancel_spec(original_order_no: &OrderNo) -> (OutboundApi, String) {
    (OutboundApi::Toss { path: cancel_order_path(original_order_no.as_str()), api_id: TOSS_CANCEL_API_ID }, cancel_request_body().to_owned())
}

impl Engine {
    pub(super) fn resolve_toss_http_error(&mut self, now_ms: i64, key: KeyId, revoked: bool, status: u16, body: &str, out: &mut Vec<Output>) -> TossHttpOutcome {
        let err = classify_http_error(status, body);
        let text = err.refusal_text().map(str::to_owned);
        match err.category {
            TossErrorCategory::AuthRevoked | TossErrorCategory::AuthRejected | TossErrorCategory::IpBlocked => {
                if !revoked && let Some(reason) = block_reason(err.category) {
                    self.block(now_ms, key, reason, out);
                }
                TossHttpOutcome::AuthHandled(GatewayErrorCode::AuthBlocked)
            }
            TossErrorCategory::TokenExpired => {
                if !revoked {
                    self.reissue_expired_token(now_ms, key, out);
                }
                TossHttpOutcome::AuthHandled(GatewayErrorCode::TokenInvalid)
            }
            TossErrorCategory::RateLimited => {
                if !revoked
                    && let Some(entry) = self.keys.get_mut(&key)
                {
                    entry.windows.rate_limited(TOSS_WINDOW, now_ms);
                }
                TossHttpOutcome::RateLimited {
                    retry_after_ms: err.retry_after_ms.filter(|&ms| ms > 0),
                    text,
                }
            }
            TossErrorCategory::OppositePendingOrder => TossHttpOutcome::BusinessRejected {
                text: Some(text.unwrap_or_else(|| TOSS_OPPOSITE_PENDING_FALLBACK.to_owned())),
            },
            TossErrorCategory::BusinessRejected => TossHttpOutcome::BusinessRejected { text },
            TossErrorCategory::RequestInProgress | TossErrorCategory::Transient => TossHttpOutcome::Transient { text },
            TossErrorCategory::Unknown => TossHttpOutcome::Unknown { text },
        }
    }
}
