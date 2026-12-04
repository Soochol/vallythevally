use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum InvestorUnit {
    Amount,
    Shares,
}

impl InvestorUnit {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "amount" => Some(Self::Amount),
            "shares" => Some(Self::Shares),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Amount => "amount",
            Self::Shares => "shares",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorDay {
    pub day: api::KstDate,
    #[ts(type = "number")]
    pub close_won: u64,
    pub change_rate_bp: i32,
    #[ts(type = "number")]
    pub volume: u64,
    #[ts(type = "number")]
    pub turnover_million_won: u64,
    #[ts(type = "number")]
    pub individual: i64,
    #[ts(type = "number")]
    pub foreign: i64,
    #[ts(type = "number")]
    pub institution: i64,
    #[ts(type = "number")]
    pub financial_investment: i64,
    #[ts(type = "number")]
    pub insurance: i64,
    #[ts(type = "number")]
    pub investment_trust: i64,
    #[ts(type = "number")]
    pub other_financial: i64,
    #[ts(type = "number")]
    pub bank: i64,
    #[ts(type = "number")]
    pub pension_fund: i64,
    #[ts(type = "number")]
    pub private_fund: i64,
    #[ts(type = "number")]
    pub government: i64,
    #[ts(type = "number")]
    pub other_corporation: i64,
    #[ts(type = "number")]
    pub domestic_foreign: i64,
}

impl InvestorDay {
    pub fn into_net_shares(self) -> api::InvestorNetSharesDay {
        api::InvestorNetSharesDay {
            day: self.day,
            individual: self.individual,
            foreign: self.foreign,
            institution: self.institution,
            financial_investment: self.financial_investment,
            insurance: self.insurance,
            investment_trust: self.investment_trust,
            other_financial: self.other_financial,
            bank: self.bank,
            pension_fund: self.pension_fund,
            private_fund: self.private_fund,
            government: self.government,
            other_corporation: self.other_corporation,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorDayHistory {
    #[serde(flatten)]
    pub history: api::DayHistory<InvestorDay>,
    pub unit: InvestorUnit,
}

pub fn into_net_shares_history(history: api::DayHistory<InvestorDay>) -> api::DayHistory<api::InvestorNetSharesDay> {
    api::DayHistory {
        symbol: history.symbol,
        from: history.from,
        to: history.to,
        coverage: history.coverage,
        days: history.days.into_iter().map(InvestorDay::into_net_shares).collect(),
        source: history.source,
        skipped_days: history.skipped_days,
        undated_rows: history.undated_rows,
        estimated_days: history.estimated_days,
    }
}
