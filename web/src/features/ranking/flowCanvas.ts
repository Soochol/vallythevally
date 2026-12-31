import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type FlowFilter, type FlowPlot, type FlowStrand, pathAt, placeX, placeY } from "./rankingFlow";

export interface FlowInks {
  readonly up: string;
  readonly down: string;
  readonly text: string;
  readonly guide: string;
}

export interface FlowScene {
  readonly plot: FlowPlot;
  readonly strands: readonly FlowStrand[];
  readonly cells: number;
  readonly filter: FlowFilter;
  readonly pointed: SymbolCode | null;
  readonly strong: ReadonlySet<SymbolCode>;
  readonly guide: number | null;
}

export function readFlowInks(element: Element): FlowInks {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return { up: token("--up"), down: token("--down"), text: token("--text"), guide: token("--text-2") };
}

function dot(context: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
}

export function drawRankingFlow(context: CanvasRenderingContext2D, { plot, strands, cells, filter, pointed, strong, guide }: FlowScene, inks: FlowInks): void {
  context.lineCap = "round";
  context.lineJoin = "round";
  context.save();
  context.beginPath();
  context.rect(0, 0, plot.right + 8, plot.height);
  context.clip();
  const ordered = [...strands].sort((a, b) => Number(a.code === pointed) - Number(b.code === pointed));
  for (const { code, rank, rate, entered, path } of ordered) {
    const isPointed = code === pointed;
    const isStrong = filter !== "all" || entered || strong.has(code);
    context.strokeStyle = rate >= 0 ? inks.up : inks.down;
    context.fillStyle = context.strokeStyle;
    context.globalAlpha = pointed !== null ? (isPointed ? 1 : 0.12) : filter !== "all" ? 0.95 : isStrong ? 1 : 0.27;
    context.lineWidth = isPointed ? 2.75 : isStrong ? 2.1 : 1.25;
    context.beginPath();
    path.forEach((depth, at) => {
      const x = placeX(plot, at, cells);
      const y = placeY(plot, depth);
      const before = path[at - 1];
      if (before === undefined) return context.moveTo(x, y);
      const middle = (placeX(plot, at - 1, cells) + x) / 2;
      context.bezierCurveTo(middle, placeY(plot, before), middle, y, x, y);
    });
    context.stroke();
    if (rank !== null && rank <= plot.places && (isPointed || isStrong)) dot(context, plot.right, placeY(plot, rank), isPointed ? 3.5 : 2.75);
  }
  context.restore();
  if (guide === null) return;
  const x = placeX(plot, guide, cells);
  context.globalAlpha = 0.6;
  context.strokeStyle = inks.guide;
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(Math.round(x) + 0.5, 0);
  context.lineTo(Math.round(x) + 0.5, plot.height);
  context.stroke();
  const depth = pathAt(strands.find(({ code }) => code === pointed)?.path ?? [], guide);
  if (depth === null) return;
  context.globalAlpha = 1;
  context.fillStyle = inks.text;
  dot(context, x, placeY(plot, depth), 4);
}
