import type { IChartApi } from "lightweight-charts";
import type { PlotLineId } from "./kinds";
import { addOverlayLine, type OverlayPoint, type OverlaySeries } from "./overlayLine";
import type { Point } from "./protocol";

export const GHOST_OPACITY = 0.6;

export interface GhostSource {
  readonly lineId: PlotLineId;
  readonly priceOverlay: boolean;
  readonly color: string;
  readonly points: readonly Point[];
}

export interface GhostPlace {
  readonly pane: number;
  readonly scaleId: string;
  readonly rows: OverlayPoint[];
}

export class GhostLines {
  private heldId: string | null = null;
  private sources: readonly GhostSource[] = [];
  private series: OverlaySeries[] = [];

  constructor(private readonly chart: IChartApi) {}

  get id(): string | null {
    return this.heldId;
  }

  get count(): number {
    return this.series.length;
  }

  hold(id: string | null, sources: readonly GhostSource[]): void {
    this.erase();
    this.heldId = id;
    this.sources = sources;
  }

  forget(): void {
    this.hold(this.heldId, []);
  }

  draw(place: (source: GhostSource) => GhostPlace): void {
    this.erase();
    this.series = this.sources.map((source) => {
      const { pane, scaleId, rows } = place(source);
      const series = addOverlayLine(
        this.chart,
        {
          color: source.color,
          dimColor: source.color,
          lineWidth: 1,
          lineStyle: "dashed",
          opacity: GHOST_OPACITY,
          halo: false,
          priceLineVisible: false,
          lastValueVisible: false,
          title: "",
          autoscaleInfoProvider: () => null,
          ...(scaleId === "right" ? {} : { priceScaleId: scaleId }),
        },
        pane,
        source.priceOverlay,
      );
      series.setData(rows);
      return series;
    });
  }

  erase(): void {
    for (const series of this.series) this.chart.removeSeries(series);
    this.series = [];
  }
}
