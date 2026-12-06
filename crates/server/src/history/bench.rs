use std::hint::black_box;
use std::time::{Duration, Instant};

use domain::{Feed, KstDate, StockCode, Venue};

use super::codec::synthetic_tick_day;
use super::{DataKind, FillBound, HistoryWriter, MinuteDay, MinuteVenue, Series, SeriesRead};

fn summarize_ms(samples: &mut [Duration]) -> (f64, f64, f64) {
    samples.sort();
    let median = samples[samples.len() / 2].as_secs_f64() * 1_000.0;
    let min = samples[0].as_secs_f64() * 1_000.0;
    let max = samples[samples.len() - 1].as_secs_f64() * 1_000.0;
    (median, min, max)
}

#[tokio::test]
#[ignore]
async fn perf_500_symbols_245_days_and_4330_symbols_1_day() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history-perf-v2.db");
    let writer = HistoryWriter::open(&path).await.unwrap();

    let symbol_count = 500usize;
    let day_count = 245usize;
    let symbols: Vec<StockCode> = (0..symbol_count).map(|i| StockCode::parse(&format!("{i:06}")).unwrap()).collect();
    let mut days = Vec::with_capacity(day_count);
    let mut cursor = KstDate::new(2025, 11, 3).unwrap();
    while days.len() < day_count {
        if !matches!(cursor.weekday(), domain::Weekday::Sat | domain::Weekday::Sun) {
            days.push(cursor);
        }
        cursor = cursor.add_days(1);
    }
    let first_day = *days.first().unwrap();
    let last_day = *days.last().unwrap();

    let insert_start = Instant::now();
    let mut total_bars = 0usize;
    for chunk in symbols.chunks(25) {
        let mut owned: Vec<(Feed, Vec<MinuteDay>)> = Vec::with_capacity(chunk.len());
        for (offset, &sym) in chunk.iter().enumerate() {
            let sym_id: u64 = sym.as_str().parse().unwrap();
            let mut sym_days = Vec::with_capacity(day_count);
            for (day_idx, &day) in days.iter().enumerate() {
                let seed = sym_id * 1_000 + day_idx as u64 + offset as u64 + 1;
                let md = synthetic_tick_day(day, seed, 280);
                total_bars += md.bars().len();
                sym_days.push(md);
            }
            owned.push((Feed::Stock(sym, Venue::Krx), sym_days));
        }
        let batch: Vec<(Feed, &[MinuteDay])> = owned.iter().map(|(f, d)| (*f, d.as_slice())).collect();
        writer.put_minute_days_batch(&batch).await.unwrap();
        for &(feed, _) in &batch {
            writer
                .extend_fill(Series::Minute(feed), FillBound { filled_from: first_day, earliest: Some(first_day) })
                .await
                .unwrap();
        }
    }
    writer.advance_seal(DataKind::Minute, last_day).await.unwrap();
    let insert_elapsed = insert_start.elapsed();

    let total_encoded_bytes: i64 = sqlx::query_scalar("SELECT SUM(LENGTH(body)) FROM minute_days")
        .fetch_one(&writer.write)
        .await
        .unwrap();
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&writer.write).await.unwrap();
    let db_bytes = std::fs::metadata(&path).unwrap().len();
    let reader = writer.reader();
    let target_feed = Feed::Stock(StockCode::parse("000250").unwrap(), Venue::Krx);

    let _ = black_box(reader.minute_days_newest_first(target_feed, last_day, 245).await.unwrap());
    let _ = black_box(reader.minute_day_all(MinuteVenue::Krx, last_day).await.unwrap());

    let runs = 11usize;
    let mut read_3d = Vec::with_capacity(runs);
    let mut read_143d = Vec::with_capacity(runs);
    let mut read_245d = Vec::with_capacity(runs);
    let mut read_all_500 = Vec::with_capacity(runs);

    for _ in 0..runs {
        let t0 = Instant::now();
        let r3 = reader.minute_days_newest_first(target_feed, last_day, 3).await.unwrap();
        read_3d.push(t0.elapsed());
        let SeriesRead::History { rows, .. } = r3 else { panic!("expected History") };
        assert_eq!(rows.len(), 3);
        let _ = black_box(rows.iter().map(|m| m.bars().len()).sum::<usize>());

        let t1 = Instant::now();
        let r143 = reader.minute_days_newest_first(target_feed, last_day, 143).await.unwrap();
        read_143d.push(t1.elapsed());
        let SeriesRead::History { rows, .. } = r143 else { panic!("expected History") };
        assert_eq!(rows.len(), 143);
        let _ = black_box(rows.iter().map(|m| m.bars().len()).sum::<usize>());

        let t2 = Instant::now();
        let r245 = reader.minute_days_newest_first(target_feed, last_day, 245).await.unwrap();
        read_245d.push(t2.elapsed());
        let SeriesRead::History { rows, .. } = r245 else { panic!("expected History") };
        assert_eq!(rows.len(), 245);
        let _ = black_box(rows.iter().map(|m| m.bars().len()).sum::<usize>());

        let t3 = Instant::now();
        let all = reader.minute_day_all(MinuteVenue::Krx, last_day).await.unwrap().unwrap();
        read_all_500.push(t3.elapsed());
        assert_eq!(all.len(), symbol_count);
        let _ = black_box(all.iter().map(|(_, m)| m.bars().len()).sum::<usize>());
    }

    let extra_count = 3_830usize;
    let extra_owned: Vec<(Feed, Vec<MinuteDay>)> = (symbol_count..(symbol_count + extra_count))
        .map(|i| {
            let sym = StockCode::parse(&format!("{i:06}")).unwrap();
            let md = synthetic_tick_day(last_day, i as u64 * 1_000 + 999, 280);
            (Feed::Stock(sym, Venue::Krx), vec![md])
        })
        .collect();
    for chunk in extra_owned.chunks(250) {
        let batch: Vec<(Feed, &[MinuteDay])> = chunk.iter().map(|(f, d)| (*f, d.as_slice())).collect();
        writer.put_minute_days_batch(&batch).await.unwrap();
        let fills: Vec<(Series, FillBound)> = batch
            .iter()
            .map(|&(feed, _)| (Series::Minute(feed), FillBound { filled_from: first_day, earliest: Some(first_day) }))
            .collect();
        writer.extend_fill_batch(&fills).await.unwrap();
    }
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&writer.write).await.unwrap();
    let _ = black_box(reader.minute_day_all(MinuteVenue::Krx, last_day).await.unwrap().unwrap());

    let mut read_all_4330 = Vec::with_capacity(runs);
    for _ in 0..runs {
        let t4 = Instant::now();
        let all = reader.minute_day_all(MinuteVenue::Krx, last_day).await.unwrap().unwrap();
        read_all_4330.push(t4.elapsed());
        assert_eq!(all.len(), symbol_count + extra_count);
        let _ = black_box(all.iter().map(|(_, m)| m.bars().len()).sum::<usize>());
    }

    let (m3, min3, max3) = summarize_ms(&mut read_3d);
    let (m143, min143, max143) = summarize_ms(&mut read_143d);
    let (m245, min245, max245) = summarize_ms(&mut read_245d);
    let (m500, min500, max500) = summarize_ms(&mut read_all_500);
    let (m4330, min4330, max4330) = summarize_ms(&mut read_all_4330);

    println!(
        "history v2 perf: symbols={symbol_count} days={day_count} total_bars={total_bars} insert={:.2}s db_mb={:.2} payload_bytes_per_bar={:.2} db_bytes_per_bar={:.2}",
        insert_elapsed.as_secs_f64(),
        db_bytes as f64 / (1024.0 * 1024.0),
        total_encoded_bytes as f64 / total_bars as f64,
        db_bytes as f64 / total_bars as f64,
    );
    println!("   1sym   3d: v2={m3:.2}ms (min={min3:.2}ms max={max3:.2}ms) | v1=0.25ms");
    println!("   1sym 143d: v2={m143:.2}ms (min={min143:.2}ms max={max143:.2}ms) | v1=2.49ms | target<=5.00ms");
    println!("   1sym 245d: v2={m245:.2}ms (min={min245:.2}ms max={max245:.2}ms) | v1=4.61ms");
    println!(" 500sym   1d: v2={m500:.2}ms (min={min500:.2}ms max={max500:.2}ms) | v1=12.58ms");
    println!("4330sym   1d: v2={m4330:.2}ms (min={min4330:.2}ms max={max4330:.2}ms) | target<=40.00ms");
}
