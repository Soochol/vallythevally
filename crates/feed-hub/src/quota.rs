use std::collections::HashMap;

use contract::feed::{FeedChannel, SymbolId};
use contract::ticket::{AccountId, TicketHolder, VisitorAddress};

use crate::hub::ConnId;

pub const DEFAULT_ACCOUNT_SYMBOLS: usize = 100;
pub const DEFAULT_VISITOR_SYMBOLS: usize = 2;

pub fn counts_toward_quota(channel: FeedChannel) -> bool {
    channel.is_stock()
}

pub fn opens_to_visitors(channel: FeedChannel) -> bool {
    match channel {
        FeedChannel::Trades
        | FeedChannel::Book
        | FeedChannel::Quote
        | FeedChannel::Bars
        | FeedChannel::Index
        | FeedChannel::Program
        | FeedChannel::AfterHours
        | FeedChannel::Vi
        | FeedChannel::Expected => true,
        FeedChannel::Brokers | FeedChannel::Whales => false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Subscriber {
    Account(AccountId),
    Visitor(VisitorAddress),
}

impl From<AccountId> for Subscriber {
    fn from(account: AccountId) -> Subscriber {
        Subscriber::Account(account)
    }
}

impl From<TicketHolder> for Subscriber {
    fn from(holder: TicketHolder) -> Subscriber {
        match holder {
            TicketHolder::Account { account, .. } => Subscriber::Account(account),
            TicketHolder::Visitor(address) => Subscriber::Visitor(address),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum QuotaOwner {
    Account(AccountId),
    VisitorConnection(ConnId),
}

impl QuotaOwner {
    pub fn of(subscriber: Subscriber, conn: ConnId) -> QuotaOwner {
        match subscriber {
            Subscriber::Account(account) => QuotaOwner::Account(account),
            Subscriber::Visitor(_) => QuotaOwner::VisitorConnection(conn),
        }
    }
}

#[derive(Debug)]
pub struct SymbolQuota {
    account_limit: usize,
    visitor_limit: usize,
    references: HashMap<QuotaOwner, HashMap<SymbolId, u32>>,
}

impl SymbolQuota {
    pub fn new(account_limit: usize, visitor_limit: usize) -> SymbolQuota {
        SymbolQuota { account_limit, visitor_limit, references: HashMap::new() }
    }

    pub fn visitor_limit(&self) -> usize {
        self.visitor_limit
    }

    pub fn set_visitor_limit(&mut self, limit: usize) -> bool {
        std::mem::replace(&mut self.visitor_limit, limit) != limit
    }

    pub fn refuses(&self, owner: QuotaOwner, symbol: Option<SymbolId>) -> bool {
        let limit = match owner {
            QuotaOwner::Account(_) => self.account_limit,
            QuotaOwner::VisitorConnection(_) => self.visitor_limit,
        };
        let held = self.references.get(&owner);
        held.map_or(0, HashMap::len) >= limit && !held.zip(symbol).is_some_and(|(held, symbol)| held.contains_key(&symbol))
    }

    pub fn acquire(&mut self, owner: QuotaOwner, symbol: SymbolId) {
        *self.references.entry(owner).or_default().entry(symbol).or_insert(0) += 1;
    }

    pub fn release(&mut self, owner: QuotaOwner, symbol: SymbolId) {
        let Some(symbols) = self.references.get_mut(&owner) else { return };
        let Some(count) = symbols.get_mut(&symbol) else { return };
        *count -= 1;
        if *count == 0 {
            symbols.remove(&symbol);
        }
        if symbols.is_empty() {
            self.references.remove(&owner);
        }
    }

    pub fn symbols(&self, owner: QuotaOwner) -> usize {
        self.references.get(&owner).map_or(0, HashMap::len)
    }
}
