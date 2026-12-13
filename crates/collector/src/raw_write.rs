use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use tokio_tungstenite::tungstenite::Utf8Bytes;
use zstd::stream::write::Encoder;

use crate::kst::KstTime;
use crate::protocol::KeyName;

const ZSTD_LEVEL: i32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawLine<'a> {
    Frame { recv_ms: i64, text: &'a str },
    Text { recv_ms: i64, text: &'a str },
    Live { recv_ms: i64 },
    Down { recv_ms: i64, reason: &'a str },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawRecord {
    Frame { recv_ms: i64, text: Utf8Bytes },
    Text { recv_ms: i64, text: String },
    Live { recv_ms: i64 },
    Down { recv_ms: i64, reason: String },
}

impl RawRecord {
    pub fn as_line(&self) -> RawLine<'_> {
        match self {
            RawRecord::Frame { recv_ms, text } => RawLine::Frame { recv_ms: *recv_ms, text: text.as_str() },
            RawRecord::Text { recv_ms, text } => RawLine::Text { recv_ms: *recv_ms, text: text.as_str() },
            RawRecord::Live { recv_ms } => RawLine::Live { recv_ms: *recv_ms },
            RawRecord::Down { recv_ms, reason } => RawLine::Down { recv_ms: *recv_ms, reason: reason.as_str() },
        }
    }

    pub fn recv_ms(&self) -> i64 {
        self.as_line().recv_ms()
    }

    pub fn from_line(line: &RawLine<'_>) -> RawRecord {
        match *line {
            RawLine::Frame { recv_ms, text } => RawRecord::Frame { recv_ms, text: Utf8Bytes::from(text) },
            RawLine::Text { recv_ms, text } => RawRecord::Text { recv_ms, text: text.to_owned() },
            RawLine::Live { recv_ms } => RawRecord::Live { recv_ms },
            RawLine::Down { recv_ms, reason } => RawRecord::Down { recv_ms, reason: reason.to_owned() },
        }
    }
}

impl RawLine<'_> {
    fn recv_ms(&self) -> i64 {
        match *self {
            RawLine::Frame { recv_ms, .. }
            | RawLine::Text { recv_ms, .. }
            | RawLine::Live { recv_ms }
            | RawLine::Down { recv_ms, .. } => recv_ms,
        }
    }

    fn write_to(&self, writer: &mut impl Write) -> io::Result<()> {
        match *self {
            RawLine::Frame { recv_ms, text } => {
                write!(writer, "{{\"recv_ms\":{recv_ms},\"msg\":")?;
                for part in text.split(['\n', '\r']) {
                    if !part.is_empty() {
                        writer.write_all(part.as_bytes())?;
                    }
                }
                writer.write_all(b"}\n")
            }
            RawLine::Text { recv_ms, text } => {
                write!(writer, "{{\"recv_ms\":{recv_ms},\"text\":")?;
                serde_json::to_writer(&mut *writer, text)?;
                writer.write_all(b"}\n")
            }
            RawLine::Live { recv_ms } => writeln!(writer, "{{\"recv_ms\":{recv_ms},\"event\":\"live\"}}"),
            RawLine::Down { recv_ms, reason } => {
                write!(writer, "{{\"recv_ms\":{recv_ms},\"event\":\"down\",\"reason\":")?;
                serde_json::to_writer(&mut *writer, reason)?;
                writer.write_all(b"}\n")
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SpanKey {
    date: u32,
    start_minute: u16,
}

struct OpenFile {
    key: SpanKey,
    encoder: Encoder<'static, BufWriter<File>>,
}

#[derive(Default)]
struct SyncErrors {
    error: Mutex<Option<(io::ErrorKind, String)>>,
}

impl SyncErrors {
    fn record(&self, error: io::Error) {
        let mut slot = self.error.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if slot.is_none() {
            *slot = Some((error.kind(), error.to_string()));
        }
    }

    fn check(&self) -> io::Result<()> {
        let slot = self.error.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match slot.as_ref() {
            Some((kind, message)) => Err(io::Error::new(*kind, message.clone())),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
type WriteHook = Arc<dyn Fn() + Send + Sync>;
#[cfg(test)]
type SyncHook = Arc<dyn Fn(&File) -> io::Result<()> + Send + Sync>;

struct CloseJob {
    open: OpenFile,
    #[cfg(test)]
    sync_hook: Option<SyncHook>,
}

#[derive(Default)]
struct BackgroundCloser {
    sender: Option<Sender<CloseJob>>,
    worker: Option<JoinHandle<()>>,
    errors: Arc<SyncErrors>,
}

impl BackgroundCloser {
    fn check(&self) -> io::Result<()> {
        self.errors.check()
    }

    fn enqueue(
        &mut self,
        open: OpenFile,
        #[cfg(test)] sync_hook: Option<SyncHook>,
    ) -> io::Result<()> {
        if self.sender.is_none() {
            let (sender, jobs) = mpsc::channel();
            let errors = self.errors.clone();
            let worker = std::thread::Builder::new()
                .name("raw-sync".to_owned())
                .spawn(move || run_closer(jobs, errors))?;
            self.sender = Some(sender);
            self.worker = Some(worker);
        }
        let job = CloseJob {
            open,
            #[cfg(test)]
            sync_hook,
        };
        self.sender
            .as_ref()
            .expect("방금 만들었다")
            .send(job)
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "원문 동기화 스레드가 종료됐습니다"))
    }

    fn finish(&mut self) -> io::Result<()> {
        self.sender.take();
        let joined = match self.worker.take() {
            Some(worker) => worker.join().map_err(|_| io::Error::other("원문 동기화 스레드가 비정상 종료했습니다")),
            None => Ok(()),
        };
        self.errors.check()?;
        joined
    }
}

fn run_closer(jobs: Receiver<CloseJob>, errors: Arc<SyncErrors>) {
    for job in jobs {
        let result = finish_and_sync(
            job.open,
            #[cfg(test)]
            job.sync_hook.as_ref(),
        );
        if let Err(error) = result {
            errors.record(error);
        }
    }
}

fn finish_and_sync(
    open: OpenFile,
    #[cfg(test)] sync_hook: Option<&SyncHook>,
) -> io::Result<()> {
    let buffer = open.encoder.finish()?;
    let file = buffer.into_inner().map_err(io::IntoInnerError::into_error)?;
    #[cfg(test)]
    if let Some(hook) = sync_hook {
        return hook(&file);
    }
    file.sync_all()
}

pub struct RawWriter {
    data_dir: PathBuf,
    key: Option<KeyName>,
    open: Option<OpenFile>,
    closer: BackgroundCloser,
    #[cfg(test)]
    before_write: Option<WriteHook>,
    #[cfg(test)]
    sync_hook: Option<SyncHook>,
}

impl RawWriter {
    pub fn new(data_dir: impl Into<PathBuf>) -> RawWriter {
        RawWriter {
            data_dir: data_dir.into(),
            key: None,
            open: None,
            closer: BackgroundCloser::default(),
            #[cfg(test)]
            before_write: None,
            #[cfg(test)]
            sync_hook: None,
        }
    }

    pub fn for_key(data_dir: impl Into<PathBuf>, key: KeyName) -> RawWriter {
        RawWriter {
            data_dir: data_dir.into(),
            key: Some(key),
            open: None,
            closer: BackgroundCloser::default(),
            #[cfg(test)]
            before_write: None,
            #[cfg(test)]
            sync_hook: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_write_hook(data_dir: impl Into<PathBuf>, hook: impl Fn() + Send + Sync + 'static) -> RawWriter {
        let mut writer = RawWriter::new(data_dir);
        writer.before_write = Some(Arc::new(hook));
        writer
    }

    #[cfg(test)]
    pub(crate) fn with_key_write_hook(data_dir: impl Into<PathBuf>, key: KeyName, hook: impl Fn() + Send + Sync + 'static) -> RawWriter {
        let mut writer = RawWriter::for_key(data_dir, key);
        writer.before_write = Some(Arc::new(hook));
        writer
    }

    #[cfg(test)]
    pub(crate) fn with_sync_hook(data_dir: impl Into<PathBuf>, hook: impl Fn(&File) -> io::Result<()> + Send + Sync + 'static) -> RawWriter {
        let mut writer = RawWriter::new(data_dir);
        writer.sync_hook = Some(Arc::new(hook));
        writer
    }

    pub fn write(&mut self, line: &RawLine<'_>) -> io::Result<()> {
        #[cfg(test)]
        if let Some(hook) = &self.before_write {
            hook();
        }
        self.closer.check()?;
        let time = KstTime::from_unix_ms(line.recv_ms());
        let key = SpanKey {
            date: time.date,
            start_minute: time.span_start_minute(),
        };
        if self.open.as_ref().is_none_or(|open| open.key != key) {
            let next = self.open_new_file(key)?;
            if let Some(previous) = self.open.replace(next) {
                self.closer.enqueue(
                    previous,
                    #[cfg(test)]
                    self.sync_hook.clone(),
                )?;
            }
        }
        let open = self.open.as_mut().expect("방금 열었다");
        line.write_to(&mut open.encoder)
    }

    pub fn write_record(&mut self, record: &RawRecord) -> io::Result<()> {
        self.write(&record.as_line())
    }

    pub fn flush(&mut self) -> io::Result<()> {
        self.closer.check()?;
        match self.open.as_mut() {
            Some(open) => open.encoder.flush(),
            None => Ok(()),
        }
    }

    pub fn close(mut self) -> io::Result<()> {
        self.finish_all()
    }

    fn finish_all(&mut self) -> io::Result<()> {
        let current = match self.open.take() {
            Some(open) => finish_and_sync(
                open,
                #[cfg(test)]
                self.sync_hook.as_ref(),
            ),
            None => Ok(()),
        };
        let background = self.closer.finish();
        current?;
        background
    }

    fn open_new_file(&self, key: SpanKey) -> io::Result<OpenFile> {
        let folder = match &self.key {
            Some(name) => raw_key_dir(&self.data_dir, key.date, name),
            None => raw_day_dir(&self.data_dir, key.date),
        };
        fs::create_dir_all(&folder)?;
        let hhmm = format!("{:02}{:02}", key.start_minute / 60, key.start_minute % 60);
        for number in 0u32.. {
            let path = folder.join(format!("{hhmm}-{number:03}.jsonl.zst"));
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => {
                    return Ok(OpenFile {
                        key,
                        encoder: Encoder::new(BufWriter::new(file), ZSTD_LEVEL)?,
                    });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        unreachable!("파일 번호는 끝나지 않는다")
    }
}

impl Drop for RawWriter {
    fn drop(&mut self) {
        let _ = self.finish_all();
    }
}

pub fn raw_day_dir(data_dir: &Path, date: u32) -> PathBuf {
    data_dir.join("raw").join(date.to_string())
}

pub fn raw_key_dir(data_dir: &Path, date: u32, key: &KeyName) -> PathBuf {
    raw_day_dir(data_dir, date).join(key.as_str())
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::*;
    use crate::raw_read::{RawContent, RawItem, read_day};

    const KST_2026_07_20_10_27_55: i64 = 1_784_510_875_000;

    #[test]
    fn dropping_a_raw_writer_finishes_the_zstd_stream_without_truncation() {
        let data = tempdir().unwrap();
        let recv_ms = KST_2026_07_20_10_27_55;
        {
            let mut writer = RawWriter::new(data.path());
            writer.write_record(&RawRecord::Live { recv_ms }).unwrap();
            writer
                .write_record(&RawRecord::Frame {
                    recv_ms: recv_ms + 1,
                    text: Utf8Bytes::from_static("{\"a\":\r\n[1,\n2]}"),
                })
                .unwrap();
            writer
                .write_record(&RawRecord::Text {
                    recv_ms: recv_ms + 2,
                    text: "plain \"text\"\nline".to_owned(),
                })
                .unwrap();
            writer
                .write_record(&RawRecord::Down {
                    recv_ms: recv_ms + 3,
                    reason: "종료".to_owned(),
                })
                .unwrap();
        }
        let items: Vec<RawItem> = read_day(data.path(), 20260720).unwrap().collect();
        assert!(items.iter().all(|item| !matches!(item, RawItem::Truncated { .. })), "{items:?}");
        let contents: Vec<(i64, RawContent)> = items
            .into_iter()
            .map(|item| match item {
                RawItem::Record(record) => (record.recv_ms, record.content),
                other => panic!("기록이 아닙니다: {other:?}"),
            })
            .collect();
        assert_eq!(
            contents,
            [
                (recv_ms, RawContent::Live),
                (recv_ms + 1, RawContent::Frame("{\"a\":[1,2]}".to_owned())),
                (recv_ms + 2, RawContent::Text("plain \"text\"\nline".to_owned())),
                (recv_ms + 3, RawContent::Down { reason: "종료".to_owned() }),
            ]
        );
    }

    #[test]
    fn span_rollover_opens_next_file_before_previous_sync_finishes() {
        let data = tempdir().unwrap();
        let (sync_started_tx, sync_started_rx) = std::sync::mpsc::sync_channel::<()>(1);
        let (sync_release_tx, sync_release_rx) = std::sync::mpsc::sync_channel::<()>(1);
        let first_sync = std::sync::Mutex::new(Some((sync_started_tx, sync_release_rx)));
        let mut writer = RawWriter::with_sync_hook(data.path(), move |file| {
            if let Some((started, release)) = first_sync.lock().unwrap().take() {
                let _ = started.send(());
                let _ = release.recv();
            }
            file.sync_all()
        });
        let first_span_ms = KST_2026_07_20_10_27_55;
        let next_span_ms = first_span_ms + 5 * 60 * 1000;
        writer.write_record(&RawRecord::Live { recv_ms: first_span_ms }).unwrap();

        let (done_tx, done_rx) = std::sync::mpsc::sync_channel(1);
        let handle = std::thread::spawn(move || {
            writer.write_record(&RawRecord::Live { recv_ms: next_span_ms }).unwrap();
            let _ = done_tx.send(());
            writer.close().unwrap();
        });

        sync_started_rx.recv().unwrap();
        assert!(
            done_rx.recv_timeout(std::time::Duration::from_millis(200)).is_ok(),
            "이전 5분 파일 동기화 중에 새 5분 파일 쓰기가 막히지 않아야 한다"
        );
        let _ = sync_release_tx.send(());
        handle.join().unwrap();

        let items: Vec<RawItem> = read_day(data.path(), 20260720).unwrap().collect();
        assert_eq!(items.len(), 2);
    }

    #[test]
    fn span_rollover_sync_error_surfaces_on_close() {
        let data = tempdir().unwrap();
        let failed = std::sync::atomic::AtomicBool::new(false);
        let mut writer = RawWriter::with_sync_hook(data.path(), move |file| {
            if !failed.swap(true, std::sync::atomic::Ordering::SeqCst) {
                return Err(io::Error::new(io::ErrorKind::PermissionDenied, "동기화 실패"));
            }
            file.sync_all()
        });
        let first_span_ms = KST_2026_07_20_10_27_55;
        let next_span_ms = first_span_ms + 5 * 60 * 1000;
        writer.write_record(&RawRecord::Live { recv_ms: first_span_ms }).unwrap();
        writer.write_record(&RawRecord::Live { recv_ms: next_span_ms }).unwrap();
        let error = writer.close().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
    }
}
