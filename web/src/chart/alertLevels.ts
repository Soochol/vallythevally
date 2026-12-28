import type { ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import type { SymbolKind } from "../api/generated/SymbolKind";
import type { ChartExtension, ChartHost, ExtensionFactory } from "./extensions";
import { orderablePrice } from "./priceLink";

export interface AlertLevelsPlace {
  readonly tops: ReadonlyMap<number, number>;
  readonly paneHeight: number;
}

export interface AlertLevelsHandle {
  show(prices: readonly number[]): void;
  priceAt(clientY: number, kind: SymbolKind | null): number | null;
  topOf(price: number): number | null;
  coverAxis(tops: readonly number[]): void;
}

const samePlace = (a: AlertLevelsPlace, b: AlertLevelsPlace): boolean =>
  a.paneHeight === b.paneHeight && a.tops.size === b.tops.size && [...a.tops].every(([price, top]) => b.tops.get(price) === top);

class LevelsPrimitive implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private prices: readonly number[] = [];
  private placed: AlertLevelsPlace | null = null;

  constructor(private readonly paneHeight: () => number, private readonly onPlace: (place: AlertLevelsPlace) => void) {}

  attached({ series, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  detached(): void {
    this.series = null;
    this.requestUpdate = null;
  }

  show(prices: readonly number[]): void {
    this.prices = prices;
    this.updateAllViews();
    this.requestUpdate?.();
  }

  updateAllViews(): void {
    const tops = new Map<number, number>();
    for (const price of this.prices) {
      const top = this.series?.priceToCoordinate(price) ?? null;
      if (top !== null) tops.set(price, Math.round(top));
    }
    const place = { tops, paneHeight: this.paneHeight() };
    if (this.placed !== null && samePlace(this.placed, place)) return;
    this.placed = place;
    this.onPlace(place);
  }
}

class AlertLevelsExtension implements ChartExtension, AlertLevelsHandle {
  private readonly primitive: LevelsPrimitive;
  private series: ISeriesApi<SeriesType, Time>;

  constructor(private readonly host: ChartHost, onPlace: (place: AlertLevelsPlace) => void) {
    this.primitive = new LevelsPrimitive(() => host.chart.panes()[0]?.getHeight() ?? 0, onPlace);
    this.series = host.series();
    this.series.attachPrimitive(this.primitive);
  }

  show(prices: readonly number[]): void {
    this.primitive.show(prices);
  }

  priceAt(clientY: number, kind: SymbolKind | null): number | null {
    const top = clientY - this.host.chart.chartElement().getBoundingClientRect().top;
    if (top < 0 || top > (this.host.chart.panes()[0]?.getHeight() ?? 0)) return null;
    const raw = this.host.series().coordinateToPrice(top);
    return raw === null ? null : orderablePrice(raw, kind, false);
  }

  topOf(price: number): number | null {
    const top = this.host.series().priceToCoordinate(price);
    return top === null ? null : Math.round(top);
  }

  coverAxis(tops: readonly number[]): void {
    this.host.coverAxis(tops);
  }

  reattach(): void {
    this.series = this.host.series();
    this.series.attachPrimitive(this.primitive);
  }

  dispose(): void {
    this.series.detachPrimitive(this.primitive);
  }
}

export function alertLevelsExtension(onPlace: (place: AlertLevelsPlace) => void, onReady: (handle: AlertLevelsHandle) => void): ExtensionFactory {
  return (host) => {
    const extension = new AlertLevelsExtension(host, onPlace);
    onReady(extension);
    return extension;
  };
}
