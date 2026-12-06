import { LineStyle, type IPriceLine, type ISeriesApi, type SeriesType } from "lightweight-charts";

export class PriceAlertLines {
  private prices: readonly number[] = [];
  private lines: IPriceLine[] = [];

  setPrices(
    prices: readonly number[],
    series: ISeriesApi<SeriesType>,
    color: string,
    el: HTMLElement,
  ): void {
    const valid = prices.filter((price) => Number.isFinite(price) && price > 0);
    if (
      valid.length === this.prices.length &&
      valid.every((price, index) => price === this.prices[index])
    ) {
      return;
    }
    this.prices = valid;
    this.sync(series, color, el);
  }

  reattach(series: ISeriesApi<SeriesType>, color: string, el: HTMLElement): void {
    this.lines = [];
    this.sync(series, color, el);
  }

  sync(series: ISeriesApi<SeriesType>, color: string, el: HTMLElement): void {
    for (const line of this.lines) {
      series.removePriceLine(line);
    }
    this.lines = this.prices.map((price) =>
      series.createPriceLine({
        price,
        color,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "알림",
      }),
    );
    el.dataset.priceAlertCount = String(this.lines.length);
  }
}
