use std::sync::LazyLock;

use browser_contract::{IntradaySector, IntradaySectorReason, LeadingSectorMember, UnixSeconds};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Criteria {
    surged_high_rate: f64,
    surged_stocks: usize,
    pub firm_rate: f64,
    average_rate: f64,
    pub note_within_days: i64,
}

pub static CRITERIA: LazyLock<Criteria> = LazyLock::new(|| serde_json::from_str(include_str!("criteria.json")).expect("주도섹터 기준 파일"));

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Strength {
    pub surged: usize,
    pub firm: usize,
    pub quoted: usize,
    pub average_rate: f64,
}

impl Strength {
    pub fn of(members: &[LeadingSectorMember]) -> Self {
        let quoted = members.len();
        let total: f64 = members.iter().map(|member| member.change_rate).sum();
        Self {
            surged: members.iter().filter(|member| member.high_rate >= CRITERIA.surged_high_rate).count(),
            firm: members.iter().filter(|member| member.change_rate >= CRITERIA.firm_rate).count(),
            quoted,
            average_rate: if quoted == 0 { 0.0 } else { total / quoted as f64 },
        }
    }

    pub fn leads(self) -> bool {
        self.surged >= CRITERIA.surged_stocks && self.firm * 2 >= self.quoted && self.average_rate >= CRITERIA.average_rate
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct QuotedTheme {
    pub name: String,
    pub members: Vec<LeadingSectorMember>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FoundBy {
    TodayNews,
    Answer,
    EveningNote,
}

pub trait FindReason {
    fn find(&self, theme: &QuotedTheme, held: Option<&IntradaySectorReason>) -> Option<(IntradaySectorReason, FoundBy)>;
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "change", rename_all = "camelCase")]
pub enum SectorChange {
    Checking,
    #[serde(rename_all = "camelCase")]
    Reasoned { reason: IntradaySectorReason, found_by: FoundBy },
    Dropped,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRecord {
    pub at: i64,
    pub sector: String,
    pub strength: Strength,
    #[serde(flatten)]
    pub change: SectorChange,
}

pub fn next_sectors(held: Vec<IntradaySector>, themes: Vec<QuotedTheme>, reasons: &impl FindReason, at: UnixSeconds) -> (Vec<IntradaySector>, Vec<ChangeRecord>) {
    let (mut sectors, mut waiting) = (Vec::new(), held);
    let mut changes = Vec::new();
    for theme in themes {
        let before = waiting.iter().position(|sector| sector.name == theme.name).map(|index| waiting.remove(index));
        let strength = Strength::of(&theme.members);
        let mut record = |change| changes.push(ChangeRecord { at: at.0, sector: theme.name.clone(), strength, change });
        let was_leading = before.as_ref().is_some_and(|sector| sector.reason.is_some());
        if !was_leading && !strength.leads() {
            if before.is_some() {
                record(SectorChange::Dropped);
            }
            continue;
        }
        let (since, held_reason) = before.map_or((at, None), |sector| (sector.since, sector.reason));
        let found = reasons.find(&theme, held_reason.as_ref());
        if let Some((reason, found_by)) = &found {
            record(SectorChange::Reasoned { reason: reason.clone(), found_by: *found_by });
        } else if held_reason.is_none() && since == at {
            record(SectorChange::Checking);
        }
        let reason = found.map(|(reason, _)| reason).or(held_reason);
        sectors.push(IntradaySector { name: theme.name, since, reason, members: theme.members });
    }
    sectors.extend(waiting.into_iter().filter(|sector| sector.reason.is_some()));
    (sectors, changes)
}

#[cfg(test)]
mod tests {
    use browser_contract::{IntradaySectorArticle, KstDate, SymbolCode};

    use super::*;

    struct Always(Option<IntradaySectorReason>);

    impl FindReason for Always {
        fn find(&self, _: &QuotedTheme, held: Option<&IntradaySectorReason>) -> Option<(IntradaySectorReason, FoundBy)> {
            self.0.clone().filter(|_| held.is_none()).map(|reason| (reason, FoundBy::TodayNews))
        }
    }

    fn reason() -> IntradaySectorReason {
        IntradaySectorReason {
            summary: "새 공장 승인".into(),
            press: "가나일보".into(),
            date: KstDate(domain::KstDate::new(2026, 11, 9).unwrap()),
            article: IntradaySectorArticle::Web { url: "https://news.example/1".into() },
        }
    }

    fn theme(rates: &[(f64, f64)]) -> QuotedTheme {
        let members = rates
            .iter()
            .enumerate()
            .map(|(index, &(high_rate, change_rate))| LeadingSectorMember {
                symbol: SymbolCode(format!("{index:06}")),
                name: format!("종목{index}"),
                price: 1_000.0,
                change_rate,
                high_rate,
                traded_million_won: 1,
            })
            .collect();
        QuotedTheme { name: "로봇".into(), members }
    }

    const STRONG: [(f64, f64); 4] = [(8.0, 7.0), (9.0, 6.0), (8.5, 3.0), (1.0, 0.0)];
    const FADED: [(f64, f64); 4] = [(8.0, 1.0), (9.0, 0.0), (8.5, -1.0), (1.0, -2.0)];

    #[test]
    fn a_theme_leads_only_when_three_surged_half_are_firm_and_the_average_is_high() {
        let leads = |rates: &[(f64, f64)]| Strength::of(&theme(rates).members).leads();
        assert!(leads(&STRONG));
        assert!(!leads(&[(20.0, 20.0), (20.0, 20.0)]), "두 종목만으로는 주도섹터가 되지 않는다");
        assert!(!leads(&[(7.9, 7.0), (9.0, 6.0), (8.5, 3.0), (1.0, 0.0)]));
        assert!(!leads(&[(30.0, 30.0), (9.0, 2.9), (8.5, 2.9)]));
        assert!(!leads(&[(8.0, 3.9), (9.0, 3.9), (8.5, 3.9)]));
        assert!(!leads(&[]));
    }

    #[test]
    fn a_sector_with_a_reason_stays_all_day_while_one_being_checked_leaves_when_it_fades() {
        let at = UnixSeconds(100);
        let (leading, changes) = next_sectors(Vec::new(), vec![theme(&STRONG)], &Always(Some(reason())), at);
        assert_eq!(changes.len(), 1);
        let (kept, changes) = next_sectors(leading, vec![theme(&FADED)], &Always(Some(reason())), UnixSeconds(160));
        assert_eq!((kept.len(), kept[0].since, kept[0].members[0].change_rate), (1, at, 1.0));
        assert!(changes.is_empty());
        let (kept, _) = next_sectors(kept, Vec::new(), &Always(None), UnixSeconds(220));
        assert_eq!(kept.len(), 1, "목록에서 테마가 빠져도 그날은 남는다");

        let (checking, changes) = next_sectors(Vec::new(), vec![theme(&STRONG)], &Always(None), at);
        assert_eq!((checking[0].reason.as_ref(), &changes[0].change), (None, &SectorChange::Checking));
        let (still, changes) = next_sectors(checking.clone(), vec![theme(&STRONG)], &Always(None), UnixSeconds(160));
        assert_eq!((still[0].since, changes.len()), (at, 0));
        let (gone, changes) = next_sectors(checking, vec![theme(&FADED)], &Always(Some(reason())), UnixSeconds(160));
        assert!(gone.is_empty());
        assert_eq!(changes[0].change, SectorChange::Dropped);
    }
}
