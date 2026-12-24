import { getJson } from "../api/http";
import type { ServerModeKind } from "../api/generated/ServerModeKind";
import { readFeedHubUrl } from "../feed/config";
import { readDirectEnabled } from "../feed/direct/config";
import { DAY_SECONDS, kstIsoDate, KST_OFFSET_SECONDS } from "../lib/kst";
import { serverNow, useServerClock } from "../api/serverClock";
import {
  extractServerCalendar,
  SERVER_MODE_PATH,
  tryParseServerModePayload,
  useServerCalendarStore,
  useServerModeStore,
  type ServerCalendarState,
  type ServerModePayload,
} from "../api/serverMode";
import { readVaultLocation } from "../vault-client/config";

export const SERVER_MODE_TIMEOUT_MS = 5_000;
const MIDNIGHT_BUFFER_MS = 500;
const INITIAL_RETRY_AFTER_FAILURE_MS = 5_000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const KST_OFFSET_MS = KST_OFFSET_SECONDS * 1000;
const DAY_MS = DAY_SECONDS * 1000;

let initialModeConfirmed = true;

type ReadMode = (signal: AbortSignal) => Promise<unknown>;

const readFromServer: ReadMode = (signal) => getJson<unknown>(SERVER_MODE_PATH, signal);

function inferServerModeFromMeta(): ServerModeKind {
  return readDirectEnabled() || readFeedHubUrl() !== null || readVaultLocation() !== null ? "public" : "local";
}

export function msUntilNextKstMidnight(nowMs: number): number {
  const kstMs = nowMs + KST_OFFSET_MS;
  const elapsed = ((kstMs % DAY_MS) + DAY_MS) % DAY_MS;
  return DAY_MS - elapsed;
}

export async function loadServerMode(read: ReadMode = readFromServer): Promise<ServerModeKind> {
  let parsed: ServerModePayload | null = null;
  let calendar: ServerCalendarState = { closedDays: [], openOverrides: [], tradingHours: {} };
  try {
    const raw = await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS));
    parsed = tryParseServerModePayload(raw);
    calendar = extractServerCalendar(raw) ?? calendar;
  } catch {
    parsed = null;
  }
  initialModeConfirmed = parsed !== null;
  const resolved: ServerModePayload = parsed ?? { kind: inferServerModeFromMeta(), marketClosedToday: null, visitorAccess: "closed" };
  useServerModeStore.setState(resolved);
  useServerCalendarStore.setState(calendar);
  return resolved.kind;
}

export async function refreshServerMode(read: ReadMode = readFromServer): Promise<boolean> {
  try {
    const raw = await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS));
    const parsed = tryParseServerModePayload(raw);
    if (parsed === null) {
      useServerModeStore.setState({ marketClosedToday: null });
      return false;
    }
    initialModeConfirmed = true;
    useServerModeStore.setState(parsed);
    const calendar = extractServerCalendar(raw);
    if (calendar !== null) useServerCalendarStore.setState(calendar);
    return true;
  } catch {
    useServerModeStore.setState({ marketClosedToday: null });
    return false;
  }
}

export interface ServerModeRefreshOptions {
  readonly onModeChange?: (kind: ServerModeKind) => void;
}

type RefreshPhase =
  | { kind: "settled"; day: string }
  | { kind: "inFlight"; startedDay: string; queuedDay: string | null }
  | { kind: "retrying"; day: string };

export function startServerModeMidnightRefresh(
  read: ReadMode = readFromServer,
  options: ServerModeRefreshOptions = {},
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const currentNowMs = () => serverNow(useServerClock.getState().serverTimeOrigin);
  const currentDay = () => kstIsoDate(Math.floor(currentNowMs() / 1000));
  let phase: RefreshPhase = initialModeConfirmed ? { kind: "settled", day: currentDay() } : { kind: "retrying", day: currentDay() };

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
    const previousKind = useServerModeStore.getState().kind;
    void refreshServerMode(read).then((ok) => {
      if (stopped || phase.kind !== "inFlight") return;
      if (ok) {
        const nextKind = useServerModeStore.getState().kind;
        if (nextKind !== previousKind) options.onModeChange?.(nextKind);
      }
      if (stopped) return;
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

  if (phase.kind === "retrying") schedule(INITIAL_RETRY_AFTER_FAILURE_MS);
  else schedule();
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
