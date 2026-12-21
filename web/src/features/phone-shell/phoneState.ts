import { create } from "zustand";
import type { Period } from "../../api/generated/Period";
import { isMinutePeriod, isPeriod, type MinutePeriod } from "../../lib/symbol";
import type { PhoneDensity } from "../phone-ui/types";
import type { PhoneStockContext } from "./registry";
import {
  DEFAULT_RANK_TAB,
  DEFAULT_STOCK_SECTION,
  DEFAULT_WATCH_TAB,
  normalizePersistedWatchTab,
  normalizeRankTab,
  normalizeStockSection,
  normalizeWatchTab,
  type PhonePrimaryScreen,
  type PhoneRankTabId,
  type PhoneStockSectionId,
  type PhoneWatchTabId,
} from "./routes";

export const PHONE_STATE_STORAGE_KEY = "vally.phone.state";
const LEGACY_PHONE_STOCK_STORAGE_KEY = "vally.phone.stock";
const DEFAULT_SYMBOL = "005930";
const DEFAULT_PERIOD: Period = "D";
const DEFAULT_LAST_MINUTE: MinutePeriod = "5m";

export interface PhoneLastStockQuote {
  readonly symbol: string;
  readonly name?: string;
  readonly price: number;
  readonly changeRate: number | null;
}

interface PersistedPhoneState {
  readonly symbol: string;
  readonly period: Period;
  readonly lastMinute: MinutePeriod;
  readonly density: PhoneDensity;
  readonly watchListId: string | null;
  readonly watchTab: PhoneWatchTabId;
  readonly rankTab: PhoneRankTabId;
  readonly stockSection: PhoneStockSectionId;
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
  const watchTab =
    typeof record.watchTab === "string"
      ? normalizePersistedWatchTab(record.watchTab)
      : DEFAULT_WATCH_TAB;
  const rankTab =
    typeof record.rankTab === "string" ? normalizeRankTab(record.rankTab) : DEFAULT_RANK_TAB;
  const stockSection =
    typeof record.stockSection === "string"
      ? normalizeStockSection(record.stockSection)
      : DEFAULT_STOCK_SECTION;
  return { symbol, period, lastMinute, density, watchListId, watchTab, rankTab, stockSection };
}

export interface PhoneShellState extends PersistedPhoneState {
  readonly stockContext: PhoneStockContext | null;
  readonly lastStockQuote: PhoneLastStockQuote | null;
  readonly lastScreen: PhonePrimaryScreen;
  readonly screenerOpen: boolean;
  setSymbol(symbol: string): void;
  setPeriod(period: Period): void;
  setLastMinute(period: MinutePeriod): void;
  setDensity(density: PhoneDensity): void;
  setWatchListId(id: string | null): void;
  setWatchTab(tab: PhoneWatchTabId): void;
  setRankTab(tab: PhoneRankTabId): void;
  setStockSection(section: PhoneStockSectionId): void;
  setStockContext(context: PhoneStockContext | null): void;
  setLastStockQuote(quote: PhoneLastStockQuote | null): void;
  setLastScreen(screen: PhonePrimaryScreen): void;
  setScreenerOpen(open: boolean): void;
  hydrateFromStorage(): void;
}

const initial = readPersistedState();

export const usePhoneShellStore = create<PhoneShellState>()((set, get) => ({
  ...initial,
  stockContext: null,
  lastStockQuote: null,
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
  setWatchTab: (tab) => {
    const normalized = normalizeWatchTab(tab);
    if (get().watchTab !== normalized) {
      set({ watchTab: normalized });
    }
    patchPhoneStateRecord({ watchTab: normalizePersistedWatchTab(normalized) });
  },
  setRankTab: (tab) => {
    const normalized = normalizeRankTab(tab);
    if (get().rankTab === normalized) return;
    set({ rankTab: normalized });
    patchPhoneStateRecord({ rankTab: normalized });
  },
  setStockSection: (section) => {
    const normalized = normalizeStockSection(section);
    if (get().stockSection === normalized) return;
    set({ stockSection: normalized });
    patchPhoneStateRecord({ stockSection: normalized });
  },
  setStockContext: (stockContext) => set({ stockContext }),
  setLastStockQuote: (lastStockQuote) => set({ lastStockQuote }),
  setLastScreen: (lastScreen) => set({ lastScreen }),
  setScreenerOpen: (screenerOpen) => set({ screenerOpen }),
  hydrateFromStorage: () => {
    set(readPersistedState());
  },
}));
