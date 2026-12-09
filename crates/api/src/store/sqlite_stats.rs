use crate::secrets::random_bytes;
use serde::Serialize;
use std::time::Duration;

pub const WAIT_AND_COMMIT_BOUNDS_MICROS: [u64; 14] = [100, 250, 500, 1_000, 2_000, 3_000, 4_000, 5_000, 7_500, 10_000, 20_000, 50_000, 100_000, 500_000];
pub const BATCH_JOBS_BOUNDS: [u64; 7] = [1, 2, 4, 8, 16, 32, 64];
const OCCUPANCY_SECONDS: u64 = 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Histogram {
    pub bounds: Vec<u64>,
    pub counts: Vec<u64>,
}

impl Histogram {
    fn new(bounds: &[u64]) -> Histogram {
        Histogram { bounds: bounds.to_vec(), counts: vec![0; bounds.len() + 1] }
    }

    fn record(&mut self, value: u64) {
        let bucket = self.bounds.partition_point(|bound| *bound < value);
        if let Some(count) = self.counts.get_mut(bucket) {
            *count += 1;
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    pub instance_id: String,
    pub uptime_micros: u64,
    pub busy_micros: u64,
    pub longest_batch_micros: u64,
    pub occupancy_last_minute: f64,
    pub batches: u64,
    pub synced_batches: u64,
    pub failed_batches: u64,
    pub jobs: u64,
    pub write_wait_micros: Histogram,
    pub batch_jobs: Histogram,
    pub commit_micros: Histogram,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum BatchEnd {
    Synced { commit: Duration },
    Relaxed { commit: Duration },
    Failed,
}

pub(super) struct BatchSample {
    pub(super) started: Duration,
    pub(super) ended: Duration,
    pub(super) waits: Vec<Duration>,
    pub(super) end: BatchEnd,
}

#[derive(Clone, Copy, Default)]
struct Second {
    at: u64,
    busy_micros: u64,
}

pub(super) struct Recorder {
    instance_id: String,
    busy_micros: u64,
    longest_batch_micros: u64,
    batches: u64,
    synced_batches: u64,
    failed_batches: u64,
    jobs: u64,
    write_wait_micros: Histogram,
    batch_jobs: Histogram,
    commit_micros: Histogram,
    seconds: [Second; OCCUPANCY_SECONDS as usize],
}

fn micros(duration: Duration) -> u64 {
    u64::try_from(duration.as_micros()).unwrap_or(u64::MAX)
}

impl Default for Recorder {
    fn default() -> Recorder {
        let instance_id = random_bytes::<16>().iter().map(|byte| format!("{byte:02x}")).collect();
        Recorder {
            instance_id,
            busy_micros: 0,
            longest_batch_micros: 0,
            batches: 0,
            synced_batches: 0,
            failed_batches: 0,
            jobs: 0,
            write_wait_micros: Histogram::new(&WAIT_AND_COMMIT_BOUNDS_MICROS),
            batch_jobs: Histogram::new(&BATCH_JOBS_BOUNDS),
            commit_micros: Histogram::new(&WAIT_AND_COMMIT_BOUNDS_MICROS),
            seconds: [Second::default(); OCCUPANCY_SECONDS as usize],
        }
    }
}

impl Recorder {
    pub(super) fn record(&mut self, sample: BatchSample) {
        let jobs = u64::try_from(sample.waits.len()).unwrap_or(u64::MAX);
        self.batches += 1;
        self.jobs += jobs;
        self.batch_jobs.record(jobs);
        for wait in sample.waits {
            self.write_wait_micros.record(micros(wait));
        }
        match sample.end {
            BatchEnd::Synced { commit } => {
                self.synced_batches += 1;
                self.commit_micros.record(micros(commit));
            }
            BatchEnd::Relaxed { commit } => self.commit_micros.record(micros(commit)),
            BatchEnd::Failed => self.failed_batches += 1,
        }
        self.occupy(sample.started, sample.ended);
    }

    fn occupy(&mut self, started: Duration, ended: Duration) {
        let busy = micros(ended.saturating_sub(started));
        self.busy_micros += busy;
        self.longest_batch_micros = self.longest_batch_micros.max(busy);
        let oldest = ended.as_secs().saturating_sub(OCCUPANCY_SECONDS - 1);
        for at in started.as_secs().max(oldest)..=ended.as_secs() {
            let from = started.max(Duration::from_secs(at));
            let to = ended.min(Duration::from_secs(at + 1));
            let Some(second) = self.seconds.get_mut((at % OCCUPANCY_SECONDS) as usize) else { continue };
            if second.at != at {
                *second = Second { at, busy_micros: 0 };
            }
            second.busy_micros += micros(to.saturating_sub(from));
        }
    }

    pub(super) fn snapshot(&self, now: Duration) -> StorageStats {
        let oldest = now.as_secs().saturating_sub(OCCUPANCY_SECONDS - 1);
        let recent: u64 = self.seconds.iter().filter(|second| (oldest..=now.as_secs()).contains(&second.at)).map(|second| second.busy_micros).sum();
        let window = micros(now.saturating_sub(Duration::from_secs(oldest)));
        StorageStats {
            instance_id: self.instance_id.clone(),
            uptime_micros: micros(now),
            busy_micros: self.busy_micros,
            longest_batch_micros: self.longest_batch_micros,
            occupancy_last_minute: if window == 0 { 0.0 } else { recent as f64 / window as f64 },
            batches: self.batches,
            synced_batches: self.synced_batches,
            failed_batches: self.failed_batches,
            jobs: self.jobs,
            write_wait_micros: self.write_wait_micros.clone(),
            batch_jobs: self.batch_jobs.clone(),
            commit_micros: self.commit_micros.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn batch(started_ms: u64, ended_ms: u64, waits_micros: &[u64], end: BatchEnd) -> BatchSample {
        BatchSample { started: Duration::from_millis(started_ms), ended: Duration::from_millis(ended_ms), waits: waits_micros.iter().copied().map(Duration::from_micros).collect(), end }
    }

    #[test]
    fn a_value_on_a_bound_counts_in_that_bucket_and_a_larger_one_overflows() {
        let mut histogram = Histogram::new(&[10, 20]);
        for value in [0, 10, 11, 20, 21] {
            histogram.record(value);
        }
        assert_eq!(histogram.counts, [2, 2, 1]);
    }

    #[test]
    fn batches_are_counted_by_how_they_ended() {
        let mut recorder = Recorder::default();
        recorder.record(batch(0, 1, &[50, 150], BatchEnd::Synced { commit: Duration::from_micros(900) }));
        recorder.record(batch(1, 2, &[50], BatchEnd::Relaxed { commit: Duration::from_micros(90) }));
        recorder.record(batch(2, 3, &[50], BatchEnd::Failed));
        let stats = recorder.snapshot(Duration::from_millis(10));
        assert_eq!((stats.batches, stats.synced_batches, stats.failed_batches, stats.jobs), (3, 1, 1, 4));
        assert_eq!(stats.write_wait_micros.counts[..2], [3, 1]);
        assert_eq!(stats.batch_jobs.counts[..2], [2, 1]);
        assert_eq!(stats.commit_micros.counts.iter().sum::<u64>(), 2);
        assert_eq!((stats.busy_micros, stats.longest_batch_micros), (3_000, 1_000));
    }

    #[test]
    fn occupancy_is_the_busy_share_of_the_last_minute_only() {
        let mut recorder = Recorder::default();
        recorder.record(batch(500, 2_500, &[0], BatchEnd::Failed));
        let early = recorder.snapshot(Duration::from_secs(4));
        assert!((early.occupancy_last_minute - 0.5).abs() < 1e-9, "{}", early.occupancy_last_minute);
        recorder.record(batch(100_000, 129_500, &[0], BatchEnd::Failed));
        let later = recorder.snapshot(Duration::from_secs(159));
        assert!((later.occupancy_last_minute - 0.5).abs() < 1e-9, "{}", later.occupancy_last_minute);
        assert_eq!(later.busy_micros, 31_500_000);
        assert!(recorder.snapshot(Duration::from_secs(1_000)).occupancy_last_minute.abs() < 1e-9);
    }
}
