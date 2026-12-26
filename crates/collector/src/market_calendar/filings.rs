use domain::KstDate;
use serde_json::Value;
use server::financials::client::Client;
use server::financials::model::{Failure, Interrupt};

const NO_DATA_STATUS: &str = "013";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filing {
    pub corp_code: String,
    pub corp_name: String,
    pub corp_class: String,
    pub stock_code: String,
    pub report_name: String,
    pub receipt_no: String,
    pub receipt_date: String,
    pub remark: String,
}

fn filing(row: &Value) -> Option<Filing> {
    let text = |key: &str| Some(row[key].as_str()?.trim().to_owned());
    Some(Filing {
        corp_code: text("corp_code")?,
        corp_name: text("corp_name")?,
        corp_class: text("corp_cls")?,
        stock_code: text("stock_code").unwrap_or_default(),
        report_name: text("report_nm")?,
        receipt_no: text("rcept_no")?,
        receipt_date: text("rcept_dt")?,
        remark: text("rm").unwrap_or_default(),
    })
}

pub async fn filings(client: &Client, today: KstDate, detail_type: &str, lookback_days: i64, max_pages: u64) -> Result<Vec<Filing>, Interrupt> {
    let mut filings = Vec::new();
    for page in 1..=max_pages {
        let params = [
            ("bgn_de", today.add_days(-lookback_days).yyyymmdd()),
            ("end_de", today.yyyymmdd()),
            ("pblntf_detail_ty", detail_type.to_owned()),
            ("page_no", page.to_string()),
            ("page_count", "100".to_owned()),
        ];
        let reply = client.response("list.json", &params).await?;
        if reply["status"] == NO_DATA_STATUS {
            return Ok(filings);
        }
        filings.extend(reply["list"].as_array().ok_or(Failure::InvalidResponse)?.iter().filter_map(filing));
        if page >= reply["total_page"].as_u64().ok_or(Failure::InvalidResponse)? {
            return Ok(filings);
        }
    }
    Err(Failure::InvalidResponse.into())
}

pub fn readable<T>(result: Result<T, Interrupt>, receipt_no: &str) -> Result<Option<T>, Interrupt> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(Interrupt::Failure(failure @ (Failure::InvalidResponse | Failure::SourceUnavailable))) => {
            tracing::warn!(receipt_no, ?failure, "공시 하나를 읽지 못해 건너뜁니다");
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_broken_document_is_skipped() {
        assert_eq!(readable(Ok(1), "1"), Ok(Some(1)));
        for failure in [Failure::InvalidResponse, Failure::SourceUnavailable] {
            assert_eq!(readable::<()>(Err(failure.into()), "1"), Ok(None));
        }
        for failure in [Failure::Authentication, Failure::RateLimited, Failure::Network, Failure::Remote] {
            assert_eq!(readable::<()>(Err(failure.into()), "1"), Err(failure.into()));
        }
    }
}
