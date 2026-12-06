use domain::{KstDate, Ohlcv, Price, StockCode, Venue, Volume};
use serde::{Deserialize, Serialize};
use server::history::{BasisPoints, CreditDay, DailyBar, ForeignHoldingDay, InvestorDay, InvestorFlows, InvestorSide, InvestorUnit, MinuteBar, MinuteOfDay, ProgramDay};
use server::kiwoom::api::ListedMarket;

pub const FETCH_PATH: &str = "/internal/history/fetch";
pub const ERROR_KIND_HEADER: &str = "x-history-error-kind";
pub const ERROR_KIND_DAILY_LIMIT: &str = "daily_limit";
pub const ERROR_KIND_LANE_LOST: &str = "lane_lost";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryCursor {
    pub cont: String,
    pub lane: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WireMarket {
    Kospi,
    Kosdaq,
}

impl From<ListedMarket> for WireMarket {
    fn from(market: ListedMarket) -> Self {
        match market {
            ListedMarket::Kospi => WireMarket::Kospi,
            ListedMarket::Kosdaq => WireMarket::Kosdaq,
        }
    }
}

impl From<WireMarket> for ListedMarket {
    fn from(market: WireMarket) -> Self {
        match market {
            WireMarket::Kospi => ListedMarket::Kospi,
            WireMarket::Kosdaq => ListedMarket::Kosdaq,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WireVenue {
    Krx,
    Nxt,
    Combined,
}

impl From<Venue> for WireVenue {
    fn from(venue: Venue) -> Self {
        match venue {
            Venue::Krx => WireVenue::Krx,
            Venue::Nxt => WireVenue::Nxt,
            Venue::Combined => WireVenue::Combined,
        }
    }
}

impl From<WireVenue> for Venue {
    fn from(venue: WireVenue) -> Self {
        match venue {
            WireVenue::Krx => Venue::Krx,
            WireVenue::Nxt => Venue::Nxt,
            WireVenue::Combined => Venue::Combined,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WireInvestorSide {
    Buy,
    Sell,
}

impl From<InvestorSide> for WireInvestorSide {
    fn from(side: InvestorSide) -> Self {
        match side {
            InvestorSide::Buy => WireInvestorSide::Buy,
            InvestorSide::Sell => WireInvestorSide::Sell,
        }
    }
}

impl From<WireInvestorSide> for InvestorSide {
    fn from(side: WireInvestorSide) -> Self {
        match side {
            WireInvestorSide::Buy => InvestorSide::Buy,
            WireInvestorSide::Sell => InvestorSide::Sell,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WireInvestorUnit {
    Amount,
    Quantity,
}

impl From<InvestorUnit> for WireInvestorUnit {
    fn from(unit: InvestorUnit) -> Self {
        match unit {
            InvestorUnit::Amount => WireInvestorUnit::Amount,
            InvestorUnit::Quantity => WireInvestorUnit::Quantity,
        }
    }
}

impl From<WireInvestorUnit> for InvestorUnit {
    fn from(unit: WireInvestorUnit) -> Self {
        match unit {
            WireInvestorUnit::Amount => InvestorUnit::Amount,
            WireInvestorUnit::Quantity => InvestorUnit::Quantity,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryFetchRequest {
    pub kind: HistoryRequestKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<HistoryCursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HistoryRequestKind {
    Daily { code: String, venue: WireVenue, base: String },
    Minute { code: String, venue: WireVenue, base: String },
    IndexDaily { code: String, base: String },
    IndexMinute { code: String, base: String },
    InvestorHistory { code: String, venue: WireVenue, dt: String, side: WireInvestorSide, unit: WireInvestorUnit },
    InvestorAfterClose { market: WireMarket, venue: WireVenue, day: String, side: WireInvestorSide, unit: WireInvestorUnit },
    ProgramDaily { market: WireMarket, venue: WireVenue, dt: String },
    ForeignHolding { code: String },
    CreditBalance { code: String, qry_dt: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireDroppedRow {
    pub key: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireDailyBar {
    pub day: String,
    pub open_centi: u64,
    pub high_centi: u64,
    pub low_centi: u64,
    pub close_centi: u64,
    pub volume: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub traded_won: Option<u64>,
}

impl From<&DailyBar> for WireDailyBar {
    fn from(bar: &DailyBar) -> Self {
        WireDailyBar {
            day: bar.day.yyyymmdd(),
            open_centi: bar.ohlcv.open().centi(),
            high_centi: bar.ohlcv.high().centi(),
            low_centi: bar.ohlcv.low().centi(),
            close_centi: bar.ohlcv.close().centi(),
            volume: bar.ohlcv.volume().0,
            traded_won: bar.traded_won,
        }
    }
}

impl TryFrom<WireDailyBar> for DailyBar {
    type Error = String;

    fn try_from(row: WireDailyBar) -> Result<Self, Self::Error> {
        let day = KstDate::parse_yyyymmdd(&row.day).ok_or_else(|| format!("잘못된 일봉 날짜입니다: {:?}", row.day))?;
        let open = Price::from_centi(row.open_centi).ok_or_else(|| "일봉 시가가 0입니다".to_owned())?;
        let high = Price::from_centi(row.high_centi).ok_or_else(|| "일봉 고가가 0입니다".to_owned())?;
        let low = Price::from_centi(row.low_centi).ok_or_else(|| "일봉 저가가 0입니다".to_owned())?;
        let close = Price::from_centi(row.close_centi).ok_or_else(|| "일봉 종가가 0입니다".to_owned())?;
        let ohlcv = Ohlcv::try_new(open, high, low, close, Volume(row.volume)).map_err(|error| error.to_string())?;
        Ok(DailyBar { day, ohlcv, traded_won: row.traded_won })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireMinuteBar {
    pub day: String,
    pub minute: u16,
    pub open_centi: u64,
    pub high_centi: u64,
    pub low_centi: u64,
    pub close_centi: u64,
    pub volume: u64,
    pub traded_won: u64,
}

impl From<(KstDate, &MinuteBar)> for WireMinuteBar {
    fn from((day, bar): (KstDate, &MinuteBar)) -> Self {
        let ohlcv = bar.ohlcv();
        WireMinuteBar {
            day: day.yyyymmdd(),
            minute: bar.minute().get(),
            open_centi: ohlcv.open().centi(),
            high_centi: ohlcv.high().centi(),
            low_centi: ohlcv.low().centi(),
            close_centi: ohlcv.close().centi(),
            volume: ohlcv.volume().0,
            traded_won: bar.traded_won(),
        }
    }
}

impl TryFrom<WireMinuteBar> for (KstDate, MinuteBar) {
    type Error = String;

    fn try_from(row: WireMinuteBar) -> Result<Self, Self::Error> {
        let day = KstDate::parse_yyyymmdd(&row.day).ok_or_else(|| format!("잘못된 분봉 날짜입니다: {:?}", row.day))?;
        let minute = MinuteOfDay::new(row.minute).map_err(|error| error.to_string())?;
        let open = Price::from_centi(row.open_centi).ok_or_else(|| "분봉 시가가 0입니다".to_owned())?;
        let high = Price::from_centi(row.high_centi).ok_or_else(|| "분봉 고가가 0입니다".to_owned())?;
        let low = Price::from_centi(row.low_centi).ok_or_else(|| "분봉 저가가 0입니다".to_owned())?;
        let close = Price::from_centi(row.close_centi).ok_or_else(|| "분봉 종가가 0입니다".to_owned())?;
        let ohlcv = Ohlcv::try_new(open, high, low, close, Volume(row.volume)).map_err(|error| error.to_string())?;
        Ok((day, MinuteBar::new(minute, ohlcv, row.traded_won)))
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireInvestorFlows {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub individual: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub foreign: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub institution: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fin_invest: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub insurance: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trust: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etc_fin: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bank: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pension: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_fund: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nation: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etc_corp: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domestic_foreign: Option<u64>,
}

impl From<InvestorFlows> for WireInvestorFlows {
    fn from(flows: InvestorFlows) -> Self {
        WireInvestorFlows {
            individual: flows.individual,
            foreign: flows.foreign,
            institution: flows.institution,
            fin_invest: flows.fin_invest,
            insurance: flows.insurance,
            trust: flows.trust,
            etc_fin: flows.etc_fin,
            bank: flows.bank,
            pension: flows.pension,
            private_fund: flows.private_fund,
            nation: flows.nation,
            etc_corp: flows.etc_corp,
            domestic_foreign: flows.domestic_foreign,
        }
    }
}

impl From<WireInvestorFlows> for InvestorFlows {
    fn from(flows: WireInvestorFlows) -> Self {
        InvestorFlows {
            individual: flows.individual,
            foreign: flows.foreign,
            institution: flows.institution,
            fin_invest: flows.fin_invest,
            insurance: flows.insurance,
            trust: flows.trust,
            etc_fin: flows.etc_fin,
            bank: flows.bank,
            pension: flows.pension,
            private_fund: flows.private_fund,
            nation: flows.nation,
            etc_corp: flows.etc_corp,
            domestic_foreign: flows.domestic_foreign,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireInvestorDay {
    pub day: String,
    pub side: WireInvestorSide,
    pub unit: WireInvestorUnit,
    pub flows: WireInvestorFlows,
}

impl From<&InvestorDay> for WireInvestorDay {
    fn from(row: &InvestorDay) -> Self {
        WireInvestorDay {
            day: row.day.yyyymmdd(),
            side: row.side.into(),
            unit: row.unit.into(),
            flows: row.flows.into(),
        }
    }
}

impl TryFrom<WireInvestorDay> for InvestorDay {
    type Error = String;

    fn try_from(row: WireInvestorDay) -> Result<Self, Self::Error> {
        let day = KstDate::parse_yyyymmdd(&row.day).ok_or_else(|| format!("잘못된 투자자 날짜입니다: {:?}", row.day))?;
        Ok(InvestorDay {
            day,
            side: row.side.into(),
            unit: row.unit.into(),
            flows: row.flows.into(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireStockInvestorDay {
    pub code: String,
    pub row: WireInvestorDay,
}

impl From<(StockCode, &InvestorDay)> for WireStockInvestorDay {
    fn from((code, row): (StockCode, &InvestorDay)) -> Self {
        WireStockInvestorDay {
            code: code.as_str().to_owned(),
            row: WireInvestorDay::from(row),
        }
    }
}

impl TryFrom<WireStockInvestorDay> for (StockCode, InvestorDay) {
    type Error = String;

    fn try_from(entry: WireStockInvestorDay) -> Result<Self, Self::Error> {
        let code = StockCode::parse(&entry.code).map_err(|error| format!("잘못된 종목코드입니다: {error}"))?;
        let day = InvestorDay::try_from(entry.row)?;
        Ok((code, day))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireStockProgramDay {
    pub code: String,
    pub day: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buy_qty: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sell_qty: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buy_won: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sell_won: Option<u64>,
}

impl From<(StockCode, &ProgramDay)> for WireStockProgramDay {
    fn from((code, row): (StockCode, &ProgramDay)) -> Self {
        WireStockProgramDay {
            code: code.as_str().to_owned(),
            day: row.day.yyyymmdd(),
            buy_qty: row.buy_qty,
            sell_qty: row.sell_qty,
            buy_won: row.buy_won,
            sell_won: row.sell_won,
        }
    }
}

impl TryFrom<WireStockProgramDay> for (StockCode, ProgramDay) {
    type Error = String;

    fn try_from(entry: WireStockProgramDay) -> Result<Self, Self::Error> {
        let code = StockCode::parse(&entry.code).map_err(|error| format!("잘못된 종목코드입니다: {error}"))?;
        let day = KstDate::parse_yyyymmdd(&entry.day).ok_or_else(|| format!("잘못된 프로그램 날짜입니다: {:?}", entry.day))?;
        Ok((
            code,
            ProgramDay {
                day,
                buy_qty: entry.buy_qty,
                sell_qty: entry.sell_qty,
                buy_won: entry.buy_won,
                sell_won: entry.sell_won,
            },
        ))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireForeignHoldingDay {
    pub day: String,
    pub shares: u64,
    pub weight_bp: u16,
}

impl From<&ForeignHoldingDay> for WireForeignHoldingDay {
    fn from(row: &ForeignHoldingDay) -> Self {
        WireForeignHoldingDay {
            day: row.day.yyyymmdd(),
            shares: row.shares,
            weight_bp: row.weight.get(),
        }
    }
}

impl TryFrom<WireForeignHoldingDay> for ForeignHoldingDay {
    type Error = String;

    fn try_from(row: WireForeignHoldingDay) -> Result<Self, Self::Error> {
        let day = KstDate::parse_yyyymmdd(&row.day).ok_or_else(|| format!("잘못된 외국인보유 날짜입니다: {:?}", row.day))?;
        let weight = BasisPoints::new(row.weight_bp).map_err(|error| error.to_string())?;
        Ok(ForeignHoldingDay { day, shares: row.shares, weight })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireCreditDay {
    pub day: String,
    pub balance_bp: u16,
}

impl From<&CreditDay> for WireCreditDay {
    fn from(row: &CreditDay) -> Self {
        WireCreditDay {
            day: row.day.yyyymmdd(),
            balance_bp: row.balance_rate.get(),
        }
    }
}

impl TryFrom<WireCreditDay> for CreditDay {
    type Error = String;

    fn try_from(row: WireCreditDay) -> Result<Self, Self::Error> {
        let day = KstDate::parse_yyyymmdd(&row.day).ok_or_else(|| format!("잘못된 신용잔고 날짜입니다: {:?}", row.day))?;
        let balance_rate = BasisPoints::new(row.balance_bp).map_err(|error| error.to_string())?;
        Ok(CreditDay { day, balance_rate })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HistoryPayload {
    Daily { rows: Vec<WireDailyBar>, empty_response: bool },
    Minute { rows: Vec<WireMinuteBar>, empty_response: bool },
    InvestorHistory { rows: Vec<WireInvestorDay>, empty_response: bool },
    InvestorAfterClose { rows: Vec<WireStockInvestorDay>, empty_response: bool },
    ProgramDaily { rows: Vec<WireStockProgramDay>, empty_response: bool },
    ForeignHolding { rows: Vec<WireForeignHoldingDay>, empty_response: bool },
    CreditBalance { rows: Vec<WireCreditDay>, empty_response: bool },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryFetchResponse {
    pub payload: HistoryPayload,
    pub dropped: Vec<WireDroppedRow>,
    pub raw_row_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<HistoryCursor>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_ohlcv() -> Ohlcv {
        Ohlcv::try_new(
            Price::from_centi(100_000).unwrap(),
            Price::from_centi(120_000).unwrap(),
            Price::from_centi(90_000).unwrap(),
            Price::from_centi(110_000).unwrap(),
            Volume(500),
        )
        .unwrap()
    }

    #[test]
    fn round_trips_domain_types_without_loss() {
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("005930").unwrap();

        let daily = DailyBar { day, ohlcv: sample_ohlcv(), traded_won: Some(5_000_000) };
        let wire_daily = WireDailyBar::from(&daily);
        assert_eq!(DailyBar::try_from(wire_daily).unwrap(), daily);

        let minute = MinuteBar::new(MinuteOfDay::new(541).unwrap(), sample_ohlcv(), 550_000);
        let wire_minute = WireMinuteBar::from((day, &minute));
        assert_eq!(<(KstDate, MinuteBar)>::try_from(wire_minute).unwrap(), (day, minute));

        let flows = InvestorFlows {
            individual: Some(10),
            foreign: Some(20),
            institution: Some(30),
            fin_invest: Some(1),
            insurance: None,
            trust: Some(2),
            etc_fin: Some(0),
            bank: Some(3),
            pension: Some(4),
            private_fund: Some(5),
            nation: None,
            etc_corp: Some(6),
            domestic_foreign: Some(7),
        };
        let inv = InvestorDay { day, side: InvestorSide::Buy, unit: InvestorUnit::Amount, flows };
        let wire_inv = WireInvestorDay::from(&inv);
        assert_eq!(InvestorDay::try_from(wire_inv).unwrap(), inv);

        let wire_stock_inv = WireStockInvestorDay::from((code, &inv));
        assert_eq!(<(StockCode, InvestorDay)>::try_from(wire_stock_inv).unwrap(), (code, inv));

        let prog = ProgramDay { day, buy_qty: Some(1000), sell_qty: None, buy_won: Some(2_000_000), sell_won: Some(1_000_000) };
        let wire_prog = WireStockProgramDay::from((code, &prog));
        assert_eq!(<(StockCode, ProgramDay)>::try_from(wire_prog).unwrap(), (code, prog));

        let foreign = ForeignHoldingDay { day, shares: 9_000, weight: BasisPoints::new(4_512).unwrap() };
        let wire_foreign = WireForeignHoldingDay::from(&foreign);
        assert_eq!(ForeignHoldingDay::try_from(wire_foreign).unwrap(), foreign);

        let credit = CreditDay { day, balance_rate: BasisPoints::new(325).unwrap() };
        let wire_credit = WireCreditDay::from(&credit);
        assert_eq!(CreditDay::try_from(wire_credit).unwrap(), credit);
    }

    #[test]
    fn rejects_invalid_wire_rows() {
        let bad_minute = WireMinuteBar {
            day: "20261106".to_owned(),
            minute: 1440,
            open_centi: 100,
            high_centi: 100,
            low_centi: 100,
            close_centi: 100,
            volume: 1,
            traded_won: 1,
        };
        assert!(<(KstDate, MinuteBar)>::try_from(bad_minute).is_err());

        let bad_bp = WireCreditDay { day: "20261106".to_owned(), balance_bp: 10_001 };
        assert!(CreditDay::try_from(bad_bp).is_err());

        let zero_price = WireDailyBar {
            day: "20261106".to_owned(),
            open_centi: 0,
            high_centi: 100,
            low_centi: 100,
            close_centi: 100,
            volume: 1,
            traded_won: None,
        };
        assert!(DailyBar::try_from(zero_price).is_err());
    }

    #[test]
    fn serializes_requests_and_responses_with_tagged_enums() {
        let req = HistoryFetchRequest {
            kind: HistoryRequestKind::CreditBalance { code: "005930".to_owned(), qry_dt: "20261106".to_owned() },
            cursor: Some(HistoryCursor { cont: "k1".to_owned(), lane: "collect-01".to_owned() }),
        };
        let encoded = serde_json::to_string(&req).unwrap();
        let decoded: HistoryFetchRequest = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, req);

        let resp = HistoryFetchResponse {
            payload: HistoryPayload::CreditBalance { rows: vec![WireCreditDay { day: "20261106".to_owned(), balance_bp: 100 }], empty_response: false },
            dropped: vec![WireDroppedRow { key: "bad".to_owned(), reason: "date".to_owned() }],
            raw_row_count: 2,
            next: None,
        };
        let encoded_resp = serde_json::to_string(&resp).unwrap();
        let decoded_resp: HistoryFetchResponse = serde_json::from_str(&encoded_resp).unwrap();
        assert_eq!(decoded_resp, resp);
    }
}
