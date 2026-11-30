use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use domain::SymbolKind;
use sqlx::Row;
use tokio::sync::{RwLock, broadcast};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn next_uid(prefix: &str) -> String {
    let seq = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{seq}")
}

use super::tick::tick_size;
use crate::api::{
    AutoOrderEvent, AutoOrderList, AutoOrderMasterState, AutoOrderRule, AutoOrderState,
    AutoOrderType, AutoOrderUpsertInput,
};
use crate::clock::Clock;
use crate::db::AppDb;

const BROADCAST_CAP: usize = 128;
const MAX_EVENTS: i64 = 100;
const NOT_LOADED: &str = "자동감시 규칙을 아직 불러오지 못했습니다";

#[derive(Debug, Clone)]
pub enum AutoOrderBroadcast {
    Updated(AutoOrderRule),
    Triggered { rule: AutoOrderRule, event: AutoOrderEvent },
    Removed(String),
    MasterChanged(bool),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TickAction {
    None,
    TrailUpdated { new_sl: u64, hwm: u64 },
    ViHeld,
    TriggerTp1 { price: u64, quantity: u64, moved_breakeven: bool, command_id: String },
    TriggerTp2 { price: u64, quantity: u64, command_id: String },
    TriggerStopLoss { price: u64, quantity: u64, command_id: String },
}

struct EngineMemory {
    loaded: bool,
    master_enabled: bool,
    rules: HashMap<String, AutoOrderRule>,
    vi_symbols: HashSet<String>,
}

pub struct AutoOrderEngine {
    db: AppDb,
    clock: Clock,
    mem: RwLock<EngineMemory>,
    tx: broadcast::Sender<AutoOrderBroadcast>,
}

pub fn snap_to_tick(price: u64, kind: SymbolKind) -> u64 {
    let clamped = price.max(1);
    let step = tick_size(clamped, kind);
    ((clamped + step / 2) / step) * step
}

pub fn execution_price(trigger_price: u64, order_type: AutoOrderType, tick_offset: i32, kind: SymbolKind) -> u64 {
    match order_type {
        AutoOrderType::Market => 0,
        AutoOrderType::Limit => snap_to_tick(trigger_price, kind),
        AutoOrderType::LimitOffset => {
            let step = tick_size(trigger_price.max(1), kind) as i64;
            let shifted = (trigger_price as i64).saturating_sub(step * i64::from(tick_offset.max(0)));
            snap_to_tick(shifted.max(1) as u64, kind)
        }
    }
}

pub fn evaluate_tick(rule: &mut AutoOrderRule, price: u64, vi_active: bool, kind: SymbolKind) -> TickAction {
    if matches!(rule.state, AutoOrderState::Paused | AutoOrderState::Completed | AutoOrderState::Stopped) {
        return TickAction::None;
    }
    if rule.remaining_quantity == 0 {
        rule.state = AutoOrderState::Completed;
        return TickAction::None;
    }

    let mut trail_changed = false;
    if rule.trailing_enabled && price > rule.high_water_mark {
        rule.high_water_mark = price;
        let candidate = snap_to_tick(((price as f64) * (1.0 - rule.trailing_pct / 100.0)).round() as u64, kind);
        if candidate > rule.stop_loss_price {
            rule.stop_loss_price = candidate;
            trail_changed = true;
        }
    }

    let hit_sl = price <= rule.stop_loss_price;
    let hit_tp1 = !rule.tp1_done && rule.take_profit_1_price.is_some_and(|tp1| price >= tp1);
    let hit_tp2 = price >= rule.take_profit_2_price;

    if hit_sl || hit_tp1 || hit_tp2 {
        if vi_active {
            if rule.state != AutoOrderState::ViHeld {
                rule.state = AutoOrderState::ViHeld;
                return TickAction::ViHeld;
            }
            return TickAction::None;
        }
    } else if rule.state == AutoOrderState::ViHeld {
        rule.state = if rule.tp1_done { AutoOrderState::Tp1Filled } else { AutoOrderState::Watching };
    }

    if hit_sl {
        let qty = rule.remaining_quantity;
        let command_id = next_uid(&format!("auto-sl-{}", rule.id));
        rule.remaining_quantity = 0;
        rule.state = AutoOrderState::Stopped;
        rule.command_id = Some(command_id.clone());
        return TickAction::TriggerStopLoss { price, quantity: qty, command_id };
    }

    if hit_tp2 {
        let qty = rule.remaining_quantity;
        let command_id = next_uid(&format!("auto-tp2-{}", rule.id));
        rule.remaining_quantity = 0;
        rule.tp1_done = true;
        rule.state = AutoOrderState::Completed;
        rule.command_id = Some(command_id.clone());
        return TickAction::TriggerTp2 { price, quantity: qty, command_id };
    }

    if hit_tp1 {
        let ratio = rule.tp1_ratio.clamp(1, 99);
        let qty = ((rule.remaining_quantity * u64::from(ratio)) / 100).max(1).min(rule.remaining_quantity);
        let command_id = next_uid(&format!("auto-tp1-{}", rule.id));
        rule.tp1_done = true;
        rule.remaining_quantity = rule.remaining_quantity.saturating_sub(qty);
        let mut moved_breakeven = false;
        if rule.breakeven_on_tp1 && rule.stop_loss_price < rule.entry_price {
            rule.stop_loss_price = snap_to_tick(rule.entry_price, kind);
            moved_breakeven = true;
        }
        rule.state = if rule.remaining_quantity == 0 { AutoOrderState::Completed } else { AutoOrderState::Tp1Filled };
        rule.command_id = Some(command_id.clone());
        return TickAction::TriggerTp1 { price, quantity: qty, moved_breakeven, command_id };
    }

    if trail_changed {
        return TickAction::TrailUpdated { new_sl: rule.stop_loss_price, hwm: rule.high_water_mark };
    }
    TickAction::None
}

impl AutoOrderEngine {
    pub fn new(db: AppDb, clock: Clock) -> Arc<Self> {
        let (tx, _) = broadcast::channel(BROADCAST_CAP);
        Arc::new(Self {
            db,
            clock,
            mem: RwLock::new(EngineMemory {
                loaded: false,
                master_enabled: true,
                rules: HashMap::new(),
                vi_symbols: HashSet::new(),
            }),
            tx,
        })
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AutoOrderBroadcast> {
        self.tx.subscribe()
    }

    pub async fn load_from_db(&self) -> Result<(), String> {
        let mut mem = self.mem.write().await;
        if mem.loaded {
            return Ok(());
        }
        let master_row = sqlx::query("SELECT master_enabled FROM auto_order_settings WHERE id = 1")
            .fetch_optional(self.db.read())
            .await
            .map_err(|e| e.to_string())?;
        let master_enabled = master_row.map(|r| r.get::<i64, _>("master_enabled") != 0).unwrap_or(true);
        let rows = sqlx::query(
            "SELECT id, symbol, name, account_ref, entry_price, quantity, remaining_quantity,
                    stop_loss_price, take_profit_1_price, take_profit_2_price, tp1_ratio, tp1_done,
                    breakeven_on_tp1, trailing_enabled, trailing_pct, high_water_mark, order_type,
                    tick_offset, state, command_id, updated_at
             FROM auto_order_rules",
        )
        .fetch_all(self.db.read())
        .await
        .map_err(|e| e.to_string())?;

        mem.master_enabled = master_enabled;
        mem.rules = rows.iter().map(row_to_rule).map(|rule| (rule.id.clone(), rule)).collect();
        mem.loaded = true;
        Ok(())
    }

    pub async fn list(&self) -> Result<AutoOrderList, String> {
        let mem = self.mem.read().await;
        if !mem.loaded {
            return Err(NOT_LOADED.to_string());
        }
        let mut rules: Vec<AutoOrderRule> = mem.rules.values().cloned().collect();
        rules.sort_by_key(|b| std::cmp::Reverse(b.updated_at));
        let master_enabled = mem.master_enabled;
        drop(mem);

        let event_rows = sqlx::query(
            "SELECT id, rule_id, symbol, kind, message, price, quantity, created_at
             FROM auto_order_events ORDER BY created_at DESC, id DESC LIMIT ?",
        )
        .bind(MAX_EVENTS)
        .fetch_all(self.db.read())
        .await
        .map_err(|e| e.to_string())?;

        let events = event_rows
            .into_iter()
            .map(|r| AutoOrderEvent {
                id: r.get::<i64, _>("id"),
                rule_id: r.get("rule_id"),
                symbol: r.get("symbol"),
                kind: r.get("kind"),
                message: r.get("message"),
                price: r.get::<i64, _>("price") as u64,
                quantity: r.get::<i64, _>("quantity") as u64,
                created_at: r.get("created_at"),
            })
            .collect();

        Ok(AutoOrderList { master_enabled, rules, events })
    }

    pub async fn create(&self, input: AutoOrderUpsertInput, kind: SymbolKind) -> Result<AutoOrderRule, String> {
        let account_ref = input.account_ref.clone().filter(|account| !account.trim().is_empty()).ok_or_else(|| "자동감시할 계좌가 없습니다".to_string())?;
        let settings = GuardSettings::checked(&input)?;
        let prices = GuardPrices::snapped(&input, kind, true)?;
        let now = self.clock.now().unix();
        let mut mem = self.mem.write().await;
        if !mem.loaded {
            return Err(NOT_LOADED.to_string());
        }
        let rule = AutoOrderRule {
            id: new_rule_id(),
            symbol: input.symbol,
            name: input.name,
            account_ref,
            entry_price: prices.entry,
            quantity: input.quantity,
            remaining_quantity: input.quantity,
            stop_loss_price: prices.stop_loss,
            take_profit_1_price: prices.take_profit_1,
            take_profit_2_price: prices.take_profit_2,
            tp1_ratio: settings.tp1_ratio,
            tp1_done: false,
            breakeven_on_tp1: settings.breakeven_on_tp1,
            trailing_enabled: settings.trailing_enabled,
            trailing_pct: settings.trailing_pct,
            high_water_mark: prices.entry,
            order_type: settings.order_type,
            tick_offset: settings.tick_offset,
            state: if input.paused.unwrap_or(false) { AutoOrderState::Paused } else { AutoOrderState::Watching },
            command_id: None,
            updated_at: now,
        };
        self.persist_rule(&rule).await?;
        mem.rules.insert(rule.id.clone(), rule.clone());
        drop(mem);
        let _ = self.tx.send(AutoOrderBroadcast::Updated(rule.clone()));
        Ok(rule)
    }

    pub async fn update(&self, id: &str, input: AutoOrderUpsertInput, kind: SymbolKind) -> Result<AutoOrderRule, String> {
        let settings = GuardSettings::checked(&input)?;
        let now = self.clock.now().unix();
        let mut mem = self.mem.write().await;
        if !mem.loaded {
            return Err(NOT_LOADED.to_string());
        }
        let existing = mem.rules.get(id).ok_or_else(|| "규칙을 찾을 수 없습니다".to_string())?;
        if matches!(existing.state, AutoOrderState::Completed | AutoOrderState::Stopped) {
            return Err("이미 종료된 자동감시 규칙은 수정할 수 없습니다".to_string());
        }
        let account_changed = input.account_ref.as_deref().is_some_and(|account| account != existing.account_ref);
        if input.symbol != existing.symbol || account_changed || input.quantity != existing.quantity || input.entry_price != existing.entry_price {
            return Err("종목·계좌·수량·평단은 바꿀 수 없습니다".to_string());
        }
        let prices = GuardPrices::snapped(&input, kind, !existing.tp1_done)?;
        let state = match (input.paused, existing.state) {
            (Some(true), _) => AutoOrderState::Paused,
            (Some(false), AutoOrderState::Paused) if existing.tp1_done => AutoOrderState::Tp1Filled,
            (Some(false), AutoOrderState::Paused) => AutoOrderState::Watching,
            (_, kept) => kept,
        };
        let next = AutoOrderRule {
            name: input.name,
            stop_loss_price: prices.stop_loss,
            take_profit_1_price: if existing.tp1_done { existing.take_profit_1_price } else { prices.take_profit_1 },
            take_profit_2_price: prices.take_profit_2,
            tp1_ratio: settings.tp1_ratio,
            breakeven_on_tp1: settings.breakeven_on_tp1,
            trailing_enabled: settings.trailing_enabled,
            trailing_pct: settings.trailing_pct,
            order_type: settings.order_type,
            tick_offset: settings.tick_offset,
            state,
            updated_at: now,
            ..existing.clone()
        };
        self.persist_rule(&next).await?;
        mem.rules.insert(next.id.clone(), next.clone());
        drop(mem);
        let _ = self.tx.send(AutoOrderBroadcast::Updated(next.clone()));
        Ok(next)
    }

    pub async fn delete(&self, id: &str) -> Result<(), String> {
        let mut mem = self.mem.write().await;
        if !mem.loaded {
            return Err(NOT_LOADED.to_string());
        }
        let mut tx = self.db.begin_write().await.map_err(|e| e.to_string())?;
        sqlx::query("DELETE FROM auto_order_rules WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;
        mem.rules.remove(id);
        drop(mem);
        let _ = self.tx.send(AutoOrderBroadcast::Removed(id.to_string()));
        Ok(())
    }

    pub async fn set_master(&self, enabled: bool) -> Result<AutoOrderMasterState, String> {
        let mut mem = self.mem.write().await;
        if !mem.loaded {
            return Err(NOT_LOADED.to_string());
        }
        let mut tx = self.db.begin_write().await.map_err(|e| e.to_string())?;
        sqlx::query("UPDATE auto_order_settings SET master_enabled = ? WHERE id = 1")
            .bind(if enabled { 1_i64 } else { 0_i64 })
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;
        mem.master_enabled = enabled;
        drop(mem);
        let _ = self.tx.send(AutoOrderBroadcast::MasterChanged(enabled));
        Ok(AutoOrderMasterState { enabled })
    }

    pub async fn set_vi_state(&self, symbol: &str, active: bool) {
        let mut mem = self.mem.write().await;
        if active {
            mem.vi_symbols.insert(symbol.to_string());
        } else {
            mem.vi_symbols.remove(symbol);
        }
    }

    pub async fn reconcile_holdings(&self, holdings: &HashMap<String, u64>) -> Result<usize, String> {
        let now = self.clock.now().unix();
        let mut mem = self.mem.write().await;
        if !mem.loaded {
            return Err(NOT_LOADED.to_string());
        }
        let mut updated = Vec::new();
        for rule in mem.rules.values().filter(|rule| !matches!(rule.state, AutoOrderState::Completed | AutoOrderState::Stopped)) {
            let held = holdings.get(&rule.symbol).copied().unwrap_or(0);
            let next = match held {
                0 => AutoOrderRule { remaining_quantity: 0, state: AutoOrderState::Completed, updated_at: now, ..rule.clone() },
                held if held < rule.remaining_quantity => AutoOrderRule { remaining_quantity: held, updated_at: now, ..rule.clone() },
                _ => continue,
            };
            updated.push(next);
        }
        for rule in &updated {
            self.persist_rule(rule).await?;
            mem.rules.insert(rule.id.clone(), rule.clone());
        }
        drop(mem);
        for rule in &updated {
            let _ = self.tx.send(AutoOrderBroadcast::Updated(rule.clone()));
        }
        Ok(updated.len())
    }

    pub async fn on_tick(&self, symbol: &str, price: u64, kind: SymbolKind) -> Vec<TickAction> {
        let now = self.clock.now().unix();
        let mut actions = Vec::new();
        let mut changed: Vec<(AutoOrderRule, Option<PendingEvent>)> = Vec::new();

        let mut mem = self.mem.write().await;
        if !mem.loaded || !mem.master_enabled {
            return actions;
        }
        let vi_active = mem.vi_symbols.contains(symbol);
        let watched: Vec<AutoOrderRule> = mem.rules.values().filter(|r| r.symbol == symbol).cloned().collect();
        for current in watched {
            let mut next = current.clone();
            let action = evaluate_tick(&mut next, price, vi_active, kind);
            if next == current {
                continue;
            }
            next.updated_at = now;
            if let Err(error) = self.persist_rule(&next).await {
                tracing::warn!(error, rule = %next.id, "자동감시 규칙 상태를 저장하지 못해 이번 틱의 동작을 버립니다");
                continue;
            }
            mem.rules.insert(next.id.clone(), next.clone());
            let event = pending_event(&action, &next, price);
            if action != TickAction::None {
                actions.push(action);
            }
            changed.push((next, event));
        }
        drop(mem);

        for (rule, event_opt) in changed {
            if let Some(ev) = event_opt
                && let Ok(event) = self.insert_event(&rule.id, &rule.symbol, ev, now).await
            {
                let _ = self.tx.send(AutoOrderBroadcast::Triggered { rule, event });
                continue;
            }
            let _ = self.tx.send(AutoOrderBroadcast::Updated(rule));
        }

        actions
    }
    async fn persist_rule(&self, rule: &AutoOrderRule) -> Result<(), String> {
        let mut tx = self.db.begin_write().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "INSERT INTO auto_order_rules (
                id, symbol, name, account_ref, entry_price, quantity, remaining_quantity,
                stop_loss_price, take_profit_1_price, take_profit_2_price, tp1_ratio, tp1_done,
                breakeven_on_tp1, trailing_enabled, trailing_pct, high_water_mark, order_type,
                tick_offset, state, command_id, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
                symbol=excluded.symbol, name=excluded.name, account_ref=excluded.account_ref,
                entry_price=excluded.entry_price, quantity=excluded.quantity,
                remaining_quantity=excluded.remaining_quantity, stop_loss_price=excluded.stop_loss_price,
                take_profit_1_price=excluded.take_profit_1_price, take_profit_2_price=excluded.take_profit_2_price,
                tp1_ratio=excluded.tp1_ratio, tp1_done=excluded.tp1_done,
                breakeven_on_tp1=excluded.breakeven_on_tp1, trailing_enabled=excluded.trailing_enabled,
                trailing_pct=excluded.trailing_pct, high_water_mark=excluded.high_water_mark,
                order_type=excluded.order_type, tick_offset=excluded.tick_offset,
                state=excluded.state, command_id=excluded.command_id, updated_at=excluded.updated_at",
        )
        .bind(&rule.id)
        .bind(&rule.symbol)
        .bind(&rule.name)
        .bind(&rule.account_ref)
        .bind(rule.entry_price as i64)
        .bind(rule.quantity as i64)
        .bind(rule.remaining_quantity as i64)
        .bind(rule.stop_loss_price as i64)
        .bind(rule.take_profit_1_price.map(|v| v as i64))
        .bind(rule.take_profit_2_price as i64)
        .bind(i64::from(rule.tp1_ratio))
        .bind(if rule.tp1_done { 1_i64 } else { 0_i64 })
        .bind(if rule.breakeven_on_tp1 { 1_i64 } else { 0_i64 })
        .bind(if rule.trailing_enabled { 1_i64 } else { 0_i64 })
        .bind(rule.trailing_pct)
        .bind(rule.high_water_mark as i64)
        .bind(order_type_str(rule.order_type))
        .bind(i64::from(rule.tick_offset))
        .bind(state_str(rule.state))
        .bind(&rule.command_id)
        .bind(rule.updated_at)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn insert_event(&self, rule_id: &str, symbol: &str, ev: PendingEvent, created_at: i64) -> Result<AutoOrderEvent, String> {
        let mut tx = self.db.begin_write().await.map_err(|e| e.to_string())?;
        let res = sqlx::query(
            "INSERT INTO auto_order_events (rule_id, symbol, kind, message, price, quantity, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(rule_id)
        .bind(symbol)
        .bind(ev.kind)
        .bind(&ev.message)
        .bind(ev.price as i64)
        .bind(ev.quantity as i64)
        .bind(created_at)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;

        Ok(AutoOrderEvent {
            id: res.last_insert_rowid(),
            rule_id: rule_id.to_string(),
            symbol: symbol.to_string(),
            kind: ev.kind.to_string(),
            message: ev.message,
            price: ev.price,
            quantity: ev.quantity,
            created_at,
        })
    }
}

struct PendingEvent {
    kind: &'static str,
    message: String,
    price: u64,
    quantity: u64,
}

fn pending_event(action: &TickAction, rule: &AutoOrderRule, price: u64) -> Option<PendingEvent> {
    match action {
        TickAction::TrailUpdated { new_sl, hwm } => Some(PendingEvent {
            kind: "TRAIL",
            message: format!("신고점 {hwm}원 갱신 → 트레일링 손절가 {new_sl}원 상향"),
            price: *new_sl,
            quantity: rule.remaining_quantity,
        }),
        TickAction::ViHeld => Some(PendingEvent {
            kind: "VI_HOLD",
            message: format!("VI 발동 중 현재가 {price}원 도달 → 주문 보류"),
            price,
            quantity: rule.remaining_quantity,
        }),
        TickAction::TriggerTp1 { price: p, quantity: q, moved_breakeven, .. } => Some(PendingEvent {
            kind: "TP1_FILLED",
            message: format!("1차 분할 익절 {q}주 ({p}원) 발동{}", if *moved_breakeven { " · 손절가 본절 이동" } else { "" }),
            price: *p,
            quantity: *q,
        }),
        TickAction::TriggerTp2 { price: p, quantity: q, .. } => Some(PendingEvent {
            kind: "TP2_COMPLETED",
            message: format!("최종 익절 {q}주 ({p}원) 발동 · 손절 OCO 자동 해제"),
            price: *p,
            quantity: *q,
        }),
        TickAction::TriggerStopLoss { price: p, quantity: q, .. } => Some(PendingEvent {
            kind: "STOP_LOSS",
            message: format!("자동 손절 {q}주 ({p}원) 발동 · 익절 OCO 취소"),
            price: *p,
            quantity: *q,
        }),
        TickAction::None => None,
    }
}

fn new_rule_id() -> String {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("운영체제 난수를 읽을 수 있어야 한다");
    let mut id = String::with_capacity(19);
    id.push_str("ag-");
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(&mut id, "{byte:02x}");
    }
    id
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct GuardPrices {
    entry: u64,
    stop_loss: u64,
    take_profit_1: Option<u64>,
    take_profit_2: u64,
}

impl GuardPrices {
    fn snapped(input: &AutoOrderUpsertInput, kind: SymbolKind, tp1_active: bool) -> Result<GuardPrices, String> {
        if input.symbol.trim().is_empty() {
            return Err("종목코드가 비어 있습니다".to_string());
        }
        if input.quantity == 0 {
            return Err("수량은 1주 이상이어야 합니다".to_string());
        }
        if input.entry_price == 0 || input.stop_loss_price == 0 || input.take_profit_2_price == 0 || input.take_profit_1_price == Some(0) {
            return Err("평단·손절가·익절가는 0보다 커야 합니다".to_string());
        }
        let prices = GuardPrices {
            entry: snap_to_tick(input.entry_price, kind),
            stop_loss: snap_to_tick(input.stop_loss_price, kind),
            take_profit_1: input.take_profit_1_price.map(|price| snap_to_tick(price, kind)),
            take_profit_2: snap_to_tick(input.take_profit_2_price, kind),
        };
        if prices.stop_loss >= prices.take_profit_2 {
            return Err("호가 단위로 맞춘 손절가가 최종 익절가보다 낮아야 합니다".to_string());
        }
        if tp1_active
            && let Some(tp1) = prices.take_profit_1
            && !(prices.stop_loss < tp1 && tp1 < prices.take_profit_2)
        {
            return Err("호가 단위로 맞춘 1차 익절가는 손절가와 최종 익절가 사이여야 합니다".to_string());
        }
        Ok(prices)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct GuardSettings {
    tp1_ratio: u8,
    breakeven_on_tp1: bool,
    trailing_enabled: bool,
    trailing_pct: f64,
    order_type: AutoOrderType,
    tick_offset: i32,
}

impl GuardSettings {
    fn checked(input: &AutoOrderUpsertInput) -> Result<GuardSettings, String> {
        let tp1_ratio = input.tp1_ratio.unwrap_or(50);
        if !(1..=99).contains(&tp1_ratio) {
            return Err("1차 익절 비율은 1~99%여야 합니다".to_string());
        }
        let trailing_pct = input.trailing_pct.unwrap_or(2.0);
        if !(0.3..=30.0).contains(&trailing_pct) {
            return Err("트레일링 폭은 0.3~30%여야 합니다".to_string());
        }
        let tick_offset = input.tick_offset.unwrap_or(2);
        if !(0..=10).contains(&tick_offset) {
            return Err("호가 오프셋은 0~10틱이어야 합니다".to_string());
        }
        Ok(GuardSettings {
            tp1_ratio,
            breakeven_on_tp1: input.breakeven_on_tp1.unwrap_or(true),
            trailing_enabled: input.trailing_enabled.unwrap_or(false),
            trailing_pct,
            order_type: input.order_type.unwrap_or(AutoOrderType::Market),
            tick_offset,
        })
    }
}

fn order_type_str(t: AutoOrderType) -> &'static str {
    match t {
        AutoOrderType::Market => "market",
        AutoOrderType::Limit => "limit",
        AutoOrderType::LimitOffset => "limit_offset",
    }
}

fn parse_order_type(s: &str) -> AutoOrderType {
    match s {
        "limit" => AutoOrderType::Limit,
        "limit_offset" => AutoOrderType::LimitOffset,
        _ => AutoOrderType::Market,
    }
}

fn state_str(s: AutoOrderState) -> &'static str {
    match s {
        AutoOrderState::Watching => "watching",
        AutoOrderState::Tp1Filled => "tp1_filled",
        AutoOrderState::ViHeld => "vi_held",
        AutoOrderState::Paused => "paused",
        AutoOrderState::Completed => "completed",
        AutoOrderState::Stopped => "stopped",
    }
}

fn parse_state(s: &str) -> AutoOrderState {
    match s {
        "tp1_filled" => AutoOrderState::Tp1Filled,
        "vi_held" => AutoOrderState::ViHeld,
        "paused" => AutoOrderState::Paused,
        "completed" => AutoOrderState::Completed,
        "stopped" => AutoOrderState::Stopped,
        _ => AutoOrderState::Watching,
    }
}

fn row_to_rule(r: &sqlx::sqlite::SqliteRow) -> AutoOrderRule {
    AutoOrderRule {
        id: r.get("id"),
        symbol: r.get("symbol"),
        name: r.get("name"),
        account_ref: r.get("account_ref"),
        entry_price: r.get::<i64, _>("entry_price") as u64,
        quantity: r.get::<i64, _>("quantity") as u64,
        remaining_quantity: r.get::<i64, _>("remaining_quantity") as u64,
        stop_loss_price: r.get::<i64, _>("stop_loss_price") as u64,
        take_profit_1_price: r.get::<Option<i64>, _>("take_profit_1_price").map(|v| v as u64),
        take_profit_2_price: r.get::<i64, _>("take_profit_2_price") as u64,
        tp1_ratio: r.get::<i64, _>("tp1_ratio") as u8,
        tp1_done: r.get::<i64, _>("tp1_done") != 0,
        breakeven_on_tp1: r.get::<i64, _>("breakeven_on_tp1") != 0,
        trailing_enabled: r.get::<i64, _>("trailing_enabled") != 0,
        trailing_pct: r.get("trailing_pct"),
        high_water_mark: r.get::<i64, _>("high_water_mark") as u64,
        order_type: parse_order_type(r.get("order_type")),
        tick_offset: r.get::<i64, _>("tick_offset") as i32,
        state: parse_state(r.get("state")),
        command_id: r.get("command_id"),
        updated_at: r.get("updated_at"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_rule() -> AutoOrderRule {
        AutoOrderRule {
            id: "r1".to_string(),
            symbol: "005930".to_string(),
            name: "삼성전자".to_string(),
            account_ref: "acc1".to_string(),
            entry_price: 60_000,
            quantity: 200,
            remaining_quantity: 200,
            stop_loss_price: 58_800,
            take_profit_1_price: Some(62_400),
            take_profit_2_price: 64_800,
            tp1_ratio: 50,
            tp1_done: false,
            breakeven_on_tp1: true,
            trailing_enabled: true,
            trailing_pct: 2.0,
            high_water_mark: 60_000,
            order_type: AutoOrderType::LimitOffset,
            tick_offset: 2,
            state: AutoOrderState::Watching,
            command_id: None,
            updated_at: 0,
        }
    }

    #[test]
    fn tp1_splits_quantity_and_moves_sl_to_breakeven() {
        let mut r = sample_rule();
        r.trailing_enabled = false;
        let action = evaluate_tick(&mut r, 62_400, false, SymbolKind::Common);
        assert!(matches!(action, TickAction::TriggerTp1 { quantity: 100, moved_breakeven: true, .. }));
        assert_eq!(r.remaining_quantity, 100);
        assert_eq!(r.stop_loss_price, 60_000);
        assert_eq!(r.state, AutoOrderState::Tp1Filled);
    }

    #[test]
    fn stop_loss_triggers_once_and_blocks_oco_duplicate() {
        let mut r = sample_rule();
        let first = evaluate_tick(&mut r, 58_800, false, SymbolKind::Common);
        assert!(matches!(first, TickAction::TriggerStopLoss { quantity: 200, .. }));
        assert_eq!(r.state, AutoOrderState::Stopped);
        assert_eq!(r.remaining_quantity, 0);
        let second = evaluate_tick(&mut r, 65_000, false, SymbolKind::Common);
        assert_eq!(second, TickAction::None);
    }

    #[test]
    fn vi_holds_execution_and_reevaluates_on_release() {
        let mut r = sample_rule();
        let held = evaluate_tick(&mut r, 58_500, true, SymbolKind::Common);
        assert_eq!(held, TickAction::ViHeld);
        assert_eq!(r.state, AutoOrderState::ViHeld);
        assert_eq!(r.remaining_quantity, 200);
        let released = evaluate_tick(&mut r, 58_500, false, SymbolKind::Common);
        assert!(matches!(released, TickAction::TriggerStopLoss { quantity: 200, .. }));
    }

    #[test]
    fn trailing_stop_ratchets_up_with_krx_tick_snap() {
        let mut r = sample_rule();
        let a1 = evaluate_tick(&mut r, 61_500, false, SymbolKind::Common);
        assert_eq!(a1, TickAction::TrailUpdated { new_sl: 60_300, hwm: 61_500 });
        let a2 = evaluate_tick(&mut r, 60_300, false, SymbolKind::Common);
        assert!(matches!(a2, TickAction::TriggerStopLoss { price: 60_300, quantity: 200, .. }));
    }

    #[test]
    fn limit_offset_snaps_to_krx_ticks() {
        assert_eq!(execution_price(60_000, AutoOrderType::LimitOffset, 2, SymbolKind::Common), 59_800);
        assert_eq!(execution_price(60_000, AutoOrderType::Market, 2, SymbolKind::Common), 0);
    }
    async fn loaded_engine() -> (Arc<AutoOrderEngine>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let clock = Clock::fake(crate::clock::kst(domain::KstDate::new(2026, 12, 1).unwrap(), 10, 0, 0));
        let engine = AutoOrderEngine::new(db, clock);
        engine.load_from_db().await.unwrap();
        (engine, dir)
    }

    fn sample_input() -> AutoOrderUpsertInput {
        AutoOrderUpsertInput {
            symbol: "005930".to_string(),
            name: "삼성전자".to_string(),
            account_ref: Some("acc1".to_string()),
            entry_price: 60_000,
            quantity: 200,
            stop_loss_price: 58_800,
            take_profit_1_price: Some(62_400),
            take_profit_2_price: 64_800,
            tp1_ratio: Some(50),
            breakeven_on_tp1: Some(true),
            trailing_enabled: Some(false),
            trailing_pct: Some(2.0),
            order_type: Some(AutoOrderType::Market),
            tick_offset: Some(2),
            paused: Some(false),
        }
    }

    #[tokio::test]
    async fn writes_wait_until_the_saved_rules_are_loaded() {
        let dir = tempfile::tempdir().unwrap();
        let db = AppDb::open(&dir.path().join("vally.db")).await.unwrap();
        let clock = Clock::fake(crate::clock::kst(domain::KstDate::new(2026, 12, 1).unwrap(), 10, 0, 0));
        let engine = AutoOrderEngine::new(db, clock);
        assert_eq!(engine.create(sample_input(), SymbolKind::Common).await.unwrap_err(), NOT_LOADED);
        assert_eq!(engine.list().await.unwrap_err(), NOT_LOADED);
        assert_eq!(engine.delete("ag-x").await.unwrap_err(), NOT_LOADED);
        assert_eq!(engine.set_master(false).await.unwrap_err(), NOT_LOADED);
        assert!(engine.on_tick("005930", 50_000, SymbolKind::Common).await.is_empty());
        engine.load_from_db().await.unwrap();
        let created = engine.create(sample_input(), SymbolKind::Common).await.unwrap();
        engine.load_from_db().await.unwrap();
        assert_eq!(engine.list().await.unwrap().rules, vec![created]);
    }

    #[tokio::test]
    async fn created_rule_ids_are_random_and_saved() {
        let (engine, _dir) = loaded_engine().await;
        let first = engine.create(sample_input(), SymbolKind::Common).await.unwrap();
        let mut other = sample_input();
        other.symbol = "000660".to_string();
        let second = engine.create(other, SymbolKind::Common).await.unwrap();
        assert!(first.id.starts_with("ag-") && first.id.len() == 19, "{}", first.id);
        assert_ne!(first.id, second.id);
    }

    #[tokio::test]
    async fn update_keeps_partial_fill_and_progress_state() {
        let (engine, _dir) = loaded_engine().await;
        let created = engine.create(sample_input(), SymbolKind::Common).await.unwrap();
        let actions = engine.on_tick("005930", 62_400, SymbolKind::Common).await;
        assert!(matches!(actions.as_slice(), [TickAction::TriggerTp1 { quantity: 100, .. }]));
        let mut edit = sample_input();
        edit.take_profit_2_price = 66_000;
        let edited = engine.update(&created.id, edit, SymbolKind::Common).await.unwrap();
        assert_eq!((edited.remaining_quantity, edited.state, edited.tp1_done), (100, AutoOrderState::Tp1Filled, true));
        assert_eq!(edited.stop_loss_price, 58_800);
        assert_eq!(edited.take_profit_2_price, 66_000);
        assert_eq!(edited.high_water_mark, 60_000);
        assert_eq!(edited.command_id, engine.list().await.unwrap().rules[0].command_id);
    }

    #[tokio::test]
    async fn update_keeps_vi_hold_and_resumes_pause_into_progress_state() {
        let (engine, _dir) = loaded_engine().await;
        let created = engine.create(sample_input(), SymbolKind::Common).await.unwrap();
        engine.set_vi_state("005930", true).await;
        assert_eq!(engine.on_tick("005930", 58_500, SymbolKind::Common).await, vec![TickAction::ViHeld]);
        let edited = engine.update(&created.id, sample_input(), SymbolKind::Common).await.unwrap();
        assert_eq!(edited.state, AutoOrderState::ViHeld);

        let mut pause = sample_input();
        pause.paused = Some(true);
        assert_eq!(engine.update(&created.id, pause, SymbolKind::Common).await.unwrap().state, AutoOrderState::Paused);
        assert_eq!(engine.update(&created.id, sample_input(), SymbolKind::Common).await.unwrap().state, AutoOrderState::Watching);
    }

    #[tokio::test]
    async fn update_after_a_stop_loss_cannot_revive_the_rule() {
        let (engine, _dir) = loaded_engine().await;
        let created = engine.create(sample_input(), SymbolKind::Common).await.unwrap();
        assert!(matches!(engine.on_tick("005930", 58_000, SymbolKind::Common).await.as_slice(), [TickAction::TriggerStopLoss { .. }]));
        assert!(engine.update(&created.id, sample_input(), SymbolKind::Common).await.is_err());
        assert!(engine.on_tick("005930", 57_000, SymbolKind::Common).await.is_empty());
        let reopened = AutoOrderEngine::new(engine.db.clone(), engine.clock.clone());
        reopened.load_from_db().await.unwrap();
        let saved = &reopened.list().await.unwrap().rules[0];
        assert_eq!((saved.state, saved.remaining_quantity), (AutoOrderState::Stopped, 0));
    }

    #[tokio::test]
    async fn update_refuses_changing_what_the_holding_fixes() {
        let (engine, _dir) = loaded_engine().await;
        let created = engine.create(sample_input(), SymbolKind::Common).await.unwrap();
        let mut more = sample_input();
        more.quantity = 300;
        assert!(engine.update(&created.id, more, SymbolKind::Common).await.is_err());
        let mut moved = sample_input();
        moved.account_ref = Some("acc2".to_string());
        assert!(engine.update(&created.id, moved, SymbolKind::Common).await.is_err());
        let mut entry = sample_input();
        entry.entry_price = 61_000;
        assert!(engine.update(&created.id, entry, SymbolKind::Common).await.is_err());
    }

    #[tokio::test]
    async fn create_needs_an_account() {
        let (engine, _dir) = loaded_engine().await;
        let mut input = sample_input();
        input.account_ref = None;
        assert!(engine.create(input, SymbolKind::Common).await.is_err());
        let mut blank = sample_input();
        blank.account_ref = Some(" ".to_string());
        assert!(engine.create(blank, SymbolKind::Common).await.is_err());
    }

    #[test]
    fn prices_are_checked_after_snapping_to_ticks() {
        let mut input = sample_input();
        input.entry_price = 99_000;
        input.stop_loss_price = 99_960;
        input.take_profit_1_price = None;
        input.take_profit_2_price = 100_040;
        assert!(GuardPrices::snapped(&input, SymbolKind::Common, true).is_err());
        input.take_profit_2_price = 100_060;
        assert_eq!(GuardPrices::snapped(&input, SymbolKind::Common, true).unwrap().take_profit_2, 100_100);
    }

    #[test]
    fn take_profit_1_must_sit_between_stop_loss_and_final_take_profit() {
        let mut input = sample_input();
        input.take_profit_1_price = Some(65_000);
        assert!(GuardPrices::snapped(&input, SymbolKind::Common, true).is_err());
        assert!(GuardPrices::snapped(&input, SymbolKind::Common, false).is_ok());
        input.take_profit_1_price = Some(58_000);
        assert!(GuardPrices::snapped(&input, SymbolKind::Common, true).is_err());
        input.take_profit_1_price = Some(0);
        assert!(GuardPrices::snapped(&input, SymbolKind::Common, false).is_err());
        let mut no_entry = sample_input();
        no_entry.entry_price = 0;
        assert!(GuardPrices::snapped(&no_entry, SymbolKind::Common, true).is_err());
    }

    #[test]
    fn etf_prices_snap_to_etf_ticks() {
        let mut input = sample_input();
        input.entry_price = 10_005;
        input.stop_loss_price = 9_805;
        input.take_profit_1_price = Some(10_205);
        input.take_profit_2_price = 10_405;
        let etf = GuardPrices::snapped(&input, SymbolKind::Etf, true).unwrap();
        assert_eq!(etf, GuardPrices { entry: 10_005, stop_loss: 9_805, take_profit_1: Some(10_205), take_profit_2: 10_405 });
        let common = GuardPrices::snapped(&input, SymbolKind::Common, true).unwrap();
        assert_eq!(common.entry, 10_010);
    }

    #[test]
    fn settings_out_of_range_are_refused_not_clamped() {
        let mut ratio = sample_input();
        ratio.tp1_ratio = Some(100);
        assert!(GuardSettings::checked(&ratio).is_err());
        let mut trail = sample_input();
        trail.trailing_pct = Some(f64::NAN);
        assert!(GuardSettings::checked(&trail).is_err());
        let mut offset = sample_input();
        offset.tick_offset = Some(11);
        assert!(GuardSettings::checked(&offset).is_err());
    }
}

