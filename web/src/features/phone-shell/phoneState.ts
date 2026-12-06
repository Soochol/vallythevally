import { create } from "zustand";
import type { Period } from "../../api/generated/Period";
import { isMinutePeriod, isPeriod, type MinutePeriod } from "../../lib/symbol";
import type { PhoneShellTab } from "../../stores/selection";
import type { PhoneDensity } from "../phone-ui/types";
import type { PhoneStockContext } from "./registry";

export const PHONE_STATE_STORAGE_KEY = "vally.phone.state";
const LEGACY_PHONE_STOCK_STORAGE_KEY = "vally.phone.stock";
const DEFAULT_SYMBOL = "005930";
const DEFAULT_PERIOD: Period = "D";
const DEFAULT_LAST_MINUTE: MinutePeriod = "5m";

interface PersistedPhoneState {
  readonly symbol: string;
  readonly period: Period;
  readonly lastMinute: MinutePeriod;
  readonly density: PhoneDensity;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPhoneDensity = (value: unknown): value is PhoneDensity =>
  value === "compact" || value === "normal" || value === "spacious";

function parseJsonRecord(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function readPhoneStateRecord(): Record<string, unknown> {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return {};
    const primary = parseJsonRecord(storage.getItem(PHONE_STATE_STORAGE_KEY));
    const legacy = parseJsonRecord(storage.getItem(LEGACY_PHONE_STOCK_STORAGE_KEY));
    if (legacy === null) return primary ?? {};
    const merged: Record<string, unknown> = primary ? { ...legacy, ...primary } : { ...legacy };
    storage.setItem(PHONE_STATE_STORAGE_KEY, JSON.stringify(merged));
    storage.removeItem(LEGACY_PHONE_STOCK_STORAGE_KEY);
    return merged;
  } catch {
    return {};
  }
}

let baseRecord: Record<string, unknown> = readPhoneStateRecord();
const sliceSerializers = new Set<() => Record<string, unknown>>();

export function registerPhoneStateSlice(serialize: () => Record<string, unknown>): void {
  sliceSerializers.add(serialize);
}

export function refreshPhoneStateRecord(): Record<string, unknown> {
  baseRecord = readPhoneStateRecord();
  return baseRecord;
}

export function persistPhoneState(): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const merged: Record<string, unknown> = { ...baseRecord };
    for (const serialize of sliceSerializers) {
      Object.assign(merged, serialize());
    }
    baseRecord = merged;
    storage.setItem(PHONE_STATE_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    return;
  }
}

function readPersistedState(record: Record<string, unknown> = baseRecord): PersistedPhoneState {
  const symbol = typeof record.symbol === "string" && record.symbol.trim() !== "" ? record.symbol : DEFAULT_SYMBOL;
  const period = typeof record.period === "string" && isPeriod(record.period) ? record.period : DEFAULT_PERIOD;
  const lastMinute =
    typeof record.lastMinute === "string" && isMinutePeriod(record.lastMinute)
      ? record.lastMinute
      : DEFAULT_LAST_MINUTE;
  const density = isPhoneDensity(record.density) ? record.density : "normal";
  return { symbol, period, lastMinute, density };
}

export interface PhoneShellState extends PersistedPhoneState {
  readonly unreadAlerts: number;
  readonly stockContext: PhoneStockContext | null;
  readonly lastTab: PhoneShellTab;
  readonly screenerOpen: boolean;
  setSymbol(symbol: string): void;
  setPeriod(period: Period): void;
  setLastMinute(period: MinutePeriod): void;
  setDensity(density: PhoneDensity): void;
  setUnreadAlerts(count: number): void;
  setStockContext(context: PhoneStockContext | null): void;
  setLastTab(tab: PhoneShellTab): void;
  setScreenerOpen(open: boolean): void;
  hydrateFromStorage(): void;
}

const initial = readPersistedState();

export const usePhoneShellStore = create<PhoneShellState>()((set, get) => ({
  ...initial,
  unreadAlerts: 0,
  stockContext: null,
  lastTab: "home",
  screenerOpen: false,
  setSymbol: (symbol) => {
    if (!symbol.trim() || get().symbol === symbol) return;
    set({ symbol });
    persistPhoneState();
  },
  setPeriod: (period) => {
    const lastMinute = isMinutePeriod(period) ? period : get().lastMinute;
    set({ period, lastMinute });
    persistPhoneState();
  },
  setLastMinute: (period) => {
    if (!isMinutePeriod(period)) return;
    set({ lastMinute: period });
    persistPhoneState();
  },
  setDensity: (density) => {
    set({ density });
    persistPhoneState();
  },
  setUnreadAlerts: (count) => set({ unreadAlerts: Math.max(0, Math.floor(count)) }),
  setStockContext: (stockContext) => set({ stockContext }),
  setLastTab: (lastTab) => set({ lastTab }),
  setScreenerOpen: (screenerOpen) => set({ screenerOpen }),
  hydrateFromStorage: () => {
    set(readPersistedState(refreshPhoneStateRecord()));
  },
}));

registerPhoneStateSlice(() => {
  const state = usePhoneShellStore.getState();
  return {
    symbol: state.symbol,
    period: state.period,
    lastMinute: state.lastMinute,
    density: state.density,
  };
});
