use browser_contract::market_overview::UsIndexFuturesQuote;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsIndexFuturesBody {
    pub items: Vec<UsIndexFuturesQuote>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DataKind, Header, SharedData, data_path, write_snapshot};
    use browser_contract::UnixSeconds;
    use browser_contract::market_overview::UsIndexFuturesId;
    use domain::{KstDate, KstTime};

    fn sample_body(as_of: i64) -> UsIndexFuturesBody {
        UsIndexFuturesBody {
            items: vec![
                UsIndexFuturesQuote { id: UsIndexFuturesId::Nasdaq100, price: 28122.0, change: 3.75, change_rate: 0.01, as_of: UnixSeconds(as_of) },
                UsIndexFuturesQuote { id: UsIndexFuturesId::Dow, price: 49972.0, change: -31.0, change_rate: -0.06, as_of: UnixSeconds(as_of) },
            ],
        }
    }

    #[test]
    fn us_index_futures_body_round_trips_json() {
        let body = sample_body(1_797_816_720);
        let encoded = serde_json::to_string(&body).unwrap();
        assert!(encoded.contains("\"id\":\"nasdaq100\""));
        let decoded: UsIndexFuturesBody = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, body);
    }

    #[tokio::test]
    async fn shared_data_polls_us_index_futures_board() {
        let tmp = tempfile::tempdir().unwrap();
        let day = KstDate::new(2026, 12, 21).unwrap();
        let as_of = 1_797_816_720;
        let now = KstTime::from_unix(as_of + 600);
        let data = SharedData::new();
        data.enable(tmp.path().to_path_buf());

        assert_eq!(DataKind::UsIndexFutures.folder(), "us-index-futures");
        assert!(DataKind::ALL.contains(&DataKind::UsIndexFutures));
        assert!(!data.is_ready(DataKind::UsIndexFutures));
        assert_eq!(data.age_secs(DataKind::UsIndexFutures, now), None);

        let body = sample_body(as_of);
        write_snapshot(tmp.path(), Header::new(DataKind::UsIndexFutures, day, as_of, as_of, Vec::new()), body.clone()).unwrap();

        data.poll_once(tmp.path()).await;
        assert!(data.is_ready(DataKind::UsIndexFutures));
        assert_eq!(data.us_index_futures.current().unwrap().body, body);
        assert_eq!(data.age_secs(DataKind::UsIndexFutures, now), Some(600));

        std::fs::write(data_path(tmp.path(), DataKind::UsIndexFutures, "20261222", "json"), "{broken").unwrap();
        data.poll_once(tmp.path()).await;
        assert_eq!(data.error_count(DataKind::UsIndexFutures), 1);
    }
}
