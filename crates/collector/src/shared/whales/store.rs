use std::io;
use std::path::PathBuf;

use server::shared_data::{
    WHALE_RETENTION_DAYS, WhaleLogRecord, WhaleLogSide, WhaleLogVenue, WhaleLogWriter, prune_old_whale_dirs, whale_log_path, whales_root_dir,
};

use crate::protocol::KeyName;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingWhale {
    pub at_ms: i64,
    pub sec: u32,
    pub symbol: String,
    pub side: WhaleLogSide,
    pub price_won: i64,
    pub qty: u64,
    pub amount_won: i64,
    pub venue: WhaleLogVenue,
}

pub trait WhaleStore: Send {
    fn append(&mut self, date: u32, entries: &[PendingWhale]) -> io::Result<()>;
    fn finish(&mut self) -> io::Result<()>;
}

pub struct FileWhaleStore {
    shared_dir: PathBuf,
    key: KeyName,
    open: Option<(u32, WhaleLogWriter)>,
    pruned_date: Option<u32>,
}

impl FileWhaleStore {
    pub fn new(shared_dir: PathBuf, key: KeyName) -> FileWhaleStore {
        FileWhaleStore { shared_dir, key, open: None, pruned_date: None }
    }

    fn prune_if_new_date(&mut self, date: u32) {
        if self.pruned_date == Some(date) {
            return;
        }
        if let Err(error) = prune_old_whale_dirs(&whales_root_dir(&self.shared_dir), date, WHALE_RETENTION_DAYS) {
            tracing::warn!(%error, date, "오래된 공용 고래 날짜 폴더를 지우지 못했습니다");
        }
        self.pruned_date = Some(date);
    }

    fn writer_for(&mut self, date: u32) -> io::Result<&mut WhaleLogWriter> {
        if self.open.as_ref().is_none_or(|(open_date, _)| *open_date != date) {
            if let Some((_, prev)) = self.open.take() {
                let _ = prev.sync();
            }
            let path = whale_log_path(&self.shared_dir, &date.to_string(), self.key.as_str());
            let writer = WhaleLogWriter::open(&path)?;
            self.open = Some((date, writer));
        }
        Ok(&mut self.open.as_mut().expect("방금 열었다").1)
    }
}

impl WhaleStore for FileWhaleStore {
    fn append(&mut self, date: u32, entries: &[PendingWhale]) -> io::Result<()> {
        if entries.is_empty() {
            return Ok(());
        }
        self.prune_if_new_date(date);
        let result = self.writer_for(date).and_then(|writer| {
            let base_seq = writer.last_seq();
            let records: Vec<WhaleLogRecord> = entries
                .iter()
                .enumerate()
                .map(|(index, entry)| WhaleLogRecord {
                    seq: base_seq + 1 + index as u64,
                    at_ms: entry.at_ms,
                    sec: entry.sec,
                    symbol: entry.symbol.clone(),
                    side: entry.side,
                    price_won: entry.price_won,
                    qty: entry.qty,
                    amount_won: entry.amount_won,
                    venue: entry.venue,
                })
                .collect();
            writer.append_batch(&records)
        });
        if result.is_err() {
            self.open = None;
        }
        result
    }

    fn finish(&mut self) -> io::Result<()> {
        match self.open.take() {
            Some((_, writer)) => writer.sync(),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use server::shared_data::read_whale_log_file;

    use super::*;

    fn sample_entry(at_ms: i64, symbol: &str) -> PendingWhale {
        PendingWhale {
            at_ms,
            sec: 32_412,
            symbol: symbol.to_owned(),
            side: WhaleLogSide::Buy,
            price_won: 78_200,
            qty: 1_500,
            amount_won: 117_300_000,
            venue: WhaleLogVenue::Krx,
        }
    }

    #[test]
    fn assigns_monotonic_seq_across_restarts_and_prunes_old_days() {
        let tmp = tempfile::tempdir().unwrap();
        let root = whales_root_dir(tmp.path());
        for day in 20261120..=20261128 {
            fs::create_dir_all(root.join(day.to_string())).unwrap();
        }
        let key = KeyName::parse("collect-01").unwrap();
        {
            let mut store = FileWhaleStore::new(tmp.path().to_owned(), key.clone());
            store.append(20261129, &[sample_entry(1_000, "005930"), sample_entry(2_000, "000660")]).unwrap();
            store.finish().unwrap();
        }
        {
            let mut restarted = FileWhaleStore::new(tmp.path().to_owned(), key.clone());
            restarted.append(20261129, &[sample_entry(3_000, "035420")]).unwrap();
            restarted.finish().unwrap();
        }

        let path = whale_log_path(tmp.path(), "20261129", "collect-01");
        let records = read_whale_log_file(&path).unwrap();
        let seqs: Vec<u64> = records.iter().map(|r| r.seq).collect();
        assert_eq!(seqs, vec![1, 2, 3]);

        let mut remaining: Vec<String> = fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        remaining.sort();
        assert_eq!(remaining, ["20261123", "20261124", "20261125", "20261126", "20261127", "20261128", "20261129"]);
    }
}
