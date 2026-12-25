import { at, DOWN, defaultText, LABEL_BOX, labelStyle, labelText, readFill, readRecord, readTextStyle, UP } from "../styleKit";
import { type AxisLabel, defineTool, type Shape, type Tool, type ToolContext } from "../toolSpec";
import type { Color, DrawingPoint, Fill, ScreenPoint, TextStyle } from "../types";
import { levelEdge, signedPercent } from "./pricerange";

export type PositionSide = "long" | "short";

export interface PositionStyle {
  v: 1;
  profit: Fill;
  stop: Fill;
  label: TextStyle;
  riskBudget?: number;
}

export const positionDefaults = (): PositionStyle => ({
  v: 1,
  profit: { on: true, color: UP, opacity: 0.2 },
  stop: { on: true, color: DOWN, opacity: 0.2 },
  label: defaultText(),
});

export function parsePositionStyle(raw: unknown): PositionStyle {
  const d = positionDefaults();
  const o = readRecord(raw);
  const riskBudget = typeof o.riskBudget === "number" && Number.isFinite(o.riskBudget) && o.riskBudget > 0 ? Math.round(o.riskBudget) : undefined;
  return { ...o, v: 1, profit: readFill(o.profit, d.profit), stop: readFill(o.stop, d.stop), label: readTextStyle(o.label, d.label), ...(riskBudget === undefined ? {} : { riskBudget }) };
}

export const TARGET_RATIO = 0.1;
export const STOP_RATIO = 0.05;
export const WIDTH_BARS = 20;

const DIRECTION: Record<PositionSide, 1 | -1> = { long: 1, short: -1 };

const atLeast = (direction: number, price: number, bound: number) => direction * Math.max(direction * price, direction * bound);

export function placePosition(side: PositionSide, entry: DrawingPoint, ctx: ToolContext): DrawingPoint[] {
  const direction = DIRECTION[side];
  const right = ctx.shiftBars(entry.t, WIDTH_BARS) ?? entry.t;
  const scale = Math.abs(entry.price);
  return [entry, { t: right, price: entry.price + direction * scale * TARGET_RATIO }, { t: entry.t, price: entry.price - direction * scale * STOP_RATIO }];
}

export function riskReward(entry: number, target: number, stop: number): number | null {
  const risk = Math.abs(entry - stop);
  return risk === 0 ? null : Math.abs(target - entry) / risk;
}

type Trio = readonly [DrawingPoint, DrawingPoint, DrawingPoint];
const trio = (points: readonly DrawingPoint[]): Trio | null => {
  const [entry, target, stop] = points;
  return entry === undefined || target === undefined || stop === undefined ? null : [entry, target, stop];
};

function positionMoves(side: PositionSide) {
  const direction = DIRECTION[side];
  const edit = (change: (points: Trio, to: DrawingPoint, ctx: ToolContext) => Trio) => (points: readonly DrawingPoint[], to: DrawingPoint, ctx: ToolContext) => {
    const all = trio(points);
    return all === null ? [...points] : [...change(all, to, ctx)];
  };
  return {
    target: edit(([entry, target, stop], to) => [entry, { ...target, price: atLeast(direction, to.price, entry.price) }, stop]),
    stop: edit(([entry, target, stop], to) => [entry, target, { ...stop, price: atLeast(-direction, to.price, entry.price) }]),
    right: edit(([entry, target, stop], to, ctx) => {
      const earliest = Math.min(ctx.shiftBars(entry.t, 1) ?? entry.t, Math.max(target.t, entry.t));
      return [entry, { ...target, t: Math.max(to.t, earliest) }, stop];
    }),
    entry: edit(([entry, target, stop], to, ctx) => {
      const latest = Math.max(ctx.shiftBars(target.t, -1) ?? target.t, Math.min(entry.t, target.t));
      const price = Math.min(Math.max(to.price, Math.min(target.price, stop.price)), Math.max(target.price, stop.price));
      return [{ t: Math.min(to.t, latest), price }, target, stop];
    }),
  };
}

const ENTRY_COLOR: Color = "$text-2";
const LABEL_GAP_PX = 12;
const LABEL_ROOM_PX = 176;
const LABEL_SPACING = 1.35;

const apart = (y: number, entryY: number, spacing: number) => (y <= entryY ? Math.min(y, entryY - spacing) : Math.max(y, entryY + spacing));

function labelSide(left: number, right: number, paneWidth: number): { x: number; align: "left" | "right" } {
  if (right + LABEL_GAP_PX + LABEL_ROOM_PX <= paneWidth) return { x: right + LABEL_GAP_PX, align: "left" };
  if (left - LABEL_GAP_PX - LABEL_ROOM_PX >= 0) return { x: left - LABEL_GAP_PX, align: "right" };
  return { x: right - LABEL_GAP_PX, align: "right" };
}

const positionLabel = (at: ScreenPoint, text: string, style: TextStyle, color: Color, align: "left" | "right"): Shape => ({ kind: "text", at, text, style: labelStyle(style, color), align, baseline: "middle", box: LABEL_BOX });

function levelText(name: string, entry: number, price: number, ctx: ToolContext): string {
  return labelText([`${name} ${ctx.formatPrice(price)}`, signedPercent(entry, price)]);
}

function positionTool(side: PositionSide): Tool {
  const L = at<PositionStyle>();
  const moves = positionMoves(side);
  return defineTool<PositionStyle>({
    tool: side,
    group: "measure",
    label: side === "long" ? "매수 포지션" : "매도 포지션",
    icon: side === "long" ? "M4 5 H20 V19 H4 Z M4 12 H20 M9 9 L12 6 L15 9" : "M4 5 H20 V19 H4 Z M4 12 H20 M9 15 L12 18 L15 15",
    placement: { kind: "points", count: 3, oneClick: (entry, ctx) => placePosition(side, entry, ctx) },
    pointRoles: [
      { label: "진입", uses: "both" },
      { label: "목표", uses: "both" },
      { label: "손절", uses: "price" },
    ],
    defaultStyle: positionDefaults,
    parseStyle: parsePositionStyle,
    bar: {
      textColor: L("label", "color"),
      riskBudget: {
        get: (s) => s.riskBudget ?? 0,
        set: (s, v) => {
          if (v <= 0) {
            const { riskBudget: _, ...rest } = s;
            return rest;
          }
          return { ...s, riskBudget: Math.round(v) };
        },
      },
    },
    settings: {
      style: [
        { kind: "fill", label: "목표 띠", lens: L("profit") },
        { kind: "fill", label: "손절 띠", lens: L("stop") },
      ],
      text: [{ kind: "textStyle", label: "글자 모양", lens: L("label") }],
    },
    shapes({ points, style }, ctx) {
      const [entry, target, stop] = points;
      const a = entry === undefined ? null : ctx.toScreen(entry);
      const right = target === undefined ? null : ctx.xOf(target.t);
      if (entry === undefined || a === null || right === null) return [];
      const shown = { left: Math.max(Math.min(a.x, right), 0), right: Math.min(Math.max(a.x, right), ctx.paneWidth) };
      const { x, align } = labelSide(shown.left, shown.right, ctx.paneWidth);
      const spacing = style.label.size * LABEL_SPACING;
      const labelled = shown.left < shown.right;
      const shapes: Shape[] = [];
      const level = (point: DrawingPoint | undefined, name: string, fill: Fill) => {
        const y = point === undefined ? null : ctx.yOf(point.price);
        if (point === undefined || y === null) return;
        shapes.push({ kind: "rect", a, b: { x: right, y }, fill }, levelEdge(a, { x: right, y }, y, fill.color));
        if (labelled) shapes.push(positionLabel({ x, y: apart(y, a.y, spacing) }, levelText(name, entry.price, point.price, ctx), style.label, fill.color, align));
      };
      level(target, "목표", style.profit);
      level(stop, "손절", style.stop);
      shapes.push(levelEdge(a, { x: right, y: a.y }, a.y, ENTRY_COLOR));
      const ratio = target === undefined || stop === undefined ? null : riskReward(entry.price, target.price, stop.price);
      if (labelled) {
        const riskPerUnit = stop === undefined ? 0 : Math.abs(entry.price - stop.price);
        const qty = style.riskBudget && riskPerUnit > 0 ? Math.floor(style.riskBudget / riskPerUnit) : 0;
        const text = labelText([
          `진입 ${ctx.formatPrice(entry.price)}`,
          ratio === null ? null : `손익비 ${ratio.toFixed(2)}`,
          qty > 0 ? `${qty.toLocaleString("ko-KR")}주` : null,
        ]);
        shapes.push(positionLabel({ x, y: a.y }, text, style.label, "$text", align));
      }
      return shapes;
    },
    setPoint(points, index, to, ctx) {
      if (index === 0) return moves.entry(points, to, ctx);
      if (index === 1) return moves.right(moves.target(points, to, ctx), to, ctx);
      if (index === 2) return moves.stop(points, to, ctx);
      return [...points];
    },
    handles({ points, style }, ctx) {
      const all = trio(points);
      if (all === null) return [];
      const [entry, target, stop] = all;
      const a = ctx.toScreen(entry);
      const right = ctx.xOf(target.t);
      const yTarget = ctx.yOf(target.price);
      const yStop = ctx.yOf(stop.price);
      if (a === null || right === null || yTarget === null || yStop === null) return [];
      return [
        { at: { x: a.x, y: yTarget }, color: style.profit.color, move: moves.target },
        { at: { x: a.x, y: yStop }, color: style.stop.color, move: moves.stop },
        { at: { x: right, y: a.y }, color: ENTRY_COLOR, move: moves.right },
        { at: a, color: ENTRY_COLOR, move: moves.entry },
      ];
    },
    axisLabels({ points, style, selected }, ctx) {
      const all = trio(points);
      if (!selected || all === null) return [];
      const [entry, target, stop] = all;
      const label = (price: number, color: string): AxisLabel => ({ axis: "price", value: price, text: ctx.formatPrice(price), color });
      return [label(entry.price, ENTRY_COLOR), label(target.price, style.profit.color), label(stop.price, style.stop.color)];
    },
  });
}

export const long = positionTool("long");
export const short = positionTool("short");
