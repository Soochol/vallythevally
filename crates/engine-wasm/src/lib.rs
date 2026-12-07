use std::collections::HashSet;

use accumulate_core::{
    AccountStatus, AccumulateSettings, Basis, Calendar, Evaluation, EvaluationInput, FillEntry, OrderKind, PendingRun, QuoteSnapshot, RuleConfig, RuleMode, RuleScheduleState, SettlementDecision, SkipReason, SymbolStatus, Won, aggregate_fills, classify_rule_at, deterministic_idempotency_key, evaluate, next_run_date, next_wake_time, plan_from_order, settle_pending,
};
use contract::accumulate::{AccumulateBasis, AccumulatePlan, AccumulateRuleId, AccumulateSkip, SignedAccumulateRule};
use contract::gateway::{IdempotencyKey, OrderCommand};
use direct_engine::{Engine, HostCapabilities, Input, Policy};
use domain::{KstDate, KstTime};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

pub fn step_json(engine: &mut Engine, now_ms: i64, input: &str) -> String {
    match serde_json::from_str::<Input>(input) {
        Ok(input) => serde_json::to_string(&engine.step(now_ms, input)).unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다")),
        Err(_) => error_json("입력을 읽지 못했다"),
    }
}

fn error_json(reason: &str) -> String {
    serde_json::json!({ "error": reason }).to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccumulatePlanDayInput {
    rules: Vec<SignedAccumulateRule>,
    #[serde(default)]
    ran_today: Vec<AccumulateRuleId>,
    #[serde(default)]
    has_pending_today: bool,
    now_ms: i64,
    #[serde(default)]
    closed_days: Vec<String>,
    #[serde(default)]
    open_overrides: Vec<String>,
    #[serde(default)]
    extra_closed_days: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccumulateNextRun {
    rule_id: AccumulateRuleId,
    next_run_date: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccumulatePlanDayOutput {
    trading_day: String,
    is_trading_day: bool,
    due_now: Vec<AccumulateRuleId>,
    missed: Vec<AccumulateRuleId>,
    next_wake_ms: i64,
    next_runs: Vec<AccumulateNextRun>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccumulateEvaluateInput {
    signed: SignedAccumulateRule,
    settings: AccumulateSettings,
    today_live_spent_won: u64,
    current_won: Option<u64>,
    best_ask_won: Option<u64>,
    account_available: bool,
    buying_power_won: u64,
    confirm_won: u64,
    halted: bool,
    vi_active: bool,
    trading_day: String,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
enum AccumulateEvaluateOutput {
    Skip {
        reason: SkipReason,
        #[serde(rename = "contractSkip")]
        contract_skip: AccumulateSkip,
        #[serde(rename = "priceWon")]
        price_won: u64,
    },
    PlaceOrder {
        quantity: u64,
        #[serde(rename = "priceWon")]
        price_won: u64,
        #[serde(rename = "amountWon")]
        amount_won: u64,
        plan: AccumulatePlan,
        #[serde(rename = "idempotencyKey")]
        idempotency_key: IdempotencyKey,
        command: OrderCommand,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccumulateSettleInput {
    order_no: String,
    ordered_quantity: u64,
    prev_filled_quantity: u64,
    prev_filled_amount_won: u64,
    basis: AccumulateBasis,
    carry_enabled: bool,
    budget_won: u64,
    fills: Vec<FillEntry>,
    finalize_eod: bool,
}

fn parse_dates(raw: &[String]) -> Vec<KstDate> {
    raw.iter().filter_map(|text| KstDate::parse_yyyymmdd(text)).collect()
}

pub fn accumulate_plan_day_core(input: &str) -> String {
    let Ok(parsed) = serde_json::from_str::<AccumulatePlanDayInput>(input) else {
        return error_json("입력을 읽지 못했다");
    };
    let mut calendar = Calendar::from_holidays(parse_dates(&parsed.closed_days)).with_open_overrides(parse_dates(&parsed.open_overrides));
    for day in parse_dates(&parsed.extra_closed_days) {
        calendar.mark_closed(day);
    }
    let is_open = |day: KstDate| calendar.is_trading_day(day);
    let now = KstTime::from_unix(parsed.now_ms.div_euclid(1000));
    let today = now.kst_date();
    let ran_today: HashSet<AccumulateRuleId> = parsed.ran_today.into_iter().collect();

    let mut configs: Vec<RuleConfig> = parsed
        .rules
        .iter()
        .filter_map(|signed| RuleConfig::from_contract(&signed.rule, signed.signed_at_ms, RuleMode::Live))
        .collect();
    configs.sort_by(|a, b| a.at_minute.cmp(&b.at_minute).then_with(|| a.created_at_ms.cmp(&b.created_at_ms)).then_with(|| a.id.as_str().cmp(b.id.as_str())));

    let mut due_now = Vec::new();
    let mut missed = Vec::new();
    let mut next_runs = Vec::with_capacity(configs.len());
    for config in &configs {
        let ran = ran_today.contains(&config.id);
        match classify_rule_at(config, parsed.now_ms, ran, is_open) {
            RuleScheduleState::DueNow => due_now.push(config.id.clone()),
            RuleScheduleState::Missed => missed.push(config.id.clone()),
            RuleScheduleState::Upcoming { .. } | RuleScheduleState::NotDue => {}
        }
        let skip_today = ran || !config.active_at(parsed.now_ms) || config.created_at_ms > accumulate_core::scheduled_time(today, config.at_minute).unix().saturating_mul(1000) || now >= accumulate_core::missed_cutoff(today);
        let next = if config.active_at(parsed.now_ms) {
            next_run_date(config.cycle, today, skip_today, is_open).map(|day| day.yyyymmdd())
        } else {
            None
        };
        next_runs.push(AccumulateNextRun { rule_id: config.id.clone(), next_run_date: next });
    }
    let wake = next_wake_time(&configs, |id| ran_today.contains(id), parsed.has_pending_today, parsed.now_ms, is_open);
    let output = AccumulatePlanDayOutput {
        trading_day: today.yyyymmdd(),
        is_trading_day: is_open(today),
        due_now,
        missed,
        next_wake_ms: wake.unix().saturating_mul(1000),
        next_runs,
    };
    serde_json::to_string(&output).unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다"))
}

pub fn accumulate_evaluate_core(input: &str) -> String {
    let Ok(parsed) = serde_json::from_str::<AccumulateEvaluateInput>(input) else {
        return error_json("입력을 읽지 못했다");
    };
    let Some(day) = KstDate::parse_yyyymmdd(&parsed.trading_day) else {
        return error_json("실행 날짜 형식이 맞지 않습니다");
    };
    let Some(config) = RuleConfig::from_contract(&parsed.signed.rule, parsed.signed.signed_at_ms, RuleMode::Live) else {
        return serde_json::to_string(&AccumulateEvaluateOutput::Skip {
            reason: SkipReason::BrokerRejected,
            contract_skip: AccumulateSkip::BadRule,
            price_won: 0,
        })
        .unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다"));
    };
    let decision = evaluate(&EvaluationInput {
        rule: &config,
        settings: parsed.settings,
        today_live_spent_won: Won::new(parsed.today_live_spent_won),
        quote: QuoteSnapshot { current_won: parsed.current_won.map(Won::new), best_ask_won: parsed.best_ask_won.map(Won::new) },
        account: AccountStatus { available: parsed.account_available, buying_power_won: Won::new(parsed.buying_power_won), confirm_won: Won::new(parsed.confirm_won) },
        symbol: SymbolStatus { halted: parsed.halted, vi_active: parsed.vi_active },
    });
    let output = match decision {
        Evaluation::Skip { reason, price_won, .. } => AccumulateEvaluateOutput::Skip { reason, contract_skip: reason.to_contract_skip(), price_won: price_won.get() },
        Evaluation::DryRun { price_won, .. } => AccumulateEvaluateOutput::Skip { reason: SkipReason::Paused, contract_skip: AccumulateSkip::OrderSwitchOff, price_won: price_won.get() },
        Evaluation::PlaceOrder { quantity, price_won, amount_won, order_kind, .. } => {
            let Some(plan) = plan_from_order(quantity, price_won, order_kind) else {
                return serde_json::to_string(&AccumulateEvaluateOutput::Skip {
                    reason: SkipReason::OverDailyLimit,
                    contract_skip: AccumulateSkip::OutOfRange,
                    price_won: price_won.get(),
                })
                .unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다"));
            };
            match parsed.signed.rule.order_for(&plan) {
                Ok(command) => AccumulateEvaluateOutput::PlaceOrder {
                    quantity: quantity.get(),
                    price_won: price_won.get(),
                    amount_won: amount_won.get(),
                    plan,
                    idempotency_key: deterministic_idempotency_key(&parsed.signed.rule.id, day),
                    command,
                },
                Err(contract_skip) => AccumulateEvaluateOutput::Skip {
                    reason: match order_kind {
                        OrderKind::Market | OrderKind::LimitCurrent | OrderKind::BestLimit => SkipReason::OverPriceCap,
                    },
                    contract_skip,
                    price_won: price_won.get(),
                },
            }
        }
    };
    serde_json::to_string(&output).unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다"))
}

pub fn accumulate_settle_core(input: &str) -> String {
    let Ok(parsed) = serde_json::from_str::<AccumulateSettleInput>(input) else {
        return error_json("입력을 읽지 못했다");
    };
    let Some(basis) = Basis::from_contract(parsed.basis) else {
        return error_json("규칙 기준 형식이 맞지 않습니다");
    };
    let fills = aggregate_fills(&parsed.order_no, &parsed.fills);
    let decision: SettlementDecision = settle_pending(
        &PendingRun {
            ordered_quantity: parsed.ordered_quantity,
            prev_filled_quantity: parsed.prev_filled_quantity,
            prev_filled_amount_won: Won::new(parsed.prev_filled_amount_won),
            basis,
            carry_enabled: parsed.carry_enabled,
            budget_won: Won::new(parsed.budget_won),
        },
        fills,
        parsed.finalize_eod,
    );
    serde_json::to_string(&decision).unwrap_or_else(|_| error_json("출력을 직렬화하지 못했다"))
}

#[wasm_bindgen(js_name = accumulatePlanDay)]
pub fn accumulate_plan_day(input: &str) -> String {
    accumulate_plan_day_core(input)
}

#[wasm_bindgen(js_name = accumulateEvaluate)]
pub fn accumulate_evaluate(input: &str) -> String {
    accumulate_evaluate_core(input)
}

#[wasm_bindgen(js_name = accumulateSettle)]
pub fn accumulate_settle(input: &str) -> String {
    accumulate_settle_core(input)
}

#[wasm_bindgen]
pub struct EngineHandle {
    engine: Engine,
}

#[wasm_bindgen]
impl EngineHandle {
    #[wasm_bindgen(constructor)]
    pub fn new(now_ms: f64, retry_ms: f64) -> EngineHandle {
        EngineHandle { engine: Engine::with_policy(now_ms as i64, Policy { retry_ms: retry_ms as i64, ..Policy::default() }) }
    }

    #[wasm_bindgen(js_name = withCapabilities)]
    pub fn with_capabilities(now_ms: f64, retry_ms: f64, kis: bool) -> EngineHandle {
        EngineHandle {
            engine: Engine::with_policy(now_ms as i64, Policy { retry_ms: retry_ms as i64, capabilities: HostCapabilities { kis }, ..Policy::default() }),
        }
    }

    pub fn step(&mut self, now_ms: f64, input: &str) -> String {
        step_json(&mut self.engine, now_ms as i64, input)
    }

    #[wasm_bindgen(js_name = nextWakeMs)]
    pub fn next_wake_ms(&self) -> Option<f64> {
        self.engine.next_wake_ms().map(|at_ms| at_ms as f64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tick_returns_an_empty_output_list_and_a_bad_input_returns_an_error_object() {
        let mut engine = Engine::new(0);
        assert_eq!(step_json(&mut engine, 1, r#"{"type":"tick"}"#), "[]");
        assert_eq!(step_json(&mut engine, 1, "nope"), r#"{"error":"입력을 읽지 못했다"}"#);
    }

    #[test]
    fn an_order_switch_command_round_trips_through_json() {
        let mut engine = Engine::new(0);
        assert!(step_json(&mut engine, 5, r#"{"type":"command","value":{"type":"set_order_switch"}}"#).contains("error"));
        let reply = step_json(&mut engine, 5, r#"{"type":"command","value":{"type":"set_order_switch","enabled":true,"signedAtMs":5}}"#);
        assert!(reply.contains(r#""type":"order_switch""#) && reply.contains(r#""enabled":true"#), "{reply}");
    }

    #[test]
    fn host_capabilities_enable_kis_keys_and_emit_broker_and_headers_in_http_calls() {
        let mut handle = EngineHandle::with_capabilities(0.0, 5000.0, false);
        let id = "A".repeat(43);
        let add = serde_json::json!({
            "type": "command",
            "value": {
                "type": "add_key",
                "id": id,
                "key": {
                    "broker": "kis",
                    "label": "한투",
                    "appKey": "KIS-KEY",
                    "appSecret": "KIS-SEC",
                    "htsId": "fakeuser",
                    "accountNo": "50012356-01"
                }
            }
        })
        .to_string();
        let unsupported: serde_json::Value = serde_json::from_str(&handle.step(10.0, &add)).unwrap();
        assert_eq!(unsupported[0]["value"]["view"]["type"], "unsupported");

        let enable = r#"{"type":"command","value":{"type":"set_host_capabilities","kis":true}}"#;
        let issued: serde_json::Value = serde_json::from_str(&handle.step(20.0, enable)).unwrap();
        assert_eq!(issued[0]["type"], "http");
        assert_eq!(issued[0]["value"]["broker"], "kis");
        assert_eq!(issued[0]["value"]["method"], "POST");
        assert_eq!(issued[0]["value"]["path"], "/oauth2/tokenP");

        let call_id = issued[0]["value"]["id"].as_u64().unwrap();
        let token_reply = serde_json::json!({
            "type": "http",
            "value": {
                "id": call_id,
                "result": {
                    "type": "answered",
                    "status": 200,
                    "body": r#"{"access_token":"TOK-WASM","expires_in":3600}"#
                }
            }
        })
        .to_string();
        let after_token: serde_json::Value = serde_json::from_str(&handle.step(30.0, &token_reply)).unwrap();
        assert_eq!(after_token[0]["type"], "http");
        assert_eq!(after_token[0]["value"]["path"], "/oauth2/Approval");

        let query = r#"{"type":"command","value":{"type":"query_account","request":1,"target":{"broker":"kis","brokerAccount":"50012356-01"},"query":{"type":"balance"}}}"#;
        let asked: serde_json::Value = serde_json::from_str(&handle.step(40.0, query)).unwrap();
        assert_eq!(asked[0]["value"]["broker"], "kis");
        assert_eq!(asked[0]["value"]["method"], "GET");
        let headers = asked[0]["value"]["headers"].as_array().unwrap();
        assert!(headers.iter().any(|header| header["name"] == "tr_id" && header["value"] == "TTTC8434R"));
    }

    #[test]
    fn accumulate_wasm_bindings_plan_evaluate_and_settle_through_json() {
        let signed = serde_json::json!({
            "rule": {
                "id": "rule-0001",
                "target": { "broker": "kiwoom", "brokerAccount": "1234567890" },
                "symbol": "005930",
                "basis": { "kind": "amount", "won": 150000 },
                "cycle": { "kind": "daily" },
                "atMinute": 570,
                "orderKind": "limit_current",
                "priceCapWon": 80000,
                "expiresAtMs": 2000000000000i64
            },
            "deviceKey": "A".repeat(43),
            "signedAtMs": 1700000000000i64,
            "signature": "A".repeat(86)
        });
        let monday_ten_ms = domain::KstTime::from_kst_civil(KstDate::new(2027, 1, 18).unwrap(), domain::TimeOfDay::hms(10, 0, 0).unwrap()).unix() * 1000;
        let planned: serde_json::Value = serde_json::from_str(&accumulate_plan_day_core(
            &serde_json::json!({
                "rules": [signed],
                "ranToday": [],
                "hasPendingToday": false,
                "nowMs": monday_ten_ms,
                "closedDays": [],
                "openOverrides": [],
                "extraClosedDays": []
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(planned["tradingDay"], "20270118");
        assert_eq!(planned["isTradingDay"], true);
        assert_eq!(planned["dueNow"], serde_json::json!(["rule-0001"]));
        assert_eq!(planned["missed"], serde_json::json!([]));

        let evaluated: serde_json::Value = serde_json::from_str(&accumulate_evaluate_core(
            &serde_json::json!({
                "signed": signed,
                "settings": { "paused": false, "dailyLimitWon": 1000000 },
                "todayLiveSpentWon": 0,
                "currentWon": 71000,
                "bestAskWon": 71100,
                "accountAvailable": true,
                "buyingPowerWon": 500000,
                "confirmWon": 100000000,
                "halted": false,
                "viActive": false,
                "tradingDay": "20270118"
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(evaluated["kind"], "place_order");
        assert_eq!(evaluated["quantity"], 2);
        assert_eq!(evaluated["idempotencyKey"], "acc-rule-0001-20270118");
        assert_eq!(evaluated["plan"]["venue"], "krx");
        assert_eq!(evaluated["command"]["type"], "place");

        let settled: serde_json::Value = serde_json::from_str(&accumulate_settle_core(
            &serde_json::json!({
                "orderNo": "0000777",
                "orderedQuantity": 2,
                "prevFilledQuantity": 0,
                "prevFilledAmountWon": 0,
                "basis": { "kind": "amount", "won": 150000 },
                "carryEnabled": false,
                "budgetWon": 150000,
                "fills": [{ "orderNo": "777", "isBuy": true, "quantity": 2, "priceWon": 71000 }],
                "finalizeEod": true
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(settled["kind"], "filled");
        assert_eq!(settled["filled_quantity"], 2);
        assert_eq!(settled["filled_amount_won"], 142000);
    }
}
