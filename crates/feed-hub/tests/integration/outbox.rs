use std::collections::VecDeque;

use contract::feed::FeedCloseReason;
use feed_hub::{Outbound, Outbox};

fn message(number: usize) -> (Outbound, usize) {
    let text = format!("{number}:{}", "가".repeat(number % 7));
    let bytes = text.len();
    let item = if number.is_multiple_of(2) { Outbound::Text(text) } else { Outbound::Binary(text.into_bytes().into()) };
    (item, bytes)
}

#[test]
fn bursts_of_any_size_leave_in_the_order_they_were_queued() {
    let outbox = Outbox::default();
    let mut expected = VecDeque::new();
    let mut number = 0;
    for (pushed, popped) in [(1, 1), (40, 40), (20, 5), (9, 24), (3_000, 2_999), (100, 0), (0, 101), (1, 1)] {
        for _ in 0..pushed {
            let (item, bytes) = message(number);
            outbox.push(item.clone());
            expected.push_back((item, bytes));
            number += 1;
        }
        for _ in 0..popped {
            assert_eq!(outbox.pop(), expected.pop_front().map(|(item, _)| item));
        }
        assert_eq!(outbox.len(), expected.len());
        assert_eq!(outbox.bytes(), expected.iter().map(|(_, bytes)| bytes).sum::<usize>());
    }
    assert_eq!(outbox.pop(), None);
}

#[test]
fn nothing_is_queued_after_close_even_once_the_outbox_is_empty() {
    let outbox = Outbox::default();
    let (first, _) = message(0);
    outbox.push(first.clone());
    outbox.push(Outbound::Close(FeedCloseReason::SlowConsumer));
    outbox.push(first.clone());
    assert_eq!(outbox.pop(), Some(first.clone()));
    assert_eq!(outbox.pop(), Some(Outbound::Close(FeedCloseReason::SlowConsumer)));
    outbox.push(first);
    assert_eq!(outbox.pop(), None);
    assert_eq!(outbox.bytes(), 0);
}
