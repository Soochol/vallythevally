import { ApiRequestError } from "../api/http";

export const BACKOFF_STEPS_MS: readonly number[] = [15_000, 30_000, 60_000, 120_000];
export const BACKOFF_JITTER = 0.2;
export const RETRY_AT_CEILING_MS = 300_000;

export function backoffDelayMs(failures: number, random: () => number): number {
  const base = BACKOFF_STEPS_MS[Math.min(Math.max(failures, 1), BACKOFF_STEPS_MS.length) - 1]!;
  return Math.round(base * (1 + BACKOFF_JITTER * (2 * random() - 1)));
}

export function retryDelayMs(failures: number, error: unknown, nowMs: number, random: () => number): number {
  if (error instanceof ApiRequestError && error.retryAt !== null) {
    const untilMs = error.retryAt * 1000 - nowMs;
    if (untilMs > 0) return Math.round(Math.min(untilMs, RETRY_AT_CEILING_MS) * (1 + BACKOFF_JITTER * random()));
  }
  return backoffDelayMs(failures, random);
}
