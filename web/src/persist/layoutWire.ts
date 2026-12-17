import type { LayoutWindow } from "../api/generated/LayoutWindow";
import { serializeChartSettingsBundle } from "../chart/settings";
import { isIndexCode } from "../lib/symbol";
import type { WindowState } from "../stores/layout";

export function toWireWindow(w: WindowState): LayoutWindow {
  if (w.kind === "tape_matrix") {
    const { grid, ...rest } = w;
    return grid === undefined ? rest : { ...rest, grid: { cols: grid.cols, rows: grid.rows, cells: grid.cells.map((cell) => (cell === null ? null : { ...cell })) } };
  }
  if (w.kind === "watchlist") {
    const { grid, ...rest } = w;
    if (grid === undefined) return rest;
    return {
      ...rest,
      grid: grid.slots !== undefined
        ? { cols: grid.cols, rows: grid.rows, slots: [...grid.slots] }
        : { cols: grid.cols, rows: grid.rows, cells: (grid.cells ?? []).map((cell) => [...cell]), ...(grid.hidden === undefined ? {} : { hidden: [...grid.hidden] }) },
    };
  }
  if (w.kind !== "chart") return w;
  const { settingsByPeriod, ...chart } = w;
  return {
    ...chart,
    chartSettings: serializeChartSettingsBundle(w.chartSettings, w.period, settingsByPeriod),
    venue: isIndexCode(w.symbol) ? null : "combined",
  };
}
