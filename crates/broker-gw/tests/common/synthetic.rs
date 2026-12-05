use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use broker_gw::*;
use contract::envelope::BrokerKey;
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, GatewayCall, GatewayOutcome, GatewayReply, GatewayRequest, RequestId};
use contract::{Broker, SymbolCode};
use futures_util::future::BoxFuture;
use server::kis::transport::{HttpRequest as KisRequest, HttpResponse as KisResponse, Transport as KisTransport};
use server::kiwoom::transport::{HttpRequest as KiwoomRequest, HttpResponse as KiwoomResponse, Stage, Transport as KiwoomTransport, TransportError};
use tokio::time::Instant;

use super::*;

pub const ACCOUNT: &str = "1234567890";

#[derive(Debug, Clone)]
pub struct KiwoomSent {
    pub api: String,
    pub token: Option<String>,
    pub cont: Option<String>,
    pub body: String,
    pub at: Instant,
}

pub type Reply = (u16, Option<String>, String);

#[derive(Default)]
pub struct SyntheticKiwoom {
    pub sent: Mutex<Vec<KiwoomSent>>,
    pub queued: Mutex<HashMap<String, VecDeque<Reply>>>,
    pub lost: Mutex<HashMap<String, usize>>,
    pub hang: Mutex<std::collections::HashSet<String>>,
    pub delays: Mutex<HashMap<String, VecDeque<std::time::Duration>>>,
}

pub fn ok(body: serde_json::Value) -> String {
    let mut body = body;
    body["return_code"] = 0.into();
    body["return_msg"] = "정상적으로 처리되었습니다".into();
    body.to_string()
}

impl SyntheticKiwoom {
    pub fn queue(&self, api: &str, reply: Reply) {
        self.queued.lock().unwrap().entry(api.to_owned()).or_default().push_back(reply);
    }

    pub fn delay_next(&self, api: &str, by: std::time::Duration) {
        self.delays.lock().unwrap().entry(api.to_owned()).or_default().push_back(by);
    }

    pub fn sent(&self, api: &str) -> Vec<KiwoomSent> {
        self.sent.lock().unwrap().iter().filter(|sent| sent.api == api).cloned().collect()
    }

    fn default_reply(api: &str) -> Reply {
        match api {
            "au10001" => (200, None, ok(serde_json::json!({ "token": "SYNTH-KIWOOM-TOKEN", "expires_dt": "20991231235959", "token_type": "bearer" }))),
            "ka00001" => (200, None, ok(serde_json::json!({ "acctNo": ACCOUNT }))),
            "kt00018" => (200, None, ok(serde_json::json!({ "tot_pur_amt": "000000001000000", "tot_evlt_amt": "000000001200000", "tot_evlt_pl": "000000000200000", "acnt_evlt_remn_indv_tot": [] }))),
            "ka10075" => (200, None, ok(serde_json::json!({ "oso": [] }))),
            _ => (500, None, "{}".to_owned()),
        }
    }
}

impl KiwoomTransport for SyntheticKiwoom {
    fn send(&self, req: KiwoomRequest) -> BoxFuture<'static, Result<KiwoomResponse, TransportError>> {
        let api = req.api_id.as_str().to_owned();
        self.sent.lock().unwrap().push(KiwoomSent { api: api.clone(), token: req.token.as_ref().map(|t| t.expose().clone()), cont: req.cont.as_ref().map(|c| c.as_str().to_owned()), body: req.body.expose().clone(), at: Instant::now() });
        let lost = self.lost.lock().unwrap().get_mut(&api).is_some_and(|left| {
            let lose = *left > 0;
            *left = left.saturating_sub(1);
            lose
        });
        if lost {
            return Box::pin(async { Err(TransportError { stage: Stage::AwaitResponse, timed_out: true }) });
        }
        if self.hang.lock().unwrap().contains(&api) {
            return Box::pin(std::future::pending());
        }
        let (status, next_key, body) = self.queued.lock().unwrap().get_mut(&api).and_then(VecDeque::pop_front).unwrap_or_else(|| Self::default_reply(&api));
        let delay = self.delays.lock().unwrap().get_mut(&api).and_then(VecDeque::pop_front);
        Box::pin(async move {
            if let Some(delay) = delay {
                tokio::time::sleep(delay).await;
            }
            Ok(KiwoomResponse { status, next_key, body })
        })
    }
}

#[derive(Debug, Clone)]
pub struct KisSent {
    pub path: String,
    pub headers: HashMap<String, String>,
    pub query: Vec<(String, String)>,
    pub body: Option<String>,
}

#[derive(Default)]
pub struct SyntheticKis {
    pub sent: Mutex<Vec<KisSent>>,
    pub queued: Mutex<VecDeque<(u16, Option<String>, String)>>,
    pub token_queued: Mutex<VecDeque<Reply>>,
}

impl SyntheticKis {
    pub fn queue_token(&self, reply: Reply) {
        self.token_queued.lock().unwrap().push_back(reply);
    }
}

impl KisTransport for SyntheticKis {
    fn send(&self, req: KisRequest) -> BoxFuture<'static, Result<KisResponse, TransportError>> {
        let headers = req.headers.iter().map(|(name, value)| ((*name).to_owned(), value.expose().clone())).collect();
        self.sent.lock().unwrap().push(KisSent { path: req.path.to_owned(), headers, query: req.query.iter().map(|(k, v)| ((*k).to_owned(), v.clone())).collect(), body: req.body.as_ref().map(|b| b.expose().clone()) });
        let reply = if req.path == KIS_APPROVAL_PATH {
            (200, None, serde_json::json!({ "approval_key": "SYNTH-KIS-APPROVAL" }).to_string())
        } else if req.path == KIS_TOKEN_PATH {
            self.token_queued.lock().unwrap().pop_front().unwrap_or_else(|| {
                (200, None, serde_json::json!({ "access_token": "SYNTH-KIS-TOKEN", "access_token_token_expired": "2099-12-31 23:59:59", "token_type": "Bearer", "expires_in": 86400 }).to_string())
            })
        } else {
            self.queued.lock().unwrap().pop_front().unwrap_or((500, None, "{}".to_owned()))
        };
        Box::pin(async move { Ok(KisResponse { status: reply.0, tr_cont: reply.1, body: reply.2 }) })
    }
}

pub struct Desk {
    pub cell: Mutex<Cell<MemoryLeases>>,
    pub kiwoom: Arc<SyntheticKiwoom>,
    pub kis: Arc<SyntheticKis>,
    pub transports: Transports,
    pub socket: Arc<dyn AccountSocket>,
    pub audit: MemoryAudit,
    pub start: Instant,
}

impl Desk {
    pub fn new(socket: Arc<dyn AccountSocket>) -> Desk {
        let kiwoom = Arc::new(SyntheticKiwoom::default());
        let kis = Arc::new(SyntheticKis::default());
        let transports = Transports { kiwoom: kiwoom.clone(), kis: kis.clone() };
        Desk { cell: cell_with(MemoryLeases::default(), CELL), kiwoom, kis, transports, socket, audit: MemoryAudit::default(), start: Instant::now() }
    }

    pub fn now(&self) -> i64 {
        NOW_MS + i64::try_from(self.start.elapsed().as_millis()).unwrap()
    }

    pub async fn connect(&self, ctx: &TenantCtx, keys: Vec<BrokerKey>) {
        connect(&self.cell, &self.transports, ctx, bundle(keys), self.now()).await.unwrap();
    }

    pub async fn call(&self, ctx: &TenantCtx, call: GatewayCall) -> Result<GatewayReply, contract::gateway::GatewayError> {
        let now = || self.now();
        match handle(&self.cell, &self.transports, &self.socket, &self.audit, ctx, GatewayRequest { id: RequestId(1), call }, &now).await.outcome {
            GatewayOutcome::Ok { reply } => Ok(reply),
            GatewayOutcome::Err { error } => Err(error),
        }
    }
}

pub fn kiwoom_target(account: &str) -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse(account).unwrap() }
}

pub fn kis_target(account: &str) -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kis, broker_account: BrokerAccountNo::parse(account).unwrap() }
}

pub fn symbol(code: &str) -> SymbolCode {
    SymbolCode::parse(code).unwrap()
}

