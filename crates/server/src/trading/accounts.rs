use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use domain::StockCode;
use tokio::sync::{broadcast, watch};

use super::memory::PriceBand;
use super::service::{AccountChanged, FIXED_KEY_ID, Lanes, Shared, Trading, TradingError};
use super::switch::SwitchStore;
use crate::api::{self, OrderSide};
use crate::clock::Clock;
use crate::kiwoom::key_file::KeyId;
use crate::kiwoom::keys::{KeyRing, KeyView, KisAccountView};
use crate::kiwoom::rest::KiwoomRest;
use crate::kiwoom::stream::AccountFeed;
use crate::symbols::SymbolDirectory;

const FIXED_ALIAS: &str = "시세";

struct Line {
    alias: String,
    market: bool,
    service: Arc<Trading>,
}

pub struct Accounts {
    ring: Arc<KeyRing>,
    store: Arc<SwitchStore>,
    shared: Shared,
    fixed_feed: AccountFeed,
    services: Mutex<HashMap<String, (u64, Arc<Trading>)>>,
    services_write: tokio::sync::Mutex<()>,
    enabling: tokio::sync::Mutex<()>,
}

fn fixed_id() -> KeyId {
    KeyId::parse(FIXED_KEY_ID).expect("고정 키 ID는 올바른 키 ID다")
}

impl Accounts {
    pub fn new(ring: Arc<KeyRing>, rest: KiwoomRest, feed: AccountFeed, clock: Clock, store: SwitchStore, db: crate::db::AppDb, symbols: Arc<SymbolDirectory>) -> Arc<Accounts> {
        store.claim_legacy(&ring.market().map_or_else(fixed_id, |market| market.id));
        let accounts = Arc::new(Accounts {
            ring,
            store: Arc::new(store),
            shared: Shared::new(clock, db, symbols, rest),
            fixed_feed: feed,
            services: Mutex::new(HashMap::new()),
            services_write: tokio::sync::Mutex::new(()),
            enabling: tokio::sync::Mutex::new(()),
        });
        accounts.sync_startup();
        tokio::spawn(follow_ring(Arc::downgrade(&accounts), accounts.ring.subscribe_changes()));
        accounts
    }

    async fn market_key_id(&self, views: &[KeyView], kis_views: &[KisAccountView]) -> Option<KeyId> {
        if let Some(source) = self.ring.source_key()
            && (views.iter().any(|view| view.id == source.id) || kis_views.iter().any(|view| view.id == source.id))
        {
            return Some(source.id);
        }
        if let Some(market) = views.iter().find(|view| view.market) {
            return Some(market.id.clone());
        }
        for view in kis_views {
            if self.store.load_async(&view.id).await.ok().flatten().is_some_and(|record| record.enabled) {
                return Some(view.id.clone());
            }
        }
        kis_views.first().map(|view| view.id.clone())
    }

    async fn lines(&self) -> Vec<Line> {
        let (views, kis_views) = (self.ring.views(), self.ring.kis_views());
        if views.is_empty() && kis_views.is_empty() {
            return vec![Line { alias: FIXED_ALIAS.to_owned(), market: true, service: self.fixed().await }];
        }
        let market_id = self.market_key_id(&views, &kis_views).await;
        let mut out = Vec::with_capacity(views.len() + kis_views.len());
        for view in views {
            let market = market_id.as_ref() == Some(&view.id);
            let service = self.service_of(&view).await;
            out.push(Line { service, alias: view.alias, market });
        }
        for view in kis_views {
            let market = market_id.as_ref() == Some(&view.id);
            let service = self.kis_service_of(&view).await;
            out.push(Line { service, alias: view.alias, market });
        }
        out
    }

    fn insert_service(
        &self,
        id: &KeyId,
        serial: u64,
        lanes: Lanes,
        initial: Result<Option<super::switch::SwitchRecord>, crate::kiwoom::private_file::FileError>,
    ) -> Arc<Trading> {
        let service = Trading::assemble(lanes, id.clone(), self.store.clone(), self.shared.clone_parts(), initial);
        self.services.lock().expect("계좌 서비스 잠금").insert(id.as_str().to_owned(), (serial, service.clone()));
        service
    }

    fn fixed_lanes(&self) -> Lanes {
        Lanes::Fixed { rest: self.shared.quote_rest.clone(), feed: self.fixed_feed.clone() }
    }

    async fn fixed(&self) -> Arc<Trading> {
        let key = fixed_id();
        if let Some((_, service)) = self.services.lock().expect("계좌 서비스 잠금").get(key.as_str()) {
            return service.clone();
        }
        let _write = self.services_write.lock().await;
        self.fixed_locked().await
    }

    async fn fixed_locked(&self) -> Arc<Trading> {
        let key = fixed_id();
        if let Some((_, service)) = self.services.lock().expect("계좌 서비스 잠금").get(key.as_str()) {
            return service.clone();
        }
        let initial = self.store.load_async(&key).await;
        self.insert_service(&key, 0, self.fixed_lanes(), initial)
    }

    async fn service_of(&self, view: &KeyView) -> Arc<Trading> {
        self.service_for(&view.id, view.serial, || Lanes::Keyed { ring: self.ring.clone(), key: view.id.clone() }).await
    }

    async fn kis_service_of(&self, view: &KisAccountView) -> Arc<Trading> {
        self.service_for(&view.id, view.serial, || Lanes::Kis { ring: self.ring.clone(), key: view.id.clone() }).await
    }

    async fn service_for(&self, id: &KeyId, serial: u64, lanes: impl FnOnce() -> Lanes) -> Arc<Trading> {
        if let Some((kept, service)) = self.services.lock().expect("계좌 서비스 잠금").get(id.as_str())
            && serial <= *kept
        {
            return service.clone();
        }
        let _write = self.services_write.lock().await;
        self.service_for_locked(id, serial, lanes).await
    }

    async fn service_for_locked(&self, id: &KeyId, serial: u64, lanes: impl FnOnce() -> Lanes) -> Arc<Trading> {
        let stale = {
            let services = self.services.lock().expect("계좌 서비스 잠금");
            match services.get(id.as_str()) {
                Some((kept, service)) if serial <= *kept => return service.clone(),
                Some(_) => true,
                None => false,
            }
        };
        if stale && let Err(e) = self.store.clear_key_async(id).await {
            tracing::warn!(error = %e, "지운 키와 같은 번호를 쓰는 새 키의 주문 사용 칸을 비우지 못했습니다");
        }
        let initial = self.store.load_async(id).await;
        self.insert_service(id, serial, lanes(), initial)
    }

    pub async fn market(&self) -> Arc<Trading> {
        let (views, kis_views) = (self.ring.views(), self.ring.kis_views());
        if let Some(market_id) = self.market_key_id(&views, &kis_views).await {
            if let Some(view) = views.iter().find(|view| view.id == market_id) {
                return self.service_of(view).await;
            }
            if let Some(view) = kis_views.iter().find(|view| view.id == market_id) {
                return self.kis_service_of(view).await;
            }
        }
        self.fixed().await
    }

    async fn by_key(&self, key_id: Option<&str>) -> Result<Arc<Trading>, TradingError> {
        let Some(text) = key_id else { return Ok(self.market().await) };
        let key = KeyId::parse(text).ok_or(TradingError::UnknownKey)?;
        if let Some(view) = self.ring.view_of(&key) {
            return Ok(self.service_of(&view).await);
        }
        if let Some(view) = self.ring.kis_view_of(&key) {
            return Ok(self.kis_service_of(&view).await);
        }
        if self.ring.views().is_empty() && self.ring.kis_views().is_empty() && key == fixed_id() {
            return Ok(self.fixed().await);
        }
        Err(TradingError::UnknownKey)
    }

    async fn by_ref(&self, account: Option<&str>) -> Result<Arc<Trading>, TradingError> {
        let Some(account) = account else { return Ok(self.market().await) };
        let mut known = None;
        for line in self.lines().await {
            let Some(record) = line.service.record().await.ok().flatten().filter(|record| record.account_ref.as_deref() == Some(account)) else { continue };
            if record.enabled {
                return Ok(line.service);
            }
            known.get_or_insert(line.service);
        }
        known.ok_or(TradingError::UnknownAccount)
    }

    pub async fn canonical_account_ref(&self, account_ref_or_key: &str) -> Option<String> {
        for line in self.lines().await {
            if let Some(found) = line
                .service
                .record()
                .await
                .ok()
                .flatten()
                .and_then(|record| record.account_ref)
                .filter(|stored| stored == account_ref_or_key)
            {
                return Some(found);
            }
        }
        let service = self.by_key(Some(account_ref_or_key)).await.ok()?;
        service.record().await.ok().flatten().and_then(|record| record.account_ref)
    }

    pub async fn listing(&self) -> Vec<api::OrdersAccount> {
        let lines = self.lines().await;
        let mut out = Vec::with_capacity(lines.len());
        for line in lines {
            out.push(line.service.listing(&line.alias, line.market).await);
        }
        out
    }

    fn sync_startup(&self) {
        let (views, kis_views) = (self.ring.views(), self.ring.kis_views());
        let present: Vec<KeyId> = Some(self.ring.key_ids()).filter(|ids| !ids.is_empty()).unwrap_or_else(|| vec![fixed_id()]);
        if let Err(e) = self.store.clear_except(&present) {
            tracing::warn!(error = %e, "목록에서 빠진 키의 주문 사용 칸을 비우지 못했습니다");
        }
        for view in &views {
            view.lane.account.set_wanted(false);
        }
        if views.is_empty() && kis_views.is_empty() {
            let key = fixed_id();
            let initial = self.store.load(&key);
            drop(self.insert_service(&key, 0, self.fixed_lanes(), initial));
        }
        for view in &views {
            let initial = self.store.load(&view.id);
            drop(self.insert_service(&view.id, view.serial, Lanes::Keyed { ring: self.ring.clone(), key: view.id.clone() }, initial));
        }
        for view in &kis_views {
            let initial = self.store.load(&view.id);
            drop(self.insert_service(&view.id, view.serial, Lanes::Kis { ring: self.ring.clone(), key: view.id.clone() }, initial));
        }
    }

    async fn sync(&self) {
        let _one_at_a_time = self.enabling.lock().await;
        let _write = self.services_write.lock().await;
        let (views, kis_views) = (self.ring.views(), self.ring.kis_views());
        let present: Vec<KeyId> = Some(self.ring.key_ids()).filter(|ids| !ids.is_empty()).unwrap_or_else(|| vec![fixed_id()]);
        if let Err(e) = self.store.clear_except_async(&present).await {
            tracing::warn!(error = %e, "목록에서 빠진 키의 주문 사용 칸을 비우지 못했습니다");
        }
        let kept: Vec<Arc<Trading>> = {
            let mut services = self.services.lock().expect("계좌 서비스 잠금");
            services.retain(|id, _| present.iter().any(|key| key.as_str() == id));
            services.values().map(|(_, service)| service.clone()).collect()
        };
        for view in &views {
            view.lane.account.set_wanted(false);
        }
        for service in &kept {
            service.follow_feed();
            service.forget_verified();
            service.republish().await;
        }
        if views.is_empty() && kis_views.is_empty() {
            drop(self.fixed_locked().await);
        }
        for view in &views {
            drop(self.service_for_locked(&view.id, view.serial, || Lanes::Keyed { ring: self.ring.clone(), key: view.id.clone() }).await);
        }
        for view in &kis_views {
            drop(self.service_for_locked(&view.id, view.serial, || Lanes::Kis { ring: self.ring.clone(), key: view.id.clone() }).await);
        }
    }

    pub fn order_audit_slot(&self) -> crate::order_audit::OrderAuditSlot {
        self.shared.order_audit.clone()
    }

    pub async fn revive_order_audit(&self) {
        if let Err(error) = self.shared.ready().await {
            tracing::error!(%error, "명령 저널 복구에 실패해 주문 감사 되살리기를 건너뜁니다");
            return;
        }
        if let Some(crate::order_audit::OrderAuditMode::Client(client)) = self.shared.order_audit.mode()
            && client.signed_in()
        {
            super::order_audit::revive_and_flush(client, &self.shared.journal, &self.shared.audit_outbox, &self.shared.clock).await;
        }
    }

    pub async fn owns_key_for_account(&self, account_ref: &str) -> bool {
        let Ok(service) = self.by_ref(Some(account_ref)).await else { return false };
        self.ring.is_key_owner(&service.key)
    }

    pub fn subscribe_changes(&self) -> broadcast::Receiver<AccountChanged> {
        self.shared.changes.subscribe()
    }

    pub fn forget_verified_of(&self, key: &KeyId) {
        let service = self.services.lock().expect("계좌 서비스 잠금").get(key.as_str()).map(|(_, service)| service.clone());
        if let Some(service) = service {
            service.forget_verified();
        }
    }

    pub fn remember_price_band(&self, code: StockCode, upper: Option<u64>, lower: Option<u64>) {
        if let Some(band) = PriceBand::from_limits(upper, lower) {
            self.shared.bands.remember(code, self.shared.clock.now().kst_date(), band);
        }
    }

    pub async fn status(&self, account: Option<&str>) -> Result<api::OrdersStatus, TradingError> {
        let mut status = self.by_ref(account).await?.status().await;
        status.accounts = self.listing().await;
        Ok(status)
    }

    pub async fn readiness(&self, account_ref: &str) -> super::orders::AccountReadiness {
        match self.by_ref(Some(account_ref)).await {
            Ok(service) if self.ring.unusable(&service.key).is_some() => super::orders::AccountReadiness { available: false, confirm_won: super::orders::DEFAULT_CONFIRM_WON },
            Ok(service) => service.readiness(account_ref).await,
            Err(_) => super::orders::AccountReadiness { available: false, confirm_won: super::orders::DEFAULT_CONFIRM_WON },
        }
    }

    pub async fn set_enabled(&self, input: api::OrdersSwitchInput) -> Result<api::OrdersStatus, TradingError> {
        let _one_at_a_time = self.enabling.lock().await;
        let service = self.by_key(input.key_id.as_deref()).await?;
        let target_key = service.key.clone();
        let mut status = service
            .set_enabled_unless_taken(input, |account_ref| async move {
                for line in self.lines().await {
                    if line.service.key != target_key
                        && line
                            .service
                            .record()
                            .await
                            .ok()
                            .flatten()
                            .is_some_and(|record| record.enabled && record.account_ref.as_deref() == Some(account_ref.as_str()))
                    {
                        return Some(line.alias);
                    }
                }
                None
            })
            .await?;
        status.accounts = self.listing().await;
        Ok(status)
    }

    pub async fn check_account(&self, key_id: Option<&str>) -> Result<api::OrdersAccountCheck, TradingError> {
        self.by_key(key_id).await?.check_account().await
    }

    pub async fn margin_policy(&self, account: Option<&str>) -> Result<api::OrdersMargin, TradingError> {
        Ok(self.by_ref(account).await?.margin_policy().await)
    }

    pub async fn set_margin_policy(&self, input: api::OrdersMarginInput) -> Result<api::OrdersMargin, TradingError> {
        self.by_ref(input.account.as_deref()).await?.set_margin_policy(api::OrdersMargin { policy: input.policy }).await
    }

    pub async fn confirmed_account_number(&self, account: Option<&str>) -> Result<api::TradingAccountNumber, TradingError> {
        self.by_ref(account).await?.confirmed_account_number().await
    }

    pub async fn balance(&self, account: Option<&str>) -> Result<api::TradingBalance, TradingError> {
        self.by_ref(account).await?.balance().await
    }

    pub async fn open_orders(&self, account: Option<&str>) -> Result<api::TradingOpenOrders, TradingError> {
        self.by_ref(account).await?.open_orders().await
    }

    pub async fn orderable(&self, account: Option<&str>, code: StockCode, side: OrderSide, price: u64) -> Result<api::TradingOrderable, TradingError> {
        self.by_ref(account).await?.orderable(code, side, price).await
    }

    pub async fn executions(&self, account: Option<&str>) -> Result<api::TradingExecutions, TradingError> {
        self.by_ref(account).await?.executions().await
    }

    pub async fn executions_on(&self, account: Option<&str>, day: domain::KstDate) -> Result<api::TradingExecutions, TradingError> {
        self.by_ref(account).await?.executions_on(day).await
    }

    pub async fn executions_history(&self, account: Option<&str>, from: Option<domain::KstDate>, to: Option<domain::KstDate>) -> Result<api::TradingExecutionHistory, TradingError> {
        self.by_ref(account).await?.executions_history(from, to).await
    }

    pub async fn stored_executions(&self, account: Option<&str>, from: Option<domain::KstDate>, to: Option<domain::KstDate>) -> Result<super::history::StoredExecutions, TradingError> {
        self.by_ref(account).await?.stored_executions(from, to).await
    }

    pub async fn place(&self, input: api::OrderPlaceInput) -> Result<api::OrderCommand, TradingError> {
        self.by_ref(input.account.as_deref()).await?.place(input).await
    }

    pub async fn place_with_detail(&self, input: api::OrderPlaceInput) -> Result<super::orders::PlacedOrder, TradingError> {
        self.by_ref(input.account.as_deref()).await?.place_with_detail(input).await
    }

    pub async fn modify(&self, input: api::OrderModifyInput) -> Result<api::OrderCommand, TradingError> {
        self.by_ref(input.account.as_deref()).await?.modify(input).await
    }

    pub async fn cancel(&self, input: api::OrderCancelInput) -> Result<api::OrderCommand, TradingError> {
        self.by_ref(input.account.as_deref()).await?.cancel(input).await
    }

    pub async fn cancel_batch(&self, input: api::OrderCancelBatchInput) -> Result<api::OrderCommands, TradingError> {
        self.by_ref(input.account.as_deref()).await?.cancel_batch(input).await
    }

    pub async fn reconcile(&self, account: Option<&str>) -> Result<api::OrderReconciliation, TradingError> {
        self.by_ref(account).await?.reconcile().await
    }

    pub async fn commands(&self, account: Option<&str>) -> Result<api::OrderCommands, TradingError> {
        self.by_ref(account).await?.commands().await
    }

    pub async fn command(&self, command_id: &str) -> Result<api::OrderCommand, TradingError> {
        self.market().await.command(command_id).await
    }

    pub async fn command_with_detail(&self, command_id: &str) -> Result<super::orders::PlacedOrder, TradingError> {
        self.market().await.command_with_detail(command_id).await
    }
}

async fn follow_ring(accounts: std::sync::Weak<Accounts>, mut changes: watch::Receiver<u64>) {
    while changes.changed().await.is_ok() {
        let Some(accounts) = accounts.upgrade() else { return };
        accounts.sync().await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use domain::KstDate;

    use super::*;
    use crate::api::{KiwoomEnvironment, MarginPolicy};
    use crate::clock::kst;
    use crate::config::Secret;
    use crate::db::AppDb;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::keys::Lane;
    use crate::kiwoom::link::Link;
    use crate::kiwoom::private_file::PrivateFile;
    use crate::kiwoom::rest::testing::{FakeTransport, ok};
    use crate::kiwoom::stream::KiwoomStream;
    use crate::trading::switch::{ORDER_SWITCH_FILE_NAME, SwitchRecord};

    #[tokio::test]
    async fn stale_serial_lookup_keeps_readded_enabled_service_and_switch_record() {
        let dir = tempfile::tempdir().unwrap();
        let clock = Clock::fake(kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0));
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |_| ok(serde_json::json!({"return_code": 0}), None)));
        let rest = KiwoomRest::with_send_spacing(Arc::new(fake), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone(), Duration::ZERO);
        let symbols = Arc::new(SymbolDirectory::default());
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let (stream, _desired) = KiwoomStream::detached();
        let feed = stream.account_feed();
        let screener_store = crate::screener::store::Store::open(&dir.path().join("screener.duckdb")).unwrap();
        let source: Arc<dyn crate::market_source::MarketSource> = rest.clone().into();
        let bars = Arc::new(crate::bars::BarService::new(source, symbols.clone(), clock.clone()));
        let route = Arc::new(crate::market_source::route::FeatureRoute::new(rest.clone(), clock.clone()));
        let screener = Arc::new(crate::screener::Screener::new(screener_store, crate::market_source::KiwoomHandle::routed(route), bars, symbols.clone(), clock.clone()));
        let link = Link::new(rest.clone(), symbols.clone(), screener, clock.clone(), false);
        let ring = Arc::new(KeyRing::unconfigured(Lane::market(rest.clone(), link, feed.clone())));
        let path = dir.path().join("state").join(ORDER_SWITCH_FILE_NAME);
        let store = SwitchStore::file(PrivateFile::new(path), KiwoomEnvironment::Real);
        let accounts = Accounts::new(ring.clone(), rest, feed, clock, store, db, symbols);

        let key = KeyId::numbered(1);
        let enabled = SwitchRecord {
            enabled: true,
            salt: "salt1234".into(),
            account_ref: Some("ref1234".into()),
            account_tail: Some("78".into()),
            legacy_product_tail: None,
            confirm_won: None,
            cap_won: None,
            margin_policy: MarginPolicy::default(),
        };
        accounts.store.save_async(&key, &enabled).await.unwrap();
        let current = accounts.service_for(&key, 2, || Lanes::Keyed { ring: ring.clone(), key: key.clone() }).await;
        assert_eq!(accounts.store.load_async(&key).await.unwrap().map(|r| r.enabled), Some(true));

        let returned = accounts.service_for(&key, 1, || Lanes::Keyed { ring: ring.clone(), key: key.clone() }).await;
        assert!(Arc::ptr_eq(&current, &returned));
        assert_eq!(accounts.store.load_async(&key).await.unwrap().map(|r| r.enabled), Some(true));
        assert_eq!(accounts.services.lock().unwrap().get(key.as_str()).map(|(serial, _)| *serial), Some(2));
    }
}
