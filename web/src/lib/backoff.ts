export interface BackoffSchedule {
  readonly steps: readonly number[];
  readonly jitter: number;
}

export function steppedDelay(schedule: BackoffSchedule, attempt: number, random: () => number): number {
  const base = schedule.steps[Math.min(Math.max(attempt, 0), schedule.steps.length - 1)]!;
  return base * (1 + schedule.jitter * (2 * random() - 1));
}

export const BACKOFF_STEPS_MS: readonly number[] = [15_000, 30_000, 60_000, 120_000];
export const BACKOFF_JITTER = 0.2;
export const RETRY_AT_CEILING_MS = 300_000;

const POLL_BACKOFF: BackoffSchedule = { steps: BACKOFF_STEPS_MS, jitter: BACKOFF_JITTER };

export function backoffDelayMs(failures: number, random: () => number): number {
  return Math.round(steppedDelay(POLL_BACKOFF, Math.max(failures, 1) - 1, random));
}

export function retryDelayMs(failures: number, retryAt: number | null, nowMs: number, random: () => number): number {
  if (retryAt !== null) {
    const untilMs = retryAt * 1000 - nowMs;
    if (untilMs > 0) return Math.round(Math.min(untilMs, RETRY_AT_CEILING_MS) * (1 + BACKOFF_JITTER * random()));
  }
  return backoffDelayMs(failures, random);
}

export const RECOVERY_WAITS_SECONDS: readonly number[] = [30, 60, 120, 300];
export const RECOVERY_JITTER = 0.2;
export const RECOVERY_SIGNAL_JITTER_SECONDS = 20;

const RECOVERY_PROBE: BackoffSchedule = { steps: RECOVERY_WAITS_SECONDS, jitter: RECOVERY_JITTER };

export function probeDelaySeconds(attempt: number, random: () => number): number {
  return steppedDelay(RECOVERY_PROBE, attempt, random);
}

export function signalDelaySeconds(random: () => number): number {
  return RECOVERY_SIGNAL_JITTER_SECONDS * random();
}
