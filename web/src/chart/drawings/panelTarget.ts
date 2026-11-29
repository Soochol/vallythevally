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

export type PanelResolution =
  | { kind: "shown"; target: DrawingTarget }
  | { kind: "hidden"; reason: "indicatorHidden" | "panelCollapsed"; target: DrawingTarget }
  | { kind: "missing" };

export function resolvePanel(panel: DrawingPanel | undefined, targets: readonly DrawingTarget[]): PanelResolution {
  if (panel === undefined) {
    const price = targets.find((t) => t.key === "price");
    return price ? { kind: "shown", target: price } : { kind: "missing" };
  }
  const ref = parseDrawingPanel(panel);
  if (ref === "unknown") return { kind: "missing" };
  const match =
    (ref.indicatorId !== null
      ? targets.find((t) => t.key === ref.indicatorId && t.indicator === ref.indicator)
      : undefined) ??
    targets.find((t) => t.indicator === ref.indicator && t.scale === ref.scale);
  if (match === undefined) return { kind: "missing" };
  if (match.state === "hidden") return { kind: "hidden", reason: "indicatorHidden", target: match };
  if (match.state === "collapsed") return { kind: "hidden", reason: "panelCollapsed", target: match };
  return { kind: "shown", target: match };
}
