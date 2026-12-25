import type { Shape, ToolContext } from "../toolSpec";
import { UP, DOWN, DRAW } from "../styleKit";
import { datePriceRangeText } from "../tools/datepricerange";
import { levelEdge, measureLabel } from "../tools/pricerange";
import type { DrawingPoint, TextStyle } from "../types";
import type { ModeSpec } from ".";

const LABEL_STYLE: TextStyle = { color: DRAW, size: 12, bold: false, italic: false };

export function measureShapes(start: DrawingPoint, end: DrawingPoint, ctx: ToolContext): Shape[] {
  const a = ctx.toScreen(start);
  const b = ctx.toScreen(end);
  if (a === null || b === null) return [];
  const rising = end.price >= start.price;
  const color = rising ? UP : DOWN;
  const fill = { on: true, color, opacity: 0.12 };
  return [
    { kind: "rect", a, b, fill },
    levelEdge(a, b, a.y, color),
    levelEdge(a, b, b.y, color),
    measureLabel(a, b, datePriceRangeText(start, end, ctx), LABEL_STYLE, color, ctx),
  ];
}

export const measure: ModeSpec = {
  id: "measure",
  label: "빠른 측정",
  icon: "M3 15 L15 3 L21 9 L9 21 Z M11 7 L13 9 M8 10 L10 12 M5 13 L7 15",
  preview() {
    return [];
  },
  finish() {
    return { ops: [] };
  },
};
