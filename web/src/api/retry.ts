import type { ApiErrorReason } from "./generated/ApiErrorReason";
import { ApiRequestError } from "./http";
import { serverNow, useServerClock } from "./serverClock";

const MAX_AUTO_WAIT_MS = 60_000;
const MAX_AUTO_RETRIES = 2;
const NETWORK_BACKOFF_MS = 1_000;
export const RETRY_JITTER_MS = 1_000;
const MISSING_RECOVERY_DELAYS_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000];

const TERMINAL_RECOVERY_CODES = new Set<ApiRequestError["code"]>([
  "bad_request",
  "forbidden",
  "kiwoom_auth_failed",
  "method_not_allowed",
  "not_found",
  "payload_too_large",
  "signed_out",
  "unknown_symbol",
]);

const TERMINAL_RECOVERY_REASONS = new Set<ApiErrorReason>([
  "auth_blocked",
  "business_rejected",
  "invalid_request",
  "not_configured",
  "symbol_mismatch",
  "token_file",
  "token_invalid",
  "unsupported",
  "unsupported_by_source",
]);

export interface QuoteRetryPlan {
  readonly delayMs: number;
  readonly emptyOnly: boolean;
}

const currentNowMs = () => serverNow(useServerClock.getState().serverTimeOrigin);

function autoWaitMs(error: unknown, attempt: number, now: number): number | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.code === "network") return NETWORK_BACKOFF_MS * 2 ** attempt;
  if (error.manualActionRequired || error.retryAt === null) return null;
  const wait = Math.max(0, Math.ceil(error.retryAt * 1000 - now));
  return wait <= MAX_AUTO_WAIT_MS ? wait : null;
}

export function shouldRetry(failureCount: number, error: unknown, now = currentNowMs()): boolean {
  return failureCount < MAX_AUTO_RETRIES && autoWaitMs(error, failureCount, now) !== null;
}

export function retryDelay(failureCount: number, error: unknown, now = currentNowMs(), random: () => number = Math.random): number {
  const wait = autoWaitMs(error, failureCount, now);
  if (wait === null) return 0;
  const scheduledByServer = error instanceof ApiRequestError && error.code !== "network";
  return scheduledByServer ? wait + Math.floor(random() * RETRY_JITTER_MS) : wait;
}

export const NETWORK_READ_RETRY = {
  retry: (failureCount: number, error: Error): boolean => error instanceof ApiRequestError && error.code === "network" && shouldRetry(failureCount, error),
  retryDelay: (failureCount: number, error: Error): number => retryDelay(failureCount, error),
};

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    let onAbort: (() => void) | undefined;
    const timer = setTimeout(() => {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    if (signal) {
      onAbort = () => {
        clearTimeout(timer);
        reject(abortReason(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export async function withReadRetry<T>(run: (signal?: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw abortReason(signal);
    try {
      return await run(signal);
    } catch (error) {
      if (signal?.aborted || !shouldRetry(attempt, error)) throw error;
      await waitForRetry(retryDelay(attempt, error), signal);
    }
  }
}

export function isTerminalError(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  return error.manualActionRequired || TERMINAL_RECOVERY_CODES.has(error.code) || (error.reason !== null && TERMINAL_RECOVERY_REASONS.has(error.reason));
}

function isRecoverableQuoteError(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError && !isTerminalError(error);
}

export function nextQuoteRetryPlan(
  attempts: number,
  error: unknown,
  now = currentNowMs(),
  inRecovery = false,
  random: () => number = Math.random,
): QuoteRetryPlan | null {
  if (!inRecovery && error !== null && shouldRetry(attempts, error, now)) {
    return { delayMs: retryDelay(attempts, error, now, random), emptyOnly: false };
  }
  if (error !== null && !isRecoverableQuoteError(error)) return null;
  const step = MISSING_RECOVERY_DELAYS_MS[Math.min(attempts, MISSING_RECOVERY_DELAYS_MS.length - 1)]!;
  if (error instanceof ApiRequestError && error.retryAt !== null) {
    const untilMs = Math.max(0, Math.ceil(error.retryAt * 1000 - now));
    if (untilMs > step) {
      return { delayMs: untilMs + Math.floor(random() * RETRY_JITTER_MS), emptyOnly: true };
    }
  }
  return { delayMs: step, emptyOnly: true };
}
