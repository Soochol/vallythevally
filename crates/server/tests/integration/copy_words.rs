use std::path::{Path, PathBuf};

const FORBIDDEN_WORD: &str = "수집";
const ANSWERING_CRATES: [&str; 10] = ["server", "collector", "shared-reads", "api", "feed-hub", "feed-ingest", "direct-engine", "broker-io", "journal-core", "script"];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn crates_that_answer_the_screen_never_say_the_forbidden_word() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    for name in ANSWERING_CRATES {
        let mut files = Vec::new();
        rust_files(&crates.join(name).join("src"), &mut files);
        assert!(!files.is_empty(), "{name}");
        for file in files {
            assert!(!std::fs::read_to_string(&file).unwrap().contains(FORBIDDEN_WORD), "{}", file.display());
        }
    }
}

fn deploy_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() { deploy_files(&path, out) } else { out.push(path) }
    }
}

#[test]
fn deploy_scripts_that_send_alerts_never_say_the_forbidden_word() {
    let mut files = Vec::new();
    deploy_files(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../deploy"), &mut files);
    assert!(!files.is_empty());
    for file in files {
        assert!(!String::from_utf8_lossy(&std::fs::read(&file).unwrap()).contains(FORBIDDEN_WORD), "{}", file.display());
    }
}
