use super::KeyRing;
use super::factory::Lane;
use super::state::{Entry, EntryLane, Inner, KeyBlock};
use crate::api::{Broker, RegisteredIp};
use crate::kis::link::KisLane;
use crate::kiwoom::key_file::{KeyId, KeyOrigin};
use crate::kiwoom::rest::{Access, KiwoomRest};
use super::kis_account::KisAccountSettings;

#[derive(Clone)]
pub struct KeyView {
    pub serial: u64,
    pub id: KeyId,
    pub alias: String,
    pub origin: KeyOrigin,
    pub broker: Broker,
    pub market: bool,
    pub app_key_tail: Option<String>,
    pub lane: Lane,
    pub registered_ip: Option<RegisteredIp>,
}

#[derive(Clone)]
pub enum Connection {
    Kiwoom { lane: Lane, registered_ip: Option<RegisteredIp> },
    Kis(KisLane),
}

#[derive(Clone)]
pub struct ListedKey {
    pub serial: u64,
    pub id: KeyId,
    pub alias: String,
    pub origin: KeyOrigin,
    pub broker: Broker,
    pub market: bool,
    pub disabled: bool,
    pub block: Option<KeyBlock>,
    pub app_key_tail: Option<String>,
    pub connection: Connection,
    pub account: KisAccountSettings,
}

#[derive(Clone)]
pub struct KisAccountView {
    pub serial: u64,
    pub id: KeyId,
    pub alias: String,
    pub origin: KeyOrigin,
    pub lane: KisLane,
    pub account: KisAccountSettings,
}

pub struct ConnectedLanes {
    pub kiwoom: Option<KiwoomRest>,
    pub kis: Option<KisLane>,
}

fn app_key_tail(app_key: &str) -> Option<String> {
    (app_key.chars().count() >= 8).then(|| app_key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect())
}

impl KeyRing {
    fn kiwoom_view(inner: &Inner, entry: &Entry) -> Option<KeyView> {
        if entry.disabled {
            return None;
        }
        Some(KeyView {
            serial: entry.serial,
            id: entry.id.clone(),
            alias: entry.alias.clone(),
            origin: entry.origin,
            broker: entry.broker,
            market: inner.market_lane_holder.as_ref() == Some(&entry.id),
            app_key_tail: app_key_tail(entry.credentials.app_key.expose()),
            lane: entry.kiwoom_lane()?.clone(),
            registered_ip: entry.registered_ip.clone(),
        })
    }

    fn listed(inner: &Inner, entry: &Entry) -> ListedKey {
        let connection = match &entry.lane {
            EntryLane::Kiwoom(lane) => Connection::Kiwoom { lane: lane.clone(), registered_ip: entry.registered_ip.clone() },
            EntryLane::Kis(lane) => Connection::Kis(lane.clone()),
        };
        ListedKey {
            serial: entry.serial,
            id: entry.id.clone(),
            alias: entry.alias.clone(),
            origin: entry.origin,
            broker: entry.broker,
            market: inner.market.as_ref() == Some(&entry.id),
            disabled: entry.disabled,
            block: entry.block(),
            app_key_tail: app_key_tail(entry.credentials.app_key.expose()),
            connection,
            account: entry.account.clone(),
        }
    }

    fn kis_view(entry: &Entry) -> Option<KisAccountView> {
        if entry.disabled {
            return None;
        }
        let EntryLane::Kis(lane) = &entry.lane else { return None };
        Some(KisAccountView { serial: entry.serial, id: entry.id.clone(), alias: entry.alias.clone(), origin: entry.origin, lane: lane.clone(), account: entry.account.clone() })
    }

    pub fn key_ids(&self) -> Vec<KeyId> {
        self.lock().entries.iter().map(|entry| entry.id.clone()).collect()
    }

    pub fn kis_views(&self) -> Vec<KisAccountView> {
        self.lock().entries.iter().filter_map(Self::kis_view).collect()
    }

    pub fn kis_view_of(&self, id: &KeyId) -> Option<KisAccountView> {
        self.lock().entries.iter().find(|entry| entry.id == *id).and_then(Self::kis_view)
    }

    pub fn views(&self) -> Vec<KeyView> {
        let inner = self.lock();
        inner.entries.iter().filter_map(|entry| Self::kiwoom_view(&inner, entry)).collect()
    }

    pub fn view_of(&self, id: &KeyId) -> Option<KeyView> {
        let inner = self.lock();
        inner.entries.iter().find(|entry| entry.id == *id).and_then(|entry| Self::kiwoom_view(&inner, entry))
    }

    pub fn market(&self) -> Option<KeyView> {
        let inner = self.lock();
        let holder = inner.market_lane_holder.as_ref()?;
        inner.entries.iter().find(|entry| entry.id == *holder).and_then(|entry| Self::kiwoom_view(&inner, entry))
    }

    pub fn market_origin(&self) -> Option<KeyOrigin> {
        self.market().map(|view| view.origin)
    }

    pub fn listing(&self) -> Vec<ListedKey> {
        let inner = self.lock();
        inner.entries.iter().map(|entry| Self::listed(&inner, entry)).collect()
    }

    pub fn connected_lanes(&self) -> ConnectedLanes {
        let inner = self.lock();
        let mut connected = ConnectedLanes { kiwoom: None, kis: None };
        for entry in inner.entries.iter().filter(|entry| !entry.disabled) {
            match &entry.lane {
                EntryLane::Kiwoom(lane) if connected.kiwoom.is_none() && lane.rest.access() == Access::Open => connected.kiwoom = Some(lane.rest.clone()),
                EntryLane::Kis(lane) if connected.kis.is_none() && lane.link.is_connected() => connected.kis = Some(lane.clone()),
                _ => {}
            }
        }
        connected
    }

    pub fn listed_key(&self, id: &KeyId) -> Option<ListedKey> {
        let inner = self.lock();
        inner.entries.iter().find(|entry| entry.id == *id).map(|entry| Self::listed(&inner, entry))
    }

    pub fn source_key(&self) -> Option<ListedKey> {
        let inner = self.lock();
        let source = inner.market.as_ref()?;
        inner.entries.iter().find(|entry| entry.id == *source).map(|entry| Self::listed(&inner, entry))
    }

    pub fn registered_ip(&self) -> Option<RegisteredIp> {
        let inner = self.lock();
        match inner.market_lane_holder.as_ref() {
            Some(holder) => inner.entries.iter().find(|entry| entry.id == *holder).and_then(|entry| entry.registered_ip.clone()),
            None => inner.idle_registered_ip.clone(),
        }
    }
}
