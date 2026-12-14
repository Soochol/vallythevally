use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use server::shared_data::{Board, DataKind, SymbolsBody};
use server::symbols::Directory;
use tokio::sync::watch;

pub const POLL_INTERVAL: Duration = Duration::from_secs(30);

pub fn watch_symbols(shared_dir: PathBuf, interval: Duration, mut stop: watch::Receiver<bool>) -> (watch::Receiver<Option<Arc<Directory>>>, tokio::task::JoinHandle<()>) {
    let (sender, receiver) = watch::channel(None);
    let board = Arc::new(Board::<SymbolsBody>::new(DataKind::Symbols));
    let task = tokio::spawn(async move {
        let mut last_loaded: Option<Arc<server::shared_data::Loaded<SymbolsBody>>> = None;
        loop {
            if *stop.borrow() {
                return;
            }
            let dir = shared_dir.clone();
            let poll_board = board.clone();
            let current = tokio::task::spawn_blocking(move || {
                poll_board.poll(&dir);
                poll_board.current()
            })
            .await;
            if let Ok(Some(loaded)) = current {
                let changed = last_loaded.as_ref().is_none_or(|prev| !Arc::ptr_eq(prev, &loaded));
                if changed {
                    let directory = Arc::new(server::symbols::directory_of_body(&loaded.body));
                    last_loaded = Some(loaded);
                    let _ = sender.send(Some(directory));
                }
            }
            if sender.is_closed() || *stop.borrow() {
                return;
            }
            tokio::select! {
                biased;
                _ = stop.wait_for(|stopped| *stopped) => return,
                _ = tokio::time::sleep(interval) => {}
            }
        }
    });
    (receiver, task)
}
