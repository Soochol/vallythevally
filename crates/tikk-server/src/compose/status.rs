use std::fmt;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::Duration;

use contract::serving::ServingPorts;
use tokio::runtime::Handle;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::Instant;

pub const LAG_PROBE_PERIOD: Duration = Duration::from_millis(100);

const BUCKET_BOUNDS_MICROS: [u64; 12] = [250, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000, 250_000, 500_000, 1_000_000];

#[derive(Debug, Default)]
pub struct LagHistogram {
    buckets: [AtomicU64; BUCKET_BOUNDS_MICROS.len() + 1],
    max_micros: AtomicU64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LagSummary {
    pub count: u64,
    pub p50: Duration,
    pub p99: Duration,
    pub max: Duration,
}

impl LagHistogram {
    pub fn record(&self, lag: Duration) {
        let micros = u64::try_from(lag.as_micros()).unwrap_or(u64::MAX);
        let bucket = BUCKET_BOUNDS_MICROS.iter().position(|bound| micros <= *bound).unwrap_or(BUCKET_BOUNDS_MICROS.len());
        self.buckets[bucket].fetch_add(1, Ordering::Relaxed);
        self.max_micros.fetch_max(micros, Ordering::Relaxed);
    }

    pub fn take(&self) -> LagSummary {
        let counts: Vec<u64> = self.buckets.iter().map(|bucket| bucket.swap(0, Ordering::Relaxed)).collect();
        let max = Duration::from_micros(self.max_micros.swap(0, Ordering::Relaxed));
        let count: u64 = counts.iter().sum();
        let percentile = |numerator: u64, denominator: u64| {
            let target = (count * numerator).div_ceil(denominator).max(1);
            let mut seen = 0;
            for (index, in_bucket) in counts.iter().enumerate() {
                seen += in_bucket;
                if seen >= target {
                    return BUCKET_BOUNDS_MICROS.get(index).map_or(max, |bound| Duration::from_micros(*bound).min(max));
                }
            }
            max
        };
        if count == 0 {
            return LagSummary::default();
        }
        LagSummary { count, p50: percentile(50, 100), p99: percentile(99, 100), max }
    }
}

struct LagProbe {
    histogram: Arc<LagHistogram>,
    task: JoinHandle<()>,
}

impl LagProbe {
    fn spawn(runtime: &Handle) -> LagProbe {
        let histogram = Arc::new(LagHistogram::default());
        let recorded = histogram.clone();
        let task = runtime.spawn(async move {
            loop {
                let started = Instant::now();
                tokio::time::sleep(LAG_PROBE_PERIOD).await;
                recorded.record(started.elapsed().saturating_sub(LAG_PROBE_PERIOD));
            }
        });
        LagProbe { histogram, task }
    }
}

impl Drop for LagProbe {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct RuntimeLoad {
    pub busy_ratio: f64,
    pub lag: LagSummary,
    pub alive_tasks: usize,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ServerStatus {
    pub rss_kib: u64,
    pub rss_peak_kib: u64,
    pub serve: RuntimeLoad,
    pub feed: RuntimeLoad,
    pub feed_connections: Option<u32>,
    pub feed_frames_dropped: Option<u64>,
    pub feed_restarts: u32,
}

fn millis(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

impl fmt::Display for ServerStatus {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let load = |load: &RuntimeLoad| format!("바쁨 {:.0}% 밀림 p99 {:.1}ms 최대 {:.1}ms", load.busy_ratio * 100.0, millis(load.lag.p99), millis(load.lag.max));
        write!(formatter, "RSS {}MiB(최고 {}MiB) serve {} feed {}", self.rss_kib / 1024, self.rss_peak_kib / 1024, load(&self.serve), load(&self.feed))?;
        match self.feed_connections {
            Some(connections) => write!(formatter, " 연결 {connections} 재기동 {}", self.feed_restarts),
            None => write!(formatter, " 시세 모듈 없음"),
        }
    }
}

pub fn read_rss_kib(status_text: &str) -> (u64, u64) {
    let field = |name: &str| status_text.lines().find_map(|line| line.strip_prefix(name)).and_then(|rest| rest.trim().trim_end_matches("kB").trim().parse().ok()).unwrap_or(0);
    (field("VmRSS:"), field("VmHWM:"))
}

struct Watched {
    handle: Handle,
    probe: LagProbe,
    busy_before: Duration,
}

impl Watched {
    fn new(handle: &Handle) -> Watched {
        Watched { handle: handle.clone(), probe: LagProbe::spawn(handle), busy_before: Duration::ZERO }
    }

    fn sample(&mut self, wall: Duration) -> RuntimeLoad {
        let metrics = self.handle.metrics();
        let workers = metrics.num_workers();
        let busy: Duration = (0..workers).map(|worker| metrics.worker_total_busy_duration(worker)).sum();
        let busy_delta = busy.saturating_sub(self.busy_before);
        self.busy_before = busy;
        let capacity = wall.as_secs_f64() * workers as f64;
        RuntimeLoad { busy_ratio: if capacity > 0.0 { (busy_delta.as_secs_f64() / capacity).min(1.0) } else { 0.0 }, lag: self.probe.histogram.take(), alive_tasks: metrics.num_alive_tasks() }
    }
}

pub struct StatusSampler {
    serve: Watched,
    feed: Watched,
    ports: ServingPorts,
    feed_restarts: Arc<AtomicU32>,
    sampled_at: Instant,
}

impl StatusSampler {
    pub fn start(serve: &Handle, feed: &Handle, ports: ServingPorts, feed_restarts: Arc<AtomicU32>) -> StatusSampler {
        StatusSampler { serve: Watched::new(serve), feed: Watched::new(feed), ports, feed_restarts, sampled_at: Instant::now() }
    }

    pub fn sample(&mut self) -> ServerStatus {
        let now = Instant::now();
        let wall = now.duration_since(self.sampled_at);
        self.sampled_at = now;
        let (rss_kib, rss_peak_kib) = std::fs::read_to_string("/proc/self/status").map(|text| read_rss_kib(&text)).unwrap_or((0, 0));
        let hub = self.ports.feed_stats.get().map(|stats| stats.status());
        ServerStatus {
            rss_kib,
            rss_peak_kib,
            serve: self.serve.sample(wall),
            feed: self.feed.sample(wall),
            feed_connections: hub.as_ref().map(|hub| hub.connections),
            feed_frames_dropped: hub.as_ref().map(|hub| hub.frames_dropped),
            feed_restarts: self.feed_restarts.load(Ordering::Relaxed),
        }
    }

    pub async fn run(mut self, interval: Duration, mut publish: impl FnMut(&ServerStatus)) {
        let mut ticker = tokio::time::interval(interval);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        ticker.tick().await;
        loop {
            ticker.tick().await;
            publish(&self.sample());
        }
    }
}

pub fn spawn_status(serve: &Handle, feed: &Handle, ports: ServingPorts, feed_restarts: Arc<AtomicU32>, interval: Duration, mut announce: impl FnMut(&ServerStatus) + Send + 'static) -> (watch::Receiver<ServerStatus>, JoinHandle<()>) {
    let (sender, receiver) = watch::channel(ServerStatus::default());
    let sampler = StatusSampler::start(serve, feed, ports, feed_restarts);
    let task = serve.spawn(sampler.run(interval, move |status| {
        announce(status);
        let _ = sender.send(status.clone());
    }));
    (receiver, task)
}
