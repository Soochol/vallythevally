use std::path::Path;

use domain::{Feed, IndexCode, KstDate, Ohlcv, Price, StockCode, Venue, Volume};
use market_time::kst;
use server::api::market_overview::*;
use server::api::{Broker as ApiBroker, IndexFutures, KstDate as ApiDate, Market, SymbolCode, UnixSeconds};
use server::financials::store::{MARKET_DISCLOSURE_RETENTION_DAYS, MarketDisclosure, Store};
use server::history::{BasisPoints, DailyBar, DataKind as HistoryDataKind, FillBound, ForeignHoldingDay, HistoryWriter, InvestorDay, InvestorFlows, InvestorSide, InvestorUnit};
use server::market_overview::{FuturesDayRecord, Sample, SampleValue};
use server::shared_data::credit_days::{self, CreditDayRecord};
use server::shared_data::flow_days::{self, FlowDayRecord, FlowDetail, FlowInvestors, FlowProgram};
use server::shared_data::futures_days;
use server::shared_data::{
    DataKind, GlobalIndicesBody, MarketCalendarBody, MarketCalendarFeed, MarketCalendarFeedId, MarketCards, MarketFeaturedBody, MarketNetLeadersBody, OverviewBody, SAMPLES_FOLDER,
    UsIndexFuturesBody, write_snapshot,
};

use crate::market;
use crate::scene::Launch;
use crate::shared_boards::{self, StockQuote};
use crate::table::Read;

pub const LEDGER_DAYS: usize = flow_days::MAX_RETAINED_DAYS;
pub const FUTURES_DAYS: usize = 120;
pub const SAMPLE_MINUTES: usize = 390;
pub const NET_LEADER_ROWS: usize = 50;
pub const FEATURED_ROWS: usize = 100;
pub const CALENDAR_EVENTS: usize = 200;
pub const STREAK_ROWS: usize = 100;
pub const DISCLOSURES_PER_DAY: usize = 300;
pub const HISTORY_DAYS: usize = 120;
pub const INVESTOR_DAYS: usize = 250;
pub const MOOD_DAYS: usize = 620;
pub const MOOD_STOCKS: usize = 200;
const MOOD_ETFS: [&str; 3] = ["122630", "252670", "148070"];
const CARD_PERIODS: [MarketOverviewPeriod; 4] = [MarketOverviewPeriod::Days5, MarketOverviewPeriod::Days10, MarketOverviewPeriod::Days20, MarketOverviewPeriod::Days60];
const MARKETS: [Market; 2] = [Market::Kospi, Market::Kosdaq];
const FINANCIAL_DB: &str = "financials.db";
const ROUTE_PREFIX: &str = "/api/market-overview";

pub fn build(dir: &Path) {
    let shared = shared_boards::shared_dir(dir);
    let quotes = shared_boards::quotes();
    write_cards(&shared, &quotes);
    write_ledgers(&shared);
    write_samples(&shared);
    write_lists(&shared, &quotes);
    write_world(&shared);
    let financial = dir.join(FINANCIAL_DB);
    std::thread::spawn(move || {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
            write_history(&shared).await;
            write_disclosures(&financial, &quotes).await;
        })
    })
    .join()
    .unwrap();
}

pub fn arm(seed: &Path, read: &Read, launch: &mut Launch) {
    if read.route.starts_with(ROUTE_PREFIX) {
        std::fs::copy(seed.join(FINANCIAL_DB), launch.run_dir.join(FINANCIAL_DB)).unwrap();
    }
}

fn days(count: usize) -> Vec<KstDate> {
    market::weekdays_through(shared_boards::today(), count)
}

fn context(market: Market) -> MarketOverviewContext {
    MarketOverviewContext { market, phase: MarketOverviewPhase::Regular, received_at: Some(UnixSeconds(shared_boards::now_unix())), source: ApiBroker::Kiwoom }
}

fn ok<T>(value: T) -> MarketOverviewPart<T> {
    MarketOverviewPart::Ok { value }
}

fn investor_day(date: KstDate, index: usize) -> MarketOverviewInvestorDay {
    let swing = (index % 37) as i64 * 100 - 1_800;
    MarketOverviewInvestorDay { date: ApiDate(date), individual_eok: swing, foreign_eok: -swing / 2, institution_eok: -swing / 2, institution_detail_eok: None }
}

fn streak_board(quotes: &[StockQuote], sign: i64) -> MarketOverviewStreakBoard {
    let rows: Vec<MarketOverviewStreak> = quotes
        .iter()
        .take(STREAK_ROWS)
        .enumerate()
        .map(|(index, quote)| MarketOverviewStreak { code: SymbolCode(quote.code.clone()), name: quote.name.clone(), days: 3 + (index % 10) as i64, net_eok: (sign * (STREAK_ROWS - index) as i64) as f64 * 12.5, net_shares: sign * 10_000, period_change_rate: quote.change_pct() })
        .collect();
    MarketOverviewStreakBoard { foreign: rows.clone(), institution: rows }
}

fn market_cards(market: Market, quotes: &[StockQuote]) -> MarketCards {
    let (code, name) = match market {
        Market::Kospi => ("001", "코스피"),
        Market::Kosdaq => ("101", "코스닥"),
    };
    let breadth = MarketOverviewBreadth { rising: Some(420), flat: Some(60), falling: Some(470), upper_limit: Some(3), lower_limit: Some(1) };
    let index = MarketOverviewIndexCard {
        context: context(market),
        index: ok(MarketOverviewIndex { code: code.into(), name: name.into(), level: 2_700.0, change_rate: 0.8, breadth, trade_value_eok: 120_000.0, volatility: None, basis: None }),
        investors: Some(ok(Some(MarketOverviewInvestorFlow { individual_eok: 1_200, foreign_eok: -800, institution_eok: -400 }))),
    };
    let tracked: Vec<&str> = server::sector_taxonomy::tracked_sector_codes(market).collect();
    let sectors = MarketOverviewSectorsCard {
        context: context(market),
        sectors: ok(tracked.iter().enumerate().map(|(index, code)| MarketOverviewSector { code: (*code).into(), name: format!("업종 {code}"), level: 1_000.0 + index as f64, change_rate: (index % 9) as f64 - 4.0, trade_value_eok: 500.0 + index as f64, part_of: None }).collect()),
        flows: ok(tracked.iter().enumerate().map(|(index, code)| MarketOverviewSectorFlow { code: (*code).into(), name: format!("업종 {code}"), whole_market: index == 0, individual_eok: 100, foreign_eok: -60, institution_eok: -40 }).collect()),
    };
    let flow = CARD_PERIODS
        .iter()
        .map(|&period| {
            let dates = days(period.days());
            MarketOverviewFlowCard {
                context: context(market),
                period,
                investors: ok(dates.iter().enumerate().map(|(index, &date)| investor_day(date, index)).collect()),
                program: ok(dates.iter().map(|&date| MarketOverviewProgramDay { date: ApiDate(date), arbitrage_eok: 120.5, non_arbitrage_eok: -340.25, total_eok: -219.75 }).collect()),
                futures: Some(ok(MarketOverviewFuturesFlow {
                    index: IndexFutures::Kospi200,
                    days: dates.iter().map(|&date| MarketOverviewFuturesDay { date: ApiDate(date), individual_eok: 100.0, foreign_eok: -250.0, institution_eok: 150.0, individual_contracts: Some(1_000), foreign_contracts: Some(-2_500), institution_contracts: Some(1_500) }).collect(),
                    coverage_days: dates.len() as u32,
                })),
            }
        })
        .collect();
    let turnover = CARD_PERIODS
        .iter()
        .map(|&period| MarketOverviewTurnoverCard { context: context(market), period, days: ok(days(period.days()).into_iter().map(|date| MarketOverviewTurnoverDay { date: ApiDate(date), trade_value_eok: 110_000.0 }).collect()), basis: None })
        .collect();
    let streaks = MarketOverviewStreaksCard { context: context(market), buying: ok(streak_board(quotes, 1)), selling: ok(streak_board(quotes, -1)) };
    MarketCards { index: Some(index), sectors: Some(sectors), flow, turnover, streaks: Some(streaks) }
}

fn write_cards(shared: &Path, quotes: &[StockQuote]) {
    let body = OverviewBody { kospi: market_cards(Market::Kospi, quotes), kosdaq: market_cards(Market::Kosdaq, quotes) };
    write_snapshot(shared, shared_boards::header(DataKind::MarketOverview), body).unwrap();
}

fn write_ledgers(shared: &Path) {
    let dates = days(LEDGER_DAYS);
    let each = |count: usize| dates[dates.len() - count..].iter().enumerate().flat_map(|(index, &date)| MARKETS.map(|market| (index, ApiDate(date), market)));
    let flows = each(LEDGER_DAYS).map(|(index, day, market)| {
        let swing = (index % 37) as i64 * 100 - 1_800;
        FlowDayRecord {
            day,
            market,
            investors: Some(FlowInvestors { individual_eok: swing, foreign_eok: -swing / 2, institution_eok: -swing / 2, institution_detail: FlowDetail::Unavailable }),
            program: Some(FlowProgram { arbitrage_eok: 120.5, non_arbitrage_eok: -340.25, total_eok: -219.75 }),
            trade_value_eok: Some(110_000.0),
        }
    });
    flow_days::merge_days(&flow_days::ledger_path(shared), flows).unwrap();
    let credit = each(LEDGER_DAYS).map(|(index, day, market)| CreditDayRecord { day, market, balance_eok: 180_000 + index as i64 * 7 });
    credit_days::merge_days(&credit_days::ledger_path(shared), credit).unwrap();
    for &date in &dates[dates.len() - FUTURES_DAYS..] {
        let record = FuturesDayRecord { day: ApiDate(date), index: IndexFutures::Kospi200, individual_million_won: 10_000, foreign_million_won: -25_000, institution_million_won: 15_000, individual_contracts: Some(1_000), foreign_contracts: Some(-2_500), institution_contracts: Some(1_500), closed_at: shared_boards::now_unix() };
        futures_days::record_day(&futures_days::ledger_path(shared), record).unwrap();
    }
}

fn samples_of(date: KstDate, minute: usize) -> Vec<Sample> {
    let at = kst(date, 9, 0, 0).unix() + minute as i64 * 60;
    let swing = (minute % 50) as i64 - 25;
    let price = SampleValue::FuturesPrice { index: IndexFutures::Kospi200, contract_code: "101W12".into(), contract_month: "202612".into(), price: 360.0 + swing as f64 / 10.0, base_price: 359.0, basis: Some(0.4), open_interest: Some(250_000), volume: Some(100_000) };
    MARKETS
        .iter()
        .flat_map(|&market| {
            [
                SampleValue::Investors { individual_eok: swing * 10, foreign_eok: -swing * 6, institution_eok: -swing * 4, institution_detail: None },
                SampleValue::Program { arbitrage_million_won: Some(swing * 100), non_arbitrage_million_won: Some(-swing * 300), total_million_won: -swing * 200 },
                SampleValue::Futures { index: IndexFutures::Kospi200, individual_million_won: swing * 100, foreign_million_won: -swing * 200, institution_million_won: swing * 100, individual_contracts: Some(swing), foreign_contracts: Some(-2 * swing), institution_contracts: Some(swing) },
                price.clone(),
            ]
            .map(|value| Sample { at, received_at: at, market, value })
        })
        .collect()
}

fn write_samples(shared: &Path) {
    let folder = shared.join(SAMPLES_FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    let dates = days(2);
    let elapsed = usize::try_from((shared_boards::now_unix() - kst(dates[1], 9, 0, 0).unix()) / 60).unwrap();
    for (date, minutes) in [(dates[0], SAMPLE_MINUTES), (dates[1], elapsed)] {
        let lines: String = (0..minutes).flat_map(|minute| samples_of(date, minute)).map(|sample| serde_json::to_string(&sample).unwrap() + "\n").collect();
        std::fs::write(folder.join(format!("{}.jsonl", date.yyyymmdd())), lines).unwrap();
    }
}

fn write_lists(shared: &Path, quotes: &[StockQuote]) {
    let now = UnixSeconds(shared_boards::now_unix());
    let leaders: Vec<MarketNetLeaderRow> = quotes.iter().take(NET_LEADER_ROWS).map(|quote| MarketNetLeaderRow { code: SymbolCode(quote.code.clone()), name: quote.name.clone(), net_eok: 320.5, change_rate: Some(quote.change_pct()) }).collect();
    let sides = MarketNetLeaderSides { net_buy: leaders.clone(), net_sell: leaders };
    let boards = NetLeaderPeriod::ALL.into_iter().flat_map(|period| NetLeaderInvestor::ALL.map(|investor| (investor, period))).map(|(investor, period)| MarketNetLeaders { investor, period, received_at: now, source: ApiBroker::Kiwoom, kospi: sides.clone(), kosdaq: sides.clone() }).collect();
    write_snapshot(shared, shared_boards::header(DataKind::MarketNetLeaders), MarketNetLeadersBody { boards }).unwrap();
    let list = |note: MarketFeaturedNote| {
        ok(MarketFeaturedList { total: FEATURED_ROWS as u32, truncated: false, stocks: quotes.iter().take(FEATURED_ROWS).map(|quote| MarketFeaturedStock { code: SymbolCode(quote.code.clone()), name: quote.name.clone(), price: Some(quote.current_won as i64), change_rate: Some(quote.change_pct()), note: note.clone() }).collect() })
    };
    let card = MarketFeatured {
        received_at: Some(now),
        source: ApiBroker::Kiwoom,
        limit_up: list(MarketFeaturedNote::LimitStreak { days: 2 }),
        limit_down: list(MarketFeaturedNote::LimitStreak { days: 1 }),
        new_high: list(MarketFeaturedNote::NewExtreme { days: 250 }),
        new_low: list(MarketFeaturedNote::NewExtreme { days: 250 }),
        volume_surge: list(MarketFeaturedNote::VolumeSurge { surge_rate: 380.0 }),
        vi: list(MarketFeaturedNote::Vi { vi_kind: MarketViKind::Static, at: Some(now), count: 2 }),
    };
    write_snapshot(shared, shared_boards::header(DataKind::MarketFeatured), MarketFeaturedBody { card }).unwrap();
}

fn write_world(shared: &Path) {
    let as_of = UnixSeconds(shared_boards::now_unix());
    let quote = |id| GlobalIndexQuote { id, price: 5_100.0, change: 12.5, change_rate: 0.25, as_of };
    write_snapshot(shared, shared_boards::header(DataKind::GlobalIndices), GlobalIndicesBody { items: vec![quote(GlobalIndexId::UsdKrw), quote(GlobalIndexId::Vix)] }).unwrap();
    let spots = [GlobalIndexId::Nasdaq, GlobalIndexId::Sp500, GlobalIndexId::Dow, GlobalIndexId::Sox, GlobalIndexId::Russell2000].map(quote).to_vec();
    write_snapshot(shared, shared_boards::header(DataKind::UsSpotIndices), GlobalIndicesBody { items: spots }).unwrap();
    let futures = [UsIndexFuturesId::Nasdaq100, UsIndexFuturesId::Sp500, UsIndexFuturesId::Dow, UsIndexFuturesId::Russell2000].map(|id| UsIndexFuturesQuote { id, price: 5_120.0, change: -8.0, change_rate: -0.15, as_of }).to_vec();
    write_snapshot(shared, shared_boards::header(DataKind::UsIndexFutures), UsIndexFuturesBody { items: futures }).unwrap();
    let events = (0..CALENDAR_EVENTS)
        .map(|index| MarketCalendarEvent { day: ApiDate(shared_boards::today().add_days((index % 30) as i64)), timing: MarketCalendarTiming::AllDay, region: MarketCalendarRegion::Korea, kind: MarketCalendarKind::Indicator, importance: MarketCalendarImportance::Normal, name: format!("가상 일정 {index}"), expected: false, source: "가상".into(), market_cap_million_won: None })
        .collect();
    let feeds = vec![MarketCalendarFeed { id: MarketCalendarFeedId::Rules, received_at: shared_boards::now_unix(), events }];
    write_snapshot(shared, shared_boards::header(DataKind::MarketCalendar), MarketCalendarBody { feeds, us_earnings_asked_at: None }).unwrap();
}

async fn put_daily(writer: &HistoryWriter, feed: Feed, series: usize, dates: &[KstDate]) {
    let bars: Vec<DailyBar> = dates
        .iter()
        .enumerate()
        .map(|(index, &day)| {
            let price = Price::from_centi(100_000 + (series as u64 * 1_300 + index as u64 * 97) % 20_000).unwrap();
            DailyBar { day, ohlcv: Ohlcv::try_new(price, price, price, price, Volume(1_000)).unwrap(), traded_won: None }
        })
        .collect();
    writer.put_daily_bars_and_extend(feed, &bars, FillBound { filled_from: dates[0], earliest: None }).await.unwrap();
}

async fn write_history(shared: &Path) {
    let writer = HistoryWriter::open(&shared.join("history").join("history.db")).await.unwrap();
    let mood_dates = days(MOOD_DAYS);
    let dates = &mood_dates[MOOD_DAYS - HISTORY_DAYS..];
    let codes = ["001", "101"].into_iter().chain(MARKETS.into_iter().flat_map(server::sector_taxonomy::tracked_sector_codes));
    for (series, code) in codes.enumerate() {
        let index = IndexCode::parse(code).unwrap();
        put_daily(&writer, Feed::Index(index), series, if index == IndexCode::KOSPI { &mood_dates } else { dates }).await;
    }
    let stocks = market::codes();
    for (series, code) in stocks.iter().take(MOOD_STOCKS).map(String::as_str).chain(MOOD_ETFS).enumerate() {
        put_daily(&writer, Feed::Stock(StockCode::parse(code).unwrap(), Venue::Krx), series, &mood_dates).await;
    }
    writer.advance_seal(HistoryDataKind::Daily, shared_boards::today()).await.unwrap();
    let investor_dates = days(INVESTOR_DAYS);
    let bound = FillBound { filled_from: investor_dates[0], earliest: None };
    let traded: Vec<InvestorDay> = investor_dates
        .iter()
        .enumerate()
        .flat_map(|(index, &day)| {
            let shares = 1_000_000 + index as u64 * 1_300;
            [(InvestorSide::Buy, InvestorUnit::Amount, shares * 60_000), (InvestorSide::Buy, InvestorUnit::Quantity, shares), (InvestorSide::Sell, InvestorUnit::Amount, shares * 61_000), (InvestorSide::Sell, InvestorUnit::Quantity, shares)]
                .map(|(side, unit, value)| InvestorDay { day, side, unit, flows: InvestorFlows { individual: Some(value), foreign: Some(value), ..InvestorFlows::default() } })
        })
        .collect();
    let holdings: Vec<ForeignHoldingDay> = investor_dates.iter().map(|&day| ForeignHoldingDay { day, shares: 3_000_000_000, weight: BasisPoints::new(4_550).unwrap() }).collect();
    let stock = StockCode::parse(market::CHART_CODE).unwrap();
    for venue in [Venue::Combined, Venue::Krx] {
        writer.put_investor_days_and_extend(stock, venue, &traded, bound).await.unwrap();
    }
    writer.put_foreign_days_and_extend(stock, &holdings, bound).await.unwrap();
    writer.advance_seal(HistoryDataKind::Investor, shared_boards::today()).await.unwrap();
    writer.advance_seal(HistoryDataKind::ForeignHolding, shared_boards::today()).await.unwrap();
}

async fn write_disclosures(path: &Path, quotes: &[StockQuote]) {
    let store = Store::open(path).await.unwrap();
    let reports = ["단일판매ㆍ공급계약체결", "주요사항보고서(자기주식취득결정)", "연결재무제표기준영업(잠정)실적(공정공시)", "주요사항보고서(유상증자결정)", "기업설명회(IR)개최"];
    let today = shared_boards::today();
    let dates = (0..MARKET_DISCLOSURE_RETENTION_DAYS).map(|back| today.add_days(-back)).filter(|day| !matches!(day.weekday(), domain::Weekday::Sat | domain::Weekday::Sun));
    let rows: Vec<MarketDisclosure> = dates
        .flat_map(|date| (0..DISCLOSURES_PER_DAY).map(move |index| (date, index)))
        .map(|(date, index)| {
            let quote = &quotes[(index * 13) % quotes.len()];
            let day = date.yyyymmdd();
            MarketDisclosure { rcept_no: format!("{day}{index:06}"), rcept_dt: day, corp_code: format!("00{}", quote.code), stock_code: quote.code.clone(), corp_name: quote.name.clone(), report_nm: reports[index % reports.len()].into(), pblntf_ty: "I".into(), flr_nm: quote.name.clone(), rm: "유".into(), fetched_at: shared_boards::now_unix() }
        })
        .collect();
    store.upsert_market_disclosures(&rows, "20000101", shared_boards::now_unix(), None).await.unwrap();
    store.close().await;
}
