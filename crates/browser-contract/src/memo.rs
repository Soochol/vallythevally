use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::documents::{WatchGroup, Watchlists};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum MemoEffect {
    Flat,
    Fade,
    Edge,
    Line,
    Chip,
    Sheen,
    Hatch,
    Quiet,
}

pub const MEMO_OPACITY_MIN: u8 = 10;
pub const MEMO_OPACITY_MAX: u8 = 100;

pub const MEMO_ICON_NAMES: &[&str] = &[
    "activity", "alarm-clock", "anchor", "arrow-down", "arrow-down-right", "arrow-left-right",
    "arrow-up", "arrow-up-right", "asterisk", "atom", "award", "baby",
    "badge-dollar-sign", "badge-percent", "ban", "banknote", "battery-charging", "battery-full",
    "beer", "bell", "bell-ring", "binoculars", "bird", "bitcoin",
    "bookmark", "bot", "box", "brain", "briefcase", "bug",
    "building", "building-2", "bus", "calendar", "calendar-check", "camera",
    "car", "car-front", "cat", "chart-area", "chart-bar", "chart-candlestick",
    "chart-column", "chart-line", "chart-pie", "chart-spline", "check", "chevron-down",
    "chevron-up", "chevrons-down", "chevrons-up", "circle", "circle-alert", "circle-check",
    "circle-dollar-sign", "circle-dot", "circle-pause", "circle-play", "circle-small", "clock",
    "cloud", "cloud-lightning", "cloud-rain", "cloud-sun", "club", "coffee",
    "cog", "coins", "compass", "cone", "construction", "container",
    "corner-down-right", "cpu", "crosshair", "crown", "cuboid", "cylinder",
    "diamond", "dice-5", "dna", "dog", "dollar-sign", "dot",
    "droplet", "earth", "ellipsis", "equal", "euro", "eye",
    "eye-off", "factory", "feather", "file-text", "film", "fish",
    "flag", "flame", "flame-kindling", "flask-conical", "flower", "fuel",
    "gamepad-2", "gauge", "gem", "globe", "graduation-cap", "grip-horizontal",
    "hammer", "hand-coins", "handshake", "hard-hat", "hash", "heart",
    "heart-pulse", "hexagon", "hotel", "hourglass", "house", "infinity",
    "info", "japanese-yen", "key", "landmark", "laptop", "layers",
    "leaf", "lightbulb", "list-checks", "lock", "lock-open", "map",
    "map-pin", "megaphone", "memory-stick", "message-square", "microchip", "microscope",
    "minus", "monitor", "moon", "mountain", "mountain-snow", "move-down",
    "move-up", "music", "navigation", "newspaper", "octagon", "omega",
    "orbit", "package", "paintbrush", "paperclip", "pencil", "pentagon",
    "percent", "pi", "pickaxe", "piggy-bank", "pill", "pin",
    "plane", "plug", "plus", "pound-sterling", "power", "puzzle",
    "quote", "rabbit", "radar", "radio", "receipt", "recycle",
    "refresh-cw", "repeat", "rocket", "satellite", "satellite-dish", "scale",
    "scan-search", "separator-horizontal", "server", "shapes", "shell", "shield",
    "ship", "shirt", "shopping-bag", "shopping-cart", "sigma", "siren",
    "slash", "smartphone", "snowflake", "spade", "sparkles", "split",
    "sprout", "square", "square-dot", "star", "star-half", "stethoscope",
    "store", "sun", "sunrise", "sunset", "syringe", "tag",
    "tags", "target", "tent", "test-tube", "thermometer", "thumbs-down",
    "thumbs-up", "timer", "train-front", "tree-pine", "trees", "trending-down",
    "trending-up", "triangle", "triangle-alert", "truck", "turtle", "tv",
    "umbrella", "user", "users", "utensils", "wallet", "warehouse",
    "waves", "wheat", "wifi", "wind", "wrench", "x",
    "zap",
];

pub fn is_valid_memo_icon(icon: &str) -> bool {
    MEMO_ICON_NAMES.binary_search(&icon).is_ok()
}

pub fn is_valid_hex_color(color: &str) -> bool {
    let bytes = color.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(u8::is_ascii_hexdigit)
}

pub fn is_valid_memo_color(color: &str) -> bool {
    is_valid_hex_color(color)
}

pub fn is_valid_memo_opacity(opacity: u8) -> bool {
    (MEMO_OPACITY_MIN..=MEMO_OPACITY_MAX).contains(&opacity)
}

pub fn migrate_legacy_memo_color(color: &str) -> Option<&'static str> {
    match color {
        "gray" => Some("#6F7378"),
        "yellow" => Some("#776100"),
        "orange" => Some("#A44700"),
        "green" => Some("#00723A"),
        "teal" => Some("#007061"),
        "purple" => Some("#6D4EBF"),
        "pink" => Some("#A63685"),
        _ => None,
    }
}

pub fn migrate_legacy_memo_icon(icon: &str) -> Option<&'static str> {
    match icon {
        "bolt" => Some("zap"),
        "chip" => Some("cpu"),
        "battery" => Some("battery-full"),
        "flask" => Some("flask-conical"),
        "coin" => Some("coins"),
        _ => None,
    }
}

pub fn migrate_legacy_watch_group(group: &mut WatchGroup) {
    if let Some(color) = group.color.as_deref().and_then(migrate_legacy_memo_color) {
        group.color = Some(color.to_owned());
    }
    if let Some(icon) = group.icon.as_deref().and_then(migrate_legacy_memo_icon) {
        group.icon = Some(icon.to_owned());
    }
}

pub fn migrate_legacy_watchlists(watchlists: &mut Watchlists) {
    for list in &mut watchlists.lists {
        for group in &mut list.groups {
            migrate_legacy_watch_group(group);
        }
    }
}
