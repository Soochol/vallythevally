import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { PHONE_STATE_STORAGE_KEY, usePhoneShellStore } from "../phone-shell/phoneState";
import {
  parseListSymbolsFromSearch,
  resolveStockListContext,
  stepStockListSymbol,
} from "./listNavigation";
import {
  cycleChartHeightTier,
  isStockSectionId,
  nextChartHeightTier,
  readPersistedPhoneStockState,
  usePhoneStockStore,
} from "./store";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key) {
      return data.get(key) ?? null;
    },
    key(index) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key) {
      data.delete(key);
    },
    setItem(key, value) {
      data.set(key, value);
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", createMemoryStorage());
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useUiStore.getState().setLastMinute("1m");
  usePhoneStockStore.getState().hydrateFromStorage();
  usePhoneStockStore.getState().setChartHeight("default");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("phone-stock store isolation and persistence", () => {
  test("initial defaults use 5m lastMinute and do not read UiPrefs.lastMinute", () => {
    expect(useUiStore.getState().prefs.lastMinute).toBe("1m");
    expect(usePhoneShellStore.getState().period).toBe("D");
    expect(usePhoneShellStore.getState().lastMinute).toBe("5m");
  });

  test("changing symbol, period, and indicators persists into unified vally.phone.state without mutating PC layout or UiPrefs.lastMinute", () => {
    const beforeLayout = structuredClone(useLayoutStore.getState().layout);
    const beforeLastMinute = useUiStore.getState().prefs.lastMinute;

    usePhoneShellStore.getState().setSymbol("000660");
    usePhoneShellStore.getState().setPeriod("15m");
    usePhoneStockStore.getState().toggleMaPeriod(20);
    usePhoneStockStore.getState().toggleIndicatorKind("rsi");

    expect(useLayoutStore.getState().layout).toEqual(beforeLayout);
    expect(useUiStore.getState().prefs.lastMinute).toBe(beforeLastMinute);
    expect(localStorage.getItem("vally.phone.stock")).toBeNull();
    expect(localStorage.getItem(PHONE_STATE_STORAGE_KEY)).not.toBeNull();

    const persisted = readPersistedPhoneStockState();
    expect(persisted.symbol).toBe("000660");
    expect(persisted.period).toBe("15m");
    expect(persisted.lastMinute).toBe("15m");
    expect(persisted.chartSettings.indicators.some((item) => item.spec.kind === "rsi")).toBe(true);
  });

  test("switching from minute to daily keeps lastMinute intact", () => {
    usePhoneShellStore.getState().setPeriod("30m");
    usePhoneShellStore.getState().setPeriod("D");

    expect(usePhoneShellStore.getState().period).toBe("D");
    expect(usePhoneShellStore.getState().lastMinute).toBe("30m");
    expect(readPersistedPhoneStockState().lastMinute).toBe("30m");
  });

  test("chart height tiers step and cycle across collapsed, default, expanded", () => {
    expect(nextChartHeightTier("default", "up")).toBe("collapsed");
    expect(nextChartHeightTier("collapsed", "up")).toBe("collapsed");
    expect(nextChartHeightTier("default", "down")).toBe("expanded");
    expect(nextChartHeightTier("expanded", "down")).toBe("expanded");

    expect(cycleChartHeightTier("default")).toBe("collapsed");
    expect(cycleChartHeightTier("collapsed")).toBe("expanded");
    expect(cycleChartHeightTier("expanded")).toBe("default");
  });

  test("section id guard accepts the five hub sections", () => {
    expect(isStockSectionId("book")).toBe(true);
    expect(isStockSectionId("trades")).toBe(true);
    expect(isStockSectionId("flow")).toBe(true);
    expect(isStockSectionId("info")).toBe(true);
    expect(isStockSectionId("community")).toBe(true);
    expect(isStockSectionId("orders")).toBe(false);
    expect(isStockSectionId(null)).toBe(false);
  });

  test("price alert lines preserve decimals, deduplicate, reject non-positive, and remove cleanly", () => {
    const created = usePhoneStockStore.getState().addPriceAlert("005930", 72_500);
    expect(created).not.toBeNull();
    usePhoneStockStore.getState().addPriceAlert("005930", 72_500);
    expect(usePhoneStockStore.getState().priceAlerts).toHaveLength(1);

    const fractional = usePhoneStockStore.getState().addPriceAlert("005930", 0.4);
    expect(fractional?.price).toBe(0.4);
    expect(usePhoneStockStore.getState().addPriceAlert("005930", 0)).toBeNull();
    expect(usePhoneStockStore.getState().addPriceAlert("005930", -1)).toBeNull();
    expect(readPersistedPhoneStockState().priceAlerts.map((item) => item.price)).toEqual([0.4, 72_500]);

    usePhoneStockStore.getState().removePriceAlert(created!.id);
    usePhoneStockStore.getState().removePriceAlert(fractional!.id);
    expect(usePhoneStockStore.getState().priceAlerts).toHaveLength(0);
  });

  test("corrupted localStorage indicators and panels are sanitized without crashing", () => {
    localStorage.setItem(
      "vally.phone.stock",
      JSON.stringify({
        symbol: "005930",
        period: "D",
        lastMinute: "5m",
        priceAlerts: [],
        chartSettings: {
          v: 2,
          style: "candle",
          scale: "normal",
          compare: [],
          indicators: [
            null,
            { id: "missing-spec" },
            { id: "bad-kind", spec: { kind: "nonexistent" }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
            { id: "orphan", spec: { kind: "rsi", period: 14, signal: null }, panel: "missing-panel", visible: true, style: { colors: ["ind-2"], width: 1 } },
            { id: "good-rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style: { colors: ["ind-2"], width: 1 } },
          ],
          panels: [null, { id: 123, stretch: "bad" }, { id: "p-rsi", stretch: 0.25 }, { id: "unused", stretch: 0.25 }],
        },
      }),
    );

    usePhoneStockStore.getState().hydrateFromStorage();
    expect(localStorage.getItem("vally.phone.stock")).toBeNull();
    expect(localStorage.getItem(PHONE_STATE_STORAGE_KEY)).not.toBeNull();
    const { chartSettings } = usePhoneStockStore.getState();
    expect(chartSettings.indicators.map((item) => item.id)).toEqual(["good-rsi"]);
    expect(chartSettings.panels.map((item) => item.id)).toEqual(["p-rsi"]);

    usePhoneStockStore.getState().toggleMaPeriod(20);
    usePhoneStockStore.getState().toggleIndicatorKind("rsi");
    expect(usePhoneStockStore.getState().chartSettings.indicators.some((item) => item.spec.kind === "ma")).toBe(true);
    expect(usePhoneStockStore.getState().chartSettings.indicators.some((item) => item.spec.kind === "rsi")).toBe(false);
  });

  test("F1: RMW 저장이 타 탭 변경·미하이드레이트 슬라이스·미지 키를 보존하고 clear 뒤 키를 부활시키지 않는다", () => {
    const externalAlerts = [{ id: "ext-1", symbol: "005930", price: 81_000, createdAt: 1_700_000_000_000 }];
    localStorage.setItem(
      PHONE_STATE_STORAGE_KEY,
      JSON.stringify({
        symbol: "000660",
        period: "15m",
        lastMinute: "15m",
        density: "compact",
        priceAlerts: externalAlerts,
        unknownExternalKey: "keep-me",
      }),
    );

    usePhoneShellStore.getState().hydrateFromStorage();
    usePhoneShellStore.getState().setSymbol("035420");
    const afterShellWrite = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(afterShellWrite.symbol).toBe("035420");
    expect(afterShellWrite.priceAlerts).toEqual(externalAlerts);
    expect(afterShellWrite.unknownExternalKey).toBe("keep-me");

    localStorage.setItem(
      PHONE_STATE_STORAGE_KEY,
      JSON.stringify({
        symbol: "005380",
        period: "W",
        lastMinute: "30m",
        density: "spacious",
        unknownExternalKey: "from-other-tab",
      }),
    );
    usePhoneStockStore.getState().addPriceAlert("005380", 250_000);
    const afterStockWrite = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(afterStockWrite.symbol).toBe("005380");
    expect(afterStockWrite.period).toBe("W");
    expect(afterStockWrite.unknownExternalKey).toBe("from-other-tab");
    expect(Array.isArray(afterStockWrite.priceAlerts)).toBe(true);

    localStorage.clear();
    usePhoneShellStore.getState().setDensity("normal");
    const afterClearWrite = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(afterClearWrite.density).toBe("normal");
    expect(afterClearWrite.priceAlerts).toBeUndefined();
    expect(afterClearWrite.chartSettings).toBeUndefined();
    expect(afterClearWrite.unknownExternalKey).toBeUndefined();
  });

  test("F21: 같은 스토어 내 변경 키만 패치해 타 탭의 형제 키 변경을 보존하고 clear 뒤 형제 키를 부활시키지 않는다", () => {
    usePhoneShellStore.getState().setSymbol("005930");
    usePhoneShellStore.getState().setPeriod("15m");
    usePhoneShellStore.getState().setDensity("compact");
    usePhoneStockStore.getState().setScale("log");
    usePhoneStockStore.getState().addPriceAlert("005930", 72_000);

    const externalAlerts = [{ id: "tab2-alert", symbol: "000660", price: 210_000, createdAt: 1_700_000_000_000 }];
    const externalRecord = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    localStorage.setItem(
      PHONE_STATE_STORAGE_KEY,
      JSON.stringify({
        ...externalRecord,
        density: "spacious",
        lastMinute: "30m",
        priceAlerts: externalAlerts,
      }),
    );

    usePhoneShellStore.getState().setSymbol("035420");
    const afterSymbol = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(afterSymbol.symbol).toBe("035420");
    expect(afterSymbol.density).toBe("spacious");
    expect(afterSymbol.lastMinute).toBe("30m");

    usePhoneStockStore.getState().setStyle("line");
    const afterStyle = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(afterStyle.priceAlerts).toEqual(externalAlerts);

    localStorage.clear();
    usePhoneShellStore.getState().setDensity("normal");
    const afterShellClear = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(Object.keys(afterShellClear)).toEqual(["density"]);

    localStorage.clear();
    usePhoneStockStore.getState().setScale("normal");
    const afterChartClear = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(Object.keys(afterChartClear)).toEqual(["chartSettings"]);
    expect(afterChartClear.priceAlerts).toBeUndefined();

    localStorage.clear();
    usePhoneStockStore.getState().addPriceAlert("035420", 220_000);
    const afterAlertClear = JSON.parse(localStorage.getItem(PHONE_STATE_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(Object.keys(afterAlertClear)).toEqual(["priceAlerts"]);
    expect(afterAlertClear.chartSettings).toBeUndefined();
  });
});

describe("list navigation context and stepping", () => {
  test("parses deduplicated list from query search and resolves swipe boundaries", () => {
    expect(parseListSymbolsFromSearch("?screen=stock&code=005930&list=005930,000660,005930,035420")).toEqual([
      "005930",
      "000660",
      "035420",
    ]);

    const first = resolveStockListContext(undefined, "?list=005930,000660,035420", "005930");
    expect(first.swipeEnabled).toBe(true);
    expect(first.positionLabel).toBe("1/3");
    expect(stepStockListSymbol(first, -1)).toBeNull();
    expect(stepStockListSymbol(first, 1)).toBe("000660");

    const single = resolveStockListContext(undefined, "?list=005930", "005930");
    expect(single.swipeEnabled).toBe(false);
    expect(stepStockListSymbol(single, 1)).toBeNull();

    const empty = resolveStockListContext(undefined, "?screen=stock&code=005930", "005930");
    expect(empty.swipeEnabled).toBe(false);
    expect(empty.positionLabel).toBeNull();
  });

  test("prefers shell stockContext listSymbols over query string", () => {
    const ctx = resolveStockListContext(["000660", "035420"], "?list=005930,000660", "000660");
    expect(ctx.symbols).toEqual(["000660", "035420"]);
    expect(ctx.positionLabel).toBe("1/2");
    expect(stepStockListSymbol(ctx, 1)).toBe("035420");
  });
});
