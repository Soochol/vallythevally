use std::collections::{HashMap, HashSet};

use super::config::MoveReasonConfig;
use super::model::{CommonStockQuote, EPS, MoveDirection, PeerMove, ThemeGroup, ThemeReason, ThemeSource};

pub fn evaluate_themes(
    quotes: &HashMap<String, CommonStockQuote>,
    themes: &[ThemeGroup],
    config: &MoveReasonConfig,
) -> HashMap<(String, ThemeSource), ThemeReason> {
    let mut best: HashMap<(String, ThemeSource), ThemeReason> = HashMap::new();

    for theme in themes {
        let mut unique_members: Vec<&CommonStockQuote> = Vec::new();
        let mut seen = HashSet::new();
        for member in &theme.members {
            if seen.insert(member.as_str())
                && let Some(quote) = quotes.get(member)
            {
                unique_members.push(quote);
            }
        }
        if unique_members.len() <= config.min_theme_peers {
            continue;
        }

        for target in &unique_members {
            let Some(direction) = MoveDirection::from_change_pct(target.change_pct, config.min_theme_change_pct) else { continue };
            let peer_count = unique_members.len() - 1;
            let mut sum_pct = 0.0;
            let mut same_dir_peers: Vec<&CommonStockQuote> = Vec::new();
            for peer in &unique_members {
                if peer.code == target.code {
                    continue;
                }
                sum_pct += peer.change_pct;
                if direction.matches(peer.change_pct) {
                    same_dir_peers.push(peer);
                }
            }
            let same_dir_count = same_dir_peers.len();
            if (same_dir_count as f64) * 100.0 + EPS < (peer_count as f64) * config.min_theme_same_dir_pct {
                continue;
            }
            let avg_change_pct = sum_pct / peer_count as f64;
            if direction.signed_magnitude(avg_change_pct) + EPS < config.min_theme_avg_pct {
                continue;
            }

            same_dir_peers.sort_by(|a, b| b.change_pct.abs().total_cmp(&a.change_pct.abs()).then_with(|| a.code.cmp(&b.code)));
            let peers = same_dir_peers
                .into_iter()
                .take(config.max_peers_in_record)
                .map(|peer| PeerMove { code: peer.code.clone(), name: peer.name.clone(), change_pct: peer.change_pct })
                .collect();

            let candidate = ThemeReason {
                source: theme.source,
                theme_name: theme.name.clone(),
                peer_count,
                same_dir_count,
                avg_change_pct,
                peers,
            };
            let key = (target.code.clone(), theme.source);
            if best.get(&key).is_none_or(|current| is_better_theme_reason(&candidate, current)) {
                best.insert(key, candidate);
            }
        }
    }
    best
}

fn is_better_theme_reason(candidate: &ThemeReason, current: &ThemeReason) -> bool {
    let (cand_abs, curr_abs) = (candidate.avg_change_pct.abs(), current.avg_change_pct.abs());
    if (cand_abs - curr_abs).abs() > EPS {
        return cand_abs > curr_abs;
    }
    if candidate.same_dir_count != current.same_dir_count {
        return candidate.same_dir_count > current.same_dir_count;
    }
    candidate.theme_name < current.theme_name
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluate_themes_checks_exact_threshold_boundaries() {
        let config = MoveReasonConfig::default();
        let make_quote = |code: &str, pct: f64| {
            (code.to_owned(), CommonStockQuote { code: code.to_owned(), name: format!("종목{code}"), change_pct: pct, traded_million_won: 2_000, traded_at: None })
        };

        let mut quotes = HashMap::from([
            make_quote("000001", 3.0),
            make_quote("000002", 2.9),
            make_quote("000003", 1.0),
            make_quote("000004", 1.0),
            make_quote("000005", 1.0),
        ]);
        let themes = vec![
            ThemeGroup { source: ThemeSource::Recommended, name: "추천A".into(), members: vec!["000001".into(), "000002".into(), "000003".into(), "000004".into()] },
            ThemeGroup { source: ThemeSource::Kiwoom, name: "키움A".into(), members: vec!["000001".into(), "000003".into(), "000004".into(), "000005".into()] },
            ThemeGroup { source: ThemeSource::Kiwoom, name: "소형".into(), members: vec!["000001".into(), "000003".into(), "000004".into()] },
        ];
        let out = evaluate_themes(&quotes, &themes, &config);
        assert!(out.contains_key(&("000001".into(), ThemeSource::Recommended)));
        assert_eq!(out[&("000001".into(), ThemeSource::Kiwoom)].theme_name, "키움A");
        assert!(!out.contains_key(&("000002".into(), ThemeSource::Recommended)));

        quotes.insert("000005".into(), CommonStockQuote { code: "000005".into(), name: "종목000005".into(), change_pct: 0.7, traded_million_won: 2_000, traded_at: None });
        let avg_09 = ThemeGroup { source: ThemeSource::Kiwoom, name: "평균09".into(), members: vec!["000001".into(), "000003".into(), "000004".into(), "000005".into()] };
        assert!(!evaluate_themes(&quotes, &[avg_09], &config).contains_key(&("000001".into(), ThemeSource::Kiwoom)));
    }
}
