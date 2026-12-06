use std::collections::HashMap;
use std::fmt::Write as _;
use std::num::NonZeroU64;
use std::sync::Arc;

use domain::{StockCode, Symbol, SymbolInfo, Venue};
use sha2::{Digest, Sha256};

use super::journal::{BatchBegun, Begun, JournalError, Prepared, PreparedBatch};
use super::kis::{KisOrigin, KisOutbound, KisTarget, kis_order_number, kis_reason, settle_kis};
use super::memory::PriceBand;
use super::order_audit::IntentDecision;
use super::request::{BuyOrder, CancelOrder, ModifyOrder, NewOrder, OrderAck, OrderNumber, OrderPricing, OrderRoute, SellOrder, TradingRequest};
use super::service::{OpenEntry, Trading, TradingError};
use super::switch::SwitchRecord;
use super::tick;
use crate::api::{self, Broker, KiwoomEnvironment, OrderCommandKind, OrderCommandState, OrderRejectReason, OrderSide, OrderType};
use crate::kiwoom::api::StockBasicInfo;
use crate::kiwoom::error::{Category, Failure};
use crate::kiwoom::rest::{Dispatch, KiwoomError, MergeScope, Page, Priority, SendOnce, Transmitted};
use crate::kiwoom::wire::StockBasicInfoResponse;

pub(super) const DEFAULT_CONFIRM_WON: u64 = 100_000_000;
const DEFAULT_CAP_WON: u64 = 500_000_000;
const COMMAND_ID_LEN: std::ops::RangeInclusive<usize> = 8..=64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountReadiness {
    pub available: bool,
    pub confirm_won: u64,
}

#[derive(Clone, Copy)]
struct OrderLimits {
    confirm_won: u64,
    cap_won: u64,
}

impl OrderLimits {
    fn of(record: &SwitchRecord) -> OrderLimits {
        OrderLimits { confirm_won: record.confirm_won.map_or(DEFAULT_CONFIRM_WON, |won| won.min(DEFAULT_CONFIRM_WON)), cap_won: record.cap_won.map_or(DEFAULT_CAP_WON, |won| won.min(DEFAULT_CAP_WON)) }
    }
}

pub(super) enum Work {
    Place { code: StockCode, side: OrderSide, quantity: NonZeroU64, pricing: OrderPricing, venue: Venue, confirmed: bool },
    Modify { order_no: OrderNumber, price: NonZeroU64, confirmed: bool },
    Cancel { order_no: OrderNumber, listed: Option<Box<OpenEntry>> },
}

struct ResolvedTarget {
    code: StockCode,
    venue: Venue,
    remaining: NonZeroU64,
    side: OrderSide,
    price: u64,
    kis: Option<KisOrigin>,
}

enum Outbound {
    Buy(BuyOrder),
    Sell(SellOrder),
    Modify(ModifyOrder),
    Cancel(CancelOrder),
    Kis(KisOutbound),
}

enum Stop {
    Refuse(OrderRejectReason),
    Broken(String),
}

enum KiwoomBandError {
    Unusable(KiwoomError),
    Kiwoom(KiwoomError),
    Semantic(OrderRejectReason),
}

impl KiwoomBandError {
    fn into_stop(self) -> Stop {
        match self {
            KiwoomBandError::Unusable(e) | KiwoomBandError::Kiwoom(e) => e.into(),
            KiwoomBandError::Semantic(reason) => reason.into(),
        }
    }
}

impl From<OrderRejectReason> for Stop {
    fn from(reason: OrderRejectReason) -> Stop {
        Stop::Refuse(reason)
    }
}

impl From<JournalError> for Stop {
    fn from(e: JournalError) -> Stop {
        Stop::Broken(e.to_string())
    }
}

impl From<KiwoomError> for Stop {
    fn from(e: KiwoomError) -> Stop {
        Stop::Refuse(kiwoom_reason(&e))
    }
}

impl From<TradingError> for Stop {
    fn from(e: TradingError) -> Stop {
        match e {
            TradingError::Off | TradingError::FileUnusable(_) => Stop::Refuse(OrderRejectReason::OrdersOff),
            TradingError::AccountChanged => Stop::Refuse(OrderRejectReason::AccountChanged),
            TradingError::Kiwoom(e) => e.into(),
            TradingError::Kis(e) => Stop::Refuse(kis_reason(&e)),
            TradingError::NoKisAccount => Stop::Refuse(OrderRejectReason::OrdersOff),
            TradingError::KisNotConnected => Stop::Refuse(OrderRejectReason::NotConnected),
            TradingError::Journal(why) => Stop::Broken(why),
            TradingError::TailMismatch | TradingError::Unreadable(_) | TradingError::BadRequest(_) | TradingError::CommandNotFound | TradingError::UnknownAccount | TradingError::UnknownKey | TradingError::SameAccount(_) => Stop::Refuse(OrderRejectReason::KiwoomUnavailable),
        }
    }
}

fn kiwoom_reason(e: &KiwoomError) -> OrderRejectReason {
    match e {
        KiwoomError::NotConnected => OrderRejectReason::NotConnected,
        other if other.failure().is_some_and(|f| f.category() == Category::AuthBlocked) => OrderRejectReason::AuthBlocked,
        _ => OrderRejectReason::KiwoomUnavailable,
    }
}

fn kiwoom_said_no(failure: &Failure) -> bool {
    let refusing = matches!(
        failure.category(),
        Category::RateLimit | Category::TokenInvalid | Category::AuthBlocked | Category::InvalidRequest | Category::SymbolMismatch | Category::BatchLimit | Category::BusinessRejected | Category::Unsupported | Category::Unknown
    );
    match failure.http_status() {
        Some(429) => true,
        Some(status) if status < 500 => refusing && failure.return_code().is_some_and(|code| code != 0),
        _ => false,
    }
}

pub(super) struct Settled {
    pub(super) state: OrderCommandState,
    pub(super) reason: Option<OrderRejectReason>,
    pub(super) order_no: Option<String>,
    pub(super) market_closed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlacedOrder {
    pub command: api::OrderCommand,
    pub market_closed: bool,
}

fn settle(result: Result<Page<OrderAck>, KiwoomError>, transmitted: bool, orders_on: bool) -> Settled {
    let rejected = |reason, market_closed| Settled { state: OrderCommandState::Rejected, reason: Some(reason), order_no: None, market_closed };
    let unknown = || Settled { state: OrderCommandState::Unknown, reason: None, order_no: None, market_closed: false };
    match result {
        Ok(page) => match OrderNumber::parse(&page.body.ord_no) {
            Some(number) => Settled { state: OrderCommandState::Accepted, reason: None, order_no: Some(number.as_str().to_owned()), market_closed: false },
            None => unknown(),
        },
        Err(e) if e.kiwoom_unusable() && !transmitted && !orders_on => rejected(OrderRejectReason::OrdersOff, false),
        Err(e) if !transmitted => rejected(kiwoom_reason(&e), false),
        Err(e) if e.failure().is_some_and(kiwoom_said_no) => {
            let market_closed = e.failure().is_some_and(super::service::is_kiwoom_market_closed);
            rejected(OrderRejectReason::KiwoomRejected, market_closed)
        }
        Err(_) => unknown(),
    }
}

fn valid_command_id(id: &str) -> bool {
    COMMAND_ID_LEN.contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn batch_child_command_id(batch_id: &str, order_no: &str) -> String {
    let joined = format!("{batch_id}_{order_no}");
    if joined.len() <= *COMMAND_ID_LEN.end() {
        return joined;
    }
    let digest = Sha256::digest(joined.as_bytes());
    let mut id = String::from("batch_");
    for byte in &digest[..24] {
        let _ = write!(id, "{byte:02x}");
    }
    id
}

fn positive(value: u64, what: &'static str) -> Result<NonZeroU64, TradingError> {
    NonZeroU64::new(value).filter(|v| i64::try_from(v.get()).is_ok()).ok_or(TradingError::BadRequest(what))
}

fn kis_target(target: &ResolvedTarget, order_no: &OrderNumber) -> Result<KisTarget, Stop> {
    KisTarget::of(target.kis.as_ref(), order_no, target.remaining).ok_or(Stop::Refuse(OrderRejectReason::InvalidOrder))
}

impl Trading {
    fn order_number(&self, text: &str) -> Result<OrderNumber, TradingError> {
        match self.broker() {
            Broker::Kiwoom => OrderNumber::parse(text).ok_or(TradingError::BadRequest("주문번호는 7자리 숫자여야 합니다")),
            Broker::Kis => kis_order_number(text).ok_or(TradingError::BadRequest("주문번호는 10자리까지의 숫자여야 합니다")),
        }
    }

    pub(super) async fn ready(&self) -> Result<(), TradingError> {
        self.recovered.get_or_init(|| async { self.journal.recover(self.clock.now().unix()).await.map_err(|e| e.to_string()) }).await.clone().map_err(TradingError::Journal)
    }

    pub(super) fn start_recovery(self: &Arc<Self>) {
        let trading = self.clone();
        tokio::spawn(async move {
            if let Err(e) = trading.ready().await {
                tracing::error!(error = %e, "명령 저널을 복구하지 못했습니다");
            }
        });
    }

    fn turn_of(&self, account_ref: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.turns.lock().expect("명령 줄 잠금").entry(account_ref.to_owned()).or_default().clone()
    }

    fn account_ref_of_record(record: SwitchRecord) -> Result<String, TradingError> {
        record.account_ref.ok_or(TradingError::Off)
    }

    async fn ensure_current_account(&self, account_ref: &str) -> Result<(), TradingError> {
        if Self::account_ref_of_record(self.enabled_record().await?)? != account_ref {
            return Err(TradingError::AccountChanged);
        }
        Ok(())
    }

    pub async fn place(self: &Arc<Self>, input: api::OrderPlaceInput) -> Result<api::OrderCommand, TradingError> {
        self.place_with_detail(input).await.map(|placed| placed.command)
    }

    pub async fn place_with_detail(self: &Arc<Self>, input: api::OrderPlaceInput) -> Result<PlacedOrder, TradingError> {
        if !valid_command_id(&input.command_id) {
            return Err(TradingError::BadRequest("command_id는 영문자·숫자·`-`·`_` 8~64자여야 합니다"));
        }
        let code = StockCode::parse(&input.code).map_err(|_| TradingError::BadRequest("종목코드가 올바르지 않습니다"))?;
        let quantity = positive(input.quantity, "수량은 0보다 크고 너무 크지 않아야 합니다")?;
        let pricing = match (input.order_type, input.price) {
            (OrderType::Limit, Some(price)) => OrderPricing::Limit(positive(price, "가격은 0보다 크고 너무 크지 않아야 합니다")?),
            (OrderType::Limit, None) => return Err(TradingError::BadRequest("지정가 주문은 가격이 필요합니다")),
            (OrderType::Market | OrderType::BestLimit, Some(price)) if price > 0 => return Err(TradingError::BadRequest("시장가·최유리지정가 주문에는 가격을 지정할 수 없습니다")),
            (OrderType::Market, _) => OrderPricing::Market,
            (OrderType::BestLimit, _) => OrderPricing::BestLimit,
        };
        let venue = input.venue.map_or(Venue::Krx, Into::into);
        let account_ref = Self::account_ref_of_record(self.enabled_record().await?)?;
        let kind = match input.side {
            OrderSide::Buy => OrderCommandKind::Buy,
            OrderSide::Sell => OrderCommandKind::Sell,
        };
        let prepared = Prepared { command_id: input.command_id, account_ref, kind, order_type: Some(input.order_type), code: Some(code.as_str().to_owned()), venue: Some(venue), quantity: Some(quantity.get()), price: pricing.limit_price(), target_order_no: None };
        let work = Work::Place { code, side: input.side, quantity, pricing, venue, confirmed: input.confirm_high_value };
        self.run_one_detail(prepared, work).await
    }

    pub async fn modify(self: &Arc<Self>, input: api::OrderModifyInput) -> Result<api::OrderCommand, TradingError> {
        if !valid_command_id(&input.command_id) {
            return Err(TradingError::BadRequest("command_id는 영문자·숫자·`-`·`_` 8~64자여야 합니다"));
        }
        let order_no = self.order_number(&input.order_no)?;
        let price = positive(input.price, "가격은 0보다 크고 너무 크지 않아야 합니다")?;
        let account_ref = Self::account_ref_of_record(self.enabled_record().await?)?;
        let prepared = Prepared { command_id: input.command_id, account_ref, kind: OrderCommandKind::Modify, order_type: None, code: None, venue: None, quantity: None, price: Some(price.get()), target_order_no: Some(order_no.as_str().to_owned()) };
        self.run_one(prepared, Work::Modify { order_no, price, confirmed: input.confirm_high_value }).await
    }

    pub async fn cancel(self: &Arc<Self>, input: api::OrderCancelInput) -> Result<api::OrderCommand, TradingError> {
        if !valid_command_id(&input.command_id) {
            return Err(TradingError::BadRequest("command_id는 영문자·숫자·`-`·`_` 8~64자여야 합니다"));
        }
        let order_no = self.order_number(&input.order_no)?;
        let account_ref = Self::account_ref_of_record(self.enabled_record().await?)?;
        let prepared = Prepared { command_id: input.command_id, account_ref, kind: OrderCommandKind::Cancel, order_type: None, code: None, venue: None, quantity: None, price: None, target_order_no: Some(order_no.as_str().to_owned()) };
        self.run_one(prepared, Work::Cancel { order_no, listed: None }).await
    }

    pub async fn cancel_batch(self: &Arc<Self>, input: api::OrderCancelBatchInput) -> Result<api::OrderCommands, TradingError> {
        if !valid_command_id(&input.batch_id) {
            return Err(TradingError::BadRequest("batch_id는 영문자·숫자·`-`·`_` 8~64자여야 합니다"));
        }
        let code = StockCode::parse(&input.code).map_err(|_| TradingError::BadRequest("종목코드가 올바르지 않습니다"))?;
        positive(input.price, "가격은 0보다 크고 너무 크지 않아야 합니다")?;
        let this = self.clone();
        let account_ref = Self::account_ref_of_record(self.enabled_record().await?)?;
        tokio::spawn(async move { this.cancel_batch_detached(input, code, account_ref).await }).await.map_err(|_| TradingError::Journal("일괄 취소 작업이 끝나지 못했습니다".to_owned()))?
    }

    async fn cancel_batch_detached(self: &Arc<Self>, input: api::OrderCancelBatchInput, code: StockCode, account_ref: String) -> Result<api::OrderCommands, TradingError> {
        self.ready().await?;
        let batch = PreparedBatch { batch_id: input.batch_id.clone(), account_ref: account_ref.clone(), code: code.as_str().to_owned(), side: input.side, price: input.price };
        if let Some(recorded) = self.journal.existing_batch(&batch).await? {
            return self.batch_reply(account_ref, recorded).await;
        }
        let turn = self.turn_of(&account_ref);
        let _turn = turn.lock().await;
        self.ensure_current_account(&account_ref).await?;
        let (open_account_ref, entries) = self.open_entries(Priority::Order).await?;
        if open_account_ref != account_ref {
            return Err(TradingError::AccountChanged);
        }
        self.ensure_current_account(&account_ref).await?;
        let listed: HashMap<String, OpenEntry> = entries.into_iter().filter(|e| e.order.code == code.as_str() && e.order.side == input.side && e.order.price == input.price && e.order.open_quantity > 0).map(|e| (e.order.order_no.clone(), e)).collect();
        let mut targets: Vec<String> = listed.keys().cloned().collect();
        targets.sort();
        let cancels: Vec<Prepared> = targets.iter().map(|order_no| Prepared { command_id: batch_child_command_id(&input.batch_id, order_no), account_ref: account_ref.clone(), kind: OrderCommandKind::Cancel, order_type: None, code: None, venue: None, quantity: None, price: None, target_order_no: Some(order_no.clone()) }).collect();
        let begun = self.journal.begin_batch(&batch, &cancels, self.clock.now().unix()).await?;
        let BatchBegun::Created(commands) = &begun else {
            return self.batch_reply(account_ref, begun).await;
        };
        for command in commands.iter().filter(|c| c.state == OrderCommandState::Prepared) {
            let target = self.order_number(command.target_order_no.as_deref().expect("일괄 취소 명령은 대상 주문번호를 가진다")).expect("목록에서 읽은 주문번호는 형식을 이미 확인했다");
            let listed = listed.get(target.as_str()).cloned().map(Box::new);
            if let Err(e) = self.execute(&command.command_id, &account_ref, Work::Cancel { order_no: target, listed }).await {
                tracing::error!(error = %e, "일괄 취소의 한 명령이 저널 오류로 끝났습니다");
            }
        }
        self.notify(account_ref.clone());
        self.batch_reply(account_ref, begun).await
    }

    async fn batch_reply(&self, account_ref: String, begun: BatchBegun) -> Result<api::OrderCommands, TradingError> {
        let mut commands = match begun {
            BatchBegun::Created(commands) | BatchBegun::Existing(commands) => commands,
            BatchBegun::DifferentRequest => return Err(TradingError::BadRequest("같은 batch_id가 다른 내용으로 왔습니다")),
        };
        for command in &mut commands {
            if let Some(done) = self.journal.get(&command.command_id).await? {
                *command = done;
            }
        }
        let blocked = self.journal.blocking_unknown(&account_ref).await? > 0;
        Ok(api::OrderCommands { account_ref, blocked, commands })
    }

    pub async fn command(&self, command_id: &str) -> Result<api::OrderCommand, TradingError> {
        self.ready().await?;
        self.journal.get(command_id).await?.ok_or(TradingError::CommandNotFound)
    }

    pub async fn command_with_detail(&self, command_id: &str) -> Result<PlacedOrder, TradingError> {
        self.ready().await?;
        let (command, market_closed) = self.journal.get_detail(command_id).await?.ok_or(TradingError::CommandNotFound)?;
        Ok(PlacedOrder { command, market_closed })
    }

    pub async fn commands(&self) -> Result<api::OrderCommands, TradingError> {
        self.ready().await?;
        let account_ref = Self::account_ref_of_record(self.enabled_record().await?)?;
        let commands = self.journal.recent(&account_ref).await?;
        let blocked = self.journal.blocking_unknown(&account_ref).await? > 0;
        Ok(api::OrderCommands { account_ref, blocked, commands })
    }

    pub async fn reconcile(self: &Arc<Self>) -> Result<api::OrderReconciliation, TradingError> {
        self.ready().await?;
        let account_ref = Self::account_ref_of_record(self.enabled_record().await?)?;
        let turn = self.turn_of(&account_ref);
        let _turn = turn.lock().await;
        self.ensure_current_account(&account_ref).await?;
        let (open_account_ref, entries) = self.open_entries(Priority::Order).await?;
        if open_account_ref != account_ref {
            return Err(TradingError::AccountChanged);
        }
        let executions = self.executions_at(Priority::Order).await?;
        if executions.account_ref != account_ref {
            return Err(TradingError::AccountChanged);
        }
        self.ensure_current_account(&account_ref).await?;
        let cleared = self.journal.mark_reconciled(&account_ref, self.clock.now().unix()).await?;
        tracing::info!(cleared, "미체결과 당일 체결을 다시 조회해 결과 불명 명령을 대조했습니다");
        let audit = self.clone();
        tokio::spawn(async move { audit.revive_order_audit().await });
        self.notify(account_ref.clone());
        Ok(api::OrderReconciliation { account_ref, cleared, open_orders: entries.into_iter().map(|e| e.order).collect(), executions: executions.executions })
    }

    async fn run_one(self: &Arc<Self>, prepared: Prepared, work: Work) -> Result<api::OrderCommand, TradingError> {
        self.run_one_detail(prepared, work).await.map(|placed| placed.command)
    }

    async fn run_one_detail(self: &Arc<Self>, prepared: Prepared, work: Work) -> Result<PlacedOrder, TradingError> {
        let this = self.clone();
        tokio::spawn(async move { this.run_one_detached(prepared, work).await }).await.map_err(|_| TradingError::Journal("명령 작업이 끝나지 못했습니다".to_owned()))?
    }

    async fn run_one_detached(self: &Arc<Self>, prepared: Prepared, work: Work) -> Result<PlacedOrder, TradingError> {
        self.ready().await?;
        let command = match self.journal.begin(&prepared, self.clock.now().unix()).await? {
            Begun::Created(command) => command,
            Begun::Existing { command, market_closed } => return Ok(PlacedOrder { command, market_closed }),
            Begun::DifferentRequest => return Err(TradingError::BadRequest("같은 command_id가 다른 내용으로 왔습니다")),
        };
        let turn = self.turn_of(&command.account_ref);
        let _turn = turn.lock().await;
        let (latest, market_closed) = self.journal.get_detail(&command.command_id).await?.ok_or(TradingError::CommandNotFound)?;
        if latest.state != OrderCommandState::Prepared {
            return Ok(PlacedOrder { command: latest, market_closed });
        }
        let done = self.execute(&command.command_id, &command.account_ref, work).await;
        self.notify(command.account_ref.clone());
        done
    }

    async fn execute(&self, command_id: &str, account_ref: &str, work: Work) -> Result<PlacedOrder, TradingError> {
        let now = || self.clock.now().unix();
        let outbound = match self.vet(command_id, account_ref, &work).await {
            Ok(outbound) => outbound,
            Err(Stop::Refuse(reason)) => {
                self.journal.reject(command_id, reason, now()).await?;
                let command = self.journal.get(command_id).await?.ok_or(TradingError::CommandNotFound)?;
                return Ok(PlacedOrder { command, market_closed: false });
            }
            Err(Stop::Broken(why)) => return Err(TradingError::Journal(why)),
        };
        let permit = match self.record_audit_intent(command_id, &work).await {
            Ok(IntentDecision::Permit(permit)) => permit,
            Ok(IntentDecision::DuplicateExisting(existing)) => {
                self.journal.finish_without_sending(command_id, existing.command.state, existing.command.reason, existing.command.order_no.as_deref(), existing.market_closed, now()).await?;
                let command = self.journal.get(command_id).await?.ok_or(TradingError::CommandNotFound)?;
                return Ok(PlacedOrder { command, market_closed: existing.market_closed });
            }
            Ok(IntentDecision::DuplicateUnknown) => {
                self.journal.finish_without_sending(command_id, OrderCommandState::Unknown, None, None, false, now()).await?;
                let command = self.journal.get(command_id).await?.ok_or(TradingError::CommandNotFound)?;
                return Ok(PlacedOrder { command, market_closed: false });
            }
            Err(reason) => {
                self.journal.reject(command_id, reason, now()).await?;
                let command = self.journal.get(command_id).await?.ok_or(TradingError::CommandNotFound)?;
                return Ok(PlacedOrder { command, market_closed: false });
            }
        };
        self.journal.mark_sending(command_id, now()).await?;
        let (settled, audited) = self.send_permitted(account_ref, outbound, permit).await;
        if matches!(settled.state, OrderCommandState::Accepted | OrderCommandState::Unknown) {
            self.recent_open.forget();
        }
        if let Err(e) = self.journal.finish_sending(command_id, settled.state, settled.reason, settled.order_no.as_deref(), settled.market_closed, now()).await {
            tracing::error!(error = %e, "보낸 뒤 결과를 저널에 쓰지 못했습니다. 결과 불명으로 남깁니다");
            let _ = self.journal.finish_sending(command_id, OrderCommandState::Unknown, None, None, false, now()).await;
            self.report_audit_result(audited);
            return Err(e.into());
        }
        self.report_audit_result(audited);
        if matches!(work, Work::Modify { .. } | Work::Cancel { .. }) && settled.state == OrderCommandState::Unknown {
            let _ = self.open_entries(Priority::Screen).await;
        }
        let command = self.journal.get(command_id).await?.ok_or(TradingError::CommandNotFound)?;
        Ok(PlacedOrder { command, market_closed: settled.market_closed })
    }

    async fn send_permitted(&self, account_ref: &str, outbound: Outbound, permit: crate::order_audit::SendPermit) -> (Settled, Option<crate::order_audit::AuditedIntent>) {
        let orders_on = || self.open.load(std::sync::atomic::Ordering::SeqCst);
        match outbound {
            Outbound::Kis(outbound) => match self.kis_desk_for_ref(account_ref).await {
                Ok(desk) => {
                    let (result, transmitted, audited) = self.kis_send_once(&desk, &outbound, permit).await;
                    let settled = settle_kis(result, transmitted, orders_on());
                    (Settled { state: settled.state, reason: settled.reason, order_no: settled.order_no, market_closed: false }, audited)
                }
                Err(TradingError::AccountChanged) => (Settled { state: OrderCommandState::Rejected, reason: Some(OrderRejectReason::AccountChanged), order_no: None, market_closed: false }, permit.into_audited()),
                Err(_) => {
                    let settled = settle_kis(Err(crate::kis::rest::KisError::NotAdmitted), false, orders_on());
                    (Settled { state: settled.state, reason: settled.reason, order_no: settled.order_no, market_closed: false }, permit.into_audited())
                }
            },
            kiwoom => {
                let (result, transmitted, audited) = self.send_once(kiwoom, permit).await;
                (settle(result, transmitted.happened(), orders_on()), audited)
            }
        }
    }

    async fn send_once(&self, outbound: Outbound, permit: crate::order_audit::SendPermit) -> (Result<Page<OrderAck>, KiwoomError>, Transmitted, Option<crate::order_audit::AuditedIntent>) {
        match outbound {
            Outbound::Buy(order) => self.dispatch_once(&order, permit).await,
            Outbound::Sell(order) => self.dispatch_once(&order, permit).await,
            Outbound::Modify(order) => self.dispatch_once(&order, permit).await,
            Outbound::Cancel(order) => self.dispatch_once(&order, permit).await,
            Outbound::Kis(_) => (Err(KiwoomError::NotConnected), Transmitted::default(), permit.into_audited()),
        }
    }

    async fn dispatch_once<R: TradingRequest<Response = OrderAck>>(&self, request: &R, permit: crate::order_audit::SendPermit) -> (Result<Page<OrderAck>, KiwoomError>, Transmitted, Option<crate::order_audit::AuditedIntent>) {
        let body = serde_json::to_string(request).expect("요청 타입은 언제나 직렬화된다");
        let open = self.open.clone();
        let transmitted = Transmitted::default();
        let call = Dispatch {
            endpoint: R::API_ID.into(),
            body,
            cont: None,
            priority: Priority::Order,
            scope: MergeScope::default(),
            admit: Some(Arc::new(move || open.load(std::sync::atomic::Ordering::SeqCst))),
            once: Some(SendOnce { transmitted: transmitted.clone() }),
        };
        let result = match self.rest() {
            Ok(rest) => rest.call_endpoint(call, |_| true).await,
            Err(_) => Err(KiwoomError::NotConnected),
        };
        (result, transmitted, permit.into_audited())
    }

    fn info_of(&self, code: StockCode) -> Result<SymbolInfo, Stop> {
        let directory = self.symbols.updates().borrow().clone();
        directory.and_then(|dir| dir.get(Symbol::Stock(code)).cloned()).ok_or(Stop::Refuse(OrderRejectReason::UnknownSymbol))
    }

    pub(super) async fn readiness(&self, account_ref: &str) -> AccountReadiness {
        let Ok(record) = self.enabled_record().await else {
            return AccountReadiness { available: false, confirm_won: DEFAULT_CONFIRM_WON };
        };
        let confirm_won = OrderLimits::of(&record).confirm_won;
        if record.account_ref.as_deref() != Some(account_ref) || self.is_mismatched() {
            return AccountReadiness { available: false, confirm_won };
        }
        let broker_ok = match self.broker() {
            Broker::Kiwoom => self.rest().is_ok_and(|rest| rest.blocked().is_none()),
            Broker::Kis => self.kis_desk().is_ok_and(|desk| desk.rest.auth().halted().is_none()),
        };
        if !broker_ok {
            return AccountReadiness { available: false, confirm_won };
        }
        let unknown_clear = self.journal.blocking_unknown(account_ref).await.is_ok_and(|count| count == 0);
        AccountReadiness { available: unknown_clear, confirm_won }
    }

    async fn vet(&self, command_id: &str, account_ref: &str, work: &Work) -> Result<Outbound, Stop> {
        let record = self.enabled_record().await?;
        if record.account_ref.as_deref() != Some(account_ref) {
            return Err(OrderRejectReason::AccountChanged.into());
        }
        let limits = OrderLimits::of(&record);
        let mock = match self.broker() {
            Broker::Kiwoom => {
                let rest = self.rest()?;
                if let Some(blocked) = rest.blocked() {
                    return Err(blocked.into());
                }
                rest.environment() == KiwoomEnvironment::Mock
            }
            Broker::Kis => {
                let desk = self.kis_desk()?;
                if desk.rest.auth().halted().is_some() {
                    return Err(OrderRejectReason::AuthBlocked.into());
                }
                false
            }
        };
        match work {
            Work::Place { code, side, quantity, pricing, venue, confirmed } => {
                if self.journal.blocking_unknown(account_ref).await? > 0 {
                    return Err(OrderRejectReason::UnknownPending.into());
                }
                if mock && *venue != Venue::Krx {
                    return Err(OrderRejectReason::MockKrxOnly.into());
                }
                let info = self.info_of(*code)?;
                if *venue == Venue::Nxt && !info.nxt_enabled {
                    return Err(OrderRejectReason::NxtUnavailable.into());
                }
                let (check_price, amount) = match *pricing {
                    OrderPricing::Limit(price) => {
                        let amount = price.get().checked_mul(quantity.get()).ok_or(OrderRejectReason::InvalidOrder)?;
                        check_terms(price.get(), amount, info.kind, *confirmed, limits)?;
                        self.verified(Priority::Order).await?;
                        self.check_price_band(*code, price.get()).await?;
                        (price.get(), amount)
                    }
                    OrderPricing::Market | OrderPricing::BestLimit => {
                        self.verified(Priority::Order).await?;
                        let upper = self.price_band(*code).await?.upper();
                        let amount = upper.checked_mul(quantity.get()).ok_or(OrderRejectReason::InvalidOrder)?;
                        check_amount_limits(amount, *confirmed, limits)?;
                        (upper, amount)
                    }
                };
                if *side == OrderSide::Buy {
                    let orderable = self.orderable_at(*code, OrderSide::Buy, check_price, Priority::Order).await?;
                    if amount > orderable.amount {
                        return Err(OrderRejectReason::BuyOverBuyingPower.into());
                    }
                }
                if self.broker() == Broker::Kis {
                    return Ok(Outbound::Kis(KisOutbound::place(*side, *venue, *code, *quantity, *pricing)));
                }
                let order = NewOrder::new(OrderRoute::from(*venue), *code, *quantity, *pricing);
                Ok(match side {
                    OrderSide::Buy => Outbound::Buy(BuyOrder(order)),
                    OrderSide::Sell => Outbound::Sell(SellOrder(order)),
                })
            }
            Work::Modify { order_no, price, confirmed } => {
                let target = self.resolve_target(command_id, order_no, true, None).await?;
                let kis = if self.broker() == Broker::Kis { Some(kis_target(&target, order_no)?) } else { None };
                let ResolvedTarget { code, venue, remaining, side, price: original_price, .. } = target;
                let info = self.info_of(code)?;
                if venue == Venue::Nxt && !info.nxt_enabled {
                    return Err(OrderRejectReason::NxtUnavailable.into());
                }
                let amount = price.get().checked_mul(remaining.get()).ok_or(OrderRejectReason::InvalidOrder)?;
                check_terms(price.get(), amount, info.kind, *confirmed, limits)?;
                self.check_price_band(code, price.get()).await?;
                if side == OrderSide::Buy && price.get() > original_price {
                    let added = (price.get() - original_price).checked_mul(remaining.get()).ok_or(OrderRejectReason::InvalidOrder)?;
                    if added > self.orderable_at(code, OrderSide::Buy, price.get(), Priority::Order).await?.amount {
                        return Err(OrderRejectReason::BuyOverBuyingPower.into());
                    }
                }
                Ok(match kis {
                    Some(target) => Outbound::Kis(KisOutbound::Modify { target, price: *price }),
                    None => Outbound::Modify(ModifyOrder::new(OrderRoute::from(venue), order_no, code, remaining, *price)),
                })
            }
            Work::Cancel { order_no, listed } => {
                let target = self.resolve_target(command_id, order_no, false, listed.as_deref().cloned()).await?;
                if self.broker() == Broker::Kis {
                    return Ok(Outbound::Kis(KisOutbound::Cancel { target: kis_target(&target, order_no)? }));
                }
                Ok(Outbound::Cancel(CancelOrder::new(OrderRoute::from(target.venue), order_no, target.code, target.remaining)))
            }
        }
    }

    async fn find_open_entry(&self, order_no: &OrderNumber) -> Result<Option<OpenEntry>, Stop> {
        let account = self.verified(Priority::Order).await?;
        if let Some(entry) = self.recent_open.find(&account.account_ref, self.clock.now().unix(), order_no.as_str()) {
            return Ok(Some(entry));
        }
        let (_, entries) = self.open_entries(Priority::Order).await?;
        Ok(entries.into_iter().find(|e| e.order.order_no == order_no.as_str()))
    }

    async fn resolve_target(&self, command_id: &str, order_no: &OrderNumber, needs_limit_order: bool, listed: Option<OpenEntry>) -> Result<ResolvedTarget, Stop> {
        let found = match listed {
            Some(entry) => {
                self.verified(Priority::Order).await?;
                Some(entry)
            }
            None => self.find_open_entry(order_no).await?,
        };
        let entry = found.filter(|e| e.order.open_quantity > 0).ok_or(OrderRejectReason::OrderNotFound)?;
        if needs_limit_order && !entry.ordinary_limit {
            return Err(OrderRejectReason::InvalidOrder.into());
        }
        let code = StockCode::parse(&entry.order.code).map_err(|_| OrderRejectReason::InvalidOrder)?;
        let remaining = NonZeroU64::new(entry.order.open_quantity).ok_or(OrderRejectReason::OrderNotFound)?;
        let venue: Venue = entry.order.venue.into();
        self.journal.resolve_target(command_id, code.as_str(), venue, remaining.get(), self.clock.now().unix()).await?;
        Ok(ResolvedTarget { code, venue, remaining, side: entry.order.side, price: entry.order.price, kis: entry.kis })
    }

    async fn fetch_kiwoom_price_band_on(&self, rest: &crate::kiwoom::rest::KiwoomRest, code: StockCode) -> Result<PriceBand, KiwoomBandError> {
        let reply = match rest.call(&StockBasicInfo::new(code), None, Priority::Order, MergeScope::default()).await {
            Ok(reply) => reply,
            Err(e) if e.kiwoom_unusable() => return Err(KiwoomBandError::Unusable(e)),
            Err(e) => return Err(KiwoomBandError::Kiwoom(e)),
        };
        let StockBasicInfoResponse::Found { fundamentals, .. } = reply.body else {
            return Err(KiwoomBandError::Semantic(OrderRejectReason::UnknownSymbol));
        };
        PriceBand::from_limits(fundamentals.upper_limit_won, fundamentals.lower_limit_won).ok_or(KiwoomBandError::Semantic(OrderRejectReason::LimitsUnavailable))
    }

    async fn fetch_kiwoom_price_band(&self, code: StockCode) -> Result<PriceBand, Stop> {
        let primary = self.rest()?;
        let primary_err = match self.fetch_kiwoom_price_band_on(&primary, code).await {
            Ok(band) => return Ok(band),
            Err(KiwoomBandError::Semantic(reason)) => return Err(reason.into()),
            Err(err) => err,
        };
        if !primary.same_lane(&self.quote_rest) {
            match self.fetch_kiwoom_price_band_on(&self.quote_rest, code).await {
                Ok(band) => return Ok(band),
                Err(KiwoomBandError::Unusable(_)) => {
                    if let Some(rest) = self.connected_kis_rest() {
                        return self.fetch_kis_price_band(&rest, code).await;
                    }
                    return Err(primary_err.into_stop());
                }
                Err(fallback_err) => return Err(fallback_err.into_stop()),
            }
        }
        if matches!(primary_err, KiwoomBandError::Unusable(_))
            && let Some(rest) = self.connected_kis_rest()
        {
            return self.fetch_kis_price_band(&rest, code).await;
        }
        Err(primary_err.into_stop())
    }

    async fn fetch_kis_price_band(&self, rest: &crate::kis::rest::KisRest, code: StockCode) -> Result<PriceBand, Stop> {
        self.kis_price_band(rest, code).await?.ok_or_else(|| OrderRejectReason::LimitsUnavailable.into())
    }

    async fn fetch_price_band(&self, code: StockCode) -> Result<PriceBand, Stop> {
        let band = match self.broker() {
            Broker::Kis => {
                let desk = self.kis_desk()?;
                self.fetch_kis_price_band(&desk.rest, code).await?
            }
            Broker::Kiwoom => self.fetch_kiwoom_price_band(code).await?,
        };
        self.bands.remember(code, self.clock.now().kst_date(), band);
        Ok(band)
    }

    async fn price_band(&self, code: StockCode) -> Result<PriceBand, Stop> {
        if let Some(band) = self.bands.of_day(code, self.clock.now().kst_date()) {
            return Ok(band);
        }
        self.fetch_price_band(code).await
    }

    async fn check_price_band(&self, code: StockCode, price: u64) -> Result<(), Stop> {
        if self.bands.of_day(code, self.clock.now().kst_date()).is_some_and(|band| band.contains(price)) {
            return Ok(());
        }
        if self.fetch_price_band(code).await?.contains(price) {
            return Ok(());
        }
        Err(OrderRejectReason::OutOfLimit.into())
    }
}

fn check_amount_limits(amount: u64, confirmed: bool, limits: OrderLimits) -> Result<(), Stop> {
    if amount > limits.cap_won {
        return Err(OrderRejectReason::OverSingleOrderCap.into());
    }
    if amount >= limits.confirm_won && !confirmed {
        return Err(OrderRejectReason::HighValueUnconfirmed.into());
    }
    Ok(())
}

fn check_terms(price: u64, amount: u64, kind: domain::SymbolKind, confirmed: bool, limits: OrderLimits) -> Result<(), Stop> {
    if !tick::is_on_tick(price, kind) {
        return Err(OrderRejectReason::OffTick.into());
    }
    check_amount_limits(amount, confirmed, limits)
}
