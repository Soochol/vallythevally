use std::borrow::Borrow;

use script::program::Every;

use crate::input::{Date, PriceBars};
use crate::strategy::{Rules, Signals, Size};
use crate::tick::{Board, round_down, round_up};

#[derive(Debug, Clone, PartialEq)]
pub enum ExitReason {
    Signal(Option<String>),
    StopLoss,
    TakeProfit,
    TrailingStop,
    TimeStop,
    Rebalance,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Trade {
    pub code: String,
    pub entry_date: Date,
    pub entry_price: f64,
    pub quantity: u64,
    pub paid: f64,
    pub exit_date: Option<Date>,
    pub exit_price: Option<f64>,
    pub received: f64,
    pub reason: Option<ExitReason>,
    pub bars_held: usize,
    pub max_favorable: f64,
    pub max_adverse: f64,
}

impl ExitReason {
    pub const KINDS: usize = 6;

    pub fn code(&self) -> u8 {
        match self {
            ExitReason::Signal(_) => 0,
            ExitReason::StopLoss => 1,
            ExitReason::TakeProfit => 2,
            ExitReason::TrailingStop => 3,
            ExitReason::TimeStop => 4,
            ExitReason::Rebalance => 5,
        }
    }
}

impl Trade {
    pub fn is_closed(&self) -> bool {
        self.exit_date.is_some()
    }

    pub fn profit(&self) -> f64 {
        self.received - self.paid
    }

    pub fn return_pct(&self) -> f64 {
        (self.received / self.paid - 1.0) * 100.0
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Simulation {
    pub dates: Vec<Date>,
    pub equity: Vec<f64>,
    pub cash: Vec<f64>,
    pub holdings: Vec<u32>,
    pub trades: Vec<Trade>,
}

struct Position {
    stock: usize,
    next: usize,
    last_close: f64,
    trade: usize,
    entry: f64,
    quantity: u64,
    peak: f64,
    favorable: f64,
    adverse: f64,
    bars_held: usize,
    pending: Option<ExitReason>,
    first_quantity: u64,
    adds: usize,
    pending_add: bool,
    taken: Vec<bool>,
    taxed: bool,
    board: Board,
}

enum Order {
    Budget(f64),
    Shares(u64),
}

enum Event {
    Full(ExitReason),
    Part(usize),
}

pub struct Market<B, S = Signals> {
    pub bars: B,
    pub signals: S,
}

struct Book<'r> {
    rules: &'r Rules,
    cash: f64,
    trades: Vec<Trade>,
}

impl Book<'_> {
    fn shares(&self, open: f64, order: Order, volume: f64, date: Date, board: Board) -> Option<(f64, u64)> {
        let costs = self.rules.costs;
        let slipped = open * (1.0 + costs.slippage);
        let price = if self.rules.fills.tick { round_up(slipped, date, board) } else { slipped };
        let unit = price * (1.0 + costs.commission);
        let affordable = (self.cash / unit).floor();
        let cap = (volume * self.rules.fills.volume_share).floor();
        let wanted = match order {
            Order::Budget(budget) => (budget.min(self.cash) / unit).floor(),
            Order::Shares(shares) => (shares as f64).min(affordable),
        }
        .min(if cap.is_nan() { f64::INFINITY } else { cap });
        if wanted.is_nan() || wanted < 1.0 {
            return None;
        }
        Some((price, wanted as u64))
    }

    fn buy(&mut self, code: &str, date: Date, open: f64, order: Order, volume: f64, board: Board) -> Option<(usize, f64, u64)> {
        let (price, quantity) = self.shares(open, order, volume, date, board)?;
        let paid = quantity as f64 * price * (1.0 + self.rules.costs.commission);
        self.cash -= paid;
        self.trades.push(Trade { code: code.to_string(), entry_date: date, entry_price: price, quantity, paid, exit_date: None, exit_price: None, received: 0.0, reason: None, bars_held: 0, max_favorable: 0.0, max_adverse: 0.0 });
        Some((self.trades.len() - 1, price, quantity))
    }

    fn add(&mut self, position: &mut Position, date: Date, open: f64, shares: u64, volume: f64) -> bool {
        let Some((price, quantity)) = self.shares(open, Order::Shares(shares), volume, date, position.board) else { return false };
        let paid = quantity as f64 * price * (1.0 + self.rules.costs.commission);
        self.cash -= paid;
        let total = position.quantity + quantity;
        position.entry = (position.entry * position.quantity as f64 + price * quantity as f64) / total as f64;
        position.quantity = total;
        let trade = &mut self.trades[position.trade];
        trade.paid += paid;
        trade.quantity = total;
        trade.entry_price = position.entry;
        true
    }

    fn sell_part(&mut self, position: &mut Position, quantity: u64, date: Date, raw: f64, bars_held: usize) {
        let costs = self.rules.costs;
        let slipped = raw * (1.0 - costs.slippage);
        let price = if self.rules.fills.tick { round_down(slipped, date, position.board) } else { slipped };
        let received = quantity as f64 * price * (1.0 - costs.commission - costs.sale_tax(date, position.taxed));
        self.cash += received;
        let open = &mut self.trades[position.trade];
        let paid = open.paid * quantity as f64 / position.quantity as f64;
        open.paid -= paid;
        open.quantity -= quantity;
        let (max_favorable, max_adverse) = excursion(position, raw);
        let part = Trade { code: open.code.clone(), entry_date: open.entry_date, entry_price: position.entry, quantity, paid, exit_date: Some(date), exit_price: Some(price), received, reason: Some(ExitReason::TakeProfit), bars_held, max_favorable, max_adverse };
        self.trades.push(part);
        position.quantity -= quantity;
    }

    fn sell(&mut self, position: &Position, date: Date, raw: f64, reason: ExitReason, bars_held: usize) {
        let costs = self.rules.costs;
        let slipped = raw * (1.0 - costs.slippage);
        let price = if self.rules.fills.tick { round_down(slipped, date, position.board) } else { slipped };
        let received = position.quantity as f64 * price * (1.0 - costs.commission - costs.sale_tax(date, position.taxed));
        self.cash += received;
        let trade = &mut self.trades[position.trade];
        trade.exit_date = Some(date);
        trade.exit_price = Some(price);
        trade.received = received;
        trade.reason = Some(reason);
        trade.bars_held = bars_held;
        (trade.max_favorable, trade.max_adverse) = excursion(position, raw);
    }
}

fn excursion(position: &Position, last: f64) -> (f64, f64) {
    if position.entry <= 0.0 {
        return (position.favorable, position.adverse);
    }
    let now = last / position.entry - 1.0;
    (position.favorable.max(now), position.adverse.min(now))
}

fn protective(rules: &Rules, position: &Position, date: Date) -> Option<(f64, ExitReason)> {
    let align = |level: f64| if rules.fills.tick { round_down(level, date, position.board) } else { level };
    let stop = rules.stop_loss.map(|pct| (align(position.entry * (1.0 - pct)), ExitReason::StopLoss));
    let trail = rules.trailing_stop.map(|pct| (align(position.peak * (1.0 - pct)), ExitReason::TrailingStop));
    match (stop, trail) {
        (Some(s), Some(t)) => Some(if t.0 > s.0 { t } else { s }),
        (s, t) => s.or(t),
    }
}

fn intrabar(rules: &Rules, position: &Position, date: Date, open: f64, high: f64, low: f64, gap: bool) -> Vec<(f64, Event)> {
    let stop = protective(rules, position, date);
    if let Some((level, reason)) = &stop
        && gap
        && open <= *level
    {
        return vec![(open, Event::Full(reason.clone()))];
    }
    let align = |level: f64| if rules.fills.tick { round_down(level, date, position.board) } else { level };
    let levels: Vec<(usize, f64)> = rules.take_profit.iter().enumerate().filter(|(k, _)| !position.taken[*k]).map(|(k, t)| (k, align(position.entry * (1.0 + t.pct)))).collect();
    let mut events = Vec::new();
    if gap {
        events.extend(levels.iter().filter(|(_, level)| open >= *level).map(|&(k, _)| (open, Event::Part(k))));
    }
    if !events.is_empty() {
        return events;
    }
    if let Some((level, reason)) = stop
        && low <= level
    {
        return vec![(level, Event::Full(reason))];
    }
    levels.into_iter().filter(|(_, level)| high >= *level).map(|(k, level)| (level, Event::Part(k))).collect()
}

fn settle(book: &mut Book, rules: &Rules, position: &mut Position, date: Date, events: Vec<(f64, Event)>, bars_held: usize) -> bool {
    for (price, event) in events {
        match event {
            Event::Full(reason) => {
                book.sell(position, date, price, reason, bars_held);
                return true;
            }
            Event::Part(k) => {
                position.taken[k] = true;
                let portion = rules.take_profit[k].portion;
                let quantity = if portion >= 1.0 { position.quantity } else { (position.quantity as f64 * portion).floor() as u64 };
                if quantity >= position.quantity {
                    book.sell(position, date, price, ExitReason::TakeProfit, bars_held);
                    return true;
                }
                if quantity > 0 {
                    book.sell_part(position, quantity, date, price, bars_held);
                }
            }
        }
    }
    false
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Lock {
    Up,
    Down,
}

pub(crate) fn price_limit(date: Date) -> f64 {
    if date < Date::from_ymd(2015, 6, 15).unwrap_or(date) { 0.15 } else { 0.30 }
}

pub(crate) fn lock<B: PriceBars>(bars: &B, i: usize, date: Date) -> Option<Lock> {
    let previous = bars.close(i.checked_sub(1)?);
    if previous.is_nan() || previous <= 0.0 || bars.high(i) != bars.low(i) {
        return None;
    }
    let change = bars.close(i) / previous - 1.0;
    let near = price_limit(date) - 0.005;
    if change >= near {
        Some(Lock::Up)
    } else if change <= -near {
        Some(Lock::Down)
    } else {
        None
    }
}

fn bucket(every: Every, date: Date) -> i64 {
    match every {
        Every::Weekly => (date.ordinal() + 3).div_euclid(7),
        Every::Monthly => i64::from(date.year()) * 12 + i64::from(date.month()),
        Every::Quarterly => i64::from(date.year()) * 4 + i64::from((date.month() - 1) / 3),
    }
}

fn period_ends(rules: &Rules, calendar: &[Date]) -> Vec<bool> {
    let Some(every) = rules.rebalance else { return vec![false; calendar.len()] };
    (0..calendar.len()).map(|d| calendar.get(d + 1).is_some_and(|next| bucket(every, *next) != bucket(every, calendar[d]))).collect()
}

pub const REGULAR_OPEN: u16 = 9 * 60;
pub const CLOSING_AUCTION: u16 = 15 * 60 + 20;
pub const CLOSING_PRINT: u16 = 15 * 60 + 30;

pub fn outside_continuous_session(date: Date) -> bool {
    let minute = date.minute_of_day();
    minute != 0 && (minute < REGULAR_OPEN || (CLOSING_AUCTION..CLOSING_PRINT).contains(&minute) || minute > CLOSING_PRINT)
}

fn open_for_fills<B: PriceBars, S>(calendar: &[Date], market: &Market<B, S>, i: usize) -> bool {
    let date = calendar[market.bars.days()[i] as usize];
    !outside_continuous_session(date) && !market.bars.blocked(i)
}

fn entry_buckets<B: PriceBars, S: Borrow<Signals>>(calendar: &[Date], markets: &[Market<B, S>], first: usize, last: usize, halted: bool) -> Vec<Vec<(usize, usize)>> {
    let mut buckets: Vec<Vec<(usize, usize)>> = vec![Vec::new(); last.saturating_sub(first)];
    for (s, market) in markets.iter().enumerate() {
        let days = market.bars.days();
        for (i, signal) in market.signals.borrow().entry.iter().enumerate() {
            if !*signal {
                continue;
            }
            let Some(fill) = (i + 1..days.len()).find(|&j| open_for_fills(calendar, market, j)) else { continue };
            let (signal_day, day) = (days[i] as usize, days[fill] as usize);
            if signal_day >= first && (first..last).contains(&day) && (!halted || market.bars.volume(fill) > 0.0) {
                buckets[day - first].push((s, fill));
            }
        }
    }
    buckets
}

pub(crate) fn simulate<B: PriceBars, S: Borrow<Signals>>(rules: &Rules, calendar: &[Date], markets: &[Market<B, S>], should_stop: &dyn Fn() -> bool) -> Option<Simulation> {
    let first = rules.start.map_or(0, |start| calendar.partition_point(|d| *d < start));
    let last = rules.end.map_or(calendar.len(), |end| calendar.partition_point(|d| d.day_only() <= end)).max(first);
    let fills = rules.fills;
    let buckets = entry_buckets(calendar, markets, first, last, fills.halted);
    let tradable = |s: usize, i: usize| (!fills.halted || markets[s].bars.volume(i) > 0.0) && open_for_fills(calendar, &markets[s], i);
    let locked = |s: usize, i: usize, date: Date| if fills.price_limits { lock(&markets[s].bars, i, date) } else { None };
    let mut book = Book { rules, cash: rules.capital, trades: Vec::new() };
    let mut positions: Vec<Position> = Vec::new();
    let mut held = vec![false; markets.len()];
    let mut exited = vec![false; markets.len()];
    let mut touched: Vec<usize> = Vec::new();
    let mut out = Simulation { dates: Vec::new(), equity: Vec::new(), cash: Vec::new(), holdings: Vec::new(), trades: Vec::new() };
    let mut equity = rules.capital;
    let ends = period_ends(rules, calendar);
    for (day, &date) in calendar.iter().enumerate().take(last).skip(first) {
        if (day - first).is_multiple_of(64) && should_stop() {
            return None;
        }
        let bar_today = |position: &Position| {
            let days = markets[position.stock].bars.days();
            (position.next < days.len() && days[position.next] as usize == day).then_some(position.next)
        };
        for s in touched.drain(..) {
            exited[s] = false;
        }
        positions.retain_mut(|position| {
            let Some(i) = bar_today(position).filter(|&i| tradable(position.stock, i)) else { return true };
            let stock = &markets[position.stock].bars;
            if locked(position.stock, i, date) == Some(Lock::Down) {
                if position.pending.is_none()
                    && let Some((_, Event::Full(reason))) = intrabar(rules, position, date, stock.open(i), stock.high(i), stock.low(i), true).into_iter().find(|(_, e)| matches!(e, Event::Full(_)))
                {
                    position.pending = Some(reason);
                }
                return true;
            }
            let events = match position.pending.take() {
                Some(reason) => vec![(stock.open(i), Event::Full(reason))],
                None => intrabar(rules, position, date, stock.open(i), stock.high(i), stock.low(i), true),
            };
            let bars_held = position.bars_held;
            if settle(&mut book, rules, position, date, events, bars_held) {
                held[position.stock] = false;
                exited[position.stock] = true;
                touched.push(position.stock);
                return false;
            }
            true
        });
        if let Some(add) = rules.add {
            for position in &mut positions {
                if !position.pending_add {
                    continue;
                }
                let Some(i) = bar_today(position).filter(|&i| tradable(position.stock, i)) else { continue };
                if locked(position.stock, i, date) == Some(Lock::Up) {
                    continue;
                }
                position.pending_add = false;
                let shares = (position.first_quantity as f64 * add.size).floor() as u64;
                let bars = &markets[position.stock].bars;
                if shares >= 1 && book.add(position, date, bars.open(i), shares, bars.volume(i)) {
                    position.adds += 1;
                }
            }
        }
        let rebalancing = rules.rebalance.is_none() || (day > first && ends[day - 1]);
        let free = rules.max_positions.saturating_sub(positions.len());
        let mut candidates: Vec<(usize, usize)> = if free == 0 || !rebalancing { Vec::new() } else { buckets[day - first].iter().copied().filter(|&(s, i)| !held[s] && !exited[s] && locked(s, i, date) != Some(Lock::Up)).collect() };
        let rank = |&(s, i): &(usize, usize)| markets[s].signals.borrow().rank.as_ref().map_or(0.0, |r| if r[i - 1].is_nan() { f64::NEG_INFINITY } else { r[i - 1] });
        candidates.sort_by(|a, b| rank(b).total_cmp(&rank(a)).then_with(|| markets[a.0].bars.code().cmp(markets[b.0].bars.code())));
        for (s, i) in candidates {
            if positions.len() >= rules.max_positions {
                break;
            }
            let stock = &markets[s].bars;
            let sized = markets[s].signals.borrow().sizing.as_ref().map_or(f64::NAN, |v| v[i - 1]);
            let order = match rules.size {
                Size::Equal => Order::Budget(equity / rules.max_positions as f64),
                Size::Fraction(f) => Order::Budget(equity * f),
                Size::Risk(pct) => {
                    let shares = (equity * pct / sized).floor();
                    if !(shares.is_finite() && shares >= 1.0) {
                        continue;
                    }
                    Order::Shares(shares as u64)
                }
                Size::Volatility(target) => {
                    let annual = sized * rules.periods_per_year().sqrt();
                    if !(annual.is_finite() && annual > 0.0) {
                        continue;
                    }
                    Order::Budget(equity / rules.max_positions as f64 * (target * 100.0 / annual).min(1.0))
                }
            };
            let Some((trade, price, quantity)) = book.buy(stock.code(), date, stock.open(i), order, stock.volume(i), stock.board()) else { continue };
            let mut position = Position { stock: s, next: i, last_close: stock.close(i), trade, entry: price, quantity, peak: price, favorable: 0.0, adverse: 0.0, bars_held: 0, pending: None, first_quantity: quantity, adds: 0, pending_add: false, taken: vec![false; rules.take_profit.len()], taxed: stock.sale_taxed(), board: stock.board() };
            let events = intrabar(rules, &position, date, stock.open(i), stock.high(i), stock.low(i), false);
            if settle(&mut book, rules, &mut position, date, events, 1) {
                exited[s] = true;
                touched.push(s);
                continue;
            }
            held[s] = true;
            positions.push(position);
        }
        for position in &mut positions {
            let Some(i) = bar_today(position) else { continue };
            let market = &markets[position.stock];
            let sig = market.signals.borrow();
            position.peak = position.peak.max(market.bars.high(i));
            if position.entry > 0.0 {
                position.favorable = position.favorable.max(market.bars.high(i) / position.entry - 1.0);
                position.adverse = position.adverse.min(market.bars.low(i) / position.entry - 1.0);
            }
            position.bars_held += 1;
            position.last_close = market.bars.close(i);
            position.next = i + 1;
            if position.pending.is_none()
                && let Some(exit) = sig.exits.iter().find(|e| e.when[i])
            {
                position.pending = Some(ExitReason::Signal(exit.label.clone()));
            }
            if position.pending.is_none() && rules.time_stop.is_some_and(|n| position.bars_held >= n) {
                position.pending = Some(ExitReason::TimeStop);
            }
            if position.pending.is_none() && ends[day] && sig.hold.as_ref().is_some_and(|h| !h[i]) {
                position.pending = Some(ExitReason::Rebalance);
            }
            if position.pending.is_none()
                && rules.add.is_some_and(|add| position.adds < add.max_adds)
                && sig.add.as_ref().is_some_and(|a| a[i])
            {
                position.pending_add = true;
            }
            let trade = &mut book.trades[position.trade];
            trade.bars_held = position.bars_held;
            (trade.max_favorable, trade.max_adverse) = excursion(position, position.last_close);
        }
        equity = book.cash + positions.iter().map(|p| p.quantity as f64 * p.last_close).sum::<f64>();
        out.dates.push(date);
        out.equity.push(equity);
        out.cash.push(book.cash);
        out.holdings.push(positions.len() as u32);
    }
    out.trades = book.trades;
    Some(out)
}
