use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use arrow_array::{Int32Array, Int64Array, RecordBatch, StringArray};
use arrow_schema::{DataType, Field, Schema};
use parquet::arrow::ArrowWriter;
use parquet::basic::{Compression, Encoding, ZstdLevel};
use parquet::file::metadata::KeyValue;
use parquet::file::properties::WriterProperties;
use parquet::schema::types::ColumnPath;
use server::shared_data::micro_minutes::{
    self, BrokerMinuteSummary, ColumnType, FORMAT_VERSION, METADATA_BUCKET, METADATA_BUCKETS, METADATA_FORMAT_VERSION, MicroMinuteRow,
    ProgramMinuteSummary, SCHEMA_COLUMNS, TickMinuteSummary,
};

use super::super::merge::{ROW_GROUP_ROWS, into_io};

const PARQUET_ZSTD_LEVEL: i32 = 3;
const FLAG_HAS_PROGRAM: u8 = 1 << 0;
const FLAG_HAS_BROKER: u8 = 1 << 1;
const FLAG_HAS_FOREIGN_EST: u8 = 1 << 2;

pub(super) struct BucketWriteResult {
    pub stocks: usize,
    pub rows: u64,
    pub bytes: u64,
}

pub(super) fn spill_file_path(spill_dir: &Path, worker_id: usize, out_bucket: usize) -> PathBuf {
    spill_dir.join(format!("w{worker_id}-{out_bucket:03}.bin"))
}

pub(super) fn append_spill_rows(path: &Path, rows: &[MicroMinuteRow]) -> io::Result<()> {
    let file = OpenOptions::new().create(true).append(true).open(path)?;
    let mut writer = BufWriter::new(file);
    for row in rows {
        let symbol_bytes = row.symbol.as_bytes();
        let len = u16::try_from(symbol_bytes.len()).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "종목 코드가 너무 길다"))?;
        writer.write_all(&len.to_le_bytes())?;
        writer.write_all(symbol_bytes)?;
        writer.write_all(&row.minute.to_le_bytes())?;
        writer.write_all(&row.tick.trades.to_le_bytes())?;
        writer.write_all(&row.tick.buy_volume.to_le_bytes())?;
        writer.write_all(&row.tick.sell_volume.to_le_bytes())?;
        writer.write_all(&row.tick.total_traded_won.to_le_bytes())?;
        writer.write_all(&row.tick.whale_net_won.to_le_bytes())?;
        writer.write_all(&row.tick.large_net_won.to_le_bytes())?;
        writer.write_all(&row.tick.mid_net_won.to_le_bytes())?;
        writer.write_all(&row.tick.retail_net_won.to_le_bytes())?;

        let mut flags = 0u8;
        if row.program.is_some() {
            flags |= FLAG_HAS_PROGRAM;
        }
        if let Some(broker) = row.broker {
            flags |= FLAG_HAS_BROKER;
            if broker.foreign_est_net_qty.is_some() {
                flags |= FLAG_HAS_FOREIGN_EST;
            }
        }
        writer.write_all(&[flags])?;
        if let Some(program) = row.program {
            writer.write_all(&program.net_buy_qty.to_le_bytes())?;
            writer.write_all(&program.net_buy_million_won.to_le_bytes())?;
            writer.write_all(&program.buy_million_won.to_le_bytes())?;
            writer.write_all(&program.sell_million_won.to_le_bytes())?;
        }
        if let Some(broker) = row.broker {
            writer.write_all(&broker.top5_foreign_net_qty.to_le_bytes())?;
            if let Some(est) = broker.foreign_est_net_qty {
                writer.write_all(&est.to_le_bytes())?;
            }
        }
    }
    writer.flush()
}

pub(super) fn finalize_output_bucket(
    spill_dir: &Path,
    scan_workers: usize,
    tmp_dir: &Path,
    out_bucket: usize,
    output_buckets: usize,
    on_bucket_written: &(impl Fn(usize) -> io::Result<()> + Sync),
) -> io::Result<Option<BucketWriteResult>> {
    let mut rows = Vec::new();
    for worker_id in 0..scan_workers {
        let spill_path = spill_file_path(spill_dir, worker_id, out_bucket);
        read_spill_rows(&spill_path, &mut rows)?;
        let _ = fs::remove_file(&spill_path);
    }
    if rows.is_empty() {
        return Ok(None);
    }
    rows.sort_unstable_by(|left, right| left.symbol.cmp(&right.symbol).then_with(|| left.minute.cmp(&right.minute)));

    let mut stocks = 0usize;
    let mut last_symbol: Option<&str> = None;
    let mut last_minute: Option<i32> = None;
    for row in &rows {
        if last_symbol == Some(row.symbol.as_str()) {
            if last_minute == Some(row.minute) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("중복된 분 요약 행이 있다: {} {}분", row.symbol, row.minute),
                ));
            }
        } else {
            stocks += 1;
            last_symbol = Some(row.symbol.as_str());
        }
        last_minute = Some(row.minute);
    }

    let path = tmp_dir.join(micro_minutes::bucket_file_name(out_bucket));
    let bytes = write_bucket_parquet(&path, &rows, out_bucket, output_buckets)?;
    on_bucket_written(out_bucket)?;
    Ok(Some(BucketWriteResult { stocks, rows: rows.len() as u64, bytes }))
}

fn read_spill_rows(path: &Path, out: &mut Vec<MicroMinuteRow>) -> io::Result<()> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let mut reader = BufReader::new(file);
    loop {
        if reader.fill_buf()?.is_empty() {
            return Ok(());
        }
        let mut len_buf = [0u8; 2];
        reader.read_exact(&mut len_buf)?;
        let len = usize::from(u16::from_le_bytes(len_buf));
        let mut symbol_buf = vec![0u8; len];
        reader.read_exact(&mut symbol_buf)?;
        let symbol = String::from_utf8(symbol_buf).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        let minute = read_i32(&mut reader)?;
        let tick = TickMinuteSummary {
            trades: read_i64(&mut reader)?,
            buy_volume: read_i64(&mut reader)?,
            sell_volume: read_i64(&mut reader)?,
            total_traded_won: read_i64(&mut reader)?,
            whale_net_won: read_i64(&mut reader)?,
            large_net_won: read_i64(&mut reader)?,
            mid_net_won: read_i64(&mut reader)?,
            retail_net_won: read_i64(&mut reader)?,
        };
        let mut flag_buf = [0u8; 1];
        reader.read_exact(&mut flag_buf)?;
        let flags = flag_buf[0];

        let program = if flags & FLAG_HAS_PROGRAM != 0 {
            Some(ProgramMinuteSummary {
                net_buy_qty: read_i64(&mut reader)?,
                net_buy_million_won: read_i64(&mut reader)?,
                buy_million_won: read_i64(&mut reader)?,
                sell_million_won: read_i64(&mut reader)?,
            })
        } else {
            None
        };
        let broker = if flags & FLAG_HAS_BROKER != 0 {
            let top5_foreign_net_qty = read_i64(&mut reader)?;
            let foreign_est_net_qty = if flags & FLAG_HAS_FOREIGN_EST != 0 { Some(read_i64(&mut reader)?) } else { None };
            Some(BrokerMinuteSummary { foreign_est_net_qty, top5_foreign_net_qty })
        } else {
            None
        };

        out.push(MicroMinuteRow { symbol, minute, tick, program, broker });
    }
}

fn read_i32(reader: &mut impl Read) -> io::Result<i32> {
    let mut buf = [0u8; 4];
    reader.read_exact(&mut buf)?;
    Ok(i32::from_le_bytes(buf))
}

fn read_i64(reader: &mut impl Read) -> io::Result<i64> {
    let mut buf = [0u8; 8];
    reader.read_exact(&mut buf)?;
    Ok(i64::from_le_bytes(buf))
}

fn arrow_schema() -> Arc<Schema> {
    let fields: Vec<Field> = SCHEMA_COLUMNS
        .iter()
        .map(|spec| {
            let data_type = match spec.data_type {
                ColumnType::Utf8 => DataType::Utf8,
                ColumnType::Int32 => DataType::Int32,
                ColumnType::Int64 => DataType::Int64,
            };
            Field::new(spec.name, data_type, spec.nullable)
        })
        .collect();
    Arc::new(Schema::new(fields))
}

fn write_bucket_parquet(path: &Path, rows: &[MicroMinuteRow], bucket: usize, buckets: usize) -> io::Result<u64> {
    let schema = arrow_schema();
    let mut properties = WriterProperties::builder()
        .set_compression(Compression::ZSTD(ZstdLevel::try_new(PARQUET_ZSTD_LEVEL).expect("zstd 수준이 맞다")))
        .set_max_row_group_row_count(Some(ROW_GROUP_ROWS))
        .set_key_value_metadata(Some(vec![
            KeyValue::new(METADATA_FORMAT_VERSION.to_owned(), FORMAT_VERSION.to_string()),
            KeyValue::new(METADATA_BUCKET.to_owned(), bucket.to_string()),
            KeyValue::new(METADATA_BUCKETS.to_owned(), buckets.to_string()),
        ]));
    for spec in SCHEMA_COLUMNS.iter().filter(|spec| spec.delta_encoded) {
        let column = ColumnPath::from(spec.name);
        properties = properties
            .set_column_dictionary_enabled(column.clone(), false)
            .set_column_encoding(column, Encoding::DELTA_BINARY_PACKED);
    }

    let file = File::create(path)?;
    let mut writer = ArrowWriter::try_new(file, schema.clone(), Some(properties.build())).map_err(into_io)?;
    for chunk in rows.chunks(ROW_GROUP_ROWS) {
        let batch = build_record_batch(&schema, chunk)?;
        writer.write(&batch).map_err(into_io)?;
        writer.flush().map_err(into_io)?;
    }
    writer.close().map_err(into_io)?;
    Ok(fs::metadata(path)?.len())
}

fn build_record_batch(schema: &Arc<Schema>, rows: &[MicroMinuteRow]) -> io::Result<RecordBatch> {
    RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(StringArray::from_iter_values(rows.iter().map(|row| row.symbol.as_str()))),
            Arc::new(Int32Array::from_iter_values(rows.iter().map(|row| row.minute))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.tick.trades))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.tick.buy_volume))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.tick.sell_volume))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.tick.total_traded_won))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.tick.whale_net_won))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.tick.large_net_won))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.tick.mid_net_won))),
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|row| row.tick.retail_net_won))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.program.map(|p| p.net_buy_qty)))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.program.map(|p| p.net_buy_million_won)))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.program.map(|p| p.buy_million_won)))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.program.map(|p| p.sell_million_won)))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.broker.and_then(|b| b.foreign_est_net_qty)))),
            Arc::new(Int64Array::from_iter(rows.iter().map(|row| row.broker.map(|b| b.top5_foreign_net_qty)))),
        ],
    )
    .map_err(into_io)
}
