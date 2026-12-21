use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Unix 초(UTC 기준 정수). 봉의 `t`는 봉 시작 시각이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UnixSeconds(#[ts(type = "number")] pub i64);

impl UnixSeconds {
    pub const fn millis(self) -> i64 {
        self.0 * 1000
    }
}

/// 주식·ETF "005930", 지수 "IDX:001"(코스피) "IDX:101"(코스닥).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SymbolCode(pub String);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum Period {
    #[serde(rename = "1m")]
    M1,
    #[serde(rename = "3m")]
    M3,
    #[serde(rename = "5m")]
    M5,
    #[serde(rename = "10m")]
    M10,
    #[serde(rename = "15m")]
    M15,
    #[serde(rename = "30m")]
    M30,
    #[serde(rename = "60m")]
    M60,
    #[serde(rename = "120m")]
    M120,
    #[serde(rename = "240m")]
    M240,
    #[serde(rename = "D")]
    Day,
    #[serde(rename = "W")]
    Week,
    #[serde(rename = "M")]
    Month,
    #[serde(rename = "Q")]
    Quarter,
    #[serde(rename = "Y")]
    Year,
}

impl From<domain::Period> for Period {
    fn from(p: domain::Period) -> Self {
        match p {
            domain::Period::M1 => Period::M1,
            domain::Period::M3 => Period::M3,
            domain::Period::M5 => Period::M5,
            domain::Period::M10 => Period::M10,
            domain::Period::M15 => Period::M15,
            domain::Period::M30 => Period::M30,
            domain::Period::M60 => Period::M60,
            domain::Period::M120 => Period::M120,
            domain::Period::M240 => Period::M240,
            domain::Period::Day => Period::Day,
            domain::Period::Week => Period::Week,
            domain::Period::Month => Period::Month,
            domain::Period::Quarter => Period::Quarter,
            domain::Period::Year => Period::Year,
        }
    }
}

impl From<Period> for domain::Period {
    fn from(p: Period) -> Self {
        match p {
            Period::M1 => domain::Period::M1,
            Period::M3 => domain::Period::M3,
            Period::M5 => domain::Period::M5,
            Period::M10 => domain::Period::M10,
            Period::M15 => domain::Period::M15,
            Period::M30 => domain::Period::M30,
            Period::M60 => domain::Period::M60,
            Period::M120 => domain::Period::M120,
            Period::M240 => domain::Period::M240,
            Period::Day => domain::Period::Day,
            Period::Week => domain::Period::Week,
            Period::Month => domain::Period::Month,
            Period::Quarter => domain::Period::Quarter,
            Period::Year => domain::Period::Year,
        }
    }
}

/// 거래소(ADR 0007). 주식에만 있고 지수에는 없다(`null`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Venue {
    /// 통합 시세(KRX + NXT). 칸의 기본값.
    #[default]
    Combined,
    Krx,
    Nxt,
}

impl From<domain::Venue> for Venue {
    fn from(v: domain::Venue) -> Self {
        match v {
            domain::Venue::Combined => Venue::Combined,
            domain::Venue::Krx => Venue::Krx,
            domain::Venue::Nxt => Venue::Nxt,
        }
    }
}

impl From<Venue> for domain::Venue {
    fn from(v: Venue) -> Self {
        match v {
            Venue::Combined => domain::Venue::Combined,
            Venue::Krx => domain::Venue::Krx,
            Venue::Nxt => domain::Venue::Nxt,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Broker {
    Kiwoom,
    Kis,
    Toss,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SymbolKind {
    Index,
    Common,
    Preferred,
    Etf,
    Reit,
    Etn,
    Infrastructure,
    MutualFund,
}

impl From<domain::SymbolKind> for SymbolKind {
    fn from(k: domain::SymbolKind) -> Self {
        match k {
            domain::SymbolKind::Index => SymbolKind::Index,
            domain::SymbolKind::Common => SymbolKind::Common,
            domain::SymbolKind::Preferred => SymbolKind::Preferred,
            domain::SymbolKind::Etf => SymbolKind::Etf,
            domain::SymbolKind::Reit => SymbolKind::Reit,
            domain::SymbolKind::Etn => SymbolKind::Etn,
            domain::SymbolKind::Infrastructure => SymbolKind::Infrastructure,
            domain::SymbolKind::MutualFund => SymbolKind::MutualFund,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Market {
    Kospi,
    Kosdaq,
}

impl From<domain::Market> for Market {
    fn from(m: domain::Market) -> Self {
        match m {
            domain::Market::Kospi => Market::Kospi,
            domain::Market::Kosdaq => Market::Kosdaq,
        }
    }
}

/// `GET /api/symbols?q=` → `SymbolInfo[]`, `GET /api/symbols/:code` → `SymbolInfo`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SymbolInfo {
    pub code: SymbolCode,
    pub name: String,
    pub kind: SymbolKind,
    pub market: Market,
    /// NXT를 고를 수 있는가. 지수는 false.
    pub nxt_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub trading_halted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub margin_rate: Option<u8>,
}

impl From<&domain::SymbolInfo> for SymbolInfo {
    fn from(s: &domain::SymbolInfo) -> Self {
        SymbolInfo {
            code: SymbolCode(s.symbol.as_wire()),
            name: s.name.clone(),
            kind: s.kind.into(),
            market: s.market.into(),
            nxt_enabled: s.nxt_enabled,
            trading_halted: None,
            margin_rate: None,
        }
    }
}

/// 저장 순서 번호. 브라우저가 저장할 때마다 늘려 보낸다(`max(지금 ms, 마지막 + 1)`).
/// PUT은 저장된 것보다 클 때만 받고, 아니면 409 `stale_revision`이다. GET은 저장된 값을 돌려준다. 처음은 0.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Revision(#[ts(type = "number")] pub i64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, TS)]
#[ts(export, type = "string")]
pub struct KstDate(pub domain::KstDate);

impl Serialize for KstDate {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(&self.0)
    }
}

impl std::str::FromStr for KstDate {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        domain::KstDate::parse_yyyymmdd(&text.replace('-', ""))
            .filter(|date| date.to_string() == text)
            .map(KstDate)
            .ok_or_else(|| format!("날짜는 YYYY-MM-DD여야 합니다: {text}"))
    }
}

impl<'de> Deserialize<'de> for KstDate {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        String::deserialize(d)?.parse().map_err(serde::de::Error::custom)
    }
}
