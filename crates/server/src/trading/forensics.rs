use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use domain::{KstDate, KstTime, MicroEvent, StockCode, Symbol, SymbolKind};
use journal_core::forensics::{self as core, FillRef, FillSide, ProgramRowLike, SymbolSeriesRef, TickLike, TickSide};
pub(super) use journal_core::forensics::parse_fill_time;
use sqlx::Row;

use crate::api::{self, DiagnosisTag, ExecutionForensic, ExecutionForensics, OrderSide, SymbolCode, TradingExecution, UnixSeconds};
use crate::clock::kst;
use crate::collected::Collected;
use crate::collected::kind::{CollectedProgramRow, CollectedTradeTick};
use crate::collected_store::read_stamp;
use crate::db::AppDb;
use crate::market_source::stream::TradeSide;
use crate::micro_events::MicroEventService;
use crate::shared_data::CollectorPaths;
use crate::symbols::SymbolDirectory;
use crate::trading::tick;

const FORENSICS_CACHE_CAPACITY: usize = 32;
const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;

impl TickLike for CollectedTradeTick {
    fn recv_ms(&self) -> i64 {
        self.recv_ms
    }

    fn secs(&self) -> u32 {
        self.hhmmss.secs()
    }

    fn price_won(&self) -> u64 {
        self.price_won
    }

    fn value_won(&self) -> u64 {
        self.value_won()
    }

    fn tick_side(&self) -> Option<TickSide> {
        match self.side() {
            Some(TradeSide::Buy) => Some(TickSide::Buy),
            Some(TradeSide::Sell) => Some(TickSide::Sell),
            None => None,
        }
    }
}

impl ProgramRowLike for CollectedProgramRow {
    fn recv_ms(&self) -> i64 {
        self.recv_ms
    }

    fn secs(&self) -> u32 {
        self.hhmmss.secs()
    }

    fn net_buy_amount_million_won(&self) -> i64 {
        self.net_buy_amount_million_won
    }

    fn net_buy_amount_change_million_won(&self) -> i64 {
        self.net_buy_amount_change_million_won
    }
}

fn api_side(side: FillSide) -> OrderSide {
    match side {
        FillSide::Buy => OrderSide::Buy,
        FillSide::Sell => OrderSide::Sell,
    }
}

fn core_side(side: OrderSide) -> FillSide {
    match side {
        OrderSide::Buy => FillSide::Buy,
        OrderSide::Sell => FillSide::Sell,
    }
}

fn api_diagnosis(tag: core::DiagnosisTag) -> DiagnosisTag {
    match tag {
        core::DiagnosisTag::IcebergSupport => DiagnosisTag::IcebergSupport,
        core::DiagnosisTag::WhaleDivergence => DiagnosisTag::WhaleDivergence,
        core::DiagnosisTag::SpoofChaseTrap => DiagnosisTag::SpoofChaseTrap,
        core::DiagnosisTag::EarlyStopBeforeProgram => DiagnosisTag::EarlyStopBeforeProgram,
        core::DiagnosisTag::Neutral => DiagnosisTag::Neutral,
    }
}

fn into_api_forensic(item: core::ExecutionForensic) -> ExecutionForensic {
    ExecutionForensic {
        order_no: item.order_no,
        code: SymbolCode(item.code),
        name: item.name,
        side: api_side(item.side),
        time: item.time,
        fill_at: UnixSeconds(item.fill_at),
        price: item.price,
        quantity: item.quantity,
        collected: item.collected,
        diagnosis: api_diagnosis(item.diagnosis),
        mfe_pct: item.mfe_pct,
        mae_pct: item.mae_pct,
        slippage_ticks: item.slippage_ticks,
        pre_entry_cancel_rate_pct: item.pre_entry_cancel_rate_pct,
        program_delta_million_won: item.program_delta_million_won,
        whale_net_delta_million_won: item.whale_net_delta_million_won,
        summary: item.summary,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CacheKey {
    account: String,
    date: String,
    fingerprint: u64,
    store_stamp: String,
}

struct ForensicsLru {
    capacity: usize,
    order: VecDeque<CacheKey>,
    entries: HashMap<CacheKey, ExecutionForensics>,
}

impl ForensicsLru {
    fn with_capacity(capacity: usize) -> Self {
        Self {
            capacity,
            order: VecDeque::with_capacity(capacity),
            entries: HashMap::with_capacity(capacity),
        }
    }

    fn get(&mut self, key: &CacheKey) -> Option<ExecutionForensics> {
        let value = self.entries.get(key)?.clone();
        if let Some(pos) = self.order.iter().position(|candidate| candidate == key) {
            self.order.remove(pos);
        }
        self.order.push_back(key.clone());
        Some(value)
    }

    fn insert(&mut self, key: CacheKey, value: ExecutionForensics) {
        if let Some(pos) = self.order.iter().position(|candidate| candidate == &key) {
            self.order.remove(pos);
        } else if self.order.len() >= self.capacity
            && let Some(oldest) = self.order.pop_front()
        {
            self.entries.remove(&oldest);
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, value);
    }
}

pub struct ForensicsCache {
    lru: Mutex<ForensicsLru>,
}

impl ForensicsCache {
    pub fn new() -> Arc<Self> {
        Self::with_capacity(FORENSICS_CACHE_CAPACITY)
    }

    pub fn with_capacity(capacity: usize) -> Arc<Self> {
        Arc::new(Self {
            lru: Mutex::new(ForensicsLru::with_capacity(capacity)),
        })
    }

    fn get(&self, key: &CacheKey) -> Option<ExecutionForensics> {
        self.lru.lock().expect("forensics cache").get(key)
    }

    fn insert(&self, key: CacheKey, value: ExecutionForensics) {
        self.lru.lock().expect("forensics cache").insert(key, value);
    }
}

struct SymbolCollectedData {
    ticks: Vec<CollectedTradeTick>,
    program: Vec<CollectedProgramRow>,
    micro_events: Vec<MicroEvent>,
}

pub struct ForensicsInputs<'a> {
    pub collected: &'a Arc<Collected>,
    pub micro_events: &'a Arc<MicroEventService>,
    pub db: &'a AppDb,
    pub symbols: &'a SymbolDirectory,
    pub cache: &'a ForensicsCache,
    pub paths: CollectorPaths,
    pub date: KstDate,
    pub date_str: &'a str,
    pub account_query: Option<&'a str>,
    pub executions: &'a api::TradingExecutions,
    pub now: KstTime,
}

pub async fn compute_forensics(inputs: ForensicsInputs<'_>) -> Result<ExecutionForensics, String> {
    let account = inputs.account_query.map(str::to_owned).or_else(|| Some(inputs.executions.account_ref.clone()));
    if inputs.executions.day.0 != inputs.date {
        return Ok(ExecutionForensics {
            date: inputs.date_str.to_owned(),
            account,
            items: Vec::new(),
        });
    }
    let intended_prices = load_intended_prices(inputs.db, &inputs.executions.account_ref, inputs.date)
        .await
        .map_err(|e| format!("주문 명령 이력을 읽지 못했습니다: {e}"))?;
    let unique_stocks = deduplicate_stocks(&inputs.executions.executions);
    let stamp_paths = inputs.paths.clone();
    let stamp_date = inputs.date_str.to_owned();
    let finalized_stamp = tokio::task::spawn_blocking(move || finalized_store_stamp(&stamp_paths, &stamp_date))
        .await
        .map_err(|e| format!("수집 저장소 상태 확인 작업이 멈췄습니다: {e}"))??;
    let cache_key = finalized_stamp.map(|store_stamp| CacheKey {
        account: inputs.executions.account_ref.clone(),
        date: inputs.date_str.to_owned(),
        fingerprint: execution_fingerprint(&inputs.executions.executions, &intended_prices),
        store_stamp,
    });
    if let Some(ref key) = cache_key
        && let Some(cached) = inputs.cache.get(key)
    {
        return Ok(cached);
    }

    let loads = unique_stocks.into_iter().map(|stock| {
        let collected = Arc::clone(inputs.collected);
        let micro_events = Arc::clone(inputs.micro_events);
        let paths = inputs.paths.clone();
        let date = inputs.date;
        let date_str = inputs.date_str.to_owned();
        let now = inputs.now;
        async move {
            let (ticks_slice, program_slice, (_, micro)) = tokio::try_join!(
                collected.ticks_day(paths.clone(), stock, date, &date_str, None, now),
                collected.program_day(paths.clone(), stock, date, &date_str, None, now),
                micro_events.day_events(&collected, paths, stock, date, now),
            )?;
            Ok::<_, String>((
                stock,
                SymbolCollectedData {
                    ticks: ticks_slice.snapshots,
                    program: program_slice.snapshots,
                    micro_events: micro,
                },
            ))
        }
    });
    let per_symbol: HashMap<StockCode, SymbolCollectedData> = futures::future::try_join_all(loads).await?.into_iter().collect();

    let directory = inputs.symbols.updates().borrow().clone();
    let items = inputs.executions.executions
        .iter()
        .map(|fill| {
            let stock = StockCode::parse(&fill.code).ok();
            let kind = stock
                .and_then(|s| directory.as_ref().and_then(|dir| dir.get(Symbol::Stock(s))).map(|info| info.kind))
                .unwrap_or(SymbolKind::Common);
            let data = stock.and_then(|s| per_symbol.get(&s));
            let intended_price = intended_prices.get(&(fill.order_no.clone(), fill.code.clone())).copied();
            analyze_execution(fill, inputs.date, kind, intended_price, data)
        })
        .collect();

    let result = ExecutionForensics {
        date: inputs.date_str.to_owned(),
        account,
        items,
    };
    if let Some(key) = cache_key {
        inputs.cache.insert(key, result.clone());
    }
    Ok(result)
}

async fn load_intended_prices(db: &AppDb, account_ref: &str, date: KstDate) -> Result<HashMap<(String, String), u64>, sqlx::Error> {
    let day_start = kst(date, 0, 0, 0).unix();
    let day_end = day_start + 86_400;
    let rows = sqlx::query(
        "SELECT order_no, code, price FROM order_commands \
         WHERE account_ref = ? AND order_no IS NOT NULL AND price IS NOT NULL \
           AND created_at >= ? AND created_at < ? \
         ORDER BY updated_at DESC, rowid DESC",
    )
    .bind(account_ref)
    .bind(day_start)
    .bind(day_end)
    .fetch_all(db.read())
    .await?;
    let mut prices = HashMap::new();
    for row in rows {
        let order_no: String = row.try_get("order_no")?;
        let code: String = row.try_get("code")?;
        let price: i64 = row.try_get("price")?;
        if price > 0 {
            prices.entry((order_no, code)).or_insert(price as u64);
        }
    }
    Ok(prices)
}

fn deduplicate_stocks(executions: &[TradingExecution]) -> Vec<StockCode> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for fill in executions {
        if let Ok(stock) = StockCode::parse(&fill.code)
            && seen.insert(stock)
        {
            out.push(stock);
        }
    }
    out
}

fn finalized_store_stamp(paths: &CollectorPaths, date_str: &str) -> Result<Option<String>, String> {
    let Some(hoga_dir) = paths.hoga_dir().map(PathBuf::from) else {
        return Ok(None);
    };
    Ok(read_stamp(&hoga_dir, date_str)?.map(|stamp| format!("store:{}", stamp.token())))
}

fn execution_fingerprint(executions: &[TradingExecution], intended_prices: &HashMap<(String, String), u64>) -> u64 {
    let mut hash = FNV_OFFSET_BASIS;
    hash = fnv1a_bytes(hash, &(executions.len() as u64).to_le_bytes());
    for fill in executions {
        hash = fnv1a_bytes(hash, fill.order_no.as_bytes());
        hash = fnv1a_bytes(hash, b"|");
        hash = fnv1a_bytes(hash, fill.code.as_bytes());
        hash = fnv1a_bytes(hash, b"|");
        hash = fnv1a_bytes(hash, &[match fill.side { OrderSide::Buy => 1, OrderSide::Sell => 2 }]);
        hash = fnv1a_bytes(hash, fill.time.as_bytes());
        hash = fnv1a_bytes(hash, &fill.price.to_le_bytes());
        hash = fnv1a_bytes(hash, &fill.quantity.to_le_bytes());
        let intended = intended_prices.get(&(fill.order_no.clone(), fill.code.clone())).copied().unwrap_or(0);
        hash = fnv1a_bytes(hash, &intended.to_le_bytes());
    }
    hash
}

fn fnv1a_bytes(mut hash: u64, bytes: &[u8]) -> u64 {
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

fn analyze_execution(
    fill: &TradingExecution,
    date: KstDate,
    kind: SymbolKind,
    intended_price: Option<u64>,
    data: Option<&SymbolCollectedData>,
) -> ExecutionForensic {
    let fill_ref = FillRef {
        order_no: &fill.order_no,
        code: &fill.code,
        name: &fill.name,
        side: core_side(fill.side),
        time: &fill.time,
        price: fill.price,
        quantity: fill.quantity,
    };
    let series = data.map(|d| SymbolSeriesRef {
        ticks: &d.ticks,
        program: &d.program,
        micro_events: &d.micro_events,
    });
    into_api_forensic(core::analyze_execution_with_slippage(
        &fill_ref,
        date,
        kind,
        intended_price,
        series.as_ref(),
        |side, intended, price, sym_kind| tick::slippage_ticks(api_side(side), intended, price, sym_kind),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use domain::{MicroEventKind, MicroSide, TimeOfDay};
    use journal_core::forensics::{UNCOLLECTED_SUMMARY, compute_whale_net_delta, program_post_delta, program_window_delta};

    fn hms(h: u32, m: u32, s: u32) -> TimeOfDay {
        TimeOfDay::hms(h, m, s).unwrap()
    }

    fn at_ms(date: KstDate, h: u32, m: u32, s: u32) -> i64 {
        kst(date, h, m, s).unix() * 1000
    }

    fn tick_row(date: KstDate, h: u32, m: u32, s: u32, price_won: u64, signed_qty: i64) -> CollectedTradeTick {
        let side = if signed_qty > 0 {
            Some(TradeSide::Buy)
        } else if signed_qty < 0 {
            Some(TradeSide::Sell)
        } else {
            None
        };
        CollectedTradeTick {
            recv_ms: at_ms(date, h, m, s),
            hhmmss: hms(h, m, s),
            price_won,
            signed_qty,
            side,
            instant_value_thousand_won: None,
            exchange: None,
        }
    }

    fn program_row(date: KstDate, h: u32, m: u32, s: u32, net_million: i64, change_million: i64) -> CollectedProgramRow {
        CollectedProgramRow {
            recv_ms: at_ms(date, h, m, s),
            hhmmss: hms(h, m, s),
            price_won: Some(70_000),
            sell_qty: 0,
            sell_amount_million_won: 0,
            buy_qty: 0,
            buy_amount_million_won: 0,
            net_buy_qty: 0,
            net_buy_qty_change: 0,
            net_buy_amount_million_won: net_million,
            net_buy_amount_change_million_won: change_million,
        }
    }

    fn make_fill(order_no: &str, side: OrderSide, price: u64, time: &str) -> TradingExecution {
        TradingExecution {
            order_no: order_no.to_owned(),
            code: "005930".to_owned(),
            name: "삼성전자".to_owned(),
            side,
            quantity: 10,
            price,
            time: time.to_owned(),
            venue: api::Venue::Krx,
        }
    }

    #[test]
    fn diagnoses_spoof_chase_trap_with_slippage_and_mae() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let data = SymbolCollectedData {
            ticks: vec![
                tick_row(date, 9, 30, 10, 70_000, 100),
                tick_row(date, 9, 30, 15, 70_200, 50),
                tick_row(date, 9, 31, 0, 69_600, -100),
                tick_row(date, 9, 34, 0, 69_700, -50),
            ],
            program: vec![
                program_row(date, 9, 30, 0, 20, 10),
                program_row(date, 9, 32, 0, -40, -60),
            ],
            micro_events: vec![MicroEvent {
                recv_ms: at_ms(date, 9, 30, 12),
                kind: MicroEventKind::SpoofCancel,
                side: MicroSide::Ask,
                price_won: 70_200,
                cancelled_or_absorbed_qty: 4_500,
                displayed_qty: 5_000,
                executed_qty: 500,
                ratio_bps: 9_000,
            }],
        };
        let fill = make_fill("0001", OrderSide::Buy, 70_200, "093015");
        let result = analyze_execution(&fill, date, SymbolKind::Common, Some(70_000), Some(&data));
        assert!(result.collected);
        assert_eq!(result.diagnosis, DiagnosisTag::SpoofChaseTrap);
        assert_eq!(result.slippage_ticks, Some(2));
        assert_eq!(result.pre_entry_cancel_rate_pct, Some(90.0));
        assert_eq!(result.program_delta_million_won, Some(-60.0));
        assert_eq!(result.mfe_pct, Some(0.0));
        assert_eq!(result.mae_pct, Some(-0.85));
        assert!(result.summary.contains("90.0%"));
    }

    #[test]
    fn diagnoses_iceberg_support_and_whale_divergence() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let iceberg_data = SymbolCollectedData {
            ticks: vec![
                tick_row(date, 9, 30, 15, 70_000, 100),
                tick_row(date, 9, 32, 0, 70_700, 100),
            ],
            program: vec![],
            micro_events: vec![MicroEvent {
                recv_ms: at_ms(date, 9, 30, 10),
                kind: MicroEventKind::IcebergAbsorb,
                side: MicroSide::Bid,
                price_won: 70_000,
                cancelled_or_absorbed_qty: 2_000,
                displayed_qty: 1_000,
                executed_qty: 2_000,
                ratio_bps: 20_000,
            }],
        };
        let fill = make_fill("0002", OrderSide::Buy, 70_000, "093015");
        let iceberg = analyze_execution(&fill, date, SymbolKind::Common, None, Some(&iceberg_data));
        assert_eq!(iceberg.diagnosis, DiagnosisTag::IcebergSupport);
        assert_eq!(iceberg.mfe_pct, Some(1.0));
        assert_eq!(iceberg.mae_pct, Some(0.0));
        assert_eq!(iceberg.slippage_ticks, Some(0));

        let whale_data = SymbolCollectedData {
            ticks: vec![
                tick_row(date, 9, 29, 30, 70_000, 2_000),
                tick_row(date, 9, 30, 15, 70_000, 50),
                tick_row(date, 9, 33, 0, 70_500, 100),
            ],
            program: vec![],
            micro_events: vec![],
        };
        let whale = analyze_execution(&fill, date, SymbolKind::Common, None, Some(&whale_data));
        assert_eq!(whale.diagnosis, DiagnosisTag::WhaleDivergence);
        assert_eq!(whale.whale_net_delta_million_won, Some(140.0));
        assert_eq!(whale.mfe_pct, Some(0.71));
    }

    #[test]
    fn diagnoses_early_stop_before_program_for_sell() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let data = SymbolCollectedData {
            ticks: vec![
                tick_row(date, 10, 0, 0, 70_000, -50),
                tick_row(date, 10, 2, 0, 70_600, 100),
                tick_row(date, 10, 4, 0, 70_500, 80),
            ],
            program: vec![
                program_row(date, 9, 59, 55, 50, 10),
                program_row(date, 10, 3, 0, 220, 170),
            ],
            micro_events: vec![],
        };
        let fill = make_fill("0003", OrderSide::Sell, 70_000, "100000");
        let res = analyze_execution(&fill, date, SymbolKind::Common, Some(70_100), Some(&data));
        assert_eq!(res.diagnosis, DiagnosisTag::EarlyStopBeforeProgram);
        assert_eq!(res.mae_pct, Some(-0.86));
        assert_eq!(res.mfe_pct, Some(0.0));
        assert_eq!(res.slippage_ticks, Some(1));
        assert_eq!(res.program_delta_million_won, Some(180.0));
    }

    #[test]
    fn uncollected_fallback_returns_neutral_and_null_metrics() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let fill = make_fill("0004", OrderSide::Buy, 70_000, "093015");
        let res = analyze_execution(&fill, date, SymbolKind::Common, None, None);
        assert!(!res.collected);
        assert_eq!(res.diagnosis, DiagnosisTag::Neutral);
        assert!(res.mfe_pct.is_none());
        assert!(res.mae_pct.is_none());
        assert!(res.slippage_ticks.is_none());
        assert_eq!(res.summary, UNCOLLECTED_SUMMARY);
    }

    #[test]
    fn cache_evicts_least_recently_used_entry() {
        let cache = ForensicsCache::with_capacity(2);
        let key = |date: &str| CacheKey {
            account: "acc".to_owned(),
            date: date.to_owned(),
            fingerprint: 1,
            store_stamp: "none".to_owned(),
        };
        let value = |date: &str| ExecutionForensics {
            date: date.to_owned(),
            account: Some("acc".to_owned()),
            items: vec![],
        };
        cache.insert(key("20261123"), value("20261123"));
        cache.insert(key("20261124"), value("20261124"));
        assert!(cache.get(&key("20261123")).is_some());
        cache.insert(key("20261125"), value("20261125"));
        assert!(cache.get(&key("20261123")).is_some());
        assert!(cache.get(&key("20261124")).is_none());
        assert!(cache.get(&key("20261125")).is_some());
    }

    #[test]
    fn program_window_delta_includes_first_row_inflow_without_prior_row() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let rows = vec![
            program_row(date, 10, 0, 5, 150, 150),
            program_row(date, 10, 2, 0, 200, 50),
        ];
        let delta = program_window_delta(&rows, hms(9, 59, 50).secs(), hms(10, 5, 0).secs());
        assert_eq!(delta, Some(200.0));
    }

    #[test]
    fn program_post_delta_zero_sum_flow_stays_zero_and_neutral() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let data = SymbolCollectedData {
            ticks: vec![
                tick_row(date, 10, 0, 0, 70_000, -50),
                tick_row(date, 10, 2, 0, 70_600, 100),
            ],
            program: vec![
                program_row(date, 10, 1, 0, -150, -150),
                program_row(date, 10, 3, 0, 0, 150),
            ],
            micro_events: vec![],
        };
        let fill = make_fill("0005", OrderSide::Sell, 70_000, "100000");
        assert_eq!(program_post_delta(&data.program, hms(10, 0, 0).secs(), hms(10, 5, 0).secs()), Some(0.0));
        let res = analyze_execution(&fill, date, SymbolKind::Common, Some(70_000), Some(&data));
        assert_eq!(res.diagnosis, DiagnosisTag::Neutral);
        assert_eq!(res.program_delta_million_won, Some(0.0));
    }

    #[test]
    fn out_of_order_hhmmss_ticks_and_program_rows_are_not_truncated() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let data = SymbolCollectedData {
            ticks: vec![
                CollectedTradeTick {
                    recv_ms: at_ms(date, 9, 30, 15),
                    hhmmss: hms(9, 30, 15),
                    price_won: 70_000,
                    signed_qty: 50,
                    side: None,
                    instant_value_thousand_won: None,
                    exchange: None,
                },
                CollectedTradeTick {
                    recv_ms: at_ms(date, 9, 30, 16),
                    hhmmss: hms(9, 36, 0),
                    price_won: 70_100,
                    signed_qty: 10,
                    side: None,
                    instant_value_thousand_won: None,
                    exchange: None,
                },
                CollectedTradeTick {
                    recv_ms: at_ms(date, 9, 30, 17),
                    hhmmss: hms(9, 32, 0),
                    price_won: 69_000,
                    signed_qty: -100,
                    side: None,
                    instant_value_thousand_won: None,
                    exchange: None,
                },
                CollectedTradeTick {
                    recv_ms: at_ms(date, 9, 30, 18),
                    hhmmss: hms(9, 29, 30),
                    price_won: 70_000,
                    signed_qty: 2_000,
                    side: Some(TradeSide::Buy),
                    instant_value_thousand_won: None,
                    exchange: None,
                },
                CollectedTradeTick {
                    recv_ms: at_ms(date, 9, 30, 19),
                    hhmmss: hms(9, 33, 0),
                    price_won: 70_700,
                    signed_qty: 100,
                    side: None,
                    instant_value_thousand_won: None,
                    exchange: None,
                },
            ],
            program: vec![
                CollectedProgramRow {
                    recv_ms: at_ms(date, 9, 30, 16),
                    hhmmss: hms(9, 36, 0),
                    price_won: Some(70_000),
                    sell_qty: 0,
                    sell_amount_million_won: 0,
                    buy_qty: 0,
                    buy_amount_million_won: 0,
                    net_buy_qty: 0,
                    net_buy_qty_change: 0,
                    net_buy_amount_million_won: 300,
                    net_buy_amount_change_million_won: 100,
                },
                CollectedProgramRow {
                    recv_ms: at_ms(date, 9, 30, 17),
                    hhmmss: hms(9, 32, 0),
                    price_won: Some(70_000),
                    sell_qty: 0,
                    sell_amount_million_won: 0,
                    buy_qty: 0,
                    buy_amount_million_won: 0,
                    net_buy_qty: 0,
                    net_buy_qty_change: 0,
                    net_buy_amount_million_won: 200,
                    net_buy_amount_change_million_won: 150,
                },
                CollectedProgramRow {
                    recv_ms: at_ms(date, 9, 30, 18),
                    hhmmss: hms(9, 29, 50),
                    price_won: Some(70_000),
                    sell_qty: 0,
                    sell_amount_million_won: 0,
                    buy_qty: 0,
                    buy_amount_million_won: 0,
                    net_buy_qty: 0,
                    net_buy_qty_change: 0,
                    net_buy_amount_million_won: 50,
                    net_buy_amount_change_million_won: 50,
                },
            ],
            micro_events: vec![],
        };
        let fill = make_fill("0006", OrderSide::Buy, 70_000, "093015");
        let res = analyze_execution(&fill, date, SymbolKind::Common, None, Some(&data));
        assert_eq!(res.mae_pct, Some(-1.43));
        assert_eq!(res.mfe_pct, Some(1.0));
        assert_eq!(res.whale_net_delta_million_won, Some(140.0));
        assert_eq!(res.program_delta_million_won, Some(150.0));
        assert_eq!(res.diagnosis, DiagnosisTag::WhaleDivergence);
    }

    #[test]
    fn zero_price_fill_or_intended_price_returns_null_slippage_ticks() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let data = SymbolCollectedData {
            ticks: vec![tick_row(date, 9, 30, 15, 70_000, 50)],
            program: vec![],
            micro_events: vec![],
        };
        let zero_fill = make_fill("0007", OrderSide::Buy, 0, "093015");
        let res_zero_fill = analyze_execution(&zero_fill, date, SymbolKind::Common, Some(70_000), Some(&data));
        assert!(res_zero_fill.slippage_ticks.is_none());
        assert!(res_zero_fill.mfe_pct.is_none());
        assert!(res_zero_fill.mae_pct.is_none());

        let normal_fill = make_fill("0008", OrderSide::Buy, 70_200, "093015");
        let res_zero_intended = analyze_execution(&normal_fill, date, SymbolKind::Common, Some(0), Some(&data));
        assert!(res_zero_intended.slippage_ticks.is_none());
    }

    #[test]
    fn unsigned_whale_ticks_are_excluded_from_whale_net_delta_and_diagnosis() {
        let date = KstDate::new(2026, 11, 25).unwrap();
        let unsigned_whale = CollectedTradeTick {
            recv_ms: at_ms(date, 9, 29, 30),
            hhmmss: hms(9, 29, 30),
            price_won: 70_000,
            signed_qty: 2_000,
            side: None,
            instant_value_thousand_won: None,
            exchange: None,
        };
        let mixed = vec![
            unsigned_whale,
            tick_row(date, 9, 29, 40, 70_000, 2_000),
            tick_row(date, 9, 29, 50, 70_000, -1_500),
        ];
        assert_eq!(compute_whale_net_delta(&mixed, hms(9, 29, 15).secs(), hms(9, 30, 15).secs()), 35.0);

        let auction_only = SymbolCollectedData {
            ticks: vec![
                unsigned_whale,
                tick_row(date, 9, 30, 15, 70_000, 50),
                tick_row(date, 9, 33, 0, 70_700, 100),
            ],
            program: vec![],
            micro_events: vec![],
        };
        let fill = make_fill("0009", OrderSide::Buy, 70_000, "093015");
        let res = analyze_execution(&fill, date, SymbolKind::Common, None, Some(&auction_only));
        assert_eq!(res.whale_net_delta_million_won, Some(0.0));
        assert_eq!(res.diagnosis, DiagnosisTag::Neutral);
    }
}
