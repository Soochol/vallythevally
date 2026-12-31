use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::HistoryError;
use super::open::HistoryReader;
use crate::file_stamp::file_stamp;

struct OpenReader {
    path: PathBuf,
    identity: u64,
    reader: HistoryReader,
}

#[derive(Default)]
pub(crate) struct ReusedReader {
    open: Mutex<Option<OpenReader>>,
}

pub(crate) fn shared_history_path(shared_dir: &Path) -> PathBuf {
    shared_dir.join("history").join("history.db")
}

impl ReusedReader {
    pub(crate) async fn at(&self, path: &Path) -> Result<Option<HistoryReader>, HistoryError> {
        let Some(stamp) = file_stamp(path).await else { return Ok(None) };
        if let Some(open) = self.open.lock().expect("시세 창고 리더 잠금").as_ref()
            && open.path == path
            && open.identity == stamp.identity
        {
            return Ok(Some(open.reader.clone()));
        }
        let Some(reader) = HistoryReader::open(path).await? else { return Ok(None) };
        *self.open.lock().expect("시세 창고 리더 잠금") = Some(OpenReader { path: path.to_owned(), identity: stamp.identity, reader: reader.clone() });
        Ok(Some(reader))
    }
}
