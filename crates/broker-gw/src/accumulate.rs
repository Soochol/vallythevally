use std::sync::Mutex;

use contract::accumulate::{AccumulateRunReply, AccumulateRunRequest, AccumulateSkip};
use contract::envelope::SealedEnvelope;
use contract::gateway::{GatewayErrorCode, GatewayReply, LeaseUntil};

use crate::audit::AuditSink;
use crate::broker::{AccountPort, BrokerPort};
use crate::cell::{Cell, ConnectError, connect_keys, market_close_on};
use crate::desk::{Call, error};
use crate::envelope::{GatewayKey, open_lease};
use crate::lease::LeaseTable;
use crate::tenant::TenantCtx;

pub struct LeaseRunner {
    pub key: GatewayKey,
    pub certificate: contract::envelope::GatewayKeyCertificate,
    pub internal_token: String,
}

fn skipped(reason: AccumulateSkip) -> AccumulateRunReply {
    AccumulateRunReply::Skipped { reason }
}

fn refused(code: GatewayErrorCode) -> AccumulateRunReply {
    AccumulateRunReply::Refused { error: error(code) }
}

fn connect_code(failure: ConnectError) -> GatewayErrorCode {
    match failure {
        ConnectError::KeyInUse => GatewayErrorCode::KeyInUse,
        ConnectError::Busy => GatewayErrorCode::RateLimited,
        ConnectError::CellFull => GatewayErrorCode::CellFull,
        ConnectError::InvalidKeys => GatewayErrorCode::InvalidKeys,
        ConnectError::Broker(code) => code,
        ConnectError::Revoked | ConnectError::WrongCell => GatewayErrorCode::NotConnected,
    }
}

pub(crate) async fn run<L: LeaseTable, B: BrokerPort + AccountPort>(cell: &Mutex<Cell<L>>, broker: &B, audit: &dyn AuditSink, runner: &LeaseRunner, request: &AccumulateRunRequest, now: &(dyn Fn() -> i64 + Send + Sync)) -> AccumulateRunReply {
    let now_ms = now();
    let fingerprint = request.device_key.fingerprint();
    let signed = &request.rule;
    if signed.device_key != fingerprint || signed.verify(&request.device_key).is_err() {
        return skipped(AccumulateSkip::BadRule);
    }
    if !signed.rule.active_at(now_ms) {
        return skipped(AccumulateSkip::RuleExpired);
    }
    let Some(key) = signed.rule.run_key(&request.run_date) else { return skipped(AccumulateSkip::BadRule) };
    let command = match signed.rule.order_for(&request.plan) {
        Ok(command) => command,
        Err(reason) => return skipped(reason),
    };
    let Ok(envelope) = SealedEnvelope::from_base64url(&request.lease) else { return skipped(AccumulateSkip::NoLease) };
    let Ok(bundle) = open_lease(&runner.key, &envelope, request.account, fingerprint, now_ms.div_euclid(1000)) else { return skipped(AccumulateSkip::NoLease) };
    let cell_id = cell.lock().expect("셀 잠금").config().id;
    if request.cell != cell_id {
        return refused(GatewayErrorCode::NotConnected);
    }
    let ctx = TenantCtx::for_lease(request.account, fingerprint, cell_id, market_close_on(now_ms).div_euclid(1000));
    let existing = cell.lock().expect("셀 잠금").actor(&ctx).is_some();
    if !existing {
        if let Err(failure) = connect_keys(cell, broker, &ctx, bundle.keys, Vec::new(), now_ms).await {
            return refused(connect_code(failure));
        }
        if let Some(actor) = cell.lock().expect("셀 잠금").actor_mut(&ctx) {
            actor.set_lease(LeaseUntil::MarketClose);
            actor.set_order_switch(bundle.order_allowed);
        }
    }
    let call = Call { cell, ctx: &ctx, now };
    match crate::order::place_command(&call, broker, audit, key, &command, crate::order::OrderAuthority::Lease { order_allowed: bundle.order_allowed }).await {
        Ok(GatewayReply::OrderAccepted { order_no, duplicate }) => AccumulateRunReply::Accepted { order_no, duplicate },
        Ok(_) => refused(GatewayErrorCode::Unknown),
        Err(failure) if failure.code == GatewayErrorCode::OrderSwitchOff => skipped(AccumulateSkip::OrderSwitchOff),
        Err(failure) => AccumulateRunReply::Refused { error: failure },
    }
}
