import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, IPanePrimitive, PrimitiveHoveredItem, SeriesAttachedParameter } from "lightweight-charts";
import { contrastRatio, over, parseColor } from "../../styles/colorMath";
import { drawingInk, frameHit, type RenderFrame, type SnapIndicator } from "./frame";
import { extendedSegment, HANDLE_DIAMETER_PX, type Box } from "./geometry";
import { WEAK_RADIUS_PX } from "./magnet";
import { prepareText, textFont, textLayout, type TextMeasure } from "./textLayout";
import type { Shape } from "./toolSpec";
import type { Fill, ScreenPoint, Stroke } from "./types";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];
const dash = { solid: [], dashed: [7, 5], dotted: [2, 4] };

let colorTheme: string | null = null;
const colorCache = new Map<string, string>();

export function drawingColor(color: string): string {
  if (!color.startsWith("$")) return color;
  if (typeof document === "undefined") return "#12b5a5";
  const root = document.documentElement;
  const theme = root.dataset.theme ?? "";
  if (theme !== colorTheme) {
    colorTheme = theme;
    colorCache.clear();
  }
  const hit = colorCache.get(color);
  if (hit !== undefined) return hit;
  const resolved = getComputedStyle(root).getPropertyValue(`--${color.slice(1)}`).trim() || "#12b5a5";
  colorCache.set(color, resolved);
  return resolved;
}
const TEXT_HALO_PX = 6;
const HANDLE_RIM_PX = 1.5;
const HANDLE_GLOW_PX = 6;
const HANDLE_GLOW_OPACITY = 0.16;
const AXIS_TINT = 0.16;

function contrastOf(foreground: string, background: string): number | null {
  try { return contrastRatio(parseColor(foreground), parseColor(background)); } catch { return null; }
}
export function inkOn(background: string): string {
  const dark = drawingColor("$on-data"); const light = drawingColor("$text");
  const onDark = contrastOf(dark, background); const onLight = contrastOf(light, background);
  return onLight !== null && (onDark === null || onLight > onDark) ? light : dark;
}
function tintOnChart(color: string): string {
  const base = drawingColor("$chart-bg");
  try {
    const { r, g, b } = over({ ...parseColor(color), a: AXIS_TINT }, parseColor(base));
    return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
  } catch {
    return base;
  }
}
function haloLines(c: CanvasRenderingContext2D, lines: readonly { text: string; x: number; y: number }[]) {
  c.lineWidth = TEXT_HALO_PX; c.lineJoin = "round"; c.setLineDash([]);
  c.strokeStyle = drawingColor("$chart-bg");
  for (const line of lines) c.strokeText(line.text, line.x, line.y);
}
function paintNode(c: CanvasRenderingContext2D, at: ScreenPoint, ink: string) {
  const radius = HANDLE_DIAMETER_PX / 2;
  const disc = (r: number, color: string, opacity: number) => {
    c.beginPath(); c.arc(at.x, at.y, r, 0, Math.PI * 2);
    c.globalAlpha = opacity; c.fillStyle = color; c.fill();
  };
  c.save();
  disc(radius + HANDLE_GLOW_PX, ink, HANDLE_GLOW_OPACITY);
  disc(radius + HANDLE_RIM_PX, drawingColor("$chart-bg"), 1);
  disc(radius, ink, 1);
  c.restore();
}
function stroke(c: CanvasRenderingContext2D, s: Stroke | undefined) {
  if (!s) return;
  c.save();
  if (s.opacity !== undefined) c.globalAlpha *= s.opacity;
  c.strokeStyle = drawingColor(s.color); c.lineWidth = s.pixelWidth ?? s.width;
  if (s.cap) { c.lineCap = s.cap; c.lineJoin = s.cap === "round" ? "round" : "miter"; }
  c.setLineDash(dash[s.dash]); c.stroke();
  c.restore();
}
function fill(c: CanvasRenderingContext2D, f: Fill | undefined) {
  if (!f?.on) return;
  c.save(); c.globalAlpha = f.opacity; c.fillStyle = drawingColor(f.color); c.fill(); c.restore();
}
function arrow(c: CanvasRenderingContext2D, from: ScreenPoint, to: ScreenPoint, s: Stroke) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x); const size = 7 + s.width;
  c.beginPath(); c.moveTo(to.x - size * Math.cos(angle - 0.45), to.y - size * Math.sin(angle - 0.45));
  c.lineTo(to.x, to.y); c.lineTo(to.x - size * Math.cos(angle + 0.45), to.y - size * Math.sin(angle + 0.45)); stroke(c, { ...s, dash: "solid" });
}

function canvasTextMeasure(c: CanvasRenderingContext2D): TextMeasure {
  return (text, style) => {
    c.font = textFont(style); c.textAlign = "left"; c.textBaseline = "top";
    const m = c.measureText(text);
    return { width: m.width, height: style.size * 1.2, ink: { x1: -m.actualBoundingBoxLeft, y1: -m.actualBoundingBoxAscent, x2: m.actualBoundingBoxRight, y2: m.actualBoundingBoxDescent } };
  };
}

export function paintShape(c: CanvasRenderingContext2D, s: Shape, pane: { width: number; height: number }) {
  c.save(); c.beginPath();
  switch (s.kind) {
    case "segment": {
      const { a, b } = extendedSegment(s.a, s.b, s.extend ?? "none", pane);
      c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); stroke(c, s.stroke);
      if (s.ends?.left === "arrow") arrow(c, s.b, s.a, s.stroke);
      if (s.ends?.right === "arrow") arrow(c, s.a, s.b, s.stroke);
      break;
    }
    case "polyline":
      s.points.forEach((p, i) => i === 0 ? c.moveTo(p.x, p.y) : c.lineTo(p.x, p.y));
      if (s.closed) c.closePath(); fill(c, s.fill); stroke(c, s.stroke); break;
    case "rect": {
      const x1 = s.extend === "left" || s.extend === "both" ? 0 : Math.min(s.a.x, s.b.x);
      const x2 = s.extend === "right" || s.extend === "both" ? pane.width : Math.max(s.a.x, s.b.x);
      c.rect(x1, Math.min(s.a.y, s.b.y), x2 - x1, Math.abs(s.b.y - s.a.y)); fill(c, s.fill); stroke(c, s.stroke); break;
    }
    case "ellipse":
      c.ellipse((s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2, Math.abs(s.b.x - s.a.x) / 2, Math.abs(s.b.y - s.a.y) / 2, 0, 0, Math.PI * 2); fill(c, s.fill); stroke(c, s.stroke); break;
    case "circle": c.arc(s.c.x, s.c.y, s.r, 0, Math.PI * 2); fill(c, s.fill); stroke(c, s.stroke); break;
    case "hband": c.rect(s.x1, s.y1, s.x2 - s.x1, s.y2 - s.y1); fill(c, s.fill); break;
    case "vline": c.moveTo(s.x, 0); c.lineTo(s.x, pane.height); stroke(c, s.stroke); break;
    case "text": {
      const layout = textLayout(s, canvasTextMeasure(c)); c.font = layout.font;
      c.translate(s.at.x, s.at.y); if (s.orientation === "vertical") c.rotate(-Math.PI / 2);
      const b = layout.box;
      c.beginPath(); c.rect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1); fill(c, s.box?.background); stroke(c, s.box?.border);
      const ink = drawingColor(s.style.color);
      c.textAlign = "left"; c.textBaseline = "top"; c.fillStyle = ink;
      if (!s.box?.background?.on) haloLines(c, layout.lines);
      for (const line of layout.lines) c.fillText(line.text, line.x, line.y);
      break;
    }
  }
  c.restore();
}

let badgeFontKey: string | null = null;
let cachedBadgeFont = "600 12px monospace";

function canvasMonoBadgeFont(): string {
  if (typeof document === "undefined") return cachedBadgeFont;
  const root = document.documentElement;
  const key = `${root.dataset.theme ?? ""}:${root.dataset.density ?? ""}`;
  if (key === badgeFontKey) return cachedBadgeFont;
  badgeFontKey = key;
  const styles = getComputedStyle(root);
  const size = styles.getPropertyValue("--fs-xs").trim() || "12px";
  const family = styles.getPropertyValue("--font-mono").trim() || "monospace";
  cachedBadgeFont = `600 ${size} ${family}`;
  return cachedBadgeFont;
}

function paintPillBadge(c: CanvasRenderingContext2D, text: string, x: number, y: number, background: string, pane: { width: number; height: number }) {
  const ink = inkOn(background);
  c.save();
  c.font = canvasMonoBadgeFont();
  const padX = 6;
  const h = 20;
  const w = c.measureText(text).width + padX * 2;
  const bx = Math.max(4, Math.min(pane.width - w - 4, x));
  const by = Math.max(4, Math.min(pane.height - h - 4, y));
  c.fillStyle = background;
  c.beginPath();
  if (typeof c.roundRect === "function") c.roundRect(bx, by, w, h, 5);
  else c.rect(bx, by, w, h);
  c.fill();
  c.fillStyle = ink;
  c.textAlign = "left";
  c.textBaseline = "middle";
  c.fillText(text, bx + padX, by + h / 2 + 0.5);
  c.restore();
}

function paintGroupBox(c: CanvasRenderingContext2D, box: Box, pane: { width: number; height: number }) {
  const accent = drawingColor("$accent");
  const pad = 6;
  const x1 = Math.max(1, box.x1 - pad);
  const y1 = Math.max(1, box.y1 - pad);
  const x2 = Math.min(pane.width - 1, box.x2 + pad);
  const y2 = Math.min(pane.height - 1, box.y2 + pad);
  if (x2 <= x1 || y2 <= y1) return;
  c.save();
  c.fillStyle = accent;
  c.globalAlpha = 0.06;
  c.fillRect(x1, y1, x2 - x1, y2 - y1);
  c.globalAlpha = 0.4;
  c.strokeStyle = accent;
  c.lineWidth = 1;
  c.strokeRect(x1, y1, x2 - x1, y2 - y1);
  c.restore();
}

const SNAP_LABEL_GAP_PX = 10;
const SNAP_LABEL_ROOM_PX = 120;
const SNAP_LABEL_HEIGHT_PX = 36;

function paintSnapIndicator(c: CanvasRenderingContext2D, snap: SnapIndicator, pane: { width: number; height: number }) {
  const accent = drawingColor(snap.strength === "strong" ? "$warning" : "$accent");
  const { x, y } = snap.at;
  c.save();
  if (snap.searching) {
    c.beginPath();
    c.arc(x, y, WEAK_RADIUS_PX, 0, Math.PI * 2);
    c.strokeStyle = accent;
    c.globalAlpha = 0.34;
    c.lineWidth = 1.2;
    c.setLineDash([3, 3]);
    c.stroke();
    c.restore();
    return;
  }
  if (snap.strength === "weak") {
    c.beginPath();
    c.arc(x, y, WEAK_RADIUS_PX, 0, Math.PI * 2);
    c.strokeStyle = accent;
    c.globalAlpha = 0.28;
    c.lineWidth = 1.2;
    c.setLineDash([3, 3]);
    c.stroke();
    c.setLineDash([]);
    c.globalAlpha = 1;
  } else if (snap.cursor) {
    c.beginPath();
    c.moveTo(snap.cursor.x, snap.cursor.y);
    c.lineTo(x, y);
    c.strokeStyle = accent;
    c.globalAlpha = 0.68;
    c.lineWidth = 1.3;
    c.setLineDash([3, 3]);
    c.stroke();
    c.setLineDash([]);
    c.globalAlpha = 1;
  }
  c.beginPath();
  c.arc(x, y, 10, 0, Math.PI * 2);
  c.fillStyle = accent;
  c.globalAlpha = 0.2;
  c.fill();
  c.globalAlpha = 1;
  c.beginPath();
  c.arc(x, y, 5, 0, Math.PI * 2);
  c.fillStyle = drawingColor("$chart-bg");
  c.fill();
  c.strokeStyle = accent;
  c.lineWidth = 2;
  c.stroke();
  c.restore();
  const towardLeft = x + SNAP_LABEL_ROOM_PX > pane.width;
  const below = y < SNAP_LABEL_HEIGHT_PX;
  paintShape(c, {
    kind: "text",
    at: { x: x + (towardLeft ? -SNAP_LABEL_GAP_PX : SNAP_LABEL_GAP_PX), y: y + (below ? SNAP_LABEL_GAP_PX : -SNAP_LABEL_GAP_PX) },
    text: `${snap.tag} ${snap.priceText}`,
    style: { color: "$text", size: 12, bold: false, italic: false },
    align: towardLeft ? "right" : "left",
    baseline: below ? "top" : "bottom",
  }, pane);
}

export class DrawingLayer implements ISeriesPrimitive {
  private frame: RenderFrame;
  private requestUpdate: (() => void) | null = null;
  private prices: ISeriesPrimitiveAxisView[] = [];
  private times: ISeriesPrimitiveAxisView[] = [];
  private readonly views: readonly IPrimitivePaneView[];
  private readonly measure: TextMeasure;
  private readonly fontsLoaded = () => this.refresh();
  private attachment = 0;

  constructor(private build: () => RenderFrame, private onUpdate?: () => void) {
    const context = document.createElement("canvas").getContext("2d");
    if (!context) throw new Error("Drawing text canvas unavailable");
    this.measure = canvasTextMeasure(context);
    this.frame = this.prepare(build());
    this.views = [{ zOrder: () => "normal", renderer: () => ({ draw: (target: Target) => this.draw(target) }) }];
  }
  attached(p: SeriesAttachedParameter) {
    this.requestUpdate = p.requestUpdate;
    const attachment = ++this.attachment;
    document.fonts.addEventListener("loadingdone", this.fontsLoaded);
    void document.fonts.ready.then(() => { if (this.attachment === attachment) this.refresh(); });
    this.refresh();
  }
  detached() { this.attachment++; document.fonts.removeEventListener("loadingdone", this.fontsLoaded); this.requestUpdate = null; }
  refresh() { this.updateAllViews(); this.requestUpdate?.(); }
  current() { return this.frame; }
  paneViews() { return this.views; }
  priceAxisViews() { return this.prices; }
  timeAxisViews() { return this.times; }

  private prepare(frame: RenderFrame): RenderFrame {
    const shape = (s: Shape) => s.kind === "text" ? prepareText(s, this.measure) : s;
    return { ...frame, items: frame.items.map((item) => ({ ...item, shapes: item.shapes.map(shape) })), preview: frame.preview.map(shape),
      transient: frame.transient ? { ...frame.transient, shapes: frame.transient.shapes.map(shape) } : undefined };
  }

  updateAllViews() {
    this.frame = this.prepare(this.build()); this.prices = []; this.times = [];
    const ctx = this.frame.ctx;
    if (ctx) {
      for (const item of this.frame.items) for (const label of item.labels) {
        const coordinate = label.axis === "price" ? ctx.yOf(label.value) : ctx.xOf(label.value);
        if (coordinate === null) continue;
        const max = label.axis === "price" ? this.frame.pane.height : this.frame.pane.width;
        const ink = drawingColor(label.color); const back = item.selected ? tintOnChart(ink) : drawingColor("$chart-bg");
        const view: ISeriesPrimitiveAxisView = { coordinate: () => coordinate, text: () => label.text, textColor: () => ink, backColor: () => back, visible: () => coordinate >= 0 && coordinate <= max };
        (label.axis === "price" ? this.prices : this.times).push(view);
      }
    }
    this.onUpdate?.();
  }
  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const hit = frameHit(this.current(), { x, y });
    return hit.kind === "empty" ? null : { externalId: hit.id, zOrder: "normal", cursorStyle: hit.kind === "handle" ? "grab" : "move", hitTestPriority: hit.kind === "handle" ? 2 : hit.part === "line" ? 1 : 0 };
  }
  private draw(target: Target) {
    target.useMediaCoordinateSpace(({ context: c }) => {
      const f = this.frame;
      for (const item of f.items) {
        c.save();
        if (item.ghost) c.globalAlpha = 0.58;
        for (const s of item.shapes) if (!item.textEditing || s.kind !== "text") paintShape(c, s, f.pane);
        c.restore();
        if (item.textEditing) continue;
        const ink = drawingColor(drawingInk(item.drawing));
        if ((item.hovered || item.boxHit) && item.handles.length === 0) for (const p of item.anchors ?? []) paintNode(c, p, ink);
        item.handles.forEach((p, i) => {
          const color = item.handleSpecs[i]?.color;
          paintNode(c, p, color === undefined ? ink : drawingColor(color));
        });
      }
      if (f.selectionGroupBox) paintGroupBox(c, f.selectionGroupBox, f.pane);
      for (const s of f.preview) paintShape(c, s, f.pane);
      if (f.transient) { c.save(); c.globalAlpha = f.transient.opacity; for (const s of f.transient.shapes) paintShape(c, s, f.pane); c.restore(); }
      if (f.box) {
        const { start: a, end: b } = f.box;
        paintShape(c, { kind: "rect", a, b, stroke: { color: "$accent", width: 1, dash: "solid", opacity: 0.6 }, fill: { on: true, color: "$accent", opacity: 0.07 } }, f.pane);
        const hitCount = f.boxHits?.length ?? 0;
        if (hitCount > 0) {
          paintShape(c, { kind: "text", at: { x: b.x + (b.x >= a.x ? 8 : -8), y: b.y }, text: `${hitCount}개`, style: { color: "$text", size: 12, bold: false, italic: false }, align: b.x >= a.x ? "left" : "right", baseline: "middle" }, f.pane);
        }
      }
      if (f.clonePreview && f.clonePreview.count > 0) {
        const { count, at } = f.clonePreview;
        paintPillBadge(c, `+ ${count}개 복제`, at.x + 14, at.y - 24, drawingColor("$warning"), f.pane);
      }
      if (f.snapIndicator) paintSnapIndicator(c, f.snapIndicator, f.pane);
    });
  }
}

export class VLinePaneLayer implements IPanePrimitive {
  constructor(private lines: () => readonly Extract<Shape, { kind: "vline" }>[], private height: () => number) {}
  paneViews(): readonly IPrimitivePaneView[] {
    return [{ zOrder: () => "normal", renderer: () => ({ draw: (target: Target) => target.useMediaCoordinateSpace(({ context }) => {
      for (const s of this.lines()) if (s.allPanes) paintShape(context, s, { width: 0, height: this.height() });
    }) }) }];
  }
}
