use super::*;
use server::financials::business::{BusinessReport, business_text};

const REPORT: &str = r#"<DOCUMENT><TITLE ATOC="Y">I. 회사의 개요</TITLE><P>빠짐</P><TITLE ATOC="Y">II. 사업의 내용</TITLE>
<TITLE ATOC="Y">1. (제조서비스업)사업의 개요</TITLE><P>전자제품을
만드는 회사&amp;입니다.</P><TITLE>3. 원재료 및 생산설비</TITLE><P>빠짐</P>
<TITLE>4. 매출 및 수주상황</TITLE><TABLE><TR><TH>부문</TH><TH>매출액</TH></TR><TR><TD>가전</TD><TE>1,200</TE></TR></TABLE>
<TITLE ATOC="Y">III. 재무에 관한 사항</TITLE><TITLE>1. 사업의 개요</TITLE><P>빠짐</P></DOCUMENT>"#;

fn report(corp: &str, receipt_no: &str) -> BusinessReport {
    BusinessReport { corp_code: corp.into(), business_year: 2015, quarter: 4, receipt_no: receipt_no.into(), revenue: Some(1_200e6), revenue_before: None }
}

#[test]
fn only_what_the_company_does_and_sells_is_kept_with_its_table_rows() {
    assert_eq!(business_text(REPORT).unwrap(), "[1. (제조서비스업)사업의 개요]\n전자제품을 만드는 회사&입니다.\n\n[4. 매출 및 수주상황]\n부문 | 매출액\n가전 | 1,200");
    assert_eq!(business_text("<DOCUMENT><TITLE>I. 회사의 개요</TITLE><P>본문</P></DOCUMENT>"), None);
    assert_eq!(business_text("<TITLE>II. 사업의 내용</TITLE><TITLE>1. 사업의 개요</TITLE><P>끊긴 <B").unwrap(), "[1. 사업의 개요]\n끊긴");
}

#[tokio::test]
async fn a_company_has_its_business_read_once_from_the_annual_report() {
    let fake = Fake::start().await;
    fake.state.lock().unwrap().documents.insert(RECEIPT.into(), REPORT.into());
    let dir = tempfile::tempdir().unwrap();
    let store = open_test_store(&dir.path().join("financials.db")).await;
    let service = Financials::new(Some(fake.client()), store.clone(), clock());
    assert_eq!(settled(&service).await.state, ReadState::Ready);
    let queued = store.next_business(clock().now()).await.unwrap().unwrap();
    assert_eq!((queued.business_year, queued.quarter, queued.receipt_no.as_str()), (2015, 4, RECEIPT));
    assert_eq!(service.read_businesses().await, Ok(1));
    assert_eq!(service.read_businesses().await, Ok(0));
    assert!(store.business_body(CORP).await.unwrap().unwrap().contains("가전 | 1,200"));
    store.want_business(&queued).await.unwrap();
    assert_eq!(store.next_business(clock().now()).await.unwrap(), None);
}

#[tokio::test]
async fn the_next_annual_report_is_read_again_and_a_missing_one_is_not_asked_twice() {
    let fake = Fake::start().await;
    fake.state.lock().unwrap().documents.insert("1".into(), REPORT.into());
    let dir = tempfile::tempdir().unwrap();
    let store = open_test_store(&dir.path().join("financials.db")).await;
    let service = Financials::new(Some(fake.client()), store.clone(), clock());
    store.want_business(&report(CORP, "1")).await.unwrap();
    assert_eq!(service.read_businesses().await, Ok(1));
    store.want_business(&report(CORP, "없음")).await.unwrap();
    assert_eq!(service.read_businesses().await, Ok(1));
    assert_eq!(service.read_businesses().await, Ok(0));
    assert_eq!(store.business_body(CORP).await.unwrap(), None);
}
