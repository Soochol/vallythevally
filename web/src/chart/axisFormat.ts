import type { PriceFormatCustom } from "lightweight-charts";
import type { FinancialMetric } from "../api/generated/FinancialMetric";
import { MINUS } from "../lib/format";

export type AxisUnit = "price" | "index" | "volume" | "KRW" | "eok" | "shares" | "%" | "원/주" | "분" | { currency: string };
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
const VOLUME_SCALES = [[1e9, "B"], [1e6, "M"], [1e3, "K"]] as const;
const EXTREME_THRESHOLD = 1e15;
const EXTREME_KRW_THRESHOLD = 1e18;
const groupedUnit = (unit: AxisUnit) => unit === "price" || unit === "index";
const volumeScale = (v: number) => VOLUME_SCALES.find(([scale]) => v >= scale);
const numberFormats = new Map<number, Intl.NumberFormat>();
function numberText(value: number, digits: number, grouped: boolean): string {
  const key = digits + (grouped ? 100 : 0);
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat("en-US", { useGrouping: grouped, maximumFractionDigits: digits });
    numberFormats.set(key, format);
  }
  return format.format(value);
}
const decimal = (v: number, digits: number) => numberText(v, digits, false);
const suffix = (unit: AxisUnit) => typeof unit === "object" ? unit.currency : unit === "%" || unit === "원/주" || unit === "분" ? unit : unit === "eok" ? "억" : "";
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
  const v = Math.abs(value);
  if (groupedUnit(unit)) return signed(value, numberText(v, precision ?? (unit === "price" ? 0 : 2), true));
  if (unit === "volume") {
    const scale = volumeScale(v);
    const scaled = scale ? v / scale[0] : v;
    const digits = precision ?? (!scale ? 0 : scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2);
    return volumeLabel(value, scale, digits);
  }
  if (unit === "eok") {
    if (v === 0) return "0";
    if (v >= 1e4) return signed(value, `${decimal(v / 1e4, precision ?? 1)}조`);
    const digits = precision ?? (v >= 100 ? 0 : v >= 10 ? 1 : 2);
    return signed(value, `${numberText(v, digits, true)}억`);
  }
  if (unit === "shares") {
    if (v === 0) return "0";
    const compact = KOREAN.find(([scale]) => v >= scale);
    if (compact) {
      const [scale, label] = compact;
      const scaled = v / scale;
      const digits = precision ?? (scaled >= 100 ? 0 : label === "조" || label === "만" ? 1 : 2);
      return signed(value, `${decimal(scaled, digits)}${label}`);
    }
    return signed(value, numberText(v, precision ?? 0, true));
  }
  const compact = (unit === "KRW" ? KOREAN : INTERNATIONAL).find(([scale]) => v >= scale);
  if (compact) {
    const [scale, label] = compact;
    const scaled = v / scale;
    const digits = precision ?? (label === "만" || scaled >= 100 ? 0 : label === "조" ? 1 : 2);
    return signed(value, `${decimal(scaled, digits)}${label}${suffix(unit)}`);
  }
  return signed(value, numberText(v, precision ?? (unit === "원/주" || unit === "KRW" ? 0 : unit === "분" ? 1 : 2), true) + suffix(unit));
}

function volumeLabel(value: number, scale: (typeof VOLUME_SCALES)[number] | undefined, digits: number): string {
  if (!Number.isFinite(value)) return "—";
  const v = Math.abs(value);
  if (v === 0) return "0";
  return signed(value, scale ? `${decimal(v / scale[0], digits)}${scale[1]}` : numberText(v, digits, true));
}

function maxDistinctPrecision(unit: AxisUnit): number {
  if (unit === "price") return 0;
  if (unit === "volume") return 3;
  return 2;
}

function dedupeTicks(labels: string[]): string[] {
  const seen = new Set<string>();
  return labels.map((label) => {
    if (seen.has(label)) return "";
    seen.add(label);
    return label;
  });
}

function commonVolumeTicks(values: number[]): string[] | null {
  const finite = values.filter(Number.isFinite);
  if (finite.some((value) => isExtreme(value, "volume"))) return null;
  const scale = volumeScale(Math.max(0, ...finite.map(Math.abs)));
  let best: string[] = [];
  let distinct = 0;
  for (let digits = 0; digits <= 3; digits++) {
    const labels = values.map((value) => volumeLabel(value, scale, digits));
    const count = new Set(labels).size;
    if (count === values.length) return labels;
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
  if (hasLongCurrency(unit) && !fits(text)) return scientific(value, 0);
  return text;
}

export function distinctAxisTicks(values: number[], unit: AxisUnit, fits: (text: string) => boolean = () => true): string[] {
  if (unit === "volume") {
    const common = commonVolumeTicks(values);
    if (common) return common;
  }
  const defaults = values.map((value) => fitAxisValue(value, unit, fits));
  let best = defaults;
  let distinct = new Set(defaults).size;
  if (distinct === values.length) return defaults;
  const maxPrecision = maxDistinctPrecision(unit);
  if (maxPrecision > 0 && !hasLongCurrency(unit) && !values.some((value) => Number.isFinite(value) && isExtreme(value, unit))) {
    for (let precision = 0; precision <= maxPrecision; precision++) {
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

export const AXIS_WIDTH_STEPS = [72, 80, 88] as const;
export const AXIS_WIDTH = AXIS_WIDTH_STEPS[0];
const AXIS_WIDTH_GRID = 8;
const axisChrome = (fontSize: number) => 11 + fontSize * 5 / 6;
const axisBudget = (fontSize: number, width: number) => width - axisChrome(fontSize);

export function snapAxisWidth(width: number, minWidth: number = AXIS_WIDTH): number {
  const target = Math.max(minWidth, Number.isFinite(width) ? width : minWidth);
  if (target <= minWidth) return minWidth;
  const step = AXIS_WIDTH_STEPS.find((candidate) => candidate >= target);
  if (step !== undefined) return step;
  return Math.ceil(target / AXIS_WIDTH_GRID) * AXIS_WIDTH_GRID;
}

let measureContext: CanvasRenderingContext2D | null | undefined;
let measureFont = "";
let styleKey: string | null = null;
let cachedFamily = "sans-serif";
let cachedBaseSize = 11;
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
  const nextBaseSize = Number.parseFloat(styles.getPropertyValue("--fs-xs")) || 11;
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

export function priceAxisWidth(maxPrice: number, fontSize: number, isIndex = false): number {
  const measurer = axisMeasurer();
  if (!measurer || !Number.isFinite(maxPrice)) return AXIS_WIDTH;
  const integer = numberText(Math.ceil(Math.abs(maxPrice)), 0, true);
  const widest = isIndex ? `${integer}.00` : integer;
  const textWidth = measurer.widthAt(widest, fontSize);
  return snapAxisWidth(textWidth + axisChrome(fontSize), AXIS_WIDTH);
}

export function axisPriceFormat(unit: AxisUnit, minMove: number, geometry?: AxisGeometry) {
  const measurer = axisMeasurer();
  const fontSize = () => geometry?.fontSize?.() ?? measurer?.baseSize() ?? 11;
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
