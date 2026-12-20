use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Broker;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum MarketOrigin {
    Kiwoom,
    Kis,
    Saved,
}

impl MarketOrigin {
    pub const fn of_broker(broker: Broker) -> Option<MarketOrigin> {
        match broker {
            Broker::Kiwoom => Some(MarketOrigin::Kiwoom),
            Broker::Kis => Some(MarketOrigin::Kis),
            Broker::Toss => None,
        }
    }

    pub const fn staleness_rank(self) -> u8 {
        match self {
            MarketOrigin::Kiwoom => 0,
            MarketOrigin::Kis => 1,
            MarketOrigin::Saved => 2,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_quoting_broker_maps_to_its_own_origin() {
        assert_eq!(MarketOrigin::of_broker(Broker::Kiwoom), Some(MarketOrigin::Kiwoom));
        assert_eq!(MarketOrigin::of_broker(Broker::Kis), Some(MarketOrigin::Kis));
        assert_eq!(MarketOrigin::of_broker(Broker::Toss), None);
    }

    #[test]
    fn saved_is_the_stalest_and_kiwoom_the_freshest() {
        assert!(MarketOrigin::Saved.staleness_rank() > MarketOrigin::Kis.staleness_rank());
        assert!(MarketOrigin::Kis.staleness_rank() > MarketOrigin::Kiwoom.staleness_rank());
    }

    #[test]
    fn the_wire_names_are_snake_case() {
        assert_eq!(serde_json::to_string(&MarketOrigin::Kiwoom).unwrap(), "\"kiwoom\"");
        assert_eq!(serde_json::to_string(&MarketOrigin::Kis).unwrap(), "\"kis\"");
        assert_eq!(serde_json::to_string(&MarketOrigin::Saved).unwrap(), "\"saved\"");
        assert_eq!(serde_json::from_str::<MarketOrigin>("\"saved\"").unwrap(), MarketOrigin::Saved);
    }
}
