import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useServerCalendarStore } from "../../api/serverMode";
import { deviceStorage } from "../../lib/deviceStorage";
import { type TradingHoursByDate, tradingHoursForTime } from "../../lib/marketSession";
import { type AfterHoursTotals, afterHoursClockSession } from "./sessionWindows";

const STORAGE_KEY = "tikk.afterHours.v1";
const MAX_ENTRIES = 64;

type StoredSessions = Partial<Record<AfterHoursSession, AfterHoursTotals>>;

const SESSIONS: readonly AfterHoursSession[] = ["pre", "post"];

const memory = new Map<string, StoredSessions>();
let loaded = false;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function parseTotals(raw: unknown): AfterHoursTotals | null {
  if (typeof raw !== "object" || raw === null) return null;
  const t = Reflect.get(raw, "t");
  const askQty = Reflect.get(raw, "askQty");
  const bidQty = Reflect.get(raw, "bidQty");
  if (!isCount(t) || !isCount(askQty) || !isCount(bidQty)) return null;
  return { t, askQty, bidQty };
}

function parseSessions(raw: unknown): StoredSessions | null {
  if (typeof raw !== "object" || raw === null) return null;
  const parsed: { -readonly [S in AfterHoursSession]?: AfterHoursTotals } = {};
  for (const session of SESSIONS) {
    const totals = parseTotals(Reflect.get(raw, session));
    if (totals !== null) parsed[session] = totals;
  }
  return parsed.pre === undefined && parsed.post === undefined ? null : parsed;
}

function readStored(): Map<string, StoredSessions> {
  const stored = new Map<string, StoredSessions>();
  const storage = deviceStorage();
  if (storage === null) return stored;
  let parsed: unknown;
  try {
    const text = storage.getItem(STORAGE_KEY);
    if (text === null) return stored;
    parsed = JSON.parse(text);
  } catch {
    return stored;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return stored;
  for (const [code, value] of Object.entries(parsed)) {
    const sessions = parseSessions(value);
    if (sessions !== null) stored.set(code, sessions);
  }
  return stored;
}

function absorbStorage(): void {
  loaded = true;
  for (const [code, theirs] of readStored()) {
    const merged: { -readonly [S in AfterHoursSession]?: AfterHoursTotals } = { ...memory.get(code) };
    for (const session of SESSIONS) {
      const candidate = theirs[session];
      const own = merged[session];
      if (candidate !== undefined && (own === undefined || candidate.t > own.t)) merged[session] = candidate;
    }
    memory.set(code, merged);
  }
}

function writeStorage(): void {
  const storage = deviceStorage();
  if (storage === null) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(memory)));
  } catch {
  }
}

export function recordAfterHours(
  code: SymbolCode,
  totals: AfterHoursTotals,
  tradingHours: TradingHoursByDate = useServerCalendarStore.getState().tradingHours,
): void {
  const session = afterHoursClockSession(totals.t, tradingHoursForTime(totals.t, tradingHours));
  if (session === null) return;
  const alreadyLoaded = loaded;
  if (!alreadyLoaded) absorbStorage();
  const known = memory.get(code)?.[session];
  if (known !== undefined && (known.t > totals.t || (known.t === totals.t && known.askQty === totals.askQty && known.bidQty === totals.bidQty))) return;
  if (alreadyLoaded) absorbStorage();
  const existing = memory.get(code);
  const previous = existing?.[session];
  if (previous !== undefined && previous.t > totals.t) return;
  memory.delete(code);
  memory.set(code, { ...existing, [session]: { t: totals.t, askQty: totals.askQty, bidQty: totals.bidQty } });
  while (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next();
    if (oldest.done) break;
    memory.delete(oldest.value);
  }
  writeStorage();
}

export function readAfterHours(
  code: SymbolCode,
  session: AfterHoursSession,
  tradingHours: TradingHoursByDate = useServerCalendarStore.getState().tradingHours,
): AfterHoursTotals | null {
  if (!loaded) absorbStorage();
  const entry = memory.get(code)?.[session] ?? null;
  return entry !== null && afterHoursClockSession(entry.t, tradingHoursForTime(entry.t, tradingHours)) === session ? entry : null;
}

export function clearAfterHoursCache(): void {
  memory.clear();
  loaded = false;
  const storage = deviceStorage();
  if (storage === null) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
  }
}
