use std::collections::HashMap;

use tokio::time::Instant;

use super::api::Endpoint;
use super::error::CONFIRM_WINDOW;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DownVerdict {
    AskAgain,
    ThisRequest,
    Endpoint,
    Upstream,
}

struct Unanswered {
    first: Endpoint,
    latest: Instant,
}

#[derive(Default)]
pub(super) struct DownRecord {
    answers: u64,
    answers_when_first_down: HashMap<Endpoint, u64>,
    unanswered: Option<Unanswered>,
}

impl DownRecord {
    pub(super) fn answered(&mut self, endpoint: Endpoint) {
        self.answers += 1;
        self.answers_when_first_down.remove(&endpoint);
        self.unanswered = None;
    }

    pub(super) fn probe_unanswered(&mut self, endpoint: Endpoint) {
        self.answers_when_first_down.entry(endpoint).or_insert(self.answers);
    }

    pub(super) fn seen_down(&mut self, endpoint: Endpoint, confirming: bool, now: Instant) -> DownVerdict {
        let endpoint_answered_between = confirming && !self.answers_when_first_down.contains_key(&endpoint);
        let answers_then = *self.answers_when_first_down.entry(endpoint).or_insert(self.answers);
        let recent = self.unanswered.as_ref().is_some_and(|unanswered| now.duration_since(unanswered.latest) <= CONFIRM_WINDOW);
        let unanswered = self.unanswered.get_or_insert(Unanswered { first: endpoint, latest: now });
        unanswered.latest = now;
        let no_other_endpoint_down_first = unanswered.first == endpoint;
        let only_this_endpoint = no_other_endpoint_down_first && self.answers > answers_then;
        if endpoint_answered_between {
            DownVerdict::ThisRequest
        } else if !confirming && !recent {
            DownVerdict::AskAgain
        } else if only_this_endpoint {
            DownVerdict::Endpoint
        } else if !confirming && no_other_endpoint_down_first {
            DownVerdict::AskAgain
        } else {
            DownVerdict::Upstream
        }
    }
}
