use super::breaker::{DEFAULT_COOLDOWN_SECS, DEFAULT_FAILURES};
use crate::config::ConfigError;
use server::config::Secret;
use server::script_assist::usage::AssistLimits;
use server::script_assist::{AssistSettings, pricing};
use std::collections::HashMap;

pub const KEY_NAME: &str = "TIKK_API_ANTHROPIC_API_KEY";
pub const DEFAULT_DAILY_BUDGET_MICROS: i64 = 10_000_000;
pub const DEFAULT_WARN_PERCENT: i64 = 80;
pub const DEFAULT_MAX_CONCURRENT: usize = 4;
const MAX_CONCURRENT_CEILING: usize = 64;
pub const PUBLIC_DAY_CALLS: u32 = 10;
pub const PUBLIC_MONTH_CALLS: u32 = 100;
pub const PUBLIC_MIN_ACCOUNT_AGE_SECS: i64 = 86_400;
const DEPENDENT_NAMES: [&str; 14] = [
    "TIKK_API_AI_MODEL",
    "TIKK_API_AI_FALLBACKS",
    "TIKK_API_AI_DAY_CALLS",
    "TIKK_API_AI_MONTH_CALLS",
    "TIKK_API_AI_DAY_TOKENS",
    "TIKK_API_AI_MONTH_TOKENS",
    "TIKK_API_AI_DAILY_BUDGET_USD",
    "TIKK_API_AI_BUDGET_WARN_PERCENT",
    "TIKK_API_AI_MAX_CONCURRENT",
    "TIKK_API_AI_MIN_INTERVAL_SECS",
    "TIKK_API_AI_ATTEMPT_TIMEOUT_SECS",
    "TIKK_API_AI_REQUEST_DEADLINE_SECS",
    "TIKK_API_AI_BREAKER_FAILURES",
    "TIKK_API_AI_BREAKER_COOLDOWN_SECS",
];

#[derive(Debug, Clone)]
pub struct AssistConfig {
    pub settings: AssistSettings,
    pub daily_budget_micros: i64,
    pub warn_percent: i64,
    pub max_concurrent: usize,
    pub breaker_failures: u32,
    pub breaker_cooldown_secs: i64,
    pub min_account_age_secs: i64,
}

impl Default for AssistConfig {
    fn default() -> Self {
        AssistConfig {
            settings: AssistSettings::default(),
            daily_budget_micros: DEFAULT_DAILY_BUDGET_MICROS,
            warn_percent: DEFAULT_WARN_PERCENT,
            max_concurrent: DEFAULT_MAX_CONCURRENT,
            breaker_failures: DEFAULT_FAILURES,
            breaker_cooldown_secs: DEFAULT_COOLDOWN_SECS,
            min_account_age_secs: 0,
        }
    }
}

fn dollars_to_micros(name: &str, text: &str) -> Result<i64, ConfigError> {
    let invalid = || ConfigError(format!("{name}를 읽을 수 없습니다. 0보다 큰 달러 금액을 적습니다"));
    let (whole, fraction) = text.split_once('.').unwrap_or((text, ""));
    if whole.is_empty() || fraction.len() > 6 || !whole.bytes().chain(fraction.bytes()).all(|byte| byte.is_ascii_digit()) {
        return Err(invalid());
    }
    let micros = format!("{whole}{fraction:0<6}").parse::<i64>().map_err(|_| invalid())?;
    if micros <= 0 {
        return Err(invalid());
    }
    Ok(micros)
}

impl AssistConfig {
    pub fn from_values(values: &HashMap<String, String>) -> Result<AssistConfig, ConfigError> {
        let get = |name: &str| values.get(name).filter(|value| !value.is_empty());
        let Some(key) = get(KEY_NAME) else {
            if let Some(name) = DEPENDENT_NAMES.iter().find(|name| get(name).is_some()) {
                return Err(ConfigError(format!("{name}는 {KEY_NAME}와 함께 줍니다")));
            }
            let mut keyless = AssistConfig::default();
            keyless.settings.limits.day_calls = PUBLIC_DAY_CALLS;
            keyless.settings.limits.month_calls = PUBLIC_MONTH_CALLS;
            return Ok(keyless);
        };
        let count = |name: &str, default: u32| get(name).map_or(Ok(default), |value| value.parse::<u32>().map_err(|_| ConfigError(format!("{name}를 읽을 수 없습니다"))));
        let defaults = AssistSettings::default();
        let model = get("TIKK_API_AI_MODEL").cloned().unwrap_or(defaults.model);
        let fallbacks = match get("TIKK_API_AI_FALLBACKS").map(String::as_str) {
            None => pricing::supports_fallbacks(&model),
            Some("1") => true,
            Some("0") => false,
            Some(_) => return Err(ConfigError("TIKK_API_AI_FALLBACKS는 0 또는 1입니다".into())),
        };
        let limits = AssistLimits {
            day_calls: count("TIKK_API_AI_DAY_CALLS", PUBLIC_DAY_CALLS)?,
            month_calls: count("TIKK_API_AI_MONTH_CALLS", PUBLIC_MONTH_CALLS)?,
            day_tokens: count("TIKK_API_AI_DAY_TOKENS", defaults.limits.day_tokens)?,
            month_tokens: count("TIKK_API_AI_MONTH_TOKENS", defaults.limits.month_tokens)?,
        };
        if limits.day_calls == 0 || limits.month_calls == 0 || limits.day_tokens == 0 || limits.month_tokens == 0 {
            return Err(ConfigError("TIKK_API_AI_*의 사용 한도는 1 이상입니다. 끄려면 TIKK_API_ANTHROPIC_API_KEY를 비웁니다".into()));
        }
        let settings = AssistSettings {
            key: Some(Secret::new(key.clone())),
            model,
            fallbacks,
            limits,
            min_interval_secs: i64::from(count("TIKK_API_AI_MIN_INTERVAL_SECS", u32::try_from(defaults.min_interval_secs).unwrap_or(5))?),
            attempt_timeout_secs: u64::from(count("TIKK_API_AI_ATTEMPT_TIMEOUT_SECS", u32::try_from(defaults.attempt_timeout_secs).unwrap_or(40))?),
            request_deadline_secs: u64::from(count("TIKK_API_AI_REQUEST_DEADLINE_SECS", u32::try_from(defaults.request_deadline_secs).unwrap_or(90))?),
            ..defaults
        };
        settings.validate().map_err(ConfigError)?;
        let max_concurrent = usize::try_from(count("TIKK_API_AI_MAX_CONCURRENT", u32::try_from(DEFAULT_MAX_CONCURRENT).unwrap_or(4))?).unwrap_or(usize::MAX);
        if max_concurrent == 0 || max_concurrent > MAX_CONCURRENT_CEILING {
            return Err(ConfigError(format!("TIKK_API_AI_MAX_CONCURRENT는 1 이상 {MAX_CONCURRENT_CEILING} 이하입니다")));
        }
        let warn_percent = i64::from(count("TIKK_API_AI_BUDGET_WARN_PERCENT", u32::try_from(DEFAULT_WARN_PERCENT).unwrap_or(80))?);
        if !(1..=100).contains(&warn_percent) {
            return Err(ConfigError("TIKK_API_AI_BUDGET_WARN_PERCENT는 1 이상 100 이하입니다".into()));
        }
        let breaker_failures = count("TIKK_API_AI_BREAKER_FAILURES", DEFAULT_FAILURES)?;
        let breaker_cooldown_secs = i64::from(count("TIKK_API_AI_BREAKER_COOLDOWN_SECS", u32::try_from(DEFAULT_COOLDOWN_SECS).unwrap_or(30))?);
        if breaker_failures == 0 || breaker_cooldown_secs == 0 {
            return Err(ConfigError("TIKK_API_AI_BREAKER_*는 1 이상입니다".into()));
        }
        let daily_budget_micros = get("TIKK_API_AI_DAILY_BUDGET_USD").map_or(Ok(DEFAULT_DAILY_BUDGET_MICROS), |value| dollars_to_micros("TIKK_API_AI_DAILY_BUDGET_USD", value))?;
        Ok(AssistConfig { settings, daily_budget_micros, warn_percent, max_concurrent, breaker_failures, breaker_cooldown_secs, min_account_age_secs: PUBLIC_MIN_ACCOUNT_AGE_SECS })
    }
}
