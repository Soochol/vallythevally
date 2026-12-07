use std::num::NonZeroU64;

use contract::accumulate::AccumulatePlan;
use contract::gateway::{OrderPrice, OrderVenue};
use serde::{Deserialize, Serialize};

use crate::types::{AccumulateSettings, Basis, OrderKind, RuleConfig, RuleMode, SkipReason, Won};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteSnapshot {
    pub current_won: Option<Won>,
    pub best_ask_won: Option<Won>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolStatus {
    pub halted: bool,
    pub vi_active: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub available: bool,
    pub buying_power_won: Won,
    pub confirm_won: Won,
}

pub struct EvaluationInput<'a> {
    pub rule: &'a RuleConfig,
    pub settings: AccumulateSettings,
    pub today_live_spent_won: Won,
    pub quote: QuoteSnapshot,
    pub account: AccountStatus,
    pub symbol: SymbolStatus,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum Evaluation {
    Skip {
        reason: SkipReason,
        price_won: Won,
        carry_after: Option<Won>,
    },
    DryRun {
        quantity: NonZeroU64,
        price_won: Won,
        amount_won: Won,
        carry_after: Won,
    },
    PlaceOrder {
        quantity: NonZeroU64,
        price_won: Won,
        amount_won: Won,
        budget_won: Won,
        order_kind: OrderKind,
    },
}

pub fn reference_price(order_kind: OrderKind, quote: QuoteSnapshot) -> Option<Won> {
    let raw = match order_kind {
        OrderKind::Market | OrderKind::LimitCurrent => quote.current_won,
        OrderKind::BestLimit => quote.best_ask_won.or(quote.current_won),
    };
    raw.filter(|price| price.get() > 0)
}

pub fn evaluate(input: &EvaluationInput<'_>) -> Evaluation {
    let rule = input.rule;
    let ref_price = reference_price(rule.order_kind, input.quote);
    let recorded_price = ref_price.unwrap_or(Won::ZERO);

    if input.settings.paused {
        return Evaluation::Skip { reason: SkipReason::Paused, price_won: recorded_price, carry_after: None };
    }
    if !input.account.available {
        return Evaluation::Skip { reason: SkipReason::AccountUnavailable, price_won: recorded_price, carry_after: None };
    }
    if input.symbol.halted {
        return Evaluation::Skip { reason: SkipReason::Halted, price_won: recorded_price, carry_after: None };
    }
    if input.symbol.vi_active {
        return Evaluation::Skip { reason: SkipReason::ViActive, price_won: recorded_price, carry_after: None };
    }
    let Some(price) = ref_price else {
        return Evaluation::Skip { reason: SkipReason::NoPrice, price_won: Won::ZERO, carry_after: None };
    };
    if let Some(cap) = rule.price_cap_won
        && price > cap
    {
        return Evaluation::Skip { reason: SkipReason::OverPriceCap, price_won: price, carry_after: None };
    }

    let (quantity, budget) = match rule.basis {
        Basis::Amount { won } => {
            let budget = if rule.carry_enabled { won.saturating_add(rule.carry_won) } else { won };
            let shares = budget.get() / price.get();
            match NonZeroU64::new(shares) {
                Some(qty) => (qty, budget),
                None => {
                    let carry_after = if rule.carry_enabled { budget } else { Won::ZERO };
                    return Evaluation::Skip { reason: SkipReason::UnderOneShare, price_won: price, carry_after: Some(carry_after) };
                }
            }
        }
        Basis::Quantity { shares } => (shares, Won::ZERO),
    };

    let Some(amount) = price.checked_mul(quantity.get()) else {
        return Evaluation::Skip { reason: SkipReason::OverDailyLimit, price_won: price, carry_after: None };
    };
    if input.today_live_spent_won.saturating_add(amount) > input.settings.daily_limit_won {
        return Evaluation::Skip { reason: SkipReason::OverDailyLimit, price_won: price, carry_after: None };
    }
    if amount >= input.account.confirm_won {
        return Evaluation::Skip { reason: SkipReason::NeedsConfirmation, price_won: price, carry_after: None };
    }
    if amount > input.account.buying_power_won {
        return Evaluation::Skip { reason: SkipReason::InsufficientCash, price_won: price, carry_after: None };
    }

    match rule.mode {
        RuleMode::DryRun => {
            let carry_after = settled_carry(rule.basis, rule.carry_enabled, budget, amount);
            Evaluation::DryRun { quantity, price_won: price, amount_won: amount, carry_after }
        }
        RuleMode::Live => Evaluation::PlaceOrder { quantity, price_won: price, amount_won: amount, budget_won: budget, order_kind: rule.order_kind },
    }
}

pub const fn settled_carry(basis: Basis, carry_enabled: bool, budget_won: Won, filled_amount_won: Won) -> Won {
    match basis {
        Basis::Amount { .. } if carry_enabled => budget_won.saturating_sub(filled_amount_won),
        _ => Won::ZERO,
    }
}

pub fn plan_from_order(quantity: NonZeroU64, price_won: Won, order_kind: OrderKind) -> Option<AccumulatePlan> {
    if price_won.get() == 0 {
        return None;
    }
    let quantity = u32::try_from(quantity.get()).ok()?;
    let price = match order_kind {
        OrderKind::Market => OrderPrice::Market,
        OrderKind::BestLimit => OrderPrice::BestLimit,
        OrderKind::LimitCurrent => OrderPrice::Limit { price: u32::try_from(price_won.get()).ok()? },
    };
    Some(AccumulatePlan { quantity, price, reference_price_won: price_won.get(), venue: OrderVenue::Krx })
}

#[cfg(test)]
mod tests {
    use contract::SymbolCode;
    use contract::accumulate::AccumulateRuleId;

    use super::*;
    use crate::types::{AtMinute, Cycle};

    fn sample_rule() -> RuleConfig {
        RuleConfig {
            id: AccumulateRuleId::parse("rule-0001").unwrap(),
            symbol: SymbolCode::parse("005930").unwrap(),
            mode: RuleMode::Live,
            basis: Basis::Amount { won: Won(100_000) },
            carry_enabled: true,
            carry_won: Won::ZERO,
            cycle: Cycle::Daily,
            at_minute: AtMinute::DEFAULT,
            order_kind: OrderKind::Market,
            price_cap_won: None,
            enabled: true,
            created_at_ms: 1,
            expires_at_ms: i64::MAX,
        }
    }

    fn ok_input<'a>(rule: &'a RuleConfig, settings: AccumulateSettings) -> EvaluationInput<'a> {
        EvaluationInput {
            rule,
            settings,
            today_live_spent_won: Won::ZERO,
            quote: QuoteSnapshot { current_won: Some(Won(34_000)), best_ask_won: Some(Won(34_100)) },
            account: AccountStatus { available: true, buying_power_won: Won(10_000_000), confirm_won: Won(100_000_000) },
            symbol: SymbolStatus { halted: false, vi_active: false },
        }
    }

    #[test]
    fn skips_follow_the_exact_ten_step_priority() {
        let mut rule = sample_rule();
        rule.price_cap_won = Some(Won(30_000));
        let mut input = EvaluationInput {
            rule: &rule,
            settings: AccumulateSettings { paused: true, daily_limit_won: Won(50_000) },
            today_live_spent_won: Won(40_000),
            quote: QuoteSnapshot { current_won: None, best_ask_won: None },
            account: AccountStatus { available: false, buying_power_won: Won(10_000), confirm_won: Won(20_000) },
            symbol: SymbolStatus { halted: true, vi_active: true },
        };

        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::Paused, price_won: Won::ZERO, carry_after: None });

        input.settings.paused = false;
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::AccountUnavailable, price_won: Won::ZERO, carry_after: None });

        input.account.available = true;
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::Halted, price_won: Won::ZERO, carry_after: None });

        input.symbol.halted = false;
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::ViActive, price_won: Won::ZERO, carry_after: None });

        input.symbol.vi_active = false;
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::NoPrice, price_won: Won::ZERO, carry_after: None });

        input.quote.current_won = Some(Won(35_000));
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::OverPriceCap, price_won: Won(35_000), carry_after: None });

        input.quote.current_won = Some(Won(30_000));
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::OverDailyLimit, price_won: Won(30_000), carry_after: None });

        input.settings.daily_limit_won = Won(1_000_000);
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::NeedsConfirmation, price_won: Won(30_000), carry_after: None });

        input.account.confirm_won = Won(100_000_000);
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::InsufficientCash, price_won: Won(30_000), carry_after: None });

        input.account.buying_power_won = Won(1_000_000);
        assert_eq!(
            evaluate(&input),
            Evaluation::PlaceOrder { quantity: NonZeroU64::new(3).unwrap(), price_won: Won(30_000), amount_won: Won(90_000), budget_won: Won(100_000), order_kind: OrderKind::Market }
        );
    }

    #[test]
    fn under_one_share_carries_and_dry_run_checks_daily_limit() {
        let mut rule = sample_rule();
        rule.basis = Basis::Amount { won: Won(50_000) };
        rule.carry_won = Won(30_000);
        let settings = AccumulateSettings::default();

        let mut input = ok_input(&rule, settings);
        input.quote.current_won = Some(Won(100_000));
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::UnderOneShare, price_won: Won(100_000), carry_after: Some(Won(80_000)) });

        rule.mode = RuleMode::DryRun;
        rule.carry_won = Won(80_000);
        let mut dry = ok_input(&rule, AccumulateSettings { paused: false, daily_limit_won: Won(105_000) });
        dry.quote.current_won = Some(Won(100_000));
        assert_eq!(evaluate(&dry), Evaluation::DryRun { quantity: NonZeroU64::new(1).unwrap(), price_won: Won(100_000), amount_won: Won(100_000), carry_after: Won(30_000) });

        dry.today_live_spent_won = Won(10_000);
        assert_eq!(evaluate(&dry), Evaluation::Skip { reason: SkipReason::OverDailyLimit, price_won: Won(100_000), carry_after: None });
    }

    #[test]
    fn best_limit_uses_best_ask_with_fallback_and_plan_sets_krx_venue() {
        let mut rule = sample_rule();
        rule.order_kind = OrderKind::BestLimit;
        rule.basis = Basis::Quantity { shares: NonZeroU64::new(2).unwrap() };
        let with_ask = ok_input(&rule, AccumulateSettings::default());
        assert_eq!(
            evaluate(&with_ask),
            Evaluation::PlaceOrder { quantity: NonZeroU64::new(2).unwrap(), price_won: Won(34_100), amount_won: Won(68_200), budget_won: Won::ZERO, order_kind: OrderKind::BestLimit }
        );

        let plan = plan_from_order(NonZeroU64::new(2).unwrap(), Won(34_100), OrderKind::BestLimit).unwrap();
        assert_eq!(plan, AccumulatePlan { quantity: 2, price: OrderPrice::BestLimit, reference_price_won: 34_100, venue: OrderVenue::Krx });

        let limit_plan = plan_from_order(NonZeroU64::new(2).unwrap(), Won(34_000), OrderKind::LimitCurrent).unwrap();
        assert_eq!(limit_plan, AccumulatePlan { quantity: 2, price: OrderPrice::Limit { price: 34_000 }, reference_price_won: 34_000, venue: OrderVenue::Krx });
    }
}
