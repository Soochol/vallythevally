use super::KeyRing;
use super::factory::{Lane, identity_parts};
use super::state::{EntryLane, Inner};
use crate::config::KiwoomCredentials;
use crate::kiwoom::auth::{KiwoomAuth, PendingClearCredentials, PreparedRebind};
use crate::kiwoom::key_file::{KeyId, KeyPaths};

pub(super) enum PreparedHandover {
    None,
    Swap { from: usize, to: usize, for_from_lane: Box<PreparedRebind>, for_to_lane: Box<PreparedRebind> },
    Take { to: usize, prepared: Box<PreparedRebind> },
    Clear { keep_files: bool },
}

pub(super) struct SwapPlan {
    from: usize,
    to: usize,
    from_lane: Lane,
    to_lane: Lane,
    from_credentials: KiwoomCredentials,
    from_paths: KeyPaths,
    to_credentials: KiwoomCredentials,
    to_paths: KeyPaths,
}

pub(super) struct TakePlan {
    to: usize,
    to_lane: Option<Lane>,
    to_credentials: KiwoomCredentials,
    to_paths: KeyPaths,
}

pub(super) enum HandoverPlan {
    None,
    Swap(Box<SwapPlan>),
    Take(Box<TakePlan>),
    Clear { keep_files: bool },
}

impl KeyRing {
    pub(super) fn settle_market_lane(&self, connect: bool) -> bool {
        let (desired, plan) = {
            let inner = self.lock();
            let desired = inner.desired(None);
            let plan = self.plan_handover(&inner, desired.holder, None);
            (desired, plan)
        };
        let prepared = self.prepare_handover(plan);
        let (market_changed, moved, pending_clear, lanes) = {
            let mut inner = self.lock();
            let previous_holder = inner.market_lane_holder.clone();
            let market_changed = inner.market != desired.market;
            inner.market = desired.market;
            let (moved, pending_clear) = self.apply_handover(&mut inner, prepared);
            self.apply_market_duty(&inner);
            let holders = [previous_holder, inner.market_lane_holder.clone()];
            let lanes: Vec<EntryLane> = if moved {
                inner.entries.iter().filter(|entry| !entry.disabled && holders.contains(&Some(entry.id.clone()))).map(|entry| entry.lane.clone()).collect()
            } else {
                Vec::new()
            };
            (market_changed, moved, pending_clear, lanes)
        };
        let cleared = pending_clear.is_some();
        if let Some(pending) = pending_clear {
            self.market_lane.link.finish_clear_key(pending);
        }
        if connect {
            for lane in lanes {
                lane.connect_at_start();
            }
        }
        let changed = market_changed || moved || cleared;
        if changed {
            self.announce_change();
        }
        changed
    }

    pub(super) fn plan_handover(&self, inner: &Inner, to: Option<usize>, removing: Option<&KeyId>) -> HandoverPlan {
        if self.factory.is_none() {
            return HandoverPlan::None;
        }
        let from = inner.market_lane_holder.as_ref().and_then(|holder| inner.entries.iter().position(|entry| entry.id == *holder));
        match (from, to) {
            (Some(from), Some(to)) if from != to => {
                let (Some(from_lane), Some(to_lane)) = (inner.entries[from].kiwoom_lane().cloned(), inner.entries[to].kiwoom_lane().cloned()) else {
                    return HandoverPlan::None;
                };
                HandoverPlan::Swap(Box::new(SwapPlan {
                    from,
                    to,
                    from_lane,
                    to_lane,
                    from_credentials: inner.entries[from].credentials.clone(),
                    from_paths: inner.entries[from].paths.clone(),
                    to_credentials: inner.entries[to].credentials.clone(),
                    to_paths: inner.entries[to].paths.clone(),
                }))
            }
            (None, Some(to)) => HandoverPlan::Take(Box::new(TakePlan {
                to,
                to_lane: inner.entries[to].kiwoom_lane().cloned(),
                to_credentials: inner.entries[to].credentials.clone(),
                to_paths: inner.entries[to].paths.clone(),
            })),
            (Some(_), None) => HandoverPlan::Clear { keep_files: removing != inner.market_lane_holder.as_ref() },
            _ => HandoverPlan::None,
        }
    }

    pub(super) fn prepare_handover(&self, plan: HandoverPlan) -> PreparedHandover {
        let Some(factory) = self.factory.as_ref() else { return PreparedHandover::None };
        match plan {
            HandoverPlan::None => PreparedHandover::None,
            HandoverPlan::Swap(swap) => {
                let SwapPlan { from, to, from_lane, to_lane, from_credentials, from_paths, to_credentials, to_paths } = *swap;
                from_lane.link.disconnect();
                to_lane.link.disconnect();
                from_lane.rest.auth().flush_records_blocking();
                to_lane.rest.auth().flush_records_blocking();
                PreparedHandover::Swap {
                    from,
                    to,
                    for_from_lane: Box::new(KiwoomAuth::prepare_rebind(identity_parts(factory, &to_credentials, &to_paths))),
                    for_to_lane: Box::new(KiwoomAuth::prepare_rebind(identity_parts(factory, &from_credentials, &from_paths))),
                }
            }
            HandoverPlan::Take(take) => {
                let TakePlan { to, to_lane, to_credentials, to_paths } = *take;
                if let Some(lane) = to_lane {
                    lane.link.disconnect();
                    lane.rest.auth().flush_records_blocking();
                }
                PreparedHandover::Take {
                    to,
                    prepared: Box::new(KiwoomAuth::prepare_rebind(identity_parts(factory, &to_credentials, &to_paths))),
                }
            }
            HandoverPlan::Clear { keep_files } => {
                self.market_lane.link.disconnect();
                self.market_lane.rest.auth().flush_records_blocking();
                PreparedHandover::Clear { keep_files }
            }
        }
    }

    pub(super) fn apply_handover(&self, inner: &mut Inner, prepared: PreparedHandover) -> (bool, Option<PendingClearCredentials>) {
        match prepared {
            PreparedHandover::None => (false, None),
            PreparedHandover::Swap { from, to, for_from_lane, mut for_to_lane } => {
                let (EntryLane::Kiwoom(from_lane), EntryLane::Kiwoom(to_lane)) = (inner.entries[from].lane.clone(), inner.entries[to].lane.clone()) else { return (false, None) };
                from_lane.link.disconnect();
                to_lane.link.disconnect();
                let displaced_from = from_lane.link.apply_rebind(*for_from_lane, false);
                for_to_lane.merge_displaced(&displaced_from);
                let displaced_to = to_lane.link.apply_rebind(*for_to_lane, false);
                from_lane.rest.auth().merge_displaced(&displaced_to);
                inner.entries[from].lane = EntryLane::Kiwoom(to_lane);
                inner.entries[to].lane = EntryLane::Kiwoom(from_lane);
                inner.market_lane_holder = Some(inner.entries[to].id.clone());
                (true, None)
            }
            PreparedHandover::Take { to, prepared } => {
                let _ = self.market_lane.link.apply_rebind(*prepared, false);
                inner.entries[to].lane = EntryLane::Kiwoom(self.market_lane.clone());
                inner.market_lane_holder = Some(inner.entries[to].id.clone());
                inner.idle_registered_ip = None;
                (true, None)
            }
            PreparedHandover::Clear { keep_files: true } => {
                self.market_lane.link.release_key();
                inner.market_lane_holder = None;
                (true, None)
            }
            PreparedHandover::Clear { keep_files: false } => {
                let pending = self.market_lane.link.take_clear_key();
                inner.market_lane_holder = None;
                (false, Some(pending))
            }
        }
    }
}
