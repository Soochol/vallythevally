use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use tokio::time::{Instant, Interval, MissedTickBehavior, interval_at};
use tokio_tungstenite::tungstenite::Utf8Bytes;

use crate::protocol::KeyName;
use crate::raw_write::{RawLine, RawRecord, RawWriter};

pub const FLUSH_EVERY: Duration = Duration::from_secs(1);
pub const REPORT_EVERY: Duration = Duration::from_secs(60);
const QUEUE_CAPACITY: usize = 16_384;

#[derive(Debug, Default)]
pub struct Throughput {
    frames: AtomicU64,
    bytes: AtomicU64,
}

impl Throughput {
    fn add(&self, bytes: usize) {
        self.frames.fetch_add(1, Ordering::Relaxed);
        self.bytes.fetch_add(bytes as u64, Ordering::Relaxed);
    }

    pub fn take(&self) -> (u64, u64) {
        (self.frames.swap(0, Ordering::Relaxed), self.bytes.swap(0, Ordering::Relaxed))
    }
}

#[derive(Debug, Clone, Copy)]
struct DropSpan {
    first_ms: i64,
    last_ms: i64,
    count: u64,
}

impl DropSpan {
    fn single(recv_ms: i64) -> DropSpan {
        DropSpan { first_ms: recv_ms, last_ms: recv_ms, count: 1 }
    }

    fn extend(&mut self, recv_ms: i64) {
        self.first_ms = self.first_ms.min(recv_ms);
        self.last_ms = self.last_ms.max(recv_ms);
        self.count += 1;
    }

    fn reason(self) -> String {
        format!("원문 쓰기 대기열 포화로 {}건 버림", self.count)
    }
}

enum WriteCommand {
    Write(RawRecord),
    RecoverAndWrite { gap: DropSpan, record: RawRecord },
    Flush { gap: Option<DropSpan> },
    Close { gap: Option<DropSpan>, ack: SyncSender<io::Result<()>> },
}

struct SavedError {
    kind: io::ErrorKind,
    message: String,
}

#[derive(Default)]
struct ErrorState {
    error: Mutex<Option<SavedError>>,
}

impl ErrorState {
    fn record(&self, error: io::Error) {
        let mut slot = self.error.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if slot.is_none() {
            *slot = Some(SavedError { kind: error.kind(), message: error.to_string() });
        }
    }

    fn check(&self) -> io::Result<()> {
        let slot = self.error.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match slot.as_ref() {
            Some(saved) => Err(io::Error::new(saved.kind, saved.message.clone())),
            None => Ok(()),
        }
    }
}

fn write_gap(writer: &mut RawWriter, gap: DropSpan, live_ms: Option<i64>) -> io::Result<()> {
    let reason = gap.reason();
    writer.write(&RawLine::Down { recv_ms: gap.first_ms, reason: &reason })?;
    if let Some(recv_ms) = live_ms {
        writer.write(&RawLine::Live { recv_ms: recv_ms.max(gap.last_ms) })?;
    }
    Ok(())
}

fn write_recovered(writer: &mut RawWriter, gap: DropSpan, record: &RawRecord) -> io::Result<()> {
    match record {
        RawRecord::Live { .. } => write_gap(writer, gap, None)?,
        RawRecord::Down { .. } => write_gap(writer, gap, Some(gap.last_ms))?,
        RawRecord::Frame { recv_ms, .. } | RawRecord::Text { recv_ms, .. } => write_gap(writer, gap, Some(*recv_ms))?,
    }
    writer.write_record(record)
}

fn run_writer(mut writer: RawWriter, commands: Receiver<WriteCommand>, errors: Arc<ErrorState>) {
    while let Ok(command) = commands.recv() {
        match command {
            WriteCommand::Write(record) => {
                if let Err(error) = writer.write_record(&record) {
                    errors.record(error);
                    return;
                }
            }
            WriteCommand::RecoverAndWrite { gap, record } => {
                if let Err(error) = write_recovered(&mut writer, gap, &record) {
                    errors.record(error);
                    return;
                }
            }
            WriteCommand::Flush { gap } => {
                let result = match gap {
                    Some(gap) => write_gap(&mut writer, gap, Some(gap.last_ms)).and_then(|()| writer.flush()),
                    None => writer.flush(),
                };
                if let Err(error) = result {
                    errors.record(error);
                    return;
                }
            }
            WriteCommand::Close { gap, ack } => {
                let gap_result = match gap {
                    Some(gap) => write_gap(&mut writer, gap, Some(gap.last_ms)),
                    None => Ok(()),
                };
                let close_result = writer.close();
                let _ = ack.send(gap_result.and(close_result));
                return;
            }
        }
    }
}

pub struct Output {
    sender: Option<SyncSender<WriteCommand>>,
    worker: Option<JoinHandle<()>>,
    errors: Arc<ErrorState>,
    dirty: bool,
    dropped: Option<DropSpan>,
    throughput: Arc<Throughput>,
    since_report: Counts,
    total: Counts,
    pub flush_tick: Interval,
    pub report_tick: Interval,
}

#[derive(Debug, Clone, Copy, Default)]
struct Counts {
    frames: u64,
    bytes: u64,
}

fn ticker(period: Duration) -> Interval {
    let mut ticker = interval_at(Instant::now() + period, period);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    ticker
}

impl Output {
    pub fn new(data_dir: impl Into<PathBuf>) -> Output {
        Output::with_writer(RawWriter::new(data_dir))
    }

    pub fn for_key(data_dir: impl Into<PathBuf>, key: KeyName) -> Output {
        Output::with_writer(RawWriter::for_key(data_dir, key))
    }

    fn with_writer(writer: RawWriter) -> Output {
        let (sender, commands) = sync_channel(QUEUE_CAPACITY);
        let errors = Arc::new(ErrorState::default());
        let worker_errors = errors.clone();
        let worker = std::thread::Builder::new()
            .name("raw-writer".to_owned())
            .spawn(move || run_writer(writer, commands, worker_errors))
            .expect("원문 쓰기 스레드를 만들지 못했습니다");
        Output {
            sender: Some(sender),
            worker: Some(worker),
            errors,
            dirty: false,
            dropped: None,
            throughput: Arc::default(),
            since_report: Counts::default(),
            total: Counts::default(),
            flush_tick: ticker(FLUSH_EVERY),
            report_tick: ticker(REPORT_EVERY),
        }
    }

    pub fn throughput(&self) -> Arc<Throughput> {
        self.throughput.clone()
    }

    pub fn write_frame(&mut self, recv_ms: i64, text: &Utf8Bytes) -> io::Result<()> {
        self.count(text.len());
        self.send_record(RawRecord::Frame { recv_ms, text: text.clone() })
    }

    pub fn write_text(&mut self, recv_ms: i64, text: &str) -> io::Result<()> {
        self.count(text.len());
        self.send_record(RawRecord::Text { recv_ms, text: text.to_owned() })
    }

    pub fn write_event(&mut self, line: &RawLine<'_>) -> io::Result<()> {
        self.send_record(RawRecord::from_line(line))
    }

    fn count(&mut self, bytes: usize) {
        self.throughput.add(bytes);
        for counts in [&mut self.since_report, &mut self.total] {
            counts.frames += 1;
            counts.bytes += bytes as u64;
        }
    }

    fn send_record(&mut self, record: RawRecord) -> io::Result<()> {
        self.errors.check()?;
        let sender = self.sender.as_ref().ok_or_else(closed)?;
        let recv_ms = record.recv_ms();
        if let Some(gap) = self.dropped.take() {
            return match sender.try_send(WriteCommand::RecoverAndWrite { gap, record }) {
                Ok(()) => {
                    self.dirty = true;
                    tracing::warn!(
                        dropped = gap.count,
                        first_ms = gap.first_ms,
                        last_ms = gap.last_ms,
                        "원문 쓰기 대기열 포화가 풀려 기록을 재개합니다"
                    );
                    Ok(())
                }
                Err(TrySendError::Full(WriteCommand::RecoverAndWrite { mut gap, .. })) => {
                    gap.extend(recv_ms);
                    self.dropped = Some(gap);
                    Ok(())
                }
                Err(TrySendError::Full(_)) => unreachable!(),
                Err(TrySendError::Disconnected(_)) => {
                    self.errors.check()?;
                    Err(closed())
                }
            };
        }
        match sender.try_send(WriteCommand::Write(record)) {
            Ok(()) => {
                self.dirty = true;
                Ok(())
            }
            Err(TrySendError::Full(_)) => {
                tracing::warn!(recv_ms, "원문 쓰기 대기열이 가득 차 프레임을 버립니다");
                self.dropped = Some(DropSpan::single(recv_ms));
                Ok(())
            }
            Err(TrySendError::Disconnected(_)) => {
                self.errors.check()?;
                Err(closed())
            }
        }
    }

    pub fn flush_if_dirty(&mut self) -> io::Result<()> {
        self.errors.check()?;
        if !self.dirty && self.dropped.is_none() {
            return Ok(());
        }
        let sender = self.sender.as_ref().ok_or_else(closed)?;
        let gap = self.dropped.take();
        match sender.try_send(WriteCommand::Flush { gap }) {
            Ok(()) => {
                self.dirty = false;
                if let Some(gap) = gap {
                    tracing::warn!(
                        dropped = gap.count,
                        first_ms = gap.first_ms,
                        last_ms = gap.last_ms,
                        "원문 쓰기 대기열 포화 구간의 끊김을 기록했습니다"
                    );
                }
                Ok(())
            }
            Err(TrySendError::Full(WriteCommand::Flush { gap })) => {
                self.dropped = gap;
                Ok(())
            }
            Err(TrySendError::Full(_)) => unreachable!(),
            Err(TrySendError::Disconnected(_)) => {
                self.errors.check()?;
                Err(closed())
            }
        }
    }

    pub fn report(&mut self) {
        let minute = std::mem::take(&mut self.since_report);
        tracing::info!(frames = minute.frames, bytes = minute.bytes, total_frames = self.total.frames, total_bytes = self.total.bytes, "1분 수집 현황");
    }

    pub fn close(&mut self) -> io::Result<()> {
        let sender = self.sender.take();
        let worker = self.worker.take();
        let gap = self.dropped.take();
        let close_result = match sender {
            Some(sender) => {
                let (ack_tx, ack_rx) = sync_channel(1);
                let sent = sender.send(WriteCommand::Close { gap, ack: ack_tx }).is_ok();
                drop(sender);
                if sent {
                    ack_rx.recv().unwrap_or_else(|_| Err(closed()))
                } else {
                    Ok(())
                }
            }
            None => Ok(()),
        };
        let joined = match worker {
            Some(worker) => worker.join().map_err(|_| io::Error::other("원문 쓰기 스레드가 비정상 종료했습니다")),
            None => Ok(()),
        };
        self.errors.check()?;
        joined?;
        close_result
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

fn closed() -> io::Error {
    io::Error::new(io::ErrorKind::BrokenPipe, "원문 파일이 이미 닫혔습니다")
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::*;

    #[tokio::test]
    async fn background_write_error_surfaces_on_close() {
        let dir = tempdir().unwrap();
        let blocked = dir.path().join("not-a-dir");
        std::fs::write(&blocked, b"file").unwrap();
        let mut output = Output::new(&blocked);
        let _ = output.write_frame(1_784_510_875_000, &Utf8Bytes::from_static("{\"n\":1}"));
        let error = output.close().unwrap_err();
        assert_ne!(error.kind(), io::ErrorKind::BrokenPipe, "{error}");
    }

    #[tokio::test]
    async fn full_queue_does_not_return_would_block_error() {
        let dir = tempdir().unwrap();
        let (started_tx, started_rx) = std::sync::mpsc::sync_channel::<()>(1);
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel::<()>(1);
        let blocker = std::sync::Mutex::new(Some((started_tx, release_rx)));
        let writer = RawWriter::with_write_hook(dir.path(), move || {
            if let Some((started, release)) = blocker.lock().unwrap().take() {
                let _ = started.send(());
                let _ = release.recv();
            }
        });
        let mut output = Output::with_writer(writer);
        let base_ms = 1_784_510_875_000;
        let frame = Utf8Bytes::from_static("{\"trnm\":\"REAL\",\"data\":[]}");
        output.write_frame(base_ms, &frame).unwrap();
        started_rx.recv().unwrap();

        let mut hit_capacity = false;
        for i in 1..=(QUEUE_CAPACITY as i64 + 8) {
            let res = output.write_frame(base_ms + i, &frame);
            assert!(res.is_ok(), "대기열이 차도 오류로 멈추지 않아야 한다: {res:?}");
            hit_capacity = true;
        }
        assert!(hit_capacity);
        let _ = release_tx.send(());
        output.close().unwrap();
    }

    #[tokio::test]
    async fn same_key_recovers_and_marks_gap_after_queue_saturation() {
        use crate::build::day::RawDay;
        use crate::raw_read::{RawContent, RawItem, read_day_by_key};

        let dir = tempdir().unwrap();
        let (started_tx, started_rx) = std::sync::mpsc::sync_channel::<()>(1);
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel::<()>(1);
        let blocker = std::sync::Mutex::new(Some((started_tx, release_rx)));
        let writer = RawWriter::with_key_write_hook(dir.path(), KeyName::parse("k1").unwrap(), move || {
            if let Some((started, release)) = blocker.lock().unwrap().take() {
                let _ = started.send(());
                let _ = release.recv();
            }
        });
        let mut output = Output::with_writer(writer);
        let base_ms = 1_784_510_875_000;
        let frame = |n: i64| Utf8Bytes::from(format!("{{\"trnm\":\"REAL\",\"data\":[{{\"type\":\"0B\",\"item\":\"005930\",\"values\":{{\"20\":\"102755\",\"10\":\"70000\",\"15\":\"{n}\"}}}}]}}"));

        output.write_event(&RawLine::Live { recv_ms: base_ms }).unwrap();
        started_rx.recv().unwrap();

        let total_sent = QUEUE_CAPACITY as i64 + 8;
        for i in 1..=total_sent {
            output.write_frame(base_ms + i, &frame(i)).unwrap();
        }
        let _ = release_tx.send(());

        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while output.dropped.is_some() && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
            output.write_frame(base_ms + total_sent + 1, &frame(total_sent + 1)).unwrap();
        }
        assert!(output.dropped.is_none());
        let recovered_ms = base_ms + total_sent + 2;
        output.write_frame(recovered_ms, &frame(total_sent + 2)).unwrap();
        output.close().unwrap();

        let mut by_key = read_day_by_key(dir.path(), 20260720).unwrap();
        assert_eq!(by_key.len(), 1);
        assert_eq!(by_key[0].0.as_deref(), Some("k1"));
        let records: Vec<crate::raw_read::RawRecord> = by_key
            .pop()
            .unwrap()
            .1
            .map(|item| match item {
                RawItem::Record(record) => record,
                other => panic!("예상치 못한 항목: {other:?}"),
            })
            .collect();
        assert!(
            records.iter().any(|record| matches!(
                &record.content,
                RawContent::Down { reason } if reason.contains("원문 쓰기 대기열 포화로")
            )),
            "{records:?}"
        );
        assert!(records.iter().any(|record| record.recv_ms == recovered_ms));
        let day = RawDay::read(dir.path(), 20260720).unwrap();
        assert_eq!(day.gaps.len(), 1, "{:?}", day.gaps);
    }
}
