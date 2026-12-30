use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use server::kis::feed::KisFeedParts;
use server::kis::transport::Transport;

use crate::common::ScriptedTransport;
use crate::table::Read;
use crate::{broker_feeds, broker_tape, collected, collector, documents, etf, financials, index_members, intraday, investors, live_day, logos, market, micro_summaries, overview, reasons, replay_day, shared_boards, stored_days};

pub struct Kis {
    pub transport: Arc<dyn Transport>,
    pub feed: KisFeedParts,
}

pub struct Launch {
    pub transport: ScriptedTransport,
    pub kis: Option<Kis>,
    pub run_dir: PathBuf,
    pub overrides: Vec<(&'static str, OsString)>,
    pub ready: Vec<Arc<AtomicBool>>,
}

pub struct Scene {
    pub build: fn(&Path),
    pub arm: fn(&Path, &Read, &mut Launch),
}

pub const SCENES: &[Scene] = &[
    Scene { build: market::build, arm: market::arm },
    Scene { build: documents::build, arm: documents::arm },
    Scene { build: intraday::build, arm: intraday::arm },
    Scene { build: logos::build, arm: logos::arm },
    Scene { build: index_members::build, arm: index_members::arm },
    Scene { build: collected::build, arm: collected::arm },
    Scene { build: collector::build, arm: collector::arm },
    Scene { build: shared_boards::build, arm: shared_boards::arm },
    Scene { build: overview::build, arm: overview::arm },
    Scene { build: reasons::build, arm: reasons::arm },
    Scene { build: etf::build, arm: etf::arm },
    Scene { build: broker_feeds::build, arm: broker_feeds::arm },
    Scene { build: replay_day::build, arm: replay_day::arm },
    Scene { build: stored_days::build, arm: no_arm },
    Scene { build: live_day::build, arm: no_arm },
    Scene { build: micro_summaries::build, arm: no_arm },
    Scene { build: broker_tape::build, arm: broker_tape::arm },
    Scene { build: investors::build, arm: investors::arm },
    Scene { build: financials::build, arm: financials::arm },
];

fn no_arm(_: &Path, _: &Read, _: &mut Launch) {}

pub fn seeded() -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/perf-reads");
    let fingerprint = fingerprint_of_this_executable();
    let dir = root.join(&fingerprint);
    if !dir.is_dir() {
        let building = root.join(format!("{fingerprint}.building"));
        let _ = std::fs::remove_dir_all(&building);
        std::fs::create_dir_all(&building).unwrap();
        for scene in SCENES {
            (scene.build)(&building);
        }
        std::fs::rename(&building, &dir).unwrap();
    }
    for entry in std::fs::read_dir(&root).unwrap() {
        let entry = entry.unwrap();
        if entry.file_name() != fingerprint.as_str() {
            std::fs::remove_dir_all(entry.path()).unwrap();
        }
    }
    dir.canonicalize().unwrap()
}

fn fingerprint_of_this_executable() -> String {
    let metadata = std::fs::metadata(std::env::current_exe().unwrap()).unwrap();
    let modified = metadata.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    format!("{:x}-{modified:x}", metadata.len())
}
