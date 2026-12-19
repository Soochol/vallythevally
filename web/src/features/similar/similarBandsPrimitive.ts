import type {
  IPrimitivePaneRenderer,
  ISeriesApi,
  ISeriesPrimitive,
  ITimeScaleApi,
  Logical,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { ChartExtension, ChartHost, ExtensionFactory } from "../../chart/extensions";
import { subscribeTheme } from "../../persist/theme";
import {
  afterFlowPixels,
  BAND_VERTICAL_INSET,
  bandHeight,
  bandPixels,
  EMPTY_BAND_SCENE,
  isSceneEmpty,
  type BandPixels,
  type SimilarBandScene,
} from "./similarBands";

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface BandPalette {
  readonly caseLine: string;
  readonly caseFill: string;
  readonly accent: string;
  readonly accentFill: string;
  readonly accentInk: string;
  readonly danger: string;
  readonly dangerFill: string;
  readonly surface: string;
  readonly boundaryLine: string;
  readonly radius: number;
}

export interface BandGeometry {
  readonly width: number;
  readonly height: number;
  readonly barSpacing: number;
  logicalToX(index: number): number | null;
}

const BORDER_WIDTH = 1.5;
const AFTER_SHADE_ALPHA = 0.42;
const HANDLE_WIDTH = 8;
const HANDLE_HEIGHT = 28;
const FALLBACK_BAR_SPACING = 8;

export function readBandPalette(el: Element): BandPalette {
  const style = getComputedStyle(el);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const radius = Number.parseFloat(token("--r-s"));
  return {
    caseLine: token("--case"),
    caseFill: token("--case-soft"),
    accent: token("--accent"),
    accentFill: token("--accent-soft"),
    accentInk: token("--accent-ink"),
    danger: token("--danger"),
    dangerFill: token("--danger-soft"),
    surface: token("--surface"),
    boundaryLine: token("--line-strong"),
    radius: Number.isFinite(radius) ? radius : 2,
  };
}

export function readBarSpacing(timeScale: Pick<ITimeScaleApi<Time>, "options">): number {
  const spacing = timeScale.options().barSpacing;
  return Number.isFinite(spacing) && spacing > 0 ? spacing : FALLBACK_BAR_SPACING;
}

function boxPath(ctx: CanvasRenderingContext2D, pixels: BandPixels, top: number, height: number, radius: number, inset: number): void {
  ctx.beginPath();
  ctx.roundRect(pixels.left + inset, top + inset, pixels.right - pixels.left - inset * 2, height - inset * 2, radius);
}

function drawBox(
  ctx: CanvasRenderingContext2D,
  pixels: BandPixels,
  top: number,
  height: number,
  radius: number,
  line: string,
  fill: string,
  dashed: boolean,
): void {
  ctx.save();
  boxPath(ctx, pixels, top, height, radius, 0);
  ctx.fillStyle = fill;
  ctx.fill();
  boxPath(ctx, pixels, top, height, radius, BORDER_WIDTH / 2);
  ctx.lineWidth = BORDER_WIDTH;
  ctx.strokeStyle = line;
  if (dashed) ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.restore();
}

function drawHandle(ctx: CanvasRenderingContext2D, x: number, middleY: number, palette: BandPalette): void {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x - HANDLE_WIDTH / 2, middleY - HANDLE_HEIGHT / 2, HANDLE_WIDTH, HANDLE_HEIGHT, HANDLE_WIDTH / 2);
  ctx.fillStyle = palette.accent;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.accentInk;
  ctx.stroke();
  ctx.restore();
}

export function drawSimilarBands(
  ctx: CanvasRenderingContext2D,
  scene: SimilarBandScene,
  geometry: BandGeometry,
  palette: BandPalette,
): void {
  const { width, height, barSpacing, logicalToX } = geometry;
  if (width <= 0 || height <= 0) return;
  const top = BAND_VERTICAL_INSET;
  const boxHeight = bandHeight(height);

  if (scene.caseRange !== null && scene.afterEndIdx !== null) {
    const after = afterFlowPixels(scene.caseRange, scene.afterEndIdx, logicalToX, barSpacing, width);
    if (after !== null) {
      ctx.save();
      ctx.globalAlpha = AFTER_SHADE_ALPHA;
      ctx.fillStyle = palette.surface;
      ctx.fillRect(after.left, top, after.right - after.left, boxHeight);
      ctx.restore();
      if (after.boundaryX !== null) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(after.boundaryX, top);
        ctx.lineTo(after.boundaryX, top + boxHeight);
        ctx.lineWidth = 1;
        ctx.strokeStyle = palette.boundaryLine;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  if (scene.caseRange !== null) {
    const pixels = bandPixels(scene.caseRange, logicalToX, barSpacing, width);
    if (pixels !== null) drawBox(ctx, pixels, top, boxHeight, palette.radius, palette.caseLine, palette.caseFill, true);
  }

  const selection = scene.selection;
  if (selection !== null) {
    const pixels = bandPixels(selection.range, logicalToX, barSpacing, width);
    if (pixels !== null) {
      const clamped = selection.clamped !== null;
      drawBox(
        ctx,
        pixels,
        top,
        boxHeight,
        palette.radius,
        clamped ? palette.danger : palette.accent,
        clamped ? palette.dangerFill : palette.accentFill,
        false,
      );
      if (!selection.draft) {
        const middleY = top + boxHeight / 2;
        drawHandle(ctx, pixels.left, middleY, palette);
        drawHandle(ctx, pixels.right, middleY, palette);
      }
    }
  }
}

export class SimilarBandSource {
  private current: SimilarBandScene = EMPTY_BAND_SCENE;
  private readonly listeners = new Set<() => void>();

  get(): SimilarBandScene {
    return this.current;
  }

  set(next: SimilarBandScene): void {
    if (next === this.current) return;
    this.current = next;
    this.listeners.forEach((listener) => listener());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}

class SimilarBandsPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdate: (() => void) | null = null;
  private readonly views = [{
    zOrder: () => "normal" as const,
    renderer: (): IPrimitivePaneRenderer => ({ draw: (target) => this.draw(target) }),
  }];

  constructor(
    private readonly timeScale: () => ITimeScaleApi<Time>,
    private readonly scene: () => SimilarBandScene,
    private readonly palette: () => BandPalette,
  ) {}

  attached({ requestUpdate }: { requestUpdate: () => void }): void {
    this.requestUpdate = requestUpdate;
  }

  detached(): void {
    this.requestUpdate = null;
  }

  updateAllViews(): void {}

  paneViews() {
    return this.views;
  }

  redraw(): void {
    this.requestUpdate?.();
  }

  private draw(target: DrawTarget): void {
    const scene = this.scene();
    if (isSceneEmpty(scene)) return;
    const timeScale = this.timeScale();
    const barSpacing = readBarSpacing(timeScale);
    const palette = this.palette();
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      drawSimilarBands(
        context,
        scene,
        {
          width: mediaSize.width,
          height: mediaSize.height,
          barSpacing,
          logicalToX: (index) => {
            const coordinate = timeScale.logicalToCoordinate(index as Logical);
            return coordinate !== null && Number.isFinite(coordinate) ? coordinate : null;
          },
        },
        palette,
      );
    });
  }
}

class SimilarBands implements ChartExtension {
  private readonly primitive: SimilarBandsPrimitive;
  private readonly stopSource: () => void;
  private readonly stopTheme: () => void;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private palette: BandPalette | null = null;

  constructor(private readonly host: ChartHost, source: SimilarBandSource) {
    this.primitive = new SimilarBandsPrimitive(
      () => this.host.chart.timeScale(),
      () => source.get(),
      () => (this.palette ??= readBandPalette(this.host.el)),
    );
    this.stopSource = source.subscribe(() => this.primitive.redraw());
    this.stopTheme = subscribeTheme(() => {
      this.palette = null;
      this.primitive.redraw();
    });
    this.attachSeries();
  }

  reattach(): void {
    this.series = null;
    this.attachSeries();
  }

  dispose(): void {
    this.stopSource();
    this.stopTheme();
    this.series?.detachPrimitive(this.primitive);
    this.series = null;
  }

  private attachSeries(): void {
    this.series = this.host.series();
    this.series.attachPrimitive(this.primitive);
    this.primitive.redraw();
  }
}

export const similarBandsExtension = (source: SimilarBandSource): ExtensionFactory => (host) => new SimilarBands(host, source);
