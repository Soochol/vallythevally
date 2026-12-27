use std::borrow::Cow;
use std::collections::HashMap;

use domain::{KstDate, KstTime, MicroEvent, MicroEventKind, MicroSide, SymbolKind, TimeOfDay};
use serde::{Deserialize, Serialize};

use crate::tick;

pub const PRE_ENTRY_WINDOW_SECS: u32 = 10;
pub const POST_ENTRY_WINDOW_SECS: u32 = 300;
pub const WHALE_LOOKBACK_SECS: u32 = 60;
pub const WHALE_TICK_THRESHOLD_WON: u64 = 100_000_000;
pub const WHALE_DIAGNOSIS_THRESHOLD_MILLION: f64 = 100.0;
pub const PROGRAM_DIAGNOSIS_THRESHOLD_MILLION: f64 = 100.0;
pub const SPOOF_CANCEL_RATE_THRESHOLD_PCT: f64 = 70.0;
pub const FAVORABLE_MFE_THRESHOLD_PCT: f64 = 0.3;
pub const ADVERSE_MAE_THRESHOLD_PCT: f64 = -0.3;
pub const UNCOLLECTED_SUMMARY: &str = "시세 자료가 없어 체결 해부를 표시할 수 없습니다";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FillSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TickSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosisTag {
    IcebergSupport,
    WhaleDivergence,
    SpoofChaseTrap,
    EarlyStopBeforeProgram,
    Neutral,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicsFill {
    pub order_no: String,
    pub code: String,
    pub name: String,
    pub side: FillSide,
    pub quantity: u64,
    pub price: u64,
    pub time: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicsTick {
    pub recv_ms: i64,
    pub secs: u32,
    pub price_won: u64,
    pub value_won: u64,
    pub side: Option<TickSide>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicsBar {
    pub t: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicsProgramRow {
    pub recv_ms: i64,
    pub secs: u32,
    pub net_buy_amount_million_won: i64,
    pub net_buy_amount_change_million_won: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicsMicroEvent {
    pub recv_ms: i64,
    pub kind: ForensicsMicroKind,
    pub side: ForensicsMicroSide,
    pub ratio_bps: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForensicsMicroKind {
    SpoofCancel,
    IcebergAbsorb,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForensicsMicroSide {
    Bid,
    Ask,
}

pub trait TickLike {
    fn recv_ms(&self) -> i64;
    fn secs(&self) -> u32;
    fn price_won(&self) -> u64;
    fn value_won(&self) -> u64;
    fn tick_side(&self) -> Option<TickSide>;
}

pub trait ProgramRowLike {
    fn recv_ms(&self) -> i64;
    fn secs(&self) -> u32;
    fn net_buy_amount_million_won(&self) -> i64;
    fn net_buy_amount_change_million_won(&self) -> i64;
}

pub trait MicroEventLike {
    fn recv_ms(&self) -> i64;
    fn is_spoof_cancel(&self) -> bool;
    fn is_iceberg_absorb(&self) -> bool;
    fn is_bid(&self) -> bool;
    fn ratio_bps(&self) -> u32;
}

impl TickLike for ForensicsTick {
    fn recv_ms(&self) -> i64 {
        self.recv_ms
    }

    fn secs(&self) -> u32 {
        self.secs
    }

    fn price_won(&self) -> u64 {
        self.price_won
    }

    fn value_won(&self) -> u64 {
        self.value_won
    }

    fn tick_side(&self) -> Option<TickSide> {
        self.side
    }
}

impl ProgramRowLike for ForensicsProgramRow {
    fn recv_ms(&self) -> i64 {
        self.recv_ms
    }

    fn secs(&self) -> u32 {
        self.secs
    }

    fn net_buy_amount_million_won(&self) -> i64 {
        self.net_buy_amount_million_won
    }

    fn net_buy_amount_change_million_won(&self) -> i64 {
        self.net_buy_amount_change_million_won
    }
}

impl MicroEventLike for ForensicsMicroEvent {
    fn recv_ms(&self) -> i64 {
        self.recv_ms
    }

    fn is_spoof_cancel(&self) -> bool {
        self.kind == ForensicsMicroKind::SpoofCancel
    }

    fn is_iceberg_absorb(&self) -> bool {
        self.kind == ForensicsMicroKind::IcebergAbsorb
    }

    fn is_bid(&self) -> bool {
        self.side == ForensicsMicroSide::Bid
    }

    fn ratio_bps(&self) -> u32 {
        self.ratio_bps
    }
}

impl MicroEventLike for MicroEvent {
    fn recv_ms(&self) -> i64 {
        self.recv_ms
    }

    fn is_spoof_cancel(&self) -> bool {
        self.kind == MicroEventKind::SpoofCancel
    }

    fn is_iceberg_absorb(&self) -> bool {
        self.kind == MicroEventKind::IcebergAbsorb
    }

    fn is_bid(&self) -> bool {
        self.side == MicroSide::Bid
    }

    fn ratio_bps(&self) -> u32 {
        self.ratio_bps
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionForensic {
    pub order_no: String,
    pub code: String,
    pub name: String,
    pub side: FillSide,
    pub time: String,
    pub fill_at: i64,
    pub price: u64,
    pub quantity: u64,
    pub collected: bool,
    pub diagnosis: DiagnosisTag,
    pub mfe_pct: Option<f64>,
    pub mae_pct: Option<f64>,
    pub slippage_ticks: Option<i64>,
    pub pre_entry_cancel_rate_pct: Option<f64>,
    pub program_delta_million_won: Option<f64>,
    pub whale_net_delta_million_won: Option<f64>,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionForensics {
    pub date: String,
    pub account: Option<String>,
    pub items: Vec<ExecutionForensic>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstrumentKind {
    Common,
    Preferred,
    Etf,
    Etn,
    Reit,
    Infrastructure,
    #[serde(alias = "mutualFund")]
    MutualFund,
    Index,
}

impl From<InstrumentKind> for SymbolKind {
    fn from(value: InstrumentKind) -> Self {
        match value {
            InstrumentKind::Common => SymbolKind::Common,
            InstrumentKind::Preferred => SymbolKind::Preferred,
            InstrumentKind::Etf => SymbolKind::Etf,
            InstrumentKind::Etn => SymbolKind::Etn,
            InstrumentKind::Reit => SymbolKind::Reit,
            InstrumentKind::Infrastructure => SymbolKind::Infrastructure,
            InstrumentKind::MutualFund => SymbolKind::MutualFund,
            InstrumentKind::Index => SymbolKind::Index,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolSeriesInput {
    #[serde(default)]
    pub kind: Option<InstrumentKind>,
    #[serde(default)]
    pub ticks: Vec<ForensicsTick>,
    #[serde(default)]
    pub bars: Vec<ForensicsBar>,
    #[serde(default)]
    pub program: Vec<ForensicsProgramRow>,
    #[serde(default)]
    pub micro_events: Vec<ForensicsMicroEvent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicsDayInput {
    pub date: String,
    #[serde(default)]
    pub account: Option<String>,
    pub fills: Vec<ForensicsFill>,
    #[serde(default)]
    pub intended_prices: HashMap<String, u64>,
    #[serde(default)]
    pub symbols: HashMap<String, SymbolSeriesInput>,
}

pub struct FillRef<'a> {
    pub order_no: &'a str,
    pub code: &'a str,
    pub name: &'a str,
    pub side: FillSide,
    pub time: &'a str,
    pub price: u64,
    pub quantity: u64,
}

pub struct TicksInTimeOrder<'a, T: Clone>(Cow<'a, [T]>);

impl<'a, T: TickLike + Clone> TicksInTimeOrder<'a, T> {
    pub fn new(ticks: impl Into<Cow<'a, [T]>>) -> Self {
        let mut ticks = ticks.into();
        let order = |tick: &T| (tick.secs(), tick.recv_ms());
        if !ticks.is_sorted_by_key(order) {
            ticks.to_mut().sort_by_key(order);
        }
        Self(ticks)
    }

    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn between(&self, start_secs: u32, end_secs: u32) -> &[T] {
        let from_start = &self.0[self.0.partition_point(|tick| tick.secs() < start_secs)..];
        &from_start[..from_start.partition_point(|tick| tick.secs() <= end_secs)]
    }

    fn nearest_reference_price(&self, fill_secs: u32, end_secs: u32) -> Option<u64> {
        let (until_fill, after_fill) = self.0.split_at(self.0.partition_point(|tick| tick.secs() <= fill_secs));
        let last_before = until_fill.iter().rev().map(TickLike::price_won).find(|&price_won| price_won != 0);
        last_before.or_else(|| {
            after_fill
                .iter()
                .take_while(|tick| tick.secs() <= end_secs)
                .map(TickLike::price_won)
                .find(|&price_won| price_won != 0)
        })
    }
}

pub struct SymbolSeriesRef<'a, T: Clone, P, M> {
    pub ticks: &'a TicksInTimeOrder<'a, T>,
    pub program: &'a [P],
    pub micro_events: &'a [M],
}

pub fn parse_fill_time(raw: &str) -> Option<TimeOfDay> {
    let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
    if digits.len() < 6 {
        return None;
    }
    let h: u32 = digits[0..2].parse().ok()?;
    let m: u32 = digits[2..4].parse().ok()?;
    let s: u32 = digits[4..6].parse().ok()?;
    TimeOfDay::hms(h, m, s)
}

pub fn parse_date(raw: &str) -> Option<KstDate> {
    let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
    KstDate::parse_yyyymmdd(&digits)
}

pub fn day_start_unix(date: KstDate) -> i64 {
    KstTime::from_kst_civil(date, TimeOfDay::hms(0, 0, 0).expect("00:00:00")).unix()
}

pub fn bars_to_ticks(date: KstDate, bars: &[ForensicsBar]) -> Vec<ForensicsTick> {
    let day_start = day_start_unix(date);
    let Some(day_end) = day_start.checked_add(86_400) else {
        return Vec::new();
    };
    let mut ticks = Vec::with_capacity(bars.len().saturating_mul(4));
    for bar in bars {
        if bar.t < day_start || bar.t >= day_end {
            continue;
        }
        let Some(base_ms) = bar.t.checked_mul(1000) else {
            continue;
        };
        let base_secs = (bar.t - day_start) as u32;
        let points = [
            (0u32, bar.open),
            (15u32, bar.high),
            (30u32, bar.low),
            (59u32, bar.close),
        ];
        for (offset, raw_price) in points {
            if !raw_price.is_finite() || raw_price <= 0.0 || raw_price > u64::MAX as f64 {
                continue;
            }
            let Some(recv_ms) = base_ms.checked_add(i64::from(offset) * 1000) else {
                continue;
            };
            let price_won = raw_price.round() as u64;
            let secs = base_secs.saturating_add(offset);
            ticks.push(ForensicsTick {
                recv_ms,
                secs,
                price_won,
                value_won: 0,
                side: None,
            });
        }
    }
    ticks
}

pub fn compute_day_forensics(input: &ForensicsDayInput) -> Result<ExecutionForensics, String> {
    let date = parse_date(&input.date).ok_or_else(|| format!("날짜 형식이 올바르지 않습니다: {}", input.date))?;
    let ordered_ticks: HashMap<&str, TicksInTimeOrder<'_, ForensicsTick>> = input
        .symbols
        .iter()
        .map(|(code, series)| {
            let ticks = if series.ticks.is_empty() {
                TicksInTimeOrder::new(bars_to_ticks(date, &series.bars))
            } else {
                TicksInTimeOrder::new(series.ticks.as_slice())
            };
            (code.as_str(), ticks)
        })
        .collect();

    let items = input
        .fills
        .iter()
        .map(|fill| {
            let fill_ref = FillRef {
                order_no: &fill.order_no,
                code: &fill.code,
                name: &fill.name,
                side: fill.side,
                time: &fill.time,
                price: fill.price,
                quantity: fill.quantity,
            };
            let intended_key = format!("{}|{}", fill.order_no, fill.code);
            let intended_price = input
                .intended_prices
                .get(&intended_key)
                .or_else(|| input.intended_prices.get(&fill.order_no))
                .copied();
            match input.symbols.get(&fill.code).zip(ordered_ticks.get(fill.code.as_str())) {
                Some((series, ticks)) => {
                    let kind = series.kind.map(SymbolKind::from).unwrap_or(SymbolKind::Common);
                    let refs = SymbolSeriesRef {
                        ticks,
                        program: &series.program,
                        micro_events: &series.micro_events,
                    };
                    analyze_execution(&fill_ref, date, kind, intended_price, Some(&refs))
                }
                None => analyze_execution::<ForensicsTick, ForensicsProgramRow, ForensicsMicroEvent>(&fill_ref, date, SymbolKind::Common, intended_price, None),
            }
        })
        .collect();

    Ok(ExecutionForensics {
        date: input.date.clone(),
        account: input.account.clone(),
        items,
    })
}

fn uncollected_forensic(fill: &FillRef<'_>, fill_at: i64) -> ExecutionForensic {
    ExecutionForensic {
        order_no: fill.order_no.to_owned(),
        code: fill.code.to_owned(),
        name: fill.name.to_owned(),
        side: fill.side,
        time: fill.time.to_owned(),
        fill_at,
        price: fill.price,
        quantity: fill.quantity,
        collected: false,
        diagnosis: DiagnosisTag::Neutral,
        mfe_pct: None,
        mae_pct: None,
        slippage_ticks: None,
        pre_entry_cancel_rate_pct: None,
        program_delta_million_won: None,
        whale_net_delta_million_won: None,
        summary: UNCOLLECTED_SUMMARY.to_owned(),
    }
}

pub fn analyze_execution<T: TickLike + Clone, P: ProgramRowLike, M: MicroEventLike>(
    fill: &FillRef<'_>,
    date: KstDate,
    kind: SymbolKind,
    intended_price: Option<u64>,
    data: Option<&SymbolSeriesRef<'_, T, P, M>>,
) -> ExecutionForensic {
    let parsed_tod = parse_fill_time(fill.time);
    let day_start = day_start_unix(date);
    let fill_at = match parsed_tod {
        Some(tod) => day_start + i64::from(tod.secs()),
        None => day_start,
    };
    let (Some(tod), Some(collected)) = (parsed_tod, data) else {
        return uncollected_forensic(fill, fill_at);
    };
    if collected.ticks.is_empty() {
        return uncollected_forensic(fill, fill_at);
    }

    let fill_secs = tod.secs();
    let fill_ms = fill_at * 1000;
    let pre_start_ms = fill_ms - i64::from(PRE_ENTRY_WINDOW_SECS) * 1000;
    let pre_end_ms = fill_ms + 999;
    let post_end_secs = fill_secs.saturating_add(POST_ENTRY_WINDOW_SECS);
    let pre_window_start_secs = fill_secs.saturating_sub(PRE_ENTRY_WINDOW_SECS);
    let whale_start_secs = fill_secs.saturating_sub(WHALE_LOOKBACK_SECS);

    let (mfe_pct, mae_pct, end_return_pct) = compute_mfe_mae(collected.ticks.between(fill_secs, post_end_secs), fill.side, fill.price, fill_secs, post_end_secs);
    let (pre_entry_cancel_rate_pct, has_spoof, iceberg_supported) =
        analyze_micro_window(collected.micro_events, fill.side, pre_start_ms, pre_end_ms);
    let program_delta_million_won = program_window_delta(collected.program, pre_window_start_secs, post_end_secs);
    let post_program_delta_million_won = program_post_delta(collected.program, fill_secs, post_end_secs);
    let whale_net_delta_million_won = compute_whale_net_delta(collected.ticks.between(whale_start_secs, fill_secs), whale_start_secs, fill_secs);

    let ref_price = intended_price.or_else(|| collected.ticks.nearest_reference_price(fill_secs, post_end_secs));
    let slippage_ticks = match ref_price {
        Some(reference) if reference > 0 && fill.price > 0 => Some(tick::slippage_ticks(fill.side, reference, fill.price, kind)),
        _ => None,
    };

    let diagnosis = classify_diagnosis(&DiagnosisSignals {
        side: fill.side,
        pre_entry_cancel_rate_pct,
        has_spoof,
        iceberg_supported,
        mfe_pct,
        mae_pct,
        end_return_pct,
        whale_net_delta_million_won,
        post_program_delta_million_won,
    });
    let summary = format_summary(
        diagnosis,
        pre_entry_cancel_rate_pct,
        mfe_pct,
        mae_pct,
        whale_net_delta_million_won,
        post_program_delta_million_won.or(program_delta_million_won),
    );

    ExecutionForensic {
        order_no: fill.order_no.to_owned(),
        code: fill.code.to_owned(),
        name: fill.name.to_owned(),
        side: fill.side,
        time: fill.time.to_owned(),
        fill_at,
        price: fill.price,
        quantity: fill.quantity,
        collected: true,
        diagnosis,
        mfe_pct,
        mae_pct,
        slippage_ticks,
        pre_entry_cancel_rate_pct: Some(pre_entry_cancel_rate_pct),
        program_delta_million_won,
        whale_net_delta_million_won: Some(whale_net_delta_million_won),
        summary,
    }
}

pub fn compute_mfe_mae<T: TickLike>(
    ticks: &[T],
    side: FillSide,
    fill_price: u64,
    start_secs: u32,
    end_secs: u32,
) -> (Option<f64>, Option<f64>, Option<f64>) {
    if fill_price == 0 {
        return (None, None, None);
    }
    let entry = fill_price as f64;
    let mut found = false;
    let mut max_rel = 0.0f64;
    let mut min_rel = 0.0f64;
    let mut last_order: Option<(u32, i64)> = None;
    let mut last_rel = 0.0f64;
    for tick in ticks {
        let secs = tick.secs();
        let price_won = tick.price_won();
        if secs < start_secs || secs > end_secs || price_won == 0 {
            continue;
        }
        let rel = match side {
            FillSide::Buy => ((price_won as f64 - entry) / entry) * 100.0,
            FillSide::Sell => ((entry - price_won as f64) / entry) * 100.0,
        };
        if !found {
            found = true;
            max_rel = rel.max(0.0);
            min_rel = rel.min(0.0);
        } else {
            max_rel = max_rel.max(rel);
            min_rel = min_rel.min(rel);
        }
        let order = (secs, tick.recv_ms());
        if last_order.is_none_or(|best| order >= best) {
            last_order = Some(order);
            last_rel = rel;
        }
    }
    if !found {
        return (None, None, None);
    }
    (Some(round2(max_rel)), Some(round2(min_rel)), Some(round2(last_rel)))
}

pub fn analyze_micro_window<M: MicroEventLike>(events: &[M], side: FillSide, start_ms: i64, end_ms: i64) -> (f64, bool, bool) {
    let want_bid = side == FillSide::Buy;
    let mut max_cancel_rate = 0.0f64;
    let mut has_spoof = false;
    let mut iceberg_supported = false;
    for event in events {
        let recv_ms = event.recv_ms();
        if recv_ms < start_ms || recv_ms > end_ms {
            continue;
        }
        if event.is_spoof_cancel() {
            has_spoof = true;
            max_cancel_rate = max_cancel_rate.max(f64::from(event.ratio_bps()) / 100.0);
        } else if event.is_iceberg_absorb() && event.is_bid() == want_bid {
            iceberg_supported = true;
        }
    }
    (round2(max_cancel_rate), has_spoof, iceberg_supported)
}

fn program_delta<P: ProgramRowLike>(rows: &[P], start_secs: u32, inclusive_start: bool, end_secs: u32) -> Option<f64> {
    if rows.is_empty() {
        return None;
    }
    let mut before_last: Option<((u32, i64), &P)> = None;
    let mut first_in: Option<((u32, i64), &P)> = None;
    let mut last_in: Option<((u32, i64), &P)> = None;
    for row in rows {
        let secs = row.secs();
        let order = (secs, row.recv_ms());
        let is_before = if inclusive_start { secs < start_secs } else { secs <= start_secs };
        if is_before {
            if before_last.is_none_or(|(best, _)| order >= best) {
                before_last = Some((order, row));
            }
        } else if secs <= end_secs {
            if first_in.is_none_or(|(best, _)| order < best) {
                first_in = Some((order, row));
            }
            if last_in.is_none_or(|(best, _)| order >= best) {
                last_in = Some((order, row));
            }
        }
    }
    let (Some((_, first)), Some((_, last))) = (first_in, last_in) else {
        return Some(0.0);
    };
    let baseline = match before_last {
        Some((_, prior)) => i128::from(prior.net_buy_amount_million_won()),
        None => i128::from(first.net_buy_amount_million_won()) - i128::from(first.net_buy_amount_change_million_won()),
    };
    Some(round2((i128::from(last.net_buy_amount_million_won()) - baseline) as f64))
}

pub fn program_window_delta<P: ProgramRowLike>(rows: &[P], start_secs: u32, end_secs: u32) -> Option<f64> {
    program_delta(rows, start_secs, true, end_secs)
}

pub fn program_post_delta<P: ProgramRowLike>(rows: &[P], fill_secs: u32, end_secs: u32) -> Option<f64> {
    program_delta(rows, fill_secs, false, end_secs)
}

pub fn compute_whale_net_delta<T: TickLike>(ticks: &[T], start_secs: u32, end_secs: u32) -> f64 {
    let mut net_won: i128 = 0;
    for tick in ticks {
        let secs = tick.secs();
        if secs < start_secs || secs > end_secs {
            continue;
        }
        let value = tick.value_won();
        if value >= WHALE_TICK_THRESHOLD_WON {
            let signed = i128::from(value);
            match tick.tick_side() {
                Some(TickSide::Buy) => net_won += signed,
                Some(TickSide::Sell) => net_won -= signed,
                None => {}
            }
        }
    }
    round2(net_won as f64 / 1_000_000.0)
}

struct DiagnosisSignals {
    side: FillSide,
    pre_entry_cancel_rate_pct: f64,
    has_spoof: bool,
    iceberg_supported: bool,
    mfe_pct: Option<f64>,
    mae_pct: Option<f64>,
    end_return_pct: Option<f64>,
    whale_net_delta_million_won: f64,
    post_program_delta_million_won: Option<f64>,
}

fn classify_diagnosis(signals: &DiagnosisSignals) -> DiagnosisTag {
    let adverse_move = signals.mae_pct.is_some_and(|mae| mae < ADVERSE_MAE_THRESHOLD_PCT)
        || signals.end_return_pct.is_some_and(|ret| ret < 0.0);
    if signals.pre_entry_cancel_rate_pct >= SPOOF_CANCEL_RATE_THRESHOLD_PCT || (signals.has_spoof && adverse_move) {
        return DiagnosisTag::SpoofChaseTrap;
    }
    if signals.iceberg_supported {
        return DiagnosisTag::IcebergSupport;
    }
    let favorable_mfe = signals.mfe_pct.is_some_and(|mfe| mfe > FAVORABLE_MFE_THRESHOLD_PCT);
    let whale_aligned = match signals.side {
        FillSide::Buy => signals.whale_net_delta_million_won >= WHALE_DIAGNOSIS_THRESHOLD_MILLION,
        FillSide::Sell => signals.whale_net_delta_million_won <= -WHALE_DIAGNOSIS_THRESHOLD_MILLION,
    };
    if whale_aligned && favorable_mfe {
        return DiagnosisTag::WhaleDivergence;
    }
    if signals.side == FillSide::Sell
        && signals.post_program_delta_million_won.is_some_and(|delta| delta >= PROGRAM_DIAGNOSIS_THRESHOLD_MILLION)
        && signals.mae_pct.is_some_and(|mae| mae < ADVERSE_MAE_THRESHOLD_PCT)
    {
        return DiagnosisTag::EarlyStopBeforeProgram;
    }
    DiagnosisTag::Neutral
}

fn format_million_krw(value: f64) -> String {
    let sign = if value > 0.0 { "+" } else if value < 0.0 { "-" } else { "" };
    let abs = value.abs();
    if abs >= 100.0 {
        format!("{sign}{:.1}억", abs / 100.0)
    } else {
        format!("{sign}{:.0}백만", abs)
    }
}

fn format_summary(
    diagnosis: DiagnosisTag,
    cancel_rate_pct: f64,
    mfe_pct: Option<f64>,
    mae_pct: Option<f64>,
    whale_net_delta_million_won: f64,
    program_delta_million_won: Option<f64>,
) -> String {
    let mfe = mfe_pct.unwrap_or(0.0);
    let mae = mae_pct.unwrap_or(0.0);
    match diagnosis {
        DiagnosisTag::SpoofChaseTrap => format!("진입 직전 허수 취소율 {cancel_rate_pct:.1}% 감지 · 5분 MAE {mae:.2}%"),
        DiagnosisTag::IcebergSupport => format!("진입 직전 아이스버그 지지 포착 · 5분 MFE +{mfe:.2}%"),
        DiagnosisTag::WhaleDivergence => format!(
            "진입 1분 고래 순체결 {} · 5분 MFE +{mfe:.2}%",
            format_million_krw(whale_net_delta_million_won),
        ),
        DiagnosisTag::EarlyStopBeforeProgram => format!(
            "매도 후 5분 프로그램 {} 유입 · 이후 역행 {mae:.2}%",
            format_million_krw(program_delta_million_won.unwrap_or(0.0)),
        ),
        DiagnosisTag::Neutral => format!("특이 미시 신호 없음 · 5분 MFE +{mfe:.2}% / MAE {mae:.2}%"),
    }
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}
