use std::num::NonZeroU64;

use super::types::{AccumulateRule, AccumulateSettings, Basis, OrderKind, RuleMode, SkipReason, Won};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct QuoteSnapshot {
    pub current_won: Option<Won>,
    pub best_ask_won: Option<Won>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SymbolStatus {
    pub halted: bool,
    pub vi_active: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccountStatus {
    pub available: bool,
    pub buying_power_won: Won,
    pub confirm_won: Won,
}

pub struct EvaluationInput<'a> {
    pub rule: &'a AccumulateRule,
    pub settings: AccumulateSettings,
    pub today_live_spent_won: Won,
    pub quote: QuoteSnapshot,
    pub account: AccountStatus,
    pub symbol: SymbolStatus,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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
        Basis::Amount(base) => {
            let budget = if rule.carry_enabled { base.saturating_add(rule.carry_won) } else { base };
            let shares = budget.get() / price.get();
            match NonZeroU64::new(shares) {
                Some(qty) => (qty, budget),
                None => {
                    let carry_after = if rule.carry_enabled { budget } else { Won::ZERO };
                    return Evaluation::Skip { reason: SkipReason::UnderOneShare, price_won: price, carry_after: Some(carry_after) };
                }
            }
        }
        Basis::Quantity(qty) => (qty, Won::ZERO),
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
            let carry_after = settled_carry(rule, budget, amount);
            Evaluation::DryRun { quantity, price_won: price, amount_won: amount, carry_after }
        }
        RuleMode::Live => Evaluation::PlaceOrder { quantity, price_won: price, amount_won: amount, budget_won: budget, order_kind: rule.order_kind },
    }
}

pub fn settled_carry(rule: &AccumulateRule, budget_won: Won, filled_amount_won: Won) -> Won {
    match rule.basis {
        Basis::Amount(_) if rule.carry_enabled => budget_won.saturating_sub(filled_amount_won),
        _ => Won::ZERO,
    }
}

#[cfg(test)]
mod tests {
    use domain::StockCode;

    use super::*;
    use crate::accumulate::types::{AtMinute, Cycle};

    fn sample_rule() -> AccumulateRule {
        AccumulateRule {
            id: "r1".into(),
            code: StockCode::parse("005930").unwrap(),
            account_ref: "acc1".into(),
            mode: RuleMode::Live,
            basis: Basis::Amount(Won(100_000)),
            carry_enabled: true,
            carry_won: Won::ZERO,
            cycle: Cycle::Daily,
            at_minute: AtMinute::DEFAULT,
            order_kind: OrderKind::Market,
            price_cap_won: None,
            enabled: true,
            total_quantity: 0,
            total_cost_won: Won::ZERO,
            created_at: 1,
            updated_at: 1,
        }
    }

    fn ok_input<'a>(rule: &'a AccumulateRule, settings: AccumulateSettings) -> EvaluationInput<'a> {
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
            settings: AccumulateSettings { paused: true, daily_limit_won: Won(50_000), updated_at: 1 },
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
    fn price_cap_allows_equal_price_and_skips_above() {
        let mut rule = sample_rule();
        rule.price_cap_won = Some(Won(50_000));
        let settings = AccumulateSettings::default();

        let mut input = ok_input(&rule, settings);
        input.quote.current_won = Some(Won(50_000));
        assert!(matches!(evaluate(&input), Evaluation::PlaceOrder { quantity, .. } if quantity.get() == 2));

        input.quote.current_won = Some(Won(50_100));
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::OverPriceCap, price_won: Won(50_100), carry_after: None });
    }

    #[test]
    fn under_one_share_carries_when_enabled_and_zeros_when_disabled() {
        let mut rule = sample_rule();
        rule.basis = Basis::Amount(Won(50_000));
        rule.carry_won = Won(30_000);
        let settings = AccumulateSettings::default();

        let mut input = ok_input(&rule, settings);
        input.quote.current_won = Some(Won(100_000));
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::UnderOneShare, price_won: Won(100_000), carry_after: Some(Won(80_000)) });

        rule.carry_won = Won(80_000);
        let mut next = ok_input(&rule, settings);
        next.quote.current_won = Some(Won(100_000));
        assert_eq!(
            evaluate(&next),
            Evaluation::PlaceOrder { quantity: NonZeroU64::new(1).unwrap(), price_won: Won(100_000), amount_won: Won(100_000), budget_won: Won(130_000), order_kind: OrderKind::Market }
        );
        assert_eq!(settled_carry(&rule, Won(130_000), Won(100_000)), Won(30_000));

        rule.carry_enabled = false;
        let mut no_carry = ok_input(&rule, settings);
        no_carry.quote.current_won = Some(Won(100_000));
        assert_eq!(evaluate(&no_carry), Evaluation::Skip { reason: SkipReason::UnderOneShare, price_won: Won(100_000), carry_after: Some(Won::ZERO) });
        assert_eq!(settled_carry(&rule, Won(130_000), Won(100_000)), Won::ZERO);
    }

    #[test]
    fn dry_run_checks_daily_limit_as_if_live_and_computes_virtual_carry() {
        let mut rule = sample_rule();
        rule.mode = RuleMode::DryRun;
        rule.carry_won = Won(12_000);
        let settings = AccumulateSettings { paused: false, daily_limit_won: Won(105_000), updated_at: 1 };

        let mut over = ok_input(&rule, settings);
        over.today_live_spent_won = Won(10_000);
        over.quote.current_won = Some(Won(34_000));
        assert_eq!(evaluate(&over), Evaluation::Skip { reason: SkipReason::OverDailyLimit, price_won: Won(34_000), carry_after: None });

        let mut fits = ok_input(&rule, settings);
        fits.today_live_spent_won = Won(3_000);
        fits.quote.current_won = Some(Won(34_000));
        assert_eq!(
            evaluate(&fits),
            Evaluation::DryRun { quantity: NonZeroU64::new(3).unwrap(), price_won: Won(34_000), amount_won: Won(102_000), carry_after: Won(10_000) }
        );
    }

    #[test]
    fn best_limit_uses_best_ask_with_current_price_fallback() {
        let mut rule = sample_rule();
        rule.order_kind = OrderKind::BestLimit;
        rule.basis = Basis::Quantity(NonZeroU64::new(2).unwrap());
        let settings = AccumulateSettings::default();

        let with_ask = ok_input(&rule, settings);
        assert_eq!(
            evaluate(&with_ask),
            Evaluation::PlaceOrder { quantity: NonZeroU64::new(2).unwrap(), price_won: Won(34_100), amount_won: Won(68_200), budget_won: Won::ZERO, order_kind: OrderKind::BestLimit }
        );

        let mut without_ask = ok_input(&rule, settings);
        without_ask.quote.best_ask_won = None;
        assert_eq!(
            evaluate(&without_ask),
            Evaluation::PlaceOrder { quantity: NonZeroU64::new(2).unwrap(), price_won: Won(34_000), amount_won: Won(68_000), budget_won: Won::ZERO, order_kind: OrderKind::BestLimit }
        );
    }

    #[test]
    fn confirm_won_skips_at_exact_boundary() {
        let mut rule = sample_rule();
        rule.basis = Basis::Quantity(NonZeroU64::new(1000).unwrap());
        let settings = AccumulateSettings { paused: false, daily_limit_won: Won(500_000_000), updated_at: 1 };
        let mut input = ok_input(&rule, settings);
        input.quote.current_won = Some(Won(100_000));
        input.account.buying_power_won = Won(200_000_000);
        input.account.confirm_won = Won(100_000_000);
        assert_eq!(evaluate(&input), Evaluation::Skip { reason: SkipReason::NeedsConfirmation, price_won: Won(100_000), carry_after: None });

        input.account.confirm_won = Won(100_000_001);
        assert!(matches!(evaluate(&input), Evaluation::PlaceOrder { amount_won: Won(100_000_000), .. }));
    }
}
