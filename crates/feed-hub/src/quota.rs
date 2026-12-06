use std::collections::HashMap;

use contract::feed::{FeedChannel, SymbolId};
use contract::ticket::AccountId;

pub const DEFAULT_ACCOUNT_SYMBOLS: usize = 100;

pub fn counts_toward_quota(channel: FeedChannel) -> bool {
    matches!(channel, FeedChannel::Trades | FeedChannel::Book | FeedChannel::Bars | FeedChannel::Program | FeedChannel::Brokers | FeedChannel::AfterHours)
}

#[derive(Debug)]
pub struct AccountQuota {
    limit: usize,
    references: HashMap<AccountId, HashMap<SymbolId, u32>>,
}

impl AccountQuota {
    pub fn new(limit: usize) -> AccountQuota {
        AccountQuota { limit, references: HashMap::new() }
    }

    pub fn refuses(&self, account: AccountId, symbol: Option<SymbolId>) -> bool {
        let held = self.references.get(&account);
        held.map_or(0, HashMap::len) >= self.limit && !held.zip(symbol).is_some_and(|(held, symbol)| held.contains_key(&symbol))
    }

    pub fn acquire(&mut self, account: AccountId, symbol: SymbolId) {
        *self.references.entry(account).or_default().entry(symbol).or_insert(0) += 1;
    }

    pub fn release(&mut self, account: AccountId, symbol: SymbolId) {
        let Some(symbols) = self.references.get_mut(&account) else { return };
        let Some(count) = symbols.get_mut(&symbol) else { return };
        *count -= 1;
        if *count == 0 {
            symbols.remove(&symbol);
        }
        if symbols.is_empty() {
            self.references.remove(&account);
        }
    }

    pub fn symbols(&self, account: AccountId) -> usize {
        self.references.get(&account).map_or(0, HashMap::len)
    }
}
