use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::time::Duration;

use contract::serving::ServingPorts;
use tikk_server::compose::{LagHistogram, Runtimes, ServerSettings, StatusSampler, read_rss_kib};

fn runtimes(feed_threads: usize, blocking_threads: usize) -> Runtimes {
    let mut settings = ServerSettings::from_values(&Default::default()).unwrap();
    settings.feed_threads = std::num::NonZeroUsize::new(feed_threads).unwrap();
    settings.blocking_threads = std::num::NonZeroUsize::new(blocking_threads).unwrap();
    Runtimes::build(&settings).unwrap()
}

#[test]
fn an_empty_histogram_summarises_to_zeros_and_forgets_after_each_take() {
    let histogram = LagHistogram::default();
    assert_eq!(histogram.take().count, 0);
    histogram.record(Duration::from_millis(3));
    assert_eq!(histogram.take().count, 1);
    assert_eq!(histogram.take().count, 0);
}

#[test]
fn percentiles_come_from_bucket_bounds_and_never_exceed_the_maximum() {
    let histogram = LagHistogram::default();
    for _ in 0..98 {
        histogram.record(Duration::from_micros(100));
    }
    histogram.record(Duration::from_millis(30));
    histogram.record(Duration::from_millis(80));
    let summary = histogram.take();
    assert_eq!(summary.count, 100);
    assert_eq!(summary.p50, Duration::from_micros(250));
    assert_eq!(summary.p99, Duration::from_millis(50));
    assert_eq!(summary.max, Duration::from_millis(80));
}

#[test]
fn a_lag_beyond_the_last_bucket_reports_the_real_maximum() {
    let histogram = LagHistogram::default();
    histogram.record(Duration::from_millis(1500));
    let summary = histogram.take();
    assert_eq!((summary.p50, summary.p99, summary.max), (Duration::from_millis(1500), Duration::from_millis(1500), Duration::from_millis(1500)));
}

#[test]
fn rss_and_its_peak_are_read_from_the_proc_status_text() {
    assert_eq!(read_rss_kib("Name:\ttikk\nVmHWM:\t  4096 kB\nVmRSS:\t  2048 kB\n"), (2048, 4096));
    assert_eq!(read_rss_kib("Name:\ttikk\n"), (0, 0));
    let own = std::fs::read_to_string("/proc/self/status").unwrap();
    assert!(read_rss_kib(&own).0 > 0);
}

#[test]
fn a_starved_feed_runtime_shows_up_as_lag_and_busy_time_while_the_serve_runtime_stays_quiet() {
    let runtimes = runtimes(2, 8);
    let ports = ServingPorts::default();
    let mut sampler = runtimes.serve.block_on(async { StatusSampler::start(runtimes.serve.handle(), runtimes.feed.handle(), ports, Arc::new(AtomicU32::new(0))) });
    std::thread::sleep(Duration::from_millis(250));
    for _ in 0..2 {
        runtimes.feed.spawn(async { std::thread::sleep(Duration::from_millis(500)) });
    }
    std::thread::sleep(Duration::from_millis(900));
    let status = sampler.sample();
    assert!(status.feed.lag.max >= Duration::from_millis(200), "{status}");
    assert!(status.feed.busy_ratio > 0.3, "{status}");
    assert!(status.serve.lag.max < Duration::from_millis(100), "{status}");
    assert!(status.rss_kib > 0 && status.rss_peak_kib >= status.rss_kib);
    assert_eq!((status.feed_connections, status.feed_frames_dropped), (None, None));
}

#[test]
fn restart_counts_and_the_summary_line_reach_the_status() {
    let runtimes = runtimes(2, 8);
    let restarts = Arc::new(AtomicU32::new(3));
    let mut sampler = runtimes.serve.block_on(async { StatusSampler::start(runtimes.serve.handle(), runtimes.feed.handle(), ServingPorts::default(), restarts) });
    let text = sampler.sample().to_string();
    assert!(text.contains("RSS") && text.contains("serve") && text.contains("feed") && text.contains("시세 모듈 없음"), "{text}");
    assert_eq!(sampler.sample().feed_restarts, 3);
}

#[test]
fn the_blocking_thread_cap_bounds_how_many_blocking_jobs_run_at_once() {
    let runtimes = runtimes(2, 4);
    let running = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    runtimes.serve.block_on(async {
        let mut jobs = Vec::new();
        for _ in 0..24 {
            let (running, peak) = (running.clone(), peak.clone());
            jobs.push(tokio::task::spawn_blocking(move || {
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(now, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(30));
                running.fetch_sub(1, Ordering::SeqCst);
            }));
        }
        for job in jobs {
            job.await.unwrap();
        }
    });
    assert_eq!(peak.load(Ordering::SeqCst), 4);
}
