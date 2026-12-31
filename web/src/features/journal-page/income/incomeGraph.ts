import type { IncomeUnit } from "./incomeModel";

export interface GraphPoint {
  readonly x: number;
  readonly y: number;
}

export interface GraphPeak extends GraphPoint {
  readonly value: number;
  readonly above: boolean;
}

export interface GraphSlot {
  readonly x: number;
  readonly width: number;
  readonly total: number;
  readonly totalY: number;
  readonly strength: number;
  readonly named: boolean;
}

export interface IncomeGraph {
  readonly plotWidth: number;
  readonly top: number;
  readonly bottom: number;
  readonly zeroY: number;
  readonly amounts: boolean;
  readonly line: string;
  readonly area: string;
  readonly heldLine: string;
  readonly slots: readonly GraphSlot[];
  readonly peaks: readonly GraphPeak[];
  readonly end: GraphPoint & { readonly value: number };
}

export const END_LABEL_ROOM = 84;
export const STRIP_GAP = 30;
export const STRIP_HEIGHT = 6;
const TOP = 20;
const AMOUNT_MIN_WIDTH = 62;
const NAME_GAP = 52;
const PEAK_END_GAP = 70;
const PEAK_MIN_SHARE = 0.08;

const at = (value: number): string => value.toFixed(1);

export function smoothPath(points: readonly GraphPoint[]): string {
  const first = points[0];
  if (first === undefined) return "";
  const slopes = points.slice(1).map((point, index) => (point.y - points[index]!.y) / (point.x - points[index]!.x));
  const tangents = points.map((_, index) => {
    const before = slopes[index - 1];
    const after = slopes[index];
    if (before === undefined || after === undefined) return before ?? after ?? 0;
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  return points.slice(1).reduce((path, point, index) => {
    const from = points[index]!;
    const third = (point.x - from.x) / 3;
    return `${path}C${at(from.x + third)} ${at(from.y + tangents[index]! * third)} ${at(point.x - third)} ${at(point.y - tangents[index + 1]! * third)} ${at(point.x)} ${at(point.y)}`;
  }, `M${at(first.x)} ${at(first.y)}`);
}

export function incomeGraph(units: readonly IncomeUnit[], width: number, height: number): IncomeGraph {
  const plotWidth = Math.max(1, width - END_LABEL_ROOM);
  const step = plotWidth / Math.max(1, units.length);
  const amounts = step >= AMOUNT_MIN_WIDTH;
  const bottom = height - (amounts ? 38 : 20) - 44;
  const totals: { readonly x: number; readonly value: number; readonly held: boolean }[] = [{ x: 0, value: 0, held: false }];
  const ends: number[] = [];
  let total = 0;
  units.forEach((unit, index) => {
    unit.dailyPnl.forEach((pnl, order) => {
      total += pnl;
      totals.push({ x: step * (index + (order + 1) / unit.dailyPnl.length), value: total, held: unit.heldName !== null });
    });
    ends.push(total);
  });
  const values = totals.map(({ value }) => value);
  const high = Math.max(...values);
  const low = Math.min(...values);
  const span = high - low || 1;
  const yOf = (value: number): number => TOP + ((high - value) / span) * (bottom - TOP);
  const zeroY = yOf(0);
  const points = totals.map(({ x, value, held }) => ({ x, y: yOf(value), held }));
  const sold = points.filter(({ held }) => !held);
  const lastSold = sold.at(-1)!;
  const line = smoothPath(sold);
  const heldPoints = points.filter(({ held }) => held);
  const strongest = Math.max(1, ...units.map(({ pnl }) => Math.abs(pnl)));
  const lastHeld = units.at(-1)?.heldName != null;
  let namedAt = Number.NEGATIVE_INFINITY;
  const slots = units.map((unit, index): GraphSlot => {
    const middle = step * (index + 0.5);
    const roomForHeld = unit.heldName !== null || !lastHeld || plotWidth - middle > 40;
    const named = amounts || (middle - namedAt > NAME_GAP && middle > 14 && roomForHeld);
    if (named) namedAt = middle;
    return { x: step * index, width: step, total: ends[index]!, totalY: yOf(ends[index]!), strength: 0.18 + 0.82 * Math.sqrt(Math.abs(unit.pnl) / strongest), named };
  });
  const peaks = [{ value: high, above: true }, { value: low, above: false }].flatMap(({ value, above }) => {
    const point = totals.find((candidate) => candidate.value === value)!;
    const worth = point.x > 0 && plotWidth - point.x >= PEAK_END_GAP && Math.abs(value) >= span * PEAK_MIN_SHARE;
    return worth ? [{ x: point.x, y: yOf(value), value, above }] : [];
  });
  return {
    plotWidth,
    top: TOP,
    bottom,
    zeroY,
    amounts,
    line,
    area: `${line}L${at(lastSold.x)} ${at(zeroY)}L0 ${at(zeroY)}Z`,
    heldLine: heldPoints.length === 0 ? "" : `M${[lastSold, ...heldPoints].map(({ x, y }) => `${at(x)} ${at(y)}`).join("L")}`,
    slots,
    peaks,
    end: { x: plotWidth, y: yOf(total), value: total },
  };
}
