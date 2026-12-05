use std::collections::HashMap;
use std::future::Future;
use std::hash::Hash;
use std::sync::{Arc, Mutex};

use domain::{KstDate, KstTime, SeriesKey, StockCode, Venue};
use futures::{FutureExt, TryFutureExt};
use futures::future::{BoxFuture, Shared};
use tokio::sync::{Semaphore, watch};

use super::health::HealthPhase;
use super::route::Picked;
use super::{
    ChartPage, Cursor, DaySummary, MarketFeatures, MarketSource, MergeScope, OrderBookSnapshot, Priority, QuoteRow, SourceError, SourceFailure, StockFundamentals, TapePage,
};
use crate::api::{self, ApiErrorCode, ApiErrorReason, Broker};
use crate::clock::Clock;
use crate::symbols::Directory;

const SECONDARY_IN_FLIGHT: usize = 8;
const OVER_BUDGET_RETRY_SECS: i64 = 1;
const OVER_BUDGET_MESSAGE: &str = "한투 보조 조회 예산을 넘어 요청하지 않았습니다";
const BARS_TTL_SECS: i64 = 60;
const FUNDAMENTALS_TTL_SECS: i64 = 60;
const QUOTES_TTL_SECS: i64 = 3;
const DAY_SUMMARY_TTL_SECS: i64 = 3;
const LIVE_TTL_SECS: i64 = 0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestKind {
    Directory,
    Fundamentals,
    Quotes,
    DaySummary,
    Bars,
    OrderBook,
    Trades,
    ProgramTrades,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Primary,
    Secondary,
}

const WHILE_PRIMARY_IS_DOWN: [(RequestKind, &[Step]); 8] = [
    (RequestKind::Directory, &[Step::Primary]),
    (RequestKind::Fundamentals, &[Step::Secondary]),
    (RequestKind::Quotes, &[Step::Secondary]),
    (RequestKind::DaySummary, &[Step::Secondary]),
    (RequestKind::Bars, &[Step::Secondary]),
    (RequestKind::OrderBook, &[Step::Secondary]),
    (RequestKind::Trades, &[Step::Secondary]),
    (RequestKind::ProgramTrades, &[Step::Primary]),
];

pub fn order(kind: RequestKind, phase: HealthPhase) -> &'static [Step] {
    match phase {
        HealthPhase::Up | HealthPhase::Suspect | HealthPhase::Recovering => &[Step::Primary],
        HealthPhase::Outage | HealthPhase::Probing => WHILE_PRIMARY_IS_DOWN.iter().find(|(known, _)| *known == kind).map_or(&[Step::Primary], |&(_, steps)| steps),
    }
}

type Flight<V> = Shared<BoxFuture<'static, Result<V, SourceError>>>;

enum Slot<V> {
    Flying(Flight<V>),
    Fresh { until: i64, value: V },
}

struct Memo<K, V> {
    clock: Clock,
    ttl_secs: i64,
    slots: Mutex<HashMap<K, Slot<V>>>,
}

impl<K, V> Memo<K, V>
where
    K: Hash + Eq + Clone,
    V: Clone + Send + Sync + 'static,
{
    fn new(clock: Clock, ttl_secs: i64) -> Self {
        Memo { clock, ttl_secs, slots: Mutex::new(HashMap::new()) }
    }

    async fn answer(&self, key: K, start: impl FnOnce() -> BoxFuture<'static, Result<V, SourceError>>) -> Result<V, SourceError> {
        let flight = {
            let mut slots = self.slots.lock().expect("보조 답 잠금");
            let now = self.clock.now().unix();
            match slots.get(&key) {
                Some(Slot::Fresh { until, value }) if *until > now => return Ok(value.clone()),
                Some(Slot::Flying(flight)) => flight.clone(),
                Some(Slot::Fresh { .. }) | None => {
                    slots.retain(|_, slot| match slot {
                        Slot::Fresh { until, .. } => *until > now,
                        Slot::Flying(_) => true,
                    });
                    let flight = start().shared();
                    slots.insert(key.clone(), Slot::Flying(flight.clone()));
                    flight
                }
            }
        };
        let answer = flight.clone().await;
        self.settle(key, &flight, &answer);
        answer
    }

    fn settle(&self, key: K, flight: &Flight<V>, answer: &Result<V, SourceError>) {
        let mut slots = self.slots.lock().expect("보조 답 잠금");
        if !matches!(slots.get(&key), Some(Slot::Flying(current)) if current.ptr_eq(flight)) {
            return;
        }
        match answer {
            Ok(value) => {
                let until = self.clock.now().unix() + self.ttl_secs;
                slots.insert(key, Slot::Fresh { until, value: value.clone() });
            }
            Err(_) => {
                slots.remove(&key);
            }
        }
    }
}

struct Answers {
    fundamentals: Memo<StockCode, Option<StockFundamentals>>,
    quotes: Memo<Vec<(StockCode, Venue)>, Vec<QuoteRow>>,
    day_summary: Memo<(StockCode, Venue), DaySummary>,
    bars: Memo<(SeriesKey, KstDate, Option<Cursor>), ChartPage>,
    order_book: Memo<(StockCode, Venue), OrderBookSnapshot>,
    trades: Memo<(StockCode, Venue, Option<Cursor>), TapePage<api::TradePrint>>,
}

impl Answers {
    fn new(clock: &Clock) -> Self {
        Answers {
            fundamentals: Memo::new(clock.clone(), FUNDAMENTALS_TTL_SECS),
            quotes: Memo::new(clock.clone(), QUOTES_TTL_SECS),
            day_summary: Memo::new(clock.clone(), DAY_SUMMARY_TTL_SECS),
            bars: Memo::new(clock.clone(), BARS_TTL_SECS),
            order_book: Memo::new(clock.clone(), LIVE_TTL_SECS),
            trades: Memo::new(clock.clone(), LIVE_TTL_SECS),
        }
    }
}

enum Lane<'a> {
    Primary(&'a Arc<dyn MarketSource>),
    Secondary(&'a Arc<dyn MarketSource>),
}

pub struct FailoverSource {
    primary: Arc<dyn MarketSource>,
    secondary: Option<Arc<dyn MarketSource>>,
    health: watch::Receiver<HealthPhase>,
    budget: Arc<Semaphore>,
    answers: Answers,
    clock: Clock,
}

impl FailoverSource {
    pub fn new(primary: Arc<dyn MarketSource>, secondary: Option<Arc<dyn MarketSource>>, health: watch::Receiver<HealthPhase>, clock: Clock) -> Self {
        FailoverSource { primary, secondary, health, budget: Arc::new(Semaphore::new(SECONDARY_IN_FLIGHT)), answers: Answers::new(&clock), clock }
    }

    pub fn picked(&self, kind: RequestKind) -> Picked<dyn MarketSource> {
        match self.lane(kind) {
            Lane::Primary(source) => Picked { broker: Broker::Kiwoom, source: source.clone() },
            Lane::Secondary(source) => Picked { broker: Broker::Kis, source: source.clone() },
        }
    }

    pub fn chart_page_from(&self, key: SeriesKey, base: KstDate, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> BoxFuture<'_, Result<(Broker, ChartPage), SourceError>> {
        match self.lane(RequestKind::Bars) {
            Lane::Primary(primary) => primary.chart_page(key, base, cursor, priority, scope).map_ok(|page| (Broker::Kiwoom, page)).boxed(),
            Lane::Secondary(secondary) => {
                let secondary = secondary.clone();
                let asked = (key, base, cursor.clone());
                self.answers.bars.answer(asked, move || self.budgeted(async move { secondary.chart_page(key, base, cursor, priority, scope).await })).map_ok(|page| (Broker::Kis, page)).boxed()
            }
        }
    }

    fn lane(&self, kind: RequestKind) -> Lane<'_> {
        let phase = *self.health.borrow();
        match (order(kind, phase).first(), &self.secondary) {
            (Some(Step::Secondary), Some(secondary)) => Lane::Secondary(secondary),
            _ => Lane::Primary(&self.primary),
        }
    }

    fn budgeted<T: Send + 'static>(&self, call: impl Future<Output = Result<T, SourceError>> + Send + 'static) -> BoxFuture<'static, Result<T, SourceError>> {
        let (budget, clock) = (self.budget.clone(), self.clock.clone());
        async move {
            let Ok(_permit) = budget.try_acquire_owned() else { return Err(over_budget(clock.now())) };
            call.await
        }
        .boxed()
    }
}

fn over_budget(now: KstTime) -> SourceError {
    SourceError::Failed(SourceFailure {
        code: ApiErrorCode::KiwoomUnavailable,
        reason: ApiErrorReason::RateLimited,
        message: OVER_BUDGET_MESSAGE.into(),
        retry_at: Some(now.plus_secs(OVER_BUDGET_RETRY_SECS)),
        manual_action_required: false,
    })
}

impl MarketSource for FailoverSource {
    fn features(&self) -> MarketFeatures {
        self.primary.features()
    }

    fn outage(&self) -> Option<SourceError> {
        match self.lane(RequestKind::Bars) {
            Lane::Primary(source) | Lane::Secondary(source) => source.outage(),
        }
    }

    fn list_outage(&self) -> Option<SourceError> {
        self.primary.list_outage()
    }

    fn until_outage(&self) -> BoxFuture<'_, SourceError> {
        Box::pin(async move {
            let mut phase = self.health.clone();
            loop {
                let (Lane::Primary(source) | Lane::Secondary(source)) = self.lane(RequestKind::Bars);
                tokio::select! {
                    error = source.until_outage() => return error,
                    changed = phase.changed() => {
                        if changed.is_err() {
                            return source.until_outage().await;
                        }
                    }
                }
            }
        })
    }

    fn until_list_outage(&self) -> BoxFuture<'_, SourceError> {
        self.primary.until_list_outage()
    }

    fn directory(&self, priority: Priority) -> BoxFuture<'_, Result<Directory, SourceError>> {
        self.primary.directory(priority)
    }

    fn fundamentals(&self, code: StockCode, priority: Priority) -> BoxFuture<'_, Result<Option<StockFundamentals>, SourceError>> {
        match self.lane(RequestKind::Fundamentals) {
            Lane::Primary(primary) => primary.fundamentals(code, priority),
            Lane::Secondary(secondary) => {
                let secondary = secondary.clone();
                self.answers.fundamentals.answer(code, move || self.budgeted(async move { secondary.fundamentals(code, priority).await })).boxed()
            }
        }
    }

    fn quotes(&self, rows: Vec<(StockCode, Venue)>, priority: Priority) -> BoxFuture<'_, Result<Vec<QuoteRow>, SourceError>> {
        match self.lane(RequestKind::Quotes) {
            Lane::Primary(primary) => primary.quotes(rows, priority),
            Lane::Secondary(secondary) => {
                let secondary = secondary.clone();
                self.answers.quotes.answer(rows.clone(), move || self.budgeted(async move { secondary.quotes(rows, priority).await })).boxed()
            }
        }
    }

    fn day_summary(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<DaySummary, SourceError>> {
        match self.lane(RequestKind::DaySummary) {
            Lane::Primary(primary) => primary.day_summary(code, venue, priority),
            Lane::Secondary(secondary) => {
                let secondary = secondary.clone();
                self.answers.day_summary.answer((code, venue), move || self.budgeted(async move { secondary.day_summary(code, venue, priority).await })).boxed()
            }
        }
    }

    fn chart_page(&self, key: SeriesKey, base: KstDate, cursor: Option<Cursor>, priority: Priority, scope: MergeScope) -> BoxFuture<'_, Result<ChartPage, SourceError>> {
        self.chart_page_from(key, base, cursor, priority, scope).map_ok(|(_, page)| page).boxed()
    }

    fn order_book(&self, code: StockCode, venue: Venue, priority: Priority) -> BoxFuture<'_, Result<OrderBookSnapshot, SourceError>> {
        match self.lane(RequestKind::OrderBook) {
            Lane::Primary(primary) => primary.order_book(code, venue, priority),
            Lane::Secondary(secondary) => {
                let secondary = secondary.clone();
                self.answers.order_book.answer((code, venue), move || self.budgeted(async move { secondary.order_book(code, venue, priority).await })).boxed()
            }
        }
    }

    fn trades_page(&self, code: StockCode, venue: Venue, cursor: Option<Cursor>, priority: Priority) -> BoxFuture<'_, Result<TapePage<api::TradePrint>, SourceError>> {
        match self.lane(RequestKind::Trades) {
            Lane::Primary(primary) => primary.trades_page(code, venue, cursor, priority),
            Lane::Secondary(secondary) => {
                let secondary = secondary.clone();
                let asked = (code, venue, cursor.clone());
                self.answers.trades.answer(asked, move || self.budgeted(async move { secondary.trades_page(code, venue, cursor, priority).await })).boxed()
            }
        }
    }

    fn trades_cursor_at(&self, until_sec: u32) -> Option<Cursor> {
        match self.lane(RequestKind::Trades) {
            Lane::Primary(source) | Lane::Secondary(source) => source.trades_cursor_at(until_sec),
        }
    }

    fn program_trades_page(&self, code: StockCode, today: KstDate, cursor: Option<Cursor>, priority: Priority) -> BoxFuture<'_, Result<TapePage<api::ProgramTradePoint>, SourceError>> {
        self.primary.program_trades_page(code, today, cursor, priority)
    }

    fn supports_past_program_trades(&self) -> bool {
        self.primary.supports_past_program_trades()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;

    use domain::{Feed, Period};

    use super::*;
    use crate::clock::kst;
    use crate::market_source::health::HealthBoard;

    const ALL_KINDS: [RequestKind; 8] = [
        RequestKind::Directory,
        RequestKind::Fundamentals,
        RequestKind::Quotes,
        RequestKind::DaySummary,
        RequestKind::Bars,
        RequestKind::OrderBook,
        RequestKind::Trades,
        RequestKind::ProgramTrades,
    ];
    const ALL_PHASES: [HealthPhase; 5] = [HealthPhase::Up, HealthPhase::Suspect, HealthPhase::Outage, HealthPhase::Probing, HealthPhase::Recovering];

    struct Fake {
        name: &'static str,
        calls: Mutex<Vec<&'static str>>,
        gate: watch::Sender<bool>,
        failing: AtomicBool,
        outage_after: AtomicUsize,
    }

    impl Fake {
        fn new(name: &'static str) -> Arc<Self> {
            Arc::new(Fake { name, calls: Mutex::default(), gate: watch::channel(true).0, failing: AtomicBool::new(false), outage_after: AtomicUsize::new(0) })
        }

        fn calls(&self) -> Vec<&'static str> {
            self.calls.lock().unwrap().clone()
        }

        fn count(&self, method: &str) -> usize {
            self.calls().iter().filter(|called| **called == method).count()
        }

        fn hold(&self) {
            self.gate.send_replace(false);
        }

        fn release(&self) {
            self.gate.send_replace(true);
        }

        fn serve<T: Send + 'static>(&self, method: &'static str, value: T) -> BoxFuture<'_, Result<T, SourceError>> {
            self.calls.lock().unwrap().push(method);
            let mut gate = self.gate.subscribe();
            Box::pin(async move {
                let _ = gate.wait_for(|open| *open).await;
                if self.failing.load(Ordering::SeqCst) { Err(SourceError::Malformed(format!("{} 실패", self.name))) } else { Ok(value) }
            })
        }

        fn cursor(&self) -> Option<Cursor> {
            Some(Cursor::new(self.name))
        }
    }

    impl MarketSource for Fake {
        fn features(&self) -> MarketFeatures {
            MarketFeatures::NONE
        }

        fn outage(&self) -> Option<SourceError> {
            Some(SourceError::Malformed(format!("{} 장애", self.name)))
        }

        fn list_outage(&self) -> Option<SourceError> {
            None
        }

        fn until_outage(&self) -> BoxFuture<'_, SourceError> {
            let error = SourceError::Malformed(format!("{} 장애", self.name));
            if self.outage_after.load(Ordering::SeqCst) == 0 { Box::pin(std::future::pending()) } else { Box::pin(async move { error }) }
        }

        fn until_list_outage(&self) -> BoxFuture<'_, SourceError> {
            Box::pin(std::future::pending())
        }

        fn directory(&self, _: Priority) -> BoxFuture<'_, Result<Directory, SourceError>> {
            self.serve("directory", Directory::build(Vec::new()))
        }

        fn fundamentals(&self, _: StockCode, _: Priority) -> BoxFuture<'_, Result<Option<StockFundamentals>, SourceError>> {
            self.serve("fundamentals", None)
        }

        fn quotes(&self, _: Vec<(StockCode, Venue)>, _: Priority) -> BoxFuture<'_, Result<Vec<QuoteRow>, SourceError>> {
            self.serve("quotes", Vec::new())
        }

        fn day_summary(&self, _: StockCode, _: Venue, _: Priority) -> BoxFuture<'_, Result<DaySummary, SourceError>> {
            self.serve("day_summary", DaySummary::default())
        }

        fn chart_page(&self, _: SeriesKey, _: KstDate, _: Option<Cursor>, _: Priority, _: MergeScope) -> BoxFuture<'_, Result<ChartPage, SourceError>> {
            self.serve("chart_page", ChartPage { bars: Vec::new(), next: self.cursor() })
        }

        fn order_book(&self, _: StockCode, _: Venue, _: Priority) -> BoxFuture<'_, Result<OrderBookSnapshot, SourceError>> {
            let book = OrderBookSnapshot { asks: Vec::new(), bids: Vec::new(), total_ask_quantity: 0, total_bid_quantity: 0, after_hours_ask_quantity: None, after_hours_bid_quantity: None, book_time: None, expected: None };
            self.serve("order_book", book)
        }

        fn trades_page(&self, _: StockCode, _: Venue, _: Option<Cursor>, _: Priority) -> BoxFuture<'_, Result<TapePage<api::TradePrint>, SourceError>> {
            self.serve("trades_page", TapePage { rows: Vec::new(), skipped: 0, next: self.cursor() })
        }

        fn program_trades_page(&self, _: StockCode, _: KstDate, _: Option<Cursor>, _: Priority) -> BoxFuture<'_, Result<TapePage<api::ProgramTradePoint>, SourceError>> {
            self.serve("program_trades_page", TapePage { rows: Vec::new(), skipped: 0, next: self.cursor() })
        }
    }

    struct Rig {
        primary: Arc<Fake>,
        secondary: Arc<Fake>,
        board: HealthBoard,
        clock: Clock,
        source: Arc<FailoverSource>,
    }

    fn rig_with(secondary_present: bool) -> Rig {
        let (primary, secondary) = (Fake::new("primary"), Fake::new("secondary"));
        let board = HealthBoard::new();
        let clock = Clock::fake(kst(KstDate::new(2026, 12, 7).unwrap(), 10, 0, 0));
        let second: Option<Arc<dyn MarketSource>> = secondary_present.then(|| secondary.clone() as Arc<dyn MarketSource>);
        let source = Arc::new(FailoverSource::new(primary.clone(), second, board.subscribe(Broker::Kiwoom), clock.clone()));
        Rig { primary, secondary, board, clock, source }
    }

    fn rig() -> Rig {
        rig_with(true)
    }

    fn in_phase(rig: &Rig, phase: HealthPhase) {
        rig.board.publish(Broker::Kiwoom, phase);
    }

    fn code(text: &str) -> StockCode {
        StockCode::parse(text).unwrap()
    }

    fn key() -> SeriesKey {
        SeriesKey { feed: Feed::Stock(code("005930"), Venue::Combined), period: Period::Day }
    }

    fn base() -> KstDate {
        KstDate::new(2026, 12, 7).unwrap()
    }

    async fn bars(source: &FailoverSource) -> Result<ChartPage, SourceError> {
        source.chart_page(key(), base(), None, Priority::Screen, MergeScope::Shared).await
    }

    async fn one_of_each(source: &FailoverSource) {
        let samsung = code("005930");
        source.fundamentals(samsung, Priority::Screen).await.unwrap();
        source.quotes(vec![(samsung, Venue::Combined)], Priority::Screen).await.unwrap();
        source.day_summary(samsung, Venue::Combined, Priority::Screen).await.unwrap();
        bars(source).await.unwrap();
        source.order_book(samsung, Venue::Combined, Priority::Screen).await.unwrap();
        source.trades_page(samsung, Venue::Combined, None, Priority::Screen).await.unwrap();
        source.directory(Priority::Screen).await.unwrap();
        source.program_trades_page(samsung, base(), None, Priority::Screen).await.unwrap();
    }

    #[test]
    fn the_order_table_sends_everything_but_the_listing_and_program_trades_to_the_secondary_while_the_primary_is_down() {
        for kind in ALL_KINDS {
            for phase in ALL_PHASES {
                let down = matches!(phase, HealthPhase::Outage | HealthPhase::Probing);
                let stays = matches!(kind, RequestKind::Directory | RequestKind::ProgramTrades);
                let expected: &[Step] = if down && !stays { &[Step::Secondary] } else { &[Step::Primary] };
                assert_eq!(order(kind, phase), expected, "{kind:?} {phase:?}");
            }
        }
    }

    #[tokio::test]
    async fn while_the_primary_is_up_nothing_reaches_the_secondary() {
        for phase in [HealthPhase::Up, HealthPhase::Suspect, HealthPhase::Recovering] {
            let rig = rig();
            in_phase(&rig, phase);
            one_of_each(&rig.source).await;
            assert_eq!(rig.primary.calls().len(), 8, "{phase:?}");
            assert!(rig.secondary.calls().is_empty(), "{phase:?}");
        }
    }

    #[tokio::test]
    async fn while_the_primary_is_down_each_request_goes_where_the_table_says() {
        for phase in [HealthPhase::Outage, HealthPhase::Probing] {
            let rig = rig();
            in_phase(&rig, phase);
            one_of_each(&rig.source).await;
            assert_eq!(rig.primary.calls(), ["directory", "program_trades_page"], "{phase:?}");
            assert_eq!(rig.secondary.calls(), ["fundamentals", "quotes", "day_summary", "chart_page", "order_book", "trades_page"], "{phase:?}");
        }
    }

    #[tokio::test]
    async fn the_answer_names_the_source_that_gave_it() {
        let rig = rig();
        let page = |from: (Broker, ChartPage)| (from.0, from.1.next);
        let ask = || rig.source.chart_page_from(key(), base(), None, Priority::Screen, MergeScope::Shared);
        assert_eq!(page(ask().await.unwrap()), (Broker::Kiwoom, Some(Cursor::new("primary"))));
        in_phase(&rig, HealthPhase::Outage);
        assert_eq!(page(ask().await.unwrap()), (Broker::Kis, Some(Cursor::new("secondary"))));
        assert_eq!(rig.source.picked(RequestKind::Bars).broker, Broker::Kis);
        assert_eq!(rig.source.picked(RequestKind::Directory).broker, Broker::Kiwoom);
        in_phase(&rig, HealthPhase::Recovering);
        assert_eq!(page(ask().await.unwrap()), (Broker::Kiwoom, Some(Cursor::new("primary"))));
    }

    #[tokio::test]
    async fn without_a_secondary_the_primary_answers_through_an_outage() {
        let rig = rig_with(false);
        in_phase(&rig, HealthPhase::Outage);
        one_of_each(&rig.source).await;
        assert_eq!(rig.primary.calls().len(), 8);
        assert_eq!(rig.source.picked(RequestKind::Bars).broker, Broker::Kiwoom);
    }

    #[tokio::test]
    async fn a_failed_secondary_answer_is_the_error_and_is_not_kept() {
        let rig = rig();
        in_phase(&rig, HealthPhase::Outage);
        rig.secondary.failing.store(true, Ordering::SeqCst);
        assert_eq!(bars(&rig.source).await, Err(SourceError::Malformed("secondary 실패".into())));
        rig.secondary.failing.store(false, Ordering::SeqCst);
        assert_eq!(bars(&rig.source).await.unwrap().next, Some(Cursor::new("secondary")));
        assert_eq!(rig.secondary.count("chart_page"), 2);
        assert_eq!(rig.primary.count("chart_page"), 0);
    }

    #[tokio::test]
    async fn the_same_chart_asked_by_many_at_once_costs_one_secondary_call() {
        let rig = rig();
        in_phase(&rig, HealthPhase::Outage);
        rig.secondary.hold();
        let asks: Vec<_> = (0..12)
            .map(|_| {
                let source = rig.source.clone();
                tokio::spawn(async move { bars(&source).await })
            })
            .collect();
        for _ in 0..50 {
            tokio::task::yield_now().await;
        }
        assert_eq!(rig.secondary.count("chart_page"), 1);
        rig.secondary.release();
        for ask in asks {
            assert_eq!(ask.await.unwrap().unwrap().next, Some(Cursor::new("secondary")));
        }
        assert_eq!(rig.secondary.count("chart_page"), 1);
    }

    #[tokio::test]
    async fn a_chart_is_kept_for_a_minute_and_a_quote_for_three_seconds_but_the_book_and_tape_are_never_kept() {
        let rig = rig();
        in_phase(&rig, HealthPhase::Outage);
        let samsung = code("005930");
        let source = &rig.source;
        for _ in 0..2 {
            bars(source).await.unwrap();
            source.quotes(vec![(samsung, Venue::Combined)], Priority::Screen).await.unwrap();
            source.order_book(samsung, Venue::Combined, Priority::Screen).await.unwrap();
            source.trades_page(samsung, Venue::Combined, None, Priority::Screen).await.unwrap();
        }
        let counts = ["chart_page", "quotes", "order_book", "trades_page"].map(|method| rig.secondary.count(method));
        assert_eq!(counts, [1, 1, 2, 2]);
        rig.clock.jump(4);
        bars(source).await.unwrap();
        source.quotes(vec![(samsung, Venue::Combined)], Priority::Screen).await.unwrap();
        assert_eq!((rig.secondary.count("chart_page"), rig.secondary.count("quotes")), (1, 2));
        rig.clock.jump(60);
        bars(source).await.unwrap();
        assert_eq!(rig.secondary.count("chart_page"), 2);
    }

    #[tokio::test]
    async fn different_charts_are_not_mixed_up() {
        let rig = rig();
        in_phase(&rig, HealthPhase::Outage);
        let other = SeriesKey { feed: Feed::Stock(code("000660"), Venue::Combined), period: Period::Day };
        bars(&rig.source).await.unwrap();
        rig.source.chart_page(other, base(), None, Priority::Screen, MergeScope::Shared).await.unwrap();
        rig.source.chart_page(key(), base(), Some(Cursor::new("20261101")), Priority::Screen, MergeScope::Shared).await.unwrap();
        assert_eq!(rig.secondary.count("chart_page"), 3);
    }

    #[tokio::test]
    async fn past_the_budget_a_request_is_refused_at_once_instead_of_waiting() {
        let rig = rig();
        in_phase(&rig, HealthPhase::Outage);
        rig.secondary.hold();
        let held: Vec<_> = (0..SECONDARY_IN_FLIGHT)
            .map(|index| {
                let source = rig.source.clone();
                let stock = StockCode::parse(&format!("{:06}", index + 1)).unwrap();
                tokio::spawn(async move { source.fundamentals(stock, Priority::Screen).await })
            })
            .collect();
        for _ in 0..50 {
            tokio::task::yield_now().await;
        }
        assert_eq!(rig.secondary.count("fundamentals"), SECONDARY_IN_FLIGHT);
        let refused = tokio::time::timeout(Duration::from_secs(5), rig.source.fundamentals(code("999999"), Priority::Screen)).await.expect("기다리지 않는다");
        let Err(SourceError::Failed(failure)) = refused else { panic!("예산 초과는 실패다: {refused:?}") };
        assert_eq!(failure.reason, ApiErrorReason::RateLimited);
        assert_eq!(failure.retry_at, Some(rig.clock.now().plus_secs(OVER_BUDGET_RETRY_SECS)));
        assert_eq!(rig.secondary.count("fundamentals"), SECONDARY_IN_FLIGHT);
        rig.secondary.release();
        for ask in held {
            ask.await.unwrap().unwrap();
        }
        rig.source.fundamentals(code("999999"), Priority::Screen).await.unwrap();
    }

    #[tokio::test]
    async fn an_outage_signal_follows_the_source_in_use() {
        let rig = rig();
        rig.secondary.outage_after.store(1, Ordering::SeqCst);
        assert_eq!(rig.source.outage(), Some(SourceError::Malformed("primary 장애".into())));
        let waiting = tokio::spawn({
            let source = rig.source.clone();
            async move { source.until_outage().await }
        });
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        assert!(!waiting.is_finished());
        in_phase(&rig, HealthPhase::Outage);
        assert_eq!(waiting.await.unwrap(), SourceError::Malformed("secondary 장애".into()));
        assert_eq!(rig.source.outage(), Some(SourceError::Malformed("secondary 장애".into())));
    }
}
