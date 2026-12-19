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
let loadedHours: TradingHoursByDate | undefined;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function parseTotals(raw: unknown, session: AfterHoursSession, tradingHours: TradingHoursByDate): AfterHoursTotals | null {
  if (typeof raw !== "object" || raw === null) return null;
  const t = Reflect.get(raw, "t");
  const askQty = Reflect.get(raw, "askQty");
  const bidQty = Reflect.get(raw, "bidQty");
  if (!isCount(t) || !isCount(askQty) || !isCount(bidQty)) return null;
  return afterHoursClockSession(t, tradingHoursForTime(t, tradingHours)) === session ? { t, askQty, bidQty } : null;
}

function parseSessions(raw: unknown, tradingHours: TradingHoursByDate): StoredSessions | null {
  if (typeof raw !== "object" || raw === null) return null;
  const parsed: { -readonly [S in AfterHoursSession]?: AfterHoursTotals } = {};
  for (const session of SESSIONS) {
    const totals = parseTotals(Reflect.get(raw, session), session, tradingHours);
    if (totals !== null) parsed[session] = totals;
  }
  return parsed.pre === undefined && parsed.post === undefined ? null : parsed;
}

function readStored(tradingHours: TradingHoursByDate): Map<string, StoredSessions> {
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
    const sessions = parseSessions(value, tradingHours);
    if (sessions !== null) stored.set(code, sessions);
  }
  return stored;
}

function absorbStorage(tradingHours: TradingHoursByDate): void {
  loaded = true;
  loadedHours = tradingHours;
  for (const [code, theirs] of readStored(tradingHours)) {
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
  if (!loaded || loadedHours !== tradingHours) absorbStorage(tradingHours);
  const known = memory.get(code)?.[session];
  if (known !== undefined && (known.t > totals.t || (known.t === totals.t && known.askQty === totals.askQty && known.bidQty === totals.bidQty))) return;
  absorbStorage(tradingHours);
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
  if (!loaded || loadedHours !== tradingHours) absorbStorage(tradingHours);
  return memory.get(code)?.[session] ?? null;
}

export function clearAfterHoursCache(): void {
  memory.clear();
  loaded = false;
  loadedHours = undefined;
  const storage = deviceStorage();
  if (storage === null) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
  }
}
