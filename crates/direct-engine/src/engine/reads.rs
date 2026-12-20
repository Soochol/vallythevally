use std::collections::HashSet;

use broker_core::account::kst_day_text;
use broker_core::judge::judge as judge_placed;
use broker_core::limit::{HISTORY_SPARE_SLOTS, KIS_WINDOW, Priority};
use broker_core::reconcile::{ProbeDecision, apply_verdict};
use broker_core::seats::{BlockReason, KeyId};
use contract::Broker;
use contract::SymbolCode;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, CreditBuyingPower, Fill, GatewayErrorCode, GatewayOutcome, GatewayReply, IdempotencyKey, OpenOrder, OrderNo, same_account_digits};
use domain::KstDate;
use contract::secret::SecretText;
use kis_core::account::{KisAccountParts, KisBalancePage, KisBuyingPage, KisCreditBuyingPage, KisFillsPage, KisOpenOrdersPage, kis_account_parts, kis_balance, kis_buying_power, kis_credit_buying_power, kis_fills, kis_funds, kis_holdings, kis_open_orders};
use kis_core::api_id::KisTradingApiId;
use kis_core::auth::rest_headers;
use kis_core::classify::kis_code;
use kis_core::error::{Category as KisCategory, judge_market as kis_judge_market};
use kis_core::query::{KisCursor, balance_query, buying_power_query, credit_buying_power_query, fills_query, has_more_pages, open_orders_query, page_cursor, path_with_query};
use kiwoom_core::account::{KIWOOM_ACCOUNT_NUMBER_BODY, KIWOOM_BALANCE_BODY, KIWOOM_FUNDS_BODY, KIWOOM_OPEN_ORDERS_BODY, KiwoomAccountNumber, KiwoomBalancePage, KiwoomBuyingPage, KiwoomCreditBuyingPage, KiwoomCreditEligiblePage, KiwoomFillsPage, KiwoomFundsPage, KiwoomOpenOrdersPage, kiwoom_balance, kiwoom_buying_power, kiwoom_buying_power_body, kiwoom_credit_buying_power, kiwoom_credit_buying_power_body, kiwoom_credit_eligible, kiwoom_credit_eligible_body, kiwoom_fills, kiwoom_fills_body, kiwoom_funds, kiwoom_holdings, kiwoom_open_orders};
use kiwoom_core::api_id::TradingApiId;
use kiwoom_core::classify::kiwoom_code;
use kiwoom_core::error::{CONFIRM_DELAY, Category, judge};
use kiwoom_core::order_events::{kiwoom_day_fills_body, kiwoom_order_rows_body};
use serde::de::DeserializeOwned;
use toss_core::account::{parse_accounts as toss_parse_accounts, parse_buying_power as toss_parse_buying_power, parse_closed_orders as toss_parse_closed_orders, parse_funds as toss_parse_funds, parse_holdings as toss_parse_holdings, parse_open_orders as toss_parse_open_orders};
use toss_core::error::{TossErrorCategory, classify_http_error as toss_classify_http_error};
use toss_core::wire::{TOSS_ACCOUNTS_PATH, TOSS_BUYING_POWER_PATH, TOSS_HOLDINGS_PATH, TOSS_ORDERS_PATH};

use crate::call::{HttpCall, HttpHeader, HttpResult, Output};
use crate::command::AccountQuery;
use crate::event::EngineEvent;

use super::credit_sell::CreditSellRequest;
use super::history::{DaySpan, MAX_HISTORY_PAGES, fills_reply, kis_history, kis_oldest_served, kiwoom_day_without_rows, kiwoom_history, kiwoom_order_events_reply, kst_iso_date, kst_today, served_from, toss_history};
use super::key::{AccountPhase, BuyingPowerState, Entry, KeyPhase, SocketPhase};
use super::lifecycle::{Rejection, TOSS_WINDOW};
use super::orders::{CREDIT_INELIGIBLE_TEXT, CashLimitCheckRequest, toss_get_headers};
use super::origin::{Sharers, names};
use super::view::failed;
use super::{Engine, MAX_READ_PAGES, ORDER_RATE_LIMIT_RESENDS, Pending};

pub(super) enum TossReadKind {
    Accounts,
    Holdings,
    OpenOrders,
    ClosedOrders { from: String, to: String },
    BuyingPower,
}

impl TossReadKind {
    fn api_id(&self) -> &'static str {
        match self {
            TossReadKind::Accounts => "toss_accounts",
            TossReadKind::Holdings => "toss_holdings",
            TossReadKind::OpenOrders => "toss_open_orders",
            TossReadKind::ClosedOrders { .. } => "toss_closed_orders",
            TossReadKind::BuyingPower => "toss_buying_power",
        }
    }

    fn path(&self, cursor: Option<&str>) -> String {
        match self {
            TossReadKind::Accounts => TOSS_ACCOUNTS_PATH.to_owned(),
            TossReadKind::Holdings => TOSS_HOLDINGS_PATH.to_owned(),
            TossReadKind::OpenOrders => format!("{TOSS_ORDERS_PATH}?status=OPEN"),
            TossReadKind::ClosedOrders { from, to } => match cursor {
                Some(cursor) => format!("{TOSS_ORDERS_PATH}?status=CLOSED&from={from}&to={to}&limit=100&cursor={}", percent_encode_query(cursor)),
                None => format!("{TOSS_ORDERS_PATH}?status=CLOSED&from={from}&to={to}&limit=100"),
            },
            TossReadKind::BuyingPower => format!("{TOSS_BUYING_POWER_PATH}?currency=KRW"),
        }
    }
}

fn percent_encode_query(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0f) as usize] as char);
        }
    }
    out
}

fn toss_fills_from_pages(bodies: &[String]) -> Option<Vec<Fill>> {
    let mut all = Vec::new();
    for body in bodies {
        let (fills, _) = toss_parse_closed_orders(body).ok()?;
        all.extend(fills);
    }
    Some(all)
}

pub(super) enum KisReadKind {
    Balance,
    Funds,
    OpenOrders,
    Fills { from: String, to: String },
    BuyingPower { symbol: SymbolCode, price: u32 },
    CreditBuyingPower { symbol: SymbolCode, price: u32 },
}

pub(super) enum ReadSpec {
    Kiwoom {
        api: TradingApiId,
        body: String,
        cursor: Option<String>,
        seen: HashSet<String>,
    },
    Kis {
        api: KisTradingApiId,
        account: KisAccountParts,
        kind: KisReadKind,
        cursor: KisCursor,
        next_page: bool,
        seen: HashSet<KisCursor>,
    },
    Toss {
        account_seq: Option<i64>,
        kind: TossReadKind,
        cursor: Option<String>,
        seen: HashSet<String>,
    },
}

impl ReadSpec {
    fn window_key(&self) -> &'static str {
        match self {
            ReadSpec::Kiwoom { api, .. } => api.as_str(),
            ReadSpec::Kis { .. } => KIS_WINDOW,
            ReadSpec::Toss { .. } => TOSS_WINDOW,
        }
    }
}

pub(super) struct Read {
    pub(super) key: KeyId,
    pub(super) spec: ReadSpec,
    pub(super) bodies: Vec<String>,
    pub(super) resends: u8,
    pub(super) confirming: bool,
    pub(super) revoked: bool,
    pub(super) sent_seq: u64,
    pub(super) purpose: Purpose,
}

pub(super) enum Purpose {
    Account,
    Query { request: u64, query: AccountQuery, broker: Broker, account: BrokerAccountNo, changed_meanwhile: Vec<Option<OrderNo>> },
    History { request: u64, span: DaySpan },
    OrderRows { request: u64, day: KstDate },
    OrderFills { request: u64, day: KstDate, rows: Vec<String> },
    CreditPower { request: u64, symbol: SymbolCode },
    CreditEligible { request: u64, symbol: SymbolCode, power: CreditBuyingPower },
    TossFundsBuyingPower { request: u64, account_seq: i64 },
    TossFundsHoldings { request: u64, buying_power_body: String },
    CreditLots(CreditSellRequest),
    CashLimitCheck(CashLimitCheckRequest),
    Origin(Sharers),
    Open { entry: IdempotencyKey },
    Fills { entry: IdempotencyKey, open: Vec<OpenOrder> },
}

impl Purpose {
    fn asked(request: u64, history: Option<DaySpan>, query: AccountQuery, broker: Broker, account: BrokerAccountNo) -> Purpose {
        match history {
            Some(span) => Purpose::History { request, span },
            None => Purpose::Query { request, query, broker, account, changed_meanwhile: Vec::new() },
        }
    }
}

impl Read {
    fn page_cap(&self) -> usize {
        match self.purpose {
            Purpose::History { .. } | Purpose::OrderRows { .. } | Purpose::OrderFills { .. } => MAX_HISTORY_PAGES,
            _ => MAX_READ_PAGES,
        }
    }

    pub(super) fn kiwoom(key: KeyId, api: TradingApiId, body: String, purpose: Purpose) -> Read {
        Read { key, spec: ReadSpec::Kiwoom { api, body, cursor: None, seen: HashSet::new() }, bodies: Vec::new(), resends: 0, confirming: false, revoked: false, sent_seq: 0, purpose }
    }

    pub(super) fn kis(key: KeyId, api: KisTradingApiId, account: KisAccountParts, kind: KisReadKind, purpose: Purpose) -> Read {
        Read { key, spec: ReadSpec::Kis { api, account, kind, cursor: KisCursor::default(), next_page: false, seen: HashSet::new() }, bodies: Vec::new(), resends: 0, confirming: false, revoked: false, sent_seq: 0, purpose }
    }

    pub(super) fn kis_open_orders(key: KeyId, account: KisAccountParts, purpose: Purpose) -> Read {
        Read::kis(key, KisTradingApiId::Revisable, account, KisReadKind::OpenOrders, purpose)
    }

    pub(super) fn toss(key: KeyId, account_seq: Option<i64>, kind: TossReadKind, purpose: Purpose) -> Read {
        Read { key, spec: ReadSpec::Toss { account_seq, kind, cursor: None, seen: HashSet::new() }, bodies: Vec::new(), resends: 0, confirming: false, revoked: false, sent_seq: 0, purpose }
    }
}

impl Engine {
    pub(super) fn query_account(&mut self, now_ms: i64, request: u64, target: BrokerAccountRef, query: AccountQuery, out: &mut Vec<Output>) {
        let mut refuse = |code: GatewayErrorCode| out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(code), text: None }));
        if !self.states.supports(target.broker) {
            return refuse(GatewayErrorCode::UnknownBrokerAccount);
        }
        if self.states.awaits_ip_registration(target.broker) {
            return refuse(GatewayErrorCode::AuthBlocked);
        }
        let Some(owner) = self.owner_for(&target) else {
            return refuse(if self.account_known(&target) { GatewayErrorCode::NotConnected } else { GatewayErrorCode::UnknownBrokerAccount });
        };
        let read = match target.broker {
            Broker::Kiwoom => {
                if let AccountQuery::CreditBuyingPower { symbol, price } = query {
                    let body = kiwoom_credit_buying_power_body(&symbol, price);
                    Read::kiwoom(owner, TradingApiId::Kt00012, body, Purpose::CreditPower { request, symbol })
                } else if let AccountQuery::OrderEvents { day } = &query {
                    let Some(day) = DaySpan::parse(day, day, now_ms).and_then(DaySpan::single_day) else {
                        return refuse(GatewayErrorCode::Unsupported);
                    };
                    Read::kiwoom(owner, TradingApiId::Kt00007, kiwoom_order_rows_body(&day.yyyymmdd()), Purpose::OrderRows { request, day })
                } else {
                    let mut history = None;
                    let (api, body) = match &query {
                        AccountQuery::Balance | AccountQuery::Holdings => (TradingApiId::Kt00018, KIWOOM_BALANCE_BODY.to_owned()),
                        AccountQuery::OpenOrders => (TradingApiId::Ka10075, KIWOOM_OPEN_ORDERS_BODY.to_owned()),
                        AccountQuery::Fills => (TradingApiId::Kt00007, kiwoom_fills_body(&kst_day_text(now_ms))),
                        AccountQuery::FillsRange { from, to } => {
                            let Some(span) = DaySpan::parse(from, to, now_ms).filter(|span| span.single_day().is_some()) else {
                                return refuse(GatewayErrorCode::Unsupported);
                            };
                            history = Some(span);
                            (TradingApiId::Kt00007, kiwoom_fills_body(&span.from.yyyymmdd()))
                        }
                        AccountQuery::BuyingPower { symbol, price } => (TradingApiId::Kt00011, kiwoom_buying_power_body(symbol, *price)),
                        AccountQuery::Funds => (TradingApiId::Kt00001, KIWOOM_FUNDS_BODY.to_owned()),
                        AccountQuery::CreditBuyingPower { .. } | AccountQuery::OrderEvents { .. } => unreachable!(),
                    };
                    Read::kiwoom(owner, api, body, Purpose::asked(request, history, query, Broker::Kiwoom, target.broker_account))
                }
            }
            Broker::Kis => {
                let Ok(parts) = kis_account_parts(&target.broker_account) else {
                    return refuse(GatewayErrorCode::UnknownBrokerAccount);
                };
                let mut history = None;
                let (api, kind) = match &query {
                    AccountQuery::Balance | AccountQuery::Holdings => (KisTradingApiId::Balance, KisReadKind::Balance),
                    AccountQuery::OpenOrders => (KisTradingApiId::Revisable, KisReadKind::OpenOrders),
                    AccountQuery::Fills => (KisTradingApiId::DailyFills, kis_today_fills(now_ms)),
                    AccountQuery::FillsRange { from, to } => {
                        let Some(span) = DaySpan::parse(from, to, now_ms) else {
                            return refuse(GatewayErrorCode::Unsupported);
                        };
                        let oldest = kis_oldest_served(now_ms);
                        if span.to < oldest {
                            let outcome = GatewayOutcome::Ok { reply: fills_reply(Vec::new(), Some(served_from(oldest))) };
                            return out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome, text: None }));
                        }
                        history = Some(span);
                        (KisTradingApiId::DailyFills, KisReadKind::Fills { from: span.from.max(oldest).yyyymmdd(), to: span.to.yyyymmdd() })
                    }
                    AccountQuery::BuyingPower { symbol, price } => (KisTradingApiId::Buyable, KisReadKind::BuyingPower { symbol: symbol.clone(), price: *price }),
                    AccountQuery::CreditBuyingPower { symbol, price } => (KisTradingApiId::CreditBuyable, KisReadKind::CreditBuyingPower { symbol: symbol.clone(), price: *price }),
                    AccountQuery::Funds => (KisTradingApiId::Balance, KisReadKind::Funds),
                    AccountQuery::OrderEvents { .. } => return refuse(GatewayErrorCode::Unsupported),
                };
                Read::kis(owner, api, parts, kind, Purpose::asked(request, history, query, Broker::Kis, target.broker_account))
            }
            Broker::Toss => {
                let Some(account_seq) = self.keys.get(&owner).and_then(|entry| entry.toss_account_seq) else {
                    return refuse(GatewayErrorCode::NotConnected);
                };
                match &query {
                    AccountQuery::CreditBuyingPower { .. } | AccountQuery::OrderEvents { .. } => return refuse(GatewayErrorCode::Unsupported),
                    AccountQuery::Funds => Read::toss(owner, Some(account_seq), TossReadKind::BuyingPower, Purpose::TossFundsBuyingPower { request, account_seq }),
                    AccountQuery::Balance | AccountQuery::Holdings => {
                        Read::toss(owner, Some(account_seq), TossReadKind::Holdings, Purpose::asked(request, None, query, Broker::Toss, target.broker_account))
                    }
                    AccountQuery::OpenOrders => {
                        Read::toss(owner, Some(account_seq), TossReadKind::OpenOrders, Purpose::asked(request, None, query, Broker::Toss, target.broker_account))
                    }
                    AccountQuery::Fills => {
                        let today = kst_iso_date(kst_today(now_ms));
                        Read::toss(owner, Some(account_seq), TossReadKind::ClosedOrders { from: today.clone(), to: today }, Purpose::asked(request, None, query, Broker::Toss, target.broker_account))
                    }
                    AccountQuery::FillsRange { from, to } => {
                        let Some(span) = DaySpan::parse(from, to, now_ms) else {
                            return refuse(GatewayErrorCode::Unsupported);
                        };
                        let kind = TossReadKind::ClosedOrders { from: kst_iso_date(span.from), to: kst_iso_date(span.to) };
                        Read::toss(owner, Some(account_seq), kind, Purpose::History { request, span })
                    }
                    AccountQuery::BuyingPower { .. } => {
                        Read::toss(owner, Some(account_seq), TossReadKind::BuyingPower, Purpose::asked(request, None, query, Broker::Toss, target.broker_account))
                    }
                }
            }
        };
        self.send_read(now_ms, read, out);
    }

    fn note_unsettled_changes(&self, read: &mut Read) {
        let Purpose::Query { query: AccountQuery::OpenOrders, changed_meanwhile, .. } = &mut read.purpose else { return };
        if !self.keys.get(&read.key).is_some_and(Entry::socket_is_live) {
            changed_meanwhile.push(None);
        }
        changed_meanwhile.extend(self.unanswered_originals(read.key).cloned().map(Some));
    }

    pub(super) fn send_read(&mut self, now_ms: i64, mut read: Read, out: &mut Vec<Output>) {
        let Some((app_key, app_secret, token)) = self.authed_credentials(read.key).filter(|_| !read.revoked) else {
            return self.read_failed(now_ms, read, GatewayErrorCode::NotConnected, None, out);
        };
        let limit_result = self.keys.get_mut(&read.key).map(|entry| {
            let window = read.spec.window_key();
            match read.purpose {
                Purpose::Origin(_) | Purpose::CreditLots(_) | Purpose::CashLimitCheck(_) => entry.windows.try_send(window, Priority::Order, now_ms),
                Purpose::History { .. } | Purpose::OrderRows { .. } | Purpose::OrderFills { .. } => entry.windows.try_send_sparing(window, HISTORY_SPARE_SLOTS, now_ms),
                _ => entry.windows.try_send(window, Priority::Recovery, now_ms),
            }
        });
        if let Some(Err(at_ms)) = limit_result {
            if matches!(read.purpose, Purpose::Account) {
                self.set_account_phase(read.key, AccountPhase::Asking { call: None });
            }
            self.queued_reads.push((at_ms, read));
            return;
        }
        read.sent_seq = self.keys.get(&read.key).map_or(0, |entry| entry.order_accept_seq);
        self.note_unsettled_changes(&mut read);
        let call_id = self.fresh_id();
        if matches!(read.purpose, Purpose::Account) {
            self.set_account_phase(read.key, AccountPhase::Asking { call: Some(call_id) });
        }
        let call = match &read.spec {
            ReadSpec::Kiwoom { api, body, cursor, .. } => HttpCall::kiwoom(call_id, api.path().to_owned(), api.as_str().to_owned(), Some(token), SecretText::new(body.clone()), cursor.clone(), None),
            ReadSpec::Kis { api, account, kind, cursor, next_page, .. } => {
                let query = match kind {
                    KisReadKind::Balance | KisReadKind::Funds => balance_query(account, cursor),
                    KisReadKind::OpenOrders => open_orders_query(account, cursor),
                    KisReadKind::Fills { from, to } => fills_query(account, from, to, cursor),
                    KisReadKind::BuyingPower { symbol, price } => buying_power_query(account, symbol, *price),
                    KisReadKind::CreditBuyingPower { symbol, price } => credit_buying_power_query(account, symbol, *price),
                };
                let path = path_with_query(api.path(), &query);
                let headers = rest_headers(app_key.expose(), app_secret.expose(), token.expose(), api.tr_id(), *next_page)
                    .into_iter()
                    .map(|(name, value)| HttpHeader::new(name, value))
                    .collect();
                HttpCall::kis_get(call_id, path, api.tr_id().to_owned(), Some(token), headers)
            }
            ReadSpec::Toss { account_seq, kind, cursor, .. } => {
                let path = kind.path(cursor.as_deref());
                let headers = toss_get_headers(token.expose(), *account_seq);
                HttpCall::toss_get(call_id, path, kind.api_id().to_owned(), Some(token), headers)
            }
        };
        out.push(Output::Http(call));
        self.pending.insert(call_id, Pending::Read(Box::new(read)));
    }

    pub(super) fn read_reply(&mut self, now_ms: i64, mut read: Read, result: HttpResult, out: &mut Vec<Output>) {
        let (status, body, next_key) = match result {
            HttpResult::Failed { .. } => return self.read_failed(now_ms, read, GatewayErrorCode::BrokerUnavailable, None, out),
            HttpResult::Answered { status, body, next_key, .. } => (status, body, next_key),
        };
        let page_cap = read.page_cap();
        match &mut read.spec {
            ReadSpec::Kiwoom { api, cursor, seen, .. } => {
                let api = *api;
                match judge(api, status, &body) {
                    Ok(_) => {
                        read.bodies.push(body);
                        match next_key {
                            None => self.read_done(now_ms, read, out),
                            Some(next) if read.bodies.len() < page_cap && seen.insert(next.clone()) => {
                                *cursor = Some(next);
                                read.resends = 0;
                                read.confirming = false;
                                self.send_read(now_ms, read, out);
                            }
                            Some(_) => self.read_failed(now_ms, read, GatewayErrorCode::Unknown, None, out),
                        }
                    }
                    Err(failure) => match failure.category() {
                        Category::RateLimit if read.resends < ORDER_RATE_LIMIT_RESENDS => {
                            if let Some(entry) = self.keys.get_mut(&read.key) {
                                entry.windows.rate_limited(api.as_str(), now_ms);
                                if let Some(allowance) = failure.rate_allowance() {
                                    entry.windows.set_limit(api.as_str(), allowance);
                                }
                            }
                            read.resends += 1;
                            self.send_read(now_ms, read, out);
                        }
                        _ if failure.policy().stop.waits_for_second_answer() && !read.confirming && matches!(read.purpose, Purpose::Query { .. } | Purpose::History { .. } | Purpose::OrderRows { .. } | Purpose::OrderFills { .. } | Purpose::CreditPower { .. } | Purpose::CreditEligible { .. }) => {
                            read.confirming = true;
                            self.queued_reads.push((now_ms + CONFIRM_DELAY.as_millis() as i64, read));
                        }
                        category => match Rejection::kiwoom_call(&failure) {
                            Some(rejection) => self.read_rejected(now_ms, read, rejection, out),
                            None => {
                                if let Purpose::History { request, span } = read.purpose
                                    && let Some(outcome) = kiwoom_day_without_rows(&failure, span.from, now_ms)
                                {
                                    out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome, text: None }));
                                } else if matches!(read.purpose, Purpose::OrderFills { .. }) && category == Category::BusinessRejected {
                                    self.read_done(now_ms, read, out);
                                } else {
                                    let text = failure.business_message().map(str::to_owned);
                                    self.read_failed(now_ms, read, kiwoom_code(category), text, out);
                                }
                            }
                        },
                    },
                }
            }
            ReadSpec::Kis { kind, cursor, next_page, seen, .. } => {
                let paged = !matches!(kind, KisReadKind::BuyingPower { .. } | KisReadKind::CreditBuyingPower { .. } | KisReadKind::Funds);
                match kis_judge_market(status, &body) {
                    None => {
                        let more = paged && has_more_pages(next_key.as_deref());
                        let next_cursor = more.then(|| page_cursor(&body)).flatten();
                        read.bodies.push(body);
                        if !more {
                            self.read_done(now_ms, read, out);
                        } else if let Some(next) = next_cursor
                            && read.bodies.len() < page_cap
                            && seen.insert(next.clone())
                        {
                            *cursor = next;
                            *next_page = true;
                            read.resends = 0;
                            self.send_read(now_ms, read, out);
                        } else {
                            self.read_failed(now_ms, read, GatewayErrorCode::Unknown, None, out);
                        }
                    }
                    Some(failure) => match failure.category() {
                        KisCategory::RateLimited if read.resends < ORDER_RATE_LIMIT_RESENDS => {
                            if let Some(entry) = self.keys.get_mut(&read.key) {
                                entry.windows.rate_limited(KIS_WINDOW, now_ms);
                            }
                            read.resends += 1;
                            self.send_read(now_ms, read, out);
                        }
                        category => match Rejection::kis_call(category) {
                            Some(rejection) => self.read_rejected(now_ms, read, rejection, out),
                            None => {
                                let text = failure.message().map(str::to_owned);
                                self.read_failed(now_ms, read, kis_code(category), text, out);
                            }
                        },
                    },
                }
            }
            ReadSpec::Toss { kind, cursor, seen, .. } => {
                if (200..300).contains(&status) {
                    if matches!(kind, TossReadKind::ClosedOrders { .. }) {
                        match toss_parse_closed_orders(&body) {
                            Ok((_, Some(next))) if read.bodies.len() + 1 < page_cap && seen.insert(next.clone()) => {
                                read.bodies.push(body);
                                *cursor = Some(next);
                                read.resends = 0;
                                self.send_read(now_ms, read, out);
                            }
                            Ok((_, Some(_))) | Err(_) => self.read_failed(now_ms, read, GatewayErrorCode::Unknown, None, out),
                            Ok((_, None)) => {
                                read.bodies.push(body);
                                self.read_done(now_ms, read, out);
                            }
                        }
                    } else {
                        read.bodies.push(body);
                        self.read_done(now_ms, read, out);
                    }
                } else {
                    let err = toss_classify_http_error(status, &body);
                    match err.category {
                        TossErrorCategory::RateLimited if read.resends < ORDER_RATE_LIMIT_RESENDS => {
                            if let Some(entry) = self.keys.get_mut(&read.key) {
                                entry.windows.rate_limited(TOSS_WINDOW, now_ms);
                            }
                            read.resends += 1;
                            if let Some(retry_after_ms) = err.retry_after_ms.filter(|&ms| ms > 0) {
                                self.queued_reads.push((now_ms + retry_after_ms, read));
                            } else {
                                self.send_read(now_ms, read, out);
                            }
                        }
                        TossErrorCategory::AuthRevoked => {
                            if !read.revoked {
                                self.block(now_ms, read.key, BlockReason::TokenLost, out);
                            }
                            self.read_failed(now_ms, read, GatewayErrorCode::AuthBlocked, None, out);
                        }
                        TossErrorCategory::TokenExpired => {
                            if !read.revoked {
                                self.reissue_expired_token(now_ms, read.key, out);
                            }
                            self.read_failed(now_ms, read, GatewayErrorCode::TokenInvalid, None, out);
                        }
                        TossErrorCategory::AuthRejected | TossErrorCategory::IpBlocked => {
                            if !read.revoked {
                                self.block(now_ms, read.key, BlockReason::TokenRejected, out);
                            }
                            self.read_failed(now_ms, read, GatewayErrorCode::AuthBlocked, None, out);
                        }
                        TossErrorCategory::RateLimited => self.read_failed(now_ms, read, GatewayErrorCode::RateLimited, err.refusal_text().map(str::to_owned), out),
                        TossErrorCategory::BusinessRejected | TossErrorCategory::OppositePendingOrder => {
                            self.read_failed(now_ms, read, GatewayErrorCode::BusinessRejected, err.refusal_text().map(str::to_owned), out);
                        }
                        TossErrorCategory::Transient | TossErrorCategory::RequestInProgress => {
                            self.read_failed(now_ms, read, GatewayErrorCode::BrokerUnavailable, err.refusal_text().map(str::to_owned), out);
                        }
                        TossErrorCategory::Unknown => self.read_failed(now_ms, read, GatewayErrorCode::Unknown, err.refusal_text().map(str::to_owned), out),
                    }
                }
            }
        }
    }

    fn read_rejected(&mut self, now_ms: i64, read: Read, rejection: Rejection, out: &mut Vec<Output>) {
        if !read.revoked {
            self.reject(now_ms, read.key, rejection, out);
        }
        self.read_failed(now_ms, read, rejection.error_code(), None, out);
    }

    fn set_account_phase(&mut self, id: KeyId, next: AccountPhase) {
        if let Some(entry) = self.keys.get_mut(&id)
            && let KeyPhase::Authed { account, .. } = &mut entry.phase
        {
            *account = next;
        }
    }

    pub(super) fn ask_account(&mut self, now_ms: i64, id: KeyId, out: &mut Vec<Output>) {
        if !self.usable(id) {
            return;
        }
        let read = {
            let Some(entry) = self.keys.get_mut(&id) else { return };
            match entry.key.broker {
                Broker::Kiwoom => {
                    let KeyPhase::Authed { account, .. } = &mut entry.phase else { return };
                    if !self.learn_account || entry.key.account_no.is_some() {
                        *account = AccountPhase::Known;
                        return;
                    }
                    if matches!(account, AccountPhase::Asking { .. }) {
                        return;
                    }
                    *account = AccountPhase::Asking { call: None };
                    Read::kiwoom(id, TradingApiId::Ka00001, KIWOOM_ACCOUNT_NUMBER_BODY.to_owned(), Purpose::Account)
                }
                Broker::Toss => {
                    let KeyPhase::Authed { account, .. } = &mut entry.phase else { return };
                    if entry.toss_account_seq.is_some() {
                        *account = AccountPhase::Known;
                        return;
                    }
                    if matches!(account, AccountPhase::Asking { .. }) {
                        return;
                    }
                    *account = AccountPhase::Asking { call: None };
                    Read::toss(id, None, TossReadKind::Accounts, Purpose::Account)
                }
                Broker::Kis => return,
            }
        };
        self.send_read(now_ms, read, out);
    }

    fn account_found(&mut self, now_ms: i64, id: KeyId, bodies: &[String], out: &mut Vec<Output>) {
        let Some(broker) = self.keys.get(&id).map(|entry| entry.key.broker) else { return };
        match broker {
            Broker::Kiwoom => {
                let found = pages::<KiwoomAccountNumber>(bodies).and_then(|pages| pages.first().and_then(|page| page.account().ok()));
                let Some(entry) = self.keys.get_mut(&id) else { return };
                let KeyPhase::Authed { account, .. } = &mut entry.phase else { return };
                match found {
                    Some(account_no) => {
                        *account = AccountPhase::Known;
                        if entry.key.account_no.is_none() {
                            entry.key.account_no = Some(account_no.clone());
                            out.push(Output::Event(EngineEvent::KeyAccount { key: id, account: account_no }));
                        }
                    }
                    None => *account = AccountPhase::Backoff { until: now_ms + self.retry_ms },
                }
            }
            Broker::Toss => {
                let accounts = bodies.first().and_then(|body| toss_parse_accounts(body).ok()).unwrap_or_default();
                let owned_seats = (self.toss_seat_owner == Some(id)).then(|| self.toss_seats.current().clone());
                let Some(entry) = self.keys.get_mut(&id) else { return };
                let found = entry
                    .key
                    .account_no
                    .as_ref()
                    .and_then(|existing| accounts.iter().find(|acc| same_account_digits(existing.as_str(), acc.account_no.as_str())))
                    .or_else(|| accounts.first())
                    .cloned();
                let KeyPhase::Authed { token, socket, account, .. } = &mut entry.phase else { return };
                match found {
                    Some(found) => {
                        *account = AccountPhase::Known;
                        entry.toss_account_seq = Some(found.account_seq);
                        if entry.key.account_no.as_ref().is_none_or(|existing| !same_account_digits(existing.as_str(), found.account_no.as_str())) {
                            entry.key.account_no = Some(found.account_no.clone());
                            out.push(Output::Event(EngineEvent::KeyAccount { key: id, account: found.account_no }));
                        }
                        let (trade, orderbook) = match owned_seats {
                            Some(alloc) => (alloc.trade, alloc.orderbook),
                            None => (Vec::new(), Vec::new()),
                        };
                        entry.toss_ws.set_targets(Some(found.account_seq), trade, orderbook);
                        if *socket == SocketPhase::Disabled {
                            *socket = SocketPhase::Opening;
                            out.push(Output::WsOpen { key: id, broker: Broker::Toss, token: Some(token.clone()) });
                        }
                    }
                    None => *account = AccountPhase::Backoff { until: now_ms + self.retry_ms },
                }
            }
            Broker::Kis => {}
        }
    }

    pub(super) fn read_failed(&mut self, now_ms: i64, read: Read, code: GatewayErrorCode, text: Option<String>, out: &mut Vec<Output>) {
        match read.purpose {
            Purpose::Account => self.set_account_phase(read.key, AccountPhase::Backoff { until: now_ms + self.retry_ms }),
            Purpose::Query { request, .. }
            | Purpose::History { request, .. }
            | Purpose::OrderRows { request, .. }
            | Purpose::OrderFills { request, .. }
            | Purpose::CreditPower { request, .. }
            | Purpose::CreditEligible { request, .. }
            | Purpose::TossFundsBuyingPower { request, .. }
            | Purpose::TossFundsHoldings { request, .. } => {
                out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(code), text }));
            }
            Purpose::CreditLots(request) => {
                if code == GatewayErrorCode::BusinessRejected
                    && let Some(text) = text
                {
                    out.push(Output::Event(EngineEvent::OrderRefusal { key: request.idempotency.clone(), text }));
                }
                self.unsent(request.idempotency, code, out);
            }
            Purpose::CashLimitCheck(request) => self.unsent(request.idempotency, code, out),
            Purpose::Origin(sharers) => {
                for change in sharers.into_changes() {
                    self.unsent(change.idempotency, code, out);
                }
            }
            Purpose::Open { entry } | Purpose::Fills { entry, .. } => self.postpone_probe(now_ms, &entry, code, out),
        }
    }

    fn read_done(&mut self, now_ms: i64, read: Read, out: &mut Vec<Output>) {
        let Read { key, spec, bodies, purpose, revoked, sent_seq, .. } = read;
        match purpose {
            Purpose::Account => self.account_found(now_ms, key, &bodies, out),
            Purpose::Query { request, query, broker, account, changed_meanwhile } => {
                let mut reply = account_reply(broker, &query, &account, &bodies, now_ms);
                if matches!(query, AccountQuery::OpenOrders) && reply.is_some() && !revoked {
                    self.shelve_listing(now_ms, key, broker, &changed_meanwhile, &bodies);
                }
                if broker == Broker::Kis
                    && let Some(GatewayReply::OpenOrders { items }) = &mut reply
                    && let Some(entry) = self.keys.get_mut(&key)
                {
                    for order in items.iter_mut() {
                        if entry.kis_credit_orders.contains(&order.order_no) {
                            order.credit = true;
                        }
                    }
                    if !revoked && !changed_meanwhile.contains(&None) {
                        let open_nos: HashSet<&OrderNo> = items.iter().map(|order| &order.order_no).collect();
                        entry.kis_credit_orders.retain(|order_no| open_nos.contains(order_no) || names(&changed_meanwhile, order_no));
                    }
                }
                if !revoked
                    && let Some(entry) = self.keys.get_mut(&key)
                {
                    match (&query, &reply) {
                        (AccountQuery::BuyingPower { symbol, .. }, Some(GatewayReply::BuyingPower { power })) => {
                            if entry.order_accept_seq == sent_seq {
                                entry.buying_powers.insert(symbol.clone(), BuyingPowerState::Fresh(*power));
                            } else if !matches!(entry.buying_powers.get(symbol), Some(BuyingPowerState::Deducted { .. } | BuyingPowerState::NeedsRefresh)) {
                                entry.buying_powers.insert(symbol.clone(), BuyingPowerState::NeedsRefresh);
                            }
                        }
                        (AccountQuery::CreditBuyingPower { symbol, .. }, Some(GatewayReply::CreditBuyingPower { power })) => {
                            entry.credit_buying_powers.insert(symbol.clone(), power.clone());
                        }
                        _ => {}
                    }
                }
                answer_query(request, reply, out);
            }
            Purpose::History { request, span } => {
                let reply = match spec {
                    ReadSpec::Kiwoom { .. } => kiwoom_history(&bodies, span.from),
                    ReadSpec::Kis { .. } => kis_history(&bodies, span, now_ms),
                    ReadSpec::Toss { .. } => toss_history(&bodies),
                };
                answer_query(request, reply, out);
            }
            Purpose::OrderRows { request, day } => {
                if revoked {
                    return out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(GatewayErrorCode::NotConnected), text: None }));
                }
                let fills = Read::kiwoom(key, TradingApiId::Kt00009, kiwoom_day_fills_body(&day.yyyymmdd()), Purpose::OrderFills { request, day, rows: bodies });
                self.send_read(now_ms, fills, out);
            }
            Purpose::OrderFills { request, day, rows } => answer_query(request, kiwoom_order_events_reply(&rows, &bodies, day), out),
            Purpose::CreditPower { request, symbol } => {
                if revoked {
                    return out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(GatewayErrorCode::NotConnected), text: None }));
                }
                let power = pages::<KiwoomCreditBuyingPage>(&bodies).and_then(|pages| pages.first().and_then(|page| kiwoom_credit_buying_power(page).ok()));
                match power {
                    Some(power) => {
                        let body = kiwoom_credit_eligible_body(&symbol);
                        self.send_read(now_ms, Read::kiwoom(key, TradingApiId::Kt20017, body, Purpose::CreditEligible { request, symbol, power }), out);
                    }
                    None => answer_query(request, None, out),
                }
            }
            Purpose::CreditEligible { request, symbol, mut power } => {
                if revoked {
                    return out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(GatewayErrorCode::NotConnected), text: None }));
                }
                let parsed = pages::<KiwoomCreditEligiblePage>(&bodies).and_then(|pages| pages.first().map(kiwoom_credit_eligible));
                match parsed {
                    Some((eligible, reason)) => {
                        if !eligible {
                            power.eligible = false;
                            power.amount_won = 0;
                            power.quantity = 0;
                            power.reason = reason.or_else(|| Some(CREDIT_INELIGIBLE_TEXT.to_owned()));
                        }
                        if let Some(entry) = self.keys.get_mut(&key) {
                            entry.credit_buying_powers.insert(symbol, power.clone());
                        }
                        answer_query(request, Some(GatewayReply::CreditBuyingPower { power }), out);
                    }
                    None => answer_query(request, None, out),
                }
            }
            Purpose::TossFundsBuyingPower { request, account_seq } => {
                if revoked {
                    return out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome: failed(GatewayErrorCode::NotConnected), text: None }));
                }
                let Some(buying_power_body) = bodies.into_iter().next() else {
                    return answer_query(request, None, out);
                };
                self.send_read(now_ms, Read::toss(key, Some(account_seq), TossReadKind::Holdings, Purpose::TossFundsHoldings { request, buying_power_body }), out);
            }
            Purpose::TossFundsHoldings { request, buying_power_body } => {
                let reply = bodies.first().and_then(|holdings_body| toss_parse_funds(&buying_power_body, holdings_body).ok()).map(|funds| GatewayReply::Funds { funds });
                answer_query(request, reply, out);
            }
            Purpose::CreditLots(request) => self.credit_lots_read(now_ms, key, revoked, request, &bodies, out),
            Purpose::CashLimitCheck(request) => {
                if revoked {
                    self.unsent(request.idempotency, GatewayErrorCode::NotConnected, out);
                } else {
                    self.cash_limit_checked(now_ms, key, sent_seq, request, &bodies, out);
                }
            }
            Purpose::Origin(sharers) => self.origins_read(now_ms, key, revoked, sharers, &bodies, out),
            Purpose::Open { entry } => {
                let Some(held) = self.book.unresolved_mut(&entry).map(|held| held.clone()) else { return };
                match held.command.target().broker {
                    Broker::Kiwoom => {
                        let open = pages::<KiwoomOpenOrdersPage>(&bodies).and_then(|pages| kiwoom_open_orders(&pages, &held.command.target().broker_account, now_ms).ok());
                        let Some(open) = open else { return self.postpone_probe(now_ms, &entry, GatewayErrorCode::Unknown, out) };
                        let fills = Read::kiwoom(key, TradingApiId::Kt00007, kiwoom_fills_body(&kst_day_text(now_ms)), Purpose::Fills { entry, open });
                        self.send_read(now_ms, fills, out);
                    }
                    Broker::Kis => {
                        let open = pages::<KisOpenOrdersPage>(&bodies).and_then(|pages| kis_open_orders(&pages, now_ms).ok());
                        let Some(open) = open else { return self.postpone_probe(now_ms, &entry, GatewayErrorCode::Unknown, out) };
                        let Ok(parts) = kis_account_parts(&held.command.target().broker_account) else { return self.hand_to_user(&entry, out) };
                        let fills = Read::kis(key, KisTradingApiId::DailyFills, parts, kis_today_fills(now_ms), Purpose::Fills { entry, open });
                        self.send_read(now_ms, fills, out);
                    }
                    Broker::Toss => {
                        let open = bodies.first().and_then(|body| toss_parse_open_orders(body).ok());
                        let Some(open) = open else { return self.postpone_probe(now_ms, &entry, GatewayErrorCode::Unknown, out) };
                        let Some(account_seq) = self.keys.get(&key).and_then(|item| item.toss_account_seq) else {
                            return self.postpone_probe(now_ms, &entry, GatewayErrorCode::NotConnected, out);
                        };
                        let today = kst_iso_date(kst_today(now_ms));
                        let fills = Read::toss(key, Some(account_seq), TossReadKind::ClosedOrders { from: today.clone(), to: today }, Purpose::Fills { entry, open });
                        self.send_read(now_ms, fills, out);
                    }
                }
            }
            Purpose::Fills { entry, open } => {
                let Some(held) = self.book.unresolved_mut(&entry).map(|held| held.clone()) else { return };
                let fills = match held.command.target().broker {
                    Broker::Kiwoom => pages::<KiwoomFillsPage>(&bodies).and_then(|pages| kiwoom_fills(&pages, now_ms).ok()),
                    Broker::Kis => pages::<KisFillsPage>(&bodies).and_then(|pages| kis_fills(&pages, now_ms).ok()),
                    Broker::Toss => toss_fills_from_pages(&bodies),
                };
                let Some(fills) = fills else { return self.postpone_probe(now_ms, &entry, GatewayErrorCode::Unknown, out) };
                if self.wait_for_look_alike(now_ms, &entry) {
                    return;
                }
                let known = self.book.known_order_nos();
                let verdict = judge_placed(&held.command, held.sent_at_ms, &known, &open, &fills);
                let decision = {
                    let Some(held) = self.book.unresolved_mut(&entry) else { return };
                    apply_verdict(held, verdict, now_ms)
                };
                match decision {
                    ProbeDecision::Resolve { order_no, by } => self.resolve(&entry, order_no, by, out),
                    ProbeDecision::Recheck { .. } => {}
                    ProbeDecision::Manual => self.hand_over_ambiguous(now_ms, &entry, out),
                }
            }
        }
    }
}

fn answer_query(request: u64, reply: Option<GatewayReply>, out: &mut Vec<Output>) {
    let outcome = reply.map_or_else(|| failed(GatewayErrorCode::Unknown), |reply| GatewayOutcome::Ok { reply });
    out.push(Output::Event(EngineEvent::AccountQueryResult { request, outcome, text: None }));
}

fn account_reply(broker: Broker, query: &AccountQuery, account: &BrokerAccountNo, bodies: &[String], now_ms: i64) -> Option<GatewayReply> {
    match broker {
        Broker::Kiwoom => match query {
            AccountQuery::Balance => Some(GatewayReply::Balance { balance: kiwoom_balance(&pages::<KiwoomBalancePage>(bodies)?).ok()? }),
            AccountQuery::Holdings => Some(GatewayReply::Holdings { items: kiwoom_holdings(&pages::<KiwoomBalancePage>(bodies)?).ok()? }),
            AccountQuery::OpenOrders => Some(GatewayReply::OpenOrders { items: kiwoom_open_orders(&pages::<KiwoomOpenOrdersPage>(bodies)?, account, now_ms).ok()? }),
            AccountQuery::Fills => Some(GatewayReply::Fills { items: kiwoom_fills(&pages::<KiwoomFillsPage>(bodies)?, now_ms).ok()? }),
            AccountQuery::BuyingPower { .. } => Some(GatewayReply::BuyingPower { power: kiwoom_buying_power(pages::<KiwoomBuyingPage>(bodies)?.first()?).ok()? }),
            AccountQuery::Funds => Some(GatewayReply::Funds { funds: kiwoom_funds(pages::<KiwoomFundsPage>(bodies)?.first()?).ok()? }),
            AccountQuery::FillsRange { .. } | AccountQuery::CreditBuyingPower { .. } | AccountQuery::OrderEvents { .. } => None,
        },
        Broker::Kis => match query {
            AccountQuery::Balance => Some(GatewayReply::Balance { balance: kis_balance(&pages::<KisBalancePage>(bodies)?).ok()? }),
            AccountQuery::Holdings => Some(GatewayReply::Holdings { items: kis_holdings(&pages::<KisBalancePage>(bodies)?).ok()? }),
            AccountQuery::OpenOrders => Some(GatewayReply::OpenOrders { items: kis_open_orders(&pages::<KisOpenOrdersPage>(bodies)?, now_ms).ok()? }),
            AccountQuery::Fills => Some(GatewayReply::Fills { items: kis_fills(&pages::<KisFillsPage>(bodies)?, now_ms).ok()? }),
            AccountQuery::BuyingPower { .. } => Some(GatewayReply::BuyingPower { power: kis_buying_power(pages::<KisBuyingPage>(bodies)?.first()?).ok()? }),
            AccountQuery::CreditBuyingPower { .. } => Some(GatewayReply::CreditBuyingPower { power: kis_credit_buying_power(pages::<KisCreditBuyingPage>(bodies)?.first()?).ok()? }),
            AccountQuery::Funds => Some(GatewayReply::Funds { funds: kis_funds(&pages::<KisBalancePage>(bodies)?).ok()? }),
            AccountQuery::FillsRange { .. } | AccountQuery::OrderEvents { .. } => None,
        },
        Broker::Toss => match query {
            AccountQuery::Balance => Some(GatewayReply::Balance { balance: toss_parse_holdings(bodies.first()?).ok()?.balance }),
            AccountQuery::Holdings => Some(GatewayReply::Holdings { items: toss_parse_holdings(bodies.first()?).ok()?.holdings }),
            AccountQuery::OpenOrders => Some(GatewayReply::OpenOrders { items: toss_parse_open_orders(bodies.first()?).ok()? }),
            AccountQuery::Fills => Some(GatewayReply::Fills { items: toss_fills_from_pages(bodies)? }),
            AccountQuery::BuyingPower { price, .. } => Some(GatewayReply::BuyingPower { power: toss_parse_buying_power(bodies.first()?, *price).ok()? }),
            AccountQuery::Funds | AccountQuery::FillsRange { .. } | AccountQuery::CreditBuyingPower { .. } | AccountQuery::OrderEvents { .. } => None,
        },
    }
}

fn kis_today_fills(now_ms: i64) -> KisReadKind {
    let today = kst_day_text(now_ms);
    KisReadKind::Fills { from: today.clone(), to: today }
}

pub(super) fn pages<T: DeserializeOwned>(bodies: &[String]) -> Option<Vec<T>> {
    bodies.iter().map(|body| serde_json::from_str(body).ok()).collect()
}
