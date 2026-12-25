import type { Period } from "../../api/generated/Period";
import type { WindowId } from "../../layout/kinds";
import { fineSpan, type Frame } from "./anchor";
import type { FineSpan } from "./finePeriod";
import { hitTest, type Box, type HitItem, type Pane } from "./geometry";
import type { Interaction } from "./interaction";
import type { AxisLabel, HandleSpec, Shape, ToolContext } from "./toolSpec";
import { toolOf } from "./tools";
import type { Color, DrawingBody, DrawingId, DrawingScope, ScreenPoint } from "./types";

import type { MagnetStrength } from "./magnet";

export interface SnapIndicator {
  at: ScreenPoint;
  cursor?: ScreenPoint;
  searching?: boolean;
  tag: string;
  priceText: string;
  strength: MagnetStrength;
  inverted?: boolean;
}

export interface RenderItem extends HitItem {
  drawing: DrawingBody;
  handleSpecs: readonly HandleSpec[];
  labels: readonly AxisLabel[];
  selected?: boolean;
  textEditing?: boolean;
  hovered?: boolean;
  ghost?: boolean;
  boxHit?: boolean;
}
export interface RenderFrame {
  items: RenderItem[];
  preview: readonly Shape[];
  transient?: { shapes: readonly Shape[]; opacity: number };
  snapIndicator?: SnapIndicator | null;
  box: { start: ScreenPoint; end: ScreenPoint } | null;
  boxHits?: readonly DrawingId[];
  selectionGroupBox?: Box | null;
  clonePreview?: { count: number; at: ScreenPoint } | null;
  pane: Pane;
  ctx: ToolContext | null;
  editable: boolean;
}

export function inScope(scope: DrawingScope, layoutId: string, cellId: WindowId): boolean {
  return scope.kind === "symbol" || (scope.layoutId === layoutId && (scope.kind === "layout" || scope.windowId === cellId));
}
export function visible(d: DrawingBody, where: { layoutId: string; cellId: WindowId; period: Period; hideAll: boolean; hiddenIds?: readonly string[] }) {
  return !where.hideAll && !(where.hiddenIds?.includes(d.id) ?? false) && inScope(d.scope, where.layoutId, where.cellId) && (d.periods === null || d.periods.includes(where.period));
}
export function drawingInk(drawing: Pick<DrawingBody, "tool" | "style">): Color {
  const bar = toolOf(drawing.tool)?.bar;
  return bar?.lineColor?.get(drawing.style) ?? bar?.fill?.get(drawing.style).color ?? bar?.textColor?.get(drawing.style) ?? "$draw";
}
export function renderItem(drawing: DrawingBody, selected: boolean, ctx: ToolContext): RenderItem | null {
  const tool = toolOf(drawing.tool);
  if (!tool) return null;
  const input = { ...drawing, selected };
  const handleSpecs = selected ? tool.handles(input, ctx) : [];
  const anchors = tool.anchors ? tool.anchors(input, ctx) : tool.placement.kind === "freehand" ? [] : drawing.points.flatMap((point) => ctx.toScreen(point) ?? []);
  return { drawing, selected, id: drawing.id, z: drawing.z, shapes: tool.shapes(input, ctx), handles: handleSpecs.map((h) => h.at), anchors, handleSpecs, labels: tool.axisLabels(input, ctx) };
}
export function fineDemand(f: Frame, drawings: readonly DrawingBody[], ctx: ToolContext): FineSpan[] {
  return drawings.flatMap((drawing) => {
    const range = toolOf(drawing.tool)?.fineRange?.({ ...drawing, selected: false }, ctx);
    const span = range ? fineSpan(f, range.t1, range.t2) : null;
    return span ? [span] : [];
  });
}
export const frameHit = (frame: RenderFrame, p: ScreenPoint) => frame.editable ? hitTest(frame.items, p, frame.pane) : { kind: "empty" as const };

export function placementPreview(s: Extract<Interaction, { kind: "placing" | "drawing" }>, style: unknown, ctx: ToolContext): Shape[] {
  const points = s.kind === "placing" ? [...s.fixed, s.cursor] : s.points.length === 1 ? [s.points[0], s.points[0]] : s.points;
  const shapes = s.tool.shapes({ points, style, text: null, selected: true }, ctx);
  const vertices = s.kind === "placing" ? s.fixed : s.tool.placement.kind === "freehand" ? [] : s.points;
  for (const p of vertices) {
    const screen = ctx.toScreen(p);
    if (screen) shapes.push({ kind: "circle", c: screen, r: 4, stroke: { color: "$draw", width: 1, dash: "solid" }, fill: { on: true, color: "$chart-bg", opacity: 1 } });
  }
  return shapes;
}
