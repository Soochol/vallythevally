import { ApiRequestError } from "./http";

const MAX_AUTO_WAIT_MS = 60_000;
const MAX_AUTO_RETRIES = 2;
const NETWORK_BACKOFF_MS = 1_000;
export const RETRY_JITTER_MS = 1_000;

function autoWaitMs(error: unknown, attempt: number, now: number): number | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.code === "network") return NETWORK_BACKOFF_MS * 2 ** attempt;
  if (error.manualActionRequired || error.retryAt === null) return null;
  const wait = Math.max(0, error.retryAt * 1000 - now);
  return wait <= MAX_AUTO_WAIT_MS ? wait : null;
}

export function shouldRetry(failureCount: number, error: unknown, now = Date.now()): boolean {
  return failureCount < MAX_AUTO_RETRIES && autoWaitMs(error, failureCount, now) !== null;
}

export function retryDelay(failureCount: number, error: unknown, now = Date.now(), random: () => number = Math.random): number {
  const wait = autoWaitMs(error, failureCount, now);
  if (wait === null) return 0;
  const scheduledByServer = error instanceof ApiRequestError && error.code !== "network";
  return scheduledByServer ? wait + Math.floor(random() * RETRY_JITTER_MS) : wait;
}
