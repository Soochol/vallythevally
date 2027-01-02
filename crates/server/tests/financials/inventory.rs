use super::*;
use server::financials::inventory::InventoryReport;
use sqlx::Connection;

fn wanted(corp: &str, business_year: i32, quarter: u8, receipt_no: &str, total: f64) -> InventoryReport {
    InventoryReport { corp_code: corp.into(), business_year, quarter, receipt_no: receipt_no.into(), total }
}

fn markup(finished: &str, materials: &str) -> String {
    format!("<DOCUMENT><TABLE><TR><TD>제 품</TD><TE>{finished}</TE></TR><TR><TD>원재료</TD><TE>{materials}</TE></TR></TABLE></DOCUMENT>")
}

async fn service_over(fake: &Fake, dir: &tempfile::TempDir) -> (Store, Arc<Financials>) {
    let store = open_test_store(&dir.path().join("financials.db")).await;
    (store.clone(), Financials::new(Some(fake.client()), store, clock()))
}

#[tokio::test]
async fn a_collected_company_gets_its_inventory_read_from_the_report_once() {
    let fake = Fake::start().await;
    {
        let mut state = fake.state.lock().unwrap();
        state.inventory = Some("100000000".into());
        state.documents.insert(RECEIPT.into(), markup("60", "40"));
    }
    let dir = tempfile::tempdir().unwrap();
    let (store, service) = service_over(&fake, &dir).await;
    assert_eq!(settled(&service).await.state, ReadState::Ready);
    let queued = store.next_inventory(clock().now()).await.unwrap().unwrap();
    assert_eq!((queued.business_year, queued.quarter, queued.receipt_no.as_str(), queued.total), (2015, 4, RECEIPT, 100_000_000.0));
    assert_eq!(service.read_inventories().await, Ok(4));
    assert_eq!(service.read_inventories().await, Ok(0));
    assert_eq!(fake.count("document.xml"), 4);
    let found = store.inventories(CORP).await.unwrap();
    assert_eq!(found.iter().map(|row| (row.year, row.quarter)).collect::<Vec<_>>(), [(2015, 1), (2015, 2), (2015, 3), (2015, 4)]);
    assert_eq!((found[0].whole.finished, found[0].whole.materials), (60_000_000.0, 40_000_000.0));
}

#[tokio::test]
async fn the_newest_quarter_is_read_first_and_a_corrected_report_is_read_again() {
    let fake = Fake::start().await;
    let dir = tempfile::tempdir().unwrap();
    let (store, service) = service_over(&fake, &dir).await;
    fake.state.lock().unwrap().documents = [("1", "60"), ("2", "70"), ("3", "50")].map(|(receipt, finished)| (receipt.to_owned(), markup(finished, "40"))).into();
    let (older, newer) = (wanted(CORP, 2015, 1, "1", 100e6), wanted(CORP, 2015, 2, "2", 110e6));
    store.want_inventories(&[older.clone(), newer.clone()]).await.unwrap();
    assert_eq!(store.next_inventory(clock().now()).await.unwrap(), Some(newer.clone()));
    assert_eq!(service.read_inventories().await, Ok(2));
    store.want_inventories(&[older, newer]).await.unwrap();
    assert_eq!(store.next_inventory(clock().now()).await.unwrap(), None);
    store.want_inventories(&[wanted(CORP, 2015, 2, "3", 90e6)]).await.unwrap();
    assert_eq!(store.inventories(CORP).await.unwrap().len(), 1);
    assert_eq!(service.read_inventories().await, Ok(1));
    assert_eq!(store.inventories(CORP).await.unwrap()[1].whole.finished, 50e6);
}

#[tokio::test]
async fn a_report_that_does_not_match_or_is_missing_shows_nothing_and_is_not_asked_again() {
    let fake = Fake::start().await;
    let dir = tempfile::tempdir().unwrap();
    let (store, service) = service_over(&fake, &dir).await;
    fake.state.lock().unwrap().documents.insert("1".into(), markup("60", "40"));
    store.want_inventories(&[wanted(CORP, 2015, 1, "1", 300e6), wanted(CORP, 2015, 2, "없음", 100e6)]).await.unwrap();
    assert_eq!(service.read_inventories().await, Ok(2));
    assert_eq!(service.read_inventories().await, Ok(0));
    assert!(store.inventories(CORP).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_daily_limit_or_a_pause_leaves_the_report_for_later() {
    let fake = Fake::start().await;
    let dir = tempfile::tempdir().unwrap();
    let (store, service) = service_over(&fake, &dir).await;
    store.want_inventories(&[wanted(CORP, 2015, 1, "1", 100e6)]).await.unwrap();
    fake.state.lock().unwrap().failures.insert("document.xml".into(), "020".into());
    assert_eq!(service.read_inventories().await, Err(Failure::RateLimited));
    assert!(store.next_inventory(clock().now()).await.unwrap().is_some());
    let asked = fake.count("document.xml");
    let mut control = sqlx::SqliteConnection::connect(&format!("sqlite://{}", dir.path().join("financials.db").display())).await.unwrap();
    sqlx::query("INSERT OR REPLACE INTO financial_update_control (id, paused) VALUES (1, 1)").execute(&mut control).await.unwrap();
    assert_eq!(service.read_inventories().await, Ok(0));
    assert_eq!(fake.count("document.xml"), asked);
    assert!(store.next_inventory(clock().now()).await.unwrap().is_some());
}

#[tokio::test]
async fn a_report_that_keeps_failing_waits_while_the_others_are_read_and_an_outage_stops_the_pass() {
    let fake = Fake::start().await;
    let dir = tempfile::tempdir().unwrap();
    let (store, service) = service_over(&fake, &dir).await;
    fake.state.lock().unwrap().documents = [("1", markup("60", "40")), ("2", BROKEN_DOCUMENT.to_owned()), ("3", BROKEN_DOCUMENT.to_owned()), ("4", BROKEN_DOCUMENT.to_owned())].map(|(receipt, markup)| (receipt.to_owned(), markup)).into();
    let broken = wanted(CORP, 2015, 2, "2", 100e6);
    store.want_inventories(&[wanted(CORP, 2015, 1, "1", 100e6), broken.clone()]).await.unwrap();
    assert_eq!(service.read_inventories().await, Ok(1));
    assert_eq!(store.next_inventory(clock().now()).await.unwrap(), None);
    let tomorrow = clock().now().plus_secs(24 * 60 * 60);
    assert_eq!(store.next_inventory(tomorrow).await.unwrap(), Some(broken.clone()));
    for _ in 0..4 { store.postpone_inventory(&broken, clock().now()).await.unwrap(); }
    assert_eq!(store.next_inventory(tomorrow).await.unwrap(), None);
    store.want_inventories(&[wanted(CORP, 2014, 1, "2", 1e6), wanted(CORP, 2014, 2, "3", 1e6), wanted(CORP, 2014, 3, "4", 1e6), wanted(CORP, 2013, 4, "1", 100e6)]).await.unwrap();
    assert_eq!(service.read_inventories().await, Err(Failure::Remote));
    assert_eq!(service.read_inventories().await, Ok(1));
}
