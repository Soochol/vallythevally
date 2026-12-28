import type { PriceFormatCustom } from "lightweight-charts";
import type { FinancialMetric } from "../api/generated/FinancialMetric";
import { MINUS } from "../lib/format";

export type AxisUnit = "price" | "index" | "number" | "volume" | "KRW" | "millionWon" | "eok" | "shares" | "%" | "원/주" | "분" | "배" | { currency: string };
export interface AxisGeometry {
  toCoordinate(value: number): number | null;
  lastCoordinates(): number[];
  fontSize?(): number;
  width?(): number;
  formatted?(): void;
  failed?(error: unknown): void;
}

const KOREAN = [[1e12, "조"], [1e8, "억"], [1e4, "만"]] as const;
const INTERNATIONAL = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]] as const;
const COUNT_COMPACT_FROM = 1e4;
const WHOLE_NUMBER_FROM = 100;
const EXTREME_THRESHOLD = 1e15;
const EXTREME_KRW_THRESHOLD = 1e18;
const groupedUnit = (unit: AxisUnit) => unit === "price" || unit === "index";
const countUnit = (unit: AxisUnit) => unit === "volume" || unit === "shares" || unit === "number";
const countScale = (v: number) => v >= COUNT_COMPACT_FROM ? KOREAN.find(([scale]) => v >= scale) : undefined;
const fullDigits = (v: number, digits: number) => v >= WHOLE_NUMBER_FROM ? 0 : digits;
const wonPer = (unit: AxisUnit) => unit === "eok" ? 1e8 : unit === "millionWon" ? 1e6 : null;
const numberFormats = new Map<number, Intl.NumberFormat>();
function numberText(value: number, digits: number, grouped: boolean, fixed = false): string {
  const key = digits + (grouped ? 100 : 0) + (fixed ? 1000 : 0);
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat("en-US", {
      useGrouping: grouped,
      maximumFractionDigits: digits,
      ...(fixed ? { minimumFractionDigits: digits } : {}),
    });
    numberFormats.set(key, format);
  }
  return format.format(value);
}
const suffix = (unit: AxisUnit) => typeof unit === "object" ? unit.currency : unit === "%" || unit === "원/주" || unit === "분" || unit === "배" ? unit : "";
const signed = (value: number, text: string) => `${value < 0 ? MINUS : ""}${text}`;
const scientific = (value: number, digits: number) => signed(value, Math.abs(value).toExponential(digits).replace("e+", "e"));
const isExtreme = (value: number, unit: AxisUnit) => Math.abs(value) >= (unit === "KRW" ? EXTREME_KRW_THRESHOLD : EXTREME_THRESHOLD);
const hasLongCurrency = (unit: AxisUnit) => typeof unit === "object" && (unit.currency.length > 4 || /[^\x20-\x7E]/.test(unit.currency));

export function financialAxisUnit(metric: FinancialMetric, currency: string | null): AxisUnit {
  if (metric === "owner_roe" || metric === "debt_ratio") return "%";
  if (metric === "dps") return "원/주";
  return currency === "KRW" ? "KRW" : { currency: currency ?? "?" };
}

export function formatAxisValue(value: number, unit: AxisUnit, precision?: number): string {
  if (!Number.isFinite(value)) return "—";
  const won = wonPer(unit);
  if (won !== null) return formatAxisValue(value * won, "KRW", precision);
  const v = Math.abs(value);
  if (groupedUnit(unit)) return signed(value, numberText(v, unit === "price" ? 0 : fullDigits(v, precision ?? 2), true));
  if (countUnit(unit)) {
    const scale = countScale(v);
    const scaled = scale ? v / scale[0] : v;
    const digits = scale ? precision ?? (scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2) : unit === "number" ? fullDigits(v, precision ?? 2) : 0;
    return countLabel(value, scale, digits);
  }
  const compactFrom = unit === "원/주" || unit === "분" || unit === "배" ? COUNT_COMPACT_FROM : 0;
  const compact = v >= compactFrom ? (unit === "KRW" ? KOREAN : INTERNATIONAL).find(([scale]) => v >= scale) : undefined;
  if (compact) {
    const [scale, label] = compact;
    const scaled = v / scale;
    const digits = precision ?? (label === "만" || scaled >= 100 ? 0 : label === "조" ? 1 : 2);
    return signed(value, `${numberText(scaled, digits, true)}${label}${suffix(unit)}`);
  }
  const baseDigits =
    unit === "배"
      ? (v > 0 && v < 0.01 ? (v < 0.001 ? 4 : 3) : fullDigits(v, 2))
      : unit === "원/주" || unit === "KRW"
        ? 0
        : unit === "분"
          ? 1
          : 2;
  const digits = precision ?? baseDigits;
  const shownDigits = unit === "원/주" || unit === "분" ? fullDigits(v, digits) : digits;
  return signed(value, numberText(v, shownDigits, true, unit === "배" && shownDigits > 0) + suffix(unit));
}

function countLabel(value: number, scale: (typeof KOREAN)[number] | undefined, digits: number): string {
  if (!Number.isFinite(value)) return "—";
  const v = Math.abs(value);
  if (v === 0) return "0";
  return signed(value, scale ? `${numberText(v / scale[0], digits, true)}${scale[1]}` : numberText(v, digits, true));
}

const MAX_DISTINCT_PRECISION = 2;

function dedupeTicks(labels: string[]): string[] {
  const seen = new Set<string>();
  return labels.map((label) => {
    if (seen.has(label)) return "";
    seen.add(label);
    return label;
  });
}

const writtenExactly = (value: number, digits: number) => Math.abs(value - Number(value.toFixed(digits))) < 1e-6;

function wholeNumberTicks(values: number[], label: (value: number) => string): string[] {
  const exact = values.map((value) => writtenExactly(value, 0));
  const anyExact = exact.some(Boolean);
  return dedupeTicks(values.map((value, i) => exact[i] || !anyExact ? label(value) : ""));
}

const MAX_COUNT_DIGITS = 3;
const PLAIN_COUNT_BELOW = 1e7;

function exactCountScale(values: number[], largest: number) {
  const natural = countScale(largest);
  if (!natural) return undefined;
  const exactIn = (size: number, digits: number) => values.every((value) => writtenExactly(value / size, digits));
  const exact = KOREAN.find(([size]) => size <= natural[0] && exactIn(size, MAX_COUNT_DIGITS));
  return exact ?? (largest < PLAIN_COUNT_BELOW && exactIn(1, 0) ? undefined : natural);
}

function countTicks(values: number[], unit: AxisUnit): string[] | null {
  const finite = values.filter(Number.isFinite);
  if (finite.some((value) => isExtreme(value, "volume"))) return null;
  const largest = Math.max(0, ...finite.map(Math.abs));
  const scale = exactCountScale(finite, largest);
  if (!scale && (unit !== "number" || largest >= WHOLE_NUMBER_FROM)) return wholeNumberTicks(values, (value) => countLabel(value, undefined, 0));
  let best: string[] = [];
  let distinct = 0;
  for (let digits = 0; digits <= MAX_COUNT_DIGITS; digits++) {
    const labels = values.map((value) => countLabel(value, scale, digits));
    const count = new Set(labels).size;
    const exact = digits === MAX_COUNT_DIGITS || finite.every((value) => writtenExactly(scale ? value / scale[0] : value, digits));
    if (count === values.length && exact) return labels;
    if (count > distinct) {
      best = labels;
      distinct = count;
    }
  }
  return dedupeTicks(best);
}

export function fitAxisValue(value: number, unit: AxisUnit, fits: (text: string) => boolean = () => true): string {
  if (!Number.isFinite(value)) return "—";
  if (isExtreme(value, unit)) {
    const withUnit = `${scientific(value, 0)}${suffix(unit)}`;
    return fits(withUnit) ? withUnit : scientific(value, 0);
  }
  const text = formatAxisValue(value, unit);
  if (groupedUnit(unit) && !fits(text)) return formatAxisValue(value, "number");
  if (hasLongCurrency(unit) && !fits(text)) return scientific(value, 0);
  return text;
}

export function distinctAxisTicks(values: number[], unit: AxisUnit, fits: (text: string) => boolean = () => true): string[] {
  const won = wonPer(unit);
  if (won !== null) return distinctAxisTicks(values.map((value) => value * won), "KRW", fits);
  if (countUnit(unit)) {
    const common = countTicks(values, unit);
    if (common) return common;
  }
  if (groupedUnit(unit) && !values.some((value) => isExtreme(value, unit))) {
    const labels = values.map((value) => formatAxisValue(value, unit));
    if (!labels.every(fits)) return distinctAxisTicks(values, "number");
    if (unit === "price") return dedupeTicks(labels);
    if (unit === "index" && values.some((value) => Math.abs(value) >= WHOLE_NUMBER_FROM)) return wholeNumberTicks(values, (value) => formatAxisValue(value, unit));
  }
  const defaults = values.map((value) => fitAxisValue(value, unit, fits));
  let best = defaults;
  let distinct = new Set(defaults).size;
  if (distinct === values.length) return defaults;
  if (!hasLongCurrency(unit) && !values.some((value) => Number.isFinite(value) && isExtreme(value, unit))) {
    for (let precision = 0; precision <= MAX_DISTINCT_PRECISION; precision++) {
      const labels = values.map((value) => formatAxisValue(value, unit, precision));
      const count = new Set(labels).size;
      if (count === values.length) return labels;
      if (count > distinct) {
        best = labels;
        distinct = count;
      }
    }
  }
  return dedupeTicks(best);
}

export function formatAxisTicks(values: number[], labels: string[], geometry: AxisGeometry | undefined, fontSize: number): string[] {
  if (!geometry) return labels;
  const last = geometry.lastCoordinates().filter(Number.isFinite);
  if (last.length === 0) return labels;
  const distances = values.map((value) => {
    const y = geometry.toCoordinate(value);
    return y === null ? Infinity : Math.min(...last.map((coordinate) => Math.abs(y - coordinate)));
  });
  const clearance = fontSize * (1 + 5 / 24) + 2;
  const result = labels.map((label, i) => distances[i]! < clearance ? "" : label);
  if (result.some(Boolean)) return result;
  const farthest = labels.reduce((best, label, i) => label && (best < 0 || distances[i]! > distances[best]!) ? i : best, -1);
  if (farthest >= 0) result[farthest] = labels[farthest]!;
  return result;
}

export const AXIS_WIDTH = 80;
export const NARROW_AXIS_WIDTH = 76;
export const PANE_LEFT_AXIS_WIDTH = 56;
const AXIS_TEXT_CLEARANCE = 2;
export const axisTextStart = (fontSize: number) => 6 + fontSize * 5 / 12;
const axisBudget = (fontSize: number, width: number) => width - axisTextStart(fontSize) - AXIS_TEXT_CLEARANCE;

let measureContext: CanvasRenderingContext2D | null | undefined;
let measureFont = "";
let styleKey: string | null = null;
let cachedFamily = "sans-serif";
let cachedBaseSize = 12;
const measuredWidths = new Map<string, number>();

export function invalidateAxisMeasureCache(): void {
  measureFont = "";
  styleKey = null;
  measuredWidths.clear();
}

export function resetAxisMeasureCache(): void {
  measureContext = undefined;
  invalidateAxisMeasureCache();
}

function attachedMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext === undefined) {
    const canvas = document.createElement("canvas");
    canvas.hidden = true;
    canvas.setAttribute("aria-hidden", "true");
    document.body.append(canvas);
    measureContext = canvas.getContext("2d");
  }
  return measureContext;
}

function refreshAxisStyle(): void {
  const root = document.documentElement;
  const key = `${root.dataset.theme ?? ""}:${root.dataset.density ?? ""}`;
  if (key === styleKey) return;
  styleKey = key;
  const styles = getComputedStyle(root);
  const nextFamily = styles.getPropertyValue("--font-sans") || "sans-serif";
  const nextBaseSize = Number.parseFloat(styles.getPropertyValue("--fs-xs")) || 12;
  if (nextFamily !== cachedFamily || nextBaseSize !== cachedBaseSize) {
    cachedFamily = nextFamily;
    cachedBaseSize = nextBaseSize;
    measureFont = "";
    measuredWidths.clear();
  }
}

function axisMeasurer(): { baseSize(): number; widthAt(text: string, fontSize: number): number } | null {
  if (typeof document === "undefined" || !attachedMeasureContext()) return null;
  return {
    baseSize() {
      refreshAxisStyle();
      return cachedBaseSize;
    },
    widthAt(text, fontSize) {
      const context = attachedMeasureContext();
      if (!context) return 0;
      refreshAxisStyle();
      const normalized = text.replace(/[1-9]/g, "0");
      const key = `${fontSize}\0${normalized}`;
      const hit = measuredWidths.get(key);
      if (hit !== undefined) return hit;
      const font = `${fontSize}px ${cachedFamily}`;
      if (measureFont !== font) {
        context.font = font;
        measureFont = font;
      }
      const width = context.measureText(normalized).width;
      if (measuredWidths.size >= 512) measuredWidths.clear();
      measuredWidths.set(key, width);
      return width;
    },
  };
}

export function axisPriceFormat(unit: AxisUnit, minMove: number, geometry?: AxisGeometry) {
  const measurer = axisMeasurer();
  const fontSize = () => geometry?.fontSize?.() ?? measurer?.baseSize() ?? 12;
  const fits = (text: string) => {
    const size = fontSize();
    return !measurer || measurer.widthAt(text, size) <= axisBudget(size, geometry?.width?.() ?? AXIS_WIDTH);
  };
  return {
    type: "custom", minMove,
    formatter: (value: number) => fitAxisValue(value, unit, fits),
    tickmarksFormatter: (values: number[]) => {
      let labels = distinctAxisTicks(values, unit, fits);
      try {
        labels = formatAxisTicks(values, labels, geometry, fontSize());
      } catch (error) {
        if (geometry?.failed) geometry.failed(error);
        else console.error("Axis label collision check failed", error);
      }
      geometry?.formatted?.();
      return labels;
    },
  } satisfies PriceFormatCustom;
}
