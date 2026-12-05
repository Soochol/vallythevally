pub const OUTAGE_WAITS_MS: [i64; 4] = [30_000, 60_000, 120_000, 300_000];
pub const ISSUE_RETRY_MS: i64 = 600_000;

#[derive(Debug, Default)]
pub(crate) struct UpstreamGate {
    failures: usize,
    closed_until_ms: i64,
    probing: bool,
    probes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Probe(u64);

fn wait_after(failures: usize) -> i64 {
    OUTAGE_WAITS_MS[failures.saturating_sub(1).min(OUTAGE_WAITS_MS.len() - 1)]
}

impl UpstreamGate {
    pub(crate) fn closed_until(&self, now_ms: i64) -> Option<i64> {
        (now_ms < self.closed_until_ms).then_some(self.closed_until_ms)
    }

    pub(crate) fn permit(&mut self, now_ms: i64) -> Result<Option<Probe>, i64> {
        if let Some(until) = self.closed_until(now_ms) {
            return Err(until);
        }
        if self.failures == 0 {
            return Ok(None);
        }
        self.probing = true;
        self.probes += 1;
        self.closed_until_ms = now_ms + wait_after(self.failures);
        Ok(Some(Probe(self.probes)))
    }

    pub(crate) fn abandon(&mut self, probe: Probe) {
        if self.probing && self.probes == probe.0 {
            self.probing = false;
            self.closed_until_ms = 0;
        }
    }

    pub(crate) fn down(&mut self, now_ms: i64) -> i64 {
        if self.closed_until(now_ms).is_some() && !self.probing {
            return self.closed_until_ms;
        }
        self.probing = false;
        self.failures = self.failures.saturating_add(1);
        self.closed_until_ms = now_ms + wait_after(self.failures);
        self.closed_until_ms
    }

    pub(crate) fn up(&mut self, now_ms: i64) {
        if self.closed_until(now_ms).is_some() && !self.probing {
            return;
        }
        *self = UpstreamGate::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_grow_to_the_cap_and_a_success_resets_them() {
        let mut gate = UpstreamGate::default();
        let mut now = 1_000;
        let mut waits = Vec::new();
        for _ in 0..6 {
            assert!(gate.permit(now).is_ok());
            waits.push(gate.down(now) - now);
            now = gate.closed_until(now).unwrap();
        }
        assert_eq!(waits, [30_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
        assert!(gate.permit(now).is_ok());
        gate.up(now);
        assert_eq!(gate.closed_until(now), None);
        assert_eq!(gate.down(now) - now, 30_000);
    }

    #[test]
    fn a_closed_gate_lets_one_probe_through_per_window() {
        let mut gate = UpstreamGate::default();
        gate.down(0);
        assert_eq!(gate.permit(10_000), Err(30_000));
        assert!(gate.permit(30_000).is_ok());
        assert_eq!(gate.permit(31_000), Err(60_000));
    }

    #[test]
    fn an_abandoned_probe_lets_the_next_call_probe_at_once() {
        let mut gate = UpstreamGate::default();
        gate.down(0);
        let probe = gate.permit(30_000).unwrap().unwrap();
        assert_eq!(gate.permit(30_500), Err(60_000));
        gate.abandon(probe);
        let next = gate.permit(30_600).unwrap().unwrap();
        assert_ne!(next, probe);
        assert_eq!(gate.down(30_700) - 30_700, 60_000);
    }

    #[test]
    fn an_old_probe_cannot_abandon_a_newer_probe_or_a_settled_one() {
        let mut gate = UpstreamGate::default();
        gate.down(0);
        let old = gate.permit(30_000).unwrap().unwrap();
        gate.abandon(old);
        let newer = gate.permit(30_100).unwrap().unwrap();
        gate.abandon(old);
        assert_eq!(gate.permit(30_200), Err(60_100));
        gate.up(30_250);
        gate.abandon(newer);
        assert_eq!(gate.permit(30_300), Ok(None));
    }

    #[test]
    fn a_late_success_cannot_reopen_a_closed_gate_but_a_probe_success_can() {
        let mut gate = UpstreamGate::default();
        let closed_until = gate.down(0);
        gate.up(1_000);
        assert_eq!(gate.closed_until(1_000), Some(closed_until));
        assert!(gate.permit(closed_until).unwrap().is_some());
        gate.up(closed_until + 10);
        assert_eq!(gate.permit(closed_until + 20), Ok(None));
    }

    #[test]
    fn late_failures_from_before_the_gate_closed_do_not_escalate() {
        let mut gate = UpstreamGate::default();
        let first = gate.down(0);
        assert_eq!(gate.down(1_000), first);
        assert_eq!(gate.down(2_000), first);
        assert!(gate.permit(first).is_ok());
        assert_eq!(gate.down(first + 100) - (first + 100), 60_000);
    }
}
