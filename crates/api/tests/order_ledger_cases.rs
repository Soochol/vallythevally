use api::store::{MemoryStore, NewOrderIntent, OrderIntentOutcome, OrderLedgerRead, OrderResultOutcome, OrderSendStartOutcome};
use contract::audit::{OrderAuditOrigin, OrderAuditResult};
use contract::gateway::{IdempotencyKey, OrderCommand};
use contract::ticket::AccountId;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

const TABLE: &str = include_str!("fixtures/order_ledger_cases.json");

#[derive(Deserialize)]
struct Table {
    commands: BTreeMap<String, OrderCommand>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "snake_case")]
enum Step {
    Intent { at: i64, key: IdempotencyKey, command: String, origin: OrderAuditOrigin, expect: String },
    Result { at: i64, key: IdempotencyKey, result: OrderAuditResult, expect: String },
    SendStarted { at: i64, key: IdempotencyKey, expect: String },
    Read { at: i64, asked: Vec<IdempotencyKey>, expect: Value },
}

fn intent_word(outcome: OrderIntentOutcome) -> &'static str {
    match outcome {
        OrderIntentOutcome::Recorded => "recorded",
        OrderIntentOutcome::Duplicate => "duplicate",
        OrderIntentOutcome::Conflict => "conflict",
        OrderIntentOutcome::UnknownPending => "unknown_pending",
    }
}

fn result_word(outcome: OrderResultOutcome) -> &'static str {
    match outcome {
        OrderResultOutcome::Recorded => "recorded",
        OrderResultOutcome::NotFound => "not_found",
        OrderResultOutcome::Conflict => "conflict",
    }
}

fn send_started_word(outcome: OrderSendStartOutcome) -> &'static str {
    match outcome {
        OrderSendStartOutcome::Marked => "marked",
        OrderSendStartOutcome::Closed => "closed",
        OrderSendStartOutcome::NotFound => "not_found",
    }
}

fn read_value(read: &OrderLedgerRead) -> Value {
    let results: serde_json::Map<String, Value> = read.results.iter().map(|row| (row.idempotency_key.as_str().to_owned(), serde_json::to_value(&row.result).unwrap())).collect();
    json!({
        "version": read.snapshot.version,
        "open": read.snapshot.open.iter().map(|row| row.idempotency_key.as_str()).collect::<Vec<_>>(),
        "sendStarted": read.snapshot.open.iter().filter(|row| row.send_started).map(|row| row.idempotency_key.as_str()).collect::<Vec<_>>(),
        "results": results,
        "claimed": read.snapshot.claimed,
    })
}

#[test]
fn the_memory_store_answers_every_step_of_the_shared_ledger_case_table() {
    let table: Table = serde_json::from_str(TABLE).unwrap();
    assert!(table.cases.len() >= 23);
    let account = AccountId::from_bytes([1; 16]);
    for case in &table.cases {
        let store = MemoryStore::default();
        for (index, step) in case.steps.iter().enumerate() {
            let place = format!("{} / 단계 {}", case.name, index + 1);
            match step {
                Step::Intent { at, key, command, origin, expect } => {
                    let command = table.commands.get(command).unwrap_or_else(|| panic!("{place}: 명령 {command}이 표에 없다")).clone();
                    let outcome = store.record_order_intent(account, None, NewOrderIntent { key: key.clone(), command, origin: *origin }, *at);
                    assert_eq!(intent_word(outcome), expect, "{place}");
                }
                Step::Result { at, key, result, expect } => {
                    let outcome = store.record_order_result(account, None, key, result.clone(), *at);
                    assert_eq!(result_word(outcome), expect, "{place}");
                }
                Step::SendStarted { at, key, expect } => {
                    assert_eq!(send_started_word(store.mark_order_send_started(account, key, *at)), expect, "{place}");
                }
                Step::Read { at, asked, expect } => {
                    assert_eq!(&read_value(&store.order_ledger(account, asked, *at)), expect, "{place}");
                }
            }
        }
    }
}
