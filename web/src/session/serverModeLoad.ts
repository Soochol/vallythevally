import { getJson } from "../api/http";
import type { ServerModeKind } from "../api/generated/ServerModeKind";
import { DAY_SECONDS, kstIsoDate, KST_OFFSET_SECONDS } from "../lib/kst";
import { serverNow, useServerClock } from "../stores/serverClock";
import {
  extractServerCalendar,
  parseServerModePayload,
  SERVER_MODE_PATH,
  tryParseServerModePayload,
  useServerCalendarStore,
  useServerModeStore,
  type ServerModePayload,
} from "../api/serverMode";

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
  let calendar = { closedDays: [] as readonly string[], openOverrides: [] as readonly string[] };
  try {
    const raw = await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS));
    parsed = parseServerModePayload(raw);
    calendar = extractServerCalendar(raw) ?? calendar;
  } catch {
    parsed = { kind: "local", marketClosedToday: null };
  }
  useServerModeStore.setState(parsed);
  useServerCalendarStore.setState(calendar);
  return parsed.kind;
}

export async function refreshServerMode(read: ReadMode = readFromServer): Promise<boolean> {
  try {
    const raw = await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS));
    const parsed = tryParseServerModePayload(raw);
    if (parsed === null) {
      useServerModeStore.setState({ marketClosedToday: null });
      return false;
    }
    useServerModeStore.setState(parsed);
    const calendar = extractServerCalendar(raw);
    if (calendar !== null) useServerCalendarStore.setState(calendar);
    return true;
  } catch {
    useServerModeStore.setState({ marketClosedToday: null });
    return false;
  }
}

type RefreshPhase =
  | { kind: "settled"; day: string }
  | { kind: "inFlight"; startedDay: string; queuedDay: string | null }
  | { kind: "retrying"; day: string };

export function startServerModeMidnightRefresh(read: ReadMode = readFromServer): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const currentNowMs = () => serverNow(useServerClock.getState().serverTimeOrigin);
  const currentDay = () => kstIsoDate(Math.floor(currentNowMs() / 1000));
  let phase: RefreshPhase = { kind: "settled", day: currentDay() };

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

  const startAttempt = (startedDay: string) => {
    clearTimer();
    phase = { kind: "inFlight", startedDay, queuedDay: null };
    void refreshServerMode(read).then((ok) => {
      if (stopped || phase.kind !== "inFlight") return;
      const { startedDay: completedDay, queuedDay } = phase;
      const nowDay = currentDay();
      if (nowDay !== completedDay || (queuedDay !== null && queuedDay !== completedDay)) {
        startAttempt(nowDay);
        return;
      }
      if (ok) {
        phase = { kind: "settled", day: nowDay };
        schedule();
      } else {
        phase = { kind: "retrying", day: nowDay };
        schedule(RETRY_AFTER_FAILURE_MS);
      }
    });
  };

  const runRefresh = () => {
    if (stopped) return;
    const startedDay = currentDay();
    if (phase.kind === "inFlight") {
      if (startedDay !== phase.startedDay) {
        phase = { ...phase, queuedDay: startedDay };
      }
      return;
    }
    startAttempt(startedDay);
  };

  schedule();
  const unsubscribeClock = useServerClock.subscribe((state, prev) => {
    if (stopped || state.serverTimeOrigin === prev.serverTimeOrigin) return;
    const nowDay = kstIsoDate(Math.floor(serverNow(state.serverTimeOrigin) / 1000));
    switch (phase.kind) {
      case "inFlight":
        if (nowDay !== phase.startedDay) {
          phase = { ...phase, queuedDay: nowDay };
        }
        return;
      case "retrying":
        if (nowDay > phase.day) {
          runRefresh();
          return;
        }
        if (nowDay < phase.day) {
          phase = { kind: "retrying", day: nowDay };
        }
        return;
      case "settled":
        if (nowDay !== phase.day) {
          runRefresh();
          return;
        }
        schedule();
        return;
    }
  });

  return () => {
    stopped = true;
    clearTimer();
    unsubscribeClock();
  };
}
