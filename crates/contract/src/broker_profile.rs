use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Broker;
use crate::gateway::{OrderCommand, OrderPrice, OrderVenue};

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
    AfterHoursClose,
    StopLimit,
}

impl PriceKind {
    pub const fn of(price: OrderPrice) -> PriceKind {
        match price {
            OrderPrice::Limit { .. } => PriceKind::Limit,
            OrderPrice::Market => PriceKind::Market,
            OrderPrice::BestLimit => PriceKind::BestLimit,
            OrderPrice::AfterHoursClose { .. } => PriceKind::AfterHoursClose,
            OrderPrice::StopLimit { .. } => PriceKind::StopLimit,
        }
    }

    const fn bit(self) -> u8 {
        match self {
            PriceKind::Limit => 1,
            PriceKind::Market => 2,
            PriceKind::BestLimit => 4,
            PriceKind::AfterHoursClose => 8,
            PriceKind::StopLimit => 16,
        }
    }

    const ALL: [PriceKind; 5] = [PriceKind::Limit, PriceKind::Market, PriceKind::BestLimit, PriceKind::AfterHoursClose, PriceKind::StopLimit];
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

impl TradingCapabilities {
    pub fn allows(&self, command: &OrderCommand) -> bool {
        match command {
            OrderCommand::Place { price, venue, funding, .. } => self.prices.allows(*price) && self.venues.allows(*venue) && (!funding.is_credit() || self.credit),
            OrderCommand::Amend { price, .. } => self.amend != AmendRule::None && matches!(price, OrderPrice::Limit { .. } | OrderPrice::StopLimit { .. }) && self.prices.allows(*price),
            OrderCommand::Cancel { quantity, .. } => quantity.is_none() || self.partial_cancel,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum WebPlacement {
    Direct,
    AppOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum AppPlacement {
    Direct,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Placement {
    #[ts(inline)]
    pub web: WebPlacement,
    #[ts(inline)]
    pub app: AppPlacement,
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
    #[ts(inline)]
    pub placement: Placement,
}

impl BrokerProfile {
    pub fn takes(&self, field: KeyField) -> bool {
        self.key_fields.contains(&field)
    }

    pub fn orders_on_web(&self) -> bool {
        self.placement.web == WebPlacement::Direct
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
        prices: PriceKinds::of(&[PriceKind::Limit, PriceKind::Market, PriceKind::BestLimit, PriceKind::AfterHoursClose, PriceKind::StopLimit]),
        venues: VenueSet::of(&[OrderVenue::Krx, OrderVenue::Nxt, OrderVenue::Sor]),
        amend: AmendRule::PriceAndQuantity,
        partial_cancel: true,
        credit: true,
        fill_notice: FillNotice::Socket,
    },
    mock: MockRule::SeparateHost,
    placement: Placement { web: WebPlacement::Direct, app: AppPlacement::Direct },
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
        credit: true,
        fill_notice: FillNotice::SocketEncrypted,
    },
    mock: MockRule::SeparateHost,
    placement: Placement { web: WebPlacement::AppOnly, app: AppPlacement::Direct },
};

const TOSS_PROFILE: BrokerProfile = BrokerProfile {
    broker: Broker::Toss,
    wire: 3,
    key_fields: &[KeyField::AppKey, KeyField::AppSecret],
    token: TokenPolicy { lifetime_secs: 86_400, single_live: true, min_reissue_secs: 0 },
    secret_retention: SecretRetention::TokenOnly,
    egress: EgressRule::MustRegister,
    client_order_id: ClientOrderId::Native { max_len: 36, ttl_secs: 600 },
    trading: TradingCapabilities {
        prices: PriceKinds::of(&[PriceKind::Limit, PriceKind::Market]),
        venues: VenueSet::of(&[OrderVenue::Sor]),
        amend: AmendRule::PriceAndQuantity,
        partial_cancel: false,
        credit: false,
        fill_notice: FillNotice::Socket,
    },
    mock: MockRule::Unavailable,
    placement: Placement { web: WebPlacement::AppOnly, app: AppPlacement::Direct },
};

pub const BROKER_PROFILES: [BrokerProfile; 3] = [KIWOOM_PROFILE, KIS_PROFILE, TOSS_PROFILE];

impl Broker {
    pub const fn profile(self) -> &'static BrokerProfile {
        match self {
            Broker::Kiwoom => &BROKER_PROFILES[0],
            Broker::Kis => &BROKER_PROFILES[1],
            Broker::Toss => &BROKER_PROFILES[2],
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
    use crate::gateway::OrderFunding;

    #[test]
    fn every_profile_sits_at_the_index_its_broker_looks_up() {
        for profile in &BROKER_PROFILES {
            assert_eq!(profile.broker.profile(), profile);
        }
        assert_eq!(BROKER_PROFILES.len(), 3);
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
        assert_eq!(Broker::Toss.profile().secret_retention, SecretRetention::TokenOnly);
        assert!(!Broker::Kiwoom.profile().takes(KeyField::AccountNo) && !Broker::Kiwoom.profile().takes(KeyField::HtsId));
        assert!(Broker::Kis.profile().takes(KeyField::AccountNo) && Broker::Kis.profile().takes(KeyField::HtsId));
        assert!(!Broker::Toss.profile().takes(KeyField::AccountNo) && !Broker::Toss.profile().takes(KeyField::HtsId));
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
        assert_eq!(wires, [1, 2, 3]);
        for profile in &BROKER_PROFILES {
            assert_eq!(profile.broker.wire(), profile.wire);
        }
    }

    #[test]
    fn the_profile_module_lists_every_broker_in_order() {
        let module = broker_profiles_module();
        let kiwoom = module.find("\"kiwoom\": {").unwrap();
        let kis = module.find("\"kis\": {").unwrap();
        let toss = module.find("\"toss\": {").unwrap();
        assert!(kiwoom < kis && kis < toss);
        assert!(module.contains("\"prices\": [\n"));
    }

    #[test]
    fn kiwoom_is_direct_on_web_and_app_and_kis_and_toss_are_app_only_on_web() {
        assert_eq!(Broker::Kiwoom.profile().placement, Placement { web: WebPlacement::Direct, app: AppPlacement::Direct });
        assert_eq!(Broker::Kis.profile().placement, Placement { web: WebPlacement::AppOnly, app: AppPlacement::Direct });
        assert_eq!(Broker::Toss.profile().placement, Placement { web: WebPlacement::AppOnly, app: AppPlacement::Direct });
        assert!(Broker::Kiwoom.profile().orders_on_web());
        assert!(!Broker::Kis.profile().orders_on_web());
        assert!(!Broker::Toss.profile().orders_on_web());
    }

    #[test]
    fn toss_profile_matches_adr_0116_and_enforces_its_trading_capabilities() {
        let profile = Broker::Toss.profile();
        assert_eq!(profile.broker, Broker::Toss);
        assert_eq!(profile.wire, 3);
        assert_eq!(Broker::Toss.label(), "toss");
        assert_eq!(profile.key_fields, &[KeyField::AppKey, KeyField::AppSecret]);
        assert_eq!(profile.token, TokenPolicy { lifetime_secs: 86_400, single_live: true, min_reissue_secs: 0 });
        assert_eq!(profile.secret_retention, SecretRetention::TokenOnly);
        assert_eq!(profile.egress, EgressRule::MustRegister);
        assert_eq!(profile.client_order_id, ClientOrderId::Native { max_len: 36, ttl_secs: 600 });
        assert_eq!(profile.mock, MockRule::Unavailable);
        assert_eq!(profile.placement, Placement { web: WebPlacement::AppOnly, app: AppPlacement::Direct });
        assert_eq!(profile.trading.amend, AmendRule::PriceAndQuantity);
        assert!(!profile.trading.partial_cancel);
        assert!(!profile.trading.credit);
        assert_eq!(profile.trading.fill_notice, FillNotice::Socket);

        let trading = profile.trading;
        let amend = |price| OrderCommand::Amend { target: target(), symbol: crate::SymbolCode::parse("005930").unwrap(), original_order_no: crate::gateway::OrderNo::parse("0001").unwrap(), price, quantity: 1 };
        let cancel = |quantity| OrderCommand::Cancel { target: target(), symbol: crate::SymbolCode::parse("005930").unwrap(), original_order_no: crate::gateway::OrderNo::parse("0001").unwrap(), quantity };
        let after_hours = OrderPrice::AfterHoursClose { session: crate::gateway::AfterHoursSession::Post };

        assert!(trading.allows(&place(OrderVenue::Sor, OrderPrice::Limit { price: 70_000 })));
        assert!(trading.allows(&place(OrderVenue::Sor, OrderPrice::Market)));
        assert!(trading.allows(&amend(OrderPrice::Limit { price: 70_500 })));
        assert!(trading.allows(&cancel(None)));

        assert!(!trading.allows(&place(OrderVenue::Sor, OrderPrice::BestLimit)));
        assert!(!trading.allows(&place(OrderVenue::Sor, after_hours)));
        assert!(!trading.allows(&place(OrderVenue::Krx, OrderPrice::Limit { price: 70_000 })));
        assert!(!trading.allows(&place(OrderVenue::Nxt, OrderPrice::Limit { price: 70_000 })));
        assert!(!trading.allows(&place_with(OrderVenue::Sor, OrderPrice::Limit { price: 70_000 }, OrderFunding::Credit)));
        assert!(!trading.allows(&cancel(Some(1))));
    }

    #[test]
    fn a_broker_direct_on_web_lists_trading_capabilities() {
        for profile in &BROKER_PROFILES {
            if profile.orders_on_web() {
                assert!(!profile.trading.prices.is_empty() && !profile.trading.venues.is_empty(), "{:?}", profile.broker);
            }
        }
    }

    #[test]
    fn placement_round_trips_through_snake_case_json() {
        let direct = Placement { web: WebPlacement::Direct, app: AppPlacement::Direct };
        let app_only = Placement { web: WebPlacement::AppOnly, app: AppPlacement::Direct };
        assert_eq!(serde_json::to_string(&direct).unwrap(), "{\"web\":\"direct\",\"app\":\"direct\"}");
        assert_eq!(serde_json::to_string(&app_only).unwrap(), "{\"web\":\"app_only\",\"app\":\"direct\"}");
        assert_eq!(serde_json::from_str::<Placement>("{\"web\":\"app_only\",\"app\":\"direct\"}").unwrap(), app_only);
        assert_eq!(serde_json::from_str::<Placement>("{\"web\":\"direct\",\"app\":\"direct\"}").unwrap(), direct);
    }

    fn restricted() -> TradingCapabilities {
        TradingCapabilities { prices: PriceKinds::of(&[PriceKind::Limit]), venues: VenueSet::of(&[OrderVenue::Sor]), amend: AmendRule::None, partial_cancel: false, credit: false, fill_notice: FillNotice::Polling }
    }

    fn target() -> crate::gateway::BrokerAccountRef {
        crate::gateway::BrokerAccountRef { broker: Broker::Kiwoom, broker_account: crate::gateway::BrokerAccountNo::parse("12345678").unwrap() }
    }

    fn place(venue: OrderVenue, price: OrderPrice) -> OrderCommand {
        place_with(venue, price, OrderFunding::Cash)
    }

    fn place_with(venue: OrderVenue, price: OrderPrice, funding: OrderFunding) -> OrderCommand {
        OrderCommand::Place { target: target(), symbol: crate::SymbolCode::parse("005930").unwrap(), side: crate::gateway::OrderSide::Buy, venue, price, quantity: 1, funding }
    }

    #[test]
    fn a_place_command_is_allowed_only_when_its_price_kind_and_venue_are_both_in_the_sets() {
        let capabilities = restricted();
        assert!(capabilities.allows(&place(OrderVenue::Sor, OrderPrice::Limit { price: 70_000 })));
        assert!(!capabilities.allows(&place(OrderVenue::Krx, OrderPrice::Limit { price: 70_000 })));
        assert!(!capabilities.allows(&place(OrderVenue::Sor, OrderPrice::Market)));
        assert!(!capabilities.allows(&place(OrderVenue::Sor, OrderPrice::BestLimit)));
        assert!(!capabilities.allows(&place_with(OrderVenue::Sor, OrderPrice::Limit { price: 70_000 }, OrderFunding::Credit)));
        let with_credit = TradingCapabilities { credit: true, ..capabilities };
        assert!(with_credit.allows(&place_with(OrderVenue::Sor, OrderPrice::Limit { price: 70_000 }, OrderFunding::Credit)));
    }

    #[test]
    fn amend_needs_an_amend_rule_and_a_price_kind_in_the_set_and_partial_cancel_needs_the_flag() {
        let amend = |price| OrderCommand::Amend { target: target(), symbol: crate::SymbolCode::parse("005930").unwrap(), original_order_no: crate::gateway::OrderNo::parse("0001").unwrap(), price, quantity: 1 };
        let cancel = |quantity| OrderCommand::Cancel { target: target(), symbol: crate::SymbolCode::parse("005930").unwrap(), original_order_no: crate::gateway::OrderNo::parse("0001").unwrap(), quantity };
        let capabilities = restricted();
        assert!(!capabilities.allows(&amend(OrderPrice::Limit { price: 70_000 })));
        assert!(capabilities.allows(&cancel(None)));
        assert!(!capabilities.allows(&cancel(Some(1))));
        let price_only = TradingCapabilities { amend: AmendRule::PriceOnly, partial_cancel: true, ..capabilities };
        assert!(price_only.allows(&amend(OrderPrice::Limit { price: 70_000 })));
        assert!(!price_only.allows(&amend(OrderPrice::Market)));
        assert!(price_only.allows(&cancel(Some(1))));
    }

    #[test]
    fn amend_is_allowed_only_with_a_limit_price_whatever_price_kinds_the_broker_lists() {
        let amend = |price| OrderCommand::Amend { target: target(), symbol: crate::SymbolCode::parse("005930").unwrap(), original_order_no: crate::gateway::OrderNo::parse("0001").unwrap(), price, quantity: 1 };
        for profile in &BROKER_PROFILES {
            assert!(profile.trading.prices.allows(OrderPrice::Market), "{:?}", profile.broker);
            assert!(profile.trading.allows(&amend(OrderPrice::Limit { price: 70_000 })), "{:?}", profile.broker);
            assert!(!profile.trading.allows(&amend(OrderPrice::Market)), "{:?}", profile.broker);
            assert!(!profile.trading.allows(&amend(OrderPrice::BestLimit)), "{:?}", profile.broker);
        }
    }

    #[test]
    fn after_hours_close_is_a_kiwoom_only_price_and_cannot_amend() {
        let after_hours = OrderPrice::AfterHoursClose { session: crate::gateway::AfterHoursSession::Post };
        let amend = OrderCommand::Amend { target: target(), symbol: crate::SymbolCode::parse("005930").unwrap(), original_order_no: crate::gateway::OrderNo::parse("0001").unwrap(), price: after_hours, quantity: 1 };
        let kiwoom = Broker::Kiwoom.profile().trading;
        let kis = Broker::Kis.profile().trading;
        assert!(kiwoom.allows(&place(OrderVenue::Krx, after_hours)));
        assert!(!kis.allows(&place(OrderVenue::Krx, after_hours)));
        assert!(!kiwoom.allows(&amend));
    }

    #[test]
    fn stop_limit_is_placed_and_amended_at_kiwoom_only() {
        let stop = OrderPrice::StopLimit { trigger: 70_000, limit: 70_500 };
        let amend = OrderCommand::Amend { target: target(), symbol: crate::SymbolCode::parse("005930").unwrap(), original_order_no: crate::gateway::OrderNo::parse("0001").unwrap(), price: stop, quantity: 1 };
        for profile in &BROKER_PROFILES {
            let kiwoom = profile.broker == Broker::Kiwoom;
            assert_eq!(profile.trading.allows(&place(OrderVenue::Sor, stop)), kiwoom, "{:?}", profile.broker);
            assert_eq!(profile.trading.allows(&amend), kiwoom, "{:?}", profile.broker);
        }
    }

    #[test]
    fn every_listed_profile_allows_the_commands_it_lists() {
        for profile in &BROKER_PROFILES {
            for venue in profile.trading.venues.iter() {
                for price in profile.trading.prices.iter() {
                    let price = match price {
                        PriceKind::Limit => OrderPrice::Limit { price: 70_000 },
                        PriceKind::Market => OrderPrice::Market,
                        PriceKind::BestLimit => OrderPrice::BestLimit,
                        PriceKind::AfterHoursClose => OrderPrice::AfterHoursClose { session: crate::gateway::AfterHoursSession::Post },
                        PriceKind::StopLimit => OrderPrice::StopLimit { trigger: 70_000, limit: 70_500 },
                    };
                    assert!(profile.trading.allows(&place(venue, price)), "{:?}", profile.broker);
                }
            }
        }
    }
}
