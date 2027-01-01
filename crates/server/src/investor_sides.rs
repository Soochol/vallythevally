use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Extension, Path, State};
use axum::response::Json;
use axum::routing::get;
use domain::{KstDate, KstTime, StockCode, Symbol, Venue};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::{self, SymbolCode};
use crate::collected_host::{CollectedHost, SHARED_HISTORY_DAYS};
use crate::history::{self, HistoryError, InvestorDay, InvestorFlows, InvestorSide, InvestorUnit, ReusedReader, SeriesRead};
use crate::http::{ApiFailure, AppState};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorTraded {
    #[ts(type = "number")]
    pub bought_won: u64,
    #[ts(type = "number")]
    pub bought_shares: u64,
    #[ts(type = "number")]
    pub sold_won: u64,
    #[ts(type = "number")]
    pub sold_shares: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorSidesDay {
    pub day: api::KstDate,
    pub individual: Option<InvestorTraded>,
    pub foreign: Option<InvestorTraded>,
    pub foreign_weight_bp: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvestorSides {
    pub symbol: SymbolCode,
    pub days: Vec<InvestorSidesDay>,
}

#[derive(Default)]
pub struct InvestorSidesBook {
    reader: ReusedReader,
}

#[derive(Default)]
struct DayParts {
    bought_won: Option<InvestorFlows>,
    bought_shares: Option<InvestorFlows>,
    sold_won: Option<InvestorFlows>,
    sold_shares: Option<InvestorFlows>,
    foreign_weight_bp: Option<u16>,
}

impl DayParts {
    fn traded(&self, of: impl Fn(&InvestorFlows) -> Option<u64>) -> Option<InvestorTraded> {
        let part = |flows: &Option<InvestorFlows>| flows.as_ref().and_then(&of);
        Some(InvestorTraded { bought_won: part(&self.bought_won)?, bought_shares: part(&self.bought_shares)?, sold_won: part(&self.sold_won)?, sold_shares: part(&self.sold_shares)? })
    }

    fn into_day(self, day: KstDate) -> InvestorSidesDay {
        InvestorSidesDay { day: api::KstDate(day), individual: self.traded(|flows| flows.individual), foreign: self.traded(|flows| flows.foreign), foreign_weight_bp: self.foreign_weight_bp }
    }
}

fn rows_of(read: SeriesRead<Vec<InvestorDay>>) -> Vec<InvestorDay> {
    match read {
        SeriesRead::History { rows, .. } => rows,
        _ => Vec::new(),
    }
}

impl InvestorSidesBook {
    async fn days(&self, shared_dir: &std::path::Path, stock: StockCode, from: KstDate, through: KstDate) -> Result<Vec<InvestorSidesDay>, HistoryError> {
        let Some(reader) = self.reader.at(&history::shared_history_path(shared_dir)).await? else { return Ok(Vec::new()) };
        let (combined, krx, holdings) = tokio::try_join!(
            reader.investor_days(stock, Venue::Combined, from, through),
            reader.investor_days(stock, Venue::Krx, from, through),
            reader.foreign_days(stock, from, through)
        )?;
        let combined = rows_of(combined);
        let combined_days: BTreeSet<KstDate> = combined.iter().map(|row| row.day).collect();
        let krx_only = rows_of(krx).into_iter().filter(|row| !combined_days.contains(&row.day));
        let mut by_day: BTreeMap<KstDate, DayParts> = BTreeMap::new();
        for row in combined.into_iter().chain(krx_only) {
            let parts = by_day.entry(row.day).or_default();
            let part = match (row.side, row.unit) {
                (InvestorSide::Buy, InvestorUnit::Amount) => &mut parts.bought_won,
                (InvestorSide::Buy, InvestorUnit::Quantity) => &mut parts.bought_shares,
                (InvestorSide::Sell, InvestorUnit::Amount) => &mut parts.sold_won,
                (InvestorSide::Sell, InvestorUnit::Quantity) => &mut parts.sold_shares,
            };
            *part = Some(row.flows);
        }
        if let SeriesRead::History { rows, .. } = holdings {
            for row in rows {
                by_day.entry(row.day).or_default().foreign_weight_bp = Some(row.weight.get());
            }
        }
        Ok(by_day.into_iter().map(|(day, parts)| parts.into_day(day)).collect())
    }
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    routes_for()
}

pub fn routes_for<H: CollectedHost>() -> Router<Arc<H>> {
    Router::new().route("/api/symbols/{code}/investor-sides", get(sides::<H>)).layer(Extension(Arc::new(InvestorSidesBook::default())))
}

async fn sides<H: CollectedHost>(State(st): State<Arc<H>>, Extension(book): Extension<Arc<InvestorSidesBook>>, Path(code): Path<String>) -> Result<Json<InvestorSides>, H::Failure> {
    st.answer(sides_from(&book, st.collector_paths().shared_dir().map(std::path::Path::to_path_buf), st.clock().now(), &code)).await.map(Json)
}

async fn sides_from(book: &InvestorSidesBook, shared_dir: Option<PathBuf>, now: KstTime, code: &str) -> Result<InvestorSides, ApiFailure> {
    let Symbol::Stock(stock) = Symbol::parse(code).map_err(|e| ApiFailure::bad_request(e.to_string()))? else {
        return Err(ApiFailure::bad_request("지수에는 투자자별 자료가 없습니다"));
    };
    let today = now.kst_date();
    let days = match shared_dir {
        Some(shared_dir) => book.days(&shared_dir, stock, today.add_days(-SHARED_HISTORY_DAYS), today).await.map_err(|error| {
            tracing::warn!(%code, ?error, "산 금액과 판 금액 기록을 읽지 못했습니다");
            ApiFailure::new(api::ApiErrorCode::Internal, "산 금액과 판 금액 기록을 읽지 못했습니다")
        })?,
        None => Vec::new(),
    };
    Ok(InvestorSides { symbol: SymbolCode(Symbol::Stock(stock).as_wire()), days })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::kst;
    use crate::history::{BasisPoints, DataKind, FillBound, ForeignHoldingDay, HistoryWriter};

    fn day(date: u8) -> KstDate {
        KstDate::new(2026, 11, date).unwrap()
    }

    fn row(date: u8, side: InvestorSide, unit: InvestorUnit, individual: u64, foreign: Option<u64>) -> InvestorDay {
        InvestorDay { day: day(date), side, unit, flows: InvestorFlows { individual: Some(individual), foreign, ..InvestorFlows::default() } }
    }

    #[tokio::test]
    async fn one_day_joins_both_sides_and_both_units_and_leaves_a_missing_part_empty() {
        let dir = tempfile::tempdir().unwrap();
        let stock = StockCode::parse("005930").unwrap();
        let writer = HistoryWriter::open(&history::shared_history_path(dir.path())).await.unwrap();
        let bound = FillBound { filled_from: day(5), earliest: None };
        let rows = [
            row(5, InvestorSide::Buy, InvestorUnit::Amount, 1_000, Some(9_000)),
            row(5, InvestorSide::Buy, InvestorUnit::Quantity, 10, Some(90)),
            row(5, InvestorSide::Sell, InvestorUnit::Amount, 600, None),
            row(5, InvestorSide::Sell, InvestorUnit::Quantity, 5, Some(70)),
        ];
        writer.put_investor_days_and_extend(stock, Venue::Krx, &rows, bound).await.unwrap();
        writer.put_foreign_days_and_extend(stock, &[ForeignHoldingDay { day: day(5), shares: 1, weight: BasisPoints::new(4_550).unwrap() }, ForeignHoldingDay { day: day(6), shares: 1, weight: BasisPoints::new(4_560).unwrap() }], bound).await.unwrap();
        writer.advance_seal(DataKind::Investor, day(6)).await.unwrap();
        writer.advance_seal(DataKind::ForeignHolding, day(6)).await.unwrap();

        let book = InvestorSidesBook::default();
        let sides = sides_from(&book, Some(dir.path().to_owned()), kst(day(9), 10, 0, 0), "005930").await.unwrap();
        assert_eq!(
            sides.days,
            [
                InvestorSidesDay { day: api::KstDate(day(5)), individual: Some(InvestorTraded { bought_won: 1_000, bought_shares: 10, sold_won: 600, sold_shares: 5 }), foreign: None, foreign_weight_bp: Some(4_550) },
                InvestorSidesDay { day: api::KstDate(day(6)), individual: None, foreign: None, foreign_weight_bp: Some(4_560) },
            ]
        );
    }

    #[tokio::test]
    async fn combined_records_come_first_and_a_day_without_one_uses_the_krx_record() {
        let dir = tempfile::tempdir().unwrap();
        let stock = StockCode::parse("005930").unwrap();
        let writer = HistoryWriter::open(&history::shared_history_path(dir.path())).await.unwrap();
        let bound = FillBound { filled_from: day(5), earliest: None };
        let whole_day = |date: u8, shares: u64| {
            [(InvestorSide::Buy, InvestorUnit::Amount), (InvestorSide::Buy, InvestorUnit::Quantity), (InvestorSide::Sell, InvestorUnit::Amount), (InvestorSide::Sell, InvestorUnit::Quantity)]
                .map(|(side, unit)| row(date, side, unit, shares, Some(shares)))
        };
        writer.put_investor_days_and_extend(stock, Venue::Krx, &[whole_day(5, 10), whole_day(6, 20)].concat(), bound).await.unwrap();
        writer.put_investor_days_and_extend(stock, Venue::Combined, &whole_day(6, 33), bound).await.unwrap();
        writer.advance_seal(DataKind::Investor, day(6)).await.unwrap();

        let sides = sides_from(&InvestorSidesBook::default(), Some(dir.path().to_owned()), kst(day(9), 10, 0, 0), "005930").await.unwrap();
        let bought: Vec<_> = sides.days.iter().map(|side| (side.day, side.foreign.unwrap().bought_shares)).collect();
        assert_eq!(bought, [(api::KstDate(day(5)), 10), (api::KstDate(day(6)), 33)]);
    }

    #[tokio::test]
    async fn no_history_is_an_empty_answer_and_an_index_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let book = InvestorSidesBook::default();
        let now = kst(day(9), 10, 0, 0);
        assert_eq!(sides_from(&book, Some(dir.path().to_owned()), now, "005930").await.unwrap().days, []);
        assert_eq!(sides_from(&book, None, now, "005930").await.unwrap().days, []);
        assert!(sides_from(&book, None, now, "IDX:001").await.is_err());
    }
}
