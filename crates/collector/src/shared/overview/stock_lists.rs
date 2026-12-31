use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;

use broker_io::market_source::Priority;
use browser_contract::Broker as ApiBroker;
use browser_contract::market_overview::{MarketNetLeaders, NetLeaderInvestor, NetLeaderPeriod};
use domain::{KstDate, StockCode, TimeOfDay};
use serde_json::Value;
use server::market_overview::{NetLeaderAsk, fetch_featured, fetch_net_leaders, net_leader_range};
use shared_data::{
    Broker, CollectorPaths, DataKind, Header, MarketFeaturedBody, MarketNetLeadersBody, SNAPSHOT_EXTENSION, SourceKey, data_path, read_snapshot, write_snapshot,
};

use super::{exchange_traded_codes, kiwoom_source_of};
use crate::shared::job::{JobCall, JobError, JobFuture, JobWindow, SharedJob};

const OPENS_AT: TimeOfDay = match TimeOfDay::hms(9, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const CLOSES_AT: TimeOfDay = match TimeOfDay::hms(15, 35, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const NET_LEADERS_CLOSE_AT: TimeOfDay = match TimeOfDay::hms(20, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const NET_LEADERS_PERIOD_SECS: u64 = 120;
const LONGER_PERIODS: [NetLeaderPeriod; 4] = [NetLeaderPeriod::Days3, NetLeaderPeriod::Days5, NetLeaderPeriod::Days10, NetLeaderPeriod::Days20];
const FEATURED_PERIOD_SECS: u64 = 60;

#[derive(Default)]
struct LastGood {
    day: Option<KstDate>,
    boards: HashMap<(NetLeaderInvestor, NetLeaderPeriod), MarketNetLeaders>,
    turn: usize,
}

#[derive(Default)]
pub struct NetLeadersJob {
    last_good: Mutex<LastGood>,
}

impl NetLeadersJob {
    fn sync_day(&self, shared_dir: &Path, observation_date: KstDate) {
        let mut state = self.last_good.lock().unwrap_or_else(|e| e.into_inner());
        if state.day == Some(observation_date) {
            return;
        }
        state.day = Some(observation_date);
        state.boards.clear();
        let expected_day = observation_date.yyyymmdd();
        let path = data_path(shared_dir, DataKind::MarketNetLeaders, &expected_day, SNAPSHOT_EXTENSION);
        if let Ok(loaded) = read_snapshot::<MarketNetLeadersBody>(&path, DataKind::MarketNetLeaders)
            && loaded.header.observation_date == expected_day
        {
            for board in loaded.body.boards {
                state.boards.insert((board.investor, board.period), board);
            }
        }
    }

    fn due_periods(&self) -> Vec<NetLeaderPeriod> {
        let mut state = self.last_good.lock().unwrap_or_else(|e| e.into_inner());
        let turn = LONGER_PERIODS[state.turn % LONGER_PERIODS.len()];
        state.turn += 1;
        let absent = |period: NetLeaderPeriod| !state.boards.keys().any(|(_, held)| *held == period);
        let longer = LONGER_PERIODS.into_iter().filter(|&period| period == turn || absent(period));
        std::iter::once(NetLeaderPeriod::Days1).chain(longer).collect()
    }
}

impl SharedJob for NetLeadersJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: OPENS_AT, end: NET_LEADERS_CLOSE_AT }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kiwoom]
    }

    fn default_period_secs(&self) -> u64 {
        NET_LEADERS_PERIOD_SECS
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        match options.is_null() {
            true => Ok(()),
            false => Err("net_leaders는 선택값을 받지 않습니다".to_owned()),
        }
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            let source = kiwoom_source_of(&call.market, "net_leaders")?;
            if !call.slice.owns(0) {
                return Ok(());
            }
            self.sync_day(call.shared_dir, call.observation_date);
            let paths = CollectorPaths::shared_only(call.shared_dir.to_path_buf());
            let mut asks = Vec::new();
            for period in self.due_periods() {
                let range = net_leader_range(paths.clone(), call.clock.now(), period).await.ok_or_else(|| JobError("거래일을 확인하지 못했습니다".to_owned()))?;
                asks.extend(NetLeaderInvestor::ALL.map(|investor| ((investor, period), range)));
            }
            let exchange_traded = exchange_traded_codes(call.shared_dir, call.observation_date).unwrap_or_else(|error| {
                tracing::warn!(message = %error.message, "ETF 목록을 읽지 못해 순매수 상위 종목에서 ETF를 빼지 못합니다");
                HashSet::new()
            });
            let shown = |code: StockCode| !exchange_traded.contains(code.as_str());
            let (source_ref, shown_ref) = (source.as_ref(), &shown);
            let results = futures::future::join_all(asks.into_iter().map(|((investor, period), range)| async move {
                let ask = NetLeaderAsk { investor, period, range, priority: Priority::Background, shown: shown_ref };
                ((investor, period), fetch_net_leaders(source_ref, ApiBroker::Kiwoom, ask, call.clock).await)
            }))
            .await;
            let mut ok_count = 0usize;
            let mut failed = 0usize;
            let boards: Vec<MarketNetLeaders> = {
                let mut state = self.last_good.lock().unwrap_or_else(|e| e.into_inner());
                for (list, result) in results {
                    match result {
                        Ok(board) => {
                            ok_count += 1;
                            state.boards.insert(list, board);
                        }
                        Err(error) => {
                            failed += 1;
                            tracing::warn!(?list, %error, "순매수 상위 종목 목록을 받지 못해 이전 판을 둡니다");
                        }
                    }
                }
                NetLeaderPeriod::ALL
                    .into_iter()
                    .flat_map(|period| NetLeaderInvestor::ALL.map(|investor| (investor, period)))
                    .filter_map(|list| state.boards.get(&list).cloned())
                    .collect()
            };
            if ok_count > 0 {
                let now = call.clock.now().unix();
                let as_of = boards.iter().map(|board| board.received_at.0).max().unwrap_or(now);
                let header = Header::new(
                    DataKind::MarketNetLeaders,
                    call.observation_date,
                    as_of,
                    now,
                    vec![SourceKey { key_name: call.key.as_str().to_owned(), broker: Broker::Kiwoom }],
                );
                write_snapshot(call.shared_dir, header, MarketNetLeadersBody { boards })
                    .map_err(|error| JobError(format!("공용 자료를 쓰지 못했습니다: {error}")))?;
            }
            if failed > 0 {
                return Err(JobError(format!("순매수 상위 종목 {failed}개 목록을 받지 못했습니다")));
            }
            Ok(())
        })
    }
}

pub struct FeaturedJob;

impl SharedJob for FeaturedJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: OPENS_AT, end: CLOSES_AT }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kiwoom]
    }

    fn default_period_secs(&self) -> u64 {
        FEATURED_PERIOD_SECS
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        match options.is_null() {
            true => Ok(()),
            false => Err("featured는 선택값을 받지 않습니다".to_owned()),
        }
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            let source = kiwoom_source_of(&call.market, "featured")?;
            if !call.slice.owns(0) {
                return Ok(());
            }
            let hidden = exchange_traded_codes(call.shared_dir, call.observation_date).unwrap_or_else(|error| {
                tracing::warn!(detail = %error.message, "특징 종목에서 ETF·ETN을 가리지 못했습니다");
                HashSet::new()
            });
            let hidden = hidden.iter().filter_map(|code| StockCode::parse(code).ok()).collect();
            let fetched = fetch_featured(source.as_ref(), ApiBroker::Kiwoom, Priority::Background, call.clock, &hidden).await;
            if fetched.ok_count == 0 {
                return Err(JobError("특징 종목 목록 6건을 모두 받지 못했습니다".to_owned()));
            }
            let now = call.clock.now().unix();
            let as_of = fetched.card.received_at.map_or(now, |time| time.0);
            let header = Header::new(
                DataKind::MarketFeatured,
                call.observation_date,
                as_of,
                now,
                vec![SourceKey { key_name: call.key.as_str().to_owned(), broker: Broker::Kiwoom }],
            );
            write_snapshot(call.shared_dir, header, MarketFeaturedBody { card: fetched.card })
                .map_err(|error| JobError(format!("공용 자료를 쓰지 못했습니다: {error}")))?;
            if fetched.failed_count > 0 {
                return Err(JobError(format!("특징 종목 목록 {}건을 받지 못했습니다", fetched.failed_count)));
            }
            Ok(())
        })
    }
}
