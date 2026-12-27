use serde::Serialize;
use ts_rs::TS;

pub const SYSTEM_TOKENS_CEILING: u64 = 11_000;
const MICROS_PER_MILLION: u128 = 1_000_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TokenUse {
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub output: u64,
}

impl TokenUse {
    pub fn total(self) -> u64 {
        self.input.saturating_add(self.cache_read).saturating_add(self.cache_write).saturating_add(self.output)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Price {
    pub input: u32,
    pub output: u32,
    pub cache_read: u32,
    pub cache_write: u32,
}

pub const HAIKU_5_5: &str = "claude-haiku-5-5";
pub const SONNET_5_5: &str = "claude-sonnet-5-5";
pub const OPUS_5_5: &str = "claude-opus-5-5";

pub const PRICES: [(&str, Price); 3] = [
    (SONNET_5_5, Price { input: 2_000_000, output: 10_000_000, cache_read: 100_000, cache_write: 2_500_000 }),
    (HAIKU_5_5, Price { input: 100_000, output: 500_000, cache_read: 10_000, cache_write: 125_000 }),
    (OPUS_5_5, Price { input: 4_000_000, output: 20_000_000, cache_read: 200_000, cache_write: 5_000_000 }),
];

pub fn known(model: &str) -> bool {
    PRICES.iter().any(|(name, _)| *name == model)
}

pub fn supports_fallbacks(model: &str) -> bool {
    model != HAIKU_5_5
}

pub fn priciest() -> Price {
    PRICES.iter().map(|(_, price)| *price).fold(Price { input: 0, output: 0, cache_read: 0, cache_write: 0 }, |top, price| Price {
        input: top.input.max(price.input),
        output: top.output.max(price.output),
        cache_read: top.cache_read.max(price.cache_read),
        cache_write: top.cache_write.max(price.cache_write),
    })
}

pub fn price_of(model: &str) -> Price {
    PRICES.iter().find(|(name, _)| *name == model).map_or_else(priciest, |(_, price)| *price)
}

pub fn cost_micros(model: &str, tokens: TokenUse) -> u64 {
    let price = price_of(model);
    let sum = u128::from(tokens.input) * u128::from(price.input)
        + u128::from(tokens.cache_read) * u128::from(price.cache_read)
        + u128::from(tokens.cache_write) * u128::from(price.cache_write)
        + u128::from(tokens.output) * u128::from(price.output);
    u64::try_from(sum.div_ceil(MICROS_PER_MILLION)).unwrap_or(u64::MAX)
}

pub fn hold_for(user_bytes: usize, max_output: u32, model: &str, fallbacks: bool) -> (u64, u64) {
    let input = (user_bytes as u64).div_ceil(2) + SYSTEM_TOKENS_CEILING;
    let price = if fallbacks { priciest() } else { price_of(model) };
    let worst_input = TokenUse { cache_write: input, ..TokenUse::default() };
    let worst_output = TokenUse { output: u64::from(max_output), ..TokenUse::default() };
    let micros = u128::from(worst_input.cache_write) * u128::from(price.cache_write) + u128::from(worst_output.output) * u128::from(price.output);
    (input + u64::from(max_output), u64::try_from(micros.div_ceil(MICROS_PER_MILLION)).unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_token_kind_is_priced_separately_and_rounded_up() {
        let tokens = TokenUse { input: 1_000, cache_read: 5_000, cache_write: 2_000, output: 300 };
        assert_eq!(cost_micros(HAIKU_5_5, tokens), 100 + 50 + 250 + 150);
        assert_eq!(cost_micros(SONNET_5_5, tokens), 2_000 + 500 + 5_000 + 3_000);
        assert_eq!(cost_micros(HAIKU_5_5, TokenUse { input: 1, ..TokenUse::default() }), 1);
        assert_eq!(cost_micros(HAIKU_5_5, TokenUse::default()), 0);
    }

    #[test]
    fn an_unknown_model_is_priced_at_the_most_expensive_rate() {
        let tokens = TokenUse { input: 1_000_000, cache_read: 0, cache_write: 0, output: 1_000_000 };
        assert_eq!(cost_micros("claude-mystery-9", tokens), 4_000_000 + 20_000_000);
        assert_eq!(cost_micros("claude-mystery-9", tokens), cost_micros(OPUS_5_5, tokens));
    }

    #[test]
    fn the_hold_assumes_a_full_cache_miss_and_the_longest_output() {
        let (tokens, micros) = hold_for(2_000, 4_000, HAIKU_5_5, false);
        assert_eq!(tokens, 1_000 + SYSTEM_TOKENS_CEILING + 4_000);
        assert_eq!(micros, (12_000 * 125_000 + 4_000 * 500_000_u64).div_ceil(1_000_000));
        let (_, with_fallback) = hold_for(2_000, 4_000, HAIKU_5_5, true);
        assert!(with_fallback > micros, "대체 모델이 어디든 될 수 있으면 가장 비싼 단가로 잡는다");
    }

    #[test]
    fn only_models_with_server_side_fallbacks_may_ask_for_them() {
        assert!(!supports_fallbacks(HAIKU_5_5));
        assert!(supports_fallbacks(SONNET_5_5) && supports_fallbacks(OPUS_5_5));
        assert!(known(HAIKU_5_5) && !known("claude-mystery-9"));
    }
}
