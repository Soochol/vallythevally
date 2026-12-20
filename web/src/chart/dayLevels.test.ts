import { describe, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import { normalizeHex, PALETTE_HEX } from "../lib/colors";
import { kstDay } from "../lib/kst";
import {
  anyDayLevelOn,
  buildRenderedDayLevels,
  DAY_LEVEL_KEYS,
  DAY_LEVEL_META,
  DEFAULT_DAY_LEVELS,
  EMPTY_DAY_LEVEL_PRICES,
  extractDayLevelPrices,
  foldIntradayBarIntoDayPrices,
  isDayLevelColor,
  isDayLevelDash,
  readDayLevels,
  resolveDayLevelColor,
  sameDayLevels,
  type DayLevelsSettings,
} from "./dayLevels";
import { parseChartSettings, samePeriodSettings, sanitizeChartSettings, SAVED_CHART_BASE_SETTINGS } from "./settings";

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;

const bar = (iso: string, o: number, h: number, l: number, c: number): Bar => ({
  t: kst(iso),
  o,
  h,
  l,
  c,
  v: 100,
});

const withLines = (
  patch: Partial<Record<(typeof DAY_LEVEL_KEYS)[number], Partial<DayLevelsSettings["lines"]["todayOpen"]>>>,
  extra: Partial<Pick<DayLevelsSettings, "showAxisLabels" | "fitToScale">> = {},
): DayLevelsSettings => {
  const lines = { ...DEFAULT_DAY_LEVELS.lines };
  for (const key of DAY_LEVEL_KEYS) {
    if (patch[key]) lines[key] = { ...lines[key], ...patch[key] };
  }
  return { ...DEFAULT_DAY_LEVELS, ...extra, lines };
};

describe("dayLevels defaults and schema validation", () => {
  test("DEFAULT_DAY_LEVELS starts with all 7 lines off and expected initial styles", () => {
    expect(DAY_LEVEL_KEYS).toEqual(["todayOpen", "todayHigh", "todayLow", "prevOpen", "prevHigh", "prevLow", "prevBase"]);
    expect(DAY_LEVEL_META).toHaveLength(7);
    expect(anyDayLevelOn(DEFAULT_DAY_LEVELS)).toBe(false);
    expect(DEFAULT_DAY_LEVELS.showAxisLabels).toBe(false);
    expect(DEFAULT_DAY_LEVELS.fitToScale).toBe(false);
    for (const key of ["todayOpen", "todayHigh", "todayLow"] as const) {
      expect(DEFAULT_DAY_LEVELS.lines[key]).toEqual({ on: false, color: "pal-gray-6", width: 1, dash: "solid" });
    }
    for (const key of ["prevOpen", "prevHigh", "prevLow"] as const) {
      expect(DEFAULT_DAY_LEVELS.lines[key]).toEqual({ on: false, color: "pal-gray-6", width: 1, dash: "dashed" });
    }
    expect(DEFAULT_DAY_LEVELS.lines.prevBase).toEqual({ on: false, color: "pal-gray-4", width: 1, dash: "dotted" });
  });

  test("readDayLevels parses valid palette tokens and normalizes lowercase 6-digit hex", () => {
    const raw = {
      ...DEFAULT_DAY_LEVELS,
      showAxisLabels: true,
      fitToScale: true,
      lines: {
        ...DEFAULT_DAY_LEVELS.lines,
        todayHigh: { on: true, color: "pal-orange-base", width: 2, dash: "solid" },
        prevBase: { on: true, color: "#ab12cd", width: 5, dash: "dotted" },
      },
    };
    const parsed = readDayLevels(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.lines.todayHigh).toEqual({ on: true, color: "pal-orange-base", width: 2, dash: "solid" });
    expect(parsed!.lines.prevBase).toEqual({ on: true, color: "#AB12CD", width: 5, dash: "dotted" });
    expect(parsed!.showAxisLabels).toBe(true);
    expect(parsed!.fitToScale).toBe(true);
    expect(anyDayLevelOn(parsed!)).toBe(true);
  });

  test.each([
    ["null", null],
    ["extra root field", { ...DEFAULT_DAY_LEVELS, extra: true }],
    ["missing showAxisLabels", { lines: DEFAULT_DAY_LEVELS.lines, fitToScale: false }],
    ["missing line key", { ...DEFAULT_DAY_LEVELS, lines: { ...DEFAULT_DAY_LEVELS.lines, prevBase: undefined } }],
    ["extra line key", { ...DEFAULT_DAY_LEVELS, lines: { ...DEFAULT_DAY_LEVELS.lines, todayClose: DEFAULT_DAY_LEVELS.lines.todayOpen } }],
    ["extra field on line", { ...DEFAULT_DAY_LEVELS, lines: { ...DEFAULT_DAY_LEVELS.lines, todayOpen: { ...DEFAULT_DAY_LEVELS.lines.todayOpen, extra: 1 } } }],
    ["3-digit hex", { ...DEFAULT_DAY_LEVELS, lines: { ...DEFAULT_DAY_LEVELS.lines, todayOpen: { on: true, color: "#fff", width: 1, dash: "solid" } } }],
    ["non-palette indicator token", { ...DEFAULT_DAY_LEVELS, lines: { ...DEFAULT_DAY_LEVELS.lines, todayOpen: { on: true, color: "ind-1", width: 1, dash: "solid" } } }],
    ["width out of range", { ...DEFAULT_DAY_LEVELS, lines: { ...DEFAULT_DAY_LEVELS.lines, todayOpen: { on: true, color: "pal-gray-6", width: 6, dash: "solid" } } }],
    ["invalid dash", { ...DEFAULT_DAY_LEVELS, lines: { ...DEFAULT_DAY_LEVELS.lines, todayOpen: { on: true, color: "pal-gray-6", width: 1, dash: "double" } } }],
    ["non-boolean on", { ...DEFAULT_DAY_LEVELS, lines: { ...DEFAULT_DAY_LEVELS.lines, todayOpen: { on: "true", color: "pal-gray-6", width: 1, dash: "solid" } } }],
    ["non-boolean fitToScale", { ...DEFAULT_DAY_LEVELS, fitToScale: 1 }],
  ])("readDayLevels rejects %s", (_, raw) => {
    expect(readDayLevels(raw)).toBeNull();
  });

  test("type guards and equality checks behave strictly", () => {
    expect(isDayLevelColor("pal-gray-6")).toBe(true);
    expect(isDayLevelColor("#112233")).toBe(true);
    expect(isDayLevelColor("ind-1")).toBe(false);
    expect(isDayLevelColor("#123")).toBe(false);
    expect(isDayLevelDash("solid")).toBe(true);
    expect(isDayLevelDash("dashed")).toBe(true);
    expect(isDayLevelDash("dotted")).toBe(true);
    expect(isDayLevelDash("dashdot")).toBe(false);

    const a = withLines({ todayOpen: { on: true } });
    const b = withLines({ todayOpen: { on: true } });
    const c = withLines({ todayOpen: { on: true, width: 2 } });
    expect(sameDayLevels(a, b)).toBe(true);
    expect(sameDayLevels(a, c)).toBe(false);
    expect(sameDayLevels(a, { ...a, showAxisLabels: true })).toBe(false);
    expect(sameDayLevels(a, { ...a, fitToScale: true })).toBe(false);
  });

  test("resolveDayLevelColor follows theme for palette tokens and keeps custom hex fixed", () => {
    const darkTokens = { pal: PALETTE_HEX.dark };
    const lightTokens = { pal: PALETTE_HEX.light };
    expect(resolveDayLevelColor("pal-orange-base", darkTokens)).toBe(PALETTE_HEX.dark["pal-orange-base"]);
    expect(resolveDayLevelColor("pal-orange-base", lightTokens)).toBe(PALETTE_HEX.light["pal-orange-base"]);
    expect(resolveDayLevelColor("pal-orange-base", darkTokens)).not.toBe(resolveDayLevelColor("pal-orange-base", lightTokens));

    const custom = normalizeHex("#123456")!;
    expect(resolveDayLevelColor(custom, darkTokens)).toBe("#123456");
    expect(resolveDayLevelColor(custom, lightTokens)).toBe("#123456");
  });
});

describe("extractDayLevelPrices and foldIntradayBarIntoDayPrices", () => {
  const prevDay = bar("2026-12-18T00:00:00", 69_900, 71_600, 69_500, 71_200);
  const todayBar = bar("2026-12-19T00:00:00", 71_300, 72_400, 70_800, 72_100);
  const todayDay = kstDay(todayBar.t);

  test("extracts today from daily.current and prev from strictly earlier daily bar", () => {
    const prices = extractDayLevelPrices(
      { bars: [prevDay, todayBar], current: bar("2026-12-19T00:00:00", 71_300, 72_500, 70_700, 72_200) },
      { todayDay, basePrice: 71_100, isIndex: false, dailyIsKrxRegular: false },
    );
    expect(prices).toEqual({
      todayOpen: 71_300,
      todayHigh: 72_500,
      todayLow: 70_700,
      prevOpen: 69_900,
      prevHigh: 71_600,
      prevLow: 69_500,
      prevBase: 71_100,
    });
  });

  test("when daily.current is null and last bar is today, splits today and prev", () => {
    const prices = extractDayLevelPrices(
      { bars: [prevDay, todayBar], current: null },
      { todayDay, basePrice: 71_100, isIndex: false, dailyIsKrxRegular: false },
    );
    expect(prices).toEqual({
      todayOpen: 71_300,
      todayHigh: 72_400,
      todayLow: 70_800,
      prevOpen: 69_900,
      prevHigh: 71_600,
      prevLow: 69_500,
      prevBase: 71_100,
    });
  });

  test("before first trade today, omits today levels and uses last bar as prev", () => {
    const prices = extractDayLevelPrices(
      { bars: [prevDay], current: null },
      { todayDay, basePrice: 71_100, isIndex: false, dailyIsKrxRegular: false },
    );
    expect(prices).toEqual({
      todayOpen: null,
      todayHigh: null,
      todayLow: null,
      prevOpen: 69_900,
      prevHigh: 71_600,
      prevLow: 69_500,
      prevBase: 71_100,
    });
  });

  test("prevBase uses prevBar.c for index, basePrice for stock, and falls back only when dailyIsKrxRegular", () => {
    const indexPrices = extractDayLevelPrices(
      { bars: [prevDay, todayBar], current: null },
      { todayDay, basePrice: 99_999, isIndex: true, dailyIsKrxRegular: false },
    );
    expect(indexPrices.prevBase).toBe(71_200);

    const krxFallback = extractDayLevelPrices(
      { bars: [prevDay, todayBar], current: null },
      { todayDay, basePrice: null, isIndex: false, dailyIsKrxRegular: true },
    );
    expect(krxFallback.prevBase).toBe(71_200);

    const nxtNoFallback = extractDayLevelPrices(
      { bars: [prevDay, todayBar], current: null },
      { todayDay, basePrice: null, isIndex: false, dailyIsKrxRegular: false },
    );
    expect(nxtNoFallback.prevBase).toBeNull();
  });

  test("foldIntradayBarIntoDayPrices folds only same-day bars and preserves reference when unchanged", () => {
    const initial = { ...EMPTY_DAY_LEVEL_PRICES };
    const yesterdayBar = bar("2026-12-18T15:29:00", 71_000, 71_100, 70_900, 71_050);
    expect(foldIntradayBarIntoDayPrices(initial, yesterdayBar, todayDay)).toBe(initial);

    const first = foldIntradayBarIntoDayPrices(initial, bar("2026-12-19T09:00:00", 71_300, 71_500, 71_200, 71_400), todayDay);
    expect(first).toMatchObject({ todayOpen: 71_300, todayHigh: 71_500, todayLow: 71_200 });

    const inside = foldIntradayBarIntoDayPrices(first, bar("2026-12-19T09:01:00", 71_400, 71_450, 71_250, 71_350), todayDay);
    expect(inside).toBe(first);

    const wider = foldIntradayBarIntoDayPrices(first, bar("2026-12-19T09:02:00", 71_350, 72_000, 71_000, 71_800), todayDay);
    expect(wider).toMatchObject({ todayOpen: 71_300, todayHigh: 72_000, todayLow: 71_000 });
  });
});

describe("buildRenderedDayLevels", () => {
  const darkTokens = { pal: PALETTE_HEX.dark };

  test("filters enabled positive prices in canonical key order and merges equal-price labels", () => {
    const settings = withLines({
      todayOpen: { on: true, color: "pal-orange-base", width: 2 },
      todayHigh: { on: true, color: "pal-red-base" },
      todayLow: { on: true, color: "pal-sky-base" },
      prevOpen: { on: true, color: "pal-green-base" },
      prevHigh: { on: true, color: "pal-yellow-base" },
      prevLow: { on: true, color: "pal-blue-base" },
      prevBase: { on: true, color: "pal-purple-base" },
    });

    const rendered = buildRenderedDayLevels(
      settings,
      {
        todayOpen: 71_000,
        todayHigh: 72_000,
        todayLow: 71_000,
        prevOpen: 70_000,
        prevHigh: 72_000,
        prevLow: 70_000,
        prevBase: 71_000,
      },
      darkTokens,
    );

    expect(rendered.lines.map((line) => line.key)).toEqual([
      "todayOpen",
      "todayHigh",
      "todayLow",
      "prevOpen",
      "prevHigh",
      "prevLow",
      "prevBase",
    ]);
    expect(rendered.labels).toEqual([
      { price: 71_000, text: "당일 시·저·기준가", color: PALETTE_HEX.dark["pal-orange-base"] },
      { price: 72_000, text: "당일 고·전일 고", color: PALETTE_HEX.dark["pal-red-base"] },
      { price: 70_000, text: "전일 시·저", color: PALETTE_HEX.dark["pal-green-base"] },
    ]);
  });

  test("merges prevHigh and prevBase without stripping 기준가", () => {
    const settings = withLines({
      prevHigh: { on: true, color: "pal-yellow-base" },
      prevBase: { on: true, color: "pal-purple-base" },
    });
    const rendered = buildRenderedDayLevels(
      settings,
      { ...EMPTY_DAY_LEVEL_PRICES, prevHigh: 71_100, prevBase: 71_100 },
      darkTokens,
    );
    expect(rendered.labels).toEqual([
      { price: 71_100, text: "전일 고·기준가", color: PALETTE_HEX.dark["pal-yellow-base"] },
    ]);
  });
});

describe("settings integration", () => {
  test("missing dayLevels defaults to DEFAULT_DAY_LEVELS and invalid dayLevels is rejected or sanitized", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { dayLevels: _omit, ...legacy } = SAVED_CHART_BASE_SETTINGS;
    expect(parseChartSettings(legacy).dayLevels).toEqual(DEFAULT_DAY_LEVELS);

    const custom = withLines({ todayHigh: { on: true, color: "pal-red-base", width: 3 } }, { showAxisLabels: true });
    const roundTrip = parseChartSettings({ ...SAVED_CHART_BASE_SETTINGS, dayLevels: custom });
    expect(roundTrip.dayLevels).toEqual(custom);
    expect(samePeriodSettings({ ...SAVED_CHART_BASE_SETTINGS }, { ...SAVED_CHART_BASE_SETTINGS, dayLevels: custom })).toBe(false);

    const broken = { ...SAVED_CHART_BASE_SETTINGS, dayLevels: { lines: {}, showAxisLabels: false, fitToScale: false } };
    expect(parseChartSettings(broken).dayLevels).toEqual(DEFAULT_DAY_LEVELS);
    expect(warn).toHaveBeenCalledOnce();
    expect(sanitizeChartSettings(broken).dayLevels).toEqual(DEFAULT_DAY_LEVELS);
    warn.mockRestore();
  });
});
