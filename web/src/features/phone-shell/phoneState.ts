import { create } from "zustand";
import type { Period } from "../../api/generated/Period";
import { isMinutePeriod, isPeriod, type MinutePeriod } from "../../lib/symbol";
import type { PhoneDensity } from "../phone-ui/types";
import type { PhoneStockContext } from "./registry";
import type { PhonePrimaryScreen } from "./routes";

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
  readonly watchListId: string | null;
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

export function patchPhoneStateRecord(patch: Record<string, unknown>): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const current = readPhoneStateRecord();
    storage.setItem(PHONE_STATE_STORAGE_KEY, JSON.stringify({ ...current, ...patch }));
  } catch {
    return;
  }
}

function readPersistedState(): PersistedPhoneState {
  const record = readPhoneStateRecord();
  const symbol = typeof record.symbol === "string" && record.symbol.trim() !== "" ? record.symbol : DEFAULT_SYMBOL;
  const period = typeof record.period === "string" && isPeriod(record.period) ? record.period : DEFAULT_PERIOD;
  const lastMinute =
    typeof record.lastMinute === "string" && isMinutePeriod(record.lastMinute)
      ? record.lastMinute
      : DEFAULT_LAST_MINUTE;
  const density = isPhoneDensity(record.density) ? record.density : "normal";
  const watchListId = typeof record.watchListId === "string" && record.watchListId.trim() !== "" ? record.watchListId : null;
  return { symbol, period, lastMinute, density, watchListId };
}

export interface PhoneShellState extends PersistedPhoneState {
  readonly stockContext: PhoneStockContext | null;
  readonly lastScreen: PhonePrimaryScreen;
  readonly screenerOpen: boolean;
  setSymbol(symbol: string): void;
  setPeriod(period: Period): void;
  setLastMinute(period: MinutePeriod): void;
  setDensity(density: PhoneDensity): void;
  setWatchListId(id: string | null): void;
  setStockContext(context: PhoneStockContext | null): void;
  setLastScreen(screen: PhonePrimaryScreen): void;
  setScreenerOpen(open: boolean): void;
  hydrateFromStorage(): void;
}

const initial = readPersistedState();

export const usePhoneShellStore = create<PhoneShellState>()((set, get) => ({
  ...initial,
  stockContext: null,
  lastScreen: "home",
  screenerOpen: false,
  setSymbol: (symbol) => {
    if (!symbol.trim() || get().symbol === symbol) return;
    set({ symbol });
    patchPhoneStateRecord({ symbol });
  },
  setPeriod: (period) => {
    if (isMinutePeriod(period)) {
      set({ period, lastMinute: period });
      patchPhoneStateRecord({ period, lastMinute: period });
      return;
    }
    set({ period });
    patchPhoneStateRecord({ period });
  },
  setLastMinute: (period) => {
    if (!isMinutePeriod(period)) return;
    set({ lastMinute: period });
    patchPhoneStateRecord({ lastMinute: period });
  },
  setDensity: (density) => {
    set({ density });
    patchPhoneStateRecord({ density });
  },
  setWatchListId: (id) => {
    const watchListId = id !== null && id.trim() !== "" ? id : null;
    if (get().watchListId === watchListId) return;
    set({ watchListId });
    patchPhoneStateRecord({ watchListId });
  },
  setStockContext: (stockContext) => set({ stockContext }),
  setLastScreen: (lastScreen) => set({ lastScreen }),
  setScreenerOpen: (screenerOpen) => set({ screenerOpen }),
  hydrateFromStorage: () => {
    set(readPersistedState());
  },
}));
