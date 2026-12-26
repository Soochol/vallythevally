use std::borrow::Borrow;

use script::program::{Every, FillAt, Period};

use crate::input::{Date, PriceBars};
use crate::strategy::{AddRule, Rules, Signals, Size};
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
    pub first_quantity: u64,
    pub added: Vec<(Date, u64)>,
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
        self.trades.push(Trade { code: code.to_string(), entry_date: date, entry_price: price, quantity, first_quantity: quantity, added: Vec::new(), paid, exit_date: None, exit_price: None, received: 0.0, reason: None, bars_held: 0, max_favorable: 0.0, max_adverse: 0.0 });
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
        trade.added.push((date, quantity));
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
        let part = Trade { code: open.code.clone(), entry_date: open.entry_date, entry_price: position.entry, quantity, first_quantity: open.first_quantity, added: Vec::new(), paid, exit_date: Some(date), exit_price: Some(price), received, reason: Some(ExitReason::TakeProfit), bars_held, max_favorable, max_adverse };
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

pub(crate) fn limit_close<B: PriceBars>(bars: &B, i: usize, date: Date) -> Option<Lock> {
    let previous = bars.close(i.checked_sub(1)?);
    if previous.is_nan() || previous <= 0.0 {
        return None;
    }
    let close = bars.close(i);
    let change = close / previous - 1.0;
    let near = price_limit(date) - 0.005;
    if change >= near && close == bars.high(i) {
        Some(Lock::Up)
    } else if change <= -near && close == bars.low(i) {
        Some(Lock::Down)
    } else {
        None
    }
}

fn closed_at_limit<B: PriceBars>(rules: &Rules, bars: &B, i: usize, date: Date) -> Option<Lock> {
    if rules.period == Period::Day { limit_close(bars, i, date) } else { lock(bars, i, date) }
}

fn close_is_final(rules: &Rules, calendar: &[Date], day: usize) -> bool {
    rules.period == Period::Day || day + 1 < calendar.len()
}

pub(crate) fn lock<B: PriceBars>(bars: &B, i: usize, date: Date) -> Option<Lock> {
    if bars.high(i) != bars.low(i) {
        return None;
    }
    limit_close(bars, i, date)
}

fn bucket(every: Every, date: Date) -> i64 {
    match every {
        Every::Weekly => (date.ordinal() + 3).div_euclid(7),
        Every::Monthly => i64::from(date.year()) * 12 + i64::from(date.month()),
        Every::Quarterly => i64::from(date.year()) * 4 + i64::from((date.month() - 1) / 3),
    }
}

pub(crate) fn period_ends(rules: &Rules, calendar: &[Date]) -> Vec<bool> {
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

fn tradable<B: PriceBars, S>(rules: &Rules, calendar: &[Date], market: &Market<B, S>, i: usize) -> bool {
    (!rules.fills.halted || market.bars.volume(i) > 0.0) && open_for_fills(calendar, market, i)
}

pub(crate) fn window(rules: &Rules, calendar: &[Date]) -> (usize, usize) {
    let first = rules.start.map_or(0, |start| calendar.partition_point(|d| *d < start));
    let last = rules.end.map_or(calendar.len(), |end| calendar.partition_point(|d| d.day_only() <= end)).max(first);
    (first, last)
}

fn entry_buckets<B: PriceBars, S: Borrow<Signals>>(rules: &Rules, calendar: &[Date], markets: &[Market<B, S>]) -> Vec<Vec<(usize, usize)>> {
    let (first, last) = window(rules, calendar);
    let mut buckets: Vec<Vec<(usize, usize)>> = vec![Vec::new(); last.saturating_sub(first)];
    for (s, market) in markets.iter().enumerate() {
        let days = market.bars.days();
        for (i, signal) in market.signals.borrow().entry.iter().enumerate() {
            if !*signal {
                continue;
            }
            let fill = match rules.buy_at {
                FillAt::Open => (i + 1..days.len()).find(|&j| open_for_fills(calendar, market, j)),
                FillAt::Close => (open_for_fills(calendar, market, i) && close_is_final(rules, calendar, days[i] as usize)).then_some(i),
            };
            let Some(fill) = fill else { continue };
            let (signal_day, day) = (days[i] as usize, days[fill] as usize);
            if signal_day >= first && (first..last).contains(&day) && (!rules.fills.halted || market.bars.volume(fill) > 0.0) {
                buckets[day - first].push((s, fill));
            }
        }
    }
    buckets
}

fn barred_from_entry<B: PriceBars>(rules: &Rules, bars: &B, i: usize, date: Date) -> bool {
    let limit = match rules.buy_at {
        FillAt::Open => lock(bars, i, date),
        FillAt::Close => closed_at_limit(rules, bars, i, date),
    };
    rules.fills.price_limits && limit == Some(Lock::Up)
}

fn open_position<B: PriceBars>(book: &mut Book, stock: usize, bars: &B, i: usize, date: Date, order: Order) -> Option<Position> {
    let raw = match book.rules.buy_at {
        FillAt::Open => bars.open(i),
        FillAt::Close => bars.close(i),
    };
    let (trade, price, quantity) = book.buy(bars.code(), date, raw, order, bars.volume(i), bars.board())?;
    Some(Position { stock, next: i, last_close: bars.close(i), trade, entry: price, quantity, peak: price, favorable: 0.0, adverse: 0.0, bars_held: 0, pending: None, first_quantity: quantity, adds: 0, pending_add: false, taken: vec![false; book.rules.take_profit.len()], taxed: bars.sale_taxed(), board: bars.board() })
}

fn entry_day_exit<B: PriceBars>(book: &mut Book, rules: &Rules, position: &mut Position, bars: &B, i: usize, date: Date) -> bool {
    if rules.buy_at == FillAt::Close {
        return false;
    }
    let events = intrabar(rules, position, date, bars.open(i), bars.high(i), bars.low(i), false);
    settle(book, rules, position, date, events, 1)
}

fn open_exit<B: PriceBars>(book: &mut Book, rules: &Rules, position: &mut Position, bars: &B, i: usize, date: Date) -> bool {
    if rules.fills.price_limits && lock(bars, i, date) == Some(Lock::Down) {
        if position.pending.is_none()
            && let Some((_, Event::Full(reason))) = intrabar(rules, position, date, bars.open(i), bars.high(i), bars.low(i), true).into_iter().find(|(_, e)| matches!(e, Event::Full(_)))
        {
            position.pending = Some(reason);
        }
        return false;
    }
    let events = match position.pending.take() {
        Some(reason) => vec![(bars.open(i), Event::Full(reason))],
        None => intrabar(rules, position, date, bars.open(i), bars.high(i), bars.low(i), true),
    };
    let bars_held = position.bars_held;
    settle(book, rules, position, date, events, bars_held)
}

fn add_fill<B: PriceBars>(book: &mut Book, rules: &Rules, add: AddRule, position: &mut Position, bars: &B, i: usize, date: Date) {
    if rules.fills.price_limits && lock(bars, i, date) == Some(Lock::Up) {
        return;
    }
    position.pending_add = false;
    let shares = (position.first_quantity as f64 * add.size).floor() as u64;
    if shares >= 1 && book.add(position, date, bars.open(i), shares, bars.volume(i)) {
        position.adds += 1;
    }
}

fn widen<B: PriceBars>(position: &mut Position, bars: &B, i: usize) {
    if position.entry > 0.0 {
        position.favorable = position.favorable.max(bars.high(i) / position.entry - 1.0);
        position.adverse = position.adverse.min(bars.low(i) / position.entry - 1.0);
    }
}

fn close_exit<B: PriceBars>(book: &mut Book, rules: &Rules, calendar: &[Date], position: &mut Position, bars: &B, i: usize) -> bool {
    let day = bars.days()[i] as usize;
    let date = calendar[day];
    let due = close_is_final(rules, calendar, day) && rules.time_stop.is_some_and(|stop| stop.at == FillAt::Close && position.bars_held >= stop.bars);
    if !due || (rules.fills.price_limits && closed_at_limit(rules, bars, i, date) == Some(Lock::Down)) {
        return false;
    }
    widen(position, bars, i);
    let bars_held = position.bars_held.max(1);
    book.sell(position, date, bars.close(i), ExitReason::TimeStop, bars_held);
    true
}

fn mark<B: PriceBars>(book: &mut Book, rules: &Rules, position: &mut Position, signals: &Signals, bars: &B, i: usize, period_end: bool) {
    let bought_at_this_close = rules.buy_at == FillAt::Close && position.bars_held == 0;
    if !bought_at_this_close {
        position.peak = position.peak.max(bars.high(i));
        widen(position, bars, i);
    }
    position.bars_held += 1;
    position.last_close = bars.close(i);
    position.next = i + 1;
    if !bought_at_this_close
        && position.pending.is_none()
        && let Some(exit) = signals.exits.iter().find(|e| e.when[i])
    {
        position.pending = Some(ExitReason::Signal(exit.label.clone()));
    }
    if position.pending.is_none() && rules.time_stop.is_some_and(|stop| stop.at == FillAt::Open && position.bars_held >= stop.bars) {
        position.pending = Some(ExitReason::TimeStop);
    }
    if position.pending.is_none() && period_end && signals.hold.as_ref().is_some_and(|h| !h[i]) {
        position.pending = Some(ExitReason::Rebalance);
    }
    if !bought_at_this_close
        && position.pending.is_none()
        && rules.add.is_some_and(|add| position.adds < add.max_adds)
        && signals.add.as_ref().is_some_and(|a| a[i])
    {
        position.pending_add = true;
    }
    let trade = &mut book.trades[position.trade];
    trade.bars_held = position.bars_held;
    (trade.max_favorable, trade.max_adverse) = excursion(position, position.last_close);
}

pub(crate) fn highest_after<B: PriceBars, S: Borrow<Signals>>(rules: &Rules, calendar: &[Date], ends: &[bool], market: &Market<B, S>, entry: usize, bought: &Trade) -> Option<f64> {
    let (_, last) = window(rules, calendar);
    let bars = &market.bars;
    let days = bars.days();
    let mut book = Book { rules, cash: f64::INFINITY, trades: Vec::new() };
    let mut position = open_position(&mut book, 0, bars, entry, calendar[days[entry] as usize], Order::Shares(bought.first_quantity))?;
    for (i, day) in days.iter().map(|&day| day as usize).enumerate().skip(entry).take_while(|&(_, day)| day < last) {
        let date = calendar[day];
        let open = tradable(rules, calendar, market, i);
        if i == entry {
            if entry_day_exit(&mut book, rules, &mut position, bars, i, date) {
                break;
            }
        } else if open {
            if open_exit(&mut book, rules, &mut position, bars, i, date) {
                break;
            }
            if let Some(&(_, quantity)) = bought.added.iter().find(|(added, _)| *added == date) {
                book.add(&mut position, date, bars.open(i), quantity, bars.volume(i));
            }
        }
        if open && close_exit(&mut book, rules, calendar, &mut position, bars, i) {
            break;
        }
        mark(&mut book, rules, &mut position, market.signals.borrow(), bars, i, ends[day]);
    }
    book.trades.first().map(|trade| trade.max_favorable)
}

pub(crate) fn simulate<B: PriceBars, S: Borrow<Signals>>(rules: &Rules, calendar: &[Date], markets: &[Market<B, S>], should_stop: &dyn Fn() -> bool) -> Option<Simulation> {
    let (first, last) = window(rules, calendar);
    let at_close = rules.buy_at == FillAt::Close;
    let buckets = entry_buckets(rules, calendar, markets);
    let tradable = |s: usize, i: usize| tradable(rules, calendar, &markets[s], i);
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
            if !open_exit(&mut book, rules, position, &markets[position.stock].bars, i, date) {
                return true;
            }
            held[position.stock] = false;
            exited[position.stock] = true;
            touched.push(position.stock);
            false
        });
        if let Some(add) = rules.add {
            for position in &mut positions {
                if !position.pending_add {
                    continue;
                }
                let Some(i) = bar_today(position).filter(|&i| tradable(position.stock, i)) else { continue };
                add_fill(&mut book, rules, add, position, &markets[position.stock].bars, i, date);
            }
        }
        let rebalancing = rules.rebalance.is_none() || (day > first && ends[day - 1]);
        let free = rules.max_positions.saturating_sub(positions.len());
        let mut candidates: Vec<(usize, usize)> = if free == 0 || !rebalancing { Vec::new() } else { buckets[day - first].iter().copied().filter(|&(s, i)| !held[s] && (at_close || !exited[s]) && !barred_from_entry(rules, &markets[s].bars, i, date)).collect() };
        let signal_bar = |i: usize| if at_close { i } else { i - 1 };
        let rank = |&(s, i): &(usize, usize)| markets[s].signals.borrow().rank.as_ref().map_or(0.0, |r| if r[signal_bar(i)].is_nan() { f64::NEG_INFINITY } else { r[signal_bar(i)] });
        candidates.sort_by(|a, b| rank(b).total_cmp(&rank(a)).then_with(|| markets[a.0].bars.code().cmp(markets[b.0].bars.code())));
        let basis = if at_close { book.cash + positions.iter().map(|p| p.quantity as f64 * bar_today(p).map_or(p.last_close, |i| markets[p.stock].bars.close(i))).sum::<f64>() } else { equity };
        for (s, i) in candidates {
            if positions.len() >= rules.max_positions {
                break;
            }
            let stock = &markets[s].bars;
            let sized = markets[s].signals.borrow().sizing.as_ref().map_or(f64::NAN, |v| v[signal_bar(i)]);
            let order = match rules.size {
                Size::Equal => Order::Budget(basis / rules.max_positions as f64),
                Size::Fraction(f) => Order::Budget(basis * f),
                Size::Risk(pct) => {
                    let shares = (basis * pct / sized).floor();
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
                    Order::Budget(basis / rules.max_positions as f64 * (target * 100.0 / annual).min(1.0))
                }
            };
            let Some(mut position) = open_position(&mut book, s, stock, i, date, order) else { continue };
            if entry_day_exit(&mut book, rules, &mut position, stock, i, date) {
                exited[s] = true;
                touched.push(s);
                continue;
            }
            held[s] = true;
            positions.push(position);
        }
        positions.retain_mut(|position| {
            let Some(i) = bar_today(position).filter(|&i| tradable(position.stock, i)) else { return true };
            if !close_exit(&mut book, rules, calendar, position, &markets[position.stock].bars, i) {
                return true;
            }
            held[position.stock] = false;
            exited[position.stock] = true;
            touched.push(position.stock);
            false
        });
        for position in &mut positions {
            let Some(i) = bar_today(position) else { continue };
            let market = &markets[position.stock];
            mark(&mut book, rules, position, market.signals.borrow(), &market.bars, i, ends[day]);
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
