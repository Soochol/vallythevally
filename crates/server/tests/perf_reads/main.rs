#[path = "../common/mod.rs"]
mod common;

mod broker_feeds;
mod broker_tape;
mod collected;
mod collector;
mod documents;
mod etf;
mod financials;
mod index_members;
mod intraday;
mod investors;
mod live_day;
mod logos;
mod logs;
mod market;
mod measure;
mod micro_summaries;
mod overview;
mod reasons;
mod replay_day;
mod scene;
mod shared_boards;
mod stored_days;
#[path = "../support/brief_writer.rs"]
mod brief_writer;
#[path = "../support/story_writer.rs"]
mod story_writer;
mod table;

use std::panic::AssertUnwindSafe;
use std::time::{Duration, Instant};

use futures::FutureExt;
use serde_json::json;

const SELECTION_ENV: &str = "VALLY_PERF_READS";

#[tokio::test]
#[ignore = "python3 scripts/perf.py run sweep-read- 로 잰다"]
async fn perf_reads() {
    let reads = table::selected(&std::env::var(SELECTION_ENV).unwrap_or_default());
    let logs = logs::Logs::from_server_workers();
    let started = Instant::now();
    let seed = scene::seeded();
    println!("PERF_SEED {:.0}ms {}", milliseconds(started.elapsed()), seed.display());
    let mut failures = Vec::new();
    let mut spawn_shown = false;
    for (id, read) in &reads {
        let outcome = AssertUnwindSafe(measure::measure(&seed, read, &logs)).catch_unwind().await.unwrap_or_else(|panic| Err(message_of(panic)));
        match outcome {
            Ok(sample) => {
                if !spawn_shown {
                    println!("PERF_SPAWN {:.0}ms", milliseconds(sample.spawned));
                    spawn_shown = true;
                }
                for (phase, time) in [("first", sample.first), ("again", sample.again)] {
                    println!("PERF_READ {}", json!({"id": format!("sweep-read-{id}-{phase}"), "ms": milliseconds(time)}));
                }
            }
            Err(failure) => {
                println!("PERF_FAILED {id}: {failure}");
                failures.push(format!("{id}: {failure}"));
            }
        }
    }
    println!("PERF_TOTAL {:.0}ms", milliseconds(started.elapsed()));
    assert!(failures.is_empty(), "재지 못한 조회 {}개\n{}", failures.len(), failures.join("\n"));
}

fn milliseconds(time: Duration) -> f64 {
    (time.as_secs_f64() * 1_000_000.0).round() / 1_000.0
}

fn message_of(panic: Box<dyn std::any::Any + Send>) -> String {
    panic.downcast_ref::<String>().cloned().or_else(|| panic.downcast_ref::<&str>().map(|text| (*text).to_owned())).unwrap_or_else(|| "알 수 없는 오류".to_owned())
}
