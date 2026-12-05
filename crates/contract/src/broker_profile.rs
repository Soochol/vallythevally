use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Broker;
use crate::gateway::{OrderPrice, OrderVenue};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/profile/")]
pub enum KeyField {
    AppKey,
    AppSecret,
    AccountNo,
    HtsId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/profile/")]
pub struct TokenPolicy {
    pub lifetime_secs: u32,
    pub single_live: bool,
    pub min_reissue_secs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/profile/")]
pub enum SecretRetention {
    TokenOnly,
    PerCall,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/profile/")]
pub enum EgressRule {
    MustRegister,
    NotRequired,
    Unconfirmed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/profile/")]
pub enum ClientOrderId {
    None,
    Native { max_len: u8, ttl_secs: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/profile/")]
pub enum MockRule {
    SeparateHost,
    SameHostByKeyPrefix,
    SameHostByTr,
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/profile/")]
pub enum AmendRule {
    PriceAndQuantity,
    PriceOnly,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/profile/")]
pub enum FillNotice {
    Socket,
    SocketEncrypted,
    Polling,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/profile/")]
pub enum PriceKind {
    Limit,
    Market,
    BestLimit,
}

impl PriceKind {
    pub const fn of(price: OrderPrice) -> PriceKind {
        match price {
            OrderPrice::Limit { .. } => PriceKind::Limit,
            OrderPrice::Market => PriceKind::Market,
            OrderPrice::BestLimit => PriceKind::BestLimit,
        }
    }

    const fn bit(self) -> u8 {
        match self {
            PriceKind::Limit => 1,
            PriceKind::Market => 2,
            PriceKind::BestLimit => 4,
        }
    }

    const ALL: [PriceKind; 3] = [PriceKind::Limit, PriceKind::Market, PriceKind::BestLimit];
}

const fn venue_bit(venue: OrderVenue) -> u8 {
    match venue {
        OrderVenue::Krx => 1,
        OrderVenue::Nxt => 2,
        OrderVenue::Sor => 4,
    }
}

const ALL_VENUES: [OrderVenue; 3] = [OrderVenue::Krx, OrderVenue::Nxt, OrderVenue::Sor];

macro_rules! bit_set {
    ($set:ident, $item:ident, $as_ts:literal, $bit:path, $all:path) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, TS)]
        #[ts(export, export_to = "contract/profile/", as = $as_ts)]
        pub struct $set(u8);

        impl $set {
            pub const EMPTY: $set = $set(0);

            pub const fn of(items: &[$item]) -> $set {
                let mut bits = 0;
                let mut at = 0;
                while at < items.len() {
                    bits |= $bit(items[at]);
                    at += 1;
                }
                $set(bits)
            }

            pub const fn contains(self, item: $item) -> bool {
                self.0 & $bit(item) != 0
            }

            pub const fn is_empty(self) -> bool {
                self.0 == 0
            }

            pub fn iter(self) -> impl Iterator<Item = $item> {
                $all.into_iter().filter(move |item| self.contains(*item))
            }
        }

        impl Serialize for $set {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_seq(self.iter())
            }
        }

        impl<'de> Deserialize<'de> for $set {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let items = Vec::<$item>::deserialize(deserializer)?;
                Ok($set::of(&items))
            }
        }
    };
}

bit_set!(PriceKinds, PriceKind, "Vec<PriceKind>", PriceKind::bit, PriceKind::ALL);
bit_set!(VenueSet, OrderVenue, "Vec<OrderVenue>", venue_bit, ALL_VENUES);

impl PriceKinds {
    pub const fn allows(self, price: OrderPrice) -> bool {
        self.contains(PriceKind::of(price))
    }
}

impl VenueSet {
    pub const fn allows(self, venue: OrderVenue) -> bool {
        self.contains(venue)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/profile/")]
pub struct TradingCapabilities {
    pub prices: PriceKinds,
    pub venues: VenueSet,
    pub amend: AmendRule,
    pub partial_cancel: bool,
    pub credit: bool,
    pub fill_notice: FillNotice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/profile/")]
pub struct BrokerProfile {
    pub broker: Broker,
    pub wire: u8,
    pub key_fields: &'static [KeyField],
    pub token: TokenPolicy,
    pub secret_retention: SecretRetention,
    pub egress: EgressRule,
    pub client_order_id: ClientOrderId,
    pub trading: TradingCapabilities,
    pub mock: MockRule,
}

impl BrokerProfile {
    pub fn takes(&self, field: KeyField) -> bool {
        self.key_fields.contains(&field)
    }
}

const KIWOOM_PROFILE: BrokerProfile = BrokerProfile {
    broker: Broker::Kiwoom,
    wire: 1,
    key_fields: &[KeyField::AppKey, KeyField::AppSecret],
    token: TokenPolicy { lifetime_secs: 86_400, single_live: true, min_reissue_secs: 0 },
    secret_retention: SecretRetention::TokenOnly,
    egress: EgressRule::MustRegister,
    client_order_id: ClientOrderId::None,
    trading: TradingCapabilities {
        prices: PriceKinds::of(&[PriceKind::Limit, PriceKind::Market, PriceKind::BestLimit]),
        venues: VenueSet::of(&[OrderVenue::Krx, OrderVenue::Nxt, OrderVenue::Sor]),
        amend: AmendRule::PriceAndQuantity,
        partial_cancel: true,
        credit: false,
        fill_notice: FillNotice::Socket,
    },
    mock: MockRule::SeparateHost,
};

const KIS_PROFILE: BrokerProfile = BrokerProfile {
    broker: Broker::Kis,
    wire: 2,
    key_fields: &[KeyField::AppKey, KeyField::AppSecret, KeyField::AccountNo, KeyField::HtsId],
    token: TokenPolicy { lifetime_secs: 86_400, single_live: false, min_reissue_secs: 21_600 },
    secret_retention: SecretRetention::PerCall,
    egress: EgressRule::Unconfirmed,
    client_order_id: ClientOrderId::None,
    trading: TradingCapabilities {
        prices: PriceKinds::of(&[PriceKind::Limit, PriceKind::Market, PriceKind::BestLimit]),
        venues: VenueSet::of(&[OrderVenue::Krx, OrderVenue::Nxt, OrderVenue::Sor]),
        amend: AmendRule::PriceAndQuantity,
        partial_cancel: true,
        credit: false,
        fill_notice: FillNotice::SocketEncrypted,
    },
    mock: MockRule::SeparateHost,
};

pub const BROKER_PROFILES: [BrokerProfile; 2] = [KIWOOM_PROFILE, KIS_PROFILE];

impl Broker {
    pub const fn profile(self) -> &'static BrokerProfile {
        match self {
            Broker::Kiwoom => &BROKER_PROFILES[0],
            Broker::Kis => &BROKER_PROFILES[1],
        }
    }
}

pub fn broker_profiles_module() -> String {
    let entries: Vec<String> = BROKER_PROFILES
        .iter()
        .map(|profile| {
            let data = serde_json::to_string_pretty(profile).expect("증권사 프로필은 JSON으로 바뀐다");
            format!("  \"{}\": {}", profile.broker.label(), data.replace('\n', "\n  "))
        })
        .collect();
    format!(
        "// This file was generated by [ts-rs](https://github.com/Aleph-Alpha/ts-rs). Do not edit this file manually.\n\nimport type {{ Broker }} from \"./contract/Broker\";\nimport type {{ BrokerProfile }} from \"./contract/profile/BrokerProfile\";\n\nexport const BROKER_PROFILE: Record<Broker, BrokerProfile> = {{\n{}\n}};\n\nexport const BROKER_PROFILES: readonly BrokerProfile[] = Object.values(BROKER_PROFILE);\n",
        entries.join(",\n")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_profile_sits_at_the_index_its_broker_looks_up() {
        for profile in &BROKER_PROFILES {
            assert_eq!(profile.broker.profile(), profile);
        }
        assert_eq!(BROKER_PROFILES.len(), 2);
    }

    #[test]
    fn every_profile_takes_an_app_key_and_secret_and_a_price_and_a_venue() {
        for profile in &BROKER_PROFILES {
            assert!(profile.takes(KeyField::AppKey) && profile.takes(KeyField::AppSecret), "{:?}", profile.broker);
            assert!(!profile.trading.prices.is_empty() && !profile.trading.venues.is_empty(), "{:?}", profile.broker);
        }
    }

    #[test]
    fn only_kis_holds_the_secret_for_every_call_and_takes_an_account_and_hts_id() {
        assert_eq!(Broker::Kiwoom.profile().secret_retention, SecretRetention::TokenOnly);
        assert_eq!(Broker::Kis.profile().secret_retention, SecretRetention::PerCall);
        assert!(!Broker::Kiwoom.profile().takes(KeyField::AccountNo) && !Broker::Kiwoom.profile().takes(KeyField::HtsId));
        assert!(Broker::Kis.profile().takes(KeyField::AccountNo) && Broker::Kis.profile().takes(KeyField::HtsId));
    }

    #[test]
    fn a_price_kind_set_allows_exactly_the_kinds_it_lists() {
        let only_limit = PriceKinds::of(&[PriceKind::Limit]);
        assert!(only_limit.allows(OrderPrice::Limit { price: 70_000 }));
        assert!(!only_limit.allows(OrderPrice::Market) && !only_limit.allows(OrderPrice::BestLimit));
        assert!(PriceKinds::EMPTY.is_empty());
    }

    #[test]
    fn sets_serialize_as_string_arrays_and_read_back() {
        let prices = PriceKinds::of(&[PriceKind::BestLimit, PriceKind::Limit]);
        let text = serde_json::to_string(&prices).unwrap();
        assert_eq!(text, "[\"limit\",\"best_limit\"]");
        assert_eq!(serde_json::from_str::<PriceKinds>(&text).unwrap(), prices);
        let venues = VenueSet::of(&[OrderVenue::Sor, OrderVenue::Krx]);
        assert_eq!(serde_json::to_string(&venues).unwrap(), "[\"krx\",\"sor\"]");
        assert_eq!(serde_json::from_str::<VenueSet>("[\"nxt\",\"nxt\"]").unwrap(), VenueSet::of(&[OrderVenue::Nxt]));
        assert!(serde_json::from_str::<PriceKinds>("[\"iceberg\"]").is_err());
    }

    #[test]
    fn every_profile_wire_value_is_unique_and_matches_its_broker() {
        let wires: Vec<u8> = BROKER_PROFILES.iter().map(|profile| profile.wire).collect();
        assert_eq!(wires, [1, 2]);
        for profile in &BROKER_PROFILES {
            assert_eq!(profile.broker.wire(), profile.wire);
        }
    }

    #[test]
    fn the_profile_module_lists_every_broker_in_order() {
        let module = broker_profiles_module();
        let kiwoom = module.find("\"kiwoom\": {").unwrap();
        let kis = module.find("\"kis\": {").unwrap();
        assert!(kiwoom < kis);
        assert!(module.contains("\"prices\": [\n"));
    }
}
