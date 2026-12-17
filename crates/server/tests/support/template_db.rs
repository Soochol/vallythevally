use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use server::api::KiwoomEnvironment;
use server::db::AppDb;
use server::screener::store::Store;
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};

struct TemplateFile {
    _dir: tempfile::TempDir,
    path: PathBuf,
}

pub fn copy_template(src: &Path, dest: &Path) {
    if dest.exists() {
        return;
    }
    if let Some(parent) = dest.parent().filter(|d| !d.as_os_str().is_empty()) {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(parent).unwrap();
    }
    std::fs::copy(src, dest).unwrap();
}

fn sqlite_checkpoint(path: PathBuf, sql: Option<&'static str>) {
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async move {
            let opts = SqliteConnectOptions::new()
                .filename(&path)
                .busy_timeout(Duration::from_secs(5))
                .journal_mode(SqliteJournalMode::Delete);
            let mut conn = sqlx::SqliteConnection::connect_with(&opts).await.unwrap();
            if let Some(stmt) = sql {
                sqlx::query(stmt).execute(&mut conn).await.unwrap();
            }
            conn.close().await.unwrap();
        });
    })
    .join()
    .unwrap();
}

pub fn seed_vally_db(dest: &Path) {
    static TEMPLATE: OnceLock<TemplateFile> = OnceLock::new();
    let tpl = TEMPLATE.get_or_init(|| {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vally.db");
        let built = path.clone();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(async move {
                let db = AppDb::open_in(&built, KiwoomEnvironment::Real).await.unwrap();
                db.close().await;
            });
        })
        .join()
        .unwrap();
        sqlite_checkpoint(path.clone(), Some("DELETE FROM kiwoom_environment"));
        TemplateFile { _dir: dir, path }
    });
    copy_template(&tpl.path, dest);
}

pub fn seed_screener_duckdb(dest: &Path) {
    static TEMPLATE: OnceLock<TemplateFile> = OnceLock::new();
    let tpl = TEMPLATE.get_or_init(|| {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screener.duckdb");
        drop(Store::open_with_threads(&path, 1).unwrap());
        TemplateFile { _dir: dir, path }
    });
    copy_template(&tpl.path, dest);
}

pub async fn open_app_db(path: &Path) -> AppDb {
    seed_vally_db(path);
    AppDb::open(path).await.unwrap()
}

pub fn open_screener_store(path: &Path) -> Store {
    seed_screener_duckdb(path);
    Store::open_with_threads(path, 1).unwrap()
}

pub fn seed_market_store(dest: &Path, market: &super::krx::KrxMarket) {
    use domain::{ListingRow, Ohlcv, Price, StockCode, Volume};
    use server::kiwoom::wire::MillionWon;
    use server::screener::store::{DayBar, Write};

    seed_screener_duckdb(dest);
    let store = Store::open_with_threads(dest, 1).unwrap();
    let rows: Vec<ListingRow> = market
        .stocks
        .iter()
        .map(|s| ListingRow {
            code: s.code.clone(),
            name: s.name.clone(),
            market_code: s.market_code.clone(),
            company_class_name: s.company_class_name.clone(),
            nxt_enable: "N".into(),
            reg_day: s.reg_day.yyyymmdd(),
            audit_info: s.audit_info.clone(),
            state: String::new(),
            list_count: s.listed_shares.map_or(String::new(), |shares| format!("{shares:016}")),
        })
        .collect();
    let directory = server::market_source::directory_of(&rows);
    store.replace_listing(directory.screener_listing()).unwrap();
    let today = *market.days.last().unwrap();
    store.extend_calendar(&market.days).unwrap();
    let index_days: Vec<(domain::KstDate, u64)> = market.days.iter().enumerate().map(|(i, &d)| (d, 250_000 + (i % 200) as u64 * 150)).collect();
    store.write_index_days("001", &index_days).unwrap();
    store.write_index_days("101", &index_days).unwrap();
    let writes: Vec<Write> = market
        .stocks
        .iter()
        .filter(|s| s.daily == super::krx::DailyAnswer::Bars && s.reg_day <= today)
        .map(|s| {
            let code = StockCode::parse(&s.code).unwrap();
            let bars: Vec<DayBar> = s
                .bars
                .iter()
                .filter(|b| b.day <= today && b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0)
                .map(|b| DayBar {
                    day: b.day,
                    ohlcv: Ohlcv::try_new(
                        Price::from_centi(b.open * 100).unwrap(),
                        Price::from_centi(b.high * 100).unwrap(),
                        Price::from_centi(b.low * 100).unwrap(),
                        Price::from_centi(b.close * 100).unwrap(),
                        Volume(b.volume),
                    )
                    .unwrap(),
                    traded: MillionWon(b.traded_million_won),
                })
                .collect();
            Write::Extend { code, bars, reached_origin: true }
        })
        .collect();
    store.write(&writes).unwrap();
    store.set_last_day(today).unwrap();
}
