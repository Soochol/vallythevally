use std::sync::Arc;
use std::time::Duration;

use contract::ops::{OpsFeedLimits, OpsHubHealth, OpsRealtimeLimits};
use serde::Serialize;
use tokio::time::MissedTickBehavior;
use url::Url;

use crate::app::{AppState, wait_for_shutdown};
use crate::store::Store;

pub(crate) type HubError = Box<dyn std::error::Error + Send + Sync>;

pub(crate) struct HubLink {
    http: reqwest::Client,
    health_url: Url,
    limits_url: Url,
    feed_limits_url: Url,
    applying: tokio::sync::Mutex<()>,
}

impl HubLink {
    pub(crate) fn new(internal: &Url, timeout: Duration) -> Self {
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout)
            .build()
            .expect("루프백 HTTP 클라이언트");
        let under = |name: &str| internal.join(name).expect("허브 내부 주소 아래 경로");
        Self { http, health_url: under("health"), limits_url: under("limits"), feed_limits_url: under("feed-limits"), applying: tokio::sync::Mutex::new(()) }
    }

    pub(crate) async fn health(&self) -> Option<OpsHubHealth> {
        let health = match self.http.get(self.health_url.clone()).send().await.and_then(reqwest::Response::error_for_status) {
            Ok(response) => response.json::<OpsHubHealth>().await,
            Err(error) => Err(error),
        };
        health.inspect_err(|error| tracing::warn!(%error, "시세 노드 상태를 읽지 못했습니다")).ok()
    }

    pub(crate) async fn limits_in_use(&self) -> Option<OpsRealtimeLimits> {
        let health = self.health().await?;
        Some(OpsRealtimeLimits { max_connections: health.max_connections?, max_visitor_connections: health.max_visitor_connections? })
    }

    pub(crate) async fn feed_limits_in_use(&self) -> Option<OpsFeedLimits> {
        let health = self.health().await?;
        Some(OpsFeedLimits {
            visitor_symbols: health.max_visitor_symbols?,
            visitor_connections_per_address: health.max_visitor_connections_per_address?,
            connections_per_account: health.max_connections_per_account?,
        })
    }

    async fn send(&self, url: &Url, limits: Option<impl Serialize>) -> Result<(), HubError> {
        let Some(limits) = limits else { return Ok(()) };
        self.http.put(url.clone()).json(&limits).send().await?.error_for_status()?;
        Ok(())
    }

    pub(crate) async fn apply_stored(&self, store: &Store) -> Result<(), HubError> {
        let _turn = self.applying.lock().await;
        let realtime = self.send(&self.limits_url, store.realtime_limits().await?).await;
        let feed = self.send(&self.feed_limits_url, store.feed_limits().await?).await;
        realtime.and(feed)
    }
}

pub(crate) fn spawn_hub_limits(state: &Arc<AppState>) {
    if state.hub_link.is_none() {
        return;
    }
    let weak = Arc::downgrade(state);
    let mut shutdown = state.shutdown.clone();
    let every = state.operator_config().hub_limits_interval;
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(every);
        ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut failing = false;
        loop {
            tokio::select! {
                biased;
                _ = wait_for_shutdown(&mut shutdown) => return,
                _ = ticker.tick() => {}
            }
            let Some(state) = weak.upgrade() else { return };
            let Some(hub) = &state.hub_link else { return };
            let applied = hub.apply_stored(&state.store).await;
            match &applied {
                Err(error) if !failing => tracing::warn!(%error, "실시간 허브 한도를 다시 적용하지 못했습니다. 될 때까지 다시 시도합니다"),
                Ok(()) if failing => tracing::info!("실시간 허브 한도를 다시 적용했습니다"),
                _ => {}
            }
            failing = applied.is_err();
        }
    });
}
