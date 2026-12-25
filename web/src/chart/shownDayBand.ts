import type { ISeriesPrimitiveAxisView } from "lightweight-charts";
import type { KstDate } from "../api/generated/KstDate";
import type { ChartExtension, ChartHost, ExtensionFactory } from "./extensions";
import { MatchedDayBandPrimitive } from "./matchedDayBand";
import { readThemeTokens } from "./theme";

class UnlabeledDayBand extends MatchedDayBandPrimitive {
  override timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return [];
  }
}

class ShownDayBandExtension implements ChartExtension {
  private readonly band: UnlabeledDayBand;
  private series: ReturnType<ChartHost["series"]>;

  constructor(private readonly host: ChartHost, day: KstDate) {
    this.band = new UnlabeledDayBand({ bars: () => host.bars(), period: () => host.view()?.period ?? "D" }, readThemeTokens(host.el));
    this.series = host.series();
    this.series.attachPrimitive(this.band);
    this.band.setMatchedDay(day);
    host.el.dataset.shownDay = day;
  }

  reattach(): void {
    this.series = this.host.series();
    this.series.attachPrimitive(this.band);
  }

  dispose(): void {
    this.series.detachPrimitive(this.band);
    delete this.host.el.dataset.shownDay;
  }
}

export const shownDayBandExtension = (day: KstDate): ExtensionFactory => (host) => new ShownDayBandExtension(host, day);
