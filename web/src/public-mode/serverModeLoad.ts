import { getJson } from "../api/http";
import type { ServerModeKind } from "../api/generated/ServerModeKind";
import { DAY_SECONDS, kstIsoDate, KST_OFFSET_SECONDS } from "../lib/kst";
import { serverNow, useServerClock } from "../stores/serverClock";
import { parseServerModePayload, SERVER_MODE_PATH, useServerModeStore, type ServerModePayload } from "./serverMode";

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
    const parsed = parseServerModePayload(await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS)));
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
  let inFlight = false;
  let retrying = false;
  const currentNowMs = () => serverNow(useServerClock.getState().serverTimeOrigin);
  let lastKnownDay = kstIsoDate(Math.floor(currentNowMs() / 1000));

  const runRefresh = () => {
    if (stopped || inFlight) return;
    inFlight = true;
    retrying = false;
    void refreshServerMode(read).then((ok) => {
      inFlight = false;
      if (stopped) return;
      if (ok) {
        lastKnownDay = kstIsoDate(Math.floor(currentNowMs() / 1000));
        schedule();
      } else {
        retrying = true;
        schedule(RETRY_AFTER_FAILURE_MS);
      }
    });
  };

  const schedule = (delayMs?: number) => {
    if (stopped) return;
    if (timer !== null) clearTimeout(timer);
    const waitMs = delayMs ?? msUntilNextKstMidnight(currentNowMs()) + MIDNIGHT_BUFFER_MS;
    timer = setTimeout(() => {
      timer = null;
      runRefresh();
    }, waitMs);
  };

  schedule();
  const unsubscribeClock = useServerClock.subscribe((state, prev) => {
    if (stopped || state.serverTimeOrigin === prev.serverTimeOrigin) return;
    const nowDay = kstIsoDate(Math.floor(serverNow(state.serverTimeOrigin) / 1000));
    if (nowDay !== lastKnownDay) {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      runRefresh();
      return;
    }
    if (!inFlight && !retrying) schedule();
  });

  return () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    unsubscribeClock();
  };
}
