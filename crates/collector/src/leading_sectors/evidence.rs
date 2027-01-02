use std::collections::{HashMap, HashSet};
use std::io;
use std::path::Path;

use browser_contract::{IntradaySectorArticle, IntradaySectorReason, KstDate as ContractDate, StockStoryArticle};
use domain::KstDate;
use serde::Deserialize;
use shared_data::leading_sectors::{SectorAnswer, answers_path, day_path, read_day};
use shared_data::move_reasons::{MoveDirection, MoveReasonEvent, NewsReason, NewsSourceKind, ReasonDetail, events_path, read_events};

use super::rules::{CRITERIA, FindReason, FoundBy, QuotedTheme};

const SAME_REASON_STOCKS: usize = 2;

struct StockNews {
    code: String,
    news: NewsReason,
}

#[derive(Default)]
pub struct Evidence {
    today: Vec<StockNews>,
    answers: HashMap<String, IntradaySectorReason>,
    notes: HashMap<String, IntradaySectorReason>,
    words: HashMap<String, Vec<String>>,
}

#[derive(Deserialize)]
struct ThemeWords {
    themes: HashMap<String, Vec<String>>,
}

fn absent_as_none<T>(read: io::Result<T>) -> io::Result<Option<T>> {
    match read {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn or_logged<T>(read: io::Result<Option<T>>, what: &str) -> Option<T> {
    read.unwrap_or_else(|error| {
        tracing::warn!(%error, "{what} 읽지 못했습니다");
        None
    })
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> io::Result<T> {
    serde_json::from_slice(&std::fs::read(path)?).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

impl Evidence {
    pub fn load(shared_dir: &Path, today: KstDate, words_path: Option<&Path>) -> Self {
        let events = or_logged(absent_as_none(read_events(&events_path(shared_dir, today))), "오늘의 등락 이유를").unwrap_or_default();
        let answers: Vec<SectorAnswer> = or_logged(absent_as_none(read_json(&answers_path(shared_dir, today))), "섹터 이유 답을").unwrap_or_default();
        let words = words_path.and_then(|path| or_logged(read_json::<ThemeWords>(path).map(Some), "테마 단어를"));
        Self {
            today: stock_news(events),
            answers: answers.into_iter().map(|answer| (answer.sector, answer.reason)).collect(),
            notes: evening_notes(shared_dir, today),
            words: words.map(|words| words.themes).unwrap_or_default(),
        }
    }

    fn says_theme(&self, infostock_theme: &str, theme: &str) -> bool {
        let first_part = theme.split('/').next().unwrap_or(theme);
        infostock_theme.contains(first_part) || self.words.get(theme).is_some_and(|words| words.iter().any(|word| infostock_theme.contains(word.as_str())))
    }

    fn today_reason(&self, theme: &QuotedTheme) -> Option<IntradaySectorReason> {
        let firm: HashSet<&str> = theme.members.iter().filter(|member| member.change_rate >= CRITERIA.firm_rate).map(|member| member.symbol.0.as_str()).collect();
        let told: Vec<&StockNews> = self.today.iter().filter(|stock| firm.contains(stock.code.as_str())).collect();
        let about_theme = told.iter().find(|stock| {
            stock.news.source_kind == NewsSourceKind::InfostockTheme && stock.news.theme_name.as_deref().is_some_and(|name| self.says_theme(name, &theme.name))
        });
        let mut stocks_by_reason: HashMap<&str, HashSet<&str>> = HashMap::new();
        let shared = || {
            told.iter().find(|stock| {
                let stocks = stocks_by_reason.entry(stock.news.reason.as_str()).or_default();
                stocks.insert(stock.code.as_str());
                stocks.len() >= SAME_REASON_STOCKS
            })
        };
        about_theme.or_else(shared).and_then(|stock| reason_of(&stock.news))
    }
}

impl FindReason for Evidence {
    fn find(&self, theme: &QuotedTheme, held: Option<&IntradaySectorReason>) -> Option<(IntradaySectorReason, FoundBy)> {
        let today = self.today_reason(theme).map(|reason| (reason, FoundBy::TodayNews));
        let answer = self.answers.get(&theme.name).cloned().map(|reason| (reason, FoundBy::Answer));
        let fresh = today.or(answer);
        match held {
            Some(held) => fresh.filter(|(reason, _)| reason.date > held.date),
            None => fresh.or_else(|| self.notes.get(&theme.name).cloned().map(|reason| (reason, FoundBy::EveningNote))),
        }
    }
}

fn stock_news(events: Vec<MoveReasonEvent>) -> Vec<StockNews> {
    events
        .into_iter()
        .filter_map(|event| match event {
            MoveReasonEvent::ReasonOpened { code, direction: MoveDirection::Up, detail: ReasonDetail::News(news), .. } if news.source_kind != NewsSourceKind::ExchangeDisclosure => Some(StockNews { code, news }),
            _ => None,
        })
        .collect()
}

fn reason_of(news: &NewsReason) -> Option<IntradaySectorReason> {
    let date = ContractDate(news.article_date()?);
    let mut parts = news.article_id.split(':').skip(1);
    let (Some(seq), Some(press_code), Some(category_code), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        tracing::warn!(article = %news.article_id, "기사 번호의 모양이 달라 이유로 쓰지 않습니다");
        return None;
    };
    Some(IntradaySectorReason {
        summary: news.reason.clone(),
        press: news.press.clone(),
        date,
        article: IntradaySectorArticle::News {
            article: StockStoryArticle { date, seq: seq.to_owned(), press_code: press_code.to_owned(), category_code: category_code.to_owned() },
        },
    })
}

fn evening_notes(shared_dir: &Path, today: KstDate) -> HashMap<String, IntradaySectorReason> {
    let oldest = today.add_days(-CRITERIA.note_within_days);
    let mut notes = HashMap::new();
    for back in 1..=CRITERIA.note_within_days {
        let Some(day) = or_logged(absent_as_none(read_day(&day_path(shared_dir, today.add_days(-back)))), "지난 주도섹터를") else { continue };
        for sector in day.sectors {
            if sector.article.date.0 < oldest {
                continue;
            }
            notes.entry(sector.name).or_insert(IntradaySectorReason {
                summary: sector.summary,
                press: sector.article.press,
                date: sector.article.date,
                article: IntradaySectorArticle::Web { url: sector.article.url },
            });
        }
    }
    notes
}

#[cfg(test)]
mod tests {
    use browser_contract::{LeadingSectorMember, SymbolCode};
    use serde_json::{Value, json};

    use super::*;

    const TODAY: &str = "20261109";

    fn today() -> KstDate {
        KstDate::parse_yyyymmdd(TODAY).unwrap()
    }

    fn opened(code: &str, reason: &str, source: &str, theme: Option<&str>) -> Value {
        let mut detail = json!({"detail_type": "news", "reason": reason, "press": "가나일보", "article_time": "10:00:00", "article_id": format!("{TODAY}:{code}:24:02"), "article_title": "제목", "source_kind": source});
        if let Some(theme) = theme {
            detail["theme_name"] = json!(theme);
        }
        json!({"event": "reason_opened", "at": 1, "code": code, "name": code, "direction": "up", "kind": "news", "detail": detail, "change_pct": 5.0, "traded_million_won": 1})
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn write_events(shared: &Path, events: &[Value]) {
        write(&events_path(shared, today()), &events.iter().map(|event| format!("{event}\n")).collect::<String>());
    }

    fn write_note(shared: &Path, day: &str, name: &str, article_date: &str) {
        let star = json!({"met": true, "reason": "이유"});
        let date = KstDate::parse_yyyymmdd(day).unwrap();
        let sector = json!({"name": name, "summary": format!("{day} 소식"), "article": {"press": "다라일보", "url": "https://news.example/1", "date": article_date}, "stars": {"recent": star, "settled": star, "direct": star, "money": star, "newMarket": star}, "members": []});
        write(&day_path(shared, date), &json!({"date": date.to_string(), "asOf": 1, "sectors": [sector]}).to_string());
    }

    fn theme(name: &str, rates: &[(&str, f64)]) -> QuotedTheme {
        let members = rates.iter().map(|&(code, change_rate)| LeadingSectorMember { symbol: SymbolCode(code.into()), name: code.into(), price: 1.0, change_rate, high_rate: change_rate, traded_million_won: 1 }).collect();
        QuotedTheme { name: name.into(), members }
    }

    fn found(shared: &Path, words: Option<&Path>, theme: &QuotedTheme, held: Option<&IntradaySectorReason>) -> Option<(String, FoundBy)> {
        Evidence::load(shared, today(), words).find(theme, held).map(|(reason, by)| (reason.summary, by))
    }

    #[test]
    fn today_news_counts_when_it_names_the_theme_or_two_stocks_share_its_reason() {
        let dir = tempfile::tempdir().unwrap();
        let batteries = theme("이차전지", &[("A", 9.0), ("B", 5.0), ("C", 1.0)]);
        write_events(dir.path(), &[opened("A", "수주", "featured_article", None), opened("B", "공급 계약", "exchange_disclosure", None), opened("A", "공급 계약", "exchange_disclosure", None), opened("C", "수주", "featured_article", None)]);
        assert_eq!(found(dir.path(), None, &batteries, None), None, "한 종목의 이유, 공시, 오르지 않은 종목의 이유는 쓰지 않는다");

        write_events(dir.path(), &[opened("A", "수주", "featured_article", None), opened("B", "수주", "infostock_featured", None)]);
        assert_eq!(found(dir.path(), None, &batteries, None), Some(("수주".into(), FoundBy::TodayNews)));

        write_events(dir.path(), &[opened("A", "전고체 양산", "infostock_theme", Some("2차전지 등"))]);
        assert_eq!(found(dir.path(), None, &batteries, None), None);
        let words = dir.path().join("words.json");
        write(&words, &json!({"themes": {"이차전지": ["2차전지"]}}).to_string());
        assert_eq!(found(dir.path(), Some(&words), &batteries, None), Some(("전고체 양산".into(), FoundBy::TodayNews)));
    }

    #[test]
    fn a_past_note_is_used_for_three_weeks_and_gives_way_to_news_of_today() {
        let dir = tempfile::tempdir().unwrap();
        let robots = theme("로봇", &[("A", 9.0), ("B", 5.0)]);
        write_note(dir.path(), "20261020", "로봇", "2026-10-18");
        assert_eq!(found(dir.path(), None, &robots, None), None);
        write_note(dir.path(), "20261105", "로봇", "2026-11-03");
        write_note(dir.path(), "20261106", "로봇", "2026-11-04");
        write_note(dir.path(), TODAY, "로봇", "2026-11-09");
        assert_eq!(found(dir.path(), None, &robots, None), Some(("20261106 소식".into(), FoundBy::EveningNote)));

        let (held, _) = Evidence::load(dir.path(), today(), None).find(&robots, None).unwrap();
        assert_eq!(found(dir.path(), None, &robots, Some(&held)), None);
        let answer = json!([{"sector": "로봇", "reason": {"summary": "정부 투자 발표", "press": "가나일보", "date": "2026-11-09", "article": {"kind": "news", "article": {"date": "2026-11-09", "seq": "1", "pressCode": "24", "categoryCode": "02"}}}}]);
        write(&answers_path(dir.path(), today()), &answer.to_string());
        assert_eq!(found(dir.path(), None, &robots, Some(&held)), Some(("정부 투자 발표".into(), FoundBy::Answer)));
        let (held, _) = Evidence::load(dir.path(), today(), None).find(&robots, None).unwrap();
        write_events(dir.path(), &[opened("A", "수주", "featured_article", None), opened("B", "수주", "featured_article", None)]);
        assert_eq!(found(dir.path(), None, &robots, Some(&held)), None, "오늘 소식이 이미 있으면 바꾸지 않는다");
    }
}