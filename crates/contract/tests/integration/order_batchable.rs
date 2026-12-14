use contract::orders_user::OrderAuditResultRequest;
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    name: String,
    batchable: bool,
    request: OrderAuditResultRequest,
}

#[test]
fn the_results_that_may_join_a_batch_are_the_ones_the_shared_fixture_lists() {
    let cases: Vec<Case> = serde_json::from_str(include_str!("../fixtures/order_batchable.json")).expect("order_batchable.json");
    assert!(cases.iter().any(|case| case.batchable) && cases.iter().any(|case| !case.batchable));
    for case in cases {
        assert_eq!(case.request.batchable(), case.batchable, "{}", case.name);
    }
}
