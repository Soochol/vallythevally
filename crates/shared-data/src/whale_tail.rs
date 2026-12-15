use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use domain::{KstDate, KstTime};

use crate::file_stamp::{FileStamp, read_path_stamp};
use crate::{
    FlowLinkEvent, FlowLinkLine, KeyedWhaleRecord, WHALE_RETENTION_DAYS, WhaleDayPoll, WhaleDayTailer, WhaleLogRecord, WhaleLogWriter, flow_links_dir, local_whale_log_path, prune_old_whale_files,
    read_flow_links, read_whale_log_file, whales_day_dir,
};

pub const COLLECTOR_LINK_STALE_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Debug, PartialEq, Eq)]
pub struct InitialWhaleRestore {
    pub local: Vec<WhaleLogRecord>,
    pub collector: Vec<KeyedWhaleRecord>,
    pub collector_active: bool,
}

pub enum CollectorPollOutcome {
    Idle,
    Promoted,
    Batch { poll: WhaleDayPoll, collector_active: bool },
    Demoted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CollectorLinksState {
    Absent,
    Live,
    Down,
}

#[derive(Debug)]
pub struct CollectorTailPoll {
    pub poll: WhaleDayPoll,
    pub links_state: CollectorLinksState,
    pub active: bool,
}

pub struct CollectorWhaleTail {
    shared_dir: PathBuf,
    day: KstDate,
    link_stale_timeout: Duration,
    tailer: WhaleDayTailer,
    links_probe: CollectorLinksProbe,
}

impl CollectorWhaleTail {
    pub fn new(shared_dir: PathBuf, day: KstDate, link_stale_timeout: Duration) -> CollectorWhaleTail {
        let day_str = day.yyyymmdd();
        CollectorWhaleTail {
            tailer: WhaleDayTailer::new(whales_day_dir(&shared_dir, &day_str)),
            links_probe: CollectorLinksProbe::new(flow_links_dir(&shared_dir, &day_str)),
            shared_dir,
            day,
            link_stale_timeout,
        }
    }

    pub fn shared_dir(&self) -> &Path {
        &self.shared_dir
    }

    pub fn day(&self) -> KstDate {
        self.day
    }

    pub fn reset_day(&mut self, day: KstDate) {
        self.day = day;
        let day_str = day.yyyymmdd();
        self.tailer = WhaleDayTailer::new(whales_day_dir(&self.shared_dir, &day_str));
        self.links_probe = CollectorLinksProbe::new(flow_links_dir(&self.shared_dir, &day_str));
    }

    pub fn poll(&mut self, now: KstTime) -> CollectorTailPoll {
        let poll = self.tailer.poll();
        let links_state = self.links_probe.poll(now, self.link_stale_timeout);
        let active = collector_is_active(links_state, poll.files_present);
        CollectorTailPoll { poll, links_state, active }
    }
}

struct CachedLinkFile {
    stamp: FileStamp,
    live: bool,
    last_t: Option<i64>,
}

struct CollectorLinksProbe {
    links_dir: PathBuf,
    cached: BTreeMap<String, CachedLinkFile>,
}

impl CollectorLinksProbe {
    fn new(links_dir: PathBuf) -> CollectorLinksProbe {
        CollectorLinksProbe { links_dir, cached: BTreeMap::new() }
    }

    fn poll(&mut self, now: KstTime, stale_timeout: Duration) -> CollectorLinksState {
        let files = list_link_files(&self.links_dir);
        if files.is_empty() {
            self.cached.clear();
            return CollectorLinksState::Absent;
        }
        let present: BTreeSet<String> = files.iter().map(|(key, _)| key.clone()).collect();
        self.cached.retain(|key, _| present.contains(key));
        for (key, path) in files {
            let Ok(Some(stamp)) = read_path_stamp(&path) else {
                continue;
            };
            if self.cached.get(&key).is_some_and(|entry| entry.stamp == stamp) {
                continue;
            }
            if let Ok(events) = read_flow_links(&path) {
                let (live, last_t) = summarize_link_events(events);
                self.cached.insert(key, CachedLinkFile { stamp, live, last_t });
            }
        }
        let now_ms = now.unix().saturating_mul(1_000);
        let stale_ms = i64::try_from(stale_timeout.as_millis()).unwrap_or(i64::MAX);
        let any_live = self.cached.values().any(|entry| entry.live && entry.last_t.is_some_and(|last| now_ms.saturating_sub(last) <= stale_ms));
        if any_live { CollectorLinksState::Live } else { CollectorLinksState::Down }
    }
}

fn list_link_files(links_dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = fs::read_dir(links_dir) else {
        return Vec::new();
    };
    let mut files: Vec<(String, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if name.starts_with('.') {
                return None;
            }
            let key = name.strip_suffix(".jsonl")?;
            if key.is_empty() {
                return None;
            }
            Some((key.to_owned(), entry.path()))
        })
        .collect();
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

fn summarize_link_events(mut events: Vec<FlowLinkLine>) -> (bool, Option<i64>) {
    events.sort_by_key(|line| line.t);
    let mut live = false;
    let mut last_t = None;
    for line in events {
        match line.event {
            FlowLinkEvent::Start => live = false,
            FlowLinkEvent::Live => live = true,
            FlowLinkEvent::Alive => {}
            FlowLinkEvent::Down | FlowLinkEvent::End => live = false,
        }
        last_t = Some(line.t);
    }
    (live, last_t)
}

fn collector_is_active(links_state: CollectorLinksState, files_present: usize) -> bool {
    match links_state {
        CollectorLinksState::Live => true,
        CollectorLinksState::Down => false,
        CollectorLinksState::Absent => files_present > 0,
    }
}

pub struct WhaleSourceState {
    local_dir: PathBuf,
    active_day: KstDate,
    collector_active: bool,
    link_stale_timeout: Duration,
    collector: Option<CollectorWhaleTail>,
    local_writer: Option<(KstDate, WhaleLogWriter)>,
    local_pruned_day: Option<KstDate>,
}

impl WhaleSourceState {
    pub fn new(shared_dir: Option<PathBuf>, local_dir: PathBuf, active_day: KstDate) -> WhaleSourceState {
        Self::with_link_stale_timeout(shared_dir, local_dir, active_day, COLLECTOR_LINK_STALE_TIMEOUT)
    }

    pub fn with_link_stale_timeout(shared_dir: Option<PathBuf>, local_dir: PathBuf, active_day: KstDate, link_stale_timeout: Duration) -> WhaleSourceState {
        let collector = shared_dir.map(|dir| CollectorWhaleTail::new(dir, active_day, link_stale_timeout));
        WhaleSourceState {
            local_dir,
            active_day,
            collector_active: false,
            link_stale_timeout,
            collector,
            local_writer: None,
            local_pruned_day: None,
        }
    }

    pub fn active_day(&self) -> KstDate {
        self.active_day
    }

    pub fn is_collector_active(&self) -> bool {
        self.collector_active
    }

    pub fn has_open_writer(&self) -> bool {
        self.local_writer.is_some()
    }

    pub fn initial_restore(&mut self, now: KstTime) -> InitialWhaleRestore {
        self.prune_local_if_needed(self.active_day);
        let path = local_whale_log_path(&self.local_dir, &self.active_day.yyyymmdd());
        let local = match read_whale_log_file(&path) {
            Ok(records) => records,
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "로컬 고래 로그를 읽지 못했습니다");
                Vec::new()
            }
        };
        let mut collector = Vec::new();
        let mut collector_active = false;
        if let Some(tail) = &mut self.collector {
            let result = tail.poll(now);
            collector_active = result.active;
            self.collector_active = collector_active;
            collector = result.poll.records;
        }
        InitialWhaleRestore { local, collector, collector_active }
    }

    pub fn poll_collector(&mut self, shared_dir_now: Option<&Path>, now: KstTime) -> CollectorPollOutcome {
        match shared_dir_now {
            Some(dir) if self.collector.as_ref().map(CollectorWhaleTail::shared_dir) != Some(dir) => {
                self.collector = Some(CollectorWhaleTail::new(dir.to_path_buf(), self.active_day, self.link_stale_timeout));
            }
            None if self.collector.is_some() => {
                self.collector = None;
            }
            _ => {}
        }
        let Some(tail) = self.collector.as_mut() else {
            if self.collector_active {
                self.collector_active = false;
                return CollectorPollOutcome::Demoted;
            }
            return CollectorPollOutcome::Idle;
        };
        let result = tail.poll(now);
        let should_be_active = result.active;
        if !result.poll.records.is_empty() {
            if should_be_active {
                self.collector_active = true;
                if let Some((_, writer)) = self.local_writer.take() {
                    let _ = writer.sync();
                }
            } else {
                self.collector_active = false;
            }
            return CollectorPollOutcome::Batch { poll: result.poll, collector_active: should_be_active };
        }
        if should_be_active && !self.collector_active {
            self.collector_active = true;
            if let Some((_, writer)) = self.local_writer.take() {
                let _ = writer.sync();
            }
            return CollectorPollOutcome::Promoted;
        }
        if !should_be_active && self.collector_active {
            self.collector_active = false;
            return CollectorPollOutcome::Demoted;
        }
        CollectorPollOutcome::Idle
    }

    pub fn append_local(&mut self, entries: Vec<(KstDate, WhaleLogRecord)>) {
        if self.collector_active || entries.is_empty() {
            return;
        }
        let mut by_day: BTreeMap<KstDate, Vec<WhaleLogRecord>> = BTreeMap::new();
        for (day, record) in entries {
            if day == self.active_day {
                by_day.entry(day).or_default().push(record);
            }
        }
        for (day, mut batch) in by_day {
            self.prune_local_if_needed(day);
            let result = self.local_writer_for(day).and_then(|writer| writer.append_next_batch(&mut batch));
            if let Err(error) = result {
                tracing::warn!(%error, day = %day.yyyymmdd(), "로컬 고래 로그를 쓰지 못했습니다");
                self.local_writer = None;
            }
        }
    }

    pub fn rollover(&mut self, new_day: KstDate, shared_dir_now: Option<&Path>) -> bool {
        if self.active_day == new_day {
            return false;
        }
        self.active_day = new_day;
        self.collector_active = false;
        if let Some((_, writer)) = self.local_writer.take() {
            let _ = writer.sync();
        }
        if let Some(dir) = shared_dir_now {
            self.collector = Some(CollectorWhaleTail::new(dir.to_path_buf(), new_day, self.link_stale_timeout));
        } else if let Some(tail) = self.collector.as_mut() {
            tail.reset_day(new_day);
        }
        self.prune_local_if_needed(new_day);
        true
    }

    pub fn finish(&mut self) {
        if let Some((_, writer)) = self.local_writer.take() {
            let _ = writer.sync();
        }
    }

    fn local_writer_for(&mut self, day: KstDate) -> std::io::Result<&mut WhaleLogWriter> {
        if self.local_writer.as_ref().is_none_or(|(open_day, _)| *open_day != day) {
            if let Some((_, prev)) = self.local_writer.take() {
                let _ = prev.sync();
            }
            let path = local_whale_log_path(&self.local_dir, &day.yyyymmdd());
            let writer = WhaleLogWriter::open(&path)?;
            self.local_writer = Some((day, writer));
        }
        Ok(&mut self.local_writer.as_mut().expect("opened local writer").1)
    }

    fn prune_local_if_needed(&mut self, day: KstDate) {
        if self.local_pruned_day == Some(day) {
            return;
        }
        if let Ok(date_u32) = day.yyyymmdd().parse::<u32>()
            && let Err(error) = prune_old_whale_files(&self.local_dir, date_u32, WHALE_RETENTION_DAYS)
        {
            tracing::warn!(%error, day = %day.yyyymmdd(), "오래된 로컬 고래 로그를 정리하지 못했습니다");
        }
        self.local_pruned_day = Some(day);
    }
}
