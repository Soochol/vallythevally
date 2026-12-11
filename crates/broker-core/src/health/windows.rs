use std::time::Duration;

use super::Mono;

const KST_OFFSET_MS: i64 = 9 * 3_600_000;
const DAY_MS: i64 = 86_400_000;
const MINUTE_MS: i64 = 60_000;
const SUNDAY_BIT: u8 = 1 << 0;
const MONDAY_TO_SATURDAY_BITS: u8 = 0b0111_1110;
const EPOCH_WEEKDAY_OFFSET: i64 = 4;
const EDGE_MARGIN: Duration = Duration::from_secs(60);
const FAULT_GRACE_AFTER_WINDOW: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WallAnchor {
    mono: Mono,
    unix_ms: i64,
}

impl WallAnchor {
    pub const fn new(mono: Mono, unix_ms: i64) -> WallAnchor {
        WallAnchor { mono, unix_ms }
    }

    pub fn unix_ms_at(self, at: Mono) -> i64 {
        self.unix_ms.saturating_add(at.signed_millis_since(self.mono))
    }

    pub fn mono_at(self, unix_ms: i64) -> Mono {
        let delta = unix_ms.saturating_sub(self.unix_ms);
        let span = Duration::from_millis(delta.unsigned_abs());
        if delta >= 0 { self.mono + span } else { self.mono - span }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DailyWindow {
    pub weekdays: u8,
    pub start_minute: u16,
    pub end_minute: u16,
}

pub const KIWOOM_WINDOWS: &[DailyWindow] = &[
    DailyWindow { weekdays: MONDAY_TO_SATURDAY_BITS, start_minute: 7 * 60 + 50, end_minute: 7 * 60 + 55 },
    DailyWindow { weekdays: SUNDAY_BIT, start_minute: 5 * 60, end_minute: 5 * 60 + 15 },
];

#[derive(Debug, Clone, Copy)]
pub struct ScheduledWindows {
    windows: &'static [DailyWindow],
    margin: Duration,
    grace: Duration,
    anchor: WallAnchor,
}

impl ScheduledWindows {
    pub const fn new(windows: &'static [DailyWindow], anchor: WallAnchor) -> ScheduledWindows {
        ScheduledWindows { windows, margin: EDGE_MARGIN, grace: FAULT_GRACE_AFTER_WINDOW, anchor }
    }

    pub const fn kiwoom(anchor: WallAnchor) -> ScheduledWindows {
        ScheduledWindows::new(KIWOOM_WINDOWS, anchor)
    }

    pub const fn none(anchor: WallAnchor) -> ScheduledWindows {
        ScheduledWindows::new(&[], anchor)
    }

    pub const fn grace(&self) -> Duration {
        self.grace
    }

    pub fn reanchor(&mut self, anchor: WallAnchor) {
        self.anchor = anchor;
    }

    pub fn covering_end(&self, at: Mono) -> Option<Mono> {
        if self.windows.is_empty() {
            return None;
        }
        let kst_ms = self.anchor.unix_ms_at(at).saturating_add(KST_OFFSET_MS);
        let margin_ms = i64::try_from(self.margin.as_millis()).unwrap_or(i64::MAX);
        let today = kst_ms.div_euclid(DAY_MS);
        (today - 1..=today + 1).find_map(|day| {
            let weekday_bit = 1u8 << (day + EPOCH_WEEKDAY_OFFSET).rem_euclid(7);
            self.windows.iter().filter(|window| window.weekdays & weekday_bit != 0).find_map(|window| {
                let start = day * DAY_MS + i64::from(window.start_minute) * MINUTE_MS - margin_ms;
                let end = day * DAY_MS + i64::from(window.end_minute) * MINUTE_MS + margin_ms;
                (start..=end).contains(&kst_ms).then(|| self.anchor.mono_at(end - KST_OFFSET_MS))
            })
        })
    }
}
