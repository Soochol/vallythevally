use domain::{KstDate, Ohlcv, Price, StockCode, Venue, Volume};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use server::history::{
    BasisPoints, CreditDay, DailyBar, ForeignHoldingDay, InvestorDay, InvestorFlows, InvestorSide, InvestorUnit, MinuteBar, MinuteOfDay, ProgramDay,
};
use broker_io::kiwoom::api::ListedMarket;

pub const FETCH_PATH: &str = "/internal/history/fetch";
pub const ERROR_KIND_HEADER: &str = "x-history-error-kind";
pub const ERROR_KIND_DAILY_LIMIT: &str = "daily_limit";
pub const ERROR_KIND_LANE_LOST: &str = "lane_lost";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryCursor {
    pub cont: String,
    pub lane: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireDroppedRow {
    pub key: String,
    pub reason: String,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "ListedMarket", rename_all = "snake_case")]
enum MarketDef {
    Kospi,
    Kosdaq,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "Venue", rename_all = "snake_case")]
enum VenueDef {
    Krx,
    Nxt,
    Combined,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "InvestorSide", rename_all = "snake_case")]
enum InvestorSideDef {
    Buy,
    Sell,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "InvestorUnit", rename_all = "snake_case")]
enum InvestorUnitDef {
    Amount,
    Quantity,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "InvestorFlows")]
struct InvestorFlowsDef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    individual: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    foreign: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    institution: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fin_invest: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    insurance: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    trust: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    etc_fin: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bank: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pension: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    private_fund: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    nation: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    etc_corp: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    domestic_foreign: Option<u64>,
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
    Daily { code: String, #[serde(with = "VenueDef")] venue: Venue, base: String },
    Minute { code: String, #[serde(with = "VenueDef")] venue: Venue, base: String },
    IndexDaily { code: String, base: String },
    IndexMinute { code: String, base: String },
    InvestorHistory {
        code: String,
        #[serde(with = "VenueDef")] venue: Venue,
        dt: String,
        #[serde(with = "InvestorSideDef")] side: InvestorSide,
        #[serde(with = "InvestorUnitDef")] unit: InvestorUnit,
    },
    InvestorAfterClose {
        #[serde(with = "MarketDef")] market: ListedMarket,
        #[serde(with = "VenueDef")] venue: Venue,
        day: String,
        #[serde(with = "InvestorSideDef")] side: InvestorSide,
        #[serde(with = "InvestorUnitDef")] unit: InvestorUnit,
    },
    ProgramDaily {
        #[serde(with = "MarketDef")] market: ListedMarket,
        #[serde(with = "VenueDef")] venue: Venue,
        dt: String,
    },
    ForeignHolding { code: String },
    CreditBalance { code: String, qry_dt: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HistoryPayload {
    Daily { #[serde(with = "daily_codec")] rows: Vec<DailyBar>, empty_response: bool },
    Minute { #[serde(with = "minute_codec")] rows: Vec<(KstDate, MinuteBar)>, empty_response: bool },
    InvestorHistory { #[serde(with = "investor_codec")] rows: Vec<InvestorDay>, empty_response: bool },
    InvestorAfterClose { #[serde(with = "stock_investor_codec")] rows: Vec<(StockCode, InvestorDay)>, empty_response: bool },
    ProgramDaily { #[serde(with = "stock_program_codec")] rows: Vec<(StockCode, ProgramDay)>, empty_response: bool },
    ForeignHolding { #[serde(with = "foreign_codec")] rows: Vec<ForeignHoldingDay>, empty_response: bool },
    CreditBalance { #[serde(with = "credit_codec")] rows: Vec<CreditDay>, empty_response: bool },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryFetchResponse {
    pub payload: HistoryPayload,
    pub dropped: Vec<WireDroppedRow>,
    pub raw_row_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<HistoryCursor>,
}

fn parse_ohlcv(open: u64, high: u64, low: u64, close: u64, vol: u64) -> Result<Ohlcv, String> {
    let o = Price::from_centi(open).ok_or_else(|| "시가가 0입니다".to_owned())?;
    let h = Price::from_centi(high).ok_or_else(|| "고가가 0입니다".to_owned())?;
    let l = Price::from_centi(low).ok_or_else(|| "저가가 0입니다".to_owned())?;
    let c = Price::from_centi(close).ok_or_else(|| "종가가 0입니다".to_owned())?;
    Ohlcv::try_new(o, h, l, c, Volume(vol)).map_err(|error| error.to_string())
}

fn parse_day(raw: &str) -> Result<KstDate, String> {
    KstDate::parse_yyyymmdd(raw).ok_or_else(|| format!("잘못된 날짜입니다: {raw:?}"))
}

fn parse_code(raw: &str) -> Result<StockCode, String> {
    StockCode::parse(raw).map_err(|e| format!("잘못된 종목코드입니다: {e}"))
}

fn ser_vec<T, W: Serialize, S: Serializer>(rows: &[T], f: fn(&T) -> W, s: S) -> Result<S::Ok, S::Error> {
    s.collect_seq(rows.iter().map(f))
}

fn de_vec<'de, T, W: Deserialize<'de>, D: Deserializer<'de>>(d: D, f: fn(W) -> Result<T, String>) -> Result<Vec<T>, D::Error> {
    Vec::<W>::deserialize(d)?.into_iter().map(|w| f(w).map_err(serde::de::Error::custom)).collect()
}

type RawDaily = (String, u64, u64, u64, u64, u64, Option<u64>);
type RawMinute = (String, u16, u64, u64, u64, u64, u64, u64);
type RawProgram = (String, String, Option<u64>, Option<u64>, Option<u64>, Option<u64>);
type RawForeign = (String, u64, u16);
type RawCredit = (String, u16);

#[derive(Serialize, Deserialize)]
struct RawInvestor {
    day: String,
    #[serde(with = "InvestorSideDef")]
    side: InvestorSide,
    #[serde(with = "InvestorUnitDef")]
    unit: InvestorUnit,
    #[serde(with = "InvestorFlowsDef")]
    flows: InvestorFlows,
}

impl RawInvestor {
    fn from_row(r: &InvestorDay) -> Self {
        Self { day: r.day.yyyymmdd(), side: r.side, unit: r.unit, flows: r.flows }
    }
    fn into_row(self) -> Result<InvestorDay, String> {
        Ok(InvestorDay { day: parse_day(&self.day)?, side: self.side, unit: self.unit, flows: self.flows })
    }
}

mod daily_codec {
    use super::*;
    pub fn serialize<S: Serializer>(rows: &[DailyBar], s: S) -> Result<S::Ok, S::Error> {
        ser_vec(rows, |b| (b.day.yyyymmdd(), b.ohlcv.open().centi(), b.ohlcv.high().centi(), b.ohlcv.low().centi(), b.ohlcv.close().centi(), b.ohlcv.volume().0, b.traded_won), s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<DailyBar>, D::Error> {
        de_vec(d, |(day, o, h, l, c, v, traded_won): RawDaily| Ok(DailyBar { day: parse_day(&day)?, ohlcv: parse_ohlcv(o, h, l, c, v)?, traded_won }))
    }
}

mod minute_codec {
    use super::*;
    pub fn serialize<S: Serializer>(rows: &[(KstDate, MinuteBar)], s: S) -> Result<S::Ok, S::Error> {
        ser_vec(rows, |(day, b)| { let o = b.ohlcv(); (day.yyyymmdd(), b.minute().get(), o.open().centi(), o.high().centi(), o.low().centi(), o.close().centi(), o.volume().0, b.traded_won()) }, s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<(KstDate, MinuteBar)>, D::Error> {
        de_vec(d, |(day, m, o, h, l, c, v, tw): RawMinute| Ok((parse_day(&day)?, MinuteBar::new(MinuteOfDay::new(m).map_err(|e| e.to_string())?, parse_ohlcv(o, h, l, c, v)?, tw))))
    }
}

mod investor_codec {
    use super::*;
    pub fn serialize<S: Serializer>(rows: &[InvestorDay], s: S) -> Result<S::Ok, S::Error> { ser_vec(rows, RawInvestor::from_row, s) }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<InvestorDay>, D::Error> { de_vec(d, RawInvestor::into_row) }
}

mod stock_investor_codec {
    use super::*;
    pub fn serialize<S: Serializer>(rows: &[(StockCode, InvestorDay)], s: S) -> Result<S::Ok, S::Error> {
        ser_vec(rows, |(c, r)| (c.as_str().to_owned(), RawInvestor::from_row(r)), s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<(StockCode, InvestorDay)>, D::Error> {
        de_vec(d, |(c, r): (String, RawInvestor)| Ok((parse_code(&c)?, r.into_row()?)))
    }
}

mod stock_program_codec {
    use super::*;
    pub fn serialize<S: Serializer>(rows: &[(StockCode, ProgramDay)], s: S) -> Result<S::Ok, S::Error> {
        ser_vec(rows, |(c, r)| (c.as_str().to_owned(), r.day.yyyymmdd(), r.buy_qty, r.sell_qty, r.buy_won, r.sell_won), s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<(StockCode, ProgramDay)>, D::Error> {
        de_vec(d, |(c, day, buy_qty, sell_qty, buy_won, sell_won): RawProgram| {
            Ok((parse_code(&c)?, ProgramDay { day: parse_day(&day)?, buy_qty, sell_qty, buy_won, sell_won }))
        })
    }
}

mod foreign_codec {
    use super::*;
    pub fn serialize<S: Serializer>(rows: &[ForeignHoldingDay], s: S) -> Result<S::Ok, S::Error> {
        ser_vec(rows, |r| (r.day.yyyymmdd(), r.shares, r.weight.get()), s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<ForeignHoldingDay>, D::Error> {
        de_vec(d, |(day, shares, bp): RawForeign| Ok(ForeignHoldingDay { day: parse_day(&day)?, shares, weight: BasisPoints::new(bp).map_err(|e| e.to_string())? }))
    }
}

mod credit_codec {
    use super::*;
    pub fn serialize<S: Serializer>(rows: &[CreditDay], s: S) -> Result<S::Ok, S::Error> {
        ser_vec(rows, |r| (r.day.yyyymmdd(), r.balance_rate.get()), s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<CreditDay>, D::Error> {
        de_vec(d, |(day, bp): RawCredit| Ok(CreditDay { day: parse_day(&day)?, balance_rate: BasisPoints::new(bp).map_err(|e| e.to_string())? }))
    }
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
    fn round_trips_all_payload_variants_losslessly() {
        let day = KstDate::new(2026, 11, 6).unwrap();
        let code = StockCode::parse("005930").unwrap();
        let inv = InvestorDay {
            day,
            side: InvestorSide::Buy,
            unit: InvestorUnit::Amount,
            flows: InvestorFlows { individual: Some(10), foreign: Some(20), institution: Some(30), ..InvestorFlows::default() },
        };
        let payloads = vec![
            HistoryPayload::Daily { rows: vec![DailyBar { day, ohlcv: sample_ohlcv(), traded_won: Some(5_000_000) }], empty_response: false },
            HistoryPayload::Minute { rows: vec![(day, MinuteBar::new(MinuteOfDay::new(541).unwrap(), sample_ohlcv(), 550_000))], empty_response: false },
            HistoryPayload::InvestorHistory { rows: vec![inv], empty_response: false },
            HistoryPayload::InvestorAfterClose { rows: vec![(code, inv)], empty_response: false },
            HistoryPayload::ProgramDaily { rows: vec![(code, ProgramDay { day, buy_qty: Some(1000), sell_qty: None, buy_won: Some(2_000_000), sell_won: Some(1_000_000) })], empty_response: false },
            HistoryPayload::ForeignHolding { rows: vec![ForeignHoldingDay { day, shares: 9_000, weight: BasisPoints::new(4_512).unwrap() }], empty_response: false },
            HistoryPayload::CreditBalance { rows: vec![CreditDay { day, balance_rate: BasisPoints::new(325).unwrap() }], empty_response: false },
        ];
        for payload in payloads {
            let resp = HistoryFetchResponse {
                payload: payload.clone(),
                dropped: vec![WireDroppedRow { key: "bad".to_owned(), reason: "date".to_owned() }],
                raw_row_count: 2,
                next: Some(HistoryCursor { cont: "k1".to_owned(), lane: "collect-01".to_owned() }),
            };
            let decoded: HistoryFetchResponse = serde_json::from_str(&serde_json::to_string(&resp).unwrap()).unwrap();
            assert_eq!(decoded, resp);
        }
    }

    #[test]
    fn rejects_invalid_wire_rows_on_deserialization() {
        let bad_minute = r#"{"type":"minute","rows":[["20261106",1440,100,100,100,100,1,1]],"empty_response":false}"#;
        assert!(serde_json::from_str::<HistoryPayload>(bad_minute).is_err());

        let bad_bp = r#"{"type":"credit_balance","rows":[["20261106",10001]],"empty_response":false}"#;
        assert!(serde_json::from_str::<HistoryPayload>(bad_bp).is_err());

        let zero_price = r#"{"type":"daily","rows":[["20261106",0,100,100,100,1,null]],"empty_response":false}"#;
        assert!(serde_json::from_str::<HistoryPayload>(zero_price).is_err());
    }

    #[test]
    fn serializes_requests_with_tagged_enums() {
        let req = HistoryFetchRequest {
            kind: HistoryRequestKind::InvestorAfterClose {
                market: ListedMarket::Kospi,
                venue: Venue::Combined,
                day: "20261106".to_owned(),
                side: InvestorSide::Buy,
                unit: InvestorUnit::Amount,
            },
            cursor: Some(HistoryCursor { cont: "k1".to_owned(), lane: "collect-01".to_owned() }),
        };
        let decoded: HistoryFetchRequest = serde_json::from_str(&serde_json::to_string(&req).unwrap()).unwrap();
        assert_eq!(decoded, req);
    }
}
