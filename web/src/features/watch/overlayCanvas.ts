import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type DayPoint, rateAt } from "./dayLine";
import { type OverlayPlot, plotX, plotY, type Strand, type StrandLabel } from "./overlayModel";

export interface OverlayInks {
  readonly up: string;
  readonly down: string;
  readonly flat: string;
  readonly guide: string;
  readonly surface: string;
}

export interface OverlayScene {
  readonly plot: OverlayPlot;
  readonly strands: readonly Strand[];
  readonly labels: readonly StrandLabel[];
  readonly labelHeight: number;
  readonly share: number;
  readonly pointed: SymbolCode | null;
  readonly selected: SymbolCode | null;
  readonly guide: number | null;
}

const FLAT_RATE = 0.005;
const GHOST_ALPHA = 0.07;
const DIMMED_ALPHA = 0.13;
const STRONG_RATE = 12;

export function readOverlayInks(element: Element): OverlayInks {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return { up: token("--up"), down: token("--down"), flat: token("--text-3"), guide: token("--text-2"), surface: token("--surface") };
}

const inkOf = (rate: number, inks: OverlayInks) => (Math.abs(rate) < FLAT_RATE ? inks.flat : rate > 0 ? inks.up : inks.down);
const thin = (ink: string, percent: number) => `color-mix(in srgb, ${ink} ${percent}%, transparent)`;

function until(points: readonly DayPoint[], share: number): DayPoint[] {
  const passed = points.filter((point) => point.x < share);
  const rate = rateAt(points, share);
  return rate === null ? [] : [...passed, { x: share, rate }];
}

function tracePath(points: readonly DayPoint[], plot: OverlayPlot): Path2D {
  const path = new Path2D();
  const at = points.map(({ x, rate }) => [plotX(plot, x), plotY(plot, rate)] as const);
  at.forEach(([x, y], index) => {
    if (index === 0) return path.moveTo(x, y);
    const next = at[index + 1];
    if (next === undefined) path.lineTo(x, y);
    else path.quadraticCurveTo(x, y, (x + next[0]) / 2, (y + next[1]) / 2);
  });
  return path;
}

export function drawOverlay(context: CanvasRenderingContext2D, scene: OverlayScene, inks: OverlayInks): void {
  const { plot, share, pointed, selected } = scene;
  const base = plotY(plot, 0);
  context.lineCap = "round";
  context.lineJoin = "round";
  context.globalAlpha = 0.55;
  context.strokeStyle = inks.flat;
  context.lineWidth = 1;
  context.setLineDash([1, 4]);
  context.beginPath();
  context.moveTo(plot.left, base);
  context.lineTo(plot.right, base);
  context.stroke();
  context.setLineDash([]);

  const tops = new Map(scene.labels.map(({ code, top }) => [code, top]));
  const weight = ({ code }: Strand) => (code === pointed ? 2 : code === selected ? 1 : 0);
  const order = [...scene.strands].sort((a, b) => weight(a) - weight(b));
  for (const strand of order) {
    const points = until(strand.points, share);
    const last = points.at(-1);
    if (last === undefined) continue;
    const isPointed = strand.code === pointed;
    const isSelected = strand.code === selected;
    const ink = inkOf(last.rate, inks);
    const endX = plotX(plot, last.x);
    const endY = plotY(plot, last.rate);
    const path = tracePath(points, plot);
    const strong = isPointed || (pointed === null && isSelected);
    if (strong && strand.shownInFilter) {
      const area = new Path2D(path);
      area.lineTo(endX, base);
      area.lineTo(plotX(plot, points[0]!.x), base);
      area.closePath();
      const fill = context.createLinearGradient(plot.left, 0, plot.right, 0);
      fill.addColorStop(0, thin(ink, 0));
      fill.addColorStop(0.65, thin(ink, isPointed ? 24 : 15));
      fill.addColorStop(1, thin(ink, 4));
      context.globalAlpha = 1;
      context.fillStyle = fill;
      context.fill(area);
    }
    const top = tops.get(strand.code);
    if (top !== undefined) {
      const labelY = top + scene.labelHeight / 2;
      const labelX = plot.right + 24;
      path.bezierCurveTo(endX + 12, endY, labelX - 14, labelY, labelX, labelY);
    }
    const stroke = context.createLinearGradient(plot.left, 0, Math.max(plot.left + 1, endX), 0);
    stroke.addColorStop(0, thin(ink, isPointed ? 45 : isSelected ? 30 : 5));
    stroke.addColorStop(0.45, thin(ink, isPointed || isSelected ? 80 : 42));
    stroke.addColorStop(1, ink);
    context.globalAlpha = !strand.shownInFilter ? GHOST_ALPHA : pointed !== null ? (isPointed ? 1 : DIMMED_ALPHA) : isSelected ? 1 : 0.26 + 0.6 * Math.min(1, Math.abs(last.rate) / STRONG_RATE);
    context.strokeStyle = stroke;
    context.lineWidth = isPointed || isSelected ? 2.2 : 1.25;
    context.stroke(path);
  }

  if (scene.guide === null) return;
  const x = plotX(plot, scene.guide);
  context.globalAlpha = 0.6;
  context.strokeStyle = inks.guide;
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(Math.round(x) + 0.5, 0);
  context.lineTo(Math.round(x) + 0.5, plot.height);
  context.stroke();
  const strand = scene.strands.find(({ code }) => code === pointed);
  const rate = strand === undefined ? null : rateAt(strand.points, scene.guide);
  if (rate === null) return;
  const y = plotY(plot, rate);
  context.globalAlpha = 1;
  for (const [radius, ink] of [[6, inks.surface], [4, inkOf(rate, inks)]] as const) {
    context.fillStyle = ink;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
}
