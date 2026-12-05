use server::market_source::health::REST_POLICY;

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
    let waits = REST_POLICY.probe_waits;
    let wait = waits[failures.saturating_sub(1).min(waits.len() - 1)];
    i64::try_from(wait.as_millis()).unwrap_or(i64::MAX)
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

    fn is_current(&self, probe: Option<Probe>) -> bool {
        self.probing && probe.is_some_and(|probe| probe.0 == self.probes)
    }

    fn ignores(&self, now_ms: i64, probe: Option<Probe>) -> bool {
        (self.closed_until(now_ms).is_some() || self.probing) && !self.is_current(probe)
    }

    pub(crate) fn down(&mut self, now_ms: i64, probe: Option<Probe>) -> i64 {
        if self.ignores(now_ms, probe) {
            return self.closed_until_ms.max(now_ms);
        }
        self.probing = false;
        self.failures = self.failures.saturating_add(1);
        self.closed_until_ms = now_ms + wait_after(self.failures);
        self.closed_until_ms
    }

    pub(crate) fn up(&mut self, now_ms: i64, probe: Option<Probe>) {
        if self.ignores(now_ms, probe) {
            return;
        }
        *self = UpstreamGate::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_waits_are_the_source_health_probe_waits() {
        let waits: Vec<i64> = (1..=REST_POLICY.probe_waits.len() + 2).map(wait_after).collect();
        let policy: Vec<i64> = REST_POLICY.probe_waits.iter().map(|wait| i64::try_from(wait.as_millis()).unwrap()).collect();
        assert_eq!(waits[..policy.len()], policy[..]);
        assert_eq!(waits[policy.len()..], [policy[policy.len() - 1]; 2]);
    }

    #[test]
    fn waits_grow_to_the_cap_and_a_success_resets_them() {
        let mut gate = UpstreamGate::default();
        let mut now = 1_000;
        let mut waits = Vec::new();
        for _ in 0..6 {
            let probe = gate.permit(now).unwrap();
            waits.push(gate.down(now, probe) - now);
            now = gate.closed_until(now).unwrap();
        }
        assert_eq!(waits, [30_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
        let probe = gate.permit(now).unwrap();
        gate.up(now, probe);
        assert_eq!(gate.closed_until(now), None);
        assert_eq!(gate.down(now, None) - now, 30_000);
    }

    #[test]
    fn a_closed_gate_lets_one_probe_through_per_window() {
        let mut gate = UpstreamGate::default();
        gate.down(0, None);
        assert_eq!(gate.permit(10_000), Err(30_000));
        assert!(gate.permit(30_000).is_ok());
        assert_eq!(gate.permit(31_000), Err(60_000));
    }

    #[test]
    fn an_abandoned_probe_lets_the_next_call_probe_at_once() {
        let mut gate = UpstreamGate::default();
        gate.down(0, None);
        let probe = gate.permit(30_000).unwrap().unwrap();
        assert_eq!(gate.permit(30_500), Err(60_000));
        gate.abandon(probe);
        let next = gate.permit(30_600).unwrap().unwrap();
        assert_ne!(next, probe);
        assert_eq!(gate.down(30_700, Some(next)) - 30_700, 60_000);
    }

    #[test]
    fn an_old_probe_cannot_abandon_a_newer_probe_or_a_settled_one() {
        let mut gate = UpstreamGate::default();
        gate.down(0, None);
        let old = gate.permit(30_000).unwrap().unwrap();
        gate.abandon(old);
        let newer = gate.permit(30_100).unwrap().unwrap();
        gate.abandon(old);
        assert_eq!(gate.permit(30_200), Err(60_100));
        gate.up(30_250, Some(newer));
        gate.abandon(newer);
        assert_eq!(gate.permit(30_300), Ok(None));
    }

    #[test]
    fn a_late_success_cannot_reopen_a_closed_gate_but_a_probe_success_can() {
        let mut gate = UpstreamGate::default();
        let closed_until = gate.down(0, None);
        gate.up(1_000, None);
        assert_eq!(gate.closed_until(1_000), Some(closed_until));
        let probe = gate.permit(closed_until).unwrap();
        assert!(probe.is_some());
        gate.up(closed_until + 10, probe);
        assert_eq!(gate.permit(closed_until + 20), Ok(None));
    }

    #[test]
    fn late_failures_from_before_the_gate_closed_do_not_escalate() {
        let mut gate = UpstreamGate::default();
        let first = gate.down(0, None);
        assert_eq!(gate.down(1_000, None), first);
        assert_eq!(gate.down(2_000, None), first);
        let probe = gate.permit(first).unwrap();
        assert_eq!(gate.down(first + 100, probe) - (first + 100), 60_000);
    }

    #[test]
    fn a_late_answer_from_before_the_gate_closed_cannot_settle_a_probe_in_flight() {
        let mut gate = UpstreamGate::default();
        let first = gate.down(1_000, None);
        let probe = gate.permit(first).unwrap();
        assert!(probe.is_some());
        let window = gate.closed_until(first).unwrap();
        assert_eq!(gate.down(first + 5_000, None), window);
        gate.up(first + 6_000, None);
        assert_eq!(gate.permit(first + 7_000), Err(window), "늦은 응답은 확인 요청 자리도 열지 않는다");
        gate.up(first + 20_000, probe);
        assert_eq!(gate.permit(first + 20_001), Ok(None), "확인 요청의 성공만 관문을 연다");
    }
}
