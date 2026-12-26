import type { ExampleSeries } from "./types";

const VISIBLE_BARS = 90;
const PAD_X = 4;
const PAD_Y = 6;
const NUMBER_LIFT = 4;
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
  readonly fills: readonly PicturePath[];
  readonly signals: readonly PicturePath[];
  readonly zero: number | null;
}

const tail = (values: ArrayLike<number>) => Array.from(values).slice(-VISIBLE_BARS);
const isMark = (values: readonly number[]) => values.every((value) => Number.isNaN(value) || value === 0 || value === 1);

export function drawPicture(series: readonly ExampleSeries[], priceValues: ArrayLike<number> | null, width: number, height: number): Picture {
  const price = priceValues === null ? null : tail(priceValues);
  const shown = series.map((one, index) => ({ view: one.view, values: tail(one.values), other: tail(one.other ?? []), tones: one.tones && tail(one.tones), color: LINE_COLORS[index % LINE_COLORS.length]! }));
  const lines = shown.filter((one) => one.view === "line");
  const areas = shown.filter((one) => one.view === "fill");
  const reference = lines[0]?.values ?? price;
  const marks = reference ? shown.filter((one) => one.view === "bar" && isMark(one.values)) : [];
  const columns = shown.filter((one) => one.view === "bar" && !marks.includes(one));
  const painted = (view: "background" | "bar_color") => shown.filter((one) => one.view === view);
  const written = shown.filter((one) => one.view === "number");
  const measured = [...(price ?? []), ...lines.flatMap((one) => one.values), ...areas.flatMap((one) => [...one.values, ...one.other]), ...columns.flatMap((one) => one.values)].filter(Number.isFinite);
  if (measured.length === 0) return { price: null, lines: [], bars: [], dots: [], fills: [], signals: [], zero: null };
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
  const dotted = (values: readonly number[], shownAt: (value: number) => boolean, lift: number) =>
    values.map((value, index) => (shownAt(value) && Number.isFinite(reference?.[index]) ? `M${x(index)} ${y(reference![index]!) - lift}h0` : "")).join("");
  const isTrue = (value: number) => value === 1;
  const dots = [
    ...marks.map((one) => ({ color: "var(--ind-2)", d: dotted(one.values, isTrue, 0) })),
    ...painted("bar_color").map((one) => ({ color: "var(--ind-2)", d: dotted(one.values, isTrue, 0) })),
    ...written.map((one) => ({ color: "var(--text-2)", d: dotted(one.values, Number.isFinite, NUMBER_LIFT) })),
  ];
  const strokes = lines.flatMap((one) => {
    const { tones, values } = one;
    if (!tones) return [{ d: path(values), color: one.color }];
    return ([[1, "var(--up)"], [0, "var(--down)"], [Number.NaN, one.color]] as const).map(([tone, color]) => ({
      color,
      d: values.map((value, i) => (i > 0 && Object.is(tones[i], tone) && Number.isFinite(value) && Number.isFinite(values[i - 1]) ? `M${x(i - 1)} ${y(values[i - 1]!)}L${x(i)} ${y(value)}` : "")).join(""),
    }));
  });
  const backgrounds = painted("background").map((one) => ({
    color: "var(--ind-6)",
    d: one.values.map((value, i) => (value === 1 ? `M${x(i) - step / 2} 0h${step}v${height}h${-step}z` : "")).join(""),
  }));
  const fills = areas.flatMap(({ values, other }) =>
    [true, false].map((rising) => ({
      color: rising ? "var(--up)" : "var(--down)",
      d: values.map((value, i) => {
        const corners = [values[i - 1]!, value, other[i]!, other[i - 1]!];
        return i > 0 && corners.every(Number.isFinite) && value >= other[i]! === rising ? `M${x(i - 1)} ${y(corners[0]!)}L${x(i)} ${y(corners[1]!)}L${x(i)} ${y(corners[2]!)}L${x(i - 1)} ${y(corners[3]!)}Z` : "";
      }).join(""),
    })));
  const anchor = reference ?? [];
  const signals = shown.filter((one) => one.view === "above" || one.view === "below").map((one) => {
    const direction = one.view === "above" ? -1 : 1;
    return { color: "var(--text-2)", d: one.values.map((value, i) => (value === 1 && Number.isFinite(anchor[i]) ? `M${x(i)} ${y(anchor[i]!) + 2 * direction}l-3 ${5 * direction}h6z` : "")).join("") };
  });
  return { price: price === null ? null : path(price), lines: strokes, bars, dots, fills: [...backgrounds, ...fills], signals, zero: price === null ? zero : null };
}
