use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;

use super::cards::Params;
use super::{MarketOverviewCreditCard, MarketOverviewCreditDay, MarketOverviewPeriod};
use crate::api::Market;
use crate::http::{ApiFailure, AppState};
use crate::shared_data::SharedData;
use crate::shared_data::credit_days::CreditDayRecord;

const BASE_DAYS: usize = 1;

pub(crate) fn credit_card(ledger: &[CreditDayRecord], market: Market, period: MarketOverviewPeriod) -> Option<MarketOverviewCreditCard> {
    let mut days: Vec<MarketOverviewCreditDay> = ledger.iter().filter(|record| record.market == market).map(|record| MarketOverviewCreditDay { date: record.day, balance_eok: record.balance_eok }).collect();
    if days.is_empty() {
        return None;
    }
    days.sort_by_key(|day| day.date);
    let kept = days.len().saturating_sub(period.days() + BASE_DAYS);
    Some(MarketOverviewCreditCard { market, period, days: days.split_off(kept) })
}

pub fn shared_credit(shared: &SharedData, query: &HashMap<String, String>) -> Result<Json<MarketOverviewCreditCard>, ApiFailure> {
    let params = Params::parse(query)?;
    let ledger = shared.credit_days.current().unwrap_or_default();
    credit_card(&ledger, params.market, params.period).map(Json).ok_or_else(|| crate::shared_reads::not_prepared("신용융자 잔고를 아직 받지 않았습니다"))
}

pub async fn credit(State(st): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Result<Json<MarketOverviewCreditCard>, ApiFailure> {
    shared_credit(&st.shared_data, &query)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(market: Market, day: u8, balance_eok: i64) -> CreditDayRecord {
        CreditDayRecord { day: crate::api::KstDate(domain::KstDate::new(2026, 1, day).unwrap()), market, balance_eok }
    }

    #[test]
    fn a_card_keeps_one_day_before_the_period_and_only_its_market() {
        let ledger: Vec<CreditDayRecord> = (1..=25u8).map(|day| record(Market::Kospi, day, i64::from(day))).chain([record(Market::Kosdaq, 3, 7)]).collect();
        let card = credit_card(&ledger, Market::Kospi, MarketOverviewPeriod::Days20).unwrap();
        assert_eq!(card.days.len(), 21);
        assert_eq!((card.days[0].balance_eok, card.days.last().unwrap().balance_eok), (5, 25));
        assert_eq!(credit_card(&ledger, Market::Kosdaq, MarketOverviewPeriod::Year5).unwrap().days, vec![MarketOverviewCreditDay { date: record(Market::Kosdaq, 3, 7).day, balance_eok: 7 }]);
        assert_eq!(credit_card(&[], Market::Kospi, MarketOverviewPeriod::Days20), None);
    }
}
