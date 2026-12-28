import { opensAsCode } from "../../chart/indicators/kinds";
import type { WindowId } from "../../layout/kinds";
import type { LastCode } from "../../persist/lastCode";
import type { CodeTarget } from "../../stores/codePanel";
import type { LibraryEntry } from "../../stores/customIndicators";
import type { chartWindows } from "../../stores/layout";
import type { ScriptSpan } from "../../wasm/script/script.js";
import { customConfigsOf } from "../indicator-dialog/customConfig";
import type { ReopenMarker } from "./reopenMarker";

export type CodeRequest =
  | { readonly from: "rail"; readonly last: LastCode | null }
  | { readonly from: "chart"; readonly chart: WindowId; readonly code: { readonly configId: string } | { readonly indicatorId: string } | "new" }
  | { readonly from: "screener"; readonly indicatorId: string | null; readonly reveal?: ScriptSpan }
  | { readonly from: "login"; readonly marker: ReopenMarker };

type ChartCell = ReturnType<typeof chartWindows>[number];

export interface CodeWorkspace {
  readonly charts: readonly ChartCell[];
  readonly activeCell: WindowId;
  readonly entries: readonly LibraryEntry[] | null;
}

export type CodeResolution = CodeTarget | { readonly refused: "no-chart" | "gone" };

const NO_CHART = { refused: "no-chart" } as const;
const GONE = { refused: "gone" } as const;

const on = (cell: ChartCell) => ({ chart: cell.id, beside: cell.id });

const activeOf = ({ charts, activeCell }: CodeWorkspace) => charts.find((chart) => chart.id === activeCell) ?? charts[0];

const linesOn = (cell: ChartCell, indicatorId: string) => customConfigsOf(cell.chartSettings, indicatorId);

const holds = (configId: string) => (cell: ChartCell) => cell.chartSettings.indicators.some((config) => config.id === configId);

function mine(indicatorId: string, cell: ChartCell, reveal?: ScriptSpan): CodeTarget {
  return { kind: "mine", indicatorId, configId: linesOn(cell, indicatorId)[0]?.id ?? null, ...on(cell), ...(reveal ? { reveal } : {}) };
}

function fromRail(last: LastCode | null, workspace: CodeWorkspace): CodeResolution {
  const active = activeOf(workspace);
  if (!active) return NO_CHART;
  const blank: CodeTarget = { kind: "new", ...on(active) };
  if (last === null) return blank;
  if (last.kind === "mine") {
    const removed = workspace.entries !== null && !workspace.entries.some((entry) => entry.id === last.indicatorId);
    return removed ? blank : mine(last.indicatorId, active);
  }
  const { configId, indicator } = last;
  const builtin = (cell: ChartCell, id: string): CodeTarget => ({ kind: "builtin", configId: id, ...on(cell) });
  if (holds(configId)(active)) return builtin(active, configId);
  const same = active.chartSettings.indicators.find((config) => config.spec.kind === indicator && opensAsCode(config.spec));
  if (same) return builtin(active, same.id);
  const other = workspace.charts.find(holds(configId));
  return other ? builtin(other, configId) : blank;
}

function fromChart({ chart, code }: Extract<CodeRequest, { from: "chart" }>, { charts }: CodeWorkspace): CodeResolution {
  const cell = charts.find((held) => held.id === chart);
  if (!cell) return NO_CHART;
  if (code === "new") return { kind: "new", ...on(cell) };
  if ("indicatorId" in code) return mine(code.indicatorId, cell);
  const config = cell.chartSettings.indicators.find((held) => held.id === code.configId);
  if (!config) return GONE;
  if (config.spec.kind === "custom") return { kind: "mine", indicatorId: config.spec.indicatorId, configId: config.id, ...on(cell) };
  return opensAsCode(config.spec) ? { kind: "builtin", configId: config.id, ...on(cell) } : GONE;
}

function fromScreener({ indicatorId, reveal }: Extract<CodeRequest, { from: "screener" }>, workspace: CodeWorkspace): CodeResolution {
  const drawing = workspace.charts.filter((chart) => indicatorId !== null && linesOn(chart, indicatorId).length > 0);
  const cell = drawing.find((chart) => chart.id === workspace.activeCell) ?? drawing[0] ?? activeOf(workspace);
  if (!cell) return NO_CHART;
  return indicatorId === null ? { kind: "new", ...on(cell) } : mine(indicatorId, cell, reveal);
}

function fromLogin(marker: ReopenMarker, workspace: CodeWorkspace): CodeResolution {
  if (workspace.charts.length === 0) return NO_CHART;
  if (marker.kind === "builtin") {
    const drawing = workspace.charts.filter(holds(marker.configId));
    const cell = drawing.find((chart) => chart.id === marker.cellId) ?? drawing[0];
    return cell ? { kind: "builtin", configId: marker.configId, ...on(cell), draft: marker.draft } : GONE;
  }
  if (!workspace.entries?.some((entry) => entry.id === marker.id)) return GONE;
  const cell = workspace.charts.find((chart) => linesOn(chart, marker.id).length > 0) ?? activeOf(workspace)!;
  return mine(marker.id, cell);
}

export function resolveCode(request: CodeRequest, workspace: CodeWorkspace): CodeResolution {
  switch (request.from) {
    case "rail":
      return fromRail(request.last, workspace);
    case "chart":
      return fromChart(request, workspace);
    case "screener":
      return fromScreener(request, workspace);
    case "login":
      return fromLogin(request.marker, workspace);
  }
}
