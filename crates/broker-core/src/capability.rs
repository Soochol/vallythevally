use contract::broker_profile::TradingCapabilities;
use contract::gateway::{GatewayErrorCode, OrderCommand};

pub fn reject_unsupported(capabilities: &TradingCapabilities, command: &OrderCommand) -> Result<(), GatewayErrorCode> {
    if capabilities.allows(command) { Ok(()) } else { Err(GatewayErrorCode::Unsupported) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contract::Broker;
    use contract::SymbolCode;
    use contract::broker_profile::{AmendRule, FillNotice, PriceKind, PriceKinds, VenueSet};
    use contract::gateway::{BrokerAccountNo, BrokerAccountRef, OrderFunding, OrderPrice, OrderSide, OrderVenue};

    fn place(venue: OrderVenue, price: OrderPrice, funding: OrderFunding) -> OrderCommand {
        OrderCommand::Place { target: BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("12345678").unwrap() }, symbol: SymbolCode::parse("005930").unwrap(), side: OrderSide::Buy, venue, price, quantity: 1, funding }
    }

    #[test]
    fn a_command_outside_the_capabilities_is_refused_as_unsupported_and_one_inside_passes() {
        let krx_limit_only = TradingCapabilities { prices: PriceKinds::of(&[PriceKind::Limit]), venues: VenueSet::of(&[OrderVenue::Krx]), amend: AmendRule::None, partial_cancel: false, credit: false, fill_notice: FillNotice::Polling };
        assert_eq!(reject_unsupported(&krx_limit_only, &place(OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, OrderFunding::Cash)), Ok(()));
        assert_eq!(reject_unsupported(&krx_limit_only, &place(OrderVenue::Nxt, OrderPrice::Limit { price: 70_000 }, OrderFunding::Cash)), Err(GatewayErrorCode::Unsupported));
        assert_eq!(reject_unsupported(&krx_limit_only, &place(OrderVenue::Krx, OrderPrice::Market, OrderFunding::Cash)), Err(GatewayErrorCode::Unsupported));
        assert_eq!(reject_unsupported(&krx_limit_only, &place(OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, OrderFunding::Credit)), Err(GatewayErrorCode::Unsupported));
        let with_credit = TradingCapabilities { credit: true, ..krx_limit_only };
        assert_eq!(reject_unsupported(&with_credit, &place(OrderVenue::Krx, OrderPrice::Limit { price: 70_000 }, OrderFunding::Credit)), Ok(()));
    }
}
