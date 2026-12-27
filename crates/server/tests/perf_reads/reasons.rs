use std::path::Path;

use shared_data::move_reasons::{MoveDirection, MoveReasonEvent, NewsReason, NewsSourceKind, ReasonDetail, ReasonKind, events_path};

use crate::scene::Launch;
use crate::shared_boards;
use crate::table::Read;

pub const MOVERS: usize = 300;
pub const TICKS_PER_DAY: usize = 300;

pub fn build(dir: &Path) {
    let now = shared_boards::now_unix();
    let ticks = (0..TICKS_PER_DAY).map(|tick| MoveReasonEvent::MinuteTick { at: now - (TICKS_PER_DAY - tick) as i64 * 60, evaluated_stocks: crate::market::STOCKS, news_list_calls: 3, news_article_calls: 5, news_failures: 0, news_rate_limited: 0 });
    let opened = shared_boards::quotes().into_iter().take(MOVERS).enumerate().flat_map(|(index, quote)| {
        let direction = if index % 2 == 0 { MoveDirection::Up } else { MoveDirection::Down };
        let change_pct = if direction == MoveDirection::Up { 8.5 } else { -8.5 };
        let at = now - (MOVERS - index) as i64;
        let detail = ReasonDetail::News(NewsReason { reason: "대규모 공급계약 체결 소식".into(), press: "가상경제".into(), article_time: "103000".into(), article_id: format!("20261106:{index}:1:1"), article_title: format!("{} 공급계약 체결", quote.name), source_kind: NewsSourceKind::FeaturedArticle, theme_name: None });
        [
            MoveReasonEvent::MoveObserved { at, code: quote.code.clone(), name: quote.name.clone(), direction, change_pct, traded_million_won: quote.traded_million_won },
            MoveReasonEvent::ReasonOpened { at, code: quote.code, name: quote.name, direction, kind: ReasonKind::News, detail, change_pct, traded_million_won: quote.traded_million_won },
        ]
    });
    let lines: String = ticks.chain(opened).map(|event| serde_json::to_string(&event).unwrap() + "\n").collect();
    let path = events_path(&shared_boards::shared_dir(dir), shared_boards::today());
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, lines).unwrap();
}

pub fn arm(_: &Path, _: &Read, _: &mut Launch) {}
