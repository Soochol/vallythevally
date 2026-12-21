use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct MoveReasonConfig {
    pub min_news_change_pct: f64,
    pub min_theme_change_pct: f64,
    pub report_min_change_pct: f64,
    pub report_min_traded_million_won: u64,
    pub min_theme_peers: usize,
    pub min_theme_same_dir_pct: f64,
    pub min_theme_avg_pct: f64,
    pub max_news_calls_per_minute: u32,
    pub max_peers_in_record: usize,
    pub stock_news_cooldown_secs: i64,
    pub recommended_themes_path: Option<PathBuf>,
}

impl Default for MoveReasonConfig {
    fn default() -> Self {
        Self {
            min_news_change_pct: 1.0,
            min_theme_change_pct: 3.0,
            report_min_change_pct: 3.0,
            report_min_traded_million_won: 1_000,
            min_theme_peers: 3,
            min_theme_same_dir_pct: 70.0,
            min_theme_avg_pct: 1.0,
            max_news_calls_per_minute: 10,
            max_peers_in_record: 5,
            stock_news_cooldown_secs: 300,
            recommended_themes_path: None,
        }
    }
}

impl MoveReasonConfig {
    pub fn validate(&self) -> Result<(), String> {
        if !self.min_news_change_pct.is_finite() || self.min_news_change_pct <= 0.0 {
            return Err(format!("min_news_change_pct는 0보다 큰 유한한 수여야 합니다({})", self.min_news_change_pct));
        }
        if !self.min_theme_change_pct.is_finite() || self.min_theme_change_pct <= 0.0 {
            return Err(format!("min_theme_change_pct는 0보다 큰 유한한 수여야 합니다({})", self.min_theme_change_pct));
        }
        if !self.report_min_change_pct.is_finite() || self.report_min_change_pct <= 0.0 {
            return Err(format!("report_min_change_pct는 0보다 큰 유한한 수여야 합니다({})", self.report_min_change_pct));
        }
        if self.min_theme_peers == 0 {
            return Err("min_theme_peers는 1 이상이어야 합니다".to_owned());
        }
        if !self.min_theme_same_dir_pct.is_finite() || self.min_theme_same_dir_pct <= 0.0 || self.min_theme_same_dir_pct > 100.0 {
            return Err(format!("min_theme_same_dir_pct는 0보다 크고 100 이하여야 합니다({})", self.min_theme_same_dir_pct));
        }
        if !self.min_theme_avg_pct.is_finite() || self.min_theme_avg_pct < 0.0 {
            return Err(format!("min_theme_avg_pct는 0 이상의 유한한 수여야 합니다({})", self.min_theme_avg_pct));
        }
        if self.max_news_calls_per_minute == 0 {
            return Err("max_news_calls_per_minute는 1 이상이어야 합니다".to_owned());
        }
        if self.max_peers_in_record == 0 {
            return Err("max_peers_in_record는 1 이상이어야 합니다".to_owned());
        }
        if self.stock_news_cooldown_secs < 0 {
            return Err(format!("stock_news_cooldown_secs는 0 이상이어야 합니다({})", self.stock_news_cooldown_secs));
        }
        Ok(())
    }

    pub fn from_options(options: &Value) -> Result<Self, String> {
        let config = match options.is_null() {
            true => Self::default(),
            false => serde_json::from_value::<Self>(options.clone()).map_err(|error| error.to_string())?,
        };
        config.validate()?;
        Ok(config)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn default_config_is_valid_and_parses_null_and_partial_options() {
        let default = MoveReasonConfig::from_options(&Value::Null).unwrap();
        assert_eq!(default, MoveReasonConfig::default());
        assert_eq!(default.max_news_calls_per_minute, 10);
        assert_eq!(default.report_min_traded_million_won, 1_000);

        let partial = MoveReasonConfig::from_options(&json!({"max_news_calls_per_minute": 6, "min_theme_peers": 4})).unwrap();
        assert_eq!(partial.max_news_calls_per_minute, 6);
        assert_eq!(partial.min_theme_peers, 4);
        assert_eq!(partial.min_theme_same_dir_pct, 70.0);
    }

    #[test]
    fn unknown_fields_and_out_of_range_values_are_rejected() {
        assert!(MoveReasonConfig::from_options(&json!({"unknown_key": 1})).is_err());
        assert!(MoveReasonConfig::from_options(&json!({"min_news_change_pct": 0.0})).is_err());
        assert!(MoveReasonConfig::from_options(&json!({"min_theme_peers": 0})).is_err());
        assert!(MoveReasonConfig::from_options(&json!({"min_theme_same_dir_pct": 101.0})).is_err());
        assert!(MoveReasonConfig::from_options(&json!({"max_news_calls_per_minute": 0})).is_err());
        assert!(MoveReasonConfig::from_options(&json!({"stock_news_cooldown_secs": -1})).is_err());
    }
}
