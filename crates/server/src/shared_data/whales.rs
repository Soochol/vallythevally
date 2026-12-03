use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::format::{FEED_EXTENSION, file_identity};
use super::symbol_flow::{complete_jsonl_prefix, head_matches};

pub const WHALES_FOLDER: &str = "whales";
pub const WHALE_MIN_AMOUNT_WON: i64 = 10_000_000;
pub const WHALE_RETENTION_DAYS: usize = 7;

const DATE_FOLDER_LEN: usize = 8;
const HEAD_FINGERPRINT_LEN: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WhaleLogSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WhaleLogVenue {
    Krx,
    Nxt,
    Combined,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhaleLogRecord {
    pub seq: u64,
    pub at_ms: i64,
    pub sec: u32,
    pub symbol: String,
    pub side: WhaleLogSide,
    pub price_won: i64,
    pub qty: u64,
    pub amount_won: i64,
    pub venue: WhaleLogVenue,
}

pub fn whales_root_dir(shared_dir: &Path) -> PathBuf {
    shared_dir.join(WHALES_FOLDER)
}

pub fn whales_day_dir(shared_dir: &Path, observation_date: &str) -> PathBuf {
    whales_root_dir(shared_dir).join(observation_date)
}

pub fn whale_log_path(shared_dir: &Path, observation_date: &str, key_name: &str) -> PathBuf {
    whales_day_dir(shared_dir, observation_date).join(format!("{key_name}.{FEED_EXTENSION}"))
}

pub fn local_whale_log_path(whales_dir: &Path, observation_date: &str) -> PathBuf {
    whales_dir.join(format!("{observation_date}.{FEED_EXTENSION}"))
}

pub fn list_whale_key_files(day_dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = fs::read_dir(day_dir) else {
        return Vec::new();
    };
    let suffix = format!(".{FEED_EXTENSION}");
    let mut files: Vec<(String, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if name.starts_with('.') {
                return None;
            }
            let key = name.strip_suffix(&suffix)?;
            if key.is_empty() {
                return None;
            }
            Some((key.to_owned(), entry.path()))
        })
        .collect();
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

pub struct WhaleLogWriter {
    file: File,
    last_seq: u64,
}

impl WhaleLogWriter {
    pub fn open(path: &Path) -> io::Result<WhaleLogWriter> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path)?;
        let mut bytes = Vec::new();
        file.seek(SeekFrom::Start(0))?;
        file.read_to_end(&mut bytes)?;
        let complete = complete_jsonl_prefix(&bytes);
        let complete_len = complete.len() as u64;
        if complete_len < bytes.len() as u64 {
            file.set_len(complete_len)?;
        }
        let mut last_seq = 0u64;
        for line in complete.split(|b| *b == b'\n') {
            if line.is_empty() {
                continue;
            }
            if let Ok(record) = serde_json::from_slice::<WhaleLogRecord>(line) {
                last_seq = last_seq.max(record.seq);
            }
        }
        file.seek(SeekFrom::End(0))?;
        Ok(WhaleLogWriter { file, last_seq })
    }

    pub fn last_seq(&self) -> u64 {
        self.last_seq
    }

    pub fn append_batch(&mut self, records: &[WhaleLogRecord]) -> io::Result<()> {
        if records.is_empty() {
            return Ok(());
        }
        let mut buf = Vec::with_capacity(records.len().saturating_mul(112));
        let mut max_seq = self.last_seq;
        for record in records {
            serde_json::to_writer(&mut buf, record).map_err(io::Error::other)?;
            buf.push(b'\n');
            max_seq = max_seq.max(record.seq);
        }
        let before_len = self.file.stream_position()?;
        if let Err(error) = self.file.write_all(&buf) {
            let _ = self.file.set_len(before_len);
            let _ = self.file.seek(SeekFrom::Start(before_len));
            return Err(error);
        }
        self.last_seq = max_seq;
        Ok(())
    }

    pub fn append_next_batch(&mut self, records: &mut [WhaleLogRecord]) -> io::Result<()> {
        if records.is_empty() {
            return Ok(());
        }
        let mut next_seq = self.last_seq;
        for record in records.iter_mut() {
            next_seq = next_seq.saturating_add(1);
            record.seq = next_seq;
        }
        self.append_batch(records)
    }

    pub fn append_one(&mut self, record: &WhaleLogRecord) -> io::Result<()> {
        self.append_batch(std::slice::from_ref(record))
    }

    pub fn sync(&self) -> io::Result<()> {
        self.file.sync_data()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WhaleLogPoll {
    pub reset: bool,
    pub generation: u64,
    pub records: Vec<WhaleLogRecord>,
    pub skipped_lines: u64,
}

#[derive(Debug, Clone, Default)]
pub struct WhaleLogCursor {
    initialized: bool,
    identity: u64,
    offset: u64,
    head: Vec<u8>,
    last_seq: u64,
    generation: u64,
}

impl WhaleLogCursor {
    pub fn offset(&self) -> u64 {
        self.offset
    }

    pub fn last_seq(&self) -> u64 {
        self.last_seq
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn poll(&mut self, path: &Path) -> io::Result<WhaleLogPoll> {
        let mut file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(WhaleLogPoll::default()),
            Err(error) => return Err(error),
        };
        let meta = file.metadata()?;
        let len = meta.len();
        let identity = file_identity(&meta);
        let replaced = self.initialized && (self.identity != identity || len < self.offset || !head_matches(&mut file, &self.head));
        if replaced {
            self.identity = identity;
            self.offset = 0;
            self.head.clear();
            self.last_seq = 0;
            self.generation = self.generation.wrapping_add(1);
        } else if !self.initialized {
            self.initialized = true;
            self.identity = identity;
        }
        if len == self.offset {
            return Ok(WhaleLogPoll { reset: replaced, generation: self.generation, records: Vec::new(), skipped_lines: 0 });
        }
        let mut chunk = Vec::new();
        file.seek(SeekFrom::Start(self.offset))?;
        file.read_to_end(&mut chunk)?;
        let complete = complete_jsonl_prefix(&chunk);
        let complete_len = complete.len();
        let mut records = Vec::new();
        let mut skipped_lines = 0u64;
        for line in complete.split(|b| *b == b'\n') {
            if line.is_empty() {
                continue;
            }
            match serde_json::from_slice::<WhaleLogRecord>(line) {
                Ok(record) => {
                    if record.seq > self.last_seq {
                        self.last_seq = record.seq;
                        records.push(record);
                    }
                }
                Err(_) => {
                    skipped_lines += 1;
                }
            }
        }
        self.offset += complete_len as u64;
        if self.head.len() < HEAD_FINGERPRINT_LEN && self.offset > 0 {
            let target_len = (self.offset as usize).min(HEAD_FINGERPRINT_LEN);
            let mut prefix = vec![0u8; target_len];
            if file.seek(SeekFrom::Start(0)).and_then(|_| file.read_exact(&mut prefix)).is_ok() {
                self.head = prefix;
            }
        }
        Ok(WhaleLogPoll { reset: replaced, generation: self.generation, records, skipped_lines })
    }
}

pub fn read_whale_log_file(path: &Path) -> io::Result<Vec<WhaleLogRecord>> {
    let mut cursor = WhaleLogCursor::default();
    Ok(cursor.poll(path)?.records)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyedWhaleRecord {
    pub key: String,
    pub generation: u64,
    pub record: WhaleLogRecord,
}

#[derive(Debug, Clone, Default)]
pub struct WhaleDayPoll {
    pub files_present: usize,
    pub records: Vec<KeyedWhaleRecord>,
    pub skipped_lines: u64,
    pub any_reset: bool,
    pub advanced: bool,
}

pub struct WhaleDayTailer {
    day_dir: PathBuf,
    cursors: BTreeMap<String, WhaleLogCursor>,
}

impl WhaleDayTailer {
    pub fn new(day_dir: PathBuf) -> WhaleDayTailer {
        WhaleDayTailer { day_dir, cursors: BTreeMap::new() }
    }

    pub fn day_dir(&self) -> &Path {
        &self.day_dir
    }

    pub fn reset_day(&mut self, day_dir: PathBuf) {
        self.day_dir = day_dir;
        self.cursors.clear();
    }

    pub fn poll(&mut self) -> WhaleDayPoll {
        let files = list_whale_key_files(&self.day_dir);
        let mut out = WhaleDayPoll {
            files_present: files.len(),
            records: Vec::new(),
            skipped_lines: 0,
            any_reset: false,
            advanced: false,
        };
        for (key, path) in files {
            let cursor = self.cursors.entry(key.clone()).or_default();
            let prev_offset = cursor.offset();
            match cursor.poll(&path) {
                Ok(poll) => {
                    out.skipped_lines += poll.skipped_lines;
                    if poll.reset {
                        out.any_reset = true;
                    }
                    if cursor.offset() != prev_offset || !poll.records.is_empty() {
                        out.advanced = true;
                    }
                    for record in poll.records {
                        out.records.push(KeyedWhaleRecord { key: key.clone(), generation: poll.generation, record });
                    }
                }
                Err(error) => {
                    tracing::warn!(path = %path.display(), %error, "공용 고래 로그를 읽지 못했습니다");
                }
            }
        }
        out.records.sort_by(|a, b| {
            a.record
                .at_ms
                .cmp(&b.record.at_ms)
                .then_with(|| a.record.sec.cmp(&b.record.sec))
                .then_with(|| a.key.cmp(&b.key))
                .then_with(|| a.record.seq.cmp(&b.record.seq))
        });
        out
    }
}

pub fn prune_old_whale_dirs(root: &Path, current_date: u32, keep_days: usize) -> io::Result<usize> {
    prune_old_whale_entries(
        root,
        current_date,
        keep_days,
        |name, file_type| file_type.is_dir().then(|| parse_eight_digit_date(name)).flatten(),
        |path| {
            if let Ok(meta) = fs::symlink_metadata(path)
                && meta.file_type().is_dir()
            {
                fs::remove_dir_all(path)?;
                return Ok(true);
            }
            Ok(false)
        },
    )
}

pub fn prune_old_whale_files(root: &Path, current_date: u32, keep_days: usize) -> io::Result<usize> {
    let suffix = format!(".{FEED_EXTENSION}");
    prune_old_whale_entries(
        root,
        current_date,
        keep_days,
        |name, file_type| {
            file_type
                .is_file()
                .then(|| name.strip_suffix(&suffix).and_then(parse_eight_digit_date))
                .flatten()
        },
        |path| {
            if let Ok(meta) = fs::symlink_metadata(path)
                && meta.file_type().is_file()
            {
                fs::remove_file(path)?;
                return Ok(true);
            }
            Ok(false)
        },
    )
}

fn prune_old_whale_entries(
    root: &Path,
    current_date: u32,
    keep_days: usize,
    parse_entry: impl Fn(&str, fs::FileType) -> Option<u32>,
    remove_entry: impl Fn(&Path) -> io::Result<bool>,
) -> io::Result<usize> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    };
    let mut dates = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        let Some(parsed) = parse_entry(name_str, entry.file_type()?) else {
            continue;
        };
        dates.push((parsed, entry.path()));
    }
    if !dates.iter().any(|(d, _)| *d == current_date) {
        dates.push((current_date, root.join(current_date.to_string())));
    }
    dates.sort_unstable_by_key(|entry| std::cmp::Reverse(entry.0));
    let mut removed = 0usize;
    for (date, path) in dates.into_iter().skip(keep_days) {
        if date == current_date {
            continue;
        }
        if remove_entry(&path)? {
            removed += 1;
        }
    }
    Ok(removed)
}

fn parse_eight_digit_date(text: &str) -> Option<u32> {
    if text.len() != DATE_FOLDER_LEN || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse::<u32>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_record(seq: u64, at_ms: i64, symbol: &str, side: WhaleLogSide) -> WhaleLogRecord {
        WhaleLogRecord {
            seq,
            at_ms,
            sec: 32_412,
            symbol: symbol.to_owned(),
            side,
            price_won: 78_200,
            qty: 1_500,
            amount_won: 117_300_000,
            venue: WhaleLogVenue::Krx,
        }
    }

    #[test]
    fn record_json_matches_camel_case_wire_format() {
        let record = sample_record(142, 1_796_259_612_340, "005930", WhaleLogSide::Buy);
        let json = serde_json::to_string(&record).unwrap();
        assert_eq!(
            json,
            r#"{"seq":142,"atMs":1796259612340,"sec":32412,"symbol":"005930","side":"buy","priceWon":78200,"qty":1500,"amountWon":117300000,"venue":"krx"}"#
        );
        let parsed: WhaleLogRecord = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, record);
    }

    #[test]
    fn writer_truncates_incomplete_tail_and_recovers_last_seq_on_reopen() {
        let tmp = tempfile::tempdir().unwrap();
        let path = whale_log_path(tmp.path(), "20261203", "collect-01");
        let r1 = sample_record(1, 1_796_259_612_000, "005930", WhaleLogSide::Buy);
        let r2 = sample_record(2, 1_796_259_613_000, "000660", WhaleLogSide::Sell);
        {
            let mut writer = WhaleLogWriter::open(&path).unwrap();
            writer.append_batch(&[r1.clone(), r2.clone()]).unwrap();
            writer.sync().unwrap();
        }
        let mut raw = OpenOptions::new().append(true).open(&path).unwrap();
        raw.write_all(br#"{"seq":3,"atMs":17962596"#).unwrap();
        drop(raw);

        let mut reopened = WhaleLogWriter::open(&path).unwrap();
        assert_eq!(reopened.last_seq(), 2);
        let r3 = sample_record(3, 1_796_259_614_000, "035420", WhaleLogSide::Buy);
        reopened.append_one(&r3).unwrap();

        let all = read_whale_log_file(&path).unwrap();
        assert_eq!(all, vec![r1, r2, r3]);
    }

    #[test]
    fn cursor_tails_incrementally_ignores_partial_tail_and_enforces_monotonic_seq() {
        let tmp = tempfile::tempdir().unwrap();
        let path = whale_log_path(tmp.path(), "20261203", "collect-01");
        let r1 = sample_record(1, 1_796_259_612_000, "005930", WhaleLogSide::Buy);
        let r2 = sample_record(2, 1_796_259_613_000, "000660", WhaleLogSide::Sell);
        let dup_seq = sample_record(2, 1_796_259_613_500, "000660", WhaleLogSide::Sell);
        let r3 = sample_record(3, 1_796_259_614_000, "035420", WhaleLogSide::Buy);

        let mut writer = WhaleLogWriter::open(&path).unwrap();
        writer.append_batch(&[r1.clone(), r2.clone()]).unwrap();

        let mut cursor = WhaleLogCursor::default();
        let first = cursor.poll(&path).unwrap();
        assert!(!first.reset);
        assert_eq!(first.records, vec![r1.clone(), r2.clone()]);
        assert_eq!(cursor.last_seq(), 2);

        let empty = cursor.poll(&path).unwrap();
        assert!(empty.records.is_empty());

        let mut raw = OpenOptions::new().append(true).open(&path).unwrap();
        let line_dup = serde_json::to_string(&dup_seq).unwrap();
        let line_r3 = serde_json::to_string(&r3).unwrap();
        raw.write_all(format!("{line_dup}\nnot-json\n{line_r3}\n{{\"seq\":4,\"partial\":").as_bytes()).unwrap();
        drop(raw);

        let second = cursor.poll(&path).unwrap();
        assert!(!second.reset);
        assert_eq!(second.records, vec![r3]);
        assert_eq!(second.skipped_lines, 1);
        assert_eq!(cursor.last_seq(), 3);
    }

    #[test]
    fn cursor_detects_file_replacement_and_bumps_generation() {
        let tmp = tempfile::tempdir().unwrap();
        let path = whale_log_path(tmp.path(), "20261203", "collect-01");
        let r1 = sample_record(1, 1_796_259_612_000, "005930", WhaleLogSide::Buy);
        let r2 = sample_record(2, 1_796_259_613_000, "000660", WhaleLogSide::Sell);
        {
            let mut writer = WhaleLogWriter::open(&path).unwrap();
            writer.append_batch(&[r1.clone(), r2.clone()]).unwrap();
        }
        let mut cursor = WhaleLogCursor::default();
        let first = cursor.poll(&path).unwrap();
        assert_eq!(first.generation, 0);
        assert_eq!(first.records.len(), 2);

        fs::remove_file(&path).unwrap();
        let replacement = sample_record(1, 1_796_259_620_000, "035420", WhaleLogSide::Buy);
        {
            let mut writer = WhaleLogWriter::open(&path).unwrap();
            writer.append_one(&replacement).unwrap();
        }
        let second = cursor.poll(&path).unwrap();
        assert!(second.reset);
        assert_eq!(second.generation, 1);
        assert_eq!(second.records, vec![replacement]);
    }

    #[test]
    fn day_tailer_merges_multiple_keys_in_at_ms_order_and_tails_incrementally() {
        let tmp = tempfile::tempdir().unwrap();
        let day_dir = whales_day_dir(tmp.path(), "20261203");
        let k1_path = whale_log_path(tmp.path(), "20261203", "collect-01");
        let k2_path = whale_log_path(tmp.path(), "20261203", "collect-02");
        let a = sample_record(1, 1_796_259_612_000, "005930", WhaleLogSide::Buy);
        let b = sample_record(1, 1_796_259_611_000, "000660", WhaleLogSide::Sell);
        let c = sample_record(2, 1_796_259_613_000, "005930", WhaleLogSide::Sell);

        let mut w1 = WhaleLogWriter::open(&k1_path).unwrap();
        let mut w2 = WhaleLogWriter::open(&k2_path).unwrap();
        w1.append_one(&a).unwrap();
        w2.append_one(&b).unwrap();

        let mut tailer = WhaleDayTailer::new(day_dir);
        let first = tailer.poll();
        assert_eq!(first.files_present, 2);
        let symbols: Vec<&str> = first.records.iter().map(|r| r.record.symbol.as_str()).collect();
        assert_eq!(symbols, vec!["000660", "005930"]);

        w1.append_one(&c).unwrap();
        let second = tailer.poll();
        assert_eq!(second.records.len(), 1);
        assert_eq!(second.records[0].record, c);
    }

    #[test]
    fn prunes_whale_dirs_and_local_files_outside_seven_days() {
        let tmp = tempfile::tempdir().unwrap();
        let shared_root = whales_root_dir(tmp.path());
        for day in 20261120..=20261129 {
            fs::create_dir_all(shared_root.join(day.to_string())).unwrap();
        }
        fs::create_dir_all(shared_root.join("notes")).unwrap();
        fs::write(shared_root.join("20261101"), b"keep").unwrap();

        let removed_dirs = prune_old_whale_dirs(&shared_root, 20261130, WHALE_RETENTION_DAYS).unwrap();
        assert_eq!(removed_dirs, 4);
        let mut remaining_dirs: Vec<String> = fs::read_dir(&shared_root)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        remaining_dirs.sort();
        assert_eq!(
            remaining_dirs,
            ["20261101", "20261124", "20261125", "20261126", "20261127", "20261128", "20261129", "notes"]
        );

        let local_root = tmp.path().join("local-whales");
        fs::create_dir_all(&local_root).unwrap();
        for day in 20261120..=20261129 {
            fs::write(local_whale_log_path(&local_root, &day.to_string()), b"").unwrap();
        }
        fs::write(local_root.join("readme.txt"), b"keep").unwrap();

        let removed_files = prune_old_whale_files(&local_root, 20261130, WHALE_RETENTION_DAYS).unwrap();
        assert_eq!(removed_files, 4);
        let mut remaining_files: Vec<String> = fs::read_dir(&local_root)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        remaining_files.sort();
        assert_eq!(
            remaining_files,
            [
                "20261124.jsonl",
                "20261125.jsonl",
                "20261126.jsonl",
                "20261127.jsonl",
                "20261128.jsonl",
                "20261129.jsonl",
                "readme.txt",
            ]
        );
    }

    #[test]
    fn append_next_batch_assigns_strictly_monotonic_seqs_even_when_input_overlaps_base_seq() {
        let tmp = tempfile::tempdir().unwrap();
        let path = local_whale_log_path(tmp.path(), "20261203");
        let mut writer = WhaleLogWriter::open(&path).unwrap();
        let mut first = vec![sample_record(1, 1_796_259_612_000, "005930", WhaleLogSide::Buy)];
        writer.append_next_batch(&mut first).unwrap();

        let mut second = vec![
            sample_record(1, 1_796_259_613_000, "000660", WhaleLogSide::Sell),
            sample_record(2, 1_796_259_614_000, "035420", WhaleLogSide::Buy),
        ];
        writer.append_next_batch(&mut second).unwrap();
        let all = read_whale_log_file(&path).unwrap();
        let seqs: Vec<u64> = all.iter().map(|r| r.seq).collect();
        assert_eq!(seqs, vec![1, 2, 3]);
    }

    #[test]
    fn day_tailer_keeps_cursor_across_transient_file_absence_and_bumps_generation_on_replacement() {
        let tmp = tempfile::tempdir().unwrap();
        let day_dir = whales_day_dir(tmp.path(), "20261203");
        let k1_path = whale_log_path(tmp.path(), "20261203", "collect-01");
        let hidden_path = day_dir.join(".collect-01.tmp");
        let r1 = sample_record(1, 1_796_259_612_000, "005930", WhaleLogSide::Buy);
        let r2 = sample_record(2, 1_796_259_613_000, "000660", WhaleLogSide::Sell);
        {
            let mut w1 = WhaleLogWriter::open(&k1_path).unwrap();
            w1.append_one(&r1).unwrap();
        }
        let mut tailer = WhaleDayTailer::new(day_dir);
        let first = tailer.poll();
        assert_eq!(first.records.len(), 1);
        assert!(first.advanced);

        fs::rename(&k1_path, &hidden_path).unwrap();
        let absent = tailer.poll();
        assert_eq!(absent.files_present, 0);
        assert!(absent.records.is_empty());

        fs::rename(&hidden_path, &k1_path).unwrap();
        let restored = tailer.poll();
        assert_eq!(restored.files_present, 1);
        assert!(restored.records.is_empty());
        assert!(!restored.any_reset);

        fs::remove_file(&k1_path).unwrap();
        {
            let mut replaced = WhaleLogWriter::open(&k1_path).unwrap();
            replaced.append_one(&r2).unwrap();
        }
        let after_replace = tailer.poll();
        assert!(after_replace.any_reset);
        assert_eq!(after_replace.records.len(), 1);
        assert_eq!(after_replace.records[0].generation, 1);
        assert_eq!(after_replace.records[0].record, r2);
    }
}
