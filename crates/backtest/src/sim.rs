use crate::input::{Date, PriceBars};
use crate::strategy::{Rules, Signals, Size};

#[derive(Debug, Clone, PartialEq)]
pub enum ExitReason {
    Signal(Option<String>),
    StopLoss,
    TakeProfit,
    TrailingStop,
    TimeStop,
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
    bars_held: usize,
    pending: Option<ExitReason>,
}

pub struct Market<B> {
    pub bars: B,
    pub signals: Signals,
}

struct Book<'r> {
    rules: &'r Rules,
    cash: f64,
    trades: Vec<Trade>,
}

impl Book<'_> {
    fn buy(&mut self, code: &str, date: Date, open: f64, budget: f64) -> Option<(usize, f64, u64)> {
        let costs = self.rules.costs;
        let price = open * (1.0 + costs.slippage);
        let budget = budget.min(self.cash);
        let quantity = (budget / (price * (1.0 + costs.commission))).floor();
        if quantity.is_nan() || quantity < 1.0 {
            return None;
        }
        let paid = quantity * price * (1.0 + costs.commission);
        self.cash -= paid;
        let quantity = quantity as u64;
        self.trades.push(Trade { code: code.to_string(), entry_date: date, entry_price: price, quantity, paid, exit_date: None, exit_price: None, received: 0.0, reason: None, bars_held: 0 });
        Some((self.trades.len() - 1, price, quantity))
    }

    fn sell(&mut self, position: &Position, date: Date, raw: f64, reason: ExitReason, bars_held: usize) {
        let costs = self.rules.costs;
        let price = raw * (1.0 - costs.slippage);
        let received = position.quantity as f64 * price * (1.0 - costs.commission - costs.tax);
        self.cash += received;
        let trade = &mut self.trades[position.trade];
        trade.exit_date = Some(date);
        trade.exit_price = Some(price);
        trade.received = received;
        trade.reason = Some(reason);
        trade.bars_held = bars_held;
    }
}

fn protective(rules: &Rules, position: &Position) -> Option<(f64, ExitReason)> {
    let stop = rules.stop_loss.map(|pct| (position.entry * (1.0 - pct), ExitReason::StopLoss));
    let trail = rules.trailing_stop.map(|pct| (position.peak * (1.0 - pct), ExitReason::TrailingStop));
    match (stop, trail) {
        (Some(s), Some(t)) => Some(if t.0 > s.0 { t } else { s }),
        (s, t) => s.or(t),
    }
}

fn intrabar(rules: &Rules, position: &Position, open: f64, high: f64, low: f64, gap: bool) -> Option<(f64, ExitReason)> {
    let stop = protective(rules, position);
    let take = rules.take_profit.map(|pct| position.entry * (1.0 + pct));
    if gap {
        if let Some((level, reason)) = &stop
            && open <= *level
        {
            return Some((open, reason.clone()));
        }
        if let Some(level) = take
            && open >= level
        {
            return Some((open, ExitReason::TakeProfit));
        }
    }
    if let Some((level, reason)) = stop
        && low <= level
    {
        return Some((level, reason));
    }
    if let Some(level) = take
        && high >= level
    {
        return Some((level, ExitReason::TakeProfit));
    }
    None
}

fn entry_buckets<B: PriceBars>(markets: &[Market<B>], first: usize, last: usize) -> Vec<Vec<(usize, usize)>> {
    let mut buckets: Vec<Vec<(usize, usize)>> = vec![Vec::new(); last.saturating_sub(first)];
    for (s, market) in markets.iter().enumerate() {
        let days = market.bars.days();
        for (i, signal) in market.signals.entry.iter().enumerate() {
            let Some(&day) = days.get(i + 1) else { break };
            let (signal_day, day) = (days[i] as usize, day as usize);
            if *signal && signal_day >= first && (first..last).contains(&day) && market.bars.volume(i + 1) > 0.0 {
                buckets[day - first].push((s, i + 1));
            }
        }
    }
    buckets
}

pub(crate) fn simulate<B: PriceBars>(rules: &Rules, calendar: &[Date], markets: &[Market<B>], should_stop: &dyn Fn() -> bool) -> Option<Simulation> {
    let first = rules.start.map_or(0, |start| calendar.partition_point(|d| *d < start));
    let last = rules.end.map_or(calendar.len(), |end| calendar.partition_point(|d| *d <= end)).max(first);
    let buckets = entry_buckets(markets, first, last);
    let mut book = Book { rules, cash: rules.capital, trades: Vec::new() };
    let mut positions: Vec<Position> = Vec::new();
    let mut held = vec![false; markets.len()];
    let mut exited = vec![false; markets.len()];
    let mut touched: Vec<usize> = Vec::new();
    let mut out = Simulation { dates: Vec::new(), equity: Vec::new(), cash: Vec::new(), holdings: Vec::new(), trades: Vec::new() };
    let mut equity = rules.capital;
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
            let Some(i) = bar_today(position).filter(|&i| markets[position.stock].bars.volume(i) > 0.0) else { return true };
            let stock = &markets[position.stock].bars;
            let exit = match position.pending.take() {
                Some(reason) => Some((stock.open(i), reason)),
                None => intrabar(rules, position, stock.open(i), stock.high(i), stock.low(i), true),
            };
            match exit {
                Some((price, reason)) => {
                    book.sell(position, date, price, reason, position.bars_held);
                    held[position.stock] = false;
                    exited[position.stock] = true;
                    touched.push(position.stock);
                    false
                }
                None => true,
            }
        });
        let free = rules.max_positions.saturating_sub(positions.len());
        let mut candidates: Vec<(usize, usize)> = if free == 0 { Vec::new() } else { buckets[day - first].iter().copied().filter(|&(s, _)| !held[s] && !exited[s]).collect() };
        let rank = |&(s, i): &(usize, usize)| markets[s].signals.rank.as_ref().map_or(0.0, |r| if r[i - 1].is_nan() { f64::NEG_INFINITY } else { r[i - 1] });
        candidates.sort_by(|a, b| rank(b).total_cmp(&rank(a)).then_with(|| markets[a.0].bars.code().cmp(markets[b.0].bars.code())));
        for (s, i) in candidates {
            if positions.len() >= rules.max_positions {
                break;
            }
            let stock = &markets[s].bars;
            let budget = match rules.size {
                Size::Equal => equity / rules.max_positions as f64,
                Size::Fraction(f) => equity * f,
            };
            let Some((trade, price, quantity)) = book.buy(stock.code(), date, stock.open(i), budget) else { continue };
            let mut position = Position { stock: s, next: i, last_close: stock.close(i), trade, entry: price, quantity, peak: price, bars_held: 0, pending: None };
            if let Some((level, reason)) = intrabar(rules, &position, stock.open(i), stock.high(i), stock.low(i), false) {
                position.bars_held = 1;
                book.sell(&position, date, level, reason, 1);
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
            position.peak = position.peak.max(market.bars.high(i));
            position.bars_held += 1;
            position.last_close = market.bars.close(i);
            position.next = i + 1;
            if position.pending.is_none()
                && let Some(exit) = market.signals.exits.iter().find(|e| e.when[i])
            {
                position.pending = Some(ExitReason::Signal(exit.label.clone()));
            }
            if position.pending.is_none() && rules.time_stop.is_some_and(|n| position.bars_held >= n) {
                position.pending = Some(ExitReason::TimeStop);
            }
            book.trades[position.trade].bars_held = position.bars_held;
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
