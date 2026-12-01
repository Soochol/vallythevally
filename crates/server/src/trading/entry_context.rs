use std::collections::HashMap;

use domain::{KstDate, Period, StockCode};
use serde::{Deserialize, Serialize};
use sqlx::Row;

use super::history::StoredExecutions;
use super::journal::JournalError;
use crate::api::{self, BarField, EntryContext, EntryContextState, EntryContexts, EntryDaily, EntryMarket, EntrySize, EntryVolume, Market, MarketCapBasis, OrderSide, TradingExecutionDay, Venue};
use crate::db::AppDb;
use crate::screener::memory::{Bar, Edition, PeriodBars};

pub const RULE_VERSION: i64 = 1;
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
}

impl Measured {
    fn uncollected(entry: &Entry) -> Measured {
        let not_collected = EntryContextState::SymbolNotCollected;
        Measured {
            entry_price: entry.price,
            daily: daily_of(not_collected, &[], None, entry.day),
            size: EntrySize { state: not_collected, market_cap_won: None, cap_basis: MarketCapBasis::CurrentShares, avg_value_won20d: None, market: None },
            volume: EntryVolume { state: not_collected, prev_volume: None, avg_volume20d: None },
            market: uncollected_market(),
        }
    }
}

impl Measured {
    fn settled(&self) -> bool {
        [self.daily.state, self.size.state, self.volume.state, self.market.state].iter().all(|state| matches!(state, EntryContextState::Measured | EntryContextState::PriceBasisMismatch))
    }
}

fn uncollected_market() -> EntryMarket {
    EntryMarket { state: EntryContextState::SymbolNotCollected, index_code: None, index_prev_close: None, index_ma20: None, index_ma5: None, index_ma5_prev: None }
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
        },
        market: market.map_or_else(uncollected_market, |market| market_of(edition, market, cutoff)),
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

pub async fn entry_contexts(store: &EntryContextStore, edition: &Edition, executions: StoredExecutions, today: KstDate) -> Result<EntryContexts, JournalError> {
    let StoredExecutions { account_ref, from, to, days } = executions;
    let entries = first_buys(&days);
    let mut stored = store.load(&account_ref, from, to).await?;
    let closed_through = edition.last_day().map_or(today, |last| last.min(today.add_days(-1)));
    let measured: Vec<(Measured, bool)> = entries
        .iter()
        .map(|entry| match stored.remove(&(entry.day, entry.order_no.clone(), entry.code.clone())).filter(|kept| still_current(edition, entry, kept)) {
            Some(kept) => (kept, false),
            None => {
                let fresh = measure(edition, entry);
                let keep = entry.day <= closed_through && fresh.daily.day_open.is_some() && fresh.settled();
                (fresh, keep)
            }
        })
        .collect();
    let to_save: Vec<(&Entry, &Measured)> = entries.iter().zip(&measured).filter(|(_, (_, keep))| *keep).map(|(entry, (m, _))| (entry, m)).collect();
    store.save(&account_ref, &to_save).await?;
    let items = entries
        .into_iter()
        .zip(measured)
        .map(|(entry, (Measured { daily, size, volume, market, .. }, _))| EntryContext {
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
        })
        .collect();
    Ok(EntryContexts { account_ref, from: api::KstDate(from), to: api::KstDate(to), items })
}
