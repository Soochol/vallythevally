use contract::gateway::BrokerAccountRef;

pub const KIS_TOKEN_PATH: &str = "/oauth2/tokenP";
pub const KIS_APPROVAL_PATH: &str = "/oauth2/Approval";
pub const KIS_CUSTOMER_TYPE: &str = "P";
pub const KIS_MORE_PAGES: [&str; 2] = ["F", "M"];
pub const KIS_LIMIT: &str = "00";
pub const KIS_MARKET: &str = "01";
pub const KIS_BEST_LIMIT: &str = "03";
pub const KIS_REVISE: &str = "01";
pub const KIS_CANCEL: &str = "02";
pub const KIS_BALANCE_QUERY: [(&str, &str); 7] = [("AFHR_FLPR_YN", "N"), ("OFL_YN", ""), ("INQR_DVSN", "02"), ("UNPR_DVSN", "01"), ("FUND_STTL_ICLD_YN", "N"), ("FNCG_AMT_AUTO_RDPT_YN", "N"), ("PRCS_DVSN", "00")];
pub const KIS_OPEN_ORDERS_QUERY: [(&str, &str); 2] = [("INQR_DVSN_1", "0"), ("INQR_DVSN_2", "0")];

pub const KIS_FILL_NOTICE_TR: &str = "H0STCNI0";

fn digits(text: &str) -> String {
    text.chars().filter(char::is_ascii_digit).collect()
}

pub fn kis_account_matches(notice: &str, target: &BrokerAccountRef) -> bool {
    let (notice, target) = (digits(notice), digits(target.broker_account.as_str()));
    !notice.is_empty() && (notice == target || (notice.len() == 8 && target.starts_with(&notice)))
}
