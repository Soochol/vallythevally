import { create } from "zustand";
import type { Period } from "../../api/generated/Period";
import { isPeriod } from "../../lib/symbol";
import type { PhoneShellTab } from "../../stores/selection";
import type { PhoneDensity } from "../phone-ui/types";
import type { PhoneStockContext } from "./registry";

const STORAGE_KEY = "vally.phone.state";
const DEFAULT_SYMBOL = "005930";
const DEFAULT_PERIOD: Period = "D";
const DEFAULT_LAST_MINUTE: Period = "5m";

interface PersistedPhoneState {
  readonly symbol: string;
  readonly period: Period;
  readonly lastMinute: Period;
  readonly density: PhoneDensity;
}

const isPhoneDensity = (value: unknown): value is PhoneDensity =>
  value === "compact" || value === "normal" || value === "spacious";

const isMinutePeriod = (value: Period): boolean => value.endsWith("m");

function readPersistedState(): PersistedPhoneState {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        symbol: DEFAULT_SYMBOL,
        period: DEFAULT_PERIOD,
        lastMinute: DEFAULT_LAST_MINUTE,
        density: "normal",
      };
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return {
        symbol: DEFAULT_SYMBOL,
        period: DEFAULT_PERIOD,
        lastMinute: DEFAULT_LAST_MINUTE,
        density: "normal",
      };
    }
    const record = parsed as Record<string, unknown>;
    const symbol = typeof record.symbol === "string" && record.symbol.trim() !== "" ? record.symbol : DEFAULT_SYMBOL;
    const period = typeof record.period === "string" && isPeriod(record.period) ? record.period : DEFAULT_PERIOD;
    const lastMinute =
      typeof record.lastMinute === "string" && isPeriod(record.lastMinute) && isMinutePeriod(record.lastMinute)
        ? record.lastMinute
        : DEFAULT_LAST_MINUTE;
    const density = isPhoneDensity(record.density) ? record.density : "normal";
    return { symbol, period, lastMinute, density };
  } catch {
    return {
      symbol: DEFAULT_SYMBOL,
      period: DEFAULT_PERIOD,
      lastMinute: DEFAULT_LAST_MINUTE,
      density: "normal",
    };
  }
}

function writePersistedState(state: PersistedPhoneState): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    return;
  }
}

export interface PhoneShellState extends PersistedPhoneState {
  readonly unreadAlerts: number;
  readonly stockContext: PhoneStockContext | null;
  readonly lastTab: PhoneShellTab;
  readonly screenerOpen: boolean;
  setSymbol(symbol: string): void;
  setPeriod(period: Period): void;
  setLastMinute(period: Period): void;
  setDensity(density: PhoneDensity): void;
  setUnreadAlerts(count: number): void;
  setStockContext(context: PhoneStockContext | null): void;
  setLastTab(tab: PhoneShellTab): void;
  setScreenerOpen(open: boolean): void;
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
    const next = get();
    writePersistedState({ symbol: next.symbol, period: next.period, lastMinute: next.lastMinute, density: next.density });
  },
  setPeriod: (period) => {
    const lastMinute = isMinutePeriod(period) ? period : get().lastMinute;
    set({ period, lastMinute });
    const next = get();
    writePersistedState({ symbol: next.symbol, period: next.period, lastMinute: next.lastMinute, density: next.density });
  },
  setLastMinute: (period) => {
    if (!isMinutePeriod(period)) return;
    set({ lastMinute: period });
    const next = get();
    writePersistedState({ symbol: next.symbol, period: next.period, lastMinute: next.lastMinute, density: next.density });
  },
  setDensity: (density) => {
    set({ density });
    const next = get();
    writePersistedState({ symbol: next.symbol, period: next.period, lastMinute: next.lastMinute, density: next.density });
  },
  setUnreadAlerts: (count) => set({ unreadAlerts: Math.max(0, Math.floor(count)) }),
  setStockContext: (stockContext) => set({ stockContext }),
  setLastTab: (lastTab) => set({ lastTab }),
  setScreenerOpen: (screenerOpen) => set({ screenerOpen }),
}));
