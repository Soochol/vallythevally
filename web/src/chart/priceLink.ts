import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  MouseEventParams,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { SymbolKind } from "../api/generated/SymbolKind";
import { formatPercent, formatPrice } from "../lib/format";
import { isIndexCode } from "../lib/symbol";
import { tickRuleOf, tickSize } from "../lib/tick";
import { subscribeTheme } from "../persist/theme";
import { dashPattern } from "./dayLevelsPrimitive";
import type { ChartExtension, ChartHost, ExtensionFactory } from "./extensions";
import { readThemeTokens, type ThemeTokens } from "./theme";

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];
type LineTokens = Pick<ThemeTokens, "crosshair" | "raised" | "text" | "text2" | "chartBg" | "fontFamily" | "fontSize">;

const RATE_GAP_PX = 6;
const RATE_PAD_PX = 4;

export interface ChartPricePoint {
  readonly price: number;
  readonly y: number;
}

export interface PriceLinkSource {
  readonly symbolKind: () => SymbolKind | null;
  readonly onPoint: (point: ChartPricePoint | null) => void;
}

export interface PriceLinkHandle {
  show(price: number | null): void;
}

export function orderablePrice(raw: number, kind: SymbolKind | null, isIndex: boolean): number | null {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  if (isIndex) return Math.round(raw * 100) / 100;
  const tick = tickSize(raw, tickRuleOf(kind, []));
  const price = Math.round(raw / tick) * tick;
  return price > 0 ? price : null;
}

export function rateFromLast(price: number, last: number | null): number | null {
  return last === null || !(last > 0) ? null : ((price - last) / last) * 100;
}

interface LinkedPrice {
  readonly price: number;
  readonly text: string;
  readonly rateText: string | null;
}

class LinkedPricePrimitive implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private linked: LinkedPrice | null = null;
  private tokens: LineTokens | null = null;
  private y: number | null = null;

  private readonly axisViews: readonly ISeriesPrimitiveAxisView[] = [{
    coordinate: () => this.y ?? -1,
    text: () => this.linked?.text ?? "",
    textColor: () => this.tokens?.text ?? "",
    backColor: () => this.tokens?.raised ?? "",
    visible: () => this.y !== null,
    tickVisible: () => false,
  }];

  private readonly views: readonly IPrimitivePaneView[] = [{
    zOrder: () => "top",
    renderer: (): IPrimitivePaneRenderer => ({ draw: (target: DrawTarget) => this.draw(target) }),
  }];

  attached({ series, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  detached(): void {
    this.series = null;
    this.requestUpdate = null;
    this.y = null;
  }

  set(linked: LinkedPrice | null, tokens: LineTokens | null): void {
    this.linked = linked;
    this.tokens = tokens;
    this.requestUpdate?.();
  }

  updateAllViews(): void {
    this.y = this.linked === null ? null : this.series?.priceToCoordinate(this.linked.price) ?? null;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.linked === null ? [] : this.axisViews;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: DrawTarget): void {
    const { linked, tokens, y } = this;
    if (linked === null || tokens === null || y === null) return;
    target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio: hpr, verticalPixelRatio: vpr }) => {
      const thickness = Math.max(1, Math.round(vpr));
      const lineY = Math.round(y * vpr) + thickness / 2;
      context.save();
      context.strokeStyle = tokens.crosshair;
      context.lineWidth = thickness;
      context.setLineDash(dashPattern("dashed", hpr));
      context.beginPath();
      context.moveTo(0, lineY);
      context.lineTo(bitmapSize.width, lineY);
      context.stroke();
      if (linked.rateText !== null) {
        const size = tokens.fontSize * vpr;
        context.font = `${size}px ${tokens.fontFamily}`;
        context.textAlign = "right";
        context.textBaseline = "middle";
        const right = bitmapSize.width - RATE_GAP_PX * hpr;
        const pad = RATE_PAD_PX * hpr;
        const width = context.measureText(linked.rateText).width;
        context.fillStyle = tokens.chartBg;
        context.fillRect(right - width - pad, lineY - size * 0.7, width + pad * 2, size * 1.4);
        context.fillStyle = tokens.text2;
        context.fillText(linked.rateText, right, lineY);
      }
      context.restore();
    });
  }
}

class PriceLinkExtension implements ChartExtension, PriceLinkHandle {
  private readonly primitive = new LinkedPricePrimitive();
  private readonly stopTheme: () => void;
  private series: ISeriesApi<SeriesType, Time>;
  private tokens: ThemeTokens | null = null;
  private pointerInside = false;
  private axisY: number | null = null;

  constructor(private readonly host: ChartHost, private readonly source: PriceLinkSource) {
    this.series = host.series();
    this.series.attachPrimitive(this.primitive);
    this.chart.subscribeCrosshairMove(this.onCrosshairMove);
    host.el.addEventListener("mousemove", this.onMouseMove);
    host.el.addEventListener("mouseleave", this.onMouseLeave);
    this.stopTheme = subscribeTheme(() => { this.tokens = null; });
  }

  private get chart(): IChartApiBase<Time> {
    return this.host.chart;
  }

  private isIndex(): boolean {
    return isIndexCode(this.host.view()?.symbol ?? "");
  }

  private readonly onCrosshairMove = (event: MouseEventParams<Time>): void => {
    if (event.sourceEvent !== undefined) this.pointerInside = true;
    if (event.point === undefined) this.pointerInside = false;
    const paneY = event.paneIndex === 0 && this.pointerInside ? event.point?.y : undefined;
    this.pointAt(paneY ?? this.axisY);
  };

  private readonly onMouseMove = (event: MouseEvent): void => {
    const axisY = event.buttons === 0 && !this.pointerInside ? this.priceAxisYAt(event) : null;
    if (axisY === null && this.axisY === null) return;
    this.axisY = axisY;
    if (axisY !== null || !this.pointerInside) this.pointAt(axisY);
  };

  private readonly onMouseLeave = (): void => {
    if (this.axisY === null) return;
    this.axisY = null;
    this.pointAt(null);
  };

  private priceAxisYAt({ clientX, clientY }: MouseEvent): number | null {
    const box = this.host.el.getBoundingClientRect();
    const y = clientY - box.top;
    const onPriceAxis = clientX - box.left >= this.chart.timeScale().width() && y >= 0 && y < (this.chart.panes()[0]?.getHeight() ?? 0);
    return onPriceAxis ? y : null;
  }

  private pointAt(y: number | null): void {
    const raw = y === null ? null : this.host.series().coordinateToPrice(y);
    const price = raw === null ? null : orderablePrice(raw, this.source.symbolKind(), this.isIndex());
    this.source.onPoint(y === null || price === null ? null : { price, y });
  }

  show(price: number | null): void {
    if (price === null) {
      delete this.host.el.dataset.linkedPrice;
      this.primitive.set(null, null);
      return;
    }
    this.host.el.dataset.linkedPrice = String(price);
    const rate = rateFromLast(price, this.host.bars().at(-1)?.c ?? null);
    this.primitive.set({
      price,
      text: formatPrice(price, this.isIndex()),
      rateText: rate === null ? null : `현재가 대비 ${formatPercent(rate)}`,
    }, this.tokens ??= readThemeTokens(this.host.el));
  }

  reattach(): void {
    this.series = this.host.series();
    this.series.attachPrimitive(this.primitive);
  }

  dispose(): void {
    this.stopTheme();
    delete this.host.el.dataset.linkedPrice;
    this.chart.unsubscribeCrosshairMove(this.onCrosshairMove);
    this.host.el.removeEventListener("mousemove", this.onMouseMove);
    this.host.el.removeEventListener("mouseleave", this.onMouseLeave);
    this.source.onPoint(null);
    this.series.detachPrimitive(this.primitive);
  }
}

export function priceLinkExtension(source: PriceLinkSource, onReady: (handle: PriceLinkHandle) => void): ExtensionFactory {
  return (host) => {
    const extension = new PriceLinkExtension(host, source);
    onReady(extension);
    return extension;
  };
}
