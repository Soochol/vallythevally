use serde::Deserialize;

use crate::documents::is_valid_palette_color;

pub fn is_valid_day_level_color(color: &str) -> bool {
    if is_valid_palette_color(color) {
        return true;
    }
    let bytes = color.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(u8::is_ascii_hexdigit)
}

#[allow(dead_code)]
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum WireDayLevelDash {
    Solid,
    Dashed,
    Dotted,
}

#[allow(dead_code)]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireDayLevelLine {
    on: bool,
    #[serde(deserialize_with = "deserialize_day_level_color")]
    color: String,
    #[serde(deserialize_with = "deserialize_day_level_width")]
    width: u8,
    dash: WireDayLevelDash,
}

#[allow(dead_code)]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireDayLevelLines {
    today_open: WireDayLevelLine,
    today_high: WireDayLevelLine,
    today_low: WireDayLevelLine,
    prev_open: WireDayLevelLine,
    prev_high: WireDayLevelLine,
    prev_low: WireDayLevelLine,
    prev_base: WireDayLevelLine,
}

#[allow(dead_code)]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireDayLevels {
    lines: WireDayLevelLines,
    show_axis_labels: bool,
    fit_to_scale: bool,
}

fn deserialize_day_level_color<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let color = String::deserialize(deserializer)?;
    if is_valid_day_level_color(&color) {
        Ok(color)
    } else {
        Err(serde::de::Error::custom(format!("색 값이 올바르지 않습니다: {color}")))
    }
}

fn deserialize_day_level_width<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u8, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    match value.as_u64() {
        Some(n) if (1..=5).contains(&n) => Ok(n as u8),
        _ => Err(serde::de::Error::custom("굵기는 1~5 정수여야 합니다")),
    }
}

fn validate_day_levels_value(value: &serde_json::Value) -> Result<(), String> {
    serde_json::from_value::<WireDayLevels>(value.clone())
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn validate_chart_day_levels(chart_settings: &serde_json::Value) -> Result<(), String> {
    let Some(root) = chart_settings.as_object() else {
        return Ok(());
    };
    if let Some(day_levels) = root.get("dayLevels") {
        validate_day_levels_value(day_levels)?;
    }
    if let Some(by_period) = root.get("byPeriod").and_then(serde_json::Value::as_object) {
        for (profile, slot) in by_period {
            if let Some(day_levels) = slot.as_object().and_then(|s| s.get("dayLevels")) {
                validate_day_levels_value(day_levels).map_err(|reason| format!("byPeriod.{profile}: {reason}"))?;
            }
        }
    }
    Ok(())
}
