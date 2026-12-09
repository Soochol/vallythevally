import { defaultChartSettings, type PeriodSettingsMap } from "../chart/settings";
import type { ChartWindowState, OtherWindowState, WindowState } from "../stores/layoutModel";

export type TemplateWindow = Omit<ChartWindowState, "chartSettings"> | OtherWindowState;

export function withDefaultChartSettings(windows: readonly TemplateWindow[], templates: PeriodSettingsMap): WindowState[] {
  return windows.map((w) => (w.kind === "chart" ? { ...w, chartSettings: defaultChartSettings(w.period, templates) } : w));
}
