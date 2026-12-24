import type { Bar } from "../api/generated/Bar";
import { isHexColor, isPaletteColorToken, normalizeHex, type HexColor, type PaletteColorToken } from "../lib/colors";
import { kstDay } from "../lib/kst";
import type { LineWidth } from "./settings";
import type { ThemeTokens } from "./theme";

export const DAY_LEVEL_KEYS = [
  "todayOpen",
  "todayHigh",
  "todayLow",
  "prevOpen",
  "prevHigh",
  "prevLow",
  "prevBase",
] as const;

export type DayLevelKey = (typeof DAY_LEVEL_KEYS)[number];
export type DayLevelGroup = "today" | "prev";
export type DayLevelColor = PaletteColorToken | HexColor;
export type DayLevelDash = "solid" | "dashed" | "dotted";

export interface DayLevelLine {
  readonly on: boolean;
  readonly color: DayLevelColor;
  readonly width: LineWidth;
  readonly dash: DayLevelDash;
}

export interface DayLevelsSettings {
  readonly lines: Readonly<Record<DayLevelKey, DayLevelLine>>;
  readonly showAxisLabels: boolean;
  readonly fitToScale: boolean;
}

export interface DayLevelMeta {
  readonly key: DayLevelKey;
  readonly group: DayLevelGroup;
  readonly shortLabel: string;
  readonly chartLabel: string;
  readonly compactLabel: string;
  readonly defaultLine: DayLevelLine;
}

export const DAY_LEVEL_META: readonly DayLevelMeta[] = [
  { key: "todayOpen", group: "today", shortLabel: "시가", chartLabel: "당일 시", compactLabel: "시", defaultLine: { on: false, color: "pal-gray-6", width: 1, dash: "solid" } },
  { key: "todayHigh", group: "today", shortLabel: "고가", chartLabel: "당일 고", compactLabel: "고", defaultLine: { on: false, color: "pal-gray-6", width: 1, dash: "solid" } },
  { key: "todayLow", group: "today", shortLabel: "저가", chartLabel: "당일 저", compactLabel: "저", defaultLine: { on: false, color: "pal-gray-6", width: 1, dash: "solid" } },
  { key: "prevOpen", group: "prev", shortLabel: "시가", chartLabel: "전일 시", compactLabel: "시", defaultLine: { on: false, color: "pal-gray-6", width: 1, dash: "dashed" } },
  { key: "prevHigh", group: "prev", shortLabel: "고가", chartLabel: "전일 고", compactLabel: "고", defaultLine: { on: false, color: "pal-gray-6", width: 1, dash: "dashed" } },
  { key: "prevLow", group: "prev", shortLabel: "저가", chartLabel: "전일 저", compactLabel: "저", defaultLine: { on: false, color: "pal-gray-6", width: 1, dash: "dashed" } },
  { key: "prevBase", group: "prev", shortLabel: "기준가", chartLabel: "기준가", compactLabel: "기준가", defaultLine: { on: false, color: "pal-gray-4", width: 1, dash: "dotted" } },
];

export const DEFAULT_DAY_LEVELS: DayLevelsSettings = {
  lines: Object.fromEntries(
    DAY_LEVEL_META.map((meta) => [meta.key, { ...meta.defaultLine }]),
  ) as Record<DayLevelKey, DayLevelLine>,
  showAxisLabels: false,
  fitToScale: false,
};

export type DayLevelPrices = Readonly<Record<DayLevelKey, number | null>>;

export const EMPTY_DAY_LEVEL_PRICES: DayLevelPrices = {
  todayOpen: null,
  todayHigh: null,
  todayLow: null,
  prevOpen: null,
  prevHigh: null,
  prevLow: null,
  prevBase: null,
};

export interface RenderedDayLevelLine {
  readonly key: DayLevelKey;
  readonly price: number;
  readonly color: string;
  readonly width: LineWidth;
  readonly dash: DayLevelDash;
  readonly label: string;
}

export interface RenderedDayLevelLabel {
  readonly price: number;
  readonly text: string;
  readonly color: string;
}

export interface RenderedDayLevels {
  readonly lines: readonly RenderedDayLevelLine[];
  readonly labels: readonly RenderedDayLevelLabel[];
}

export const EMPTY_RENDERED_DAY_LEVELS: RenderedDayLevels = {
  lines: [],
  labels: [],
};

const DAY_LEVEL_WIDTHS = [1, 2, 3, 4, 5] as const satisfies readonly LineWidth[];
const DAY_LEVEL_DASHES = ["solid", "dashed", "dotted"] as const satisfies readonly DayLevelDash[];
const ROOT_KEYS = ["lines", "showAxisLabels", "fitToScale"] as const;
const LINE_KEYS = ["on", "color", "width", "dash"] as const;

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

const hasExactKeys = (obj: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Object.keys(obj);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(obj, key));
};

export const isDayLevelWidth = (x: unknown): x is LineWidth =>
  (DAY_LEVEL_WIDTHS as readonly unknown[]).includes(x);

export const isDayLevelColor = (x: unknown): x is DayLevelColor =>
  isPaletteColorToken(x) || isHexColor(x);

export const isDayLevelDash = (x: unknown): x is DayLevelDash =>
  (DAY_LEVEL_DASHES as readonly unknown[]).includes(x);

function readDayLevelLine(raw: unknown): DayLevelLine | null {
  if (!isRecord(raw) || !hasExactKeys(raw, LINE_KEYS)) return null;
  if (typeof raw.on !== "boolean" || !isDayLevelColor(raw.color) || !isDayLevelWidth(raw.width) || !isDayLevelDash(raw.dash)) {
    return null;
  }
  const color: DayLevelColor = isPaletteColorToken(raw.color) ? raw.color : (normalizeHex(raw.color) ?? raw.color);
  return { on: raw.on, color, width: raw.width, dash: raw.dash };
}

export function readDayLevels(raw: unknown): DayLevelsSettings | null {
  if (!isRecord(raw) || !hasExactKeys(raw, ROOT_KEYS)) return null;
  if (typeof raw.showAxisLabels !== "boolean" || typeof raw.fitToScale !== "boolean") return null;
  if (!isRecord(raw.lines) || !hasExactKeys(raw.lines, DAY_LEVEL_KEYS)) return null;
  const lines = {} as Record<DayLevelKey, DayLevelLine>;
  for (const key of DAY_LEVEL_KEYS) {
    const parsed = readDayLevelLine(raw.lines[key]);
    if (parsed === null) return null;
    lines[key] = parsed;
  }
  return {
    lines,
    showAxisLabels: raw.showAxisLabels,
    fitToScale: raw.fitToScale,
  };
}

export function sameDayLevels(a: DayLevelsSettings, b: DayLevelsSettings): boolean {
  if (a === b) return true;
  if (a.showAxisLabels !== b.showAxisLabels || a.fitToScale !== b.fitToScale) return false;
  for (const key of DAY_LEVEL_KEYS) {
    const lineA = a.lines[key];
    const lineB = b.lines[key];
    if (lineA === lineB) continue;
    if (
      lineA.on !== lineB.on
      || lineA.color !== lineB.color
      || lineA.width !== lineB.width
      || lineA.dash !== lineB.dash
    ) {
      return false;
    }
  }
  return true;
}

export function anyDayLevelOn(s: DayLevelsSettings): boolean {
  return DAY_LEVEL_KEYS.some((key) => s.lines[key].on);
}

export function resolveDayLevelColor(color: DayLevelColor, tokens: Pick<ThemeTokens, "pal">): string {
  return isPaletteColorToken(color) ? tokens.pal[color] : color;
}

const positivePrice = (value: number | null | undefined): number | null =>
  value !== null && value !== undefined && Number.isFinite(value) && value > 0 ? value : null;

export function extractDayLevelPrices(
  daily: { readonly bars: readonly Bar[]; readonly current: Bar | null },
  options: {
    readonly todayDay: number;
    readonly basePrice: number | null;
    readonly isIndex: boolean;
    readonly dailyIsKrxRegular: boolean;
  },
): DayLevelPrices {
  let todayBar: Bar | null = null;
  let prevBar: Bar | null = null;
  if (daily.current !== null) {
    todayBar = daily.current;
    const currentDay = kstDay(daily.current.t);
    for (let i = daily.bars.length - 1; i >= 0; i -= 1) {
      const candidate = daily.bars[i]!;
      if (kstDay(candidate.t) < currentDay) {
        prevBar = candidate;
        break;
      }
    }
  } else {
    const last = daily.bars.at(-1) ?? null;
    if (last !== null && kstDay(last.t) === options.todayDay) {
      todayBar = last;
      prevBar = daily.bars.at(-2) ?? null;
    } else {
      todayBar = null;
      prevBar = last;
    }
  }
  const prevBase = options.isIndex
    ? positivePrice(prevBar?.c)
    : positivePrice(options.basePrice) ?? (options.dailyIsKrxRegular ? positivePrice(prevBar?.c) : null);
  return {
    todayOpen: positivePrice(todayBar?.o),
    todayHigh: positivePrice(todayBar?.h),
    todayLow: positivePrice(todayBar?.l),
    prevOpen: positivePrice(prevBar?.o),
    prevHigh: positivePrice(prevBar?.h),
    prevLow: positivePrice(prevBar?.l),
    prevBase,
  };
}

export function mergeTodayOhl(
  base: DayLevelPrices,
  incoming: Pick<DayLevelPrices, "todayOpen" | "todayHigh" | "todayLow">,
): DayLevelPrices {
  const open = positivePrice(incoming.todayOpen);
  const high = positivePrice(incoming.todayHigh);
  const low = positivePrice(incoming.todayLow);
  const todayOpen = base.todayOpen ?? open;
  const todayHigh = high === null ? base.todayHigh : base.todayHigh === null ? high : Math.max(base.todayHigh, high);
  const todayLow = low === null ? base.todayLow : base.todayLow === null ? low : Math.min(base.todayLow, low);
  if (todayOpen === base.todayOpen && todayHigh === base.todayHigh && todayLow === base.todayLow) {
    return base;
  }
  return { ...base, todayOpen, todayHigh, todayLow };
}

export function foldIntradayBarIntoDayPrices(
  prices: DayLevelPrices,
  bar: Bar,
  todayDay: number,
): DayLevelPrices {
  if (kstDay(bar.t) !== todayDay) return prices;
  return mergeTodayOhl(prices, { todayOpen: bar.o, todayHigh: bar.h, todayLow: bar.l });
}

export function buildRenderedDayLevels(
  settings: DayLevelsSettings,
  prices: DayLevelPrices,
  tokens: Pick<ThemeTokens, "pal">,
): RenderedDayLevels {
  const lines: RenderedDayLevelLine[] = [];
  const labelMap = new Map<number, { price: number; text: string; color: string; lastGroup: DayLevelGroup | null }>();
  for (const meta of DAY_LEVEL_META) {
    const line = settings.lines[meta.key];
    const price = prices[meta.key];
    if (!line.on || price === null || !Number.isFinite(price) || price <= 0) continue;
    const color = resolveDayLevelColor(line.color, tokens);
    lines.push({
      key: meta.key,
      price,
      color,
      width: line.width,
      dash: line.dash,
      label: meta.chartLabel,
    });
    const existing = labelMap.get(price);
    const nextGroup: DayLevelGroup | null = meta.key === "prevBase" ? null : meta.group;
    if (existing === undefined) {
      labelMap.set(price, { price, text: meta.chartLabel, color, lastGroup: nextGroup });
    } else {
      const suffix = meta.key !== "prevBase" && meta.group === existing.lastGroup
        ? meta.compactLabel
        : meta.chartLabel;
      existing.text += `·${suffix}`;
      existing.lastGroup = nextGroup;
    }
  }
  const labels: RenderedDayLevelLabel[] = [...labelMap.values()].map(({ price, text, color }) => ({
    price,
    text,
    color,
  }));
  return { lines, labels };
}
