use browser_contract::market_overview::{MarketFeatured, MarketNetLeaders, NetLeaderInvestor, NetLeaderPeriod};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketNetLeadersBody {
    pub boards: Vec<MarketNetLeaders>,
}

impl MarketNetLeadersBody {
    pub fn find(&self, investor: NetLeaderInvestor, period: NetLeaderPeriod) -> Option<&MarketNetLeaders> {
        self.boards.iter().find(|board| board.investor == investor && board.period == period)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketFeaturedBody {
    pub card: MarketFeatured,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DataKind, Header, SharedData, data_path, write_snapshot};
    use browser_contract::market_overview::{MarketFeaturedList, MarketFeaturedNote, MarketFeaturedStock, MarketNetLeaderRow, MarketNetLeaderSides, MarketOverviewPart, MarketViKind};
    use browser_contract::{Broker, SymbolCode, UnixSeconds};
    use domain::{KstDate, KstTime};

    fn sample_net_leaders(investor: NetLeaderInvestor) -> MarketNetLeaders {
        MarketNetLeaders {
            investor,
            period: NetLeaderPeriod::Days1,
            received_at: UnixSeconds(1_792_000_000),
            source: Broker::Kiwoom,
            kospi: MarketNetLeaderSides {
                net_buy: vec![MarketNetLeaderRow { code: SymbolCode("005930".into()), name: "삼성전자".into(), net_eok: 40.0, change_rate: None }],
                net_sell: Vec::new(),
            },
            kosdaq: MarketNetLeaderSides { net_buy: Vec::new(), net_sell: Vec::new() },
        }
    }

    fn sample_featured() -> MarketFeatured {
        let empty = || MarketOverviewPart::Ok { value: MarketFeaturedList { total: 0, truncated: false, stocks: Vec::new() } };
        MarketFeatured {
            received_at: Some(UnixSeconds(1_792_000_000)),
            source: Broker::Kiwoom,
            limit_up: MarketOverviewPart::Ok {
                value: MarketFeaturedList {
                    total: 1,
                    truncated: false,
                    stocks: vec![MarketFeaturedStock {
                        code: SymbolCode("005930".into()),
                        name: "삼성전자".into(),
                        price: Some(71_200),
                        change_rate: Some(29.98),
                        note: MarketFeaturedNote::LimitStreak { days: 2 },
                    }],
                },
            },
            limit_down: empty(),
            new_high: empty(),
            new_low: empty(),
            volume_surge: empty(),
            vi: MarketOverviewPart::Ok {
                value: MarketFeaturedList {
                    total: 1,
                    truncated: false,
                    stocks: vec![MarketFeaturedStock {
                        code: SymbolCode("000660".into()),
                        name: "SK하이닉스".into(),
                        price: None,
                        change_rate: None,
                        note: MarketFeaturedNote::Vi { vi_kind: MarketViKind::Dynamic, at: Some(UnixSeconds(1_792_000_000)), count: 1 },
                    }],
                },
            },
        }
    }

    #[test]
    fn net_leaders_body_find_and_json_roundtrip() {
        let body = MarketNetLeadersBody { boards: vec![sample_net_leaders(NetLeaderInvestor::Foreign), sample_net_leaders(NetLeaderInvestor::PensionFund)] };
        assert_eq!(body.find(NetLeaderInvestor::Foreign, NetLeaderPeriod::Days1).map(|b| b.investor), Some(NetLeaderInvestor::Foreign));
        assert_eq!(body.find(NetLeaderInvestor::PensionFund, NetLeaderPeriod::Days1).map(|b| b.investor), Some(NetLeaderInvestor::PensionFund));
        assert_eq!(body.find(NetLeaderInvestor::Institution, NetLeaderPeriod::Days1), None);

        assert_eq!(body.find(NetLeaderInvestor::Foreign, NetLeaderPeriod::Days5), None);

        let mut without_period = serde_json::to_value(&body).unwrap();
        without_period["boards"][0].as_object_mut().unwrap().remove("period");
        assert_eq!(serde_json::from_value::<MarketNetLeadersBody>(without_period).unwrap(), body);

        let encoded = serde_json::to_string(&body).unwrap();
        let decoded: MarketNetLeadersBody = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, body);

        let featured = MarketFeaturedBody { card: sample_featured() };
        let encoded_featured = serde_json::to_string(&featured).unwrap();
        let decoded_featured: MarketFeaturedBody = serde_json::from_str(&encoded_featured).unwrap();
        assert_eq!(decoded_featured, featured);
    }

    #[tokio::test]
    async fn shared_data_polls_market_net_leaders_and_featured_boards() {
        let tmp = tempfile::tempdir().unwrap();
        let day = KstDate::new(2026, 11, 9).unwrap();
        let as_of = 1_792_000_000;
        let now = KstTime::from_unix(as_of + 45);
        let data = SharedData::new();
        data.enable(tmp.path().to_path_buf());

        assert_eq!(DataKind::MarketNetLeaders.folder(), "market-net-leaders");
        assert_eq!(DataKind::MarketFeatured.folder(), "market-featured");
        assert!(DataKind::ALL.contains(&DataKind::MarketNetLeaders));
        assert!(DataKind::ALL.contains(&DataKind::MarketFeatured));
        assert!(!data.is_ready(DataKind::MarketNetLeaders));
        assert!(!data.is_ready(DataKind::MarketFeatured));
        assert_eq!(data.error_count(DataKind::MarketNetLeaders), 0);
        assert_eq!(data.error_count(DataKind::MarketFeatured), 0);
        assert_eq!(data.age_secs(DataKind::MarketNetLeaders, now), None);
        assert_eq!(data.age_secs(DataKind::MarketFeatured, now), None);

        let net_body = MarketNetLeadersBody { boards: vec![sample_net_leaders(NetLeaderInvestor::Foreign)] };
        let featured_body = MarketFeaturedBody { card: sample_featured() };
        write_snapshot(tmp.path(), Header::new(DataKind::MarketNetLeaders, day, as_of, as_of, Vec::new()), net_body.clone()).unwrap();
        write_snapshot(tmp.path(), Header::new(DataKind::MarketFeatured, day, as_of, as_of, Vec::new()), featured_body.clone()).unwrap();

        data.poll_once(tmp.path()).await;
        assert!(data.is_ready(DataKind::MarketNetLeaders));
        assert!(data.is_ready(DataKind::MarketFeatured));
        assert_eq!(data.market_net_leaders.current().unwrap().body, net_body);
        assert_eq!(data.market_featured.current().unwrap().body, featured_body);
        assert_eq!(data.error_count(DataKind::MarketNetLeaders), 0);
        assert_eq!(data.error_count(DataKind::MarketFeatured), 0);
        assert_eq!(data.age_secs(DataKind::MarketNetLeaders, now), Some(45));
        assert_eq!(data.age_secs(DataKind::MarketFeatured, now), Some(45));

        std::fs::write(data_path(tmp.path(), DataKind::MarketNetLeaders, "20261110", "json"), "{broken").unwrap();
        std::fs::write(data_path(tmp.path(), DataKind::MarketFeatured, "20261110", "json"), "{broken").unwrap();
        data.poll_once(tmp.path()).await;
        assert_eq!(data.error_count(DataKind::MarketNetLeaders), 1);
        assert_eq!(data.error_count(DataKind::MarketFeatured), 1);
    }
}
