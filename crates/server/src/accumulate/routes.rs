use std::collections::{HashMap, HashSet};
use std::num::NonZeroU64;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::Json;
use axum::routing::{get, post, put};
use domain::{KstDate, KstTime, StockCode, Symbol, TimeOfDay, Weekday};

use super::schedule::{next_run_date, scheduled_time};
use super::store::StoreError;
use super::types::{
    AccumulateRule, AccumulateRun, AccumulateSettings, AtMinute, Basis, Cycle, DayOfMonth, MonthDay, OrderKind, Outcome, RuleMode, RunFilter, RunTrigger, SkipReason, Weekdays, Won,
};
use crate::api::{self, UnixSeconds};
use crate::http::{ApiFailure, AppState};

const BODY_LIMIT: usize = 8 * 1024;
const ORDER_HEADER: &str = "x-vally-order";
const DEFAULT_RUN_PAGE_LIMIT: u32 = 50;
const MAX_RUN_PAGE_LIMIT: u32 = 200;
const MAX_ACCOUNT_REF_LEN: usize = 64;

pub fn routes(state: Arc<AppState>) -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/accumulate", get(overview))
        .route("/api/accumulate/rules", post(create_rule))
        .route("/api/accumulate/rules/{id}", put(update_rule).delete(delete_rule))
        .route("/api/accumulate/rules/{id}/mode", put(set_rule_mode))
        .route("/api/accumulate/rules/{id}/dry-run", post(dry_run_rule))
        .route("/api/accumulate/settings", put(update_settings))
        .route("/api/accumulate/runs", get(list_runs))
        .layer(middleware::from_fn_with_state(state, crate::write_guard::guard_writes))
}

fn has_order_header(headers: &HeaderMap) -> bool {
    headers.get(ORDER_HEADER).and_then(|value| value.to_str().ok()) == Some("1")
}

fn require_order_header(headers: &HeaderMap) -> Result<(), ApiFailure> {
    if has_order_header(headers) {
        Ok(())
    } else {
        Err(ApiFailure::bad_request("이 요청은 받지 않습니다: X-Vally-Order: 1 헤더가 없습니다"))
    }
}

async fn read_json<T: serde::de::DeserializeOwned>(body: Body) -> Result<T, ApiFailure> {
    let bytes = axum::body::to_bytes(body, BODY_LIMIT).await.map_err(|_| ApiFailure::bad_request("본문 형식이 올바르지 않습니다"))?;
    serde_json::from_slice(&bytes).map_err(|_| ApiFailure::bad_request("본문 형식이 올바르지 않습니다"))
}

fn store_failure(error: StoreError) -> ApiFailure {
    tracing::error!(%error, "주식 모으기 저장소 오류");
    ApiFailure::new(api::ApiErrorCode::Internal, "주식 모으기 자료를 읽거나 쓰지 못했습니다")
}

fn new_rule_id() -> String {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("운영체제 난수를 읽을 수 있어야 한다");
    let mut id = String::with_capacity(21);
    id.push_str("rule-");
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(&mut id, "{byte:02x}");
    }
    id
}

fn symbol_name_of(st: &AppState, code: StockCode) -> Option<String> {
    st.symbols
        .updates()
        .borrow()
        .as_ref()
        .and_then(|dir| dir.get(Symbol::Stock(code)).map(|info| info.name.clone()))
}

fn missed_cutoff(day: KstDate) -> KstTime {
    KstTime::from_kst_civil(day, TimeOfDay::hms(15, 16, 0).expect("15:16은 유효한 시각이다"))
}

fn next_run_at_for(st: &AppState, rule: &AccumulateRule, ran_today: bool, now: KstTime) -> Option<UnixSeconds> {
    if !rule.enabled {
        return None;
    }
    let today = now.kst_date();
    let today_run_at = scheduled_time(today, rule.at_minute);
    let skip_today = ran_today || now >= missed_cutoff(today) || rule.created_at > today_run_at.unix();
    next_run_date(rule.cycle, today, skip_today, |day| st.accumulate.is_trading_day(day)).map(|day| UnixSeconds(scheduled_time(day, rule.at_minute).unix()))
}

fn mode_to_api(mode: RuleMode) -> api::AccumulateRuleMode {
    match mode {
        RuleMode::DryRun => api::AccumulateRuleMode::DryRun,
        RuleMode::Live => api::AccumulateRuleMode::Live,
    }
}

fn mode_from_api(mode: api::AccumulateRuleMode) -> RuleMode {
    match mode {
        api::AccumulateRuleMode::DryRun => RuleMode::DryRun,
        api::AccumulateRuleMode::Live => RuleMode::Live,
    }
}

fn order_kind_to_api(kind: OrderKind) -> api::AccumulateOrderKind {
    match kind {
        OrderKind::Market => api::AccumulateOrderKind::Market,
        OrderKind::LimitCurrent => api::AccumulateOrderKind::LimitCurrent,
        OrderKind::BestLimit => api::AccumulateOrderKind::BestLimit,
    }
}

fn order_kind_from_api(kind: api::AccumulateOrderKind) -> OrderKind {
    match kind {
        api::AccumulateOrderKind::Market => OrderKind::Market,
        api::AccumulateOrderKind::LimitCurrent => OrderKind::LimitCurrent,
        api::AccumulateOrderKind::BestLimit => OrderKind::BestLimit,
    }
}

fn weekday_to_api(day: Weekday) -> Option<api::AccumulateWeekday> {
    match day {
        Weekday::Mon => Some(api::AccumulateWeekday::Mon),
        Weekday::Tue => Some(api::AccumulateWeekday::Tue),
        Weekday::Wed => Some(api::AccumulateWeekday::Wed),
        Weekday::Thu => Some(api::AccumulateWeekday::Thu),
        Weekday::Fri => Some(api::AccumulateWeekday::Fri),
        Weekday::Sat | Weekday::Sun => None,
    }
}

fn weekday_from_api(day: api::AccumulateWeekday) -> Weekday {
    match day {
        api::AccumulateWeekday::Mon => Weekday::Mon,
        api::AccumulateWeekday::Tue => Weekday::Tue,
        api::AccumulateWeekday::Wed => Weekday::Wed,
        api::AccumulateWeekday::Thu => Weekday::Thu,
        api::AccumulateWeekday::Fri => Weekday::Fri,
    }
}

fn trigger_to_api(trigger: RunTrigger) -> api::AccumulateRunTrigger {
    match trigger {
        RunTrigger::Scheduled => api::AccumulateRunTrigger::Scheduled,
        RunTrigger::Manual => api::AccumulateRunTrigger::Manual,
    }
}

fn outcome_to_api(outcome: Outcome) -> api::AccumulateOutcome {
    match outcome {
        Outcome::Pending => api::AccumulateOutcome::Pending,
        Outcome::Filled => api::AccumulateOutcome::Filled,
        Outcome::DryRun => api::AccumulateOutcome::DryRun,
        Outcome::Skipped => api::AccumulateOutcome::Skipped,
        Outcome::Failed => api::AccumulateOutcome::Failed,
    }
}

fn reason_to_api(reason: SkipReason) -> api::AccumulateSkipReason {
    match reason {
        SkipReason::Paused => api::AccumulateSkipReason::Paused,
        SkipReason::AccountUnavailable => api::AccumulateSkipReason::AccountUnavailable,
        SkipReason::Halted => api::AccumulateSkipReason::Halted,
        SkipReason::ViActive => api::AccumulateSkipReason::ViActive,
        SkipReason::NoPrice => api::AccumulateSkipReason::NoPrice,
        SkipReason::OverPriceCap => api::AccumulateSkipReason::OverPriceCap,
        SkipReason::UnderOneShare => api::AccumulateSkipReason::UnderOneShare,
        SkipReason::OverDailyLimit => api::AccumulateSkipReason::OverDailyLimit,
        SkipReason::NeedsConfirmation => api::AccumulateSkipReason::NeedsConfirmation,
        SkipReason::InsufficientCash => api::AccumulateSkipReason::InsufficientCash,
        SkipReason::Unfilled => api::AccumulateSkipReason::Unfilled,
        SkipReason::Missed => api::AccumulateSkipReason::Missed,
        SkipReason::LiveNotReady => api::AccumulateSkipReason::LiveNotReady,
        SkipReason::BrokerRejected => api::AccumulateSkipReason::BrokerRejected,
        SkipReason::UnknownOutcome => api::AccumulateSkipReason::UnknownOutcome,
    }
}

pub fn settings_to_api(settings: AccumulateSettings) -> api::AccumulateSettings {
    api::AccumulateSettings {
        paused: settings.paused,
        daily_limit_won: settings.daily_limit_won.get(),
        updated_at: UnixSeconds(settings.updated_at),
    }
}

pub fn rule_to_api(st: &AppState, rule: &AccumulateRule, ran_today: bool, now: KstTime) -> api::AccumulateRule {
    let (basis, amount_won, quantity) = match rule.basis {
        Basis::Amount(won) => (api::AccumulateBasis::Amount, won.get(), 0),
        Basis::Quantity(qty) => (api::AccumulateBasis::Quantity, 0, qty.get()),
    };
    let (cycle, weekdays, month_day) = match rule.cycle {
        Cycle::Daily => (api::AccumulateCycle::Daily, Vec::new(), None),
        Cycle::Weekly(days) => (api::AccumulateCycle::Weekly, days.to_weekdays().into_iter().filter_map(weekday_to_api).collect(), None),
        Cycle::Monthly(MonthDay::Last) => (api::AccumulateCycle::Monthly, Vec::new(), None),
        Cycle::Monthly(MonthDay::Day(day)) => (api::AccumulateCycle::Monthly, Vec::new(), Some(day.get())),
    };
    api::AccumulateRule {
        id: rule.id.clone(),
        code: rule.code.as_str().to_owned(),
        symbol_name: symbol_name_of(st, rule.code),
        account_ref: rule.account_ref.clone(),
        mode: mode_to_api(rule.mode),
        basis,
        amount_won,
        quantity,
        carry_enabled: rule.carry_enabled,
        carry_won: rule.carry_won.get(),
        cycle,
        weekdays,
        month_day,
        at_minute: rule.at_minute.minutes(),
        order_kind: order_kind_to_api(rule.order_kind),
        price_cap_won: rule.price_cap_won.map(Won::get),
        enabled: rule.enabled,
        total_quantity: rule.total_quantity,
        total_cost_won: rule.total_cost_won.get(),
        next_run_at: next_run_at_for(st, rule, ran_today, now),
        created_at: UnixSeconds(rule.created_at),
        updated_at: UnixSeconds(rule.updated_at),
    }
}

pub fn run_to_api(st: &AppState, run: &AccumulateRun) -> api::AccumulateRun {
    api::AccumulateRun {
        id: run.id,
        rule_id: run.rule_id.clone(),
        trading_day: api::KstDate(run.trading_day),
        trigger: trigger_to_api(run.trigger),
        outcome: outcome_to_api(run.outcome),
        reason: run.reason.map(reason_to_api),
        code: run.code.as_str().to_owned(),
        symbol_name: symbol_name_of(st, run.code),
        account_ref: run.account_ref.clone(),
        quantity: run.quantity,
        price_won: run.price_won.get(),
        amount_won: run.amount_won.get(),
        filled_quantity: run.filled_quantity,
        filled_amount_won: run.filled_amount_won.get(),
        command_id: run.command_id.clone(),
        notified: run.notified,
        created_at: UnixSeconds(run.created_at),
        updated_at: UnixSeconds(run.updated_at),
    }
}

struct ValidatedRuleFields {
    code: StockCode,
    account_ref: String,
    basis: Basis,
    carry_enabled: bool,
    cycle: Cycle,
    at_minute: AtMinute,
    order_kind: OrderKind,
    price_cap_won: Option<Won>,
    enabled: bool,
}

fn validate_rule_input(input: &api::AccumulateRuleInput) -> Result<ValidatedRuleFields, ApiFailure> {
    let code = StockCode::parse(input.code.trim()).map_err(|_| ApiFailure::bad_request("종목코드는 6자리 영숫자여야 합니다"))?;
    let account_ref = input.account_ref.trim();
    if account_ref.is_empty() || account_ref.len() > MAX_ACCOUNT_REF_LEN {
        return Err(ApiFailure::bad_request("실행 계좌를 선택해야 합니다"));
    }
    let basis = match input.basis {
        api::AccumulateBasis::Amount => {
            let amount = input.amount_won.ok_or_else(|| ApiFailure::bad_request("정액 매수는 금액(원)이 필요합니다"))?;
            if i64::try_from(amount).is_err() {
                return Err(ApiFailure::bad_request("정액 금액이 너무 큽니다"));
            }
            Basis::amount(Won(amount)).ok_or_else(|| ApiFailure::bad_request("정액 금액은 1,000원 이상이어야 합니다"))?
        }
        api::AccumulateBasis::Quantity => {
            let qty = input.quantity.ok_or_else(|| ApiFailure::bad_request("정량 매수는 수량(주)이 필요합니다"))?;
            if i64::try_from(qty).is_err() {
                return Err(ApiFailure::bad_request("정량 수량이 너무 큽니다"));
            }
            let non_zero = NonZeroU64::new(qty).ok_or_else(|| ApiFailure::bad_request("정량 수량은 1주 이상이어야 합니다"))?;
            Basis::Quantity(non_zero)
        }
    };
    let cycle = match input.cycle {
        api::AccumulateCycle::Daily => Cycle::Daily,
        api::AccumulateCycle::Weekly => {
            let days: Vec<Weekday> = input.weekdays.iter().copied().map(weekday_from_api).collect();
            let mask = Weekdays::from_weekdays(&days).ok_or_else(|| ApiFailure::bad_request("매주 주기는 요일을 하나 이상 선택해야 합니다"))?;
            Cycle::Weekly(mask)
        }
        api::AccumulateCycle::Monthly => match input.month_day {
            None => Cycle::Monthly(MonthDay::Last),
            Some(day) => {
                let valid = DayOfMonth::new(day).ok_or_else(|| ApiFailure::bad_request("매월 실행일은 1~28일 또는 말일(null)이어야 합니다"))?;
                Cycle::Monthly(MonthDay::Day(valid))
            }
        },
    };
    let at_minute = AtMinute::new(input.at_minute).ok_or_else(|| ApiFailure::bad_request("실행 시각은 09:05~15:15(545~915분) 사이여야 합니다"))?;
    let price_cap_won = match input.price_cap_won {
        None => None,
        Some(0) => return Err(ApiFailure::bad_request("매수 상한가는 0원보다 커야 합니다")),
        Some(cap) if i64::try_from(cap).is_err() => return Err(ApiFailure::bad_request("매수 상한가가 너무 큽니다")),
        Some(cap) => Some(Won(cap)),
    };
    Ok(ValidatedRuleFields {
        code,
        account_ref: account_ref.to_owned(),
        basis,
        carry_enabled: input.carry_enabled,
        cycle,
        at_minute,
        order_kind: order_kind_from_api(input.order_kind),
        price_cap_won,
        enabled: input.enabled,
    })
}

async fn overview(State(st): State<Arc<AppState>>) -> Result<Json<api::AccumulateOverview>, ApiFailure> {
    st.accumulate.hydrate_closed_days().await.map_err(store_failure)?;
    let store = st.accumulate.store();
    let now = st.clock.now();
    let today = now.kst_date();
    let settings = store.get_settings().await.map_err(store_failure)?;
    let rules = store.list_rules().await.map_err(store_failure)?;
    let ran_today: HashSet<String> = store.scheduled_rule_ids_on(today).await.map_err(store_failure)?.into_iter().collect();
    let today_spent_won = store.today_live_spent_won(today).await.map_err(store_failure)?;
    let month_filled_won = store.month_filled_won(today.year(), today.month()).await.map_err(store_failure)?;
    let accounts = st.accounts.listing().await;
    let rules_api = rules.iter().map(|rule| rule_to_api(&st, rule, ran_today.contains(&rule.id), now)).collect();
    Ok(Json(api::AccumulateOverview {
        settings: settings_to_api(settings),
        rules: rules_api,
        accounts,
        today_spent_won: today_spent_won.get(),
        month_filled_won: month_filled_won.get(),
    }))
}

async fn create_rule(State(st): State<Arc<AppState>>, headers: HeaderMap, body: Body) -> Result<Json<api::AccumulateRule>, ApiFailure> {
    let input: api::AccumulateRuleInput = read_json(body).await?;
    let mode = input.mode.map_or(RuleMode::DryRun, mode_from_api);
    if mode == RuleMode::Live {
        require_order_header(&headers)?;
        if !input.confirm_live {
            return Err(ApiFailure::bad_request("실주문 규칙을 만들려면 confirmLive 확인이 필요합니다"));
        }
    }
    let fields = validate_rule_input(&input)?;
    let account_ref = st.accounts.canonical_account_ref(&fields.account_ref).await.unwrap_or(fields.account_ref);
    let now = st.clock.now();
    let stamp = now.unix();
    let rule = AccumulateRule {
        id: new_rule_id(),
        code: fields.code,
        account_ref,
        mode,
        basis: fields.basis,
        carry_enabled: fields.carry_enabled,
        carry_won: Won::ZERO,
        cycle: fields.cycle,
        at_minute: fields.at_minute,
        order_kind: fields.order_kind,
        price_cap_won: fields.price_cap_won,
        enabled: fields.enabled,
        total_quantity: 0,
        total_cost_won: Won::ZERO,
        created_at: stamp,
        updated_at: stamp,
    };
    st.accumulate.hydrate_closed_days().await.map_err(store_failure)?;
    let saved = st.accumulate.store().create_rule(&rule).await.map_err(store_failure)?;
    st.accumulate.notify_changed();
    Ok(Json(rule_to_api(&st, &saved, false, now)))
}

async fn update_rule(State(st): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Json<api::AccumulateRule>, ApiFailure> {
    let input: api::AccumulateRuleInput = read_json(body).await?;
    let store = st.accumulate.store();
    let existing = store
        .get_rule(&id)
        .await
        .map_err(store_failure)?
        .ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, "모으기 규칙을 찾을 수 없습니다"))?;
    if existing.mode == RuleMode::Live {
        require_order_header(&headers)?;
    }
    if let Some(requested_mode) = input.mode
        && mode_from_api(requested_mode) != existing.mode
    {
        return Err(ApiFailure::bad_request("실행 모드 변경은 /mode 경로로 요청해야 합니다"));
    }
    let fields = validate_rule_input(&input)?;
    let account_ref = st.accounts.canonical_account_ref(&fields.account_ref).await.unwrap_or(fields.account_ref);
    let now = st.clock.now();
    let updated_rule = AccumulateRule {
        id: existing.id,
        code: fields.code,
        account_ref,
        mode: existing.mode,
        basis: fields.basis,
        carry_enabled: fields.carry_enabled,
        carry_won: existing.carry_won,
        cycle: fields.cycle,
        at_minute: fields.at_minute,
        order_kind: fields.order_kind,
        price_cap_won: fields.price_cap_won,
        enabled: fields.enabled,
        total_quantity: existing.total_quantity,
        total_cost_won: existing.total_cost_won,
        created_at: existing.created_at,
        updated_at: now.unix(),
    };
    st.accumulate.hydrate_closed_days().await.map_err(store_failure)?;
    let saved = store
        .update_rule(&updated_rule)
        .await
        .map_err(store_failure)?
        .ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, "모으기 규칙을 찾을 수 없습니다"))?;
    let ran_today = store.has_scheduled_run(&saved.id, now.kst_date()).await.map_err(store_failure)?;
    st.accumulate.notify_changed();
    Ok(Json(rule_to_api(&st, &saved, ran_today, now)))
}

async fn delete_rule(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<StatusCode, ApiFailure> {
    let deleted = st.accumulate.store().delete_rule(&id).await.map_err(store_failure)?;
    if !deleted {
        return Err(ApiFailure::new(api::ApiErrorCode::NotFound, "모으기 규칙을 찾을 수 없습니다"));
    }
    st.accumulate.notify_changed();
    Ok(StatusCode::NO_CONTENT)
}

async fn set_rule_mode(State(st): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Json<api::AccumulateRule>, ApiFailure> {
    require_order_header(&headers)?;
    let input: api::AccumulateRuleModeInput = read_json(body).await?;
    let mode = mode_from_api(input.mode);
    if mode == RuleMode::Live && !input.confirm_live {
        return Err(ApiFailure::bad_request("실주문으로 전환하려면 confirmLive 확인이 필요합니다"));
    }
    let now = st.clock.now();
    st.accumulate.hydrate_closed_days().await.map_err(store_failure)?;
    let store = st.accumulate.store();
    let existing = store
        .get_rule(&id)
        .await
        .map_err(store_failure)?
        .ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, "모으기 규칙을 찾을 수 없습니다"))?;
    let canonical = st.accounts.canonical_account_ref(&existing.account_ref).await;
    let saved = store
        .set_rule_mode(&id, mode, canonical.as_deref(), now.unix())
        .await
        .map_err(store_failure)?
        .ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, "모으기 규칙을 찾을 수 없습니다"))?;
    let ran_today = store.has_scheduled_run(&saved.id, now.kst_date()).await.map_err(store_failure)?;
    st.accumulate.notify_changed();
    Ok(Json(rule_to_api(&st, &saved, ran_today, now)))
}

async fn dry_run_rule(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Result<Json<api::AccumulateRun>, ApiFailure> {
    let run = st
        .accumulate
        .dry_run_once(&id)
        .await
        .map_err(store_failure)?
        .ok_or_else(|| ApiFailure::new(api::ApiErrorCode::NotFound, "모으기 규칙을 찾을 수 없습니다"))?;
    Ok(Json(run_to_api(&st, &run)))
}

async fn update_settings(State(st): State<Arc<AppState>>, body: Body) -> Result<Json<api::AccumulateSettings>, ApiFailure> {
    let input: api::AccumulateSettingsInput = read_json(body).await?;
    if i64::try_from(input.daily_limit_won).is_err() {
        return Err(ApiFailure::bad_request("일일 한도 금액이 너무 큽니다"));
    }
    let now = st.clock.now().unix();
    let saved = st.accumulate.store().update_settings(input.paused, Won(input.daily_limit_won), now).await.map_err(store_failure)?;
    st.accumulate.notify_changed();
    Ok(Json(settings_to_api(saved)))
}

fn parse_outcome_query(raw: &str) -> Result<Outcome, ApiFailure> {
    match raw {
        "pending" => Ok(Outcome::Pending),
        "filled" => Ok(Outcome::Filled),
        "dry_run" => Ok(Outcome::DryRun),
        "skipped" => Ok(Outcome::Skipped),
        "failed" => Ok(Outcome::Failed),
        _ => Err(ApiFailure::bad_request("outcome은 pending, filled, dry_run, skipped, failed 중 하나여야 합니다")),
    }
}

async fn list_runs(State(st): State<Arc<AppState>>, Query(q): Query<HashMap<String, String>>) -> Result<Json<api::AccumulateRunsPage>, ApiFailure> {
    let rule_id = q.get("rule").map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    let outcome = q
        .get("outcome")
        .map(String::as_str)
        .filter(|v| !v.is_empty())
        .map(parse_outcome_query)
        .transpose()?;
    let before_id = q
        .get("before")
        .map(String::as_str)
        .filter(|v| !v.is_empty())
        .map(|raw| raw.parse::<i64>().ok().filter(|&v| v > 0).ok_or_else(|| ApiFailure::bad_request("before는 양의 정수여야 합니다")))
        .transpose()?;
    let limit = match q.get("limit").map(String::as_str).filter(|v| !v.is_empty()) {
        None => DEFAULT_RUN_PAGE_LIMIT,
        Some(raw) => raw
            .parse::<u32>()
            .ok()
            .filter(|&v| (1..=MAX_RUN_PAGE_LIMIT).contains(&v))
            .ok_or_else(|| ApiFailure::bad_request(format!("limit은 1~{MAX_RUN_PAGE_LIMIT} 사이 정수여야 합니다")))?,
    };
    let mut rows = st
        .accumulate
        .store()
        .list_runs(&RunFilter { rule_id, outcome, before_id, limit: limit + 1 })
        .await
        .map_err(store_failure)?;
    let has_more = rows.len() > limit as usize;
    if has_more {
        rows.truncate(limit as usize);
    }
    let next_before_id = if has_more { rows.last().map(|run| run.id) } else { None };
    let runs = rows.iter().map(|run| run_to_api(&st, run)).collect();
    Ok(Json(api::AccumulateRunsPage { runs, next_before_id }))
}
