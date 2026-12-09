use std::path::PathBuf;

use collector::kst::KstTime;
use collector::universe::{Diff, FORMAT_VERSION, StoreError, UniverseError, UniverseFile, carry_previous_morning};

#[derive(Clone)]
struct BlockPathWhenLogged(PathBuf);

impl std::io::Write for BlockPathWhenLogged {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        let _ = std::fs::create_dir(&self.0);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for BlockPathWhenLogged {
    type Writer = BlockPathWhenLogged;

    fn make_writer(&'a self) -> BlockPathWhenLogged {
        self.clone()
    }
}

fn list_bytes(date: u32, format_version: u32) -> Vec<u8> {
    let file = UniverseFile { format_version, date, fetched_at: String::new(), stocks: Vec::new(), warnings: Vec::new(), diff: Diff::default(), replaced: None };
    serde_json::to_vec(&file).unwrap()
}

#[test]
fn a_replacement_that_cannot_be_written_after_the_move_still_names_the_moved_file() {
    for (label, bytes) in [("깨진 JSON", b"{not json".to_vec()), ("다른 형식 버전", list_bytes(20261118, FORMAT_VERSION + 1))] {
        let data = tempfile::tempdir().unwrap();
        std::fs::create_dir(data.path().join("universe")).unwrap();
        std::fs::write(data.path().join("universe/20261117.json"), list_bytes(20261117, FORMAT_VERSION)).unwrap();
        let today = data.path().join("universe/20261118.json");
        std::fs::write(&today, &bytes).unwrap();
        let blocker = tracing_subscriber::fmt().with_writer(BlockPathWhenLogged(today.clone())).with_max_level(tracing::Level::WARN).finish();
        let fetched_at = KstTime { date: 20261118, ms_of_day: (7 * 60 + 20) * 60 * 1000 };

        let failed = tracing::subscriber::with_default(blocker, || carry_previous_morning(data.path(), 20261118, fetched_at, "조회 원천이 응답하지 않았습니다".to_owned())).unwrap_err();

        let UniverseError::ReplacementNotWritten { moved, cause } = &failed else { panic!("{label}: {failed:?}") };
        let name = moved.path.file_name().unwrap().to_str().unwrap();
        assert!(name.starts_with("20261118.unreadable-") && name.ends_with(".json"), "{label}: {name}");
        assert_eq!(std::fs::read(&moved.path).unwrap(), bytes, "{label}: 옮긴 파일은 내용 그대로 남는다");
        assert!(matches!(cause, StoreError::Write { path, .. } if *path == today), "{label}: {cause:?}");
        assert!(failed.to_string().contains(name), "{label}: 경보에 실릴 오류 문장에 옮긴 경로가 있다: {failed}");
    }
}
