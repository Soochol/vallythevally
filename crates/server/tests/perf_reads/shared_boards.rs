use std::path::{Path, PathBuf};

use domain::KstDate;
use market_time::kst;
use serde_json::json;
use server::api::{BalanceSort, Excludes, KiwoomTheme, Market, NetDirection, Percent, Ranking, RankingFigures, RankingInvestor, RankingMarket, Shares, SymbolCode, TradeUnit, Venue, Won};
use server::market_source::rankings::condition_key;
use server::shared_data::{
    Broker, ConditionEntry, ConditionState, DataKind, FeedWriter, Header, IndexRow, IntradayThemesBody, MinuteBar, MinuteInstrument, MinuteVenue, RankingsPartBody, ReceivedRanking, SharedRankingRow,
    SnapshotBody, SnapshotRow, SourceKey, ThemeEntry, ThemesBody, WHALE_RETENTION_DAYS, WhaleLogRecord, WhaleLogSide, WhaleLogVenue, WhaleLogWriter, leading_sectors, minute_path, part_path, whale_log_path,
    write_snapshot, write_snapshot_at,
};

use crate::brief_writer::{evening_brief, publish_brief};
use crate::market;
use crate::scene::Launch;
use crate::story_writer::publish_stories;
use crate::table::Read;

pub const NXT_STOCKS: usize = 800;
pub const MINUTE_STOCKS: usize = 600;
pub const MINUTES_PER_DAY: usize = 300;
pub const THEMES: usize = 200;
pub const THEME_MEMBERS: usize = 50;
pub const RANKING_ROWS: usize = 100;
pub const LEADING_SECTORS: usize = 15;
pub const STORY_SOURCES: usize = 60;
pub const SHARED_DIR: &str = "market-shared";
pub const KEY_NAME: &str = "collect-01";
const OPENING_HOUR: u32 = 9;
const NOW_HOUR: u32 = 14;
const CLOCK_START: &str = "20261106140000";
const WHALE_STOCKS: usize = 400;
const WHALES_PER_DAY: usize = 40_000;
const ROUTE_PREFIXES: [&str; 13] = ["/api/rankings/flow", "/api/watch/day", "/api/screener/funnel", "/api/market-briefs", "/api/market-overview", "/api/whales", "/api/heatmap/board", "/api/heatmap/flow", "/api/heatmap/leading-sectors", "/api/move-reasons", "/api/symbols/{code}/move-reason", "/api/symbols/{code}/story", "/api/symbols/{code}/investor-sides"];

pub struct StockQuote {
    pub code: String,
    pub name: String,
    pub current_won: u64,
    pub base_won: u64,
    pub volume: u64,
    pub traded_million_won: u64,
}

impl StockQuote {
    pub fn change_pct(&self) -> f64 {
        (self.current_won as f64 - self.base_won as f64) / self.base_won as f64 * 100.0
    }
}

pub fn today() -> KstDate {
    market::last_day()
}

pub fn now_unix() -> i64 {
    kst(today(), NOW_HOUR, 0, 0).unix()
}

pub fn quotes() -> Vec<StockQuote> {
    let days = market::weekdays_through(today(), market::DAILY_BAR_DAYS);
    let last = days.len() - 1;
    market::codes()
        .into_iter()
        .enumerate()
        .map(|(stock, code)| {
            let bar = market::bar_of(stock, last, days[last]);
            let base = market::bar_of(stock, last - 1, days[last - 1]).close;
            StockQuote { name: market::name_of(stock), code, current_won: bar.close, base_won: base, volume: bar.volume, traded_million_won: bar.traded_million_won }
        })
        .collect()
}

pub fn header(kind: DataKind) -> Header {
    Header::new(kind, today(), now_unix(), now_unix(), vec![SourceKey { key_name: KEY_NAME.into(), broker: Broker::Kiwoom }])
}

pub fn build(dir: &Path) {
    let dir = dir.join(SHARED_DIR);
    let quotes = quotes();
    write_snapshots(&dir, &quotes);
    write_minutes(&dir, &quotes);
    write_themes(&dir, &quotes);
    write_rankings(&dir, &quotes);
    write_leading_sectors(&dir, &quotes);
    write_whales(&dir, &quotes);
    write_stock_story(&dir);
    publish_brief(&dir, &evening_brief(&today().to_string(), "가상 제목"));
}

pub fn arm(seed: &Path, read: &Read, launch: &mut Launch) {
    if ROUTE_PREFIXES.iter().any(|prefix| read.route.starts_with(prefix)) {
        launch.overrides.push(("VALLY_SHARED_DATA_DIR", shared_dir(seed).into_os_string()));
        launch.overrides.push(("VALLY_CLOCK_START", CLOCK_START.into()));
    }
}

pub fn shared_dir(seed: &Path) -> PathBuf {
    seed.join(SHARED_DIR)
}

fn write_snapshots(dir: &Path, quotes: &[StockQuote]) {
    let day = today().yyyymmdd();
    for (kind, count) in [(DataKind::SnapshotKrx, quotes.len()), (DataKind::SnapshotCombined, quotes.len()), (DataKind::SnapshotNxt, NXT_STOCKS)] {
        let stocks = quotes
            .iter()
            .take(count)
            .map(|quote| SnapshotRow {
                code: quote.code.clone(),
                day: day.clone(),
                current_won: quote.current_won,
                base_won: quote.base_won,
                open_won: quote.base_won,
                high_won: quote.current_won.max(quote.base_won),
                low_won: quote.current_won.min(quote.base_won),
                volume: quote.volume,
                traded_million_won: quote.traded_million_won,
                traded_at: Some(now_unix()),
            })
            .collect();
        let indices = [("001", "코스피"), ("101", "코스닥")].map(|(code, name)| IndexRow { code: code.into(), name: name.into(), level: 2_700.0, change_rate: 0.8, trade_million_won: 12_000_000 }).to_vec();
        write_snapshot(dir, header(kind), SnapshotBody { closing: false, requested: count as u32, missing: 0, stocks, indices }).unwrap();
    }
}

fn write_minutes(dir: &Path, quotes: &[StockQuote]) {
    let path = minute_path(dir, &today().yyyymmdd(), KEY_NAME);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut writer = FeedWriter::open_at(&path, header(DataKind::Minute)).unwrap();
    for quote in quotes.iter().take(MINUTE_STOCKS) {
        let bars: Vec<MinuteBar> = (0..MINUTES_PER_DAY)
            .map(|offset| {
                let minute = OPENING_HOUR as u16 * 60 + offset as u16;
                let price = (quote.base_won as f64 + (quote.current_won as f64 - quote.base_won as f64) * offset as f64 / MINUTES_PER_DAY as f64).round();
                let first = u32::from(minute) * 60;
                MinuteBar { symbol: quote.code.clone(), instrument: MinuteInstrument::Stock, venue: Some(MinuteVenue::Combined), minute, open: price, high: price, low: price, close: price, volume: 100, value: 100 * price as i64, trades: 5, first_sec: first, last_sec: first + 59 }
            })
            .collect();
        writer.append_batch(&bars).unwrap();
    }
}

fn write_whales(dir: &Path, quotes: &[StockQuote]) {
    let first_sec = OPENING_HOUR * 3600;
    let open_secs = (NOW_HOUR - OPENING_HOUR) * 3600;
    for day in market::weekdays_through(today(), WHALE_RETENTION_DAYS) {
        let mut writer = WhaleLogWriter::open(&whale_log_path(dir, &day.yyyymmdd(), KEY_NAME)).unwrap();
        let mut records: Vec<WhaleLogRecord> = (0..WHALES_PER_DAY)
            .map(|trade| {
                let quote = &quotes[trade * 7 % WHALE_STOCKS];
                let sec = first_sec + (trade as u64 * u64::from(open_secs) / WHALES_PER_DAY as u64) as u32;
                let amount_won = 10_000_000 * (1 + (trade % 60) as i64);
                WhaleLogRecord {
                    seq: 0,
                    at_ms: kst(day, 0, 0, 0).unix() * 1_000 + i64::from(sec) * 1_000,
                    sec,
                    symbol: quote.code.clone(),
                    side: if trade % 5 < 3 { WhaleLogSide::Buy } else { WhaleLogSide::Sell },
                    price_won: quote.current_won as i64,
                    qty: amount_won as u64 / quote.current_won,
                    amount_won,
                    venue: WhaleLogVenue::Krx,
                }
            })
            .collect();
        writer.append_next_batch(&mut records).unwrap();
    }
}

fn members_of(theme: usize, quotes: &[StockQuote]) -> Vec<&StockQuote> {
    (0..THEME_MEMBERS).map(|member| &quotes[(theme * 17 + member) % quotes.len()]).collect()
}

fn write_themes(dir: &Path, quotes: &[StockQuote]) {
    let entries = (0..THEMES).map(|theme| ThemeEntry { code: format!("{}", 100 + theme), name: format!("가상테마 {theme}"), members: members_of(theme, quotes).iter().map(|quote| quote.code.clone()).collect() }).collect();
    write_snapshot(dir, header(DataKind::KiwoomThemes), ThemesBody { themes: entries }).unwrap();
    let themes = (0..THEMES)
        .map(|theme| KiwoomTheme {
            code: format!("{}", 100 + theme),
            name: format!("가상테마 {theme}"),
            stock_count: THEME_MEMBERS as u64,
            change_rate: (theme % 21) as f64 - 10.0,
            period_return: (theme % 41) as f64 - 20.0,
            rising: (theme % THEME_MEMBERS) as u64,
            falling: (THEME_MEMBERS - theme % THEME_MEMBERS) as u64,
            leaders: members_of(theme, quotes).iter().take(2).map(|quote| quote.name.clone()).collect(),
        })
        .collect();
    write_snapshot(dir, header(DataKind::IntradayThemes), IntradayThemesBody { themes, pages: 2, complete: true, skipped: 0 }).unwrap();
}

fn write_leading_sectors(dir: &Path, quotes: &[StockQuote]) {
    let date = today().to_string();
    let star = json!({"met": true, "reason": "가상 이유"});
    let sectors: Vec<serde_json::Value> = (0..LEADING_SECTORS)
        .map(|sector| {
            let members: Vec<serde_json::Value> = members_of(sector, quotes)
                .iter()
                .map(|quote| json!({"symbol": quote.code, "name": quote.name, "price": quote.current_won, "changeRate": quote.change_pct(), "highRate": quote.change_pct(), "tradedMillionWon": quote.traded_million_won}))
                .collect();
            json!({
                "name": format!("가상테마 {sector}"), "summary": "가상 소식으로 주문이 늘 수 있습니다",
                "article": {"press": "가상일보", "url": "https://news.example/1", "date": date},
                "stars": {"recent": star, "settled": star, "direct": star, "money": star, "newMarket": star},
                "members": members,
            })
        })
        .collect();
    let path = leading_sectors::day_path(dir, today());
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, json!({"date": date, "asOf": now_unix(), "sectors": sectors}).to_string()).unwrap();
}

fn write_stock_story(dir: &Path) {
    let date = today().to_string();
    let point = json!({"title": "가상 이익", "text": "가상 이익이 늘었습니다.", "status": "확인됨", "sources": ["N1"]});
    let event = json!({"date": date, "text": "가상 실적을 냈습니다.", "direction": "up", "sources": ["N1"]});
    let sources: Vec<serde_json::Value> = (1..=STORY_SOURCES)
        .map(|index| json!({"id": format!("N{index}"), "kind": "article", "label": "가상 기사", "date": date, "press": "가상일보", "article": {"date": date, "seq": index.to_string(), "pressCode": "01", "categoryCode": "01"}}))
        .collect();
    let story = json!({
        "code": "005930", "name": "가상전자", "date": date, "type": "숫자가 받쳐 주는 상승", "model": "가상", "title": "가상 제목", "lead": "가상 설명",
        "up": vec![point.clone(); 4], "down": vec![point; 4], "events": vec![event; 8],
        "watch": [{"when": "1월", "title": "가상 일정", "text": "가상 확인", "sources": ["N1"]}], "breaks": ["가상 조건"], "sources": sources,
    });
    publish_stories(dir, &[story]);
}

fn write_rankings(dir: &Path, quotes: &[StockQuote]) {
    let excludes = Excludes { etf_etn: false, preferred: false };
    let balance = |market| Ranking::BidAskBalance { market, venue: Venue::Combined, sort: BalanceSort::NetBuyRemaining, excludes, exclude_managed: false };
    let foreign = |market| Ranking::InvestorNetBuy { market, investor: RankingInvestor::Foreign, direction: NetDirection::NetBuy, unit: TradeUnit::Amount, excludes };
    let program = |market| Ranking::Program { market, venue: Venue::Combined, direction: NetDirection::NetBuy, excludes };
    let remaining = |index: usize| {
        let buy = 100_000 + index as i64 * 997;
        let sell = 150_000 - index as i64 * 401;
        RankingFigures::BidAskBalance { total_sell_remaining: Shares(sell), total_buy_remaining: Shares(buy), net_buy_remaining: Shares(buy - sell), buy_ratio: Percent(buy as f64 / sell as f64 * 100.0) }
    };
    let amounts = |index: usize| {
        let net = (RANKING_ROWS - index) as i64 * 1_000_000_000;
        RankingFigures::NetAmounts { net: Won(net), buy: Won(net * 3), sell: Won(net * 2) }
    };
    let entry = |ranking: Ranking, skip: usize, figures: &dyn Fn(usize) -> RankingFigures| ConditionEntry {
        key: condition_key(&ranking),
        state: ConditionState::Ready,
        last: Some(ReceivedRanking {
            rows: quotes
                .iter()
                .skip(skip)
                .take(RANKING_ROWS)
                .enumerate()
                .map(|(index, quote)| SharedRankingRow { code: SymbolCode(quote.code.clone()), name: quote.name.clone(), price: Some(Won(quote.current_won as i64)), change_rate: Some(Percent(quote.change_pct())), figures: figures(index) })
                .collect(),
            pages: 1,
            end: true,
            limited: false,
            received_at: now_unix(),
            broker: Broker::Kiwoom,
            page_rows: Vec::new(),
        }),
    };
    let conditions = vec![
        entry(balance(Market::Kospi), 0, &remaining),
        entry(balance(Market::Kosdaq), market::KOSPI_STOCKS, &remaining),
        entry(foreign(RankingMarket::All), 0, &amounts),
        entry(foreign(RankingMarket::Kospi), 0, &amounts),
        entry(foreign(RankingMarket::Kosdaq), market::KOSPI_STOCKS, &amounts),
        entry(program(Market::Kospi), 0, &amounts),
        entry(program(Market::Kosdaq), market::KOSPI_STOCKS, &amounts),
    ];
    let path = part_path(dir, &today().yyyymmdd(), KEY_NAME);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    write_snapshot_at(path, header(DataKind::Rankings), RankingsPartBody { period_secs: 10, pages: 1, conditions }).unwrap();
}
