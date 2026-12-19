import type { ITimeScaleApi, Logical, Time } from "lightweight-charts";

const FALLBACK_BAR_SPACING = 8;

export interface TimeScaleCoords {
  readonly barSpacing: number;
  logicalToX(index: number): number | null;
}

export function readTimeScaleCoords(timeScale: Pick<ITimeScaleApi<Time>, "options" | "logicalToCoordinate">): TimeScaleCoords {
  const spacing = timeScale.options().barSpacing;
  return {
    barSpacing: Number.isFinite(spacing) && spacing > 0 ? spacing : FALLBACK_BAR_SPACING,
    logicalToX: (index) => {
      const coordinate = timeScale.logicalToCoordinate(index as Logical);
      return coordinate !== null && Number.isFinite(coordinate) ? coordinate : null;
    },
  };
}
