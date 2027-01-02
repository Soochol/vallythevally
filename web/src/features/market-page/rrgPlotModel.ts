import type { MarketOverviewRrgQuadrant } from "../../api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import type { Point2D } from "./proFormat";

export const RRG_DEFAULT_TRAIL_COUNT = 3;
export const RRG_MAX_TRAILS = 4;
export const RRG_QUADRANT_ORDER = ["leading", "improving", "weakening", "lagging"] as const satisfies readonly MarketOverviewRrgQuadrant[];

export type RrgTrailSlot = 0 | 1 | 2 | 3;

const TRAIL_SLOTS = [0, 1, 2, 3] as const satisfies readonly RrgTrailSlot[];

export type RrgSelection =
  | { readonly kind: "default" }
  | { readonly kind: "custom"; readonly codes: readonly string[] };

export type RrgSortKey = "rsRatio" | "rsMomentum" | "changeRate";
export type RrgSortDir = "descending" | "ascending";

export interface RrgSort {
  readonly key: RrgSortKey;
  readonly dir: RrgSortDir;
}

export interface RrgGroup {
  readonly quadrant: MarketOverviewRrgQuadrant;
  readonly items: readonly MarketOverviewRrgSeries[];
}

export interface PlacedLabel {
  readonly x: number;
  readonly y: number;
  readonly anchor: "start" | "middle" | "end";
}

export interface LabelBox {
  readonly x1: number;
  readonly x2: number;
  readonly y1: number;
  readonly y2: number;
}

export const RRG_SVG_W = 500;
export const RRG_SVG_H = 420;
export const RRG_PAD_L = 68;
export const RRG_PAD_R = 16;
export const RRG_PAD_T = 18;
export const RRG_PAD_B = 48;

export const QUADRANT_CORNER_BOXES: readonly LabelBox[] = [
  { x1: RRG_PAD_L + 4, x2: RRG_PAD_L + 118, y1: RRG_PAD_T + 4, y2: RRG_PAD_T + 32 },
  { x1: RRG_SVG_W - RRG_PAD_R - 54, x2: RRG_SVG_W - RRG_PAD_R - 4, y1: RRG_PAD_T + 4, y2: RRG_PAD_T + 32 },
  { x1: RRG_PAD_L + 4, x2: RRG_PAD_L + 54, y1: RRG_SVG_H - RRG_PAD_B - 32, y2: RRG_SVG_H - RRG_PAD_B - 4 },
  { x1: RRG_SVG_W - RRG_PAD_R - 128, x2: RRG_SVG_W - RRG_PAD_R - 4, y1: RRG_SVG_H - RRG_PAD_B - 32, y2: RRG_SVG_H - RRG_PAD_B - 4 },
];

export function defaultTrailCodes(list: readonly Pick<MarketOverviewRrgSeries, "code" | "changeRate">[]): string[] {
  return [...list]
    .sort((a, b) => Math.abs(b.changeRate) - Math.abs(a.changeRate))
    .slice(0, RRG_DEFAULT_TRAIL_COUNT)
    .map((item) => item.code);
}

export function resolveActiveTrailCodes(
  selection: RrgSelection,
  visibleList: readonly Pick<MarketOverviewRrgSeries, "code" | "changeRate">[],
): string[] {
  if (selection.kind === "default") return defaultTrailCodes(visibleList);
  const visible = new Set(visibleList.map((item) => item.code));
  return selection.codes.filter((code) => visible.has(code)).slice(0, RRG_MAX_TRAILS);
}

export function toggleTrailSelection(
  selection: RrgSelection,
  code: string,
  visibleCodes?: ReadonlySet<string>,
): RrgSelection {
  if (selection.kind === "default") return { kind: "custom", codes: [code] };
  const baseCodes =
    visibleCodes === undefined
      ? selection.codes
      : selection.codes.filter((item) => visibleCodes.has(item));
  if (baseCodes.includes(code)) {
    return { kind: "custom", codes: baseCodes.filter((item) => item !== code) };
  }
  return { kind: "custom", codes: [...baseCodes, code].slice(-RRG_MAX_TRAILS) };
}

export function trailSlotMap(activeCodes: readonly string[]): ReadonlyMap<string, RrgTrailSlot> {
  const slots = new Map<string, RrgTrailSlot>();
  for (let idx = 0; idx < activeCodes.length && idx < TRAIL_SLOTS.length; idx += 1) {
    slots.set(activeCodes[idx]!, TRAIL_SLOTS[idx]!);
  }
  return slots;
}

export function toggleSort(current: RrgSort, key: RrgSortKey): RrgSort {
  if (current.key === key) {
    return { key, dir: current.dir === "descending" ? "ascending" : "descending" };
  }
  return { key, dir: "descending" };
}

function sortMetricOf(series: MarketOverviewRrgSeries, key: RrgSortKey): number {
  switch (key) {
    case "rsRatio":
      return series.points.at(-1)?.rsRatio ?? Number.NEGATIVE_INFINITY;
    case "rsMomentum":
      return series.points.at(-1)?.rsMomentum ?? Number.NEGATIVE_INFINITY;
    case "changeRate":
      return series.changeRate;
  }
}

export function groupAndSortRrgSeries(list: readonly MarketOverviewRrgSeries[], sort: RrgSort): RrgGroup[] {
  const sign = sort.dir === "descending" ? -1 : 1;
  const groups: RrgGroup[] = [];
  for (const quadrant of RRG_QUADRANT_ORDER) {
    const items = list
      .filter((series) => series.quadrant === quadrant)
      .sort((a, b) => (sortMetricOf(a, sort.key) - sortMetricOf(b, sort.key)) * sign);
    if (items.length > 0) groups.push({ quadrant, items });
  }
  return groups;
}

export function rrgAxisTicks(min: number, max: number): number[] {
  const span = Math.max(1e-6, max - min);
  const step = span > 8 ? Math.ceil(span / 8) : span > 4 ? 1 : span > 2 ? 0.5 : 0.25;
  const first = Math.ceil(min / step);
  const last = Math.floor(max / step);
  const ticks: number[] = [];
  for (let idx = first; idx <= last; idx += 1) {
    const value = Number((idx * step).toFixed(2));
    if (value >= min - 1e-6 && value <= max + 1e-6) ticks.push(value);
  }
  if (min <= 100 && max >= 100 && !ticks.some((tick) => Math.abs(tick - 100) < 1e-6)) {
    ticks.push(100);
    ticks.sort((a, b) => a - b);
  }
  return ticks;
}

export function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

export function labelBoxOf(label: PlacedLabel, name: string): LabelBox {
  const width = Math.max(44, name.length * 17 + 12);
  const x1 =
    label.anchor === "start"
      ? label.x - 2
      : label.anchor === "end"
        ? label.x - width + 2
        : label.x - width / 2;
  const x2 = x1 + width;
  return { x1, x2, y1: label.y - 18, y2: label.y + 6 };
}

function isBoxInPlot(box: LabelBox): boolean {
  return (
    box.x1 >= RRG_PAD_L + 4 &&
    box.x2 <= RRG_SVG_W - RRG_PAD_R - 4 &&
    box.y1 >= RRG_PAD_T + 4 &&
    box.y2 <= RRG_SVG_H - RRG_PAD_B - 4
  );
}

function localCandidates(head: Point2D): PlacedLabel[] {
  const minX = RRG_PAD_L + 6;
  const maxX = RRG_SVG_W - RRG_PAD_R - 6;
  return [
    { x: head.x + 10, y: head.y - 6, anchor: "start" },
    { x: head.x - 10, y: head.y - 6, anchor: "end" },
    { x: head.x + 10, y: head.y + 16, anchor: "start" },
    { x: head.x - 10, y: head.y + 16, anchor: "end" },
    { x: head.x, y: head.y - 14, anchor: "middle" },
    { x: head.x, y: head.y + 20, anchor: "middle" },
    { x: Math.min(head.x + 6, maxX), y: head.y + 20, anchor: "end" },
    { x: Math.max(head.x - 6, minX), y: head.y + 20, anchor: "start" },
    { x: Math.min(head.x + 6, maxX), y: head.y - 14, anchor: "end" },
    { x: Math.max(head.x - 6, minX), y: head.y - 14, anchor: "start" },
  ];
}

function cornerClearCandidates(head: Point2D): PlacedLabel[] {
  const minX = RRG_PAD_L + 6;
  const maxX = RRG_SVG_W - RRG_PAD_R - 6;
  const clampedY = Math.min(RRG_SVG_H - RRG_PAD_B - 12, Math.max(RRG_PAD_T + 20, head.y + 4));
  const belowTopCornerY = RRG_PAD_T + 56;
  const aboveBottomCornerY = RRG_SVG_H - RRG_PAD_B - 42;
  return [
    { x: Math.min(head.x + 6, maxX), y: belowTopCornerY, anchor: "end" },
    { x: Math.max(head.x - 6, minX), y: belowTopCornerY, anchor: "start" },
    { x: Math.min(head.x + 6, maxX), y: aboveBottomCornerY, anchor: "end" },
    { x: Math.max(head.x - 6, minX), y: aboveBottomCornerY, anchor: "start" },
    { x: RRG_SVG_W - RRG_PAD_R - 110, y: clampedY, anchor: "end" },
    { x: RRG_PAD_L + 110, y: clampedY, anchor: "start" },
  ];
}

export function resolveActiveLabel(
  name: string,
  head: Point2D,
  occupiedLabels: readonly LabelBox[] = [],
): PlacedLabel {
  const allObstacles: readonly LabelBox[] =
    occupiedLabels.length > 0 ? [...QUADRANT_CORNER_BOXES, ...occupiedLabels] : QUADRANT_CORNER_BOXES;
  const all = [...localCandidates(head), ...cornerClearCandidates(head)];
  for (const label of all) {
    const box = labelBoxOf(label, name);
    if (isBoxInPlot(box) && !allObstacles.some((other) => boxesOverlap(box, other))) {
      return label;
    }
  }
  if (occupiedLabels.length > 0) {
    for (const label of all) {
      const box = labelBoxOf(label, name);
      if (isBoxInPlot(box) && !QUADRANT_CORNER_BOXES.some((corner) => boxesOverlap(box, corner))) {
        return label;
      }
    }
  }
  return { x: (RRG_PAD_L + RRG_SVG_W - RRG_PAD_R) / 2, y: RRG_PAD_T + 56, anchor: "middle" };
}

export function placeNodeLabels(
  entries: readonly { series: Pick<MarketOverviewRrgSeries, "code" | "name">; head: Point2D }[],
): Map<string, PlacedLabel> {
  const placed: LabelBox[] = [];
  const positions = new Map<string, PlacedLabel>();
  for (const entry of entries) {
    const label = resolveActiveLabel(entry.series.name, entry.head, placed);
    placed.push(labelBoxOf(label, entry.series.name));
    positions.set(entry.series.code, label);
  }
  return positions;
}
