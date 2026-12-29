pub const LATE_MS: i64 = 5_000;
pub const LATE_FOR_MS: i64 = 3_000;
pub const LATE_FRAMES: u32 = 20;
pub const RENEW_COOLDOWN_MS: i64 = 20_000;
pub const RENEW_COOLDOWN_DOUBLINGS: u32 = 3;
pub const RENEWALS_BEFORE_NEW_BASELINE: u32 = 3;
pub const HEALTHY_FOR_MS: i64 = 60_000;
pub const SILENCE_MS: i64 = 30_000;
const DAY_MS: i64 = 86_400_000;

#[derive(Clone, Copy)]
struct LateRun {
    since_ms: i64,
    frames: u32,
}

#[derive(Default)]
pub struct FeedHealth {
    quickest_ms: Option<i64>,
    late: Option<LateRun>,
    renewed_ms: Option<i64>,
    renewals: u32,
    live_since_ms: Option<i64>,
    last_frame_ms: Option<i64>,
}

impl FeedHealth {
    pub fn opened(&mut self, now_ms: i64) {
        self.late = None;
        self.live_since_ms = None;
        self.last_frame_ms = Some(now_ms);
    }

    pub fn live(&mut self, now_ms: i64) {
        self.live_since_ms = Some(now_ms);
    }

    pub fn closed(&mut self) {
        self.late = None;
        self.live_since_ms = None;
        self.last_frame_ms = None;
    }

    pub fn frame(&mut self, now_ms: i64) {
        self.last_frame_ms = Some(now_ms);
    }

    pub fn was_stable(&self, now_ms: i64) -> bool {
        self.live_since_ms.is_some_and(|since_ms| now_ms - since_ms >= HEALTHY_FOR_MS)
    }

    pub fn silent_at_ms(&self) -> Option<i64> {
        self.last_frame_ms.map(|at_ms| at_ms + SILENCE_MS)
    }

    pub fn needs_renewal(&mut self, now_ms: i64, stamped_ms: i64) -> bool {
        let behind_ms = (now_ms - stamped_ms + DAY_MS / 2).rem_euclid(DAY_MS) - DAY_MS / 2;
        let quickest_ms = self.quickest_ms.map_or(behind_ms, |known| known.min(behind_ms));
        self.quickest_ms = Some(quickest_ms);
        if behind_ms - quickest_ms < LATE_MS {
            self.late = None;
            if self.renewed_ms.is_none_or(|at_ms| now_ms - at_ms >= HEALTHY_FOR_MS) {
                self.renewals = 0;
            }
            return false;
        }
        let run = self.late.get_or_insert(LateRun { since_ms: now_ms, frames: 0 });
        run.frames += 1;
        let lasted = run.frames >= LATE_FRAMES && now_ms - run.since_ms >= LATE_FOR_MS;
        let cooldown_ms = RENEW_COOLDOWN_MS << self.renewals.saturating_sub(1).min(RENEW_COOLDOWN_DOUBLINGS);
        if !lasted || self.renewed_ms.is_some_and(|at_ms| now_ms - at_ms < cooldown_ms) {
            return false;
        }
        self.late = None;
        self.renewed_ms = Some(now_ms);
        self.renewals += 1;
        if self.renewals.is_multiple_of(RENEWALS_BEFORE_NEW_BASELINE) {
            self.quickest_ms = None;
        }
        true
    }
}
