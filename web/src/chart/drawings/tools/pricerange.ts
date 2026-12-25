import { formatPercent } from "../../../lib/format";
import { at, DOWN, defaultText, LABEL_BOX, labelStyle, labelText, readFill, readRecord, readTextStyle, UP } from "../styleKit";
import { defineTool, type HandleSpec, type Lens, type Shape, type ToolContext } from "../toolSpec";
import type { Color, DrawingPoint, Fill, ScreenPoint, Stroke, TextStyle } from "../types";

export interface PriceRangeStyle {
  v: 1;
  up: Fill;
  down: Fill;
  label: TextStyle;
}

export const priceRangeDefaults = (): PriceRangeStyle => ({
  v: 1,
  up: { on: true, color: UP, opacity: 0.2 },
  down: { on: true, color: DOWN, opacity: 0.2 },
  label: defaultText(),
});

export function parsePriceRangeStyle(raw: unknown): PriceRangeStyle {
  const d = priceRangeDefaults();
  const o = readRecord(raw);
  return { ...o, v: 1, up: readFill(o.up, d.up), down: readFill(o.down, d.down), label: readTextStyle(o.label, d.label) };
}

export const MEASURE_GAP = 6;

export const signedPercent = (from: number, to: number): string | null => (from === 0 ? null : formatPercent(((to - from) / Math.abs(from)) * 100));

export function screenPair(points: readonly DrawingPoint[], ctx: ToolContext) {
  const [p0, p1] = points;
  if (p0 === undefined || p1 === undefined) return null;
  const a = ctx.toScreen(p0);
  const b = ctx.toScreen(p1);
  return a === null || b === null ? null : { p0, p1, a, b };
}

const LABEL_ROOM_ABOVE_PX = 28;

export function measureLabel(a: ScreenPoint, b: ScreenPoint, text: string, style: TextStyle, color: Color, ctx: ToolContext): Shape {
  const top = Math.min(a.y, b.y);
  const above = top >= LABEL_ROOM_ABOVE_PX;
  const towardLeft = Math.min(a.x, b.x) > ctx.paneWidth / 2;
  return {
    kind: "text",
    at: { x: towardLeft ? Math.max(a.x, b.x) : Math.min(a.x, b.x), y: above ? top - MEASURE_GAP : Math.max(a.y, b.y) + MEASURE_GAP },
    text,
    style: labelStyle(style, color),
    align: towardLeft ? "right" : "left",
    baseline: above ? "bottom" : "top",
    box: LABEL_BOX,
  };
}

export const thinStroke = (color: Color): Stroke => ({ color, width: 1, dash: "solid", pixelWidth: 1.5 });

export const levelEdge = (a: ScreenPoint, b: ScreenPoint, y: number, color: Color): Shape => ({ kind: "segment", a: { x: a.x, y }, b: { x: b.x, y }, stroke: thinStroke(color) });

export function cornerHandles(points: readonly DrawingPoint[], ctx: ToolContext): HandleSpec[] {
  const pair = screenPair(points, ctx);
  if (pair === null) return [];
  const replace = (i: number) => (pts: readonly DrawingPoint[], to: DrawingPoint) => pts.map((q, j) => (j === i ? to : q));
  return [
    { at: pair.a, move: replace(0) },
    { at: pair.b, move: replace(1) },
  ];
}

export function priceRangeText(p0: DrawingPoint, p1: DrawingPoint, ctx: ToolContext): string {
  const diff = p1.price - p0.price;
  const percent = ctx.units === "value" ? null : signedPercent(p0.price, p1.price);
  const change = `${diff > 0 ? "+" : ""}${ctx.formatPrice(diff)}`;
  return labelText([change, percent]);
}

const L = at<PriceRangeStyle>();
export const bandFill: Lens<PriceRangeStyle, Fill> = {
  get: (s) => s.up,
  set: (s, fill) => ({ ...s, up: fill, down: { ...s.down, color: fill.color } }),
};

export const pricerange = defineTool<PriceRangeStyle>({
  tool: "pricerange",
  group: "measure",
  label: "가격 범위",
  icon: "M5 4 H19 M5 20 H19 M12 6 V18 M9 9 L12 6 L15 9 M9 15 L12 18 L15 15",
  placement: { kind: "points", count: 2 },
  pointRoles: [
    { label: "시작", uses: "both" },
    { label: "끝", uses: "both" },
  ],
  defaultStyle: priceRangeDefaults,
  parseStyle: parsePriceRangeStyle,
  bar: { fill: bandFill, textColor: L("label", "color") },
  settings: {
    style: [
      { kind: "fill", label: "오름 띠", lens: L("up") },
      { kind: "fill", label: "내림 띠", lens: L("down") },
    ],
    text: [{ kind: "textStyle", label: "글자 모양", lens: L("label") }],
  },
  shapes({ points, style }, ctx) {
    const pair = screenPair(points, ctx);
    if (pair === null) return [];
    const { p0, p1, a, b } = pair;
    const fill = p1.price >= p0.price ? style.up : style.down;
    return [
      { kind: "rect", a, b, fill },
      levelEdge(a, b, a.y, fill.color),
      levelEdge(a, b, b.y, fill.color),
      measureLabel(a, b, priceRangeText(p0, p1, ctx), style.label, fill.color, ctx),
    ];
  },
  handles: ({ points }, ctx) => cornerHandles(points, ctx),
  axisLabels({ points, style, selected }, ctx) {
    if (!selected) return [];
    const [p0, p1] = points;
    const color = p0 !== undefined && p1 !== undefined && p1.price < p0.price ? style.down.color : style.up.color;
    return points.map((p) => ({ axis: "price", value: p.price, text: ctx.formatPrice(p.price), color }));
  },
});
