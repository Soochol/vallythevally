import type { ISeriesApi, SeriesType } from "lightweight-charts";
import type { IndicatorKind } from "../indicators/kinds";
import type { ScaleDomain } from "../indicators/scales";
import type { IndicatorConfig } from "../settings";
import type { MagnetSource } from "./magnet";

export interface DrawingTarget {
  readonly key: "price" | IndicatorConfig["id"];
  readonly indicator: IndicatorKind | null;
  readonly scale: ScaleDomain | null;
  readonly paneIndex: number;
  readonly series: ISeriesApi<SeriesType>;
  readonly bounds: { readonly top: number; readonly height: number };
  readonly state: "shown" | "hidden" | "collapsed";
  readonly format: (value: number) => string;
  readonly magnet: MagnetSource;
  readonly label: string;
}
