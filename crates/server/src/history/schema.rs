use domain::{Feed, KstDate, StockCode, Symbol, Venue};
use sqlx::SqliteConnection;

use super::types::{DataKind, HistoryError, InvestorSide, InvestorUnit, MinuteVenue, Series};

pub(super) const SCHEMA_VERSION: i64 = 2;
pub(super) const PREVIOUS_SCHEMA_VERSION: i64 = 1;
pub(super) const PAGE_SIZE: u32 = 16_384;
pub(super) const VENUE_NONE: i64 = 9;

pub(super) const UNSEALED_FLOORS_TABLE_SQL: &str = "CREATE TABLE unsealed_floors (
        kind INTEGER PRIMARY KEY CHECK (kind IN (0,1,2,3,4,5)),
        floor_day INTEGER NOT NULL CHECK (floor_day BETWEEN 19000101 AND 99991231)
    )";

const MIN_DAY_INT: i64 = 19_000_101;
const MAX_DAY_INT: i64 = 99_991_231;

pub(super) const SCHEMA_STATEMENTS: &[&str] = &[
    "CREATE TABLE minute_days (
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL CHECK (venue IN (0,1,2,3)),
        day INTEGER NOT NULL CHECK (day BETWEEN 19000101 AND 99991231),
        bars INTEGER NOT NULL CHECK (bars BETWEEN 1 AND 1440),
        body BLOB NOT NULL,
        PRIMARY KEY (symbol, venue, day)
    ) WITHOUT ROWID",
    "CREATE INDEX idx_minute_days_venue_day ON minute_days (venue, day)",
    "CREATE TABLE daily_bars (
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL CHECK (venue IN (0,1,2,3)),
        day INTEGER NOT NULL CHECK (day BETWEEN 19000101 AND 99991231),
        open INTEGER NOT NULL,
        high INTEGER NOT NULL,
        low INTEGER NOT NULL,
        close INTEGER NOT NULL,
        volume INTEGER NOT NULL,
        traded_won INTEGER,
        CHECK (low > 0 AND low <= open AND low <= close AND open <= high AND close <= high),
        PRIMARY KEY (symbol, venue, day)
    ) WITHOUT ROWID",
    "CREATE TABLE investor_days (
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL CHECK (venue IN (0,1,2)),
        day INTEGER NOT NULL CHECK (day BETWEEN 19000101 AND 99991231),
        side INTEGER NOT NULL CHECK (side IN (1,2)),
        unit INTEGER NOT NULL CHECK (unit IN (1,2)),
        individual INTEGER,
        foreign_ INTEGER,
        institution INTEGER,
        fin_invest INTEGER,
        insurance INTEGER,
        trust INTEGER,
        etc_fin INTEGER,
        bank INTEGER,
        pension INTEGER,
        private_fund INTEGER,
        nation INTEGER,
        etc_corp INTEGER,
        domestic_foreign INTEGER,
        PRIMARY KEY (symbol, venue, day, side, unit)
    ) WITHOUT ROWID",
    "CREATE TABLE program_days (
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL CHECK (venue IN (0,1,2)),
        day INTEGER NOT NULL CHECK (day BETWEEN 19000101 AND 99991231),
        buy_qty INTEGER,
        sell_qty INTEGER,
        buy_won INTEGER,
        sell_won INTEGER,
        PRIMARY KEY (symbol, venue, day)
    ) WITHOUT ROWID",
    "CREATE TABLE foreign_days (
        symbol TEXT NOT NULL,
        day INTEGER NOT NULL CHECK (day BETWEEN 19000101 AND 99991231),
        shares INTEGER NOT NULL CHECK (shares >= 0),
        weight_bp INTEGER NOT NULL CHECK (weight_bp BETWEEN 0 AND 10000),
        PRIMARY KEY (symbol, day)
    ) WITHOUT ROWID",
    "CREATE TABLE credit_days (
        symbol TEXT NOT NULL,
        day INTEGER NOT NULL CHECK (day BETWEEN 19000101 AND 99991231),
        balance_bp INTEGER NOT NULL CHECK (balance_bp BETWEEN 0 AND 10000),
        PRIMARY KEY (symbol, day)
    ) WITHOUT ROWID",
    "CREATE TABLE seals (
        kind INTEGER PRIMARY KEY CHECK (kind IN (0,1,2,3,4,5)),
        sealed_through INTEGER NOT NULL CHECK (sealed_through BETWEEN 19000101 AND 99991231)
    )",
    UNSEALED_FLOORS_TABLE_SQL,
    "CREATE TABLE fill_progress (
        kind INTEGER NOT NULL CHECK (kind IN (0,1,2,3,4,5)),
        symbol TEXT NOT NULL,
        venue INTEGER NOT NULL,
        filled_from INTEGER NOT NULL CHECK (filled_from BETWEEN 19000101 AND 99991231),
        earliest INTEGER CHECK (earliest BETWEEN 19000101 AND 99991231),
        CHECK ((kind IN (4,5) AND venue = 9) OR (kind IN (0,1) AND venue IN (0,1,2,3)) OR (kind IN (2,3) AND venue IN (0,1,2))),
        PRIMARY KEY (kind, symbol, venue)
    ) WITHOUT ROWID",
    "CREATE TABLE adjustment_events (
        symbol TEXT NOT NULL,
        day INTEGER NOT NULL CHECK (day BETWEEN 19000101 AND 99991231),
        ratio_num INTEGER NOT NULL CHECK (ratio_num > 0),
        ratio_den INTEGER NOT NULL CHECK (ratio_den > 0),
        found_on INTEGER NOT NULL CHECK (found_on BETWEEN 19000101 AND 99991231),
        rebuilt_on INTEGER CHECK (rebuilt_on BETWEEN 19000101 AND 99991231),
        PRIMARY KEY (symbol, day)
    ) WITHOUT ROWID",
    "CREATE INDEX adjustment_events_pending ON adjustment_events (symbol) WHERE rebuilt_on IS NULL",
    "CREATE TABLE store_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        schema_version INTEGER NOT NULL
    )",
];

const EXPECTED_TABLES_V1: &[(&str, &[&str])] = &[
    ("minute_days", &["symbol", "venue", "day", "bars", "body"]),
    ("daily_bars", &["symbol", "venue", "day", "open", "high", "low", "close", "volume", "traded_won"]),
    (
        "investor_days",
        &[
            "symbol",
            "venue",
            "day",
            "side",
            "unit",
            "individual",
            "foreign_",
            "institution",
            "fin_invest",
            "insurance",
            "trust",
            "etc_fin",
            "bank",
            "pension",
            "private_fund",
            "nation",
            "etc_corp",
            "domestic_foreign",
        ],
    ),
    ("program_days", &["symbol", "venue", "day", "buy_qty", "sell_qty", "buy_won", "sell_won"]),
    ("foreign_days", &["symbol", "day", "shares", "weight_bp"]),
    ("credit_days", &["symbol", "day", "balance_bp"]),
    ("seals", &["kind", "sealed_through"]),
    ("fill_progress", &["kind", "symbol", "venue", "filled_from", "earliest"]),
    ("adjustment_events", &["symbol", "day", "ratio_num", "ratio_den", "found_on", "rebuilt_on"]),
    ("store_meta", &["id", "schema_version"]),
];

const EXPECTED_TABLES_V2_EXTRA: &[(&str, &[&str])] = &[("unsealed_floors", &["kind", "floor_day"])];

const EXPECTED_INDEXES: &[&str] = &["idx_minute_days_venue_day", "adjustment_events_pending"];

pub(super) fn day_to_int(date: KstDate) -> Result<i64, HistoryError> {
    let year = date.year();
    if !(1900..=9999).contains(&year) {
        return Err(HistoryError::DayOutOfRange(date));
    }
    Ok(i64::from(year) * 10_000 + i64::from(date.month()) * 100 + i64::from(date.day()))
}

pub(super) fn int_to_day(value: i64, field: &'static str) -> Result<KstDate, HistoryError> {
    if !(MIN_DAY_INT..=MAX_DAY_INT).contains(&value) {
        return Err(HistoryError::Corrupt(format!("invalid {field} date: {value}")));
    }
    let year = i32::try_from(value / 10_000)
        .map_err(|_| HistoryError::Corrupt(format!("invalid {field} year: {value}")))?;
    let month = u8::try_from((value / 100) % 100)
        .map_err(|_| HistoryError::Corrupt(format!("invalid {field} month: {value}")))?;
    let day = u8::try_from(value % 100)
        .map_err(|_| HistoryError::Corrupt(format!("invalid {field} day: {value}")))?;
    KstDate::new(year, month, day).ok_or_else(|| HistoryError::Corrupt(format!("invalid {field} calendar date: {value}")))
}

pub(super) const fn kind_to_int(kind: DataKind) -> i64 {
    match kind {
        DataKind::Minute => 0,
        DataKind::Daily => 1,
        DataKind::Investor => 2,
        DataKind::Program => 3,
        DataKind::ForeignHolding => 4,
        DataKind::Credit => 5,
    }
}

pub(super) fn int_to_kind(value: i64) -> Result<DataKind, HistoryError> {
    match value {
        0 => Ok(DataKind::Minute),
        1 => Ok(DataKind::Daily),
        2 => Ok(DataKind::Investor),
        3 => Ok(DataKind::Program),
        4 => Ok(DataKind::ForeignHolding),
        5 => Ok(DataKind::Credit),
        _ => Err(HistoryError::Corrupt(format!("invalid data kind: {value}"))),
    }
}

pub(super) const fn venue_to_int(venue: Venue) -> i64 {
    match venue {
        Venue::Krx => 0,
        Venue::Nxt => 1,
        Venue::Combined => 2,
    }
}

pub(super) fn int_to_venue(value: i64) -> Result<Venue, HistoryError> {
    match value {
        0 => Ok(Venue::Krx),
        1 => Ok(Venue::Nxt),
        2 => Ok(Venue::Combined),
        _ => Err(HistoryError::Corrupt(format!("invalid stock venue: {value}"))),
    }
}

pub(super) const fn minute_venue_to_int(venue: MinuteVenue) -> i64 {
    match venue {
        MinuteVenue::Krx => 0,
        MinuteVenue::Nxt => 1,
        MinuteVenue::Combined => 2,
        MinuteVenue::Index => 3,
    }
}

pub(super) fn feed_key(feed: Feed) -> (String, i64) {
    match feed {
        Feed::Stock(code, venue) => (code.as_str().to_owned(), venue_to_int(venue)),
        Feed::Index(code) => (Symbol::Index(code).as_wire(), 3),
    }
}

pub(super) fn parse_stock_code(symbol: &str) -> Result<StockCode, HistoryError> {
    StockCode::parse(symbol).map_err(|_| HistoryError::Corrupt(format!("invalid stock code: {symbol}")))
}

pub(super) fn parse_feed(symbol: &str, venue: i64) -> Result<Feed, HistoryError> {
    match venue {
        0 => Ok(Feed::Stock(parse_stock_code(symbol)?, Venue::Krx)),
        1 => Ok(Feed::Stock(parse_stock_code(symbol)?, Venue::Nxt)),
        2 => Ok(Feed::Stock(parse_stock_code(symbol)?, Venue::Combined)),
        3 => match Symbol::parse(symbol) {
            Ok(Symbol::Index(code)) => Ok(Feed::Index(code)),
            _ => Err(HistoryError::Corrupt(format!("invalid index symbol: {symbol}"))),
        },
        _ => Err(HistoryError::Corrupt(format!("invalid minute/daily venue: {venue}"))),
    }
}

pub(super) fn series_key(series: Series) -> (i64, String, i64) {
    match series {
        Series::Minute(feed) => {
            let (symbol, venue) = feed_key(feed);
            (kind_to_int(DataKind::Minute), symbol, venue)
        }
        Series::Daily(feed) => {
            let (symbol, venue) = feed_key(feed);
            (kind_to_int(DataKind::Daily), symbol, venue)
        }
        Series::Investor(code, venue) => (kind_to_int(DataKind::Investor), code.as_str().to_owned(), venue_to_int(venue)),
        Series::Program(code, venue) => (kind_to_int(DataKind::Program), code.as_str().to_owned(), venue_to_int(venue)),
        Series::ForeignHolding(code) => (kind_to_int(DataKind::ForeignHolding), code.as_str().to_owned(), VENUE_NONE),
        Series::Credit(code) => (kind_to_int(DataKind::Credit), code.as_str().to_owned(), VENUE_NONE),
    }
}

pub(super) fn parse_series(kind_int: i64, symbol: &str, venue_int: i64) -> Result<Series, HistoryError> {
    match int_to_kind(kind_int)? {
        DataKind::Minute => Ok(Series::Minute(parse_feed(symbol, venue_int)?)),
        DataKind::Daily => Ok(Series::Daily(parse_feed(symbol, venue_int)?)),
        DataKind::Investor => Ok(Series::Investor(parse_stock_code(symbol)?, int_to_venue(venue_int)?)),
        DataKind::Program => Ok(Series::Program(parse_stock_code(symbol)?, int_to_venue(venue_int)?)),
        DataKind::ForeignHolding => {
            if venue_int != VENUE_NONE {
                return Err(HistoryError::Corrupt(format!("invalid foreign holding venue: {venue_int}")));
            }
            Ok(Series::ForeignHolding(parse_stock_code(symbol)?))
        }
        DataKind::Credit => {
            if venue_int != VENUE_NONE {
                return Err(HistoryError::Corrupt(format!("invalid credit venue: {venue_int}")));
            }
            Ok(Series::Credit(parse_stock_code(symbol)?))
        }
    }
}

pub(super) const fn side_to_int(side: InvestorSide) -> i64 {
    match side {
        InvestorSide::Buy => 1,
        InvestorSide::Sell => 2,
    }
}

pub(super) fn int_to_side(value: i64) -> Result<InvestorSide, HistoryError> {
    match value {
        1 => Ok(InvestorSide::Buy),
        2 => Ok(InvestorSide::Sell),
        _ => Err(HistoryError::Corrupt(format!("invalid investor side: {value}"))),
    }
}

pub(super) const fn unit_to_int(unit: InvestorUnit) -> i64 {
    match unit {
        InvestorUnit::Amount => 1,
        InvestorUnit::Quantity => 2,
    }
}

pub(super) fn int_to_unit(value: i64) -> Result<InvestorUnit, HistoryError> {
    match value {
        1 => Ok(InvestorUnit::Amount),
        2 => Ok(InvestorUnit::Quantity),
        _ => Err(HistoryError::Corrupt(format!("invalid investor unit: {value}"))),
    }
}

pub(super) fn u64_to_i64(value: u64, field: &'static str) -> Result<i64, HistoryError> {
    i64::try_from(value).map_err(|_| HistoryError::IntegerOutOfRange(field))
}

pub(super) fn opt_u64_to_i64(value: Option<u64>, field: &'static str) -> Result<Option<i64>, HistoryError> {
    value.map(|v| u64_to_i64(v, field)).transpose()
}

pub(super) fn i64_to_u64(value: i64, field: &'static str) -> Result<u64, HistoryError> {
    u64::try_from(value).map_err(|_| HistoryError::Corrupt(format!("negative integer in {field}: {value}")))
}

pub(super) fn opt_i64_to_u64(value: Option<i64>, field: &'static str) -> Result<Option<u64>, HistoryError> {
    value.map(|v| i64_to_u64(v, field)).transpose()
}

async fn table_columns(conn: &mut SqliteConnection, table: &str) -> Result<Vec<String>, HistoryError> {
    let is_table: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?)",
    )
    .bind(table)
    .fetch_one(&mut *conn)
    .await?;
    if !is_table {
        return Err(HistoryError::Corrupt(format!("missing table: {table}")));
    }
    Ok(sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid ASC")
        .bind(table)
        .fetch_all(&mut *conn)
        .await?)
}

async fn validate_tables(conn: &mut SqliteConnection, tables: &[(&str, &[&str])]) -> Result<(), HistoryError> {
    for &(table, expected_columns) in tables {
        let actual_columns = table_columns(conn, table).await?;
        let matches = actual_columns.len() == expected_columns.len()
            && actual_columns.iter().zip(expected_columns.iter()).all(|(a, &b)| a == b);
        if !matches {
            return Err(HistoryError::Corrupt(format!(
                "unexpected columns in {table}: found {actual_columns:?}, expected {expected_columns:?}"
            )));
        }
    }
    Ok(())
}

async fn read_schema_version(conn: &mut SqliteConnection) -> Result<i64, HistoryError> {
    let columns = table_columns(conn, "store_meta").await?;
    if !columns.iter().any(|column| column == "schema_version") {
        return Err(HistoryError::Corrupt(format!("unexpected columns in store_meta: found {columns:?}")));
    }
    let versions: Vec<Option<i64>> =
        sqlx::query_scalar("SELECT CASE WHEN typeof(schema_version) = 'integer' THEN schema_version END FROM store_meta")
            .fetch_all(&mut *conn)
            .await?;
    let [version] = versions.as_slice() else {
        return Err(HistoryError::Corrupt(format!(
            "store_meta must contain exactly 1 row, found {}",
            versions.len()
        )));
    };
    version.ok_or_else(|| HistoryError::Corrupt("store_meta.schema_version is not an integer".to_owned()))
}

pub(super) async fn validate_schema(conn: &mut SqliteConnection) -> Result<i64, HistoryError> {
    let version = read_schema_version(conn).await?;
    if version != SCHEMA_VERSION && version != PREVIOUS_SCHEMA_VERSION {
        return Err(HistoryError::UnsupportedSchemaVersion {
            found: version,
            expected: SCHEMA_VERSION,
        });
    }
    validate_tables(conn, EXPECTED_TABLES_V1).await?;
    if version == SCHEMA_VERSION {
        validate_tables(conn, EXPECTED_TABLES_V2_EXTRA).await?;
    }

    for &index in EXPECTED_INDEXES {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?)",
        )
        .bind(index)
        .fetch_one(&mut *conn)
        .await?;
        if !exists {
            return Err(HistoryError::Corrupt(format!("missing index: {index}")));
        }
    }

    Ok(version)
}
