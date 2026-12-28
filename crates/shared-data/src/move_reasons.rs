pub mod history;

use std::io;
use std::path::{Path, PathBuf};

use domain::KstDate;
use serde::{Deserialize, Serialize};

pub const MOVE_REASONS_FOLDER: &str = "move-reasons";
pub const EPS: f64 = 1e-12;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MoveDirection {
    Up,
    Down,
}

impl MoveDirection {
    pub fn from_change_pct(pct: f64, min_abs: f64) -> Option<Self> {
        if !pct.is_finite() || !min_abs.is_finite() {
            return None;
        }
        if pct + EPS >= min_abs {
            Some(Self::Up)
        } else if -pct + EPS >= min_abs {
            Some(Self::Down)
        } else {
            None
        }
    }

    pub fn matches(self, pct: f64) -> bool {
        pct.is_finite()
            && match self {
                Self::Up => pct > 0.0,
                Self::Down => pct < 0.0,
            }
    }

    pub fn signed_magnitude(self, pct: f64) -> f64 {
        match self {
            Self::Up => pct,
            Self::Down => -pct,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Up => "상승",
            Self::Down => "하락",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThemeSource {
    Recommended,
    Kiwoom,
}

impl ThemeSource {
    pub fn reason_kind(self) -> ReasonKind {
        match self {
            Self::Recommended => ReasonKind::RecommendedTheme,
            Self::Kiwoom => ReasonKind::KiwoomTheme,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReasonKind {
    News,
    RecommendedTheme,
    KiwoomTheme,
}

impl ReasonKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::News => "뉴스",
            Self::RecommendedTheme => "추천 테마",
            Self::KiwoomTheme => "키움 테마",
        }
    }

    pub fn theme_source(self) -> Option<ThemeSource> {
        match self {
            Self::News => None,
            Self::RecommendedTheme => Some(ThemeSource::Recommended),
            Self::KiwoomTheme => Some(ThemeSource::Kiwoom),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndCause {
    DirectionChanged,
    BelowThreshold,
    ConditionLost,
    Replaced,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NewsSourceKind {
    FeaturedArticle,
    InfostockFeatured,
    InfostockTheme,
    ExchangeDisclosure,
}

impl NewsSourceKind {
    pub fn priority(self) -> u8 {
        match self {
            Self::FeaturedArticle => 4,
            Self::InfostockFeatured => 3,
            Self::ExchangeDisclosure => 2,
            Self::InfostockTheme => 1,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewsReason {
    pub reason: String,
    pub press: String,
    pub article_time: String,
    pub article_id: String,
    pub article_title: String,
    pub source_kind: NewsSourceKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme_name: Option<String>,
}

impl NewsReason {
    pub fn article_date(&self) -> Option<KstDate> {
        self.article_id.split(':').next().and_then(KstDate::parse_yyyymmdd)
    }

    pub fn is_higher_rank_than(&self, other: &Self) -> bool {
        let rank = |news: &Self| (news.source_kind.priority(), news.article_date());
        rank(self) > rank(other)
            || (rank(self) == rank(other)
                && (self.article_time < other.article_time
                    || (self.article_time == other.article_time && self.article_id < other.article_id)))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PeerMove {
    pub code: String,
    pub name: String,
    pub change_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThemeReason {
    pub source: ThemeSource,
    pub theme_name: String,
    pub peer_count: usize,
    pub same_dir_count: usize,
    pub avg_change_pct: f64,
    pub peers: Vec<PeerMove>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "detail_type", rename_all = "snake_case")]
pub enum ReasonDetail {
    News(NewsReason),
    Theme(ThemeReason),
}

pub fn is_theme_overview_name(theme_name: &str) -> bool {
    theme_name.chars().filter(|c| !c.is_whitespace()).eq("테마시황".chars())
}

impl ReasonDetail {
    pub fn is_theme_overview(&self) -> bool {
        matches!(self, Self::News(news) if news.source_kind == NewsSourceKind::InfostockTheme
            && news.theme_name.as_deref().is_some_and(is_theme_overview_name))
    }

    pub fn kind(&self) -> ReasonKind {
        match self {
            Self::News(_) => ReasonKind::News,
            Self::Theme(theme) => theme.source.reason_kind(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum MoveReasonEvent {
    MinuteTick {
        at: i64,
        evaluated_stocks: usize,
        news_list_calls: u32,
        news_article_calls: u32,
        news_failures: u32,
        news_rate_limited: u32,
    },
    MoveObserved {
        at: i64,
        code: String,
        name: String,
        direction: MoveDirection,
        change_pct: f64,
        traded_million_won: u64,
    },
    ReasonOpened {
        at: i64,
        code: String,
        name: String,
        direction: MoveDirection,
        kind: ReasonKind,
        detail: ReasonDetail,
        change_pct: f64,
        traded_million_won: u64,
    },
    ReasonClosed {
        at: i64,
        code: String,
        direction: MoveDirection,
        kind: ReasonKind,
        cause: EndCause,
    },
    InfostockThemeAmbiguous {
        at: i64,
        code: String,
    },
    TradingPaused {
        at: i64,
        code: String,
    },
    TradingResumed {
        at: i64,
        code: String,
    },
}

pub fn events_path(shared_dir: &Path, date: KstDate) -> PathBuf {
    shared_dir.join(MOVE_REASONS_FOLDER).join(format!("{}.jsonl", date.yyyymmdd()))
}

pub fn read_events(path: &Path) -> io::Result<Vec<MoveReasonEvent>> {
    let text = std::fs::read_to_string(path)?;
    let ends_with_newline = text.ends_with('\n');
    let lines: Vec<&str> = text.lines().collect();
    let mut events = Vec::with_capacity(lines.len());
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_unterminated_last = !ends_with_newline && idx + 1 == lines.len();
        match serde_json::from_str::<MoveReasonEvent>(trimmed) {
            Ok(MoveReasonEvent::ReasonOpened { detail, .. }) if detail.is_theme_overview() => {}
            Ok(event) => events.push(event),
            Err(_) if is_unterminated_last => break,
            Err(error) => return Err(io::Error::new(io::ErrorKind::InvalidData, format!("{}번째 줄을 읽지 못했습니다: {error}", idx + 1))),
        }
    }
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direction_thresholds_and_json_roundtrip_preserve_fields() {
        assert_eq!(MoveDirection::from_change_pct(3.0, 3.0), Some(MoveDirection::Up));
        assert_eq!(MoveDirection::from_change_pct(2.9, 3.0), None);
        assert_eq!(MoveDirection::from_change_pct(-3.0, 3.0), Some(MoveDirection::Down));
        assert_eq!(MoveDirection::from_change_pct(-2.9, 3.0), None);
        assert_eq!(MoveDirection::from_change_pct(f64::NAN, 1.0), None);
        assert!(MoveDirection::Up.matches(0.1));
        assert!(!MoveDirection::Up.matches(0.0));
        assert!(MoveDirection::Down.matches(-0.1));

        let opened = MoveReasonEvent::ReasonOpened {
            at: 1_795_000_000,
            code: "005930".into(),
            name: "삼성전자".into(),
            direction: MoveDirection::Up,
            kind: ReasonKind::News,
            detail: ReasonDetail::News(NewsReason {
                reason: "HBM 공급 계약".into(),
                press: "이데일리".into(),
                article_time: "09:15:00".into(),
                article_id: "20261123:0001:24:02".into(),
                article_title: "[특징주] 삼성전자, HBM 공급 계약에 5% 강세".into(),
                source_kind: NewsSourceKind::FeaturedArticle,
                theme_name: None,
            }),
            change_pct: 5.2,
            traded_million_won: 2_500,
        };
        let encoded = serde_json::to_string(&opened).unwrap();
        let decoded: MoveReasonEvent = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, opened);
    }
}
