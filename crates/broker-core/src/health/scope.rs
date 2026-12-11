use contract::Broker;
use contract::gateway::BrokerAccountNo;
use contract::health::{HealthSource, SourceHealth};
use contract::key_owner::KeyOwnerFingerprint;

use super::{CapState, Mono, QUERY_POLICY, RequestHealth, ScheduledWindows, StreamHealth, TradeHealth};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum HealthCapability {
    Stream,
    Query,
    Trade,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct HealthScope {
    broker: Broker,
    key: KeyOwnerFingerprint,
    account: Option<BrokerAccountNo>,
}

impl HealthScope {
    pub fn keyed(broker: Broker, key: KeyOwnerFingerprint) -> HealthScope {
        HealthScope { broker, key, account: None }
    }

    pub fn with_account(mut self, account: BrokerAccountNo) -> HealthScope {
        self.account = Some(account);
        self
    }

    pub fn broker(&self) -> Broker {
        self.broker
    }

    pub fn key(&self) -> &KeyOwnerFingerprint {
        &self.key
    }

    pub fn account(&self) -> Option<&BrokerAccountNo> {
        self.account.as_ref()
    }

    pub fn of(&self, capability: HealthCapability) -> HealthScope {
        match capability {
            HealthCapability::Trade => self.clone(),
            HealthCapability::Stream | HealthCapability::Query => HealthScope { broker: self.broker, key: self.key.clone(), account: None },
        }
    }

    pub fn to_source(&self) -> HealthSource {
        HealthSource::Own { key: self.key.clone(), account: self.account.clone() }
    }
}

#[derive(Debug)]
pub struct ScopeHealth {
    scope: HealthScope,
    stream: StreamHealth,
    query: RequestHealth,
    trade: TradeHealth,
}

impl ScopeHealth {
    pub fn new(scope: HealthScope, windows: ScheduledWindows, now: Mono) -> ScopeHealth {
        let broker = scope.broker();
        ScopeHealth {
            scope,
            stream: StreamHealth::new(windows, now),
            query: RequestHealth::new(broker, &QUERY_POLICY, windows, now),
            trade: TradeHealth::new(broker, windows, now),
        }
    }

    pub fn scope(&self) -> &HealthScope {
        &self.scope
    }

    pub fn stream(&mut self) -> &mut StreamHealth {
        &mut self.stream
    }

    pub fn query(&mut self) -> &mut RequestHealth {
        &mut self.query
    }

    pub fn trade(&mut self) -> &mut TradeHealth {
        &mut self.trade
    }

    pub fn state(&self, capability: HealthCapability) -> CapState {
        match capability {
            HealthCapability::Stream => self.stream.state(),
            HealthCapability::Query => self.query.state(),
            HealthCapability::Trade => self.trade.state(),
        }
    }

    pub fn tick(&mut self, now: Mono) -> [Option<CapState>; 3] {
        [self.stream.tick(now), self.query.tick(now), self.trade.tick(now)]
    }

    pub fn to_wire(&self, source: HealthSource, now: Mono, wall_now_ms: i64) -> SourceHealth {
        let wire = |capability| self.state(capability).to_wire(now, wall_now_ms);
        SourceHealth { source, stream: wire(HealthCapability::Stream), query: wire(HealthCapability::Query), trade: wire(HealthCapability::Trade) }
    }
}
