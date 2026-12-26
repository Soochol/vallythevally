import { create } from "zustand";
import type { NetDirection } from "../../api/generated/NetDirection";
import type { Period } from "../../api/generated/Period";
import type { RankingMarket } from "../../api/generated/RankingMarket";
import { isMinutePeriod, isPeriod, type MinutePeriod } from "../../lib/symbol";
import type { PhoneDensity } from "../phone-ui/types";
import type { PhoneStockContext } from "./registry";
import {
  DEFAULT_ETF_FUND_TAB,
  DEFAULT_ETF_TAB,
  DEFAULT_FLOW_TAB,
  DEFAULT_HEATMAP_TAB,
  DEFAULT_MARKET_TAB,
  DEFAULT_RANK_TAB,
  DEFAULT_SCREENER_TAB,
  DEFAULT_STOCK_SECTION,
  DEFAULT_WATCH_TAB,
  normalizeEtfFundTab,
  normalizeEtfTab,
  normalizeFlowTab,
  normalizeHeatmapTab,
  normalizeMarketTab,
  normalizePersistedWatchTab,
  normalizeRankTab,
  normalizeScreenerTab,
  normalizeStockSection,
  normalizeWatchTab,
  type PhoneEtfFundTabId,
  type PhoneEtfTabId,
  type PhoneFlowTabId,
  type PhoneHeatmapTabId,
  type PhoneMarketTabId,
  type PhonePrimaryScreen,
  type PhoneRankTabId,
  type PhoneScreenerTabId,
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
  readonly marketTab: PhoneMarketTabId;
  readonly heatmapTab: PhoneHeatmapTabId;
  readonly flowTab: PhoneFlowTabId;
  readonly etfTab: PhoneEtfTabId;
  readonly etfFundTab: PhoneEtfFundTabId;
  readonly screenerTab: PhoneScreenerTabId;
  readonly stockSection: PhoneStockSectionId;
  readonly lastPlaceHref: string | null;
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
  const marketTab =
    typeof record.marketTab === "string" ? normalizeMarketTab(record.marketTab) : DEFAULT_MARKET_TAB;
  const heatmapTab =
    typeof record.heatmapTab === "string" ? normalizeHeatmapTab(record.heatmapTab) : DEFAULT_HEATMAP_TAB;
  const flowTab =
    typeof record.flowTab === "string" ? normalizeFlowTab(record.flowTab) : DEFAULT_FLOW_TAB;
  const etfTab =
    typeof record.etfTab === "string" ? normalizeEtfTab(record.etfTab) : DEFAULT_ETF_TAB;
  const etfFundTab =
    typeof record.etfFundTab === "string" ? normalizeEtfFundTab(record.etfFundTab) : DEFAULT_ETF_FUND_TAB;
  const screenerTab =
    typeof record.screenerTab === "string" ? normalizeScreenerTab(record.screenerTab) : DEFAULT_SCREENER_TAB;
  const stockSection =
    typeof record.stockSection === "string"
      ? normalizeStockSection(record.stockSection)
      : DEFAULT_STOCK_SECTION;
  const lastPlaceHref = typeof record.lastPlaceHref === "string" && record.lastPlaceHref.startsWith("/") ? record.lastPlaceHref : null;
  return {
    symbol,
    period,
    lastMinute,
    density,
    watchListId,
    watchTab,
    rankTab,
    marketTab,
    heatmapTab,
    flowTab,
    etfTab,
    etfFundTab,
    screenerTab,
    stockSection,
    lastPlaceHref,
  };
}

export interface PhoneShellState extends PersistedPhoneState {
  readonly stockContext: PhoneStockContext | null;
  readonly lastStockQuote: PhoneLastStockQuote | null;
  readonly lastScreen: PhonePrimaryScreen;
  readonly rankMarket: RankingMarket;
  readonly rankDirection: NetDirection;
  setSymbol(symbol: string): void;
  setPeriod(period: Period): void;
  setLastMinute(period: MinutePeriod): void;
  setDensity(density: PhoneDensity): void;
  setWatchListId(id: string | null): void;
  setWatchTab(tab: PhoneWatchTabId): void;
  setRankTab(tab: PhoneRankTabId): void;
  setMarketTab(tab: PhoneMarketTabId): void;
  setHeatmapTab(tab: PhoneHeatmapTabId): void;
  setFlowTab(tab: PhoneFlowTabId): void;
  setEtfTab(tab: PhoneEtfTabId): void;
  setEtfFundTab(tab: PhoneEtfFundTabId): void;
  setScreenerTab(tab: PhoneScreenerTabId): void;
  setStockSection(section: PhoneStockSectionId): void;
  setStockContext(context: PhoneStockContext | null): void;
  setLastPlaceHref(href: string): void;
  setLastStockQuote(quote: PhoneLastStockQuote | null): void;
  setLastScreen(screen: PhonePrimaryScreen): void;
  setRankMarket(market: RankingMarket): void;
  setRankDirection(direction: NetDirection): void;
  hydrateFromStorage(): void;
}

const initial = readPersistedState();

export const usePhoneShellStore = create<PhoneShellState>()((set, get) => ({
  ...initial,
  stockContext: null,
  lastStockQuote: null,
  lastScreen: "home",
  rankMarket: "all",
  rankDirection: "netBuy",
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
  setMarketTab: (tab) => {
    const normalized = normalizeMarketTab(tab);
    if (get().marketTab === normalized) return;
    set({ marketTab: normalized });
    patchPhoneStateRecord({ marketTab: normalized });
  },
  setHeatmapTab: (tab) => {
    const normalized = normalizeHeatmapTab(tab);
    if (get().heatmapTab === normalized) return;
    set({ heatmapTab: normalized });
    patchPhoneStateRecord({ heatmapTab: normalized });
  },
  setFlowTab: (tab) => {
    const normalized = normalizeFlowTab(tab);
    if (get().flowTab === normalized) return;
    set({ flowTab: normalized });
    patchPhoneStateRecord({ flowTab: normalized });
  },
  setEtfTab: (tab) => {
    const normalized = normalizeEtfTab(tab);
    if (get().etfTab === normalized) return;
    set({ etfTab: normalized });
    patchPhoneStateRecord({ etfTab: normalized });
  },
  setEtfFundTab: (tab) => {
    const normalized = normalizeEtfFundTab(tab);
    if (get().etfFundTab === normalized) return;
    set({ etfFundTab: normalized });
    patchPhoneStateRecord({ etfFundTab: normalized });
  },
  setScreenerTab: (tab) => {
    const normalized = normalizeScreenerTab(tab);
    if (get().screenerTab === normalized) return;
    set({ screenerTab: normalized });
    patchPhoneStateRecord({ screenerTab: normalized });
  },
  setStockSection: (section) => {
    const normalized = normalizeStockSection(section);
    if (get().stockSection === normalized) return;
    set({ stockSection: normalized });
    patchPhoneStateRecord({ stockSection: normalized });
  },
  setStockContext: (stockContext) => set({ stockContext }),
  setLastPlaceHref: (lastPlaceHref) => {
    if (get().lastPlaceHref === lastPlaceHref) return;
    set({ lastPlaceHref });
    patchPhoneStateRecord({ lastPlaceHref });
  },
  setLastStockQuote: (lastStockQuote) => set({ lastStockQuote }),
  setLastScreen: (lastScreen) => set({ lastScreen }),
  setRankMarket: (rankMarket) => set({ rankMarket }),
  setRankDirection: (rankDirection) => set({ rankDirection }),
  hydrateFromStorage: () => {
    set(readPersistedState());
  },
}));
