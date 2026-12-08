use std::fs::{DirBuilder, Permissions};
use std::future::pending;
use std::io;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::time::Duration;

use tokio::net::{UnixListener, UnixStream};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::sync::mpsc::error::TryRecvError;
use tokio::time::{Instant, Interval, sleep_until};
use tokio_tungstenite::tungstenite::Utf8Bytes;

use super::socket::{FIXED_BODY_BYTES, FOLDER_MODE, LENGTH_PREFIX_BYTES, MAX_BATCH_BYTES, RecordKind, SOCKET_MODE, encode_record, socket_path};
use crate::collect::link::Events;
use crate::protocol::{HubTapLine, KeyName};
use crate::shared::live_tap::{INPUT_CAPACITY, REPORT_EVERY, delayed_interval, finish_task};

pub const BATCH_WINDOW: Duration = Duration::from_millis(1);
pub const STALL_LIMIT: Duration = Duration::from_secs(1);

#[derive(Clone)]
pub struct HubTapSetting {
    pub dir: PathBuf,
    pub events: Events,
}

#[derive(Default)]
pub struct HubStats {
    connected: AtomicBool,
    sent: AtomicU64,
    dropped: AtomicU64,
    dropped_idle: AtomicU64,
}

impl HubStats {
    pub fn snapshot(&self) -> HubTapLine {
        HubTapLine {
            connected: self.connected.load(Ordering::Relaxed),
            sent: self.sent.load(Ordering::Relaxed),
            dropped: self.dropped.load(Ordering::Relaxed),
            dropped_idle: self.dropped_idle.load(Ordering::Relaxed),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct LinkState {
    generation: u64,
    recv_ms: i64,
    live: bool,
}

#[derive(Default)]
struct LinkSlot {
    seq: AtomicU64,
    recv_ms: AtomicI64,
    live: AtomicBool,
}

impl LinkSlot {
    fn store(&self, recv_ms: i64, live: bool) {
        loop {
            let current = self.seq.load(Ordering::Relaxed);
            if current & 1 != 0 {
                std::hint::spin_loop();
                continue;
            }
            let writing = current.wrapping_add(1);
            if self.seq.compare_exchange_weak(current, writing, Ordering::Acquire, Ordering::Relaxed).is_ok() {
                self.recv_ms.store(recv_ms, Ordering::Relaxed);
                self.live.store(live, Ordering::Relaxed);
                let next = current.wrapping_add(2);
                let published = if next == 0 { 2 } else { next };
                self.seq.store(published, Ordering::Release);
                return;
            }
        }
    }

    fn current(&self) -> u64 {
        self.seq.load(Ordering::Relaxed)
    }

    fn load_if_newer(&self, sent_generation: u64) -> Option<LinkState> {
        let mut before = self.seq.load(Ordering::Acquire);
        loop {
            if before == 0 || before == sent_generation {
                return None;
            }
            if before & 1 != 0 {
                std::hint::spin_loop();
                before = self.seq.load(Ordering::Acquire);
                continue;
            }
            let recv_ms = self.recv_ms.load(Ordering::Relaxed);
            let live = self.live.load(Ordering::Relaxed);
            std::sync::atomic::fence(Ordering::Acquire);
            let after = self.seq.load(Ordering::Relaxed);
            if before == after {
                return Some(LinkState { generation: before, recv_ms, live });
            }
            before = after;
        }
    }
}

struct FrameInput {
    recv_ms: i64,
    text: Utf8Bytes,
    link_generation: u64,
}

#[derive(Clone)]
pub struct HubFeed {
    input: mpsc::Sender<FrameInput>,
    link: Arc<LinkSlot>,
    stats: Arc<HubStats>,
}

impl HubFeed {
    pub fn offer(&self, recv_ms: i64, text: &Utf8Bytes) {
        if self.admit() {
            self.enqueue(FrameInput { recv_ms, text: text.clone(), link_generation: self.link.current() });
        }
    }

    pub fn link(&self, recv_ms: i64, live: bool) {
        self.link.store(recv_ms, live);
    }

    pub fn queued(&self) -> usize {
        self.input.max_capacity() - self.input.capacity()
    }

    fn admit(&self) -> bool {
        if self.stats.connected.load(Ordering::Relaxed) {
            return true;
        }
        self.stats.dropped_idle.fetch_add(1, Ordering::Relaxed);
        false
    }

    fn enqueue(&self, input: FrameInput) {
        if self.input.try_send(input).is_err() {
            self.stats.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }
}

pub struct HubWorker {
    task: JoinHandle<()>,
    stats: Arc<HubStats>,
}

impl HubWorker {
    pub fn stats(&self) -> Arc<HubStats> {
        self.stats.clone()
    }

    pub async fn finish(self) {
        finish_task(self.task, "허브 탭이 정한 시간 안에 끝나지 않아 멈춥니다").await;
    }
}

pub fn spawn(setting: HubTapSetting, key: &KeyName) -> Option<(HubFeed, HubWorker)> {
    let path = socket_path(&setting.dir, key);
    let listener = match bind(&path) {
        Ok(listener) => listener,
        Err(error) => {
            tracing::warn!(%error, path = %path.display(), "허브 탭 소켓을 열지 못해 허브 탭 없이 수집합니다");
            return None;
        }
    };
    let (input, frames) = mpsc::channel(INPUT_CAPACITY);
    let link = Arc::new(LinkSlot::default());
    let stats = Arc::new(HubStats::default());
    let task = tokio::spawn(run(frames, link.clone(), listener, path, stats.clone(), setting.events));
    Some((HubFeed { input, link, stats: stats.clone() }, HubWorker { task, stats }))
}

fn bind(path: &Path) -> io::Result<UnixListener> {
    let folder = path.parent().ok_or_else(|| io::Error::other("소켓 경로에 폴더가 없습니다"))?;
    DirBuilder::new().recursive(true).mode(FOLDER_MODE).create(folder)?;
    std::fs::set_permissions(folder, Permissions::from_mode(FOLDER_MODE))?;
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, Permissions::from_mode(SOCKET_MODE))?;
    Ok(listener)
}

#[derive(Default)]
struct Batch {
    bytes: Vec<u8>,
    records: u64,
    generation_starts: Vec<(u64, usize)>,
}

impl Batch {
    fn add(&mut self, input: &FrameInput) {
        if self.generation_starts.last().is_none_or(|(generation, _)| *generation != input.link_generation) {
            self.generation_starts.push((input.link_generation, self.bytes.len()));
        }
        encode_record(&mut self.bytes, input.recv_ms, RecordKind::Frame, input.text.as_str().as_bytes());
        self.records += 1;
    }

    fn is_full(&self) -> bool {
        self.bytes.len() >= MAX_BATCH_BYTES
    }

    fn clear(&mut self) {
        self.bytes.clear();
        self.records = 0;
        self.generation_starts.clear();
    }

    fn holds_frames_since(&self, link_generation: u64) -> bool {
        self.offset_of_first_frame_after(link_generation) < self.bytes.len()
    }

    fn offset_of_first_frame_after(&self, link_generation: u64) -> usize {
        self.generation_starts.iter().find(|(generation, _)| *generation >= link_generation).map_or(self.bytes.len(), |(_, offset)| *offset)
    }
}

enum Written {
    Whole,
    Partial,
    Nothing,
    Broken,
}

enum Flush {
    Done,
    Blocked,
    Broken,
}

struct Link {
    stream: UnixStream,
    unsent: Vec<u8>,
    blocked_since: Option<Instant>,
}

impl Link {
    fn new(stream: UnixStream) -> Link {
        Link { stream, unsent: Vec::new(), blocked_since: None }
    }

    fn write_batch(&mut self, bytes: &[u8]) -> Written {
        match self.flush_unsent() {
            Flush::Done => {}
            Flush::Blocked => return Written::Nothing,
            Flush::Broken => return Written::Broken,
        }
        let mut offset = 0;
        while offset < bytes.len() {
            match self.stream.try_write(&bytes[offset..]) {
                Ok(0) => return Written::Broken,
                Ok(written) => offset += written,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    self.blocked_since.get_or_insert_with(Instant::now);
                    if offset == 0 {
                        return Written::Nothing;
                    }
                    self.unsent.extend_from_slice(&bytes[offset..]);
                    return Written::Partial;
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return Written::Broken,
            }
        }
        self.blocked_since = None;
        Written::Whole
    }

    fn flush_unsent(&mut self) -> Flush {
        if self.unsent.is_empty() {
            return Flush::Done;
        }
        let mut offset = 0;
        let outcome = loop {
            if offset == self.unsent.len() {
                break Flush::Done;
            }
            match self.stream.try_write(&self.unsent[offset..]) {
                Ok(0) => break Flush::Broken,
                Ok(written) => offset += written,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    self.blocked_since.get_or_insert_with(Instant::now);
                    break Flush::Blocked;
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => break Flush::Broken,
            }
        };
        self.unsent.drain(..offset);
        if matches!(outcome, Flush::Done) {
            self.blocked_since = None;
        }
        outcome
    }

    fn peer_closed(&self) -> bool {
        let mut scratch = [0u8; 64];
        loop {
            match self.stream.try_read(&mut scratch) {
                Ok(0) => return true,
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => return false,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return true,
            }
        }
    }
}

struct Lane {
    link: Option<Link>,
    poll: Option<Interval>,
    link_slot: Arc<LinkSlot>,
    sent_generation: u64,
    batch: Batch,
    stats: Arc<HubStats>,
    events: Events,
}

fn encode_link(out: &mut Vec<u8>, state: LinkState) {
    let kind = if state.live { RecordKind::LinkUp } else { RecordKind::LinkDown };
    encode_record(out, state.recv_ms, kind, &[]);
}

impl Lane {
    fn connect(&mut self, stream: UnixStream, frames: &mpsc::Receiver<FrameInput>) {
        self.close_link();
        self.link = Some(Link::new(stream));
        self.poll = Some(delayed_interval(BATCH_WINDOW));
        self.sent_generation = 0;
        self.stats.connected.store(true, Ordering::Relaxed);
        self.flush(frames);
        self.report();
    }

    fn close_link(&mut self) {
        let was_connected = self.link.take().is_some();
        self.poll = None;
        self.sent_generation = 0;
        self.stats.dropped.fetch_add(self.batch.records, Ordering::Relaxed);
        self.batch.clear();
        if was_connected {
            self.stats.connected.store(false, Ordering::Relaxed);
            self.report();
        }
    }

    fn report(&self) {
        self.events.hub_tap(self.stats.snapshot());
    }

    fn receive(&mut self, input: &FrameInput) {
        if self.link.is_none() {
            self.stats.dropped_idle.fetch_add(1, Ordering::Relaxed);
            return;
        }
        self.batch.add(input);
    }

    fn drain(&mut self, frames: &mut mpsc::Receiver<FrameInput>) -> bool {
        loop {
            while !self.batch.is_full() {
                match frames.try_recv() {
                    Ok(input) => self.receive(&input),
                    Err(TryRecvError::Empty) => {
                        self.flush(frames);
                        return false;
                    }
                    Err(TryRecvError::Disconnected) => {
                        self.flush(frames);
                        return true;
                    }
                }
            }
            self.flush(frames);
        }
    }

    fn flush(&mut self, frames: &mpsc::Receiver<FrameInput>) {
        let pending_link = self.link_slot.load_if_newer(self.sent_generation).filter(|state| self.batch.holds_frames_since(state.generation) || frames.is_empty());
        if self.batch.records == 0 && pending_link.is_none() {
            return;
        }
        let Some(link) = self.link.as_mut() else {
            self.close_link();
            return;
        };
        let outcome = match pending_link {
            None => link.write_batch(&self.batch.bytes),
            Some(state) => {
                let mut wire = Vec::with_capacity(LENGTH_PREFIX_BYTES + FIXED_BODY_BYTES + self.batch.bytes.len());
                let link_at = self.batch.offset_of_first_frame_after(state.generation);
                wire.extend_from_slice(&self.batch.bytes[..link_at]);
                encode_link(&mut wire, state);
                wire.extend_from_slice(&self.batch.bytes[link_at..]);
                link.write_batch(&wire)
            }
        };
        match outcome {
            Written::Whole | Written::Partial => {
                let link_records = u64::from(pending_link.is_some());
                if let Some(state) = pending_link {
                    self.sent_generation = state.generation;
                }
                self.stats.sent.fetch_add(self.batch.records + link_records, Ordering::Relaxed);
                self.batch.clear();
            }
            Written::Nothing => {
                self.stats.dropped.fetch_add(self.batch.records, Ordering::Relaxed);
                self.batch.clear();
            }
            Written::Broken => self.close_link(),
        }
    }

    fn on_writable(&mut self, frames: &mpsc::Receiver<FrameInput>) {
        let Some(link) = self.link.as_mut() else { return };
        match link.flush_unsent() {
            Flush::Done => {
                link.blocked_since = None;
                self.flush(frames);
            }
            Flush::Blocked => {}
            Flush::Broken => self.close_link(),
        }
    }

    fn on_readable(&mut self) {
        if self.link.as_ref().is_some_and(Link::peer_closed) {
            self.close_link();
        }
    }
}

async fn writable(link: &Option<Link>) -> io::Result<()> {
    match link {
        Some(link) if link.blocked_since.is_some() => link.stream.writable().await,
        _ => pending().await,
    }
}

async fn readable(link: &Option<Link>) -> io::Result<()> {
    match link {
        Some(link) => link.stream.readable().await,
        None => pending().await,
    }
}

async fn polled(poll: &mut Option<Interval>) {
    match poll {
        Some(poll) => {
            poll.tick().await;
        }
        None => pending().await,
    }
}

async fn queued(frames: &mut mpsc::Receiver<FrameInput>, waiting: bool) -> Option<FrameInput> {
    if waiting { frames.recv().await } else { pending().await }
}

async fn until(deadline: Option<Instant>) {
    match deadline {
        Some(deadline) => sleep_until(deadline).await,
        None => pending().await,
    }
}

async fn run(mut frames: mpsc::Receiver<FrameInput>, link_slot: Arc<LinkSlot>, listener: UnixListener, path: PathBuf, stats: Arc<HubStats>, events: Events) {
    let mut lane = Lane { link: None, poll: None, link_slot, sent_generation: 0, batch: Batch::default(), stats, events };
    let mut report = delayed_interval(REPORT_EVERY);
    loop {
        let stall_at = lane.link.as_ref().and_then(|link| link.blocked_since).map(|since| since + STALL_LIMIT);
        let waiting_for_input = lane.link.is_none();
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => lane.connect(stream, &frames),
                Err(error) => tracing::warn!(%error, "허브 탭 연결을 받지 못했습니다"),
            },
            received = queued(&mut frames, waiting_for_input) => match received {
                Some(input) => lane.receive(&input),
                None => break,
            },
            () = polled(&mut lane.poll) => {
                if lane.drain(&mut frames) {
                    break;
                }
            }
            () = until(stall_at) => {
                tracing::warn!("허브 탭 연결이 1초 넘게 막혀 끊습니다");
                lane.close_link();
            }
            Ok(()) = writable(&lane.link) => lane.on_writable(&frames),
            Ok(()) = readable(&lane.link) => lane.on_readable(),
            _ = report.tick() => lane.report(),
        }
    }
    lane.flush(&frames);
    drop(lane);
    let _ = std::fs::remove_file(&path);
}
