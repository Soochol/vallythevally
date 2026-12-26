use std::path::{Path, PathBuf};
use std::sync::Arc;

use domain::KstDate;
use rest_pool::{LaneSpec, PoolSettings, RestPool};
use market_time::{Clock, kst};
use broker_io::instance::InstanceLock;
use broker_io::kiwoom::token_file::{Saved, SavedToken, TokenFile, credential_id};
use broker_io::kiwoom::transport::Transport;

pub fn token_of(lane: usize) -> String {
    format!("FAKE-TOKEN-lane-{lane}")
}

pub fn token_path(root: &Path, lane: usize) -> PathBuf {
    root.join(format!("lane-{lane}")).join("token.json")
}

fn credential(lane: usize) -> String {
    credential_id(&format!("FAKE-APPKEY-lane-{lane}"))
}

pub fn write_token(root: &Path, lane: usize, value: &str) {
    write_token_file(root, lane, Some(value));
}

pub fn write_token_file(root: &Path, lane: usize, value: Option<&str>) {
    let path = token_path(root, lane);
    let lock = InstanceLock::acquire(&path.with_file_name("collector.lock")).unwrap();
    let saved = Saved {
        credential: Some(credential(lane)),
        token: value.map(|value| SavedToken { value: value.to_owned(), expires_dt: "20991231000000".to_owned(), issued_at: 1_796_000_000 }),
        last_request_at: 1_796_000_000,
        ..Saved::default()
    };
    TokenFile::new(path, &lock).save(&saved).unwrap();
}

pub fn clock_on(day: KstDate) -> Clock {
    Clock::fake(kst(day, 10, 0, 0))
}

fn specs_of(root: &Path, lanes: usize, with_tokens: bool) -> Vec<LaneSpec> {
    (0..lanes)
        .map(|lane| {
            if with_tokens {
                write_token(root, lane, &token_of(lane));
            }
            LaneSpec { name: format!("collect-{lane:02}"), token_path: token_path(root, lane), credential: credential(lane) }
        })
        .collect()
}

pub fn pool_of(root: &Path, lanes: usize, with_tokens: bool, transport: Arc<dyn Transport>, clock: Clock, settings: PoolSettings) -> RestPool {
    RestPool::new(specs_of(root, lanes, with_tokens), transport, clock, settings)
}

pub fn unpaced_pool_of(root: &Path, lanes: usize, with_tokens: bool, transport: Arc<dyn Transport>, clock: Clock, settings: PoolSettings) -> RestPool {
    RestPool::unpaced(specs_of(root, lanes, with_tokens), transport, clock, settings)
}
