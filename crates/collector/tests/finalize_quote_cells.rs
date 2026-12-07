use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use collector::calendar::Day;
use collector::finalize;
use collector::keys::KeyRole;
use collector::plan::{InputSummary, KeyShare, MARKET_TYPES, PlanFile, write_plan};
use collector::protocol::KeyName;
use collector::raw_write::{RawLine, RawWriter};
use domain::KstDate;
use serde_json::{Map, json};
use server::shared_data::{
    BookLevel, BookRow, ClosedMinutePeriod, ClosedQuotes, QuoteCell, QuoteColumnGroup, QuoteMinuteBuilder,
    aggregate_quote_day, closed_day_dir, closed_quote_path, extract_screener_day_quote_cells,
    read_closed_quote_day, read_closed_quote_day_columns, read_quote_day, write_closed_quotes,
};
use tempfile::{TempDir, tempdir};

const DATE: u32 = 20_261_124;
const BUSY: &str = "000010";
const KRX_ONLY: &str = "000020";
const SILENT: &str = "000030";

type Level = (i64, i64, i64);

#[derive(Clone)]
struct Quote {
    time: &'static str,
    asks: Vec<Level>,
    bids: Vec<Level>,
}

impl Quote {
    fn frame(&self, code: &str) -> String {
        let mut values = Map::new();
        values.insert("21".to_owned(), json!(self.time));
        for (price_fid, qty_fid, krx_fid, nxt_fid, levels, sign) in
            [(41usize, 61usize, 6044usize, 6066usize, &self.asks, "+"), (51, 71, 6054, 6076, &self.bids, "-")]
        {
            for (index, &(price, krx, nxt)) in levels.iter().enumerate() {
                values.insert((price_fid + index).to_string(), json!(format!("{sign}{price}")));
                values.insert((qty_fid + index).to_string(), json!((krx + nxt).to_string()));
                values.insert((krx_fid + index).to_string(), json!(krx.to_string()));
                values.insert((nxt_fid + index).to_string(), json!(nxt.to_string()));
            }
        }
        json!({"trnm": "REAL", "data": [{"type": "0D", "item": format!("{code}_AL"), "values": values}]}).to_string()
    }

    fn row(&self) -> BookRow {
        let side = |levels: &[Level]| {
            let mut filled = [BookLevel::default(); 10];
            for (slot, &(price, krx, nxt)) in filled.iter_mut().zip(levels) {
                *slot = BookLevel { price, combined: krx + nxt, krx, nxt };
            }
            filled
        };
        let part = |range: std::ops::Range<usize>| self.time[range].parse::<u32>().unwrap();
        BookRow { sec: part(0..2) * 3600 + part(2..4) * 60 + part(4..6), asks: side(&self.asks), bids: side(&self.bids) }
    }
}

fn wide(time: &'static str, best_ask: Level, best_bid: Level) -> Quote {
    Quote {
        time,
        asks: vec![best_ask, (10_200, 30, 1), (10_300, 40, 0), (10_400, 0, 600)],
        bids: vec![best_bid, (9_800, 20, 2), (9_700, 50, 0), (9_600, 0, 700)],
    }
}

fn busy_quotes() -> Vec<Quote> {
    vec![
        wide("090005", (10_100, 100, 400), (9_900, 10, 100)),
        wide("090031", (10_100, 20, 3_000), (9_900, 80, 100)),
        wide("090059", (10_110, 70, 80), (9_950, 90, 10)),
        wide("090101", (10_110, 70, 80), (9_950, 90, 10)),
        Quote { time: "090158", asks: vec![(10_100, 9_000, 0)], bids: vec![(9_900, 8_000, 0)] },
        wide("090410", (10_120, 150, 50), (9_960, 110, 20)),
        wide("160005", (10_500, 999, 0), (9_500, 888, 0)),
    ]
}

fn krx_only_quotes() -> Vec<Quote> {
    let levels = |base: i64, step: i64| (0..10).map(|index| (base + step * index, 11 + index, 0)).collect::<Vec<Level>>();
    vec![
        Quote { time: "091500", asks: levels(5_010, 10), bids: levels(5_000, -10) },
        Quote { time: "094510", asks: levels(5_110, 10), bids: levels(5_100, -10) },
    ]
}

fn folded(quotes: &[Quote]) -> Vec<server::shared_data::QuoteMinute> {
    let mut builders: BTreeMap<u16, QuoteMinuteBuilder> = BTreeMap::new();
    for row in quotes.iter().map(Quote::row) {
        builders.entry(row.minute()).or_insert_with(|| QuoteMinuteBuilder::new(row.minute())).take(&row);
    }
    builders.into_values().map(|builder| builder.finish().unwrap()).collect()
}

fn at_ms(date: u32, hour: u32, minute: u32, second: i64) -> i64 {
    Day::from_yyyymmdd(date).unwrap().unix_ms_at_kst(hour, minute) + second * 1000
}

fn key(name: &str) -> KeyName {
    KeyName::parse(name).unwrap()
}

fn prepared_day(data: &Path, date: u32) {
    let plan = PlanFile {
        format_version: 1,
        date,
        created_at: "2026-11-24T07:35:00+09:00".to_owned(),
        input: InputSummary { active_keys: 1, universe_replaced: None },
        keys: vec![KeyShare {
            name: key("collect-01"),
            role: KeyRole::Collecting,
            app_key_hash: "hash-collect-01".to_owned(),
            stocks: vec![BUSY.to_owned(), KRX_ONLY.to_owned(), SILENT.to_owned()],
            sector_codes: Vec::new(),
            market_types: MARKET_TYPES.to_vec(),
            rest_jobs: Vec::new(),
            load: 0,
        }],
        excluded: Vec::new(),
        excluded_sectors: Vec::new(),
        unregistered: Vec::new(),
        alerts: Vec::new(),
    };
    write_plan(data, &plan).unwrap();

    let mut writer = RawWriter::for_key(data, key("collect-01"));
    let base = at_ms(date, 9, 0, 0);
    let mut frame = |offset: i64, text: &str| writer.write(&RawLine::Frame { recv_ms: base + offset, text }).unwrap();
    frame(0, &json!({"trnm": "LOGIN", "return_code": 0}).to_string());
    frame(100, &json!({"trnm": "REG", "return_code": 0}).to_string());
    for (index, quote) in busy_quotes().iter().enumerate() {
        frame(1_000 + index as i64 * 100, &quote.frame(BUSY));
    }
    for (index, quote) in krx_only_quotes().iter().enumerate() {
        frame(3_000 + index as i64 * 100, &quote.frame(KRX_ONLY));
    }
    writer.close().unwrap();
}

struct Place {
    _folder: TempDir,
    data: PathBuf,
    shared: PathBuf,
}

fn place() -> Place {
    let folder = tempdir().unwrap();
    let (data, shared) = (folder.path().join("data"), folder.path().join("shared"));
    fs::create_dir_all(&data).unwrap();
    Place { _folder: folder, data, shared }
}

fn exit_text(code: ExitCode) -> String {
    format!("{code:?}")
}

fn success() -> String {
    exit_text(ExitCode::SUCCESS)
}

#[test]
fn finalize_publishes_all_seven_quote_cell_sidecars_with_selective_column_reads() {
    let place = place();
    prepared_day(&place.data, DATE);
    let args: Vec<String> = [
        "--data",
        &place.data.to_string_lossy(),
        "--date",
        &DATE.to_string(),
        "--buckets",
        "16",
        "--threads",
        "2",
        "--shared",
        &place.shared.to_string_lossy(),
    ]
    .map(str::to_owned)
    .to_vec();
    assert_eq!(exit_text(finalize::run(&args)), success());

    let date_text = DATE.to_string();
    let kst_date = KstDate::parse_yyyymmdd(&date_text).unwrap();
    let mut expected_cells: BTreeMap<String, BTreeMap<u16, QuoteCell>> = BTreeMap::new();
    for code in [BUSY, KRX_ONLY, SILENT] {
        let day = read_quote_day(&place.shared, &date_text, code).unwrap().unwrap();
        let stock_cells = extract_screener_day_quote_cells(&day.minutes);
        if !stock_cells.is_empty() {
            expected_cells.insert(code.to_owned(), stock_cells);
        }
    }
    assert_eq!(expected_cells.keys().cloned().collect::<Vec<_>>(), vec![BUSY, KRX_ONLY]);

    for period in ClosedMinutePeriod::ALL {
        let expected = aggregate_quote_day(kst_date, period, &expected_cells, 0);
        let all = read_closed_quote_day(&place.shared, kst_date, period).unwrap().unwrap();
        assert_eq!(all.symbols, expected.symbols);
        assert_eq!(all.offsets, expected.offsets);
        assert_eq!(all.minutes, expected.minutes);
        assert_eq!(all.peaks, expected.peaks);
        assert_eq!(all.totals, expected.totals);

        let peaks_only = read_closed_quote_day_columns(&place.shared, kst_date, period, QuoteColumnGroup::Peaks)
            .unwrap()
            .unwrap();
        assert_eq!(peaks_only.peaks, expected.peaks);
        assert_eq!(peaks_only.totals, None);

        let totals_only = read_closed_quote_day_columns(&place.shared, kst_date, period, QuoteColumnGroup::Totals)
            .unwrap()
            .unwrap();
        assert_eq!(totals_only.peaks, None);
        assert_eq!(totals_only.totals, expected.totals);
    }
}

fn write_closed_day_fixture(shared: &Path, date: u32) {
    let date_text = date.to_string();
    let day_dir = closed_day_dir(shared, &date_text);
    write_closed_quotes(&day_dir, &date_text, BUSY, &ClosedQuotes { minutes: folded(&busy_quotes()), gaps: Vec::new() }).unwrap();
    write_closed_quotes(&day_dir, &date_text, KRX_ONLY, &ClosedQuotes { minutes: folded(&krx_only_quotes()), gaps: Vec::new() }).unwrap();
    write_closed_quotes(&day_dir, &date_text, SILENT, &ClosedQuotes::default()).unwrap();
}

#[test]
fn backfill_cells_respects_per_period_retention_is_idempotent_repairs_missing_and_rebuilds_explicit_date() {
    let place = place();
    let days = [20_261_120u32, 20_261_121, 20_261_122, 20_261_123];
    for date in days {
        write_closed_day_fixture(&place.shared, date);
    }

    let backfill_all: Vec<String> = [
        "backfill-cells",
        "--shared",
        &place.shared.to_string_lossy(),
        "--threads",
        "2",
    ]
    .map(str::to_owned)
    .to_vec();
    assert_eq!(exit_text(collector::quotes::run(&backfill_all)), success());

    for (index, &date) in days.iter().enumerate() {
        let date_text = date.to_string();
        let has_m1 = closed_quote_path(&place.shared, &date_text, ClosedMinutePeriod::M1).is_file();
        assert_eq!(has_m1, index >= 2, "{date}");
        for period in ClosedMinutePeriod::ALL {
            if period == ClosedMinutePeriod::M1 {
                continue;
            }
            let kst = KstDate::parse_yyyymmdd(&date_text).unwrap();
            let loaded = read_closed_quote_day(&place.shared, kst, period).unwrap().unwrap();
            assert_eq!(loaded.symbols, vec![BUSY, KRX_ONLY]);
        }
    }

    let sentinel_path = closed_quote_path(&place.shared, &days[3].to_string(), ClosedMinutePeriod::M10);
    fs::write(&sentinel_path, b"sentinel-10m").unwrap();

    assert_eq!(exit_text(collector::quotes::run(&backfill_all)), success());
    assert_eq!(fs::read(&sentinel_path).unwrap(), b"sentinel-10m");

    let deleted_path = closed_quote_path(&place.shared, &days[2].to_string(), ClosedMinutePeriod::M5);
    fs::remove_file(&deleted_path).unwrap();
    assert_eq!(exit_text(collector::quotes::run(&backfill_all)), success());
    assert!(deleted_path.is_file());
    assert!(read_closed_quote_day(&place.shared, KstDate::parse_yyyymmdd(&days[2].to_string()).unwrap(), ClosedMinutePeriod::M5).unwrap().is_some());
    assert_eq!(fs::read(&sentinel_path).unwrap(), b"sentinel-10m");

    let mut rebuild_one = backfill_all.clone();
    rebuild_one.extend(["--date".to_owned(), days[3].to_string()]);
    assert_eq!(exit_text(collector::quotes::run(&rebuild_one)), success());
    let rebuilt = read_closed_quote_day(&place.shared, KstDate::parse_yyyymmdd(&days[3].to_string()).unwrap(), ClosedMinutePeriod::M10)
        .unwrap()
        .unwrap();
    assert_eq!(rebuilt.symbols, vec![BUSY, KRX_ONLY]);

    assert_eq!(
        exit_text(collector::quotes::run(&["backfill-cells".to_owned(), "--threads".to_owned(), "0".to_owned()])),
        exit_text(ExitCode::from(2))
    );
    assert_eq!(
        exit_text(collector::quotes::run(&["backfill-cells".to_owned(), "--date".to_owned(), "not-a-date".to_owned()])),
        exit_text(ExitCode::from(2))
    );
}

#[test]
fn backfill_cells_isolates_corrupt_day_without_blocking_healthy_days() {
    let place = place();
    let d1 = 20_261_120u32;
    let d2_corrupt = 20_261_121u32;
    let d3 = 20_261_122u32;

    write_closed_day_fixture(&place.shared, d1);
    let corrupt_dir = closed_day_dir(&place.shared, &d2_corrupt.to_string());
    fs::create_dir_all(&corrupt_dir).unwrap();
    fs::write(corrupt_dir.join(format!("{BUSY}.json.gz")), b"not-valid-gzip").unwrap();
    write_closed_day_fixture(&place.shared, d3);

    let args: Vec<String> = [
        "backfill-cells",
        "--shared",
        &place.shared.to_string_lossy(),
        "--threads",
        "2",
    ]
    .map(str::to_owned)
    .to_vec();
    assert_eq!(exit_text(collector::quotes::run(&args)), exit_text(ExitCode::FAILURE));

    assert!(closed_quote_path(&place.shared, &d1.to_string(), ClosedMinutePeriod::M3).is_file());
    assert!(!closed_quote_path(&place.shared, &d1.to_string(), ClosedMinutePeriod::M1).is_file());
    assert!(!closed_quote_path(&place.shared, &d2_corrupt.to_string(), ClosedMinutePeriod::M1).exists());
    assert!(!closed_quote_path(&place.shared, &d2_corrupt.to_string(), ClosedMinutePeriod::M3).exists());
    assert!(closed_quote_path(&place.shared, &d3.to_string(), ClosedMinutePeriod::M1).is_file());
    assert!(closed_quote_path(&place.shared, &d3.to_string(), ClosedMinutePeriod::M60).is_file());
}

#[test]
fn missing_closed_quote_days_recovers_missing_or_partial_quote_bin_files_and_respects_retention() {
    let place = place();
    prepared_day(&place.data, DATE);
    let args: Vec<String> = [
        "--data",
        &place.data.to_string_lossy(),
        "--date",
        &DATE.to_string(),
        "--buckets",
        "16",
        "--threads",
        "2",
        "--shared",
        &place.shared.to_string_lossy(),
    ]
    .map(str::to_owned)
    .to_vec();
    assert_eq!(exit_text(finalize::run(&args)), success());
    assert!(finalize::missing_closed_quote_days(&place.data, &place.shared).unwrap().is_empty());

    let date_text = DATE.to_string();
    for period in ClosedMinutePeriod::ALL {
        fs::remove_file(closed_quote_path(&place.shared, &date_text, period)).unwrap();
    }
    assert!(closed_day_dir(&place.shared, &date_text).is_dir());
    assert_eq!(finalize::missing_closed_quote_days(&place.data, &place.shared).unwrap(), vec![DATE]);

    finalize::fill_missing_closed_days(&place.data, &place.shared, 2).unwrap();
    assert!(finalize::missing_closed_quote_days(&place.data, &place.shared).unwrap().is_empty());
    for period in ClosedMinutePeriod::ALL {
        assert!(closed_quote_path(&place.shared, &date_text, period).is_file());
    }

    fs::remove_file(closed_quote_path(&place.shared, &date_text, ClosedMinutePeriod::M60)).unwrap();
    assert_eq!(finalize::missing_closed_quote_days(&place.data, &place.shared).unwrap(), vec![DATE]);

    finalize::fill_missing_closed_days(&place.data, &place.shared, 2).unwrap();
    assert!(finalize::missing_closed_quote_days(&place.data, &place.shared).unwrap().is_empty());

    for later in [DATE + 1, DATE + 2, DATE + 3] {
        prepared_day(&place.data, later);
        let later_args: Vec<String> = [
            "--data",
            &place.data.to_string_lossy(),
            "--date",
            &later.to_string(),
            "--buckets",
            "16",
            "--threads",
            "2",
            "--shared",
            &place.shared.to_string_lossy(),
        ]
        .map(str::to_owned)
        .to_vec();
        assert_eq!(exit_text(finalize::run(&later_args)), success());
    }
    fs::remove_file(closed_quote_path(&place.shared, &date_text, ClosedMinutePeriod::M1)).unwrap();
    assert!(finalize::missing_closed_quote_days(&place.data, &place.shared).unwrap().is_empty());
}
