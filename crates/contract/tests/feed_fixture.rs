use contract::feed::FeedFrame;
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    name: String,
    hex: String,
    frame: FeedFrame,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect()
}

#[test]
fn web_frame_fixture_matches_the_rust_encoding() {
    let cases: Vec<Case> = serde_json::from_str(include_str!("../../../web/src/feed/frames.fixture.json")).unwrap();
    assert!(cases.len() >= 5);
    for case in cases {
        assert_eq!(hex(&case.frame.to_bytes().unwrap()), case.hex, "{}", case.name);
        assert_eq!(FeedFrame::decode(&unhex(&case.hex)).unwrap(), case.frame, "{}", case.name);
    }
}
