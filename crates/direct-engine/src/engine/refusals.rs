use broker_core::limit::KIS_WINDOW;
use broker_core::seats::KeyId;
use kis_core::error::Category as KisCategory;
use kiwoom_core::error::{Category, Failure};

use super::Engine;
use super::lifecycle::Rejection;

pub(super) enum CallRefusal<C> {
    RateLimited,
    KeyRejected(Rejection),
    Refused(C),
}

impl Engine {
    pub(super) fn kiwoom_call_refused(&mut self, now_ms: i64, key: KeyId, window: &str, failure: &Failure) -> CallRefusal<Category> {
        match failure.category() {
            Category::RateLimit => {
                if let Some(entry) = self.keys.get_mut(&key) {
                    entry.windows.rate_limited(window, now_ms);
                    if let Some(allowance) = failure.rate_allowance() {
                        entry.windows.set_limit(window, allowance);
                    }
                }
                CallRefusal::RateLimited
            }
            category => Rejection::kiwoom_call(failure).map_or(CallRefusal::Refused(category), CallRefusal::KeyRejected),
        }
    }

    pub(super) fn kis_call_refused(&mut self, now_ms: i64, key: KeyId, category: KisCategory) -> CallRefusal<KisCategory> {
        match category {
            KisCategory::RateLimited => {
                if let Some(entry) = self.keys.get_mut(&key) {
                    entry.windows.rate_limited(KIS_WINDOW, now_ms);
                }
                CallRefusal::RateLimited
            }
            category => Rejection::kis_call(category).map_or(CallRefusal::Refused(category), CallRefusal::KeyRejected),
        }
    }
}
