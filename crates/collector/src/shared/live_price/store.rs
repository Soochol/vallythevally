use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use domain::KstDate;
use shared_data::{Broker, DataKind, Header, LivePricesBody, LiveStockPrices, SourceKey, live_price_path, read_own_live_prices, replace_snapshot_at};

use crate::protocol::KeyName;

pub trait LivePriceStore: Send {
    fn load(&mut self, date: u32) -> io::Result<Vec<LiveStockPrices>>;
    fn save(&mut self, date: u32, stocks: Vec<LiveStockPrices>, written_at: i64) -> io::Result<()>;
}

pub struct FileLivePriceStore {
    shared_dir: PathBuf,
    key: KeyName,
    pruned_date: Option<u32>,
}

impl FileLivePriceStore {
    pub fn new(shared_dir: PathBuf, key: KeyName) -> FileLivePriceStore {
        FileLivePriceStore { shared_dir, key, pruned_date: None }
    }

    fn prune_if_new_date(&mut self, date: u32) {
        if self.pruned_date == Some(date) {
            return;
        }
        match remove_date_folders_before(&self.shared_dir.join(DataKind::LivePrice.folder()), date) {
            Ok(()) => self.pruned_date = Some(date),
            Err(error) => tracing::warn!(%error, date, "지난 실시간 가격 날짜 폴더를 지우지 못했습니다"),
        }
    }
}

impl LivePriceStore for FileLivePriceStore {
    fn load(&mut self, date: u32) -> io::Result<Vec<LiveStockPrices>> {
        let date = date.to_string();
        if !live_price_path(&self.shared_dir, &date, self.key.as_str()).try_exists()? {
            return Ok(Vec::new());
        }
        read_own_live_prices(&self.shared_dir, &date, self.key.as_str()).map(|body| body.stocks).map_err(io::Error::other)
    }

    fn save(&mut self, date: u32, stocks: Vec<LiveStockPrices>, written_at: i64) -> io::Result<()> {
        let date_str = date.to_string();
        let observation_date = KstDate::parse_yyyymmdd(&date_str).ok_or_else(|| io::Error::other(format!("관측일을 읽지 못했습니다: {date}")))?;
        let sources = vec![SourceKey { key_name: self.key.as_str().to_owned(), broker: Broker::Kiwoom }];
        let header = Header::new(DataKind::LivePrice, observation_date, written_at, written_at, sources);
        replace_snapshot_at(live_price_path(&self.shared_dir, &date_str, self.key.as_str()), header, LivePricesBody { stocks })?;
        self.prune_if_new_date(date);
        Ok(())
    }
}

fn remove_date_folders_before(root: &Path, date: u32) -> io::Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let older = entry.file_name().to_str().and_then(KstDate::parse_yyyymmdd).and_then(|day| day.yyyymmdd().parse::<u32>().ok()).is_some_and(|day| day < date);
        if older && entry.file_type()?.is_dir() {
            match fs::remove_dir_all(entry.path()) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
    }
    Ok(())
}
