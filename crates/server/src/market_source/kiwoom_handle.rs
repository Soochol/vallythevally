use std::sync::Arc;

use super::route::FeatureRoute;
use super::{Cursor, MergeScope, Priority};
use crate::kis::link::KisLane;
use crate::kiwoom::api::MarketRequest;
use crate::kiwoom::market_source::{KiwoomPages, Paged};
use crate::kiwoom::rest::{Access, KiwoomError, KiwoomRest};

#[derive(Clone)]
enum Held {
    Fixed(KiwoomRest),
    Absent,
    Routed(Arc<FeatureRoute>),
}

#[derive(Clone)]
pub struct KiwoomHandle(Held);

impl KiwoomHandle {
    pub fn connected(rest: KiwoomRest) -> Self {
        KiwoomHandle(Held::Fixed(rest))
    }

    pub fn absent() -> Self {
        KiwoomHandle(Held::Absent)
    }

    pub fn routed(route: Arc<FeatureRoute>) -> Self {
        KiwoomHandle(Held::Routed(route))
    }

    pub fn rest(&self) -> Result<KiwoomRest, KiwoomError> {
        match &self.0 {
            Held::Fixed(rest) => Ok(rest.clone()),
            Held::Absent => Err(KiwoomError::NotConnected),
            Held::Routed(route) => Ok(route.kiwoom_rest()),
        }
    }

    pub fn kis_receiving_instead(&self) -> Option<KisLane> {
        match &self.0 {
            Held::Routed(route) => route.kis_receiving_instead_of_kiwoom(),
            Held::Fixed(_) | Held::Absent => None,
        }
    }

    pub fn can_update_screener(&self) -> bool {
        match &self.0 {
            Held::Fixed(rest) => rest.access() == Access::Open && rest.halted().is_none(),
            Held::Absent => false,
            Held::Routed(route) => route.kiwoom_connected() && route.kiwoom_rest().halted().is_none(),
        }
    }

    pub fn auth_halted(&self) -> bool {
        match &self.0 {
            Held::Fixed(rest) => rest.halted().is_some(),
            Held::Absent => false,
            Held::Routed(route) => route.kiwoom_rest().halted().is_some(),
        }
    }
}

impl From<KiwoomRest> for KiwoomHandle {
    fn from(rest: KiwoomRest) -> Self {
        KiwoomHandle::connected(rest)
    }
}

impl KiwoomPages for KiwoomHandle {
    type Error = KiwoomError;

    async fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> Result<Paged<R::Response>, KiwoomError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        self.rest()?.page(req, cursor, priority, scope).await
    }

    fn accepts_requests(&self) -> bool {
        self.rest().is_ok_and(|rest| rest.accepts_requests())
    }
}
