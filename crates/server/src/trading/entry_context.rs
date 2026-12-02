use std::collections::{BTreeMap, HashMap, HashSet};

use domain::{IndexCode, KstDate, Period, StockCode};
use serde::{Deserialize, Serialize};
use sqlx::Row;

use super::entry_intraday::{BookRead, DayValues, IntradayFeed, Minute, MinuteRead, Series, entry_minute, index_change_pct, program_at, up_to_entry, volume_before};
use super::forensics::parse_fill_time;
use super::history::StoredExecutions;
use super::journal::JournalError;
use crate::api::{self, BarField, EntryContext, EntryContextState, EntryBook, EntryContexts, EntryDaily, EntryFlow, EntryIntraday, EntryMarket, EntrySize, EntrySource, EntryVolume, Market, MarketCapBasis, OrderSide, TradingExecutionDay, Venue};
use crate::clock::kst;
use crate::db::AppDb;
use crate::screener::memory::{Bar, Edition, PeriodBars};

pub const RULE_VERSION: i64 = 3;
pub const BROKER_SERIES_PER_REQUEST: usize = 8;
const BROKER_MINUTE_DAYS: i64 = 365;
const COLLECTION_SETTLE_DAYS: i64 = 2;
const HISTORY_BARS: usize = 300;
const LONG_MA_BARS: usize = 120;
const PROFILE_BARS: usize = 120;
const PROFILE_BINS: usize = 40;
const VALUE_AREA_SHARE: f64 = 0.7;
const AVERAGE_BARS: usize = 20;
const SWING_BARS: usize = 60;
const RECENT_LOW_BARS: usize = 5;
const RECENT_CLOSES: usize = 4;
const YEAR_DAYS: i64 = 364;
const PRICE_LIMIT_SHARE: f64 = 0.3;
const INDEX_CLOSES: usize = AVERAGE_BARS + 1;
const CENTI: f64 = 100.0;
const MILLION: f64 = 1_000_000.0;

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub day: KstDate,
    pub order_no: String,
    pub code: String,
    pub name: String,
    pub time: String,
    pub price: u64,
    pub venue: Venue,
}

fn clock_digits(time: &str) -> String {
    time.chars().filter(char::is_ascii_digit).collect()
}

pub fn first_buys(days: &[TradingExecutionDay]) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    for day in days {
        let mut at: HashMap<(&str, &str), usize> = HashMap::new();
        for fill in day.executions.iter().filter(|fill| fill.side == OrderSide::Buy) {
            match at.get(&(fill.order_no.as_str(), fill.code.as_str())) {
                Some(&k) if clock_digits(&entries[k].time) <= clock_digits(&fill.time) => {}
                Some(&k) => {
                    entries[k].time.clone_from(&fill.time);
                    entries[k].price = fill.price;
                    entries[k].venue = fill.venue;
                }
                None => {
                    at.insert((fill.order_no.as_str(), fill.code.as_str()), entries.len());
                    entries.push(Entry { day: day.day.0, order_no: fill.order_no.clone(), code: fill.code.clone(), name: fill.name.clone(), time: fill.time.clone(), price: fill.price, venue: fill.venue });
                }
            }
        }
    }
    entries
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measured {
    pub entry_price: u64,
    pub daily: EntryDaily,
    pub size: EntrySize,
    pub volume: EntryVolume,
    pub market: EntryMarket,
    pub intraday: EntryIntraday,
    pub flow: EntryFlow,
    pub book: EntryBook,
}

fn unfilled_book(state: EntryContextState) -> EntryBook {
    EntryBook { state, ask_total: None, bid_total: None, asks: Vec::new(), bids: Vec::new(), snapshot_age_ms: None }
}

fn unfilled_intraday(state: EntryContextState) -> EntryIntraday {
    EntryIntraday { state, source: None, high_to_entry: None, low_to_entry: None, vwap_to_entry: None, value_won_to_entry: None }
}

fn unfilled_flow(state: EntryContextState) -> EntryFlow {
    EntryFlow { state, source: None, program_net_won_to_entry: None, program_net_won_last10m: None, program_net_won_prev30m: None, program_net_won_day: None, value_won_day: None }
}

impl Measured {
    fn uncollected(entry: &Entry) -> Measured {
        let not_collected = EntryContextState::SymbolNotCollected;
        Measured {
            entry_price: entry.price,
            daily: daily_of(not_collected, &[], None, entry.day),
            size: EntrySize { state: not_collected, market_cap_won: None, cap_basis: MarketCapBasis::CurrentShares, avg_value_won20d: None, market: None },
            volume: EntryVolume { state: not_collected, prev_volume: None, avg_volume20d: None, intraday_state: not_collected, source: None, volume_to_entry: None, prev_volume_to_same_time: None, rank_state: not_collected, value_rank_to_entry: None, ranked_stocks: None },
            market: uncollected_market(),
            intraday: unfilled_intraday(not_collected),
            flow: unfilled_flow(not_collected),
            book: unfilled_book(not_collected),
        }
    }
}

impl Measured {
    fn settled(&self) -> bool {
        [self.daily.state, self.size.state, self.volume.state, self.market.state].iter().all(|state| matches!(state, EntryContextState::Measured | EntryContextState::PriceBasisMismatch))
    }
}

fn uncollected_market() -> EntryMarket {
    let not_collected = EntryContextState::SymbolNotCollected;
    EntryMarket { state: not_collected, index_code: None, index_prev_close: None, index_ma20: None, index_ma5: None, index_ma5_prev: None, intraday_state: not_collected, source: None, index_change_pct_at_entry: None }
}

struct Window {
    prior: Vec<(KstDate, Bar)>,
    entry_day: Option<Bar>,
    cutoff: usize,
}

fn bar_at(bars: &PeriodBars, at: usize) -> Bar {
    let value = |field: BarField| bars.column(field).at(at) as u64;
    Bar { open: value(BarField::Open), high: value(BarField::High), low: value(BarField::Low), close: value(BarField::Close), volume: value(BarField::Volume), traded: value(BarField::TradedValue) }
}

fn window(edition: &Edition, stock: usize, day: KstDate) -> Option<Window> {
    let bars = edition.period_bars(Period::Day)?;
    let calendar = edition.calendar();
    let cutoff = calendar.partition_point(|d| *d < day);
    let range = bars.range(stock);
    let cells = bars.cells(range.clone());
    let split = cells.partition_point(|&cell| (cell as usize) < cutoff);
    let prior = (split.saturating_sub(HISTORY_BARS)..split).map(|k| (calendar[cells[k] as usize], bar_at(bars, range.start + k))).collect();
    let entry_day = cells.get(split).filter(|&&cell| calendar.get(cell as usize) == Some(&day)).map(|_| bar_at(bars, range.start + split));
    Some(Window { prior, entry_day, cutoff })
}

fn prev_close_won(edition: &Edition, stock: usize, day: KstDate) -> Option<f64> {
    let bars = edition.period_bars(Period::Day)?;
    let cutoff = edition.calendar().partition_point(|d| *d < day);
    let range = bars.range(stock);
    let split = bars.cells(range.clone()).partition_point(|&cell| (cell as usize) < cutoff);
    split.checked_sub(1).map(|k| bars.column(BarField::Close).at(range.start + k) as f64 / CENTI)
}

fn won(centi: u64) -> f64 {
    centi as f64 / CENTI
}

fn tail<T>(items: &[T], count: usize) -> Option<&[T]> {
    items.len().checked_sub(count).map(|start| &items[start..])
}

fn mean(values: impl ExactSizeIterator<Item = f64>) -> Option<f64> {
    let count = values.len();
    (count > 0).then(|| values.sum::<f64>() / count as f64)
}

fn extreme(bars: &[(KstDate, Bar)], pick: fn(&Bar) -> u64, better: fn(u64, u64) -> u64) -> Option<f64> {
    bars.iter().map(|(_, bar)| pick(bar)).reduce(better).map(won)
}

struct ValueArea {
    high: f64,
    center: f64,
    low: f64,
}

fn value_area(bars: &[(KstDate, Bar)]) -> Option<ValueArea> {
    let floor = bars.iter().map(|(_, bar)| bar.low).min()? as f64;
    let ceiling = bars.iter().map(|(_, bar)| bar.high).max()? as f64;
    let total: f64 = bars.iter().map(|(_, bar)| bar.volume as f64).sum();
    if total <= 0.0 {
        return None;
    }
    if ceiling <= floor {
        let only = floor / CENTI;
        return Some(ValueArea { high: only, center: only, low: only });
    }
    let width = (ceiling - floor) / PROFILE_BINS as f64;
    let bin_of = |price: f64| (((price - floor) / width) as usize).min(PROFILE_BINS - 1);
    let mut bins = [0.0f64; PROFILE_BINS];
    for (_, bar) in bars {
        let (low, high, volume) = (bar.low as f64, bar.high as f64, bar.volume as f64);
        if high <= low {
            bins[bin_of(low)] += volume;
            continue;
        }
        for (k, bin) in bins.iter_mut().enumerate().take(bin_of(high) + 1).skip(bin_of(low)) {
            let bottom = floor + k as f64 * width;
            let overlap = high.min(bottom + width) - low.max(bottom);
            if overlap > 0.0 {
                *bin += volume * overlap / (high - low);
            }
        }
    }
    let center = (0..PROFILE_BINS).fold(0, |best, k| if bins[k] > bins[best] { k } else { best });
    let (mut lower, mut upper, mut covered) = (center, center, bins[center]);
    while covered < total * VALUE_AREA_SHARE {
        let below = lower.checked_sub(1).map(|k| bins[k]);
        let above = (upper + 1 < PROFILE_BINS).then(|| bins[upper + 1]);
        match (below, above) {
            (Some(b), Some(a)) if b > a => {
                lower -= 1;
                covered += b;
            }
            (_, Some(a)) => {
                upper += 1;
                covered += a;
            }
            (Some(b), None) => {
                lower -= 1;
                covered += b;
            }
            (None, None) => break,
        }
    }
    let edge = |k: usize| (floor + k as f64 * width) / CENTI;
    Some(ValueArea { high: edge(upper + 1), center: (floor + (center as f64 + 0.5) * width) / CENTI, low: edge(lower) })
}

fn daily_of(state: EntryContextState, prior: &[(KstDate, Bar)], entry: Option<(f64, Option<&Bar>)>, day: KstDate) -> EntryDaily {
    let closes: Vec<f64> = prior.iter().map(|(_, bar)| won(bar.close)).collect();
    let with_entry = |count: usize| entry.and_then(|(price, _)| tail(&closes, count - 1).map(|last| (last.iter().sum::<f64>() + price) / count as f64));
    let before = |count: usize| tail(&closes, count).and_then(|last| mean(last.iter().copied()));
    let year = &prior[prior.partition_point(|(d, _)| *d < day.add_days(-YEAR_DAYS))..];
    let swing = tail(prior, SWING_BARS);
    let area = tail(prior, PROFILE_BARS).and_then(value_area);
    EntryDaily {
        state,
        day_open: entry.and_then(|(_, bar)| bar).map(|bar| won(bar.open)),
        prev_open: prior.last().map(|(_, bar)| won(bar.open)),
        prev_close: closes.last().copied(),
        recent_closes: closes[closes.len().saturating_sub(RECENT_CLOSES)..].to_vec(),
        ma5: with_entry(RECENT_LOW_BARS),
        ma20: with_entry(AVERAGE_BARS),
        ma60: with_entry(SWING_BARS),
        ma120: with_entry(LONG_MA_BARS),
        prev_ma20: before(AVERAGE_BARS),
        prev_ma60: before(SWING_BARS),
        prev_ma120: before(LONG_MA_BARS),
        vah: area.as_ref().map(|a| a.high),
        poc: area.as_ref().map(|a| a.center),
        val: area.as_ref().map(|a| a.low),
        high52w: extreme(year, |bar| bar.high, u64::max),
        low52w: extreme(year, |bar| bar.low, u64::min),
        high60d: swing.and_then(|bars| extreme(bars, |bar| bar.high, u64::max)),
        low60d: swing.and_then(|bars| extreme(bars, |bar| bar.low, u64::min)),
        low5d: tail(prior, RECENT_LOW_BARS).and_then(|bars| extreme(bars, |bar| bar.low, u64::min)),
    }
}

fn price_basis_differs(price: u64, venue: Venue, prev_close: Option<f64>, entry_day: Option<&Bar>) -> bool {
    let centi = price.saturating_mul(100);
    if let (Venue::Krx, Some(bar)) = (venue, entry_day) {
        return centi < bar.low || centi > bar.high;
    }
    prev_close.is_some_and(|close| ((price as f64) / close - 1.0).abs() > PRICE_LIMIT_SHARE)
}

fn index_code(market: Market) -> &'static str {
    match market {
        Market::Kospi => "001",
        Market::Kosdaq => "101",
    }
}

fn market_of(edition: &Edition, market: Market, cutoff: usize) -> EntryMarket {
    let code = index_code(market);
    let closes: Vec<f64> = edition.calendar()[..cutoff].iter().rev().map_while(|&d| edition.index_close(code, d)).take(INDEX_CLOSES).collect();
    let recent = |skip: usize, count: usize| (closes.len() >= skip + count).then(|| closes[skip..skip + count].iter().sum::<f64>() / count as f64);
    EntryMarket {
        state: if closes.len() >= INDEX_CLOSES { EntryContextState::Measured } else { EntryContextState::InsufficientHistory },
        index_code: Some(code.to_owned()),
        index_prev_close: closes.first().copied(),
        index_ma20: recent(0, AVERAGE_BARS),
        index_ma5: recent(0, RECENT_LOW_BARS),
        index_ma5_prev: recent(1, RECENT_LOW_BARS),
        intraday_state: EntryContextState::Pending,
        source: None,
        index_change_pct_at_entry: None,
    }
}

pub fn measure(edition: &Edition, entry: &Entry) -> Measured {
    let found = StockCode::parse(&entry.code).ok().and_then(|code| edition.stock_position(&code)).and_then(|stock| Some((stock, window(edition, stock, entry.day)?)));
    let Some((stock, Window { prior, entry_day, cutoff })) = found else {
        return Measured::uncollected(entry);
    };
    let market = edition.stock_kind(stock).map(|(market, _)| market);
    let prev_close = prior.last().map(|(_, bar)| won(bar.close));
    let daily_state = if prior.is_empty() {
        EntryContextState::InsufficientHistory
    } else if price_basis_differs(entry.price, entry.venue, prev_close, entry_day.as_ref()) {
        EntryContextState::PriceBasisMismatch
    } else if prior.len() < LONG_MA_BARS {
        EntryContextState::InsufficientHistory
    } else {
        EntryContextState::Measured
    };
    let enough = |count: usize| if prior.len() >= count { EntryContextState::Measured } else { EntryContextState::InsufficientHistory };
    let averaged = tail(&prior, AVERAGE_BARS);
    let before_prev = prior.len().checked_sub(1).and_then(|end| tail(&prior[..end], AVERAGE_BARS));
    Measured {
        entry_price: entry.price,
        daily: daily_of(daily_state, &prior, Some((entry.price as f64, entry_day.as_ref())), entry.day),
        size: EntrySize {
            state: enough(AVERAGE_BARS),
            market_cap_won: prev_close.zip(edition.listed_shares(stock)).map(|(close, shares)| close * shares as f64),
            cap_basis: MarketCapBasis::CurrentShares,
            avg_value_won20d: averaged.and_then(|bars| mean(bars.iter().map(|(_, bar)| bar.traded as f64 * MILLION))),
            market,
        },
        volume: EntryVolume {
            state: enough(AVERAGE_BARS + 1),
            prev_volume: prior.last().map(|(_, bar)| bar.volume),
            avg_volume20d: before_prev.and_then(|bars| mean(bars.iter().map(|(_, bar)| bar.volume as f64))),
            intraday_state: EntryContextState::Pending,
            source: None,
            volume_to_entry: None,
            prev_volume_to_same_time: None,
            rank_state: EntryContextState::Pending,
            value_rank_to_entry: None,
            ranked_stocks: None,
        },
        market: market.map_or_else(uncollected_market, |market| market_of(edition, market, cutoff)),
        intraday: unfilled_intraday(EntryContextState::Pending),
        flow: unfilled_flow(EntryContextState::Pending),
        book: unfilled_book(EntryContextState::Pending),
    }
}

type ContextKey = (KstDate, String, String);

#[derive(Clone)]
pub struct EntryContextStore {
    db: AppDb,
}

impl EntryContextStore {
    pub fn new(db: AppDb) -> Self {
        Self { db }
    }

    async fn load(&self, account_ref: &str, from: KstDate, to: KstDate) -> Result<HashMap<ContextKey, Measured>, JournalError> {
        let rows = sqlx::query(
            "SELECT day, order_no, code, context_json FROM trading_entry_contexts \
             WHERE account_ref = ? AND day >= ? AND day <= ? AND rule_version = ?",
        )
        .bind(account_ref)
        .bind(from.to_string())
        .bind(to.to_string())
        .bind(RULE_VERSION)
        .fetch_all(self.db.read())
        .await?;
        let mut stored = HashMap::with_capacity(rows.len());
        for row in &rows {
            let day_text: String = row.try_get("day")?;
            let day = day_text.parse::<api::KstDate>().map_err(JournalError)?.0;
            let measured: Measured = serde_json::from_str(&row.try_get::<String, _>("context_json")?).map_err(|e| JournalError(format!("저장한 진입 자리를 읽지 못했습니다: {e}")))?;
            stored.insert((day, row.try_get("order_no")?, row.try_get("code")?), measured);
        }
        Ok(stored)
    }

    async fn save(&self, account_ref: &str, rows: &[(&Entry, &Measured)]) -> Result<(), JournalError> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut tx = self.db.begin_write().await?;
        for (entry, measured) in rows {
            let json = serde_json::to_string(measured).map_err(|e| JournalError(format!("진입 자리를 저장할 글로 바꾸지 못했습니다: {e}")))?;
            sqlx::query(
                "INSERT OR REPLACE INTO trading_entry_contexts (account_ref, day, order_no, code, rule_version, context_json) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(account_ref)
            .bind(entry.day.to_string())
            .bind(&entry.order_no)
            .bind(&entry.code)
            .bind(RULE_VERSION)
            .bind(json)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }
}

fn still_current(edition: &Edition, entry: &Entry, stored: &Measured) -> bool {
    let now = StockCode::parse(&entry.code).ok().and_then(|code| edition.stock_position(&code)).and_then(|stock| prev_close_won(edition, stock, entry.day));
    stored.entry_price == entry.price && now.is_some() && now == stored.daily.prev_close
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fill {
    Collected,
    Broker,
    OutOfRetention,
    Failed,
    Pending,
}

impl Fill {
    fn source(self) -> Option<EntrySource> {
        match self {
            Fill::Collected => Some(EntrySource::Collected),
            Fill::Broker => Some(EntrySource::BrokerMinute),
            Fill::OutOfRetention | Fill::Failed | Fill::Pending => None,
        }
    }

    fn state(self) -> EntryContextState {
        match self {
            Fill::Collected | Fill::Broker => EntryContextState::Measured,
            Fill::OutOfRetention => EntryContextState::OutOfRetention,
            Fill::Failed => EntryContextState::BeforeCollection,
            Fill::Pending => EntryContextState::Pending,
        }
    }

    fn transient(self) -> bool {
        matches!(self, Fill::Failed | Fill::Pending)
    }
}

struct DayMinutes {
    values: Option<DayValues>,
    on_day: HashMap<Series, Vec<Minute>>,
    on_prev: HashMap<Series, Vec<Minute>>,
    fills: HashMap<Series, Fill>,
    retry: HashSet<Series>,
}

fn previous_trading_day(edition: &Edition, day: KstDate) -> Option<KstDate> {
    let calendar = edition.calendar();
    calendar.partition_point(|d| *d < day).checked_sub(1).map(|k| calendar[k])
}

fn index_of(market: Option<Market>) -> Option<IndexCode> {
    market.map(|market| match market {
        Market::Kospi => IndexCode::KOSPI,
        Market::Kosdaq => IndexCode::KOSDAQ,
    })
}

fn daily_flow(edition: &Edition, code: StockCode, day: KstDate) -> Option<(f64, Option<f64>)> {
    let stock = edition.stock_position(&code)?;
    let program = edition.micro(stock).iter().find(|(d, _)| *d == day).map(|(_, values)| values[0]).filter(|v| v.is_finite())?;
    let value = window(edition, stock, day).and_then(|w| w.entry_day).map(|bar| bar.traded as f64 * MILLION);
    Some((program, value))
}

async fn gather_day(feed: &dyn IntradayFeed, day: KstDate, prev: Option<KstDate>, wanted: &HashSet<Series>, today: KstDate, budget: &mut usize) -> Result<DayMinutes, String> {
    let collected = feed.collected_minutes(day, wanted, MinuteRead::WithValues).await?;
    let (mut on_day, values) = (collected.series, collected.values);
    let stocks: HashSet<Series> = wanted.iter().copied().filter(|s| matches!(s, Series::Stock(_))).collect();
    let mut on_prev = match prev {
        Some(prev) => feed.collected_minutes(prev, &stocks, MinuteRead::SeriesOnly).await?.series,
        None => HashMap::new(),
    };
    let mut fills = HashMap::new();
    let mut retry = HashSet::new();
    for &series in wanted {
        let needs_prev = matches!(series, Series::Stock(_)) && prev.is_some();
        let day_collected = on_day.contains_key(&series);
        let prev_missing = needs_prev && !on_prev.contains_key(&series);
        let askable = day < today && day >= today.add_days(-BROKER_MINUTE_DAYS);
        let fill = if day_collected && (!prev_missing || !askable) {
            Fill::Collected
        } else if day >= today {
            Fill::Failed
        } else if !askable {
            Fill::OutOfRetention
        } else if *budget == 0 {
            Fill::Pending
        } else {
            *budget -= 1;
            match feed.broker_minutes(series, day, prev.unwrap_or(day)).await {
                Ok(mut days) => {
                    if let Some(minutes) = prev.and_then(|p| days.remove(&p)) {
                        on_prev.entry(series).or_insert(minutes);
                    }
                    match (day_collected, days.remove(&day)) {
                        (true, _) => Fill::Collected,
                        (false, Some(minutes)) => {
                            on_day.insert(series, minutes);
                            Fill::Broker
                        }
                        (false, None) => Fill::OutOfRetention,
                    }
                }
                Err(reason) => {
                    tracing::warn!(%reason, %day, "진입 자리의 분봉을 증권사에서 받지 못했습니다");
                    if day_collected {
                        retry.insert(series);
                        Fill::Collected
                    } else {
                        Fill::Failed
                    }
                }
            }
        };
        fills.insert(series, fill);
    }
    Ok(DayMinutes { values, on_day, on_prev, fills, retry })
}

struct EntryBookRead {
    read: BookRead,
    before_ms: i64,
}

fn entry_instant(entry: &Entry) -> Option<(StockCode, u32)> {
    StockCode::parse(&entry.code).ok().zip(parse_fill_time(&entry.time).map(|tod| tod.secs()))
}

fn entry_before_ms(day: KstDate, secs: u32) -> i64 {
    kst(day, 0, 0, 0).unix() * 1000 + i64::from(secs) * 1000
}

async fn fill_entry(feed: &dyn IntradayFeed, edition: &Edition, entry: &Entry, measured: &mut Measured, minutes: &DayMinutes, book: Option<EntryBookRead>, settling: bool) -> Result<bool, String> {
    let Some((code, secs)) = entry_instant(entry) else {
        let missing = EntryContextState::InsufficientHistory;
        measured.intraday = unfilled_intraday(missing);
        measured.flow = unfilled_flow(missing);
        measured.book = unfilled_book(missing);
        measured.volume.intraday_state = missing;
        measured.volume.rank_state = missing;
        measured.market.intraday_state = missing;
        return Ok(false);
    };
    let minute = entry_minute(secs);
    let price = entry.price as f64;
    let stock = Series::Stock(code);
    let fill = minutes.fills.get(&stock).copied().unwrap_or(Fill::Failed);
    measured.intraday = unfilled_intraday(fill.state());
    measured.volume.intraday_state = fill.state();
    if let Some(day_minutes) = minutes.on_day.get(&stock).filter(|_| fill.source().is_some()) {
        let to_entry = up_to_entry(day_minutes, minute, price);
        measured.intraday = EntryIntraday { state: EntryContextState::Measured, source: fill.source(), high_to_entry: Some(to_entry.high), low_to_entry: Some(to_entry.low), vwap_to_entry: to_entry.vwap, value_won_to_entry: Some(to_entry.value) };
        measured.volume.source = fill.source();
        measured.volume.volume_to_entry = Some(to_entry.volume);
        measured.volume.prev_volume_to_same_time = minutes.on_prev.get(&stock).map(|prev| volume_before(prev, minute));
        if measured.volume.prev_volume_to_same_time.is_none() {
            measured.volume.intraday_state = EntryContextState::InsufficientHistory;
        }
    }
    measured.volume.rank_state = match minutes.values.as_ref() {
        Some(values) => match values.rank(code, minute) {
            Some(rank) => {
                measured.volume.value_rank_to_entry = Some(rank.rank);
                measured.volume.ranked_stocks = Some(rank.ranked);
                EntryContextState::Measured
            }
            None if values.has(code) => EntryContextState::InsufficientHistory,
            None => EntryContextState::SymbolNotCollected,
        },
        None => EntryContextState::BeforeCollection,
    };
    let book = book.unwrap_or(EntryBookRead { read: BookRead::Unreadable, before_ms: entry_before_ms(entry.day, secs) });
    let book_unreadable = book.read == BookRead::Unreadable;
    measured.book = book_of(book.read, book.before_ms);
    let unsettled = |state: EntryContextState| settling && state == EntryContextState::BeforeCollection;
    let index_fill = index_of(measured.size.market).map(|index| (Series::Index(index), minutes.fills.get(&Series::Index(index)).copied().unwrap_or(Fill::Failed)));
    let mut transient = fill.transient() || minutes.retry.contains(&stock) || book_unreadable || unsettled(measured.book.state) || unsettled(measured.volume.rank_state);
    match index_fill {
        Some((series, index_fill)) => {
            transient |= index_fill.transient();
            measured.market.intraday_state = index_fill.state();
            measured.market.source = index_fill.source();
            if index_fill.source().is_some() {
                measured.market.index_change_pct_at_entry = minutes.on_day.get(&series).zip(measured.market.index_prev_close).and_then(|(m, prev)| index_change_pct(m, minute, prev));
            }
        }
        None => measured.market.intraday_state = EntryContextState::SymbolNotCollected,
    }
    measured.flow = match feed.program(code, entry.day).await? {
        Some(points) => {
            let at = program_at(&points, secs);
            EntryFlow {
                state: EntryContextState::Measured,
                source: Some(EntrySource::Collected),
                program_net_won_to_entry: Some(at.to_entry),
                program_net_won_last10m: Some(at.last_window),
                program_net_won_prev30m: Some(at.previous_window),
                program_net_won_day: at.day,
                value_won_day: None,
            }
        }
        None => match daily_flow(edition, code, entry.day) {
            Some((program, value)) => EntryFlow { source: Some(EntrySource::Daily), program_net_won_day: Some(program), value_won_day: value, ..unfilled_flow(EntryContextState::Approximate) },
            None => unfilled_flow(EntryContextState::BeforeCollection),
        },
    };
    Ok(transient)
}

fn book_of(read: BookRead, before_ms: i64) -> EntryBook {
    match read {
        BookRead::Found(line) => EntryBook {
            state: EntryContextState::Measured,
            ask_total: Some(line.ask_total),
            bid_total: Some(line.bid_total),
            asks: line.asks,
            bids: line.bids,
            snapshot_age_ms: Some(before_ms - line.recv_ms),
        },
        BookRead::NoLineBefore => unfilled_book(EntryContextState::InsufficientHistory),
        BookRead::SymbolNotCollected => unfilled_book(EntryContextState::SymbolNotCollected),
        BookRead::DayNotCollected | BookRead::Unreadable => unfilled_book(EntryContextState::BeforeCollection),
        BookRead::CollectionGap => unfilled_book(EntryContextState::CollectionGap),
    }
}

async fn read_day_books(feed: &dyn IntradayFeed, day: KstDate, entries: &[Entry], fresh: &[(usize, Measured, bool)], slots: &[usize]) -> Result<HashMap<usize, EntryBookRead>, String> {
    let asked: Vec<(usize, StockCode, i64)> = slots.iter().filter_map(|&slot| entry_instant(&entries[fresh[slot].0]).map(|(code, secs)| (slot, code, entry_before_ms(day, secs)))).collect();
    if asked.is_empty() {
        return Ok(HashMap::new());
    }
    let wanted: Vec<(StockCode, i64)> = asked.iter().map(|&(_, code, before)| (code, before)).collect();
    let reads = feed.books(day, &wanted).await?;
    if reads.len() != asked.len() {
        tracing::warn!(%day, asked = asked.len(), read = reads.len(), "진입 호가 읽기 결과 수가 요청과 달라 그날 호가를 비웁니다");
        return Ok(HashMap::new());
    }
    Ok(asked.into_iter().zip(reads).map(|((slot, _, before_ms), read)| (slot, EntryBookRead { read, before_ms })).collect())
}

async fn fill_intraday(feed: &dyn IntradayFeed, edition: &Edition, entries: &[Entry], fresh: &mut [(usize, Measured, bool)], today: KstDate) -> Result<u32, JournalError> {
    let mut by_day: BTreeMap<KstDate, Vec<usize>> = BTreeMap::new();
    for (slot, (at, measured, _)) in fresh.iter().enumerate() {
        if measured.daily.state != EntryContextState::SymbolNotCollected {
            by_day.entry(entries[*at].day).or_default().push(slot);
        }
    }
    let mut budget = BROKER_SERIES_PER_REQUEST;
    let mut pending_days = 0u32;
    for (day, slots) in by_day.into_iter().rev() {
        let mut wanted: HashSet<Series> = HashSet::new();
        for &slot in &slots {
            let (at, measured, _) = &fresh[slot];
            if let Ok(code) = StockCode::parse(&entries[*at].code) {
                wanted.insert(Series::Stock(code));
            }
            if let Some(index) = index_of(measured.size.market) {
                wanted.insert(Series::Index(index));
            }
        }
        let minutes = gather_day(feed, day, previous_trading_day(edition, day), &wanted, today, &mut budget).await.map_err(JournalError)?;
        if minutes.fills.values().any(|fill| *fill == Fill::Pending) {
            pending_days += 1;
        }
        let mut books = read_day_books(feed, day, entries, fresh, &slots).await.map_err(JournalError)?;
        let settling = day >= today.add_days(-COLLECTION_SETTLE_DAYS);
        for &slot in &slots {
            let (at, measured, transient) = &mut fresh[slot];
            *transient = fill_entry(feed, edition, &entries[*at], measured, &minutes, books.remove(&slot), settling).await.map_err(JournalError)?;
        }
    }
    Ok(pending_days)
}

pub async fn entry_contexts(store: &EntryContextStore, edition: &Edition, feed: &dyn IntradayFeed, executions: StoredExecutions, today: KstDate) -> Result<EntryContexts, JournalError> {
    let StoredExecutions { account_ref, from, to, days } = executions;
    let entries = first_buys(&days);
    let mut stored = store.load(&account_ref, from, to).await?;
    let closed_through = edition.last_day().map_or(today, |last| last.min(today.add_days(-1)));
    let mut measured: Vec<Option<Measured>> = Vec::with_capacity(entries.len());
    let mut fresh: Vec<(usize, Measured, bool)> = Vec::new();
    for (at, entry) in entries.iter().enumerate() {
        match stored.remove(&(entry.day, entry.order_no.clone(), entry.code.clone())).filter(|kept| still_current(edition, entry, kept)) {
            Some(kept) => measured.push(Some(kept)),
            None => {
                measured.push(None);
                fresh.push((at, measure(edition, entry), false));
            }
        }
    }
    let pending_days = fill_intraday(feed, edition, &entries, &mut fresh, today).await?;
    let to_save: Vec<(&Entry, &Measured)> = fresh
        .iter()
        .filter(|(at, m, transient)| !transient && entries[*at].day <= closed_through && m.daily.day_open.is_some() && m.settled())
        .map(|(at, m, _)| (&entries[*at], m))
        .collect();
    store.save(&account_ref, &to_save).await?;
    for (at, m, _) in fresh {
        measured[at] = Some(m);
    }
    let items = entries
        .into_iter()
        .zip(measured)
        .filter_map(|(entry, m)| m.map(|m| (entry, m)))
        .map(|(entry, Measured { daily, size, volume, market, intraday, flow, book, .. })| EntryContext {
            day: api::KstDate(entry.day),
            order_no: entry.order_no,
            code: entry.code,
            name: entry.name,
            time: entry.time,
            price: entry.price,
            daily,
            size,
            volume,
            market,
            intraday,
            flow,
            book,
        })
        .collect();
    Ok(EntryContexts { account_ref, from: api::KstDate(from), to: api::KstDate(to), items, pending_days })
}
