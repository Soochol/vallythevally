use futures::future::BoxFuture;

use super::api::KisApiId;
use super::market_rest::{failure_of, kis_priority, parse_body, whole};
use super::overview::{InvestorFlowBody, InvestorFlowRow};
use super::rest::{KisRequest, KisRest};
use crate::market_source::{FuturesFlowSource, FuturesNet, IndexFutures, Priority, SourceError};

pub const RAW_AMOUNT_MILLION_WON_SCALE: i64 = 1;

struct FuturesCodes {
    market: &'static str,
    product: &'static str,
}

fn codes(futures: IndexFutures) -> FuturesCodes {
    match futures {
        IndexFutures::Kospi200 => FuturesCodes { market: "K2I", product: "F001" },
        IndexFutures::Kosdaq150 => FuturesCodes { market: "KQI", product: "F002" },
    }
}

pub struct KisFuturesFlow {
    rest: KisRest,
}

impl KisFuturesFlow {
    pub fn new(rest: KisRest) -> Self {
        KisFuturesFlow { rest }
    }
}

impl FuturesFlowSource for KisFuturesFlow {
    fn is_open(&self) -> bool {
        self.rest.auth().halted().is_none()
    }

    fn intraday_futures(&self, futures: IndexFutures, priority: Priority) -> BoxFuture<'_, Result<Option<FuturesNet>, SourceError>> {
        Box::pin(async move {
            let codes = codes(futures);
            let query = vec![("FID_INPUT_ISCD", codes.market.to_owned()), ("FID_INPUT_ISCD_2", codes.product.to_owned())];
            let page = self.rest.call(KisRequest::new(KisApiId::InvestorTimeByMarket, query, kis_priority(priority))).await.map_err(|e| failure_of(&e))?;
            let body: InvestorFlowBody = parse_body(KisApiId::InvestorTimeByMarket, &page)?;
            let net = body.output.first().and_then(parse_futures_row);
            if net.is_none() {
                tracing::info!(?futures, "한투가 지수선물 투자자 행을 주지 않아 이 분의 선물 표본을 비웁니다");
            }
            Ok(net)
        })
    }
}

fn parse_signed_whole(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix("--").or_else(|| trimmed.strip_prefix('-')) {
        whole(rest).and_then(|n| i64::try_from(n).ok()).map(|n| -n)
    } else {
        let rest = trimmed.strip_prefix('+').unwrap_or(trimmed);
        whole(rest).and_then(|n| i64::try_from(n).ok())
    }
}

fn raw_amount_to_million_won(raw: i64) -> Option<i64> {
    raw.checked_mul(RAW_AMOUNT_MILLION_WON_SCALE)
}

fn parse_futures_row(row: &InvestorFlowRow) -> Option<FuturesNet> {
    let million_won = |text: &str| parse_signed_whole(text).and_then(raw_amount_to_million_won);
    Some(FuturesNet {
        individual_million_won: million_won(&row.prsn_ntby_tr_pbmn)?,
        foreign_million_won: million_won(&row.frgn_ntby_tr_pbmn)?,
        institution_million_won: million_won(&row.orgn_ntby_tr_pbmn)?,
        individual_contracts: parse_signed_whole(&row.prsn_ntby_qty),
        foreign_contracts: parse_signed_whole(&row.frgn_ntby_qty),
        institution_contracts: parse_signed_whole(&row.orgn_ntby_qty),
    })
}
