use std::path::Path;
use std::sync::Arc;

use domain::{KstDate, TimeOfDay};
use futures::future::BoxFuture;
use serde_json::Value;
use rest_pool::RestPool;
use market_time::Clock;
use broker_io::kiwoom::api::MarketRequest;
use broker_io::kiwoom::market_source::{KiwoomPages, Paged};
use broker_io::kiwoom::rest::{KiwoomRest, MergeScope, Priority};
use broker_io::kis::rest::KisRest;
use broker_io::market_source::{Cursor, SourceError};
use shared_data::Broker;

use crate::protocol::KeyName;

pub const DEFAULT_PERIOD_SECS: u64 = 30;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobError(pub String);

impl std::fmt::Display for JobError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

pub type JobFuture<'a> = BoxFuture<'a, Result<(), JobError>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JobWindow {
    pub start: TimeOfDay,
    pub end: TimeOfDay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Slice {
    pub index: u32,
    pub count: u32,
}

impl Slice {
    pub const WHOLE: Slice = Slice { index: 0, count: 1 };

    pub fn owns(self, unit: u32) -> bool {
        unit % self.count.max(1) == self.index
    }
}

pub enum Market<'a> {
    Kiwoom(&'a KiwoomRest),
    Pool(&'a Arc<RestPool>),
    Kis(Option<&'a KisRest>),
}

impl<'a> Market<'a> {
    pub fn kiwoom(&self) -> Option<KiwoomLink<'a>> {
        match self {
            Market::Kiwoom(rest) => Some(KiwoomLink::Rest(rest)),
            Market::Pool(pool) => Some(KiwoomLink::Pool(Arc::as_ref(*pool))),
            Market::Kis(_) => None,
        }
    }
}

#[derive(Clone, Copy)]
pub enum KiwoomLink<'a> {
    Rest(&'a KiwoomRest),
    Pool(&'a RestPool),
}

impl KiwoomPages for KiwoomLink<'_> {
    type Error = SourceError;

    async fn page<'a, R>(&'a self, req: &'a R, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> Result<Paged<R::Response>, SourceError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        match self {
            KiwoomLink::Rest(rest) => rest.page(req, cursor, priority, scope).await.map_err(SourceError::from),
            KiwoomLink::Pool(pool) => pool.page(req, cursor, priority, scope).await.map_err(SourceError::from),
        }
    }

    fn accepts_requests(&self) -> bool {
        match self {
            KiwoomLink::Rest(rest) => rest.accepts_requests(),
            KiwoomLink::Pool(pool) => pool.accepts_requests(),
        }
    }
}

impl KiwoomLink<'_> {
    pub async fn background<R>(&self, req: &R) -> Result<R::Response, SourceError>
    where
        R: MarketRequest,
        R::Response: Send,
    {
        self.page(req, None, Priority::Background, MergeScope::default()).await.map(|page| page.body)
    }
}

pub struct JobCall<'a> {
    pub observation_date: KstDate,
    pub slice: Slice,
    pub peers: &'a [Broker],
    pub period: std::time::Duration,
    pub market: Market<'a>,
    pub shared_dir: &'a Path,
    pub key: &'a KeyName,
    pub clock: &'a Clock,
    pub options: &'a Value,
}

pub trait SharedJob: Send + Sync {
    fn window(&self) -> JobWindow;
    fn brokers(&self) -> &'static [Broker];
    fn default_period_secs(&self) -> u64 {
        DEFAULT_PERIOD_SECS
    }
    fn check_options(&self, options: &Value) -> Result<(), String>;
    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a>;
    fn before_window<'a>(&'a self, _: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async { Ok(()) })
    }
    fn after_window<'a>(&'a self, _: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async { Ok(()) })
    }
}
