import { create } from "zustand";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { initialColorsFor, KINDS, type IndicatorKind, type IndicatorSpec } from "../../chart/indicators/kinds";
import { type ChartSettings, type ChartStyle, DEFAULT_CHART_SETTINGS, type IndicatorConfig, type PriceScale } from "../../chart/settings";
import { isMinutePeriod, isPeriod, type MinutePeriod } from "../../lib/symbol";
import { draftStyle, nextColor, startDraft } from "../indicator-dialog/indicatorForm";

const STORAGE_KEY = "vally.phone.stock";
const DEFAULT_SYMBOL: SymbolCode = "005930";
const DEFAULT_PERIOD: Period = "D";
const DEFAULT_LAST_MINUTE: MinutePeriod = "5m";

export type ChartHeightTier = "collapsed" | "default" | "expanded";

export const CHART_HEIGHT_TIERS: readonly ChartHeightTier[] = ["collapsed", "default", "expanded"];

export type StockSectionId = "book" | "trades" | "flow" | "info";

export const STOCK_SECTIONS: readonly StockSectionId[] = ["book", "trades", "flow", "info"];

export function isStockSectionId(value: string | null | undefined): value is StockSectionId {
  return value === "book" || value === "trades" || value === "flow" || value === "info";
}

export interface PhonePriceAlert {
  readonly id: string;
  readonly symbol: SymbolCode;
  readonly price: number;
  readonly createdAt: number;
}

interface PersistedPhoneStockState {
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly lastMinute: MinutePeriod;
  readonly chartSettings: ChartSettings;
  readonly priceAlerts: readonly PhonePriceAlert[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isChartStyle(value: unknown): value is ChartStyle {
  return value === "candle" || value === "hollow" || value === "line" || value === "area" || value === "bar";
}

function isPriceScale(value: unknown): value is PriceScale {
  return value === "normal" || value === "log" || value === "percent";
}

function parseChartSettings(raw: unknown): ChartSettings {
  if (!isRecord(raw)) return DEFAULT_CHART_SETTINGS;
  const style = isChartStyle(raw.style) ? raw.style : DEFAULT_CHART_SETTINGS.style;
  const scale = isPriceScale(raw.scale) ? raw.scale : DEFAULT_CHART_SETTINGS.scale;
  const indicators = Array.isArray(raw.indicators) ? (raw.indicators as IndicatorConfig[]) : DEFAULT_CHART_SETTINGS.indicators;
  const panels = Array.isArray(raw.panels) ? (raw.panels as ChartSettings["panels"]) : DEFAULT_CHART_SETTINGS.panels;
  const compare = Array.isArray(raw.compare) ? raw.compare.filter((item): item is SymbolCode => typeof item === "string") : [];
  const visibleBars = typeof raw.visibleBars === "number" && Number.isFinite(raw.visibleBars) && raw.visibleBars > 0
    ? raw.visibleBars
    : DEFAULT_CHART_SETTINGS.visibleBars;
  const showLegend = typeof raw.showLegend === "boolean" ? raw.showLegend : DEFAULT_CHART_SETTINGS.showLegend;
  const showOhlcChange = typeof raw.showOhlcChange === "boolean" ? raw.showOhlcChange : DEFAULT_CHART_SETTINGS.showOhlcChange;
  return {
    ...DEFAULT_CHART_SETTINGS,
    style,
    scale,
    indicators,
    panels,
    compare,
    visibleBars,
    showLegend,
    showOhlcChange,
  };
}

function parsePriceAlerts(raw: unknown): readonly PhonePriceAlert[] {
  if (!Array.isArray(raw)) return [];
  const parsed: PhonePriceAlert[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (
      typeof item.id === "string" &&
      typeof item.symbol === "string" &&
      typeof item.price === "number" &&
      Number.isFinite(item.price) &&
      item.price > 0 &&
      typeof item.createdAt === "number"
    ) {
      parsed.push({
        id: item.id,
        symbol: item.symbol,
        price: item.price,
        createdAt: item.createdAt,
      });
    }
  }
  return parsed;
}

function defaultPersistedState(): PersistedPhoneStockState {
  return {
    symbol: DEFAULT_SYMBOL,
    period: DEFAULT_PERIOD,
    lastMinute: DEFAULT_LAST_MINUTE,
    chartSettings: DEFAULT_CHART_SETTINGS,
    priceAlerts: [],
  };
}

export function readPersistedPhoneStockState(): PersistedPhoneStockState {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return defaultPersistedState();
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return defaultPersistedState();
    const symbol = typeof parsed.symbol === "string" && parsed.symbol.trim() !== "" ? parsed.symbol : DEFAULT_SYMBOL;
    const period = typeof parsed.period === "string" && isPeriod(parsed.period) ? parsed.period : DEFAULT_PERIOD;
    const lastMinute =
      typeof parsed.lastMinute === "string" && isMinutePeriod(parsed.lastMinute)
        ? parsed.lastMinute
        : DEFAULT_LAST_MINUTE;
    const chartSettings = parseChartSettings(parsed.chartSettings);
    const priceAlerts = parsePriceAlerts(parsed.priceAlerts);
    return { symbol, period, lastMinute, chartSettings, priceAlerts };
  } catch {
    return defaultPersistedState();
  }
}

function writePersistedPhoneStockState(state: PersistedPhoneStockState): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    return;
  }
}

export function nextChartHeightTier(current: ChartHeightTier, direction: "up" | "down"): ChartHeightTier {
  const index = CHART_HEIGHT_TIERS.indexOf(current);
  const delta = direction === "up" ? -1 : 1;
  const clamped = Math.max(0, Math.min(CHART_HEIGHT_TIERS.length - 1, index + delta));
  return CHART_HEIGHT_TIERS[clamped]!;
}

export function cycleChartHeightTier(current: ChartHeightTier): ChartHeightTier {
  switch (current) {
    case "default":
      return "collapsed";
    case "collapsed":
      return "expanded";
    case "expanded":
      return "default";
  }
}

export interface PhoneStockStore extends PersistedPhoneStockState {
  readonly chartHeight: ChartHeightTier;
  setSymbol(symbol: SymbolCode): void;
  setPeriod(period: Period): void;
  setLastMinute(period: MinutePeriod): void;
  setChartHeight(tier: ChartHeightTier): void;
  stepChartHeight(direction: "up" | "down"): void;
  cycleChartHeight(): void;
  setScale(scale: PriceScale): void;
  setStyle(style: ChartStyle): void;
  toggleMaPeriod(period: number): void;
  toggleIndicatorKind(kind: IndicatorKind): void;
  removeIndicator(id: string): void;
  toggleIndicatorVisible(id: string): void;
  addPriceAlert(symbol: SymbolCode, price: number): PhonePriceAlert | null;
  removePriceAlert(id: string): void;
  hydrateFromStorage(): void;
}

function makeIndicatorId(kind: IndicatorKind): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `phone-${kind}-${random}`;
}

function buildDefaultSpec(kind: IndicatorKind): IndicatorSpec {
  return structuredClone(KINDS[kind].defaults);
}

const initial = readPersistedPhoneStockState();

function persistOf(state: PhoneStockStore): void {
  writePersistedPhoneStockState({
    symbol: state.symbol,
    period: state.period,
    lastMinute: state.lastMinute,
    chartSettings: state.chartSettings,
    priceAlerts: state.priceAlerts,
  });
}

export const usePhoneStockStore = create<PhoneStockStore>()((set, get) => ({
  ...initial,
  chartHeight: "default",

  setSymbol: (symbol) => {
    if (!symbol.trim() || get().symbol === symbol) return;
    set({ symbol });
    persistOf(get());
  },

  setPeriod: (period) => {
    const lastMinute = isMinutePeriod(period) ? period : get().lastMinute;
    set({ period, lastMinute });
    persistOf(get());
  },

  setLastMinute: (period) => {
    set({ lastMinute: period });
    persistOf(get());
  },

  setChartHeight: (chartHeight) => set({ chartHeight }),

  stepChartHeight: (direction) => set((state) => ({ chartHeight: nextChartHeightTier(state.chartHeight, direction) })),

  cycleChartHeight: () => set((state) => ({ chartHeight: cycleChartHeightTier(state.chartHeight) })),

  setScale: (scale) => {
    set((state) => ({ chartSettings: { ...state.chartSettings, scale } }));
    persistOf(get());
  },

  setStyle: (style) => {
    set((state) => ({ chartSettings: { ...state.chartSettings, style } }));
    persistOf(get());
  },

  toggleMaPeriod: (maPeriod) => {
    set((state) => {
      const existing = state.chartSettings.indicators.find(
        (item) => item.spec.kind === "ma" && item.spec.period === maPeriod,
      );
      if (existing) {
        return {
          chartSettings: {
            ...state.chartSettings,
            indicators: state.chartSettings.indicators.filter((item) => item.id !== existing.id),
          },
        };
      }
      const maDefaults = KINDS.ma.defaults;
      if (maDefaults.kind !== "ma") return state;
      const spec: IndicatorSpec = { ...maDefaults, period: maPeriod };
      const draft = startDraft(null, "ma");
      const style = draftStyle(draft, initialColorsFor(spec, nextColor(state.chartSettings.indicators)));
      const next: IndicatorConfig = {
        id: makeIndicatorId("ma"),
        spec,
        panel: "price",
        style,
        visible: true,
      };
      return {
        chartSettings: {
          ...state.chartSettings,
          indicators: [...state.chartSettings.indicators, next],
        },
      };
    });
    persistOf(get());
  },

  toggleIndicatorKind: (kind) => {
    set((state) => {
      const existing = state.chartSettings.indicators.filter((item) => item.spec.kind === kind);
      if (existing.length > 0) {
        const removedPanelIds = new Set(existing.map((item) => item.panel).filter((panel) => panel !== "price"));
        const remaining = state.chartSettings.indicators.filter((item) => item.spec.kind !== kind);
        const panels = state.chartSettings.panels.filter(
          (panel) => !removedPanelIds.has(panel.id) || remaining.some((item) => item.panel === panel.id),
        );
        return { chartSettings: { ...state.chartSettings, indicators: remaining, panels } };
      }
      const spec = buildDefaultSpec(kind);
      const draft = startDraft(null, kind);
      const style = draftStyle(draft, initialColorsFor(spec, nextColor(state.chartSettings.indicators)));
      const panelId = draft.placement === "price" ? "price" : makeIndicatorId(kind);
      const next: IndicatorConfig = {
        id: makeIndicatorId(kind),
        spec,
        panel: panelId,
        style,
        visible: true,
      };
      const panels = panelId === "price"
        ? state.chartSettings.panels
        : [...state.chartSettings.panels, { id: panelId, stretch: 0.25, collapsed: false }];
      return {
        chartSettings: {
          ...state.chartSettings,
          indicators: [...state.chartSettings.indicators, next],
          panels,
        },
      };
    });
    persistOf(get());
  },

  removeIndicator: (id) => {
    set((state) => {
      const remaining = state.chartSettings.indicators.filter((item) => item.id !== id);
      const panels = state.chartSettings.panels.filter(
        (panel) => remaining.some((item) => item.panel === panel.id),
      );
      return { chartSettings: { ...state.chartSettings, indicators: remaining, panels } };
    });
    persistOf(get());
  },

  toggleIndicatorVisible: (id) => {
    set((state) => ({
      chartSettings: {
        ...state.chartSettings,
        indicators: state.chartSettings.indicators.map((item) =>
          item.id === id ? { ...item, visible: !item.visible } : item,
        ),
      },
    }));
    persistOf(get());
  },

  addPriceAlert: (symbol, price) => {
    if (!Number.isFinite(price) || price <= 0) return null;
    const rounded = Math.round(price);
    const existing = get().priceAlerts.find((item) => item.symbol === symbol && item.price === rounded);
    if (existing) return existing;
    const alert: PhonePriceAlert = {
      id: `palert-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      symbol,
      price: rounded,
      createdAt: Date.now(),
    };
    set((state) => ({
      priceAlerts: [alert, ...state.priceAlerts],
    }));
    persistOf(get());
    return alert;
  },

  removePriceAlert: (id) => {
    set((state) => ({ priceAlerts: state.priceAlerts.filter((item) => item.id !== id) }));
    persistOf(get());
  },

  hydrateFromStorage: () => {
    const persisted = readPersistedPhoneStockState();
    set({ ...persisted });
  },
}));
