import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { useServerCalendarStore } from "../../api/serverMode";
import { secondOfDay } from "../../feed/tradeTape";
import { deviceStorage } from "../../lib/deviceStorage";
import { kstDay } from "../../lib/kst";
import { sessionSchedule, type TradingHoursByDate, tradingHoursForTime } from "../../lib/marketSession";
import type { BookLevel } from "../market-window/ladder";
import { type BookView, hasDepth, zeroChangeLevels } from "./bookModel";
import type { TradingCalendar } from "../../lib/tradingCalendar";
import { closingDayOf, isWithinClosingBook } from "./closingSession";
import { tradingCalendarNow } from "../../stores/tradingCalendar";

const STORAGE_KEY = "tikk.closingDepth.v1";
const MAX_ENTRIES = 32;
const INTRADAY_PERSIST_INTERVAL_SECONDS = 30;

type ClosingBookView = BookView & { readonly depthAt: UnixSeconds };

interface StoredClosingDepth {
  readonly depthAt: UnixSeconds;
  readonly asks: readonly BookLevel[];
  readonly bids: readonly BookLevel[];
  readonly totalAsk: number;
  readonly totalBid: number;
}

const memory = new Map<string, ClosingBookView>();
const persistedDepthAt = new Map<string, UnixSeconds>();
const dirty = new Set<string>();

const cacheKey = (code: SymbolCode, venue: Venue): string => `${code}:${venue}`;
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function normalizeView(view: BookView, tradingHours: TradingHoursByDate): ClosingBookView | null {
  if (view.depthAt === undefined || !isFiniteNumber(view.depthAt)) return null;
  if (!isWithinClosingBook(view.depthAt, "regular", tradingHoursForTime(view.depthAt, tradingHours))) return null;
  const asks = zeroChangeLevels(view.asks);
  const bids = zeroChangeLevels(view.bids);
  if (!hasDepth({ asks, bids })) return null;
  return {
    t: null,
    asks,
    bids,
    totalAsk: view.totalAsk,
    totalBid: view.totalBid,
    expected: null,
    depthAt: view.depthAt,
  };
}

function parseLevels(raw: unknown): BookLevel[] | null {
  if (!Array.isArray(raw)) return null;
  const parsed: BookLevel[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const price = Reflect.get(item, "price");
    const quantity = Reflect.get(item, "quantity");
    if (!isFiniteNumber(price) || price <= 0 || !isFiniteNumber(quantity) || quantity < 0) return null;
    parsed.push({ price, quantity, change: 0 });
  }
  return parsed;
}

function parseEntry(raw: unknown): ClosingBookView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const depthAt = Reflect.get(raw, "depthAt");
  const totalAsk = Reflect.get(raw, "totalAsk");
  const totalBid = Reflect.get(raw, "totalBid");
  if (!isFiniteNumber(depthAt)) return null;
  if (!isFiniteNumber(totalAsk) || totalAsk < 0 || !isFiniteNumber(totalBid) || totalBid < 0) return null;
  const asks = parseLevels(Reflect.get(raw, "asks"));
  const bids = parseLevels(Reflect.get(raw, "bids"));
  if (asks === null || bids === null || !hasDepth({ asks, bids })) return null;
  return {
    t: null,
    asks,
    bids,
    totalAsk,
    totalBid,
    expected: null,
    depthAt,
  };
}

function toStoredEntry(view: ClosingBookView): StoredClosingDepth {
  return {
    depthAt: view.depthAt,
    asks: view.asks,
    bids: view.bids,
    totalAsk: view.totalAsk,
    totalBid: view.totalBid,
  };
}

function readStorageMap(): Map<string, ClosingBookView> {
  const result = new Map<string, ClosingBookView>();
  const storage = deviceStorage();
  if (storage === null) return result;
  let rawText: string | null = null;
  try {
    rawText = storage.getItem(STORAGE_KEY);
  } catch {
    return result;
  }
  if (rawText === null) return result;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return result;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return result;
  for (const [key, value] of Object.entries(parsed)) {
    const view = parseEntry(value);
    if (view !== null) result.set(key, view);
  }
  return result;
}

function writeStorageMap(entries: ReadonlyMap<string, ClosingBookView>): void {
  const storage = deviceStorage();
  if (storage === null) return;
  const payload: Record<string, StoredClosingDepth> = {};
  for (const [key, view] of entries) {
    payload[key] = toStoredEntry(view);
  }
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
  }
}

function sameLevels(a: readonly BookLevel[], b: readonly BookLevel[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((level, index) => {
    const other = b[index];
    return other !== undefined && level.price === other.price && level.quantity === other.quantity;
  });
}

function sameBookView(a: ClosingBookView, b: ClosingBookView): boolean {
  return a.depthAt === b.depthAt
    && a.totalAsk === b.totalAsk
    && a.totalBid === b.totalBid
    && sameLevels(a.asks, b.asks)
    && sameLevels(a.bids, b.bids);
}

function trimToCap(entries: Map<string, ClosingBookView>): void {
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next();
    if (oldest.done) break;
    entries.delete(oldest.value);
  }
}

function isValidForDay(
  view: ClosingBookView | undefined,
  day: number,
  tradingHours: TradingHoursByDate,
): view is ClosingBookView {
  return view !== undefined
    && kstDay(view.depthAt) === day
    && isWithinClosingBook(view.depthAt, "regular", tradingHoursForTime(view.depthAt, tradingHours))
    && hasDepth(view);
}

function shouldPersistNow(key: string, view: ClosingBookView, tradingHours: TradingHoursByDate): boolean {
  const immediatePersistFrom = sessionSchedule(tradingHoursForTime(view.depthAt, tradingHours)).regularClose - 60;
  if (secondOfDay(view.depthAt) >= immediatePersistFrom) return true;
  const previous = persistedDepthAt.get(key);
  if (previous === undefined || kstDay(previous) !== kstDay(view.depthAt)) return true;
  return view.depthAt - previous >= INTRADAY_PERSIST_INTERVAL_SECONDS;
}

function persistEntry(key: string, view: ClosingBookView, tradingHours: TradingHoursByDate): void {
  const day = kstDay(view.depthAt);
  const persisted = readStorageMap();
  for (const [entryKey, entry] of persisted) {
    if (!isValidForDay(entry, day, tradingHours)) persisted.delete(entryKey);
  }
  const existingStored = persisted.get(key);
  if (isValidForDay(existingStored, day, tradingHours) && existingStored.depthAt > view.depthAt) {
    memory.set(key, existingStored);
    persistedDepthAt.set(key, existingStored.depthAt);
    dirty.delete(key);
    return;
  }
  persisted.delete(key);
  persisted.set(key, view);
  trimToCap(persisted);
  writeStorageMap(persisted);
  persistedDepthAt.set(key, view.depthAt);
  dirty.delete(key);
}

export function recordClosingDepth(
  code: SymbolCode,
  venue: Venue,
  view: BookView,
  tradingHours: TradingHoursByDate = useServerCalendarStore.getState().tradingHours,
): void {
  const normalized = normalizeView(view, tradingHours);
  if (normalized === null) return;
  const key = cacheKey(code, venue);
  const day = kstDay(normalized.depthAt);
  const existingMem = memory.get(key);
  if (isValidForDay(existingMem, day, tradingHours)) {
    if (existingMem.depthAt > normalized.depthAt) return;
    if (sameBookView(existingMem, normalized)) return;
  }

  for (const [entryKey, entry] of memory) {
    if (!isValidForDay(entry, day, tradingHours)) {
      memory.delete(entryKey);
      persistedDepthAt.delete(entryKey);
      dirty.delete(entryKey);
    }
  }
  memory.delete(key);
  memory.set(key, normalized);
  trimToCap(memory);

  if (shouldPersistNow(key, normalized, tradingHours)) {
    persistEntry(key, normalized, tradingHours);
  } else {
    dirty.add(key);
  }
}

export function flushClosingDepth(
  code: SymbolCode,
  venue: Venue,
  tradingHours: TradingHoursByDate = useServerCalendarStore.getState().tradingHours,
): void {
  const key = cacheKey(code, venue);
  if (!dirty.has(key)) return;
  const current = memory.get(key);
  if (current === undefined) {
    dirty.delete(key);
    return;
  }
  persistEntry(key, current, tradingHours);
}

export function readClosingDepth(
  code: SymbolCode,
  venue: Venue,
  now: UnixSeconds,
  calendar: TradingCalendar = tradingCalendarNow(),
): BookView | null {
  const key = cacheKey(code, venue);
  const day = closingDayOf(now, calendar);
  const tradingHours = calendar.tradingHours ?? {};
  const mem = memory.get(key);
  if (isValidForDay(mem, day, tradingHours)) return mem;
  const persisted = readStorageMap();
  const stored = persisted.get(key);
  if (!isValidForDay(stored, day, tradingHours)) return null;
  memory.set(key, stored);
  persistedDepthAt.set(key, stored.depthAt);
  dirty.delete(key);
  return stored;
}

export function clearClosingDepthCache(): void {
  memory.clear();
  persistedDepthAt.clear();
  dirty.clear();
  const storage = deviceStorage();
  if (storage === null) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
  }
}
