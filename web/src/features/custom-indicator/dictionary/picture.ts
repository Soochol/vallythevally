import type { ExampleSeries } from "./types";

const VISIBLE_BARS = 90;
const PAD_X = 4;
const PAD_Y = 6;
const LINE_COLORS = ["var(--ind-6)", "var(--ind-2)", "var(--ind-8)", "var(--ind-4)"];

export interface PicturePath {
  readonly d: string;
  readonly color: string;
}

export interface PictureBar {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color: string;
}

export interface Picture {
  readonly price: string | null;
  readonly lines: readonly PicturePath[];
  readonly bars: readonly PictureBar[];
  readonly dots: readonly PicturePath[];
  readonly zero: number | null;
}

const tail = (values: ArrayLike<number>) => Array.from(values).slice(-VISIBLE_BARS);
const isMark = (values: readonly number[]) => values.every((value) => Number.isNaN(value) || value === 0 || value === 1);

export function drawPicture(series: readonly ExampleSeries[], priceValues: ArrayLike<number> | null, width: number, height: number): Picture {
  const price = priceValues === null ? null : tail(priceValues);
  const shown = series.map((one, index) => ({ view: one.view, values: tail(one.values), color: LINE_COLORS[index % LINE_COLORS.length]! }));
  const lines = shown.filter((one) => one.view === "line");
  const reference = lines[0]?.values ?? price;
  const marks = reference ? shown.filter((one) => one.view === "bar" && isMark(one.values)) : [];
  const columns = shown.filter((one) => one.view === "bar" && !marks.includes(one));
  const measured = [...(price ?? []), ...lines.flatMap((one) => one.values), ...columns.flatMap((one) => one.values)].filter(Number.isFinite);
  if (measured.length === 0) return { price: null, lines: [], bars: [], dots: [], zero: null };
  let low = Math.min(...measured);
  let high = Math.max(...measured);
  if (columns.length > 0 || (low < 0 && high > 0)) {
    low = Math.min(low, 0);
    high = Math.max(high, 0);
  }
  const span = high - low || 1;
  const count = Math.max(...shown.map((one) => one.values.length), price?.length ?? 0);
  const step = (width - 2 * PAD_X) / Math.max(1, count - 1);
  const x = (index: number) => Number((PAD_X + index * step).toFixed(2));
  const y = (value: number) => Number((PAD_Y + ((high - value) / span) * (height - 2 * PAD_Y)).toFixed(2));
  const path = (values: readonly number[]) => {
    let drawing = false;
    return values
      .map((value, index) => {
        if (!Number.isFinite(value)) {
          drawing = false;
          return "";
        }
        const command = drawing ? "L" : "M";
        drawing = true;
        return `${command}${x(index)} ${y(value)}`;
      })
      .join("");
  };
  const zero = low <= 0 && high >= 0 ? y(0) : null;
  const barWidth = Number(Math.max(1, step * 0.66).toFixed(2));
  const bars = columns.flatMap((one) => {
    const signed = one.values.some((value) => value < 0);
    return one.values.flatMap((value, index) => {
      if (!Number.isFinite(value) || zero === null) return [];
      const color = signed ? (value < 0 ? "var(--down)" : "var(--up)") : one.color;
      return [{ x: Number((x(index) - barWidth / 2).toFixed(2)), y: Math.min(y(value), zero), width: barWidth, height: Math.abs(y(value) - zero), color }];
    });
  });
  const dots = marks.map((one) => ({
    color: "var(--ind-2)",
    d: one.values.map((value, index) => (value === 1 && Number.isFinite(reference![index]) ? `M${x(index)} ${y(reference![index]!)}h0` : "")).join(""),
  }));
  return { price: price === null ? null : path(price), lines: lines.map((one) => ({ d: path(one.values), color: one.color })), bars, dots, zero: price === null ? zero : null };
}
