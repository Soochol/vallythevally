import { getJson } from "../api/http";
import type { ServerModeKind } from "../api/generated/ServerModeKind";
import { DAY_SECONDS, kstIsoDate, KST_OFFSET_SECONDS } from "../lib/kst";
import { serverNow, useServerClock } from "../stores/serverClock";
import {
  parseServerModePayload,
  SERVER_MODE_PATH,
  tryParseServerModePayload,
  useServerModeStore,
  type ServerModePayload,
} from "./serverMode";

export const SERVER_MODE_TIMEOUT_MS = 5_000;
const MIDNIGHT_BUFFER_MS = 500;
const RETRY_AFTER_FAILURE_MS = 60_000;
const KST_OFFSET_MS = KST_OFFSET_SECONDS * 1000;
const DAY_MS = DAY_SECONDS * 1000;

type ReadMode = (signal: AbortSignal) => Promise<unknown>;

const readFromServer: ReadMode = (signal) => getJson<unknown>(SERVER_MODE_PATH, signal);

export function msUntilNextKstMidnight(nowMs: number): number {
  const kstMs = nowMs + KST_OFFSET_MS;
  const elapsed = ((kstMs % DAY_MS) + DAY_MS) % DAY_MS;
  return DAY_MS - elapsed;
}

export async function loadServerMode(read: ReadMode = readFromServer): Promise<ServerModeKind> {
  let parsed: ServerModePayload = { kind: "local", marketClosedToday: null };
  try {
    parsed = parseServerModePayload(await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS)));
  } catch {
    parsed = { kind: "local", marketClosedToday: null };
  }
  useServerModeStore.setState(parsed);
  return parsed.kind;
}

export async function refreshServerMode(read: ReadMode = readFromServer): Promise<boolean> {
  try {
    const parsed = tryParseServerModePayload(await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS)));
    if (parsed === null) {
      useServerModeStore.setState({ marketClosedToday: null });
      return false;
    }
    useServerModeStore.setState(parsed);
    return true;
  } catch {
    useServerModeStore.setState({ marketClosedToday: null });
    return false;
  }
}

export function startServerModeMidnightRefresh(read: ReadMode = readFromServer): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let inFlightDay: string | null = null;
  let queuedDay: string | null = null;
  let retryDay: string | null = null;
  const currentNowMs = () => serverNow(useServerClock.getState().serverTimeOrigin);
  const currentDay = () => kstIsoDate(Math.floor(currentNowMs() / 1000));
  let settledDay = currentDay();

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (delayMs?: number) => {
    if (stopped) return;
    clearTimer();
    const waitMs = delayMs ?? msUntilNextKstMidnight(currentNowMs()) + MIDNIGHT_BUFFER_MS;
    timer = setTimeout(() => {
      timer = null;
      runRefresh();
    }, waitMs);
  };

  const runRefresh = () => {
    if (stopped) return;
    const startedDay = currentDay();
    if (inFlightDay !== null) {
      if (startedDay !== inFlightDay) queuedDay = startedDay;
      return;
    }
    clearTimer();
    inFlightDay = startedDay;
    queuedDay = null;
    retryDay = null;
    void refreshServerMode(read).then((ok) => {
      const completedDay = inFlightDay;
      inFlightDay = null;
      if (stopped || completedDay === null) return;
      const nowDay = currentDay();
      const pendingDay = queuedDay;
      queuedDay = null;
      if (ok) settledDay = completedDay;
      if (nowDay !== completedDay || (pendingDay !== null && pendingDay !== completedDay)) {
        runRefresh();
        return;
      }
      if (ok) {
        retryDay = null;
        schedule();
      } else {
        retryDay = completedDay;
        schedule(RETRY_AFTER_FAILURE_MS);
      }
    });
  };

  schedule();
  const unsubscribeClock = useServerClock.subscribe((state, prev) => {
    if (stopped || state.serverTimeOrigin === prev.serverTimeOrigin) return;
    const nowDay = kstIsoDate(Math.floor(serverNow(state.serverTimeOrigin) / 1000));
    if (inFlightDay !== null) {
      if (nowDay !== inFlightDay) queuedDay = nowDay;
      return;
    }
    if (retryDay === nowDay) return;
    if (nowDay !== settledDay) {
      runRefresh();
      return;
    }
    schedule();
  });

  return () => {
    stopped = true;
    clearTimer();
    unsubscribeClock();
  };
}
