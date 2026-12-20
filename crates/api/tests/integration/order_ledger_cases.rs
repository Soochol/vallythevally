use crate::common;

use api::store::{IdentityEntry, NewOrderIntent, OrderIntentOutcome, OrderLedgerRead, OrderResultOutcome, OrderSendStartOutcome, TermsVersion};
use contract::audit::{OrderAuditOrigin, OrderAuditResult};
use common::TestStore;
use contract::gateway::{IdempotencyKey, OrderCommand};
use contract::session::LoginProvider;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

const TABLE: &str = include_str!("../fixtures/order_ledger_cases.json");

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
        "unknownReported": read.snapshot.open.iter().filter(|row| row.unknown_reported).map(|row| row.idempotency_key.as_str()).collect::<Vec<_>>(),
        "results": results,
        "claimed": read.snapshot.claimed,
    })
}

async fn walk_the_case_table(open: impl AsyncFn() -> TestStore) {
    let table: Table = serde_json::from_str(TABLE).unwrap();
    assert!(table.cases.len() >= 23);
    let terms = TermsVersion::parse("2026-12-07").unwrap();
    let store = open().await;
    let limit = u32::try_from(table.cases.len()).unwrap();
    let runs = table.cases.iter().map(|case| {
        let store = &store;
        let commands = &table.commands;
        let terms = &terms;
        async move {
            let IdentityEntry::Created(account) = store.enter_identity(LoginProvider::Google, &case.name, 0, limit, terms).await.unwrap() else { panic!("새 계정이어야 한다") };
            for (index, step) in case.steps.iter().enumerate() {
                let place = format!("{} / 단계 {}", case.name, index + 1);
                match step {
                    Step::Intent { at, key, command, origin, expect } => {
                        let command = commands.get(command).unwrap_or_else(|| panic!("{place}: 명령 {command}이 표에 없다")).clone();
                        let outcome = store.record_order_intent(account, None, NewOrderIntent { key: key.clone(), command, origin: *origin, confirm_high_value: false }, *at).await.unwrap();
                        assert_eq!(intent_word(outcome), expect, "{place}");
                    }
                    Step::Result { at, key, result, expect } => {
                        let outcome = store.record_order_result(account, None, key, result.clone(), *at).await.unwrap();
                        assert_eq!(result_word(outcome), expect, "{place}");
                    }
                    Step::SendStarted { at, key, expect } => {
                        assert_eq!(send_started_word(store.mark_order_send_started(account, key, *at).await.unwrap()), expect, "{place}");
                    }
                    Step::Read { at, asked, expect } => {
                        assert_eq!(&read_value(&store.order_ledger(account, asked, *at).await.unwrap()), expect, "{place}");
                    }
                }
            }
        }
    });
    futures_util::future::join_all(runs).await;
}

#[tokio::test]
async fn the_default_store_answers_every_step_of_the_shared_ledger_case_table() {
    walk_the_case_table(common::fresh_store).await;
}
