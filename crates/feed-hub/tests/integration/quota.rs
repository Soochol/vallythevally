use std::collections::HashSet;
use std::sync::Arc;

use contract::SymbolCode;
use contract::feed::*;
use contract::ticket::AccountId;
use feed_hub::{ConnId, Hub, HubConfig, Outbound, Outbox};

fn code(text: &str) -> SymbolCode {
    SymbolCode::parse(text).unwrap()
}

fn stock(n: u32) -> String {
    format!("{:06}", 100_000 + n)
}

fn account(number: u8) -> AccountId {
    AccountId::from_bytes([number; 16])
}

fn config() -> HubConfig {
    HubConfig { epoch_seed: 1_000, whales_enabled: true, ..HubConfig::default() }
}

fn connected(hub: &mut Hub, id: u64, account: AccountId) -> Outbox {
    let outbox = Outbox::default();
    hub.connect(ConnId(id), account, outbox.clone());
    outbox
}

fn subscribe(channel: FeedChannel, symbol: &str) -> FeedClientMessage {
    FeedClientMessage::Subscribe { channel, venue: FeedVenue::Combined, symbol: code(symbol), resume_after: None, resume_epoch: None }
}

fn unsubscribe(channel: FeedChannel, symbol: &str) -> FeedClientMessage {
    FeedClientMessage::Unsubscribe { channel, venue: FeedVenue::Combined, symbol: code(symbol) }
}

fn answers(outbox: &Outbox) -> Vec<FeedServerMessage> {
    std::iter::from_fn(|| outbox.pop())
        .filter_map(|item| match item {
            Outbound::Text(text) => Some(serde_json::from_str(&text).unwrap()),
            _ => None,
        })
        .collect()
}

fn rejected_reason(message: &FeedServerMessage) -> Option<FeedRejectReason> {
    match message {
        FeedServerMessage::Rejected { reason, .. } => Some(*reason),
        _ => None,
    }
}

fn subscribe_stocks(hub: &mut Hub, id: u64, range: std::ops::Range<u32>) {
    for n in range {
        hub.client_message(ConnId(id), subscribe(FeedChannel::Trades, &stock(n)));
    }
}

#[test]
fn one_account_holds_one_hundred_distinct_stocks_and_the_hundred_and_first_is_refused() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    subscribe_stocks(&mut hub, 1, 0..100);
    assert!(answers(&outbox).iter().all(|message| matches!(message, FeedServerMessage::Subscribed { .. })));
    assert_eq!(hub.account_symbols(account(1)), 100);
    subscribe_stocks(&mut hub, 1, 100..101);
    assert_eq!(answers(&outbox).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::SubscriptionLimit)]);
    assert_eq!(hub.account_symbols(account(1)), 100);
}

#[test]
fn the_same_stock_counts_once_across_connections_and_channels() {
    let mut hub = Hub::new(config());
    let first = connected(&mut hub, 1, account(1));
    let second = connected(&mut hub, 2, account(1));
    subscribe_stocks(&mut hub, 1, 0..99);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Book, &stock(0)));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Quote, &stock(0)));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Trades, &stock(0)));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Book, &stock(0)));
    assert_eq!(hub.account_symbols(account(1)), 99);
    hub.client_message(ConnId(2), subscribe(FeedChannel::Quote, &stock(99)));
    assert_eq!(hub.account_symbols(account(1)), 100);
    let seen: Vec<_> = answers(&first).into_iter().chain(answers(&second)).collect();
    assert!(seen.iter().all(|message| rejected_reason(message).is_none()));

    hub.client_message(ConnId(1), subscribe(FeedChannel::Quote, &stock(100)));
    assert_eq!(answers(&first).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::SubscriptionLimit)]);
    assert_eq!(hub.account_symbols(account(1)), 100);

    hub.client_message(ConnId(1), unsubscribe(FeedChannel::Trades, &stock(0)));
    hub.client_message(ConnId(1), unsubscribe(FeedChannel::Book, &stock(0)));
    hub.client_message(ConnId(1), unsubscribe(FeedChannel::Quote, &stock(0)));
    assert_eq!(hub.account_symbols(account(1)), 100);
    hub.client_message(ConnId(2), unsubscribe(FeedChannel::Trades, &stock(0)));
    assert_eq!(hub.account_symbols(account(1)), 100);
    hub.client_message(ConnId(2), unsubscribe(FeedChannel::Book, &stock(0)));
    assert_eq!(hub.account_symbols(account(1)), 99);
}

#[test]
fn an_expected_price_stream_takes_no_account_quota_beyond_the_symbol_itself() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    for n in 0..100 {
        for channel in [FeedChannel::Quote, FeedChannel::Expected] {
            hub.client_message(ConnId(1), subscribe(channel, &stock(n)));
        }
    }
    let replies = answers(&outbox);
    assert_eq!(replies.len(), 200);
    assert!(replies.iter().all(|message| rejected_reason(message).is_none()));
    assert_eq!(hub.account_symbols(account(1)), 100);

    hub.client_message(ConnId(1), subscribe(FeedChannel::Expected, &stock(100)));
    assert_eq!(answers(&outbox).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::SubscriptionLimit)]);
}

#[test]
fn one_connection_holds_six_hundred_subscriptions_across_one_hundred_stocks_and_the_next_is_refused() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    for n in 0..100 {
        for channel in [FeedChannel::Trades, FeedChannel::Book, FeedChannel::Quote, FeedChannel::Program, FeedChannel::Brokers, FeedChannel::AfterHours] {
            hub.client_message(ConnId(1), subscribe(channel, &stock(n)));
        }
    }
    let replies = answers(&outbox);
    assert_eq!(replies.len(), 600);
    assert!(replies.iter().all(|message| matches!(message, FeedServerMessage::Subscribed { .. })));
    assert_eq!(hub.account_symbols(account(1)), 100);

    hub.client_message(ConnId(1), subscribe(FeedChannel::Bars, &stock(0)));
    assert_eq!(answers(&outbox).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::SubscriptionLimit)]);
    assert_eq!(hub.account_symbols(account(1)), 100);
}

#[test]
fn a_resubscribe_of_the_same_stream_does_not_double_count() {
    let mut hub = Hub::new(config());
    let _outbox = connected(&mut hub, 1, account(1));
    subscribe_stocks(&mut hub, 1, 0..1);
    subscribe_stocks(&mut hub, 1, 0..1);
    hub.client_message(ConnId(1), unsubscribe(FeedChannel::Trades, &stock(0)));
    assert_eq!(hub.account_symbols(account(1)), 0);
}

#[test]
fn accounts_do_not_share_quota() {
    let mut hub = Hub::new(config());
    let _first = connected(&mut hub, 1, account(1));
    let second = connected(&mut hub, 2, account(2));
    subscribe_stocks(&mut hub, 1, 0..100);
    subscribe_stocks(&mut hub, 2, 0..100);
    assert!(answers(&second).iter().all(|message| rejected_reason(message).is_none()));
    assert_eq!((hub.account_symbols(account(1)), hub.account_symbols(account(2))), (100, 100));
}

#[test]
fn index_vi_and_whales_are_never_counted() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    subscribe_stocks(&mut hub, 1, 0..100);
    answers(&outbox);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Index, "IDX:001"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Vi, "VI:ALL"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, "WHALE:ALL"));
    let seen = answers(&outbox);
    assert_eq!(seen.len(), 3);
    assert!(seen.iter().all(|message| matches!(message, FeedServerMessage::Subscribed { .. })), "{seen:?}");
    assert_eq!(hub.account_symbols(account(1)), 100);
    hub.client_message(ConnId(1), unsubscribe(FeedChannel::Index, "IDX:001"));
    assert_eq!(hub.account_symbols(account(1)), 100);
}

#[test]
fn a_disconnect_returns_its_stocks_to_the_account() {
    let mut hub = Hub::new(config());
    let _first = connected(&mut hub, 1, account(1));
    let _second = connected(&mut hub, 2, account(1));
    subscribe_stocks(&mut hub, 1, 0..60);
    subscribe_stocks(&mut hub, 2, 40..100);
    assert_eq!(hub.account_symbols(account(1)), 100);
    hub.disconnect(ConnId(1));
    assert_eq!(hub.account_symbols(account(1)), 60);
    hub.disconnect(ConnId(2));
    assert_eq!(hub.account_symbols(account(1)), 0);
}

#[test]
fn a_connection_over_its_own_limit_does_not_take_quota() {
    let mut hub = Hub::new(HubConfig { max_subscriptions: 2, ..config() });
    let outbox = connected(&mut hub, 1, account(1));
    subscribe_stocks(&mut hub, 1, 0..3);
    assert_eq!(answers(&outbox).iter().map(rejected_reason).collect::<Vec<_>>(), vec![None, None, Some(FeedRejectReason::SubscriptionLimit)]);
    assert_eq!(hub.account_symbols(account(1)), 2);
}

#[test]
fn without_a_collected_set_any_stock_is_accepted() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930"));
    assert!(matches!(answers(&outbox)[..], [FeedServerMessage::Subscribed { .. }]));
}

fn collected(codes: &[&str]) -> Arc<HashSet<SymbolCode>> {
    Arc::new(codes.iter().map(|text| code(text)).collect())
}

#[test]
fn a_stock_outside_the_collected_set_is_refused_before_the_quota_and_registers_nothing() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    hub.set_collected(collected(&["005930"]));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "000660"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930"));
    let seen = answers(&outbox);
    assert_eq!(rejected_reason(&seen[0]), Some(FeedRejectReason::NotCollected));
    assert!(matches!(seen[1], FeedServerMessage::Subscribed { symbol_id: SymbolId(0), .. }));
    assert_eq!(hub.account_symbols(account(1)), 1);
}

#[test]
fn index_vi_and_whales_skip_the_collected_check() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    hub.set_collected(collected(&[]));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Index, "IDX:001"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Vi, "VI:ALL"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, "WHALE:ALL"));
    assert!(answers(&outbox).iter().all(|message| matches!(message, FeedServerMessage::Subscribed { .. })));
}

#[test]
fn shrinking_the_collected_set_rejects_its_subscribers_and_frees_their_quota() {
    let mut hub = Hub::new(config());
    let first = connected(&mut hub, 1, account(1));
    let second = connected(&mut hub, 2, account(2));
    hub.set_collected(collected(&["005930", "000660"]));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Book, "005930"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "000660"));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Trades, "005930"));
    hub.client_message(ConnId(2), subscribe(FeedChannel::Index, "IDX:001"));
    answers(&first);
    answers(&second);
    hub.flush();
    let demand = hub.pending_demand().unwrap();
    hub.demand_delivered(demand);

    hub.set_collected(collected(&["000660"]));
    let mut rejected: Vec<_> = answers(&first)
        .into_iter()
        .map(|message| match message {
            FeedServerMessage::Rejected { channel, symbol, reason, .. } => (channel, symbol.as_str().to_owned(), reason),
            other => panic!("{other:?}"),
        })
        .collect();
    rejected.sort_by_key(|(channel, _, _)| *channel);
    assert_eq!(rejected, vec![(FeedChannel::Trades, "005930".to_owned(), FeedRejectReason::NotCollected), (FeedChannel::Book, "005930".to_owned(), FeedRejectReason::NotCollected)]);
    assert_eq!(answers(&second).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::NotCollected)]);
    assert_eq!((hub.account_symbols(account(1)), hub.account_symbols(account(2))), (1, 0));
    let demand = hub.pending_demand().unwrap();
    assert_eq!(demand.iter().map(|key| (key.symbol.as_str(), key.channel)).collect::<Vec<_>>(), vec![("000660", FeedChannel::Trades), ("IDX:001", FeedChannel::Index)]);
}

#[test]
fn growing_the_collected_set_lets_a_refused_stock_in() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    hub.set_collected(collected(&[]));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930"));
    hub.set_collected(collected(&["005930"]));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, "005930"));
    assert_eq!(answers(&outbox).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::NotCollected), None]);
}

#[test]
fn quote_enforces_the_collected_set_and_evicts_on_shrink() {
    let mut hub = Hub::new(config());
    let outbox = connected(&mut hub, 1, account(1));
    hub.set_collected(collected(&["005930"]));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Quote, "000660"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Quote, "005930"));
    let seen = answers(&outbox);
    assert_eq!(seen.iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::NotCollected), None]);
    assert_eq!(hub.account_symbols(account(1)), 1);

    hub.set_collected(collected(&[]));
    assert_eq!(
        answers(&outbox),
        vec![FeedServerMessage::Rejected { channel: FeedChannel::Quote, venue: FeedVenue::Combined, symbol: code("005930"), reason: FeedRejectReason::NotCollected }]
    );
    assert_eq!(hub.account_symbols(account(1)), 0);
}

#[test]
fn index_vi_and_whales_are_not_blocked_when_stock_subscriptions_reach_connection_limit() {
    let mut hub = Hub::new(HubConfig { max_subscriptions: 3, ..config() });
    let outbox = connected(&mut hub, 1, account(1));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Trades, &stock(0)));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Book, &stock(0)));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Quote, &stock(0)));
    assert_eq!(answers(&outbox).len(), 3);

    hub.client_message(ConnId(1), subscribe(FeedChannel::Index, "IDX:001"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Index, "IDX:101"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Vi, "VI:ALL"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Whales, "WHALE:ALL"));
    let seen = answers(&outbox);
    assert_eq!(seen.len(), 4);
    assert!(seen.iter().all(|message| matches!(message, FeedServerMessage::Subscribed { .. })), "{seen:?}");

    hub.client_message(ConnId(1), subscribe(FeedChannel::Bars, &stock(0)));
    assert_eq!(answers(&outbox).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::SubscriptionLimit)]);
}

#[test]
fn non_stock_subscriptions_enforce_their_own_cap_and_eviction_restores_stock_slots() {
    let mut hub = Hub::new(HubConfig { max_subscriptions: 1, ..config() });
    let outbox = connected(&mut hub, 1, account(1));
    hub.set_collected(collected(&["005930", "000660"]));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Quote, "005930"));
    assert!(matches!(answers(&outbox)[..], [FeedServerMessage::Subscribed { .. }]));

    hub.set_collected(collected(&["000660"]));
    assert_eq!(answers(&outbox).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::NotCollected)]);
    hub.client_message(ConnId(1), subscribe(FeedChannel::Quote, "000660"));
    assert!(matches!(answers(&outbox)[..], [FeedServerMessage::Subscribed { .. }]));

    for n in 0..feed_hub::MAX_NON_STOCK_SUBSCRIPTIONS {
        hub.client_message(ConnId(1), subscribe(FeedChannel::Index, &format!("IDX:{n:03}")));
    }
    let accepted = answers(&outbox);
    assert_eq!(accepted.len(), feed_hub::MAX_NON_STOCK_SUBSCRIPTIONS);
    assert!(accepted.iter().all(|message| matches!(message, FeedServerMessage::Subscribed { .. })));

    hub.client_message(ConnId(1), subscribe(FeedChannel::Vi, "VI:ALL"));
    assert_eq!(answers(&outbox).iter().map(rejected_reason).collect::<Vec<_>>(), vec![Some(FeedRejectReason::SubscriptionLimit)]);

    hub.client_message(ConnId(1), unsubscribe(FeedChannel::Index, "IDX:000"));
    hub.client_message(ConnId(1), subscribe(FeedChannel::Vi, "VI:ALL"));
    assert!(matches!(answers(&outbox)[..], [FeedServerMessage::Subscribed { .. }]));
}
