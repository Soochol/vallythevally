use browser_contract::{UpdateOrigin, UpdatePhase};
use server::screener::status_file::DaemonRunState;

use super::wire::Reply;
use crate::kst::KstTime;

pub fn kst_text(unix_seconds: i64) -> String {
    let time = KstTime::from_unix_ms(unix_seconds * 1000);
    let seconds = time.ms_of_day / 1000;
    let date = time.date;
    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02} KST", date / 10_000, date / 100 % 100, date % 100, seconds / 3600, seconds / 60 % 60, seconds % 60)
}

fn phase_label(phase: UpdatePhase) -> &'static str {
    match phase {
        UpdatePhase::Symbols => "종목 목록",
        UpdatePhase::Recent => "최근 채우기",
        UpdatePhase::Refetch => "수정 이력",
        UpdatePhase::Backfill => "과거 이어 받기",
    }
}

fn origin_label(origin: UpdateOrigin) -> &'static str {
    match origin {
        UpdateOrigin::Manual => "수동",
        UpdateOrigin::Startup => "시작·예약",
        UpdateOrigin::AutoRefetch => "수정주가 감지",
    }
}

pub fn lines(reply: &Reply) -> String {
    let st = &reply.status;
    let mut text = match &st.state {
        DaemonRunState::Idle => "상태: idle (대기)\n".to_owned(),
        DaemonRunState::Updating { phase, done, total, full, origin } => {
            let scope = if *full { "전체" } else { "증분" };
            format!("상태: updating ({scope}, {}, {} {done}/{total})\n", origin_label(*origin), phase_label(*phase))
        }
        DaemonRunState::Failed { error } => format!("상태: failed ({error})\n"),
        DaemonRunState::Paused => "상태: paused (일시정지)\n".to_owned(),
        DaemonRunState::FeedUnavailable { error } => format!("상태: feed_unavailable ({error})\n"),
    };
    let last_day = st.last_day.map_or_else(|| "없음".to_owned(), |d| d.0.to_string());
    let need_day = st.need_day.map_or_else(|| "모름".to_owned(), |d| d.0.to_string());
    text.push_str(&format!("관측일: 저장 {last_day} / 필요 {need_day}\n"));
    text.push_str(&format!("재조회: 대기 {}종목, 전체 {}\n", st.refetch.pending, if st.refetch.full { "예" } else { "아니오" }));
    if let Some(export) = st.last_export {
        text.push_str(&format!("마지막 사본: {} ({} bytes, {} ms)\n", kst_text(export.at.0), export.bytes, export.millis));
    } else {
        text.push_str("마지막 사본: 없음\n");
    }
    if let Some(next) = st.next_check_at {
        text.push_str(&format!("다음 확인: {}\n", kst_text(next.0)));
    }
    text.push_str(&format!("사본 경로: {}\n", st.copy_path));
    text.push_str(&format!("심장박동: {}\n", kst_text(st.heartbeat_at.0)));
    text
}
