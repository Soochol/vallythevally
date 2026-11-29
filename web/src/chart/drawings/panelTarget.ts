import type { ISeriesApi, SeriesType } from "lightweight-charts";
import { isIndicatorKind, type IndicatorKind } from "../indicators/kinds";
import { isScaleDomain, type ScaleDomain } from "../indicators/scales";
import type { IndicatorConfig } from "../settings";
import type { MagnetSource } from "./magnet";
import type { DrawingPanel } from "./types";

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

export interface DrawingPanelRef {
  readonly indicator: IndicatorKind;
  readonly scale: ScaleDomain;
  readonly indicatorId: string | null;
}

export function parseDrawingPanel(panel: DrawingPanel): DrawingPanelRef | "unknown" {
  if (!isIndicatorKind(panel.indicator) || !isScaleDomain(panel.scale)) return "unknown";
  return { indicator: panel.indicator, scale: panel.scale, indicatorId: panel.indicatorId };
}
