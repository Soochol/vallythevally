import type { ISeriesPrimitive, Time } from "lightweight-charts";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { ChartExtension, ChartHost, ExtensionFactory } from "./extensions";
import type { LastPricePlace } from "./lastPriceTag";

export interface LastBarPlace extends LastPricePlace {
  readonly barTime: UnixSeconds;
  readonly paneHeight: number;
}

const samePlace = (a: LastBarPlace | null, b: LastBarPlace | null): boolean =>
  a === b || (a !== null && b !== null && a.y === b.y && a.text === b.text && a.color === b.color && a.barTime === b.barTime && a.paneHeight === b.paneHeight);

class LastBarPlaceExtension implements ChartExtension {
  private shown: LastBarPlace | null = null;
  private series: ReturnType<ChartHost["series"]>;
  private readonly primitive: ISeriesPrimitive<Time> = { updateAllViews: () => this.sync() };

  constructor(private readonly host: ChartHost, private readonly onPlace: (place: LastBarPlace | null) => void) {
    this.series = host.series();
    this.series.attachPrimitive(this.primitive);
    this.sync();
  }

  reattach(): void {
    this.series = this.host.series();
    this.series.attachPrimitive(this.primitive);
    this.sync();
  }

  dispose(): void {
    this.series.detachPrimitive(this.primitive);
  }

  private sync(): void {
    const tag = this.host.lastPricePlace();
    const bar = this.host.bars().at(-1);
    const next = tag === null || bar === undefined
      ? null
      : { y: Math.round(tag.y), text: tag.text, color: tag.color, barTime: bar.t, paneHeight: this.host.chart.panes()[0]?.getHeight() ?? 0 };
    if (samePlace(this.shown, next)) return;
    this.shown = next;
    this.onPlace(next);
  }
}

export const lastBarPlaceExtension = (onPlace: (place: LastBarPlace | null) => void): ExtensionFactory => (host) => new LastBarPlaceExtension(host, onPlace);
