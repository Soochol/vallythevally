use super::*;

const MIN_PREMIUM_CAP_WON: u64 = 10_000_000_000;
const MAX_BELIEVABLE_PREMIUM_BPS: u32 = 1_000;
const USUAL_DAYS: usize = 20;
const MIN_USUAL_DAYS: usize = 5;
const SHOWN_EXPOSURES: usize = 2;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfPremiumRow {
    pub code: String,
    pub name: String,
    #[ts(type = "number")]
    pub market_cap_won: u64,
    #[ts(type = "number")]
    pub close_price: u64,
    pub nav: f64,
    pub premium_bps: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfPremiums {
    pub date: Option<ApiKstDate>,
    #[ts(type = "number")]
    pub min_market_cap_won: u64,
    pub rows: Vec<EtfPremiumRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum EtfLeverageTarget {
    Kospi200,
    Kosdaq150,
    SamsungElectronics,
    SkHynix,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfLeverageFund {
    pub code: String,
    pub name: String,
    #[ts(type = "number")]
    pub full_move_won: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfLeverageExposure {
    pub date: ApiKstDate,
    #[ts(type = "number")]
    pub full_move_won: i64,
    pub funds: Vec<EtfLeverageFund>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfLeverageRow {
    pub target: EtfLeverageTarget,
    pub rate_code: String,
    pub exposures: Vec<EtfLeverageExposure>,
    #[ts(type = "number | null")]
    pub usual_won: Option<u64>,
    pub usual_days: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfLeverage {
    pub rows: Vec<EtfLeverageRow>,
}

impl EtfLeverageTarget {
    pub const ALL: [EtfLeverageTarget; 4] = [Self::Kospi200, Self::Kosdaq150, Self::SamsungElectronics, Self::SkHynix];

    pub fn rate_code(self) -> &'static str {
        match self {
            Self::Kospi200 => "069500",
            Self::Kosdaq150 => "229200",
            Self::SamsungElectronics => "005930",
            Self::SkHynix => "000660",
        }
    }
}

fn leverage_of(name: &str) -> Option<(EtfLeverageTarget, i64)> {
    if name.contains("합성") || name.contains("(H)") {
        return None;
    }
    let multiple = match (name.contains("인버스"), name.contains("2X")) {
        (true, true) => -2,
        (true, false) => -1,
        (false, true) => 2,
        (false, false) if name.contains("레버리지") => 2,
        (false, false) => return None,
    };
    let (_, described) = name.split_once(' ')?;
    let mut underlying: String = described.split_whitespace().collect();
    for word in ["인버스", "레버리지", "2X", "선물", "단일종목"] {
        underlying = underlying.replace(word, "");
    }
    let target = match underlying.as_str() {
        "" | "200" | "코스피200" => EtfLeverageTarget::Kospi200,
        "코스닥150" => EtfLeverageTarget::Kosdaq150,
        "삼성전자" => EtfLeverageTarget::SamsungElectronics,
        "SK하이닉스" => EtfLeverageTarget::SkHynix,
        _ => return None,
    };
    Some((target, multiple))
}

fn full_move_won(market_cap_won: u64, multiple: i64) -> i64 {
    i64::try_from(market_cap_won).unwrap_or(i64::MAX).saturating_mul(multiple * (multiple - 1))
}

pub(in crate::etf) type DatedCloses = BTreeMap<KstDate, f64>;

fn usual_order_won(exposures: &BTreeMap<KstDate, i64>, closes: &DatedCloses, trading_days: &[KstDate]) -> (Option<u64>, u32) {
    let orders: Vec<f64> = trading_days
        .windows(2)
        .rev()
        .filter_map(|pair| {
            let exposure = *exposures.get(&pair[0])?;
            let before = *closes.get(&pair[0])?;
            let after = *closes.get(&pair[1])?;
            (before > 0.0).then(|| (exposure as f64 * (after / before - 1.0)).abs())
        })
        .take(USUAL_DAYS)
        .collect();
    let usual = (orders.len() >= MIN_USUAL_DAYS).then(|| (orders.iter().sum::<f64>() / orders.len() as f64).round() as u64);
    (usual, orders.len() as u32)
}

fn dated_net_flow(steps: &[DailyFlowStep], from: KstDate, to: KstDate) -> Option<i64> {
    let is_current = steps.len() >= 2 && steps.last()?.date == to;
    is_current.then(|| steps.iter().skip(1).filter(|step| step.date > from).fold(0i64, |sum, step| sum.saturating_add(step.net_flow_won)))
}

pub(in crate::etf) struct FundFlows {
    pub(in crate::etf) from_date: Option<KstDate>,
    pub(in crate::etf) to_date: Option<KstDate>,
    pub(in crate::etf) won_by_fund: HashMap<StockCode, i64>,
}

impl EtfSharesBook {
    pub(in crate::etf) fn latest_day(&self) -> Option<KstDate> {
        self.inner.read().expect("ETF 좌수 잠금").days.keys().next_back().copied()
    }

    pub(in crate::etf) fn market_caps(&self) -> HashMap<StockCode, u64> {
        let store = self.inner.read().expect("ETF 좌수 잠금");
        store.days.values().next_back().into_iter().flatten().map(|(code, row)| (*code, row.market_cap_won)).collect()
    }

    pub(in crate::etf) fn fund_flows(&self, codes: impl Iterator<Item = StockCode>, window: u32) -> FundFlows {
        let store = self.inner.read().expect("ETF 좌수 잠금");
        let dates: Vec<KstDate> = store.days.keys().copied().collect();
        let from_date = dates.get(dates.len().saturating_sub(1 + window as usize)).copied();
        let to_date = dates.last().copied();
        let won_by_fund = codes.filter_map(|code| dated_net_flow(&compute_steps(&store.days, code), from_date?, to_date?).map(|won| (code, won))).collect();
        FundFlows { from_date, to_date, won_by_fund }
    }

    pub(in crate::etf) fn premiums(&self) -> EtfPremiums {
        let store = self.inner.read().expect("ETF 좌수 잠금");
        let mut rows: Vec<EtfPremiumRow> = store
            .days
            .values()
            .next_back()
            .into_iter()
            .flatten()
            .filter(|(_, row)| row.market_cap_won >= MIN_PREMIUM_CAP_WON)
            .filter_map(|(code, row)| {
                let premium_bps = premium_bps_of(row.close_price, row.nav).filter(|bps| bps.unsigned_abs() < MAX_BELIEVABLE_PREMIUM_BPS)?;
                Some(EtfPremiumRow { code: code.as_str().into(), name: row.name.clone(), market_cap_won: row.market_cap_won, close_price: row.close_price, nav: row.nav, premium_bps })
            })
            .collect();
        rows.sort_by(|a, b| b.market_cap_won.cmp(&a.market_cap_won).then_with(|| a.code.cmp(&b.code)));
        EtfPremiums { date: store.days.keys().next_back().copied().map(ApiKstDate), min_market_cap_won: MIN_PREMIUM_CAP_WON, rows }
    }

    pub(in crate::etf) fn leverage(&self, stock_closes: &HashMap<StockCode, DatedCloses>, trading_days: &[KstDate]) -> EtfLeverage {
        let store = self.inner.read().expect("ETF 좌수 잠금");
        let rows = EtfLeverageTarget::ALL
            .into_iter()
            .map(|target| {
                let exposures: BTreeMap<KstDate, i64> = store
                    .days
                    .iter()
                    .map(|(day, records)| {
                        let total = records.values().filter_map(|row| leverage_of(&row.name).filter(|(of, _)| *of == target).map(|(_, multiple)| full_move_won(row.market_cap_won, multiple)));
                        (*day, total.fold(0i64, i64::saturating_add))
                    })
                    .filter(|(_, won)| *won > 0)
                    .collect();
                let funds_on = |day: &KstDate| {
                    let mut funds: Vec<EtfLeverageFund> = store
                        .days
                        .get(day)
                        .into_iter()
                        .flatten()
                        .filter_map(|(code, row)| {
                            let (_, multiple) = leverage_of(&row.name).filter(|(of, _)| *of == target)?;
                            Some(EtfLeverageFund { code: code.as_str().into(), name: row.name.clone(), full_move_won: full_move_won(row.market_cap_won, multiple) })
                        })
                        .collect();
                    funds.sort_by(|a, b| b.full_move_won.cmp(&a.full_move_won).then_with(|| a.code.cmp(&b.code)));
                    funds
                };
                let rate_code = StockCode::parse(target.rate_code()).ok();
                let from_shares = || store.days.iter().filter_map(|(day, records)| records.get(&rate_code?).filter(|row| row.close_price > 0).map(|row| (*day, row.close_price as f64))).collect::<DatedCloses>();
                let closes = rate_code.and_then(|code| stock_closes.get(&code).cloned()).unwrap_or_else(from_shares);
                let (usual_won, usual_days) = usual_order_won(&exposures, &closes, trading_days);
                EtfLeverageRow {
                    target,
                    rate_code: target.rate_code().into(),
                    exposures: exposures.iter().rev().take(SHOWN_EXPOSURES).map(|(day, won)| EtfLeverageExposure { date: ApiKstDate(*day), full_move_won: *won, funds: funds_on(day) }).collect(),
                    usual_won,
                    usual_days,
                }
            })
            .collect();
        EtfLeverage { rows }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(number: u8) -> KstDate {
        KstDate::new(2026, 11, number).unwrap()
    }

    #[test]
    fn leverage_names_map_to_their_underlying_and_multiple() {
        let cases = [
            ("KODEX 200선물인버스2X", Some((EtfLeverageTarget::Kospi200, -2))),
            ("KODEX 인버스", Some((EtfLeverageTarget::Kospi200, -1))),
            ("ACE 레버리지", Some((EtfLeverageTarget::Kospi200, 2))),
            ("TIGER 코스닥150 레버리지", Some((EtfLeverageTarget::Kosdaq150, 2))),
            ("SOL SK하이닉스선물단일종목인버스2X", Some((EtfLeverageTarget::SkHynix, -2))),
            ("1Q 삼성전자선물단일종목레버리지", Some((EtfLeverageTarget::SamsungElectronics, 2))),
            ("TIGER 200IT레버리지", None),
            ("KODEX 국채선물10년인버스", None),
            ("KODEX 미국나스닥100레버리지(합성 H)", None),
            ("KODEX KRX300레버리지", None),
            ("KODEX 200", None),
        ];
        for (name, expected) in cases {
            assert_eq!(leverage_of(name), expected, "{name}");
        }
    }

    #[test]
    fn a_leveraged_fund_buys_and_an_inverse_fund_also_buys_when_the_index_rises() {
        assert_eq!(full_move_won(100, 2), 200);
        assert_eq!(full_move_won(100, -1), 200);
        assert_eq!(full_move_won(100, -2), 600);
    }

    #[test]
    fn flow_counts_only_the_dated_window_of_a_fund_that_still_trades() {
        let step = |number: u8, won: i64| DailyFlowStep { date: day(number), net_flow_won: won, listed_shares: 1, share_delta: 0, aum_won: 0, market_cap_won: 0, nav: 1.0, close_price: 1, premium_bps: None, trading_value_won: 0, split_adjusted: false };
        let steps = [step(2, 0), step(3, 100), step(6, 10), step(9, 1)];
        assert_eq!(dated_net_flow(&steps, day(5), day(9)), Some(11));
        assert_eq!(dated_net_flow(&steps, day(5), day(10)), None);
        assert_eq!(dated_net_flow(&steps[..1], day(1), day(2)), None);
    }

    #[test]
    fn usual_order_uses_only_neighbouring_trading_days() {
        let trading_days: Vec<KstDate> = (2..=9).map(day).collect();
        let exposures: BTreeMap<KstDate, i64> = [2, 3, 4, 5, 6, 8].map(|d| (day(d), 1_000)).into();
        let closes: DatedCloses = trading_days.iter().enumerate().map(|(i, d)| (*d, if i % 2 == 0 { 100.0 } else { 110.0 })).collect();
        let (usual, days) = usual_order_won(&exposures, &closes, &trading_days);
        assert_eq!(days, 6);
        assert_eq!(usual, Some(((100.0 * 4.0 + 1_000.0 * (1.0 - 100.0 / 110.0) * 2.0) / 6.0_f64).round() as u64));
        assert_eq!(usual_order_won(&exposures, &closes, &trading_days[..4]), (None, 3));
    }
}
