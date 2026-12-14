use std::env;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::value::RawValue;

use collector::raw_read::{RawContent, RawItem, read_file};
use collector::shared::live_tap::{TapParseMeasure, measure_tap_frames};

#[derive(Deserialize)]
struct RawEnvelopeLine<'a> {
    recv_ms: i64,
    #[serde(default, borrow)]
    msg: Option<&'a RawValue>,
}

fn load_frames_from(path: &Path, frames: &mut Vec<(i64, String)>) {
    let is_zst = path.extension().and_then(|ext| ext.to_str()) == Some("zst");
    if is_zst {
        for item in read_file(path.to_path_buf()) {
            if let RawItem::Record(record) = item
                && let RawContent::Frame(text) = record.content
            {
                frames.push((record.recv_ms, text));
            }
        }
        return;
    }

    let file = File::open(path).expect("표본 파일을 열지 못했습니다");
    let base_ms: i64 = 1_796_000_000_000;
    for (idx, line) in BufReader::new(file).lines().enumerate() {
        let line = line.expect("줄을 읽지 못했습니다");
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(raw) = serde_json::from_str::<RawEnvelopeLine<'_>>(trimmed)
            && let Some(msg) = raw.msg
        {
            frames.push((raw.recv_ms, msg.get().to_owned()));
        } else {
            frames.push((base_ms + idx as i64, trimmed.to_owned()));
        }
    }
}

fn main() {
    let mut runs = 3usize;
    let mut paths = Vec::new();
    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--runs" {
            if let Some(value) = args.next()
                && let Ok(parsed) = value.parse::<usize>()
            {
                runs = parsed.max(1);
            }
        } else {
            paths.push(PathBuf::from(arg));
        }
    }
    if paths.is_empty() {
        paths.push(PathBuf::from("crates/collector/tests/fixtures/tap_frames.jsonl"));
    }

    let mut owned = Vec::new();
    for path in &paths {
        load_frames_from(path, &mut owned);
    }
    let borrowed: Vec<(i64, &str)> = owned.iter().map(|(ts, text)| (*ts, text.as_str())).collect();

    let mut samples: Vec<TapParseMeasure> = (0..runs).map(|_| measure_tap_frames(&borrowed)).collect();
    samples.sort_by_key(TapParseMeasure::total_parse_ns);
    let median = samples[runs / 2];

    let a = median.parse_per_frame();
    let b = median.parse_ms_per_sec();
    let ns_per_frame = if median.frames_offered == 0 {
        0.0
    } else {
        median.total_parse_ns() as f64 / median.frames_offered as f64
    };
    let filter_ns_per_frame = if median.frames_offered == 0 {
        0.0
    } else {
        median.prefilter_ns as f64 / median.frames_offered as f64
    };

    for path in &paths {
        println!("file: {}", path.display());
    }
    println!("runs: {runs} (median)");
    println!("frames_offered: {}", median.frames_offered);
    println!("lane_parses: {}", median.lane_parses);
    println!("A (lane_parses / frames_offered): {a:.4}");
    println!("max_fps: {}", median.max_fps);
    println!(
        "prefilter_ms: {:.3} ({filter_ns_per_frame:.1} ns/frame)",
        median.prefilter_ns as f64 / 1_000_000.0
    );
    println!(
        "combined: {} parses, {:.3} ms",
        median.combined.parses,
        median.combined.elapsed_ns as f64 / 1_000_000.0
    );
    println!(
        "flow: {} parses, {:.3} ms",
        median.flow.parses,
        median.flow.elapsed_ns as f64 / 1_000_000.0
    );
    println!(
        "quotes: {} parses, {:.3} ms",
        median.quotes.parses,
        median.quotes.elapsed_ns as f64 / 1_000_000.0
    );
    println!(
        "micro: {} parses, {:.3} ms",
        median.micro.parses,
        median.micro.elapsed_ns as f64 / 1_000_000.0
    );
    println!(
        "total_parse_ms: {:.3} ({ns_per_frame:.1} ns/frame)",
        median.total_parse_ns() as f64 / 1_000_000.0
    );
    println!("B (ms/s at max_fps): {b:.4}");
    println!("3-R8d threshold (A >= 1.8 && B >= 50 ms/s): {}", a >= 1.8 && b >= 50.0);
}
