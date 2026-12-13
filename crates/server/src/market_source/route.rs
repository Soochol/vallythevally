use std::sync::{Arc, OnceLock, Weak};

use super::rankings::{RankingChoices, RankingKind, RankingSource};
use super::{FuturesFlowSource, KiwoomHandle, OverviewFeatures, OverviewSource};
use crate::api::Broker;
use crate::clock::Clock;
use crate::kis::futures_flow::KisFuturesFlow;
use crate::kis::link::KisLane;
use crate::kis::overview::KisOverview;
use crate::kis::rankings::KisRankings;
use crate::kiwoom::keys::KeyRing;
use crate::kiwoom::rest::KiwoomRest;
use crate::market_overview::KiwoomOverview;
use crate::rankings::KiwoomRankings;

pub struct Picked<S: ?Sized> {
    pub broker: Broker,
    pub source: Arc<S>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouteProfile {
    pub broker: Broker,
    pub ranking_kinds: &'static [RankingKind],
    pub ranking_choices: Vec<(RankingKind, RankingChoices)>,
    pub overview_features: OverviewFeatures,
}

#[derive(Clone)]
enum Receiver {
    Kiwoom(KiwoomRest),
    Kis(KisLane),
    Nobody,
}

pub struct FeatureRoute {
    keys: OnceLock<Weak<KeyRing>>,
    market_rest: KiwoomRest,
    clock: Clock,
}

impl FeatureRoute {
    pub fn new(market_rest: KiwoomRest, clock: Clock) -> FeatureRoute {
        FeatureRoute { keys: OnceLock::new(), market_rest, clock }
    }

    pub fn bind(&self, keys: &Arc<KeyRing>) {
        let _ = self.keys.set(Arc::downgrade(keys));
    }

    fn receiver(&self) -> Receiver {
        let connected = self.keys.get().and_then(Weak::upgrade).map(|keys| keys.connected_lanes());
        let (kiwoom, kis) = match connected {
            Some(lanes) => (lanes.kiwoom, lanes.kis),
            None => (None, None),
        };
        let kiwoom = kiwoom.or_else(|| (self.market_rest.access() == crate::kiwoom::rest::Access::Open).then(|| self.market_rest.clone()));
        match (kiwoom, kis) {
            (Some(rest), _) => Receiver::Kiwoom(rest),
            (None, Some(lane)) => Receiver::Kis(lane),
            (None, None) => Receiver::Nobody,
        }
    }

    pub fn kiwoom_rest(&self) -> KiwoomRest {
        match self.receiver() {
            Receiver::Kiwoom(rest) => rest,
            Receiver::Kis(_) | Receiver::Nobody => self.market_rest.clone(),
        }
    }

    pub fn kis_receiving_instead_of_kiwoom(&self) -> Option<KisLane> {
        match self.receiver() {
            Receiver::Kis(lane) => Some(lane),
            Receiver::Kiwoom(_) | Receiver::Nobody => None,
        }
    }

    pub fn kiwoom_connected(&self) -> bool {
        matches!(self.receiver(), Receiver::Kiwoom(_))
    }

    pub fn kis_listed_without_connected_kiwoom(&self) -> bool {
        let kis_listed = self.keys.get().and_then(Weak::upgrade).is_some_and(|keys| keys.listing().iter().any(|key| key.broker == Broker::Kis && !key.disabled));
        kis_listed && !self.kiwoom_connected()
    }

    pub fn kiwoom_key_missing(&self) -> bool {
        self.keys.get().and_then(Weak::upgrade).is_some_and(|keys| !keys.listing().iter().any(|key| key.broker == Broker::Kiwoom && !key.disabled))
    }

    pub fn rankings(&self) -> Picked<dyn RankingSource> {
        self.rankings_for(self.receiver())
    }

    pub fn overview(&self) -> Picked<dyn OverviewSource> {
        self.overview_for(self.receiver())
    }

    pub fn futures_flow(&self) -> Option<Arc<dyn FuturesFlowSource>> {
        let lane = self.keys.get().and_then(Weak::upgrade)?.connected_lanes().kis?;
        Some(Arc::new(KisFuturesFlow::new(lane.rest)))
    }

    fn rankings_for(&self, receiver: Receiver) -> Picked<dyn RankingSource> {
        match receiver {
            Receiver::Kiwoom(rest) => Picked { broker: Broker::Kiwoom, source: Arc::new(KiwoomRankings::new(rest)) },
            Receiver::Kis(lane) => Picked { broker: Broker::Kis, source: Arc::new(KisRankings::new(lane.rest, self.clock.clone())) },
            Receiver::Nobody => Picked { broker: Broker::Kiwoom, source: Arc::new(KiwoomRankings::new(self.market_rest.clone())) },
        }
    }

    fn overview_for(&self, receiver: Receiver) -> Picked<dyn OverviewSource> {
        match receiver {
            Receiver::Kiwoom(rest) => Picked { broker: Broker::Kiwoom, source: Arc::new(KiwoomOverview::new(KiwoomHandle::connected(rest))) },
            Receiver::Kis(lane) => Picked { broker: Broker::Kis, source: Arc::new(KisOverview::new(lane.rest)) },
            Receiver::Nobody => Picked { broker: Broker::Kiwoom, source: Arc::new(KiwoomOverview::new(KiwoomHandle::connected(self.market_rest.clone()))) },
        }
    }

    pub fn current(&self) -> Option<RouteProfile> {
        let receiver = self.receiver();
        if matches!(receiver, Receiver::Nobody) {
            return None;
        }
        let rankings = self.rankings_for(receiver.clone());
        let overview = self.overview_for(receiver);
        let ranking_choices = rankings.source.kinds().iter().map(|kind| (*kind, rankings.source.choices(*kind))).collect();
        Some(RouteProfile { broker: rankings.broker, ranking_kinds: rankings.source.kinds(), ranking_choices, overview_features: overview.source.features() })
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::Duration;

    use domain::KstDate;
    use futures::future::BoxFuture;
    use serde_json::json;

    use super::*;
    use crate::api::KiwoomEnvironment;
    use crate::bars::BarService;
    use crate::clock::kst;
    use crate::config::{KiwoomCredentials, Secret};
    use crate::kis::token_file::{Saved, SavedToken, TokenFile, credential_id};
    use crate::kis::transport::{HttpRequest as KisRequest, HttpResponse as KisResponse, Transport as KisTransport, TransportError as KisTransportError};
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::key_file::{FileBases, KeyFile, KeyId, KeyOrigin, KeyPaths, StartupKey};
    use crate::kiwoom::keys::{KeySetup, KisFactory, Lane, LaneFactory};
    use crate::kiwoom::link::Link;
    use crate::kiwoom::rest::Access;
    use crate::kiwoom::stream::KiwoomStream;
    use crate::kiwoom::transport::{HttpRequest as KiwoomRequest, HttpResponse as KiwoomResponse, Transport as KiwoomTransport, TransportError as KiwoomTransportError};
    use crate::instance::InstanceLock;
    use crate::market_source::{IndexFutures, MarketSource, Priority};
    use crate::screener::Screener;
    use crate::screener::store::Store;
    use crate::symbols::SymbolDirectory;
    use crate::kiwoom::keys::KisAccountSettings;

    struct StaticKis;

    impl KisTransport for StaticKis {
        fn send(&self, _req: KisRequest) -> BoxFuture<'static, Result<KisResponse, KisTransportError>> {
            let body = json!({
                "rt_cd": "0",
                "msg_cd": "MCA00000",
                "msg1": "정상처리 되었습니다.",
                "output": [{"prsn_ntby_tr_pbmn": "-243000", "frgn_ntby_tr_pbmn": "385000", "orgn_ntby_tr_pbmn": "-142000"}]
            })
            .to_string();
            Box::pin(async move { Ok(KisResponse { status: 200, tr_cont: None, body }) })
        }
    }

    struct StaticKiwoom;

    impl KiwoomTransport for StaticKiwoom {
        fn send(&self, _req: KiwoomRequest) -> BoxFuture<'static, Result<KiwoomResponse, KiwoomTransportError>> {
            Box::pin(async move {
                Ok(KiwoomResponse {
                    status: 200,
                    next_key: None,
                    body: json!({"return_code": 0, "return_msg": "정상"}).to_string(),
                })
            })
        }
    }

    #[tokio::test]
    async fn futures_flow_is_none_without_kis_and_some_even_when_kiwoom_serves_overview() {
        let dir = tempfile::tempdir().unwrap();
        let lock = InstanceLock::acquire(&dir.path().join("vally.lock")).unwrap();
        let now = kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0);
        let clock = Clock::fake(now);
        let kiwoom_transport: Arc<dyn KiwoomTransport> = Arc::new(StaticKiwoom);
        let kiwoom_rest = KiwoomRest::build(kiwoom_transport.clone(), KiwoomAuth::keyless(None), clock.clone(), Duration::ZERO, KiwoomEnvironment::Real);
        kiwoom_rest.set_access(Access::Open);

        let route_without_kis = FeatureRoute::new(kiwoom_rest.clone(), clock.clone());
        assert!(route_without_kis.futures_flow().is_none());
        assert_eq!(route_without_kis.overview().broker, Broker::Kiwoom);

        let symbols = Arc::new(SymbolDirectory::default());
        let route = Arc::new(FeatureRoute::new(kiwoom_rest.clone(), clock.clone()));
        let source: Arc<dyn MarketSource> = kiwoom_rest.clone().into();
        let bars = Arc::new(BarService::new(source, symbols.clone(), clock.clone()));
        let screener_store = Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let screener = Arc::new(Screener::new(screener_store, KiwoomHandle::routed(route.clone()), bars, symbols.clone(), clock.clone()));
        let (stream, _desired) = KiwoomStream::detached();
        let link = Link::new(kiwoom_rest.clone(), symbols, screener, clock.clone(), false);
        let market_lane = Lane::market(kiwoom_rest.clone(), link, stream.account_feed());

        let app_key = "FAKE-KIS-APPKEY-route-fut";
        let kis_token_path: PathBuf = dir.path().join("state/kis-token.json");
        TokenFile::new(kis_token_path.clone())
            .save(&Saved {
                credential: Some(credential_id(app_key)),
                token: Some(SavedToken { value: "FAKE-KIS-TOKEN-route-fut".into(), expires_at: now.unix() + 86_400, issued_at: now.unix() - 3600 }),
                last_request_at: now.unix() - 3600,
                disconnected: None,
            })
            .unwrap();
        let kis_factory = KisFactory { transport: Arc::new(StaticKis), clock: clock.clone(), token_base: kis_token_path.clone(), feed: None };
        let bases = FileBases { token: dir.path().join("state/kiwoom-token.json"), registered_ip: dir.path().join("keys/kiwoom-ip.json"), held: lock.held() };
        let key_file = KeyFile::new(dir.path().join("keys/kiwoom-key.json"), &lock);
        let kiwoom_key = StartupKey {
            id: KeyId::parse("env-kiwoom").unwrap(),
            alias: "키움".to_owned(),
            origin: KeyOrigin::Env,
            broker: Broker::Kiwoom,
            credentials: KiwoomCredentials { app_key: Secret::new("FAKE-KIWOOM-KEY".into()), app_secret: Secret::new("FAKE-KIWOOM-SECRET".into()) },
            paths: KeyPaths { token: dir.path().join("state/kiwoom-token.json"), registered_ip: dir.path().join("keys/kiwoom-ip.json") },
            account: KisAccountSettings::default(),
            disabled: false,
        };
        let kis_key = StartupKey {
            id: KeyId::parse("env-kis").unwrap(),
            alias: "한투".to_owned(),
            origin: KeyOrigin::Env,
            broker: Broker::Kis,
            credentials: KiwoomCredentials { app_key: Secret::new(app_key.into()), app_secret: Secret::new("FAKE-KIS-SECRET".into()) },
            paths: KeyPaths { token: kis_token_path, registered_ip: dir.path().join("keys/kis-ip.json") },
            account: KisAccountSettings::default(),
            disabled: false,
        };
        let factory = LaneFactory { transport: kiwoom_transport, clock: clock.clone(), environment: KiwoomEnvironment::Real, spacing: Some(Duration::ZERO), ws_url: None, bases };
        let keys = Arc::new(KeyRing::with_kis(KeySetup { store: key_file, keys: vec![kiwoom_key, kis_key], factory }, Some(kis_factory), market_lane));
        route.bind(&keys);

        assert!(route.futures_flow().is_none());
        keys.connect_at_start();
        kiwoom_rest.set_access(Access::Open);
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if route.futures_flow().is_some() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(route.overview().broker, Broker::Kiwoom);
        let futures_source = route.futures_flow().unwrap();
        let net = futures_source.intraday_futures(IndexFutures::Kospi200, Priority::Background).await.unwrap().unwrap();
        assert_eq!(net.foreign_million_won, 385_000);
    }
}
