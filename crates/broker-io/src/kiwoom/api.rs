//! 시세 API만 허용(backend.md §4.4). 이 enum에 없는 api-id와 경로는 보낼 수 없다.

use browser_contract::market_overview::NetLeaderInvestor;
use domain::{IndexCode, KstDate, StockCode, Venue};
use serde::Serialize;

use super::wire;

pub use kiwoom_core::api_id::{ApiId, Endpoint, TradingApiId};
pub use kiwoom_core::market::MarketRequest;
pub use kiwoom_core::market::bars::{
    DailyChart, IndexDailyChart, IndexMinuteChart, IndexMonthlyChart, IndexWeeklyChart, IndexYearlyChart, KiwoomChartPeriod, MinuteChart, MonthlyChart, RegularDailyChart, RegularMinuteChart,
    RegularMonthlyChart, RegularWeeklyChart, RegularYearlyChart, WeeklyChart, YearlyChart, kiwoom_chart_period, uses_regular_chart_tr,
};
pub use kiwoom_core::market::intraday::{StockOrderBook, StockProgramTrades, StockTrades};
pub use kiwoom_core::market::investors::{StockForeignHoldings, StockInvestorDays};
pub use kiwoom_core::market::news::{NewsArticleRequest, NewsListRequest};
pub use kiwoom_core::market::quotes::{StockBasicInfo, StockQuotes};
pub use kiwoom_core::market::themes::{THEME_PERIOD_DAYS, ThemeGroups, ThemeMembers};
use kiwoom_core::market::exchange_code;

/// 거래소는 종목코드 접미사로 고른다(kiwoom.md 3·12·13절). 키움 종목코드는 이 함수로만 만든다.
pub use kiwoom_core::realtime::kiwoom_stock_code;

/// ka10099. `mrkt_tp=0`은 거래소 시장의 모든 상품, `10`은 코스닥이다(kiwoom.md §5).
#[derive(Serialize)]
pub struct StockList {
    mrkt_tp: &'static str,
}

impl StockList {
    pub const EXCHANGE: StockList = StockList { mrkt_tp: "0" };
    pub const KOSDAQ: StockList = StockList { mrkt_tp: "10" };
}

impl MarketRequest for StockList {
    const API_ID: ApiId = ApiId::Ka10099;
    type Response = wire::StockListResponse;
}

#[derive(Serialize)]
pub struct SectorCodeList {
    mrkt_tp: &'static str,
}

impl SectorCodeList {
    pub const KOSPI: SectorCodeList = SectorCodeList { mrkt_tp: "0" };
    pub const KOSDAQ: SectorCodeList = SectorCodeList { mrkt_tp: "1" };
    pub const KOSPI200: SectorCodeList = SectorCodeList { mrkt_tp: "2" };

    pub const fn market_type(&self) -> &'static str {
        self.mrkt_tp
    }
}

impl MarketRequest for SectorCodeList {
    const API_ID: ApiId = ApiId::Ka10101;
    type Response = wire::SectorCodeListResponse;
}

const AMOUNT: &str = "1";
const QUANTITY: &str = "2";
const SINGLE_SHARES: &str = "1";

#[derive(Serialize)]
pub struct StockProgramDaily {
    amt_qty_tp: &'static str,
    stk_cd: String,
    date: String,
}

impl StockProgramDaily {
    pub fn new(code: StockCode, date: KstDate) -> Self {
        StockProgramDaily { amt_qty_tp: PROGRAM_AMOUNT, stk_cd: kiwoom_stock_code(code, Venue::Combined), date: date.yyyymmdd() }
    }
}

impl MarketRequest for StockProgramDaily {
    const API_ID: ApiId = ApiId::Ka90013;
    type Response = wire::StockProgramDailyResponse;
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum RankMarket {
    All,
    Kospi,
    Kosdaq,
}

impl RankMarket {
    const fn code(self) -> &'static str {
        match self {
            RankMarket::All => "000",
            RankMarket::Kospi => "001",
            RankMarket::Kosdaq => "101",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ListedMarket {
    Kospi,
    Kosdaq,
}

impl ListedMarket {
    const fn order_book_code(self) -> &'static str {
        match self {
            ListedMarket::Kospi => "001",
            ListedMarket::Kosdaq => "101",
        }
    }

    const fn program_code(self) -> &'static str {
        match self {
            ListedMarket::Kospi => "P00101",
            ListedMarket::Kosdaq => "P10102",
        }
    }

    const fn combined_program_code(self) -> &'static str {
        match self {
            ListedMarket::Kospi => "P001_AL01",
            ListedMarket::Kosdaq => "P101_AL02",
        }
    }

    const fn sector_code(self) -> &'static str {
        match self {
            ListedMarket::Kospi => "0",
            ListedMarket::Kosdaq => "1",
        }
    }

    pub const fn index_code(self) -> IndexCode {
        match self {
            ListedMarket::Kospi => IndexCode::KOSPI,
            ListedMarket::Kosdaq => IndexCode::KOSDAQ,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ManagedIssues {
    Include,
    Exclude,
}

impl ManagedIssues {
    const fn condition(self) -> &'static str {
        match self {
            ManagedIssues::Include => "0",
            ManagedIssues::Exclude => "1",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum LimitMoves {
    Include,
    Exclude,
}

impl LimitMoves {
    const fn code(self) -> &'static str {
        match self {
            LimitMoves::Include => "1",
            LimitMoves::Exclude => "0",
        }
    }
}

macro_rules! market_request {
    ($name:ident, $api:ident, $resp:ty) => {
        impl MarketRequest for $name {
            const API_ID: ApiId = ApiId::$api;
            type Response = $resp;
        }
    };
}

#[derive(Serialize)]
pub struct TradeValueRanking {
    mrkt_tp: &'static str,
    mang_stk_incls: &'static str,
    stex_tp: &'static str,
}

impl TradeValueRanking {
    pub fn new(market: RankMarket, venue: Venue, managed: ManagedIssues) -> Self {
        let mang_stk_incls = match managed {
            ManagedIssues::Include => "1",
            ManagedIssues::Exclude => "0",
        };
        TradeValueRanking { mrkt_tp: market.code(), mang_stk_incls, stex_tp: exchange_code(venue) }
    }
}

market_request!(TradeValueRanking, Ka10032, wire::TradeValueRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum VolumeOrder {
    Volume,
    Turnover,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TradingSession {
    All,
    Regular,
    PreMarket,
    AfterMarket,
}

impl TradingSession {
    const fn code(self) -> &'static str {
        match self {
            TradingSession::All => "0",
            TradingSession::Regular => "1",
            TradingSession::PreMarket => "2",
            TradingSession::AfterMarket => "3",
        }
    }
}

#[derive(Serialize)]
pub struct TradingVolumeRanking {
    mrkt_tp: &'static str,
    sort_tp: &'static str,
    mang_stk_incls: &'static str,
    crd_tp: &'static str,
    trde_qty_tp: &'static str,
    pric_tp: &'static str,
    trde_prica_tp: &'static str,
    mrkt_open_tp: &'static str,
    stex_tp: &'static str,
}

impl TradingVolumeRanking {
    pub fn new(order: VolumeOrder, market: RankMarket, venue: Venue, session: TradingSession, managed: ManagedIssues) -> Self {
        let sort_tp = match order {
            VolumeOrder::Volume => "1",
            VolumeOrder::Turnover => "2",
        };
        let mang_stk_incls = match managed {
            ManagedIssues::Include => "0",
            ManagedIssues::Exclude => "1",
        };
        TradingVolumeRanking {
            mrkt_tp: market.code(),
            sort_tp,
            mang_stk_incls,
            crd_tp: "0",
            trde_qty_tp: "0",
            pric_tp: "0",
            trde_prica_tp: "0",
            mrkt_open_tp: session.code(),
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(TradingVolumeRanking, Ka10030, wire::TradingVolumeRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SurgeBaseline {
    PreviousDay,
    OneMinute,
    FiveMinutes,
    TenMinutes,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SurgeOrder {
    Volume,
    Rate,
    DropRate,
}

#[derive(Serialize)]
pub struct VolumeSurgeRanking {
    mrkt_tp: &'static str,
    sort_tp: &'static str,
    tm_tp: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    tm: Option<&'static str>,
    trde_qty_tp: &'static str,
    stk_cnd: &'static str,
    pric_tp: &'static str,
    stex_tp: &'static str,
}

impl VolumeSurgeRanking {
    pub fn new(market: RankMarket, venue: Venue, baseline: SurgeBaseline, order: SurgeOrder, managed: ManagedIssues) -> Self {
        let (tm_tp, tm) = match baseline {
            SurgeBaseline::PreviousDay => ("2", None),
            SurgeBaseline::OneMinute => ("1", Some("1")),
            SurgeBaseline::FiveMinutes => ("1", Some("5")),
            SurgeBaseline::TenMinutes => ("1", Some("10")),
        };
        let sort_tp = match order {
            SurgeOrder::Volume => "1",
            SurgeOrder::Rate => "2",
            SurgeOrder::DropRate => "4",
        };
        VolumeSurgeRanking {
            mrkt_tp: market.code(),
            sort_tp,
            tm_tp,
            tm,
            trde_qty_tp: "5",
            stk_cnd: managed.condition(),
            pric_tp: "0",
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(VolumeSurgeRanking, Ka10023, wire::VolumeSurgeRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PriceDirection {
    Rising,
    Falling,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum MinimumTradeValue {
    Any,
    OneHundredMillion,
    OneBillion,
    TenBillion,
}

impl MinimumTradeValue {
    const fn code(self) -> &'static str {
        match self {
            MinimumTradeValue::Any => "0",
            MinimumTradeValue::OneHundredMillion => "10",
            MinimumTradeValue::OneBillion => "100",
            MinimumTradeValue::TenBillion => "1000",
        }
    }
}

#[derive(Serialize)]
pub struct PriceChangeRanking {
    mrkt_tp: &'static str,
    sort_tp: &'static str,
    trde_qty_cnd: &'static str,
    stk_cnd: &'static str,
    crd_cnd: &'static str,
    updown_incls: &'static str,
    pric_cnd: &'static str,
    trde_prica_cnd: &'static str,
    stex_tp: &'static str,
}

impl PriceChangeRanking {
    pub fn new(direction: PriceDirection, market: RankMarket, venue: Venue, limit_moves: LimitMoves, minimum_value: MinimumTradeValue, managed: ManagedIssues) -> Self {
        let sort_tp = match direction {
            PriceDirection::Rising => "1",
            PriceDirection::Falling => "3",
        };
        PriceChangeRanking {
            mrkt_tp: market.code(),
            sort_tp,
            trde_qty_cnd: "0000",
            stk_cnd: managed.condition(),
            crd_cnd: "0",
            updown_incls: limit_moves.code(),
            pric_cnd: "0",
            trde_prica_cnd: minimum_value.code(),
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(PriceChangeRanking, Ka10027, wire::PriceChangeRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ExpectedOrder {
    Rising,
    Falling,
}

#[derive(Serialize)]
pub struct ExpectedExecutionRanking {
    mrkt_tp: &'static str,
    sort_tp: &'static str,
    trde_qty_cnd: &'static str,
    stk_cnd: &'static str,
    crd_cnd: &'static str,
    pric_cnd: &'static str,
    stex_tp: &'static str,
}

impl ExpectedExecutionRanking {
    pub fn new(order: ExpectedOrder, market: RankMarket, venue: Venue, managed: ManagedIssues) -> Self {
        let sort_tp = match order {
            ExpectedOrder::Rising => "1",
            ExpectedOrder::Falling => "4",
        };
        ExpectedExecutionRanking {
            mrkt_tp: market.code(),
            sort_tp,
            trde_qty_cnd: "0",
            stk_cnd: managed.condition(),
            crd_cnd: "0",
            pric_cnd: "0",
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(ExpectedExecutionRanking, Ka10029, wire::ExpectedExecutionRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum InvestorGroup {
    Foreigner,
    ForeignFirm,
    FinancialInvestment,
    InvestmentTrust,
    OtherFinance,
    Bank,
    Insurance,
    Pension,
    State,
    OtherCorporation,
    Institution,
}

impl InvestorGroup {
    const fn code(self) -> &'static str {
        match self {
            InvestorGroup::Foreigner => "9000",
            InvestorGroup::ForeignFirm => "9100",
            InvestorGroup::FinancialInvestment => "1000",
            InvestorGroup::InvestmentTrust => "3000",
            InvestorGroup::OtherFinance => "5000",
            InvestorGroup::Bank => "4000",
            InvestorGroup::Insurance => "2000",
            InvestorGroup::Pension => "6000",
            InvestorGroup::State => "7000",
            InvestorGroup::OtherCorporation => "7100",
            InvestorGroup::Institution => "9999",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum NetSide {
    Buying,
    Selling,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum InvestorUnit {
    Amount,
    Quantity,
}

#[derive(Serialize)]
pub struct InvestorNetRanking {
    trde_tp: &'static str,
    mrkt_tp: &'static str,
    orgn_tp: &'static str,
    amt_qty_tp: &'static str,
}

impl InvestorNetRanking {
    pub fn new(investor: InvestorGroup, side: NetSide, unit: InvestorUnit, market: RankMarket) -> Self {
        let trde_tp = match side {
            NetSide::Buying => "1",
            NetSide::Selling => "2",
        };
        let amt_qty_tp = match unit {
            InvestorUnit::Amount => "1",
            InvestorUnit::Quantity => "2",
        };
        InvestorNetRanking { trde_tp, mrkt_tp: market.code(), orgn_tp: investor.code(), amt_qty_tp }
    }
}

market_request!(InvestorNetRanking, Ka10065, wire::InvestorNetRankingResponse);

#[derive(Serialize)]
pub struct InvestorPeriodRanking {
    strt_dt: String,
    end_dt: String,
    trde_tp: &'static str,
    mrkt_tp: &'static str,
    invsr_tp: &'static str,
    stex_tp: &'static str,
}

impl InvestorPeriodRanking {
    pub fn new(investor: NetLeaderInvestor, side: NetSide, market: ListedMarket, from: KstDate, to: KstDate) -> Self {
        let invsr_tp = match investor {
            NetLeaderInvestor::Foreign => "9000",
            NetLeaderInvestor::Institution => "9999",
            NetLeaderInvestor::FinancialInvestment => "1000",
            NetLeaderInvestor::InvestmentTrust => "3000",
            NetLeaderInvestor::PrivateFund => "3100",
            NetLeaderInvestor::PensionFund => "6000",
            NetLeaderInvestor::Insurance => "2000",
            NetLeaderInvestor::Bank => "4000",
            NetLeaderInvestor::OtherFinancial => "5000",
            NetLeaderInvestor::State => "7000",
        };
        let trde_tp = match side {
            NetSide::Buying => "2",
            NetSide::Selling => "1",
        };
        InvestorPeriodRanking { strt_dt: from.yyyymmdd(), end_dt: to.yyyymmdd(), trde_tp, mrkt_tp: market.order_book_code(), invsr_tp, stex_tp: exchange_code(Venue::Combined) }
    }
}

market_request!(InvestorPeriodRanking, Ka10058, wire::InvestorPeriodRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum StreakSide {
    Buying,
    Selling,
}

#[derive(Serialize)]
pub struct ForeignStreakRanking {
    mrkt_tp: &'static str,
    trde_tp: &'static str,
    base_dt_tp: &'static str,
    stex_tp: &'static str,
}

impl ForeignStreakRanking {
    pub fn new(side: StreakSide, market: RankMarket, venue: Venue) -> Self {
        let trde_tp = match side {
            StreakSide::Buying => "2",
            StreakSide::Selling => "1",
        };
        ForeignStreakRanking { mrkt_tp: market.code(), trde_tp, base_dt_tp: "0", stex_tp: exchange_code(venue) }
    }
}

market_request!(ForeignStreakRanking, Ka10035, wire::ForeignStreakRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ProgramSide {
    NetBuying,
    NetSelling,
}

#[derive(Serialize)]
pub struct ProgramNetRanking {
    trde_upper_tp: &'static str,
    amt_qty_tp: &'static str,
    mrkt_tp: &'static str,
    stex_tp: &'static str,
}

impl ProgramNetRanking {
    pub fn new(side: ProgramSide, market: ListedMarket, venue: Venue) -> Self {
        let trde_upper_tp = match side {
            ProgramSide::NetBuying => "2",
            ProgramSide::NetSelling => "1",
        };
        ProgramNetRanking { trde_upper_tp, amt_qty_tp: "1", mrkt_tp: market.program_code(), stex_tp: exchange_code(venue) }
    }
}

market_request!(ProgramNetRanking, Ka90003, wire::ProgramNetRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum BalanceOrder {
    NetBuyBalance,
    NetSellBalance,
    BuyRatio,
    SellRatio,
}

#[derive(Serialize)]
pub struct OrderBookBalanceRanking {
    mrkt_tp: &'static str,
    sort_tp: &'static str,
    trde_qty_tp: &'static str,
    stk_cnd: &'static str,
    crd_cnd: &'static str,
    stex_tp: &'static str,
}

impl OrderBookBalanceRanking {
    pub fn new(order: BalanceOrder, market: ListedMarket, venue: Venue, managed: ManagedIssues) -> Self {
        let sort_tp = match order {
            BalanceOrder::NetBuyBalance => "1",
            BalanceOrder::NetSellBalance => "2",
            BalanceOrder::BuyRatio => "3",
            BalanceOrder::SellRatio => "4",
        };
        OrderBookBalanceRanking {
            mrkt_tp: market.order_book_code(),
            sort_tp,
            trde_qty_tp: "0000",
            stk_cnd: managed.condition(),
            crd_cnd: "0",
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(OrderBookBalanceRanking, Ka10020, wire::OrderBookBalanceRankingResponse);

#[derive(Serialize)]
pub struct CreditRatioRanking {
    mrkt_tp: &'static str,
    trde_qty_tp: &'static str,
    stk_cnd: &'static str,
    updown_incls: &'static str,
    crd_cnd: &'static str,
    stex_tp: &'static str,
}

impl CreditRatioRanking {
    pub fn new(market: RankMarket, venue: Venue, managed: ManagedIssues) -> Self {
        CreditRatioRanking {
            mrkt_tp: market.code(),
            trde_qty_tp: "0",
            stk_cnd: managed.condition(),
            updown_incls: LimitMoves::Include.code(),
            crd_cnd: "0",
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(CreditRatioRanking, Ka10033, wire::CreditRatioRankingResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ViewWindow {
    ThirtySeconds,
    OneMinute,
    TenMinutes,
    OneHour,
    Today,
}

#[derive(Serialize)]
pub struct MostViewedRanking {
    qry_tp: &'static str,
}

impl MostViewedRanking {
    pub fn new(window: ViewWindow) -> Self {
        let qry_tp = match window {
            ViewWindow::ThirtySeconds => "5",
            ViewWindow::OneMinute => "1",
            ViewWindow::TenMinutes => "2",
            ViewWindow::OneHour => "3",
            ViewWindow::Today => "4",
        };
        MostViewedRanking { qry_tp }
    }
}

market_request!(MostViewedRanking, Ka00198, wire::MostViewedRankingResponse);

#[derive(Serialize)]
pub struct AllIndices {
    mrkt_tp: &'static str,
    inds_cd: String,
}

impl AllIndices {
    pub fn new(market: ListedMarket) -> Self {
        AllIndices { mrkt_tp: market.sector_code(), inds_cd: market.index_code().as_str().to_owned() }
    }
}

market_request!(AllIndices, Ka20003, wire::AllIndicesResponse);

const SECTOR_NET_AMOUNT: &str = "0";

#[derive(Serialize)]
pub struct SectorInvestorNet {
    mrkt_tp: &'static str,
    amt_qty_tp: &'static str,
    base_dt: String,
    stex_tp: &'static str,
}

impl SectorInvestorNet {
    pub fn new(market: ListedMarket, day: KstDate) -> Self {
        SectorInvestorNet { mrkt_tp: market.sector_code(), amt_qty_tp: SECTOR_NET_AMOUNT, base_dt: day.yyyymmdd(), stex_tp: exchange_code(Venue::Combined) }
    }
}

market_request!(SectorInvestorNet, Ka10051, wire::SectorInvestorNetResponse);

const PROGRAM_AMOUNT: &str = "1";

#[derive(Serialize)]
struct ProgramTrendBody {
    date: String,
    amt_qty_tp: &'static str,
    mrkt_tp: &'static str,
    min_tic_tp: &'static str,
    stex_tp: &'static str,
}

impl ProgramTrendBody {
    fn new(market: ListedMarket, day: KstDate, min_tic_tp: &'static str) -> Self {
        ProgramTrendBody { date: day.yyyymmdd(), amt_qty_tp: PROGRAM_AMOUNT, mrkt_tp: market.combined_program_code(), min_tic_tp, stex_tp: exchange_code(Venue::Combined) }
    }
}

#[derive(Serialize)]
pub struct ProgramTrendByMinute(ProgramTrendBody);

impl ProgramTrendByMinute {
    pub fn new(market: ListedMarket, today: KstDate) -> Self {
        ProgramTrendByMinute(ProgramTrendBody::new(market, today, "0"))
    }
}

market_request!(ProgramTrendByMinute, Ka90005, wire::ProgramTrendByMinuteResponse);

#[derive(Serialize)]
pub struct ProgramTrendByDay(ProgramTrendBody);

impl ProgramTrendByDay {
    pub fn new(market: ListedMarket, today: KstDate) -> Self {
        ProgramTrendByDay(ProgramTrendBody::new(market, today, "1"))
    }
}

market_request!(ProgramTrendByDay, Ka90010, wire::ProgramTrendByDayResponse);

#[derive(Serialize)]
pub struct InstitutionForeignStreak {
    dt: &'static str,
    mrkt_tp: &'static str,
    netslmt_tp: &'static str,
    stk_inds_tp: &'static str,
    amt_qty_tp: &'static str,
    stex_tp: &'static str,
}

impl InstitutionForeignStreak {
    pub fn new(side: StreakSide, market: ListedMarket) -> Self {
        let netslmt_tp = match side {
            StreakSide::Buying => "2",
            StreakSide::Selling => "1",
        };
        InstitutionForeignStreak { dt: "1", mrkt_tp: market.order_book_code(), netslmt_tp, stk_inds_tp: "0", amt_qty_tp: "0", stex_tp: exchange_code(Venue::Combined) }
    }
}

market_request!(InstitutionForeignStreak, Ka10131, wire::InstitutionForeignStreakResponse);

#[derive(Serialize)]
pub struct ViTriggeredStocks {
    mrkt_tp: &'static str,
    bf_mkrt_tp: &'static str,
    motn_tp: &'static str,
    motn_drc: &'static str,
    skip_stk: &'static str,
    trde_qty_tp: &'static str,
    min_trde_qty: &'static str,
    max_trde_qty: &'static str,
    trde_prica_tp: &'static str,
    min_trde_prica: &'static str,
    max_trde_prica: &'static str,
    stex_tp: &'static str,
}

impl ViTriggeredStocks {
    pub const KRX_TODAY: ViTriggeredStocks = ViTriggeredStocks {
        mrkt_tp: "000",
        bf_mkrt_tp: "0",
        motn_tp: "0",
        motn_drc: "0",
        skip_stk: "000000000",
        trde_qty_tp: "0",
        min_trde_qty: "0",
        max_trde_qty: "0",
        trde_prica_tp: "0",
        min_trde_prica: "0",
        max_trde_prica: "0",
        stex_tp: "1",
    };
}

market_request!(ViTriggeredStocks, Ka10054, wire::ViTriggeredStocksResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum LimitPriceSide {
    Upper,
    Lower,
}

#[derive(Serialize)]
pub struct LimitPriceStocks {
    mrkt_tp: &'static str,
    updown_tp: &'static str,
    sort_tp: &'static str,
    stk_cnd: &'static str,
    trde_qty_tp: &'static str,
    crd_cnd: &'static str,
    trde_gold_tp: &'static str,
    stex_tp: &'static str,
}

impl LimitPriceStocks {
    pub fn new(side: LimitPriceSide, market: RankMarket, venue: Venue) -> Self {
        let updown_tp = match side {
            LimitPriceSide::Upper => "1",
            LimitPriceSide::Lower => "4",
        };
        LimitPriceStocks { mrkt_tp: market.code(), updown_tp, sort_tp: "2", stk_cnd: ManagedIssues::Include.condition(), trde_qty_tp: "00000", crd_cnd: "0", trde_gold_tp: "0", stex_tp: exchange_code(venue) }
    }
}

market_request!(LimitPriceStocks, Ka10017, wire::LimitPriceStocksResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ExtremeSide {
    High,
    Low,
}

#[derive(Serialize)]
pub struct NewHighLowStocks {
    mrkt_tp: &'static str,
    ntl_tp: &'static str,
    high_low_close_tp: &'static str,
    stk_cnd: &'static str,
    trde_qty_tp: &'static str,
    crd_cnd: &'static str,
    updown_incls: &'static str,
    dt: String,
    stex_tp: &'static str,
}

impl NewHighLowStocks {
    pub const WINDOW_DAYS: u32 = 250;

    pub fn new(side: ExtremeSide, market: RankMarket, venue: Venue) -> Self {
        let ntl_tp = match side {
            ExtremeSide::High => "1",
            ExtremeSide::Low => "2",
        };
        NewHighLowStocks {
            mrkt_tp: market.code(),
            ntl_tp,
            high_low_close_tp: "1",
            stk_cnd: ManagedIssues::Include.condition(),
            trde_qty_tp: "00000",
            crd_cnd: "0",
            updown_incls: "1",
            dt: Self::WINDOW_DAYS.to_string(),
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(NewHighLowStocks, Ka10016, wire::NewHighLowStocksResponse);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum InvestorTradeSide {
    Buy,
    Sell,
}

const HISTORY_INVESTOR_BUY: &str = "1";
const HISTORY_INVESTOR_SELL: &str = "2";
const DAILY_PRICE_INDICATOR_DEFAULT: &str = "0";

const fn history_investor_side_code(side: InvestorTradeSide) -> &'static str {
    match side {
        InvestorTradeSide::Buy => HISTORY_INVESTOR_BUY,
        InvestorTradeSide::Sell => HISTORY_INVESTOR_SELL,
    }
}

const fn history_investor_unit_code(unit: InvestorUnit) -> &'static str {
    match unit {
        InvestorUnit::Amount => AMOUNT,
        InvestorUnit::Quantity => QUANTITY,
    }
}

#[derive(Serialize)]
pub struct StockInvestorChart {
    dt: String,
    stk_cd: String,
    amt_qty_tp: &'static str,
    trde_tp: &'static str,
    unit_tp: &'static str,
}

impl StockInvestorChart {
    pub fn new(
        code: StockCode,
        venue: Venue,
        dt: KstDate,
        side: InvestorTradeSide,
        unit: InvestorUnit,
    ) -> Self {
        StockInvestorChart {
            dt: dt.yyyymmdd(),
            stk_cd: kiwoom_stock_code(code, venue),
            amt_qty_tp: history_investor_unit_code(unit),
            trde_tp: history_investor_side_code(side),
            unit_tp: SINGLE_SHARES,
        }
    }
}

market_request!(StockInvestorChart, Ka10060, wire::StockInvestorChartResponse);

#[derive(Serialize)]
pub struct AfterCloseInvestorTrade {
    mrkt_tp: &'static str,
    amt_qty_tp: &'static str,
    trde_tp: &'static str,
    stex_tp: &'static str,
}

impl AfterCloseInvestorTrade {
    pub fn new(
        market: ListedMarket,
        venue: Venue,
        side: InvestorTradeSide,
        unit: InvestorUnit,
    ) -> Self {
        AfterCloseInvestorTrade {
            mrkt_tp: market.order_book_code(),
            amt_qty_tp: history_investor_unit_code(unit),
            trde_tp: history_investor_side_code(side),
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(AfterCloseInvestorTrade, Ka10066, wire::AfterCloseInvestorTradeResponse);

#[derive(Serialize)]
pub struct DailyStockPrice {
    stk_cd: String,
    qry_dt: String,
    indc_tp: &'static str,
}

impl DailyStockPrice {
    pub fn new(code: StockCode, qry_dt: KstDate) -> Self {
        DailyStockPrice {
            stk_cd: kiwoom_stock_code(code, Venue::Krx),
            qry_dt: qry_dt.yyyymmdd(),
            indc_tp: DAILY_PRICE_INDICATOR_DEFAULT,
        }
    }
}

market_request!(DailyStockPrice, Ka10086, wire::DailyStockPriceResponse);

#[derive(Serialize)]
pub struct StockProgramStatus {
    dt: String,
    mrkt_tp: &'static str,
    stex_tp: &'static str,
}

impl StockProgramStatus {
    pub fn new(dt: KstDate, market: ListedMarket, venue: Venue) -> Self {
        StockProgramStatus {
            dt: dt.yyyymmdd(),
            mrkt_tp: market.program_code(),
            stex_tp: exchange_code(venue),
        }
    }
}

market_request!(StockProgramStatus, Ka90004, wire::StockProgramStatusResponse);

#[cfg(test)]
mod tests {
    use domain::Period;

    use super::*;
    use serde_json::json;

    fn today() -> KstDate {
        KstDate::new(2026, 11, 9).unwrap()
    }

    #[test]
    fn request_bodies_match_the_probed_shape() {
        let c = StockCode::parse("005930").unwrap();
        assert_eq!(
            serde_json::to_value(DailyChart::new(c, Venue::Combined, today())).unwrap(),
            json!({"stk_cd": "005930_AL", "base_dt": "20261109", "upd_stkpc_tp": "1"})
        );
        assert_eq!(serde_json::to_value(MonthlyChart::new(c, Venue::Krx, today())).unwrap()["stk_cd"], "005930");
        assert_eq!(serde_json::to_value(WeeklyChart::new(c, Venue::Nxt, today())).unwrap()["stk_cd"], "005930_NX");
        assert_eq!(
            serde_json::to_value(IndexWeeklyChart::new(IndexCode::KOSDAQ, today())).unwrap(),
            json!({"inds_cd": "101", "base_dt": "20261109"})
        );
        assert_eq!(serde_json::to_value(StockList::KOSDAQ).unwrap(), json!({"mrkt_tp": "10"}));
    }

    #[test]
    fn minute_bodies_take_tic_scope_from_the_period_and_a_past_base_dt() {
        let c = StockCode::parse("005930").unwrap();
        let past = KstDate::new(2026, 6, 1).unwrap();
        assert_eq!(
            serde_json::to_value(MinuteChart::new(c, Venue::Nxt, Period::M15, past).unwrap()).unwrap(),
            json!({"stk_cd": "005930_NX", "tic_scope": "15", "upd_stkpc_tp": "1", "base_dt": "20260601"})
        );
        let scopes: Vec<_> = Period::ALL
            .into_iter()
            .filter_map(|p| MinuteChart::new(c, Venue::Krx, p, today()))
            .map(|r| serde_json::to_value(r).unwrap()["tic_scope"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(scopes, ["1", "3", "5", "10", "15", "30", "60"]);
        assert_eq!(
            serde_json::to_value(IndexMinuteChart::new(IndexCode::KOSPI, Period::M1, today()).unwrap()).unwrap(),
            json!({"inds_cd": "001", "tic_scope": "1", "base_dt": "20261109"})
        );
        assert!(IndexMinuteChart::new(IndexCode::KOSPI, Period::Day, today()).is_none());
        assert_eq!(<IndexMinuteChart as MarketRequest>::API_ID.as_str(), "ka20005");
    }

    #[test]
    fn quote_body_joins_codes_of_one_venue_and_caps_at_100() {
        let codes: Vec<StockCode> = ["005930", "000660"].iter().map(|c| StockCode::parse(c).unwrap()).collect();
        assert_eq!(serde_json::to_value(StockQuotes::new(&codes, Venue::Combined).unwrap()).unwrap(), json!({"stk_cd": "005930_AL|000660_AL"}));
        assert_eq!(serde_json::to_value(StockQuotes::new(&codes, Venue::Krx).unwrap()).unwrap(), json!({"stk_cd": "005930|000660"}));
        assert_eq!(<StockQuotes as MarketRequest>::API_ID.path(), "/api/dostk/stkinfo");
        let many = vec![codes[0]; 101];
        assert!(StockQuotes::new(&many[..100], Venue::Krx).is_some());
        assert!(StockQuotes::new(&many, Venue::Krx).is_none(), "101개는 1634로 거절된다");
        assert!(StockQuotes::new(&[], Venue::Combined).is_none());
        let mixed = StockQuotes::of_venues(&[(codes[0], Venue::Nxt), (codes[1], Venue::Combined), (codes[0], Venue::Krx)]).unwrap();
        assert_eq!(serde_json::to_value(mixed).unwrap(), json!({"stk_cd": "005930_NX|000660_AL|005930"}));
    }

    #[test]
    fn basic_info_body_asks_for_the_combined_code() {
        let c = StockCode::parse("005930").unwrap();
        assert_eq!(serde_json::to_value(StockBasicInfo::new(c)).unwrap(), json!({"stk_cd": "005930_AL"}));
        assert_eq!(<StockBasicInfo as MarketRequest>::API_ID.as_str(), "ka10001");
        assert_eq!(<StockBasicInfo as MarketRequest>::API_ID.path(), "/api/dostk/stkinfo");
    }

    #[test]
    fn investor_bodies_ask_for_combined_net_buying_in_single_shares_from_today() {
        let c = StockCode::parse("247540").unwrap();
        assert_eq!(serde_json::to_value(StockForeignHoldings::new(c)).unwrap(), json!({"stk_cd": "247540"}));
        assert_eq!(
            serde_json::to_value(StockInvestorDays::new(c, Venue::Combined, today(), browser_contract::InvestorUnit::Shares)).unwrap(),
            json!({"dt": "20261109", "stk_cd": "247540_AL", "amt_qty_tp": "2", "trde_tp": "0", "unit_tp": "1"})
        );
        assert_eq!(
            serde_json::to_value(StockInvestorDays::new(c, Venue::Combined, KstDate::new(2026, 6, 30).unwrap(), browser_contract::InvestorUnit::Amount)).unwrap(),
            json!({"dt": "20260630", "stk_cd": "247540_AL", "amt_qty_tp": "1", "trde_tp": "0", "unit_tp": "1"})
        );
        assert_eq!((<StockForeignHoldings as MarketRequest>::API_ID.as_str(), ApiId::Ka10008.path()), ("ka10008", "/api/dostk/frgnistt"));
        assert_eq!((<StockInvestorDays as MarketRequest>::API_ID.as_str(), ApiId::Ka10059.path()), ("ka10059", "/api/dostk/stkinfo"));
    }

    #[test]
    fn feed_bodies_ask_for_the_book_by_venue_and_programs_and_todays_trades() {
        let c = StockCode::parse("005930").unwrap();
        assert_eq!(serde_json::to_value(StockOrderBook::new(c, Venue::Combined)).unwrap(), json!({"stk_cd": "005930_AL"}));
        assert_eq!(serde_json::to_value(StockOrderBook::new(c, Venue::Krx)).unwrap(), json!({"stk_cd": "005930"}));
        assert_eq!(serde_json::to_value(StockTrades::new(c, Venue::Nxt)).unwrap(), json!({"stk_cd": "005930_NX"}));
        assert_eq!(serde_json::to_value(StockProgramTrades::new(c, today())).unwrap(), json!({"stk_cd": "005930_AL", "date": "20261109", "amt_qty_tp": "2"}));
        assert_eq!((<StockOrderBook as MarketRequest>::API_ID.as_str(), ApiId::Ka10004.path()), ("ka10004", "/api/dostk/mrkcond"));
        assert_eq!((<StockTrades as MarketRequest>::API_ID.as_str(), ApiId::Ka10003.path()), ("ka10003", "/api/dostk/stkinfo"));
        assert_eq!((<StockProgramTrades as MarketRequest>::API_ID.as_str(), ApiId::Ka90008.path()), ("ka90008", "/api/dostk/mrkcond"));
        assert_eq!(serde_json::to_value(StockProgramDaily::new(c, today())).unwrap(), json!({"amt_qty_tp": "1", "stk_cd": "005930_AL", "date": "20261109"}));
        assert_eq!((<StockProgramDaily as MarketRequest>::API_ID.as_str(), ApiId::Ka90013.path()), ("ka90013", "/api/dostk/mrkcond"));
    }

    #[test]
    fn api_ids_and_paths() {
        assert_eq!(<WeeklyChart as MarketRequest>::API_ID.as_str(), "ka10082");
        assert_eq!(<IndexMonthlyChart as MarketRequest>::API_ID.as_str(), "ka20008");
        assert_eq!(ApiId::Au10001.path(), "/oauth2/token");
        assert_eq!(ApiId::Ka10099.path(), "/api/dostk/stkinfo");
        assert_eq!(ApiId::Ka20007.path(), "/api/dostk/chart");
    }

    fn body(request: impl Serialize) -> serde_json::Value {
        serde_json::to_value(request).unwrap()
    }

    #[test]
    fn ranking_paths_follow_the_tr_family() {
        let rkinfo = [ApiId::Ka10032, ApiId::Ka10030, ApiId::Ka10023, ApiId::Ka10027, ApiId::Ka10029, ApiId::Ka10065, ApiId::Ka10035, ApiId::Ka10020, ApiId::Ka10033];
        assert!(rkinfo.iter().all(|id| id.path() == "/api/dostk/rkinfo"));
        assert_eq!(ApiId::Ka90003.path(), "/api/dostk/stkinfo");
        assert_eq!(ApiId::Ka00198.path(), "/api/dostk/stkinfo");
        let names: Vec<_> = rkinfo.iter().chain([ApiId::Ka90003, ApiId::Ka00198].iter()).map(|id| id.as_str()).collect();
        assert_eq!(names, ["ka10032", "ka10030", "ka10023", "ka10027", "ka10029", "ka10065", "ka10035", "ka10020", "ka10033", "ka90003", "ka00198"]);
        assert_eq!(<TradeValueRanking as MarketRequest>::API_ID, ApiId::Ka10032);
        assert_eq!(<MostViewedRanking as MarketRequest>::API_ID, ApiId::Ka00198);
        assert_eq!(<ProgramNetRanking as MarketRequest>::API_ID, ApiId::Ka90003);
    }

    #[test]
    fn investor_period_ranking_sends_the_date_range_and_the_opposite_side_codes_of_ka10065() {
        let from = KstDate::new(2026, 11, 3).unwrap();
        assert_eq!(<InvestorPeriodRanking as MarketRequest>::API_ID.path(), "/api/dostk/stkinfo");
        assert_eq!(
            body(InvestorPeriodRanking::new(NetLeaderInvestor::PrivateFund, NetSide::Buying, ListedMarket::Kosdaq, from, today())),
            json!({"strt_dt": "20261103", "end_dt": "20261109", "trde_tp": "2", "mrkt_tp": "101", "invsr_tp": "3100", "stex_tp": "3"})
        );
        assert_eq!(body(InvestorPeriodRanking::new(NetLeaderInvestor::Institution, NetSide::Selling, ListedMarket::Kospi, from, today()))["trde_tp"], "1");
        let codes = NetLeaderInvestor::ALL.map(|investor| body(InvestorPeriodRanking::new(investor, NetSide::Buying, ListedMarket::Kospi, from, today()))["invsr_tp"].as_str().unwrap().to_owned());
        assert_eq!(codes, ["9000", "9999", "1000", "3000", "3100", "6000", "2000", "4000", "5000", "7000"]);
    }

    #[test]
    fn theme_bodies_follow_the_guide_and_refuse_bad_periods_and_codes() {
        assert_eq!((ApiId::Ka90001.path(), ApiId::Ka90002.path()), ("/api/dostk/thme", "/api/dostk/thme"));
        assert_eq!((<ThemeGroups as MarketRequest>::API_ID.as_str(), <ThemeMembers as MarketRequest>::API_ID.as_str()), ("ka90001", "ka90002"));
        assert_eq!(
            body(ThemeGroups::by_change_rate(20, Venue::Combined).unwrap()),
            json!({"qry_tp": "0", "stk_cd": "", "date_tp": "20", "thema_nm": "", "flu_pl_amt_tp": "3", "stex_tp": "3"})
        );
        assert_eq!(body(ThemeMembers::new(" 319 ", 5, Venue::Krx).unwrap()), json!({"date_tp": "5", "thema_grp_cd": "319", "stex_tp": "1"}));
        assert!(ThemeGroups::by_change_rate(0, Venue::Combined).is_none() && ThemeGroups::by_change_rate(100, Venue::Combined).is_none());
        for code in ["", "1234567", "31/9", "가나"] {
            assert!(ThemeMembers::new(code, 1, Venue::Combined).is_none(), "{code:?}");
        }
    }

    #[test]
    fn trade_value_and_trading_volume_send_opposite_managed_issue_codes() {
        assert_eq!(
            body(TradeValueRanking::new(RankMarket::All, Venue::Combined, ManagedIssues::Exclude)),
            json!({"mrkt_tp": "000", "mang_stk_incls": "0", "stex_tp": "3"})
        );
        assert_eq!(body(TradeValueRanking::new(RankMarket::Kospi, Venue::Krx, ManagedIssues::Include))["mang_stk_incls"], "1");
        assert_eq!(
            body(TradingVolumeRanking::new(VolumeOrder::Volume, RankMarket::Kosdaq, Venue::Nxt, TradingSession::Regular, ManagedIssues::Exclude)),
            json!({"mrkt_tp": "101", "sort_tp": "1", "mang_stk_incls": "1", "crd_tp": "0", "trde_qty_tp": "0", "pric_tp": "0", "trde_prica_tp": "0", "mrkt_open_tp": "1", "stex_tp": "2"})
        );
        assert_eq!(body(TradingVolumeRanking::new(VolumeOrder::Turnover, RankMarket::All, Venue::Krx, TradingSession::All, ManagedIssues::Include))["sort_tp"], "2");
        assert_eq!(body(TradingVolumeRanking::new(VolumeOrder::Turnover, RankMarket::All, Venue::Krx, TradingSession::All, ManagedIssues::Include))["mang_stk_incls"], "0");
        let sessions: Vec<_> = [TradingSession::All, TradingSession::Regular, TradingSession::PreMarket, TradingSession::AfterMarket]
            .map(|s| body(TradingVolumeRanking::new(VolumeOrder::Volume, RankMarket::All, Venue::Krx, s, ManagedIssues::Include))["mrkt_open_tp"].as_str().unwrap().to_owned())
            .into();
        assert_eq!(sessions, ["0", "1", "2", "3"]);
    }

    #[test]
    fn volume_surge_baseline_is_previous_day_or_minutes() {
        assert_eq!(
            body(VolumeSurgeRanking::new(RankMarket::All, Venue::Krx, SurgeBaseline::PreviousDay, SurgeOrder::Rate, ManagedIssues::Include)),
            json!({"mrkt_tp": "000", "sort_tp": "2", "tm_tp": "2", "trde_qty_tp": "5", "stk_cnd": "0", "pric_tp": "0", "stex_tp": "1"})
        );
        assert_eq!(
            body(VolumeSurgeRanking::new(RankMarket::Kospi, Venue::Combined, SurgeBaseline::FiveMinutes, SurgeOrder::Volume, ManagedIssues::Exclude)),
            json!({"mrkt_tp": "001", "sort_tp": "1", "tm_tp": "1", "tm": "5", "trde_qty_tp": "5", "stk_cnd": "1", "pric_tp": "0", "stex_tp": "3"})
        );
        let minutes: Vec<_> = [SurgeBaseline::OneMinute, SurgeBaseline::FiveMinutes, SurgeBaseline::TenMinutes]
            .map(|b| body(VolumeSurgeRanking::new(RankMarket::All, Venue::Krx, b, SurgeOrder::DropRate, ManagedIssues::Include))["tm"].as_str().unwrap().to_owned())
            .into();
        assert_eq!(minutes, ["1", "5", "10"]);
        assert_eq!(body(VolumeSurgeRanking::new(RankMarket::All, Venue::Krx, SurgeBaseline::OneMinute, SurgeOrder::DropRate, ManagedIssues::Include))["sort_tp"], "4");
    }

    #[test]
    fn price_change_and_expected_execution_bodies() {
        assert_eq!(
            body(PriceChangeRanking::new(PriceDirection::Rising, RankMarket::All, Venue::Krx, LimitMoves::Include, MinimumTradeValue::Any, ManagedIssues::Exclude)),
            json!({"mrkt_tp": "000", "sort_tp": "1", "trde_qty_cnd": "0000", "stk_cnd": "1", "crd_cnd": "0", "updown_incls": "1", "pric_cnd": "0", "trde_prica_cnd": "0", "stex_tp": "1"})
        );
        let falling = body(PriceChangeRanking::new(PriceDirection::Falling, RankMarket::Kosdaq, Venue::Nxt, LimitMoves::Exclude, MinimumTradeValue::TenBillion, ManagedIssues::Include));
        assert_eq!((falling["sort_tp"].as_str(), falling["updown_incls"].as_str(), falling["trde_prica_cnd"].as_str(), falling["stk_cnd"].as_str()), (Some("3"), Some("0"), Some("1000"), Some("0")));
        let floors: Vec<_> = [MinimumTradeValue::OneHundredMillion, MinimumTradeValue::OneBillion]
            .map(|m| body(PriceChangeRanking::new(PriceDirection::Rising, RankMarket::All, Venue::Krx, LimitMoves::Include, m, ManagedIssues::Include))["trde_prica_cnd"].as_str().unwrap().to_owned())
            .into();
        assert_eq!(floors, ["10", "100"]);
        assert_eq!(
            body(ExpectedExecutionRanking::new(ExpectedOrder::Falling, RankMarket::Kospi, Venue::Combined, ManagedIssues::Exclude)),
            json!({"mrkt_tp": "001", "sort_tp": "4", "trde_qty_cnd": "0", "stk_cnd": "1", "crd_cnd": "0", "pric_cnd": "0", "stex_tp": "3"})
        );
        assert_eq!(body(ExpectedExecutionRanking::new(ExpectedOrder::Rising, RankMarket::All, Venue::Krx, ManagedIssues::Include))["sort_tp"], "1");
    }

    #[test]
    fn investor_net_body_has_no_exchange_and_maps_every_investor_group() {
        assert_eq!(
            body(InvestorNetRanking::new(InvestorGroup::Foreigner, NetSide::Buying, InvestorUnit::Amount, RankMarket::All)),
            json!({"trde_tp": "1", "mrkt_tp": "000", "orgn_tp": "9000", "amt_qty_tp": "1"})
        );
        assert_eq!(body(InvestorNetRanking::new(InvestorGroup::Pension, NetSide::Selling, InvestorUnit::Quantity, RankMarket::Kosdaq)), json!({"trde_tp": "2", "mrkt_tp": "101", "orgn_tp": "6000", "amt_qty_tp": "2"}));
        let groups = [
            InvestorGroup::Foreigner,
            InvestorGroup::ForeignFirm,
            InvestorGroup::FinancialInvestment,
            InvestorGroup::InvestmentTrust,
            InvestorGroup::OtherFinance,
            InvestorGroup::Bank,
            InvestorGroup::Insurance,
            InvestorGroup::Pension,
            InvestorGroup::State,
            InvestorGroup::OtherCorporation,
            InvestorGroup::Institution,
        ];
        let codes: Vec<_> = groups.map(|g| body(InvestorNetRanking::new(g, NetSide::Buying, InvestorUnit::Amount, RankMarket::All))["orgn_tp"].as_str().unwrap().to_owned()).into();
        assert_eq!(codes, ["9000", "9100", "1000", "3000", "5000", "4000", "2000", "6000", "7000", "7100", "9999"]);
    }

    #[test]
    fn featured_stock_bodies_follow_the_spec_and_both_sit_under_stkinfo() {
        assert_eq!((<LimitPriceStocks as MarketRequest>::API_ID.as_str(), ApiId::Ka10017.path()), ("ka10017", "/api/dostk/stkinfo"));
        assert_eq!((<NewHighLowStocks as MarketRequest>::API_ID.as_str(), ApiId::Ka10016.path()), ("ka10016", "/api/dostk/stkinfo"));
        assert_eq!(
            body(LimitPriceStocks::new(LimitPriceSide::Upper, RankMarket::All, Venue::Krx)),
            json!({"mrkt_tp": "000", "updown_tp": "1", "sort_tp": "2", "stk_cnd": "0", "trde_qty_tp": "00000", "crd_cnd": "0", "trde_gold_tp": "0", "stex_tp": "1"})
        );
        assert_eq!(body(LimitPriceStocks::new(LimitPriceSide::Lower, RankMarket::Kosdaq, Venue::Krx))["updown_tp"], "4");
        assert_eq!(
            body(NewHighLowStocks::new(ExtremeSide::High, RankMarket::All, Venue::Krx)),
            json!({"mrkt_tp": "000", "ntl_tp": "1", "high_low_close_tp": "1", "stk_cnd": "0", "trde_qty_tp": "00000", "crd_cnd": "0", "updown_incls": "1", "dt": "250", "stex_tp": "1"})
        );
        assert_eq!(body(NewHighLowStocks::new(ExtremeSide::Low, RankMarket::All, Venue::Krx))["ntl_tp"], "2");
    }

    #[test]
    fn foreign_streak_and_program_bodies() {
        assert_eq!(
            body(ForeignStreakRanking::new(StreakSide::Buying, RankMarket::Kospi, Venue::Krx)),
            json!({"mrkt_tp": "001", "trde_tp": "2", "base_dt_tp": "0", "stex_tp": "1"})
        );
        assert_eq!(body(ForeignStreakRanking::new(StreakSide::Selling, RankMarket::All, Venue::Combined))["trde_tp"], "1");
        assert_eq!(
            body(ProgramNetRanking::new(ProgramSide::NetBuying, ListedMarket::Kosdaq, Venue::Combined)),
            json!({"trde_upper_tp": "2", "amt_qty_tp": "1", "mrkt_tp": "P10102", "stex_tp": "3"})
        );
        let kospi = body(ProgramNetRanking::new(ProgramSide::NetSelling, ListedMarket::Kospi, Venue::Nxt));
        assert_eq!((kospi["trde_upper_tp"].as_str(), kospi["mrkt_tp"].as_str(), kospi["stex_tp"].as_str()), (Some("1"), Some("P00101"), Some("2")));
    }

    #[test]
    fn market_overview_bodies_use_each_trs_own_market_codes() {
        assert_eq!(body(AllIndices::new(ListedMarket::Kospi)), json!({"mrkt_tp": "0", "inds_cd": "001"}));
        assert_eq!(body(AllIndices::new(ListedMarket::Kosdaq)), json!({"mrkt_tp": "1", "inds_cd": "101"}));
        assert_eq!(body(SectorInvestorNet::new(ListedMarket::Kosdaq, today())), json!({"mrkt_tp": "1", "amt_qty_tp": "0", "base_dt": "20261109", "stex_tp": "3"}));
        assert_eq!(body(ProgramTrendByMinute::new(ListedMarket::Kospi, today())), json!({"date": "20261109", "amt_qty_tp": "1", "mrkt_tp": "P001_AL01", "min_tic_tp": "0", "stex_tp": "3"}));
        assert_eq!(body(ProgramTrendByMinute::new(ListedMarket::Kosdaq, today())), json!({"date": "20261109", "amt_qty_tp": "1", "mrkt_tp": "P101_AL02", "min_tic_tp": "0", "stex_tp": "3"}));
        assert_eq!(body(ProgramTrendByDay::new(ListedMarket::Kospi, today())), json!({"date": "20261109", "amt_qty_tp": "1", "mrkt_tp": "P001_AL01", "min_tic_tp": "1", "stex_tp": "3"}));
        assert_eq!(body(ProgramTrendByDay::new(ListedMarket::Kosdaq, today())), json!({"date": "20261109", "amt_qty_tp": "1", "mrkt_tp": "P101_AL02", "min_tic_tp": "1", "stex_tp": "3"}));
        assert_eq!(
            body(InstitutionForeignStreak::new(StreakSide::Selling, ListedMarket::Kosdaq)),
            json!({"dt": "1", "mrkt_tp": "101", "netslmt_tp": "1", "stk_inds_tp": "0", "amt_qty_tp": "0", "stex_tp": "3"})
        );
    }

    #[test]
    fn order_book_credit_and_most_viewed_bodies() {
        assert_eq!(
            body(OrderBookBalanceRanking::new(BalanceOrder::NetBuyBalance, ListedMarket::Kospi, Venue::Krx, ManagedIssues::Exclude)),
            json!({"mrkt_tp": "001", "sort_tp": "1", "trde_qty_tp": "0000", "stk_cnd": "1", "crd_cnd": "0", "stex_tp": "1"})
        );
        let orders: Vec<_> = [BalanceOrder::NetBuyBalance, BalanceOrder::NetSellBalance, BalanceOrder::BuyRatio, BalanceOrder::SellRatio]
            .map(|o| body(OrderBookBalanceRanking::new(o, ListedMarket::Kosdaq, Venue::Krx, ManagedIssues::Include))["sort_tp"].as_str().unwrap().to_owned())
            .into();
        assert_eq!(orders, ["1", "2", "3", "4"]);
        assert_eq!(body(OrderBookBalanceRanking::new(BalanceOrder::BuyRatio, ListedMarket::Kosdaq, Venue::Nxt, ManagedIssues::Include))["mrkt_tp"], "101");
        assert_eq!(
            body(CreditRatioRanking::new(RankMarket::All, Venue::Combined, ManagedIssues::Exclude)),
            json!({"mrkt_tp": "000", "trde_qty_tp": "0", "stk_cnd": "1", "updown_incls": "1", "crd_cnd": "0", "stex_tp": "3"})
        );
        let windows: Vec<_> = [ViewWindow::ThirtySeconds, ViewWindow::OneMinute, ViewWindow::TenMinutes, ViewWindow::OneHour, ViewWindow::Today]
            .map(|w| body(MostViewedRanking::new(w))["qry_tp"].as_str().unwrap().to_owned())
            .into();
        assert_eq!(windows, ["5", "1", "2", "3", "4"]);
        assert_eq!(body(MostViewedRanking::new(ViewWindow::Today)), json!({"qry_tp": "4"}));
    }

    #[test]
    fn history_warehouse_tr_requests_serialize_exact_bodies_and_routes() {
        let c = StockCode::parse("005930").unwrap();
        let d = today();

        assert_eq!((<StockInvestorChart as MarketRequest>::API_ID.as_str(), ApiId::Ka10060.path()), ("ka10060", "/api/dostk/chart"));
        assert_eq!(
            body(StockInvestorChart::new(c, Venue::Combined, d, InvestorTradeSide::Buy, InvestorUnit::Amount)),
            json!({"dt": "20261109", "stk_cd": "005930_AL", "amt_qty_tp": "1", "trde_tp": "1", "unit_tp": "1"})
        );
        assert_eq!(
            body(StockInvestorChart::new(c, Venue::Krx, d, InvestorTradeSide::Sell, InvestorUnit::Quantity)),
            json!({"dt": "20261109", "stk_cd": "005930", "amt_qty_tp": "2", "trde_tp": "2", "unit_tp": "1"})
        );
        assert_eq!(
            body(StockInvestorChart::new(c, Venue::Nxt, d, InvestorTradeSide::Buy, InvestorUnit::Quantity))["stk_cd"],
            "005930_NX"
        );

        assert_eq!((<AfterCloseInvestorTrade as MarketRequest>::API_ID.as_str(), ApiId::Ka10066.path()), ("ka10066", "/api/dostk/mrkcond"));
        assert_eq!(
            body(AfterCloseInvestorTrade::new(ListedMarket::Kospi, Venue::Krx, InvestorTradeSide::Buy, InvestorUnit::Amount)),
            json!({"mrkt_tp": "001", "amt_qty_tp": "1", "trde_tp": "1", "stex_tp": "1"})
        );
        assert_eq!(
            body(AfterCloseInvestorTrade::new(ListedMarket::Kosdaq, Venue::Nxt, InvestorTradeSide::Sell, InvestorUnit::Quantity)),
            json!({"mrkt_tp": "101", "amt_qty_tp": "2", "trde_tp": "2", "stex_tp": "2"})
        );
        assert_eq!(
            body(AfterCloseInvestorTrade::new(ListedMarket::Kospi, Venue::Combined, InvestorTradeSide::Sell, InvestorUnit::Amount))["stex_tp"],
            "3"
        );

        assert_eq!((<DailyStockPrice as MarketRequest>::API_ID.as_str(), ApiId::Ka10086.path()), ("ka10086", "/api/dostk/mrkcond"));
        assert_eq!(
            body(DailyStockPrice::new(c, d)),
            json!({"stk_cd": "005930", "qry_dt": "20261109", "indc_tp": "0"})
        );

        assert_eq!((<StockProgramStatus as MarketRequest>::API_ID.as_str(), ApiId::Ka90004.path()), ("ka90004", "/api/dostk/stkinfo"));
        assert_eq!(
            body(StockProgramStatus::new(d, ListedMarket::Kospi, Venue::Krx)),
            json!({"dt": "20261109", "mrkt_tp": "P00101", "stex_tp": "1"})
        );
        assert_eq!(
            body(StockProgramStatus::new(d, ListedMarket::Kosdaq, Venue::Combined)),
            json!({"dt": "20261109", "mrkt_tp": "P10102", "stex_tp": "3"})
        );
        assert_eq!(
            body(StockProgramStatus::new(d, ListedMarket::Kosdaq, Venue::Nxt))["stex_tp"],
            "2"
        );
    }
}
