import { paintColor } from "../../chart/indicators/custom";
import { indicatorCssColor, isIndicatorColor } from "../../chart/indicators/kinds";
import { formatPlain, formatPrice, formatSignedVolume, formatStoredNumber } from "../../lib/format";
import type { ScriptIndicator } from "../../wasm/script/script";
import type { PlotLook } from "./types";

export interface LineStep {
  readonly line: number;
  readonly name: string | null;
  readonly values: Float64Array;
}

export type RowShape = "line" | "bar" | "flag";

export interface RowTrace {
  readonly values: Float64Array;
  readonly color: string;
  readonly negative: string;
}

export interface ValueRow {
  readonly text: string;
  readonly shape: RowShape;
  readonly traces: readonly RowTrace[];
  format(value: number): string;
}

export const SPARK_WIDTH = 112;
export const SPARK_HEIGHT = 20;
const PAD = 2;
const FLAG_WIDTH = 2;
const MANY = 1e4;

const plotNumber = (value: number) => (Math.abs(value) < MANY ? formatPlain(value) : formatSignedVolume(value));

const flagText = (value: number) => (value === 0 ? "꺼짐" : "켜짐");

function onlyFlags(values: Float64Array): boolean {
  let seen = false;
  for (const value of values) {
    if (Number.isNaN(value)) continue;
    if (value !== 0 && value !== 1) return false;
    seen = true;
  }
  return seen;
}

type Drawn = Pick<ScriptIndicator, "plots" | "marks" | "fills" | "paints" | "numbers">;

function rowOf(line: number, traces: readonly Float64Array[], drawn: Drawn, looks: readonly PlotLook[], isIndex: boolean): Omit<ValueRow, "text"> {
  const chosen = (label: string) => {
    const color = looks.find((look) => look.label === label)?.color;
    return isIndicatorColor(color) ? indicatorCssColor(color) : null;
  };
  const traced = (color: string, negative = color) => traces.map((values) => ({ values, color, negative }));
  const plot = drawn.plots.find((one) => one.at.line === line);
  if (plot) {
    const view = looks.find((look) => look.label === plot.label)?.view ?? plot.view;
    const color = chosen(plot.label);
    return {
      shape: view === "bar" ? "bar" : "line",
      traces: color !== null ? traced(color) : view === "bar" ? traced("var(--up)", "var(--down)") : traced("var(--text-2)"),
      format: plot.scale === "price" ? (value) => formatPrice(value, isIndex) : plotNumber,
    };
  }
  const mark = drawn.marks.find((one) => one.at.line === line);
  if (mark) return { shape: "flag", traces: traced(chosen(mark.label) ?? "var(--text-2)"), format: flagText };
  const fill = drawn.fills.find((one) => one.at.line === line);
  if (fill) return { shape: "line", traces: traced(chosen(fill.label) ?? "var(--text-3)"), format: fill.scale === "price" ? (value) => formatPrice(value, isIndex) : plotNumber };
  const paint = drawn.paints.find((one) => one.at.line === line);
  if (paint) return { shape: "flag", traces: traced(chosen(paint.label) ?? indicatorCssColor(paintColor(drawn.paints, paint))), format: flagText };
  const number = drawn.numbers.find((one) => one.at.line === line);
  if (number) return { shape: "line", traces: traced(chosen(number.label) ?? "var(--text-2)"), format: formatStoredNumber };
  const flags = traces.every(onlyFlags);
  return { shape: flags ? "flag" : "line", traces: traced("var(--text-3)"), format: flags ? flagText : formatStoredNumber };
}

export function valueRows(source: string, steps: readonly LineStep[], drawn: Drawn, looks: readonly PlotLook[], isIndex: boolean): ReadonlyMap<number, ValueRow> {
  const lines = source.split("\n");
  const grouped = new Map<number, Float64Array[]>();
  for (const { line, values } of steps) grouped.set(line, [...(grouped.get(line) ?? []), values]);
  return new Map([...grouped].map(([line, traces]) => [line, { text: lines[line - 1] ?? "", ...rowOf(line, traces, drawn, looks, isIndex) }]));
}

export function valueText(row: ValueRow, index: number): string {
  const written = row.traces.map(({ values }) => {
    const value = values[index] ?? Number.NaN;
    return Number.isNaN(value) ? "—" : row.format(value);
  });
  const across = written.length > 2 ? 2 : 1;
  return Array.from({ length: Math.ceil(written.length / across) }, (_, at) => written.slice(at * across, (at + 1) * across).join(" · ")).join("\n");
}

export const sparkX = (index: number, from: number, to: number): number => ((index - from + 0.5) * SPARK_WIDTH) / (to - from);

function domainOf(row: ValueRow, from: number, to: number): readonly [number, number] {
  if (row.shape === "flag") return [0, 1];
  let low = row.shape === "bar" ? 0 : Number.POSITIVE_INFINITY;
  let high = row.shape === "bar" ? 0 : Number.NEGATIVE_INFINITY;
  for (const { values } of row.traces) {
    for (let i = from; i < to; i += 1) {
      const value = values[i]!;
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  if (low > high) return [0, 1];
  return low === high ? [low - 1, high + 1] : [low, high];
}

function buckets(values: Float64Array, from: number, to: number, shape: RowShape): readonly (readonly [number, number])[] {
  const out: [number, number][] = [];
  let column = -1;
  for (let i = from; i < to; i += 1) {
    const value = values[i] ?? Number.NaN;
    const x = sparkX(i, from, to);
    const at = to - from > SPARK_WIDTH ? Math.floor(x) : i;
    const held = out.at(-1);
    if (at !== column || !held) {
      column = at;
      out.push([x, value]);
    } else if (shape === "line" || Number.isNaN(held[1]) || Math.abs(value) > Math.abs(held[1])) {
      held[1] = value;
    }
  }
  return out;
}

export interface SparkPath {
  readonly d: string;
  readonly color: string;
  readonly width: number;
}

export function sparkPaths(row: ValueRow, from: number, to: number): readonly SparkPath[] {
  if (to <= from) return [];
  const [low, high] = domainOf(row, from, to);
  const y = (value: number) => SPARK_HEIGHT - PAD - ((value - low) / (high - low)) * (SPARK_HEIGHT - 2 * PAD);
  const n = (value: number) => Math.round(value * 100) / 100;
  const barWidth = n(Math.max(1, (SPARK_WIDTH / (to - from)) * 0.8));
  return row.traces.flatMap(({ values, color, negative }): SparkPath[] => {
    const points = buckets(values, from, to, row.shape);
    if (row.shape === "line") {
      let pen = false;
      let d = "";
      for (const [x, value] of points) {
        if (Number.isNaN(value)) {
          pen = false;
          continue;
        }
        d += `${pen ? "L" : "M"}${n(x)} ${n(y(value))}`;
        pen = true;
      }
      return [{ d, color, width: 1.3 }];
    }
    const zero = y(Math.max(low, Math.min(high, 0)));
    const bars = (keep: (value: number) => boolean) => points.filter(([, value]) => keep(value)).map(([x, value]) => `M${n(x)} ${n(zero)}V${n(y(value))}`).join("");
    if (row.shape === "flag") return [{ d: bars((value) => value > 0), color, width: Math.max(FLAG_WIDTH, barWidth) }];
    return [{ d: bars((value) => value >= 0), color, width: barWidth }, { d: bars((value) => value < 0), color: negative, width: barWidth }];
  });
}
