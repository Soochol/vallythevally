import type { IChartApiBase, MouseEventParams, Time } from "lightweight-charts";
import type { SymbolKind } from "../api/generated/SymbolKind";
import { isIndexCode } from "../lib/symbol";
import { tickRuleOf, tickSize } from "../lib/tick";
import type { ChartExtension, ChartHost, ExtensionFactory } from "./extensions";

export interface ChartPricePoint {
  readonly price: number;
  readonly y: number;
}

export interface PriceLinkSource {
  readonly symbolKind: () => SymbolKind | null;
  readonly onPoint: (point: ChartPricePoint | null) => void;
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

class PriceLinkExtension implements ChartExtension {
  private pointerInside = false;
  private axisY: number | null = null;

  constructor(private readonly host: ChartHost, private readonly source: PriceLinkSource) {
    this.chart.subscribeCrosshairMove(this.onCrosshairMove);
    host.el.addEventListener("mousemove", this.onMouseMove);
    host.el.addEventListener("mouseleave", this.onMouseLeave);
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

  reattach(): void {}

  dispose(): void {
    this.chart.unsubscribeCrosshairMove(this.onCrosshairMove);
    this.host.el.removeEventListener("mousemove", this.onMouseMove);
    this.host.el.removeEventListener("mouseleave", this.onMouseLeave);
    this.source.onPoint(null);
  }
}

export const priceLinkExtension = (source: PriceLinkSource): ExtensionFactory => (host) => new PriceLinkExtension(host, source);
