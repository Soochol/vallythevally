use browser_contract::market_overview::GlobalIndexQuote;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalIndicesBody {
    pub items: Vec<GlobalIndexQuote>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DataKind, Header, SharedData, data_path, write_snapshot};
    use browser_contract::UnixSeconds;
    use browser_contract::market_overview::GlobalIndexId;
    use domain::{KstDate, KstTime};

    fn sample_body(as_of: i64) -> GlobalIndicesBody {
        GlobalIndicesBody {
            items: vec![
                GlobalIndexQuote { id: GlobalIndexId::UsdKrw, price: 1435.5, change: 6.5, change_rate: 0.45, as_of: UnixSeconds(as_of) },
                GlobalIndexQuote { id: GlobalIndexId::Nasdaq, price: 19500.25, change: -120.5, change_rate: -0.61, as_of: UnixSeconds(as_of) },
            ],
        }
    }

    #[test]
    fn global_indices_body_round_trips_json() {
        let body = sample_body(1_792_000_000);
        let encoded = serde_json::to_string(&body).unwrap();
        let decoded: GlobalIndicesBody = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, body);
    }

    #[tokio::test]
    async fn shared_data_polls_global_indices_board() {
        let tmp = tempfile::tempdir().unwrap();
        let day = KstDate::new(2026, 12, 18).unwrap();
        let as_of = 1_792_000_000;
        let now = KstTime::from_unix(as_of + 45);
        let data = SharedData::new();
        data.enable(tmp.path().to_path_buf());

        assert_eq!(DataKind::GlobalIndices.folder(), "global-indices");
        assert!(DataKind::ALL.contains(&DataKind::GlobalIndices));
        assert!(!data.is_ready(DataKind::GlobalIndices));
        assert_eq!(data.error_count(DataKind::GlobalIndices), 0);
        assert_eq!(data.age_secs(DataKind::GlobalIndices, now), None);

        let body = sample_body(as_of);
        write_snapshot(tmp.path(), Header::new(DataKind::GlobalIndices, day, as_of, as_of, Vec::new()), body.clone()).unwrap();

        data.poll_once(tmp.path()).await;
        assert!(data.is_ready(DataKind::GlobalIndices));
        assert_eq!(data.global_indices.current().unwrap().body, body);
        assert_eq!(data.error_count(DataKind::GlobalIndices), 0);
        assert_eq!(data.age_secs(DataKind::GlobalIndices, now), Some(45));

        std::fs::write(data_path(tmp.path(), DataKind::GlobalIndices, "20261219", "json"), "{broken").unwrap();
        data.poll_once(tmp.path()).await;
        assert_eq!(data.error_count(DataKind::GlobalIndices), 1);
    }
}
