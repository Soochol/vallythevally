import { create } from "zustand";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { initialColorsFor, KINDS, type IndicatorKind, type IndicatorSpec } from "../../chart/indicators/kinds";
import { addIndicator, type ChartSettings, type ChartStyle, type IndicatorConfig, type PriceScale, sanitizeChartSettings } from "../../chart/settings";
import { isMinutePeriod, isPeriod, type MinutePeriod } from "../../lib/symbol";
import type { LibraryEntry } from "../../stores/customIndicators";
import { useSelectionStore } from "../../stores/selection";
import { customConfigsOf, drawsNothing, isDrawable, nothingToDraw } from "../indicator-dialog/customConfig";
import { newCustomIndicator } from "../indicator-dialog/newCustomIndicator";
import { draftStyle, nextColor, startDraft } from "../indicator-dialog/indicatorForm";
import {
  patchPhoneStateRecord,
  readPhoneStateRecord,
  usePhoneShellStore,
} from "../phone-shell/phoneState";
import {
  isPhoneStockSectionId,
  normalizeStockSection,
  type PhoneStockSectionId,
} from "../phone-shell/routes";

export type StockSectionId = PhoneStockSectionId;
export const isStockSectionId = isPhoneStockSectionId;
export { normalizeStockSection };

const DEFAULT_SYMBOL: SymbolCode = "005930";
const DEFAULT_PERIOD: Period = "D";
const DEFAULT_LAST_MINUTE: MinutePeriod = "5m";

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

interface PersistedStockSettings {
  readonly chartSettings: ChartSettings;
  readonly priceAlerts: readonly PhonePriceAlert[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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

export function readPersistedPhoneStockState(): PersistedPhoneStockState {
  const record = readPhoneStateRecord();
  const symbol = typeof record.symbol === "string" && record.symbol.trim() !== "" ? record.symbol : DEFAULT_SYMBOL;
  const period = typeof record.period === "string" && isPeriod(record.period) ? record.period : DEFAULT_PERIOD;
  const lastMinute =
    typeof record.lastMinute === "string" && isMinutePeriod(record.lastMinute)
      ? record.lastMinute
      : DEFAULT_LAST_MINUTE;
  const chartSettings = sanitizeChartSettings(record.chartSettings);
  const priceAlerts = parsePriceAlerts(record.priceAlerts);
  return { symbol, period, lastMinute, chartSettings, priceAlerts };
}

export interface PhoneStockStore extends PersistedStockSettings {
  setScale(scale: PriceScale): void;
  setStyle(style: ChartStyle): void;
  toggleMaPeriod(period: number): void;
  toggleIndicatorKind(kind: IndicatorKind): void;
  removeIndicator(id: string): void;
  toggleIndicatorVisible(id: string): void;
  toggleCustomIndicator(entry: LibraryEntry): void;
  setCustomParam(id: string, key: string, value: number): void;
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

export const usePhoneStockStore = create<PhoneStockStore>()((set, get) => ({
  chartSettings: initial.chartSettings,
  priceAlerts: initial.priceAlerts,

  setScale: (scale) => {
    set((state) => ({ chartSettings: { ...state.chartSettings, scale } }));
    patchPhoneStateRecord({ chartSettings: get().chartSettings });
  },

  setStyle: (style) => {
    set((state) => ({ chartSettings: { ...state.chartSettings, style } }));
    patchPhoneStateRecord({ chartSettings: get().chartSettings });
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
    patchPhoneStateRecord({ chartSettings: get().chartSettings });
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
    patchPhoneStateRecord({ chartSettings: get().chartSettings });
  },

  toggleCustomIndicator: (entry) => {
    const existing = customConfigsOf(get().chartSettings, entry.id);
    if (existing.length > 0) {
      for (const config of existing) get().removeIndicator(config.id);
      return;
    }
    if (!isDrawable(entry)) return;
    if (drawsNothing(entry)) return useSelectionStore.getState().showToast(nothingToDraw(entry.name));
    const { spec, style, placement } = newCustomIndicator(entry, get().chartSettings.indicators);
    set((state) => ({ chartSettings: addIndicator(state.chartSettings, spec, style, () => makeIndicatorId("custom"), placement).settings }));
    patchPhoneStateRecord({ chartSettings: get().chartSettings });
  },

  setCustomParam: (id, key, value) => {
    set((state) => ({
      chartSettings: {
        ...state.chartSettings,
        indicators: state.chartSettings.indicators.map((item) =>
          item.id === id && item.spec.kind === "custom" ? { ...item, spec: { ...item.spec, params: { ...item.spec.params, [key]: value } } } : item,
        ),
      },
    }));
    patchPhoneStateRecord({ chartSettings: get().chartSettings });
  },

  removeIndicator: (id) => {
    set((state) => {
      const remaining = state.chartSettings.indicators.filter((item) => item.id !== id);
      const panels = state.chartSettings.panels.filter(
        (panel) => remaining.some((item) => item.panel === panel.id),
      );
      return { chartSettings: { ...state.chartSettings, indicators: remaining, panels } };
    });
    patchPhoneStateRecord({ chartSettings: get().chartSettings });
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
    patchPhoneStateRecord({ chartSettings: get().chartSettings });
  },

  addPriceAlert: (symbol, price) => {
    if (!Number.isFinite(price) || price <= 0) return null;
    const normalized = Math.round(price * 10_000) / 10_000;
    if (!Number.isFinite(normalized) || normalized <= 0) return null;
    const existing = get().priceAlerts.find((item) => item.symbol === symbol && item.price === normalized);
    if (existing) return existing;
    const alert: PhonePriceAlert = {
      id: `palert-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      symbol,
      price: normalized,
      createdAt: Date.now(),
    };
    set((state) => ({
      priceAlerts: [alert, ...state.priceAlerts],
    }));
    patchPhoneStateRecord({ priceAlerts: get().priceAlerts });
    return alert;
  },

  removePriceAlert: (id) => {
    set((state) => ({ priceAlerts: state.priceAlerts.filter((item) => item.id !== id) }));
    patchPhoneStateRecord({ priceAlerts: get().priceAlerts });
  },

  hydrateFromStorage: () => {
    usePhoneShellStore.getState().hydrateFromStorage();
    const persisted = readPersistedPhoneStockState();
    set({ chartSettings: persisted.chartSettings, priceAlerts: persisted.priceAlerts });
  },
}));
