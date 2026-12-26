import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveCadence } from "../../api/generated/LiveCadence";
import type { LiveToken } from "../../api/generated/LiveToken";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import { ApiRequestError } from "../../api/http";
import { pollScreenLive } from "../../api/screener";
import { codeStamp, screenHold } from "../../lib/customCondition";
import { hasPendingRefetch, isUpdating, runBlock } from "../../lib/screener";
import { useCustomIndicators } from "../../stores/customIndicators";
import { screenKey, useScreenerStore } from "../../stores/screener";
import { serverNow, useServerClock } from "../../api/serverClock";
import { useDocumentVisible } from "../workspace/windowVisibility";

const KST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;
const MARKET_OPEN_HOUR_KST = 8;
const MAX_BACKOFF_SECS = 60;
const MIN_WAIT_MS = 250;
const MIN_POLL_INTERVAL_MS = 2_000;
const MAX_TIMER_CHUNK_MS = 60_000;
const JITTER_RANGE_MS = 400;

export type LiveStopReason =
  | "refetch_required"
  | "auth_blocked"
  | "bad_request"
  | "unsupported"
  | "not_prepared";

export type LiveStatusWaitReason =
  | "data_changed"
  | "updating"
  | "refetch_in_progress"
  | "refetch_started";

export type LivePhase =
  | { kind: "idle" }
  | { kind: "polling"; token: LiveToken | null; cadence: LiveCadence | null; lastCheckedAt: number | null; nextCheckAt: number | null; failures: number }
  | { kind: "waiting"; token: LiveToken; cadence: LiveCadence; lastCheckedAt: number; nextCheckAt: number }
  | { kind: "paused_hidden"; token: LiveToken | null; cadence: LiveCadence | null; lastCheckedAt: number | null; nextCheckAt: number | null }
  | { kind: "paused_dirty"; token: LiveToken | null; cadence: LiveCadence | null; lastCheckedAt: number | null; fromClosed: boolean }
  | { kind: "paused_status"; token: LiveToken | null; cadence: LiveCadence | null; lastCheckedAt: number | null; reason: LiveStatusWaitReason }
  | { kind: "closed"; token: LiveToken; lastCheckedAt: number; resumeAt: number }
  | { kind: "backoff"; token: LiveToken | null; cadence: LiveCadence | null; lastCheckedAt: number | null; retryAt: number; failures: number; message: string; fromServerRetryAt: boolean }
  | { kind: "stopped"; reason: LiveStopReason; message: string };

export type LiveErrorAction =
  | { action: "stop"; reason: LiveStopReason; message: string }
  | { action: "pause_status"; reason: LiveStatusWaitReason }
  | { action: "backoff"; retryAt: number; failures: number; message: string; fromServerRetryAt: boolean };

export function kstDateOf(ms: number): string {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function nextMarketOpenKstMs(nowMs: number): number {
  const kst = new Date(nowMs + KST_OFFSET_MS);
  const year = kst.getUTCFullYear();
  const month = kst.getUTCMonth();
  const day = kst.getUTCDate();
  const todayOpenMs = Date.UTC(year, month, day, MARKET_OPEN_HOUR_KST, 0, 0) - KST_OFFSET_MS;
  const weekday = kst.getUTCDay();
  if (weekday >= 1 && weekday <= 5 && nowMs < todayOpenMs) {
    return todayOpenMs;
  }
  let candidate = todayOpenMs + DAY_MS;
  while (true) {
    const wd = new Date(candidate + KST_OFFSET_MS).getUTCDay();
    if (wd >= 1 && wd <= 5) return candidate;
    candidate += DAY_MS;
  }
}

export function backoffDelaySec(failures: number): number {
  const attempt = Math.max(1, failures);
  return Math.min(MAX_BACKOFF_SECS, 2 ** attempt);
}

export function classifyLiveError(error: ApiRequestError, nowMs: number, failures: number): LiveErrorAction {
  if (error.reason === "refetch_required") {
    return { action: "stop", reason: "refetch_required", message: error.message };
  }
  if (error.manualActionRequired || error.code === "kiwoom_auth_failed" || error.reason === "auth_blocked" || error.code === "signed_out" || error.code === "forbidden") {
    return { action: "stop", reason: "auth_blocked", message: error.message };
  }
  if (error.code === "bad_request" || error.reason === "invalid_request") {
    return { action: "stop", reason: "bad_request", message: error.message };
  }
  if (error.reason === "unsupported_by_source" || error.reason === "unsupported" || error.reason === "minute_unavailable") {
    return { action: "stop", reason: "unsupported", message: error.message };
  }
  if (error.code === "not_prepared" || error.reason === "missing_day") {
    return { action: "stop", reason: "not_prepared", message: error.message };
  }
  if (error.reason === "data_changed" || error.reason === "updating" || error.reason === "refetch_in_progress" || error.reason === "refetch_started") {
    return { action: "pause_status", reason: error.reason };
  }
  if (error.retryAt !== null) {
    return {
      action: "backoff",
      retryAt: Math.max(nowMs + 1_000, error.retryAt * 1_000),
      failures,
      message: error.message,
      fromServerRetryAt: true,
    };
  }
  const nextFailures = failures + 1;
  return {
    action: "backoff",
    retryAt: nowMs + backoffDelaySec(nextFailures) * 1_000,
    failures: nextFailures,
    message: error.message,
    fromServerRetryAt: false,
  };
}

export function isLiveActive(phase: LivePhase): boolean {
  return phase.kind !== "idle" && phase.kind !== "stopped";
}

export interface UseScreenerLiveOptions {
  screen: Screen | null;
  dirty: boolean;
  status: ScreenerStatus | undefined;
  onStatusRefresh?(): Promise<void> | void;
  windowVisible?: boolean;
  jitterMs?: () => number;
}

export interface ScreenerLiveHandle {
  phase: LivePhase;
  active: boolean;
  follows(screen: Screen): boolean;
  start(screen: Screen): void;
  stop(): void;
}

const defaultJitterMs = () => Math.floor(Math.random() * JITTER_RANGE_MS);

const asApiError = (error: unknown) =>
  error instanceof ApiRequestError ? error : new ApiRequestError("network", error instanceof Error ? error.message : String(error));

const currentNowMs = () => serverNow(useServerClock.getState().serverTimeOrigin);

function statusReady(status: ScreenerStatus | undefined): boolean {
  return status !== undefined && !isUpdating(status) && !hasPendingRefetch(status) && runBlock(status) === null;
}

export function useScreenerLive({ screen, dirty, status, onStatusRefresh, windowVisible = true, jitterMs = defaultJitterMs }: UseScreenerLiveOptions): ScreenerLiveHandle {
  const documentVisible = useDocumentVisible();
  const shown = documentVisible && windowVisible;
  const [phase, setPhase] = useState<LivePhase>({ kind: "idle" });
  const [statusTick, setStatusTick] = useState(0);
  const phaseRef = useRef<LivePhase>(phase);
  const targetRef = useRef<{ screen: Screen; key: string; stamp: string } | null>(null);
  const tokenRef = useRef<LiveToken | null>(null);
  const cadenceRef = useRef<LiveCadence | null>(null);
  const lastCheckedRef = useRef<number | null>(null);
  const failuresRef = useRef(0);
  const statusRefreshSettledRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const screenRef = useRef(screen);
  const dirtyRef = useRef(dirty);
  const shownRef = useRef(shown);
  const onStatusRefreshRef = useRef(onStatusRefresh);
  const jitterRef = useRef(jitterMs);

  screenRef.current = screen;
  dirtyRef.current = dirty;
  shownRef.current = shown;
  onStatusRefreshRef.current = onStatusRefresh;
  jitterRef.current = jitterMs;

  const commitPhase = useCallback((next: LivePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearScheduled = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (abortRef.current !== null) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    seqRef.current += 1;
    clearScheduled();
    targetRef.current = null;
    tokenRef.current = null;
    cadenceRef.current = null;
    lastCheckedRef.current = null;
    failuresRef.current = 0;
    commitPhase({ kind: "idle" });
  }, [clearScheduled, commitPhase]);

  const scheduleAt = useCallback((dueMs: number, run: () => void) => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const tick = () => {
      const remaining = dueMs - currentNowMs();
      if (remaining <= 0) {
        timerRef.current = null;
        run();
        return;
      }
      timerRef.current = setTimeout(tick, Math.min(remaining, MAX_TIMER_CHUNK_MS));
    };
    const initial = dueMs - currentNowMs();
    timerRef.current = setTimeout(tick, Math.max(MIN_WAIT_MS, Math.min(initial, MAX_TIMER_CHUNK_MS)));
  }, []);

  const executePoll = useCallback((overrideScreen?: Screen) => {
    const activeTarget = overrideScreen
      ? { screen: structuredClone(overrideScreen), key: screenKey(overrideScreen), stamp: codeStamp(overrideScreen, useCustomIndicators.getState()) }
      : targetRef.current;
    if (!activeTarget) return;
    if (screenHold(activeTarget.screen, useCustomIndicators.getState())) {
      stop();
      return;
    }
    targetRef.current = activeTarget;

    if (!shownRef.current) {
      clearScheduled();
      commitPhase({
        kind: "paused_hidden",
        token: tokenRef.current,
        cadence: cadenceRef.current,
        lastCheckedAt: lastCheckedRef.current,
        nextCheckAt: null,
      });
      return;
    }

    const nowMs = currentNowMs();
    if (lastCheckedRef.current !== null && kstDateOf(lastCheckedRef.current) !== kstDateOf(nowMs)) {
      tokenRef.current = null;
    }

    clearScheduled();
    const mySeq = ++seqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;

    useScreenerStore.getState().beginLivePoll(activeTarget.screen);
    commitPhase({
      kind: "polling",
      token: tokenRef.current,
      cadence: cadenceRef.current,
      lastCheckedAt: lastCheckedRef.current,
      nextCheckAt: null,
      failures: failuresRef.current,
    });

    void pollScreenLive(activeTarget.screen, tokenRef.current, controller.signal)
      .then((reply) => {
        if (seqRef.current !== mySeq) return;
        abortRef.current = null;
        const doneMs = currentNowMs();
        tokenRef.current = reply.token;
        cadenceRef.current = reply.cadence;
        lastCheckedRef.current = doneMs;
        failuresRef.current = 0;

        const store = useScreenerStore.getState();
        if (reply.result !== null) {
          store.recordLiveResult(activeTarget.screen, reply.result);
        } else {
          store.clearLiveFailure(activeTarget.screen);
        }

        if (reply.nextCheckAt === null || reply.cadence === "closed") {
          const resumeAt = nextMarketOpenKstMs(doneMs);
          commitPhase({ kind: "closed", token: reply.token, lastCheckedAt: doneMs, resumeAt });
          scheduleAt(resumeAt, () => {
            if (seqRef.current !== mySeq) return;
            tokenRef.current = null;
            executePoll();
          });
          return;
        }

        const nextMs = Math.max(doneMs + MIN_POLL_INTERVAL_MS, reply.nextCheckAt * 1_000);
        commitPhase({ kind: "waiting", token: reply.token, cadence: reply.cadence, lastCheckedAt: doneMs, nextCheckAt: nextMs });
        scheduleAt(nextMs + jitterRef.current(), () => {
          if (seqRef.current !== mySeq) return;
          executePoll();
        });
      })
      .catch((rawError: unknown) => {
        if (seqRef.current !== mySeq || controller.signal.aborted) return;
        abortRef.current = null;
        const error = asApiError(rawError);
        const failMs = currentNowMs();
        const decision = classifyLiveError(error, failMs, failuresRef.current);
        useScreenerStore.getState().recordLiveError(activeTarget.screen, error);

        if (decision.action === "stop") {
          targetRef.current = null;
          tokenRef.current = null;
          cadenceRef.current = null;
          failuresRef.current = 0;
          commitPhase({ kind: "stopped", reason: decision.reason, message: decision.message });
          onStatusRefreshRef.current?.();
          return;
        }

        if (decision.action === "pause_status") {
          tokenRef.current = null;
          statusRefreshSettledRef.current = false;
          commitPhase({
            kind: "paused_status",
            token: null,
            cadence: cadenceRef.current,
            lastCheckedAt: lastCheckedRef.current,
            reason: decision.reason,
          });
          void Promise.resolve(onStatusRefreshRef.current?.()).finally(() => {
            if (seqRef.current !== mySeq) return;
            statusRefreshSettledRef.current = true;
            setStatusTick((n) => n + 1);
          });
          return;
        }

        failuresRef.current = decision.failures;
        commitPhase({
          kind: "backoff",
          token: tokenRef.current,
          cadence: cadenceRef.current,
          lastCheckedAt: lastCheckedRef.current,
          retryAt: decision.retryAt,
          failures: decision.failures,
          message: decision.message,
          fromServerRetryAt: decision.fromServerRetryAt,
        });
        scheduleAt(decision.retryAt, () => {
          if (seqRef.current !== mySeq) return;
          executePoll();
        });
      });
  }, [clearScheduled, commitPhase, scheduleAt, stop]);

  const start = useCallback((nextScreen: Screen) => {
    tokenRef.current = null;
    cadenceRef.current = null;
    lastCheckedRef.current = null;
    failuresRef.current = 0;
    executePoll(nextScreen);
  }, [executePoll]);

  const follows = useCallback((candidate: Screen) => isLiveActive(phaseRef.current) && targetRef.current?.key === screenKey(candidate) && targetRef.current.stamp === codeStamp(candidate, useCustomIndicators.getState()), []);

  const screenId = screen?.id ?? null;
  const currentKey = screen ? screenKey(screen) : null;

  useEffect(() => {
    const activeTarget = targetRef.current;
    if (activeTarget && activeTarget.screen.id !== screenId) {
      stop();
    }
  }, [screenId, stop]);

  useEffect(() => {
    const activeTarget = targetRef.current;
    const current = phaseRef.current;
    if (!activeTarget || !isLiveActive(current) || currentKey === null || screen === null) return;

    const divergedDirty = dirty && currentKey !== activeTarget.key;
    if (divergedDirty && current.kind !== "paused_dirty") {
      clearScheduled();
      commitPhase({
        kind: "paused_dirty",
        token: tokenRef.current,
        cadence: cadenceRef.current,
        lastCheckedAt: lastCheckedRef.current,
        fromClosed: current.kind === "closed",
      });
      return;
    }

    if (!dirty && current.kind === "paused_dirty") {
      const keyChanged = currentKey !== activeTarget.key;
      if (current.fromClosed && keyChanged) {
        stop();
        return;
      }
      if (keyChanged) {
        tokenRef.current = null;
      }
      executePoll(screen);
    }
  }, [dirty, currentKey, screen, clearScheduled, commitPhase, executePoll, stop]);

  useEffect(() => {
    if (phaseRef.current.kind === "paused_status" && statusRefreshSettledRef.current && statusReady(status)) {
      executePoll();
    }
  }, [phase.kind, status, statusTick, executePoll]);

  useEffect(() => {
    const current = phaseRef.current;
    if (!shown) {
      if (current.kind === "waiting" || current.kind === "polling" || current.kind === "backoff") {
        clearScheduled();
        commitPhase({
          kind: "paused_hidden",
          token: tokenRef.current,
          cadence: cadenceRef.current,
          lastCheckedAt: lastCheckedRef.current,
          nextCheckAt: current.kind === "waiting" ? current.nextCheckAt : null,
        });
      }
      return;
    }
    if (current.kind === "paused_hidden") {
      executePoll();
    }
  }, [shown, clearScheduled, commitPhase, executePoll]);

  useEffect(() => () => {
    seqRef.current += 1;
    targetRef.current = null;
    clearScheduled();
  }, [clearScheduled]);

  return {
    phase,
    active: isLiveActive(phase),
    follows,
    start,
    stop,
  };
}
