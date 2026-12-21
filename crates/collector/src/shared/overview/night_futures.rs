use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use broker_io::kis::auth::{KisAuth, KisCredentials};
use broker_io::kis::futures_master::{FuturesContract, FuturesMasterDownload, load_kospi200_futures_master, select_contract_at};
use broker_io::kis::futures_night::{NIGHT_FUTURES_TR_ID, NightFuturesTick, parse_night_futures_ticks};
use broker_io::kis::stream::{Connector, KisStream, StreamEvent, Subscription, WebSocketConnector};
use broker_io::kis::transport::Transport as KisTransport;
use broker_io::market_source::IndexFutures;
use browser_contract::Market as ApiMarket;
use domain::{KstDate, KstTime, TimeOfDay};
use market_time::{Clock, next_daily};
use server::market_overview::{
    Sample, SampleBook, SampleValue, futures_night_start_day, is_futures_night_open_for_start_day, minute_floor,
};
use shared_data::CollectorPaths;
use tokio::sync::watch;

use super::samples::{SAMPLES_FOLDER, default_futures_master};

const NIGHT_OPENS: TimeOfDay = match TimeOfDay::hms(18, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const NIGHT_CLOSES: TimeOfDay = match TimeOfDay::hms(6, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const NIGHT_END_FLUSH: TimeOfDay = match TimeOfDay::hms(6, 1, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const FLUSH_INTERVAL: Duration = Duration::from_secs(1);
const IDLE_CHECK_SECS: i64 = 60;
const RETRY_WAIT_SECS: i64 = 60;

#[derive(Debug, Clone, PartialEq)]
struct MinuteSnapshot {
    price: f64,
    base_price: f64,
    open_interest: Option<i64>,
    volume: Option<i64>,
}

#[derive(Debug, Clone)]
struct PendingMinute {
    minute: KstTime,
    contract_code: String,
    contract_month: String,
    snapshot: MinuteSnapshot,
    received_at: KstTime,
    last_written: Option<MinuteSnapshot>,
}

impl PendingMinute {
    fn changed_since_last_write(&self) -> bool {
        self.last_written.as_ref() != Some(&self.snapshot)
    }

    fn to_sample(&self) -> Sample {
        Sample {
            at: self.minute.unix(),
            received_at: self.received_at.unix(),
            market: ApiMarket::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: self.contract_code.clone(),
                contract_month: self.contract_month.clone(),
                price: self.snapshot.price,
                base_price: self.snapshot.base_price,
                basis: None,
                open_interest: self.snapshot.open_interest,
                volume: self.snapshot.volume,
            },
        }
    }
}

#[derive(Debug, Default)]
pub struct NightMinuteAggregator {
    active: Option<PendingMinute>,
    last_minute: Option<KstTime>,
    emitted_any: bool,
}

impl NightMinuteAggregator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn on_tick(&mut self, tick: &NightFuturesTick, contract: &FuturesContract, session_start_day: KstDate, received_at: KstTime) -> Vec<Sample> {
        if tick.contract_code != contract.code {
            return Vec::new();
        }
        let tick_date = if tick.trade_time >= NIGHT_OPENS {
            session_start_day
        } else if tick.trade_time <= NIGHT_CLOSES {
            session_start_day.add_days(1)
        } else {
            return Vec::new();
        };
        let tick_time = KstTime::from_kst_civil(tick_date, tick.trade_time);
        let minute = minute_floor(tick_time);
        if self.last_minute.is_some_and(|last| minute < last) {
            return Vec::new();
        }
        let snapshot = MinuteSnapshot {
            price: tick.price,
            base_price: tick.base_price,
            open_interest: tick.open_interest,
            volume: tick.volume,
        };
        let mut emitted = Vec::new();
        match self.active.as_mut() {
            Some(active) if minute < active.minute => return Vec::new(),
            Some(active) if minute == active.minute => {
                active.snapshot = snapshot;
                active.received_at = received_at;
                return Vec::new();
            }
            Some(active) => {
                if active.changed_since_last_write() {
                    emitted.push(active.to_sample());
                }
                self.active = Some(PendingMinute {
                    minute,
                    contract_code: contract.code.clone(),
                    contract_month: contract.month_yyyymm(),
                    snapshot,
                    received_at,
                    last_written: None,
                });
                self.last_minute = Some(minute);
            }
            None => {
                let mut bucket = PendingMinute {
                    minute,
                    contract_code: contract.code.clone(),
                    contract_month: contract.month_yyyymm(),
                    snapshot,
                    received_at,
                    last_written: None,
                };
                if !self.emitted_any {
                    emitted.push(bucket.to_sample());
                    bucket.last_written = Some(bucket.snapshot.clone());
                    self.emitted_any = true;
                }
                self.active = Some(bucket);
                self.last_minute = Some(minute);
            }
        }
        emitted
    }

    pub fn flush_due(&mut self, now: KstTime) -> Option<Sample> {
        let is_due = self.active.as_ref().is_some_and(|bucket| minute_floor(now) > bucket.minute);
        if !is_due {
            return None;
        }
        self.flush_all()
    }

    pub fn flush_all(&mut self) -> Option<Sample> {
        let bucket = self.active.take()?;
        bucket.changed_since_last_write().then(|| bucket.to_sample())
    }
}

pub fn active_night_session_start_day(now: KstTime, is_trading_day: impl Fn(KstDate) -> bool) -> Option<KstDate> {
    let start_day = futures_night_start_day(now)?;
    is_futures_night_open_for_start_day(start_day, is_trading_day).then_some(start_day)
}

pub fn night_session_end_at(start_day: KstDate) -> KstTime {
    KstTime::from_kst_civil(start_day.add_days(1), NIGHT_END_FLUSH)
}

async fn wait_shutdown(shutdown: &mut watch::Receiver<bool>) {
    let _ = shutdown.wait_for(|stop| *stop).await;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionExit {
    Ended,
    Stopped,
    InUseElsewhere,
}

async fn run_night_session_inner(
    start_day: KstDate,
    contract: FuturesContract,
    connector: Box<dyn Connector>,
    auth: KisAuth,
    samples: &SampleBook,
    clock: Clock,
    mut shutdown: watch::Receiver<bool>,
) -> SessionExit {
    let end_at = night_session_end_at(start_day);
    if *shutdown.borrow() {
        return SessionExit::Stopped;
    }
    if clock.now() >= end_at {
        return SessionExit::Ended;
    }
    let session_day_now = KstTime::from_kst_civil(start_day, NIGHT_OPENS);
    samples.roll_over(session_day_now).await;
    let ticket = samples.ticket();
    let (stream, mut events) = KisStream::spawn(connector, auth);
    stream.set_desired(BTreeSet::from([Subscription {
        tr_id: NIGHT_FUTURES_TR_ID.to_owned(),
        tr_key: contract.code.clone(),
    }]));

    let mut aggregator = NightMinuteAggregator::new();
    let end_sleep = clock.sleep_until(end_at);
    tokio::pin!(end_sleep);
    let mut flush_tick = tokio::time::interval(FLUSH_INTERVAL);
    flush_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    flush_tick.tick().await;

    let exit = loop {
        tokio::select! {
            biased;
            () = wait_shutdown(&mut shutdown) => break SessionExit::Stopped,
            () = &mut end_sleep => break SessionExit::Ended,
            event = events.recv() => match event {
                None => break SessionExit::Ended,
                Some(StreamEvent::Frame(frame)) => {
                    let received_at = clock.now();
                    for tick in parse_night_futures_ticks(&frame) {
                        for sample in aggregator.on_tick(&tick, &contract, start_day, received_at) {
                            samples.upsert(session_day_now, sample, ticket).await;
                        }
                    }
                }
                Some(StreamEvent::Disconnected(end)) => {
                    tracing::warn!(?end, contract = %contract.code, "한투 야간선물 실시간 연결이 끊겨 재연결을 기다립니다");
                    if let Some(sample) = aggregator.flush_all() {
                        samples.upsert(session_day_now, sample, ticket).await;
                    }
                }
                Some(StreamEvent::InUseElsewhere) => {
                    tracing::warn!(contract = %contract.code, "한투 야간선물 실시간 접속이 다른 곳에서 사용 중이라 세션을 멈춥니다");
                    break SessionExit::InUseElsewhere;
                }
                Some(StreamEvent::Registered { subscription, .. }) => {
                    tracing::info!(tr_id = %subscription.tr_id, tr_key = %subscription.tr_key, "한투 야간선물 실시간 구독을 등록했습니다");
                }
                Some(StreamEvent::Rejected { subscription, failure }) => {
                    tracing::warn!(?subscription, %failure, "한투 야간선물 실시간 구독이 거절됐습니다");
                }
                Some(StreamEvent::Sealed(sealed)) => {
                    tracing::debug!(tr_id = %sealed.tr_id, count = sealed.count, "한투 야간선물 암호화 프레임을 건너뜁니다");
                }
            },
            _ = flush_tick.tick() => {
                let now = clock.now();
                if let Some(sample) = aggregator.flush_due(now) {
                    samples.upsert(session_day_now, sample, ticket).await;
                }
                if now >= end_at {
                    break SessionExit::Ended;
                }
            }
        }
    };

    if let Some(sample) = aggregator.flush_all() {
        samples.upsert(session_day_now, sample, ticket).await;
    }
    drop(stream);
    drop(events);
    exit
}

pub async fn run_night_session(
    start_day: KstDate,
    contract: FuturesContract,
    connector: Box<dyn Connector>,
    auth: KisAuth,
    samples: &SampleBook,
    clock: Clock,
    shutdown: watch::Receiver<bool>,
) {
    let _ = run_night_session_inner(start_day, contract, connector, auth, samples, clock, shutdown).await;
}

pub type ConnectorFactory = Arc<dyn Fn() -> Box<dyn Connector> + Send + Sync>;

pub struct NightFuturesCollector {
    shared_dir: PathBuf,
    calendar_paths: CollectorPaths,
    kis_transport: Arc<dyn KisTransport>,
    connector_factory: ConnectorFactory,
    master: Arc<dyn FuturesMasterDownload>,
    clock: Clock,
}

impl NightFuturesCollector {
    pub fn new(
        shared_dir: PathBuf,
        calendar_paths: CollectorPaths,
        kis_transport: Arc<dyn KisTransport>,
        connector_factory: ConnectorFactory,
        master: Arc<dyn FuturesMasterDownload>,
        clock: Clock,
    ) -> Self {
        NightFuturesCollector {
            shared_dir,
            calendar_paths,
            kis_transport,
            connector_factory,
            master,
            clock,
        }
    }

    pub fn for_ws_url(
        shared_dir: PathBuf,
        calendar_paths: CollectorPaths,
        kis_transport: Arc<dyn KisTransport>,
        ws_url: String,
        clock: Clock,
    ) -> Self {
        let connector_factory: ConnectorFactory = Arc::new(move || Box::new(WebSocketConnector::new(ws_url.clone())));
        Self::new(shared_dir, calendar_paths, kis_transport, connector_factory, default_futures_master(), clock)
    }

    pub async fn run(self, mut key_rx: watch::Receiver<Option<KisCredentials>>, mut shutdown: watch::Receiver<bool>) {
        let samples = SampleBook::default();
        samples.open(self.shared_dir.join(SAMPLES_FOLDER), self.clock.now()).await;

        loop {
            if *shutdown.borrow() {
                break;
            }
            let credentials = key_rx.borrow_and_update().clone();
            let Some(credentials) = credentials else {
                tokio::select! {
                    biased;
                    () = wait_shutdown(&mut shutdown) => break,
                    changed = key_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                }
                continue;
            };

            let now = self.clock.now();
            let start_day = active_night_start_day_async(self.calendar_paths.clone(), now).await;
            let Some(start_day) = start_day else {
                let next_open = next_daily(now, NIGHT_OPENS);
                let next_check = KstTime::from_unix(next_open.unix().min(now.plus_secs(IDLE_CHECK_SECS).unix()));
                if !wait_until_or_change(&self.clock, next_check, &mut key_rx, &mut shutdown).await {
                    break;
                }
                continue;
            };

            let contract = match load_kospi200_futures_master(self.master.as_ref()).await {
                Ok(contracts) => match select_contract_at(&contracts, now).cloned() {
                    Some(contract) => contract,
                    None => {
                        tracing::warn!(day = %start_day, "한투 지수선물 마스터에서 야간선물 근월물을 찾지 못했습니다");
                        if !wait_until_or_change(&self.clock, now.plus_secs(RETRY_WAIT_SECS), &mut key_rx, &mut shutdown).await {
                            break;
                        }
                        continue;
                    }
                },
                Err(error) => {
                    tracing::warn!(day = %start_day, %error, "한투 지수선물 마스터를 받지 못해 야간선물 연결을 다시 시도합니다");
                    if !wait_until_or_change(&self.clock, now.plus_secs(RETRY_WAIT_SECS), &mut key_rx, &mut shutdown).await {
                        break;
                    }
                    continue;
                }
            };

            let auth = KisAuth::for_stream(credentials, self.kis_transport.clone(), self.clock.clone());
            let connector = (self.connector_factory)();
            let (session_stop, session_shutdown) = watch::channel(false);
            let session_future = run_night_session_inner(
                start_day,
                contract,
                connector,
                auth,
                &samples,
                self.clock.clone(),
                session_shutdown,
            );
            tokio::pin!(session_future);
            let mut stopped_by_outer = false;
            let mut sender_closed = false;
            let exit = loop {
                tokio::select! {
                    exit = &mut session_future => break exit,
                    () = wait_shutdown(&mut shutdown), if !stopped_by_outer => {
                        stopped_by_outer = true;
                        let _ = session_stop.send(true);
                    }
                    changed = key_rx.changed(), if !stopped_by_outer => {
                        sender_closed = changed.is_err();
                        stopped_by_outer = true;
                        let _ = session_stop.send(true);
                    }
                }
            };

            if *shutdown.borrow() || sender_closed {
                break;
            }
            match exit {
                SessionExit::InUseElsewhere => {
                    if !wait_until_or_change(&self.clock, night_session_end_at(start_day), &mut key_rx, &mut shutdown).await {
                        break;
                    }
                }
                SessionExit::Ended => {
                    let after = self.clock.now();
                    if after < night_session_end_at(start_day)
                        && !wait_until_or_change(&self.clock, after.plus_secs(RETRY_WAIT_SECS), &mut key_rx, &mut shutdown).await
                    {
                        break;
                    }
                }
                SessionExit::Stopped => {}
            }
        }
    }
}

async fn active_night_start_day_async(paths: CollectorPaths, now: KstTime) -> Option<KstDate> {
    tokio::task::spawn_blocking(move || {
        active_night_session_start_day(now, |day| server::calendar::is_trading_day(&paths, day))
    })
    .await
    .unwrap_or_else(|_| active_night_session_start_day(now, server::calendar::is_weekday))
}

async fn wait_until_or_change(
    clock: &Clock,
    until: KstTime,
    key_rx: &mut watch::Receiver<Option<KisCredentials>>,
    shutdown: &mut watch::Receiver<bool>,
) -> bool {
    tokio::select! {
        biased;
        () = wait_shutdown(shutdown) => false,
        changed = key_rx.changed() => changed.is_ok(),
        () = clock.sleep_until(until) => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    fn time(date: KstDate, h: u32, m: u32, s: u32) -> KstTime {
        KstTime::from_kst_civil(date, TimeOfDay::hms(h, m, s).unwrap())
    }

    fn contract(code: &str, year: i32, month: u8, expiry: KstDate) -> FuturesContract {
        FuturesContract { code: code.to_owned(), name: format!("KOSPI200 F {year:04}{month:02}"), year, month, expiry }
    }

    fn tick(code: &str, hms: (u32, u32, u32), price: f64, base_price: f64, open_interest: Option<i64>, volume: Option<i64>) -> NightFuturesTick {
        NightFuturesTick {
            contract_code: code.to_owned(),
            trade_time: TimeOfDay::hms(hms.0, hms.1, hms.2).unwrap(),
            price,
            base_price,
            open_interest,
            volume,
        }
    }

    #[test]
    fn aggregator_emits_first_tick_immediately_updates_minute_close_and_skips_unchanged_duplicate() {
        let start_day = day(2026, 12, 9);
        let active_contract = contract("A01612", 2026, 12, day(2026, 12, 10));
        let mut agg = NightMinuteAggregator::new();

        let first = agg.on_tick(&tick("A01612", (18, 0, 5), 563.4, 562.8, Some(310_000), Some(1_000)), &active_contract, start_day, time(start_day, 18, 0, 5));
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].at, time(start_day, 18, 0, 0).unix());
        assert_eq!(first[0].received_at, time(start_day, 18, 0, 5).unix());

        assert!(agg.flush_due(time(start_day, 18, 0, 59)).is_none());
        assert!(agg.flush_due(time(start_day, 18, 1, 0)).is_none());

        let second_min = agg.on_tick(&tick("A01612", (18, 1, 10), 563.6, 562.8, Some(310_100), Some(1_200)), &active_contract, start_day, time(start_day, 18, 1, 10));
        assert!(second_min.is_empty());

        let same_min = agg.on_tick(&tick("A01612", (18, 1, 45), 564.1, 562.8, Some(310_200), Some(1_500)), &active_contract, start_day, time(start_day, 18, 1, 45));
        assert!(same_min.is_empty());

        let rolled = agg.on_tick(&tick("A01612", (18, 2, 1), 564.3, 562.8, Some(310_300), Some(1_700)), &active_contract, start_day, time(start_day, 18, 2, 1));
        assert_eq!(rolled.len(), 1);
        assert_eq!(rolled[0].at, time(start_day, 18, 1, 0).unix());
        assert_eq!(rolled[0].received_at, time(start_day, 18, 1, 45).unix());
        match &rolled[0].value {
            SampleValue::FuturesPrice { price, base_price, basis, open_interest, volume, .. } => {
                assert_eq!(*price, 564.1);
                assert_eq!(*base_price, 562.8);
                assert_eq!(*basis, None);
                assert_eq!(*open_interest, Some(310_200));
                assert_eq!(*volume, Some(1_500));
            }
            other => panic!("unexpected sample: {other:?}"),
        }

        let flushed = agg.flush_all().expect("pending 18:02 bucket flushes");
        assert_eq!(flushed.at, time(start_day, 18, 2, 0).unix());
        assert!(agg.flush_due(time(start_day, 18, 5, 0)).is_none());
        assert!(agg.flush_all().is_none());
    }

    #[test]
    fn aggregator_rejects_wrong_contract_daytime_and_out_of_order_ticks_and_crosses_midnight() {
        let start_day = day(2026, 12, 9);
        let next_day = day(2026, 12, 10);
        let active_contract = contract("A01612", 2026, 12, next_day);
        let mut agg = NightMinuteAggregator::new();

        assert!(agg.on_tick(&tick("A01703", (18, 0, 5), 563.4, 562.8, None, None), &active_contract, start_day, time(start_day, 18, 0, 5)).is_empty());
        assert!(agg.on_tick(&tick("A01612", (17, 59, 59), 563.4, 562.8, None, None), &active_contract, start_day, time(start_day, 17, 59, 59)).is_empty());
        assert!(agg.on_tick(&tick("A01612", (6, 0, 1), 563.4, 562.8, None, None), &active_contract, start_day, time(next_day, 6, 0, 1)).is_empty());

        let first = agg.on_tick(&tick("A01612", (23, 59, 50), 563.4, 562.8, None, None), &active_contract, start_day, time(start_day, 23, 59, 50));
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].at, time(start_day, 23, 59, 0).unix());

        assert!(agg.on_tick(&tick("A01612", (23, 58, 59), 560.0, 562.8, None, None), &active_contract, start_day, time(start_day, 23, 59, 55)).is_empty());

        let after_midnight = agg.on_tick(&tick("A01612", (0, 5, 12), 564.0, 562.8, None, None), &active_contract, start_day, time(next_day, 0, 5, 12));
        assert!(after_midnight.is_empty());
        assert!(agg.on_tick(&tick("A01612", (23, 59, 59), 560.0, 562.8, None, None), &active_contract, start_day, time(next_day, 0, 5, 15)).is_empty());

        let closing = agg.on_tick(&tick("A01612", (6, 0, 0), 565.0, 562.8, None, None), &active_contract, start_day, time(next_day, 6, 0, 0));
        assert_eq!(closing.len(), 1);
        assert_eq!(closing[0].at, time(next_day, 0, 5, 0).unix());

        let final_sample = agg.flush_due(night_session_end_at(start_day)).expect("06:00 flushes at 06:01");
        assert_eq!(final_sample.at, time(next_day, 6, 0, 0).unix());
    }
}
