import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { deviceStorage } from "../../lib/deviceStorage";
import { type AfterHoursTotals, afterHoursClockSession } from "./sessionWindows";

const STORAGE_KEY = "tikk.afterHours.v1";
const MAX_ENTRIES = 64;

type StoredSessions = Partial<Record<AfterHoursSession, AfterHoursTotals>>;

const SESSIONS: readonly AfterHoursSession[] = ["pre", "post"];

const memory = new Map<string, StoredSessions>();
let loaded = false;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function parseTotals(raw: unknown, session: AfterHoursSession): AfterHoursTotals | null {
  if (typeof raw !== "object" || raw === null) return null;
  const t = Reflect.get(raw, "t");
  const askQty = Reflect.get(raw, "askQty");
  const bidQty = Reflect.get(raw, "bidQty");
  if (!isCount(t) || !isCount(askQty) || !isCount(bidQty)) return null;
  return afterHoursClockSession(t) === session ? { t, askQty, bidQty } : null;
}

function parseSessions(raw: unknown): StoredSessions | null {
  if (typeof raw !== "object" || raw === null) return null;
  const parsed: { -readonly [S in AfterHoursSession]?: AfterHoursTotals } = {};
  for (const session of SESSIONS) {
    const totals = parseTotals(Reflect.get(raw, session), session);
    if (totals !== null) parsed[session] = totals;
  }
  return parsed.pre === undefined && parsed.post === undefined ? null : parsed;
}

function readStorage(): void {
  loaded = true;
  const storage = deviceStorage();
  if (storage === null) return;
  let parsed: unknown;
  try {
    const text = storage.getItem(STORAGE_KEY);
    if (text === null) return;
    parsed = JSON.parse(text);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
  for (const [code, value] of Object.entries(parsed)) {
    const sessions = parseSessions(value);
    if (sessions !== null && !memory.has(code)) memory.set(code, sessions);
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

export function recordAfterHours(code: SymbolCode, totals: AfterHoursTotals): void {
  const session = afterHoursClockSession(totals.t);
  if (session === null) return;
  if (!loaded) readStorage();
  const existing = memory.get(code);
  const previous = existing?.[session];
  if (previous !== undefined && (previous.t > totals.t || (previous.t === totals.t && previous.askQty === totals.askQty && previous.bidQty === totals.bidQty))) return;
  memory.delete(code);
  memory.set(code, { ...existing, [session]: { t: totals.t, askQty: totals.askQty, bidQty: totals.bidQty } });
  while (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next();
    if (oldest.done) break;
    memory.delete(oldest.value);
  }
  writeStorage();
}

export function readAfterHours(code: SymbolCode, session: AfterHoursSession): AfterHoursTotals | null {
  if (!loaded) readStorage();
  return memory.get(code)?.[session] ?? null;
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
