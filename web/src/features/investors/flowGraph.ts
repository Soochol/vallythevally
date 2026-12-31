import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { FlowKey, FlowLine, FlowRange } from "./flow";

export const GRAPH_HEIGHT_PX = 214;
const PAD_X = 12;
const TOP = 12;
const DATE_ROW = 24;
const BAR_REACH = 34;
const BAR_ROOM_ABOVE = 42;
const BAR_ROOM_BELOW = 38;
const LABEL_HEIGHT = 32;
const LABEL_STEP = 36;
const LABEL_STEP_TIGHT = 38;

export interface GraphLine {
  readonly key: FlowKey;
  readonly path: string;
  readonly ys: readonly number[];
}

export interface GraphBars {
  readonly up: string;
  readonly down: string;
}

export interface FlowGraphShape {
  readonly plotWidth: number;
  readonly bottom: number;
  readonly zeroY: number;
  readonly pricePath: string;
  readonly priceArea: string;
  readonly lines: readonly GraphLine[];
  readonly bars: GraphBars | null;
}

const round = (value: number): number => Math.round(value * 100) / 100;

const pathThrough = (xs: readonly number[], ys: readonly number[]): string => ys.map((y, index) => `${index === 0 ? "M" : "L"}${round(xs[index]!)} ${round(y)}`).join("");

const heightScale = (low: number, high: number, top: number, bottom: number) => (value: number): number => top + ((high - value) / (high - low || 1)) * (bottom - top);

function dailyBars(rows: readonly InvestorDay[], line: FlowLine, x: (index: number) => number, step: number, zeroY: number): GraphBars {
  const values = rows.map(line.of);
  const most = Math.max(1, ...values.map(Math.abs));
  const width = Math.max(1, step * 0.6);
  const side = (sign: 1 | -1): string =>
    values
      .map((value, index) => {
        if (Math.sign(value) !== sign) return "";
        const height = Math.max(1, (Math.abs(value) / most) * BAR_REACH);
        return `M${round(x(index + 0.5) - width / 2)} ${round(sign > 0 ? zeroY - height : zeroY)}h${round(width)}v${round(height)}h${round(-width)}z`;
      })
      .join("");
  return { up: side(1), down: side(-1) };
}

export const graphX = (index: number, dayCount: number, plotWidth: number): number => PAD_X + (plotWidth * index) / dayCount;

export function graphDayAt(offsetX: number, dayCount: number, plotWidth: number): number {
  return Math.max(0, Math.min(dayCount - 1, Math.floor(((offsetX - PAD_X) / plotWidth) * dayCount)));
}

export function flowGraphShape({ rows, baseWon }: FlowRange, lines: readonly FlowLine[], width: number, labelWidth: number): FlowGraphShape {
  const plotWidth = Math.max(1, width - labelWidth - PAD_X);
  const bottom = GRAPH_HEIGHT_PX - DATE_ROW;
  const x = (index: number) => graphX(index, rows.length, plotWidth);
  const xs = Array.from({ length: rows.length + 1 }, (_, index) => x(index));
  const sums = lines.map((line) => {
    let sum = 0;
    return [0, ...rows.map((row) => (sum += line.of(row)))];
  });
  const high = Math.max(0, ...sums.flat());
  const low = Math.min(0, ...sums.flat());
  const single = lines.length === 1;
  const y = single ? heightScale(low, high, BAR_ROOM_ABOVE, bottom - BAR_ROOM_BELOW) : heightScale(low, high, TOP, bottom);
  const prices = [baseWon, ...rows.map((row) => row.closeWon)];
  const priceY = prices.map(heightScale(Math.min(...prices), Math.max(...prices), TOP, bottom));
  const pricePath = pathThrough(xs, priceY);
  const zeroY = y(0);
  return {
    plotWidth,
    bottom,
    zeroY: Math.round(zeroY) + 0.5,
    pricePath,
    priceArea: `${pricePath}L${round(x(rows.length))} ${bottom}L${PAD_X} ${bottom}Z`,
    lines: lines.map((line, index) => {
      const ys = sums[index]!.map(y);
      return { key: line.key, path: pathThrough(xs, ys), ys };
    }),
    bars: single ? dailyBars(rows, lines[0]!, x, plotWidth / rows.length, zeroY) : null,
  };
}

export function labelTops(endYs: readonly number[]): readonly number[] {
  const step = endYs.length > 4 ? LABEL_STEP_TIGHT : LABEL_STEP;
  const order = endYs.map((_, index) => index).sort((a, b) => endYs[a]! - endYs[b]!);
  const tops = endYs.map((y) => y - LABEL_HEIGHT / 2);
  order.forEach((index, place) => {
    tops[index] = Math.max(tops[index]!, place === 0 ? 2 : tops[order[place - 1]!]! + step);
  });
  let limit = GRAPH_HEIGHT_PX - LABEL_HEIGHT - 2;
  for (const index of [...order].reverse()) {
    tops[index] = Math.min(tops[index]!, limit);
    limit = tops[index]! - step;
  }
  return tops;
}
