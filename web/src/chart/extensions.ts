import type { IChartApi } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { CellView } from "./ChartController";
import type { DrawingTarget } from "./drawings/panelTarget";
import type { ExtremeBox } from "./extremeTags";
import type { FineBars } from "./fineBars";
import type { LastPricePlace } from "./lastPriceTag";
import type { MainSeries } from "./series";

export interface ChartHost {
  el: HTMLElement;
  chart: IChartApi;
  series(): MainSeries["api"];
  bars(): readonly Bar[];
  view(): CellView | null;
  fineBars: FineBars;
  drawingTargets(): readonly DrawingTarget[];
  onDrawingTargets(listener: () => void): () => void;
  coverAxis(tops: readonly number[]): void;
  lastPricePlace(): LastPricePlace | null;
  marksMoved(): void;
}
export interface ChartExtension {
  reattach(): void;
  dispose(): void;
  markBoxes?(): readonly ExtremeBox[];
}
export type ExtensionFactory = (host: ChartHost) => ChartExtension;
