use std::sync::Arc;

use super::KeyRing;
use super::factory::{LaneFactory, identity_parts};
use super::state::{Entry, EntryLane, Inner, KeyError, next_serial};
use crate::api::{Broker, RegisteredIp};
use crate::config::KiwoomCredentials;
use crate::kiwoom::auth::KiwoomAuth;
use crate::kiwoom::key_file::{KEY_LIMIT, KeyId, KeyList, KeyOrigin, KeyPaths, StoredKey, checked_alias, derived_paths, kis_token_path, registered_ip_file};
use crate::kiwoom::token_file::Saved;
use super::kis_account::KisAccountSettings;

impl KeyRing {
    pub fn record_registered_ip(&self, registered: RegisteredIp) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        let factory = self.factory.as_ref().ok_or(KeyError::NoStore)?;
        let path = {
            let inner = self.lock();
            inner.market_lane_holder.as_ref().and_then(|holder| inner.entries.iter().find(|entry| entry.id == *holder)).map_or_else(|| factory.bases.registered_ip.clone(), |entry| entry.paths.registered_ip.clone())
        };
        registered_ip_file(path).save(&registered).map_err(KeyError::File)?;
        let mut inner = self.lock();
        match inner.market_lane_holder.clone() {
            Some(holder) => {
                if let Some(entry) = inner.entries.iter_mut().find(|entry| entry.id == holder) {
                    entry.registered_ip = Some(registered);
                }
            }
            None => inner.idle_registered_ip = Some(registered),
        }
        Ok(())
    }

    pub async fn record_registered_ip_async(self: &Arc<Self>, registered: RegisteredIp) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.record_registered_ip(registered)).await
    }

    fn persist_list(&self, list: &KeyList) -> Result<(), KeyError> {
        let store = self.store.as_ref().ok_or(KeyError::NoStore)?;
        let written = if list.is_empty() { store.remove() } else { store.save(list) };
        written.map_err(KeyError::File)
    }

    pub fn add(&self, alias: &str, credentials: KiwoomCredentials) -> Result<KeyId, KeyError> {
        self.add_for(Broker::Kiwoom, alias, credentials, KisAccountSettings::default())
    }

    pub async fn add_async(self: &Arc<Self>, alias: String, credentials: KiwoomCredentials) -> Result<KeyId, KeyError> {
        self.run_mutation(move |ring| ring.add(&alias, credentials)).await
    }

    pub fn add_for(&self, broker: Broker, alias: &str, credentials: KiwoomCredentials, account: KisAccountSettings) -> Result<KeyId, KeyError> {
        let alias = checked_alias(alias).map_err(KeyError::Alias)?;
        let new_app_key = credentials.app_key.expose().clone();
        let factory = self.factory.as_ref().ok_or(KeyError::NoStore)?;
        match broker {
            Broker::Kiwoom if account != KisAccountSettings::default() => return Err(KeyError::NotKis),
            Broker::Kis if account.number.is_none() => return Err(KeyError::AccountRequired),
            _ => {}
        }
        let kis = match broker {
            Broker::Kiwoom => None,
            Broker::Kis => Some(self.kis.as_ref().ok_or(KeyError::NoStore)?),
        };
        let _mutate = self.lock_mutation();
        let (id, proposed, kiwoom_plan) = {
            let inner = self.lock();
            if inner.has_app_key(broker, credentials.app_key.expose(), None) {
                return Err(KeyError::DuplicateAppKey);
            }
            if inner.has_account(&account, None) {
                return Err(KeyError::DuplicateAccount);
            }
            if inner.count(broker) >= KEY_LIMIT {
                return Err(KeyError::Limit);
            }
            let mut proposed = inner.file_list();
            let id = proposed.next_id();
            proposed.keys.push(StoredKey { id: id.clone(), alias: alias.clone(), broker, credentials: credentials.clone(), account: account.clone(), disabled: false });
            let kiwoom_plan = if broker == Broker::Kiwoom {
                let listed: Vec<KiwoomCredentials> = inner.entries.iter().filter(|entry| entry.broker == Broker::Kiwoom).map(|entry| entry.credentials.clone()).chain([credentials.clone()]).collect();
                let base_taken = inner.entries.iter().any(|entry| entry.broker == Broker::Kiwoom && entry.paths.token == factory.bases.token);
                let paths = factory.paths_for(&credentials, base_taken, &listed);
                Some((paths, inner.market_lane_holder.is_none()))
            } else {
                None
            };
            (id, proposed, kiwoom_plan)
        };
        self.persist_list(&proposed)?;
        let (entry, prepared_rebind) = match (kis, kiwoom_plan) {
            (Some(kis), _) => {
                let paths = KeyPaths { token: kis_token_path(&kis.token_base, &credentials), registered_ip: derived_paths(&factory.bases, &credentials).registered_ip };
                let lane = kis.lane(paths.token.clone(), &credentials);
                (Entry { serial: next_serial(), id: id.clone(), alias, origin: KeyOrigin::File, broker, credentials, paths, lane: EntryLane::Kis(lane), registered_ip: None, account, disabled: false }, None)
            }
            (None, Some((paths, takes_market_lane))) => {
                let registered_ip = registered_ip_file(paths.registered_ip.clone()).load().ok().flatten();
                let (lane, prepared_rebind) = if takes_market_lane {
                    let prepared = KiwoomAuth::prepare_rebind(identity_parts(factory, &credentials, &paths));
                    (self.market_lane.clone(), Some(prepared))
                } else {
                    (factory.account_lane(&paths, &credentials), None)
                };
                (Entry { serial: next_serial(), id: id.clone(), alias, origin: KeyOrigin::File, broker, credentials, paths, lane: EntryLane::Kiwoom(lane), registered_ip, account, disabled: false }, prepared_rebind)
            }
            (None, None) => unreachable!("broker가 Kiwoom이면 kiwoom_plan이 항상 Some이다"),
        };
        let lane_to_connect = entry.lane.clone();
        {
            let mut inner = self.lock();
            if let Some(prepared) = prepared_rebind {
                inner.market_lane_holder = Some(id.clone());
                inner.idle_registered_ip = None;
                self.market_lane.link.apply_rebind(prepared, false);
            }
            inner.entries.push(entry);
        }
        self.apply_ip_halt();
        self.settle_market_lane(true);
        match &lane_to_connect {
            EntryLane::Kiwoom(lane) => lane.link.connect_in_background(),
            EntryLane::Kis(lane) => lane.link.connect_in_background(),
        }
        self.claim_owner_in_background(broker, &new_app_key);
        self.announce_change();
        Ok(id)
    }

    pub async fn add_for_async(self: &Arc<Self>, broker: Broker, alias: String, credentials: KiwoomCredentials, account: KisAccountSettings) -> Result<KeyId, KeyError> {
        self.run_mutation(move |ring| ring.add_for(broker, &alias, credentials, account)).await
    }

    pub fn rename(&self, id: &KeyId, alias: &str) -> Result<(), KeyError> {
        let alias = checked_alias(alias).map_err(KeyError::Alias)?;
        let _mutate = self.lock_mutation();
        let (at, proposed) = {
            let inner = self.lock();
            let at = inner.file_position(id)?;
            let mut proposed = inner.file_list();
            if let Some(key) = proposed.keys.iter_mut().find(|key| key.id == *id) {
                key.alias.clone_from(&alias);
            }
            (at, proposed)
        };
        self.persist_list(&proposed)?;
        self.lock().entries[at].alias = alias;
        Ok(())
    }

    pub async fn rename_async(self: &Arc<Self>, id: KeyId, alias: String) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.rename(&id, &alias)).await
    }

    fn kis_account_problem(inner: &Inner, id: &KeyId, account: &KisAccountSettings) -> Result<usize, KeyError> {
        let at = inner.file_position(id)?;
        if inner.entries[at].broker != Broker::Kis {
            return Err(KeyError::NotKis);
        }
        if account.number.is_none() {
            return Err(KeyError::AccountRequired);
        }
        if inner.has_account(account, Some(id)) {
            return Err(KeyError::DuplicateAccount);
        }
        Ok(at)
    }

    pub fn check_kis_account(&self, id: &KeyId, account: &KisAccountSettings) -> Result<(), KeyError> {
        Self::kis_account_problem(&self.lock(), id, account).map(drop)
    }

    pub fn set_kis_account(&self, id: &KeyId, account: KisAccountSettings) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        let (at, proposed) = {
            let inner = self.lock();
            let at = Self::kis_account_problem(&inner, id, &account)?;
            let mut proposed = inner.file_list();
            if let Some(key) = proposed.keys.iter_mut().find(|key| key.id == *id) {
                key.account = account.clone();
            }
            (at, proposed)
        };
        self.persist_list(&proposed)?;
        self.lock().entries[at].account = account;
        self.announce_change();
        Ok(())
    }

    pub async fn set_kis_account_async(self: &Arc<Self>, id: KeyId, account: KisAccountSettings) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.set_kis_account(&id, account)).await
    }

    pub fn replace_credentials(&self, id: &KeyId, credentials: KiwoomCredentials) -> Result<(), KeyError> {
        let new_app_key = credentials.app_key.expose().clone();
        let factory = self.factory.as_ref().ok_or(KeyError::NoStore)?;
        let _mutate = self.lock_mutation();
        let (at, kis, old_paths, proposed, disabled, old_owner) = {
            let inner = self.lock();
            let at = inner.file_position(id)?;
            let broker = inner.entries[at].broker;
            if inner.has_app_key(broker, credentials.app_key.expose(), Some(id)) {
                return Err(KeyError::DuplicateAppKey);
            }
            let kis = match broker {
                Broker::Kiwoom => None,
                Broker::Kis => Some(self.kis.as_ref().ok_or(KeyError::NoStore)?),
            };
            let mut proposed = inner.file_list();
            if let Some(key) = proposed.keys.iter_mut().find(|key| key.id == *id) {
                key.credentials = credentials.clone();
            }
            (at, kis, inner.entries[at].paths.clone(), proposed, inner.entries[at].disabled, (broker, inner.entries[at].credentials.app_key.expose().clone()))
        };
        self.persist_list(&proposed)?;
        if let Some(kis) = kis {
            let new_token = kis_token_path(&kis.token_base, &credentials);
            let lane = kis.lane(new_token.clone(), &credentials);
            let old_lane = {
                let mut inner = self.lock();
                let entry = &mut inner.entries[at];
                entry.paths.token = new_token.clone();
                entry.credentials = credentials;
                std::mem::replace(&mut entry.lane, EntryLane::Kis(lane.clone()))
            };
            old_lane.disconnect();
            if !disabled {
                lane.link.connect_in_background();
            }
            if old_paths.token != new_token {
                drop(std::fs::remove_file(old_paths.token));
            }
            self.announce_change();
            return Ok(());
        }
        let owns_base = old_paths.token == factory.bases.token;
        let new_paths = if owns_base { old_paths.clone() } else { derived_paths(&factory.bases, &credentials) };
        if let Some(lane) = self.lock().entries[at].kiwoom_lane().cloned() {
            lane.link.disconnect();
            lane.rest.auth().flush_records_blocking();
        }
        if old_paths.token != new_paths.token && old_paths.token.exists() {
            Self::move_token_file(factory, &old_paths, &new_paths);
        }
        if old_paths.registered_ip != new_paths.registered_ip && old_paths.registered_ip.exists() && !new_paths.registered_ip.exists() && let Err(e) = std::fs::rename(&old_paths.registered_ip, &new_paths.registered_ip) {
            tracing::warn!(error = %e, "키를 바꾸면서 등록 IP 기록을 새 이름으로 옮기지 못했습니다");
        }
        let prepared = KiwoomAuth::prepare_rebind(identity_parts(factory, &credentials, &new_paths));
        let kiwoom_lane = {
            let mut inner = self.lock();
            let entry = &mut inner.entries[at];
            entry.credentials = credentials;
            entry.paths = new_paths;
            let lane = entry.kiwoom_lane().cloned();
            if let Some(lane) = &lane {
                let _ = lane.link.apply_rebind(prepared, true);
            }
            lane
        };
        if let Some(lane) = kiwoom_lane {
            lane.link.record_key_in_token_file();
            if !disabled {
                lane.link.connect_in_background();
            }
        }
        if old_owner.1 != new_app_key {
            self.release_owner_if_installed(old_owner.0, &old_owner.1);
            if !disabled {
                self.claim_owner_in_background(old_owner.0, &new_app_key);
            }
        }
        self.apply_ip_halt();
        self.settle_market_lane(true);
        self.announce_change();
        Ok(())
    }

    pub async fn replace_credentials_async(self: &Arc<Self>, id: KeyId, credentials: KiwoomCredentials) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.replace_credentials(&id, credentials)).await
    }

    fn move_token_file(factory: &LaneFactory, from: &KeyPaths, to: &KeyPaths) {
        let (source, target) = (factory.token_file(from), factory.token_file(to));
        let merged = match (source.load(), target.load()) {
            (Ok(Some(source)), Ok(Some(target))) => Saved {
                credential: target.credential,
                token: target.token,
                last_request_at: source.last_request_at.max(target.last_request_at),
                disconnected: None,
                auth_block: source.auth_block.or(target.auth_block),
            },
            (Ok(Some(source)), Ok(None)) => source,
            (Ok(None), _) => return,
            (Err(e), _) | (_, Err(e)) => {
                tracing::warn!(error = %e, "키를 바꾸면서 토큰 파일을 새 이름으로 옮기지 못했습니다");
                return;
            }
        };
        match target.save(&merged) {
            Ok(()) => drop(std::fs::remove_file(&from.token)),
            Err(e) => tracing::warn!(error = %e, "키를 바꾸면서 토큰 파일을 새 이름으로 옮기지 못했습니다"),
        }
    }

    pub fn remove(&self, id: &KeyId) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        let (at, was_lane_holder, next, handover_plan, proposed) = {
            let inner = self.lock();
            let at = inner.file_position(id)?;
            let was_lane_holder = inner.market_lane_holder.as_ref() == Some(id);
            let mut proposed = inner.file_list();
            proposed.keys.retain(|key| key.id != *id);
            let next = inner.desired(Some(id));
            let handover_plan = self.plan_handover(&inner, next.holder, Some(id));
            (at, was_lane_holder, next, handover_plan, proposed)
        };
        self.persist_list(&proposed)?;
        let prepared = self.prepare_handover(handover_plan);
        let next_holder_is_none = next.holder.is_none();
        let (moved, removed, pending_clear) = {
            let mut inner = self.lock();
            inner.market = next.market;
            let (moved, pending_clear) = self.apply_handover(&mut inner, prepared);
            let removed = inner.entries.remove(at);
            self.apply_market_duty(&inner);
            (moved, removed, pending_clear)
        };
        if let Some(pending) = pending_clear {
            self.market_lane.link.finish_clear_key(pending);
        }
        if !(was_lane_holder && next_holder_is_none) {
            removed.lane.disconnect();
        }
        self.release_owner_if_installed(removed.broker, removed.credentials.app_key.expose());
        if moved {
            self.market_lane.link.connect_at_start();
        }
        self.apply_ip_halt();
        self.settle_market_lane(true);
        self.announce_change();
        Ok(())
    }

    pub async fn remove_async(self: &Arc<Self>, id: KeyId) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.remove(&id)).await
    }

    pub fn reset_file(&self) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        self.store.as_ref().ok_or(KeyError::NoStore)?.remove().map_err(KeyError::File)
    }

    pub async fn reset_file_async(self: &Arc<Self>) -> Result<(), KeyError> {
        self.run_mutation(Self::reset_file).await
    }

    pub fn set_disabled(&self, id: &KeyId, disabled: bool) -> Result<(), KeyError> {
        let _mutate = self.lock_mutation();
        let (at, proposed) = {
            let inner = self.lock();
            let at = inner.position(id)?;
            if inner.entries[at].disabled == disabled {
                return Ok(());
            }
            let mut proposed = inner.file_list();
            match inner.entries[at].origin {
                KeyOrigin::File => {
                    if let Some(key) = proposed.keys.iter_mut().find(|key| key.id == *id) {
                        key.disabled = disabled;
                    }
                }
                KeyOrigin::Env => {
                    proposed.disabled_env.retain(|env| env != id);
                    if disabled {
                        proposed.disabled_env.push(id.clone());
                    }
                }
            }
            (at, proposed)
        };
        self.persist_list(&proposed)?;
        self.lock().entries[at].disabled = disabled;
        self.apply_ip_halt();
        self.settle_market_lane(true);
        let (lane, broker, app_key) = {
            let inner = self.lock();
            let entry = &inner.entries[at];
            (entry.lane.clone(), entry.broker, entry.credentials.app_key.expose().clone())
        };
        if disabled {
            lane.disconnect();
            self.release_owner_if_installed(broker, &app_key);
        } else {
            lane.connect_at_start();
            self.claim_owner_in_background(broker, &app_key);
        }
        self.announce_change();
        Ok(())
    }

    pub async fn set_disabled_async(self: &Arc<Self>, id: KeyId, disabled: bool) -> Result<(), KeyError> {
        self.run_mutation(move |ring| ring.set_disabled(&id, disabled)).await
    }
}
