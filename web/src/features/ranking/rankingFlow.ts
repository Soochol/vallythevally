import type { Ranking } from "../../api/generated/Ranking";
import type { RankingFlowLine } from "../../api/generated/RankingFlowLine";
import type { RankingFlowPage } from "../../api/generated/RankingFlowPage";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatPercent, formatVolume } from "../../lib/format";
import type { WatchDay } from "../watch/dayLine";
import { formatEok } from "./rankingFormat";

export const FLOW_TOP = 30;
const RECENT_MINUTES = 60;
const BRIDGED_CELLS = 2;
const DRAWN_DEPTH = FLOW_TOP + 8;
const PLACE_MIN_HEIGHT = 23;
const PLOT_LEFT = 12;
const LABEL_GAP = 6;
const DEPARTED_LABEL_HEIGHT = 17;
const DEPARTED_LABEL_ROOM = 90;

export interface RankingFlow {
  readonly lines: ReadonlyMap<SymbolCode, RankingFlowLine>;
  readonly startMinute: number;
  readonly cellMinutes: number;
  readonly cells: number;
}

export type FlowFilter = "all" | "entered" | "departed";

export interface FlowStrand {
  readonly code: SymbolCode;
  readonly name: string;
  readonly rank: number | null;
  readonly rate: number;
  readonly entered: boolean;
  readonly line: RankingFlowLine | null;
  readonly path: readonly number[];
}

export interface FlowPlot {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly labelWidth: number;
  readonly places: number;
  readonly step: number;
}

export interface DepartedLabel {
  readonly strand: FlowStrand;
  readonly x: number;
  readonly y: number;
}

export function hasRankingFlow(ranking: Ranking): boolean {
  switch (ranking.kind) {
    case "tradeAmount":
      return true;
    case "tradeVolume":
      return ranking.session === "all";
    case "gainers":
    case "losers":
      return ranking.includeLimit;
    default:
      return false;
  }
}

export function rankingFlowOf(page: RankingFlowPage | undefined): RankingFlow | null {
  const cells = page?.lines[0]?.ranks.length ?? 0;
  if (page === undefined || cells === 0) return null;
  return { lines: new Map(page.lines.map((line) => [line.symbol, line])), startMinute: page.startMinute, cellMinutes: page.cellMinutes, cells };
}

const inTop = (rank: number | undefined) => rank !== undefined && rank >= 1 && rank <= FLOW_TOP;

export function stretchStart(ranks: readonly number[]): number | null {
  let start: number | null = null;
  let missed = 0;
  for (let at = ranks.length - 1; at >= 0; at -= 1) {
    if (inTop(ranks[at])) {
      start = at;
      missed = 0;
    } else {
      missed += 1;
      if (missed > BRIDGED_CELLS) break;
    }
  }
  return start;
}

export function strongShare(flow: RankingFlow | null, code: SymbolCode, day: WatchDay): number {
  if (flow === null) return 0;
  const line = flow.lines.get(code);
  const start = line === undefined ? null : stretchStart(line.ranks);
  if (start === null || day.to <= day.from) return Number.POSITIVE_INFINITY;
  return (flow.startMinute + start * flow.cellMinutes - day.from) / (day.to - day.from);
}

const recentCells = ({ cellMinutes }: RankingFlow) => Math.round(RECENT_MINUTES / cellMinutes);

function enteredRecently(flow: RankingFlow, ranks: readonly number[]): boolean {
  const start = stretchStart(ranks);
  return start !== null && start > Math.max(0, flow.cells - 1 - recentCells(flow));
}

function leftRecently(flow: RankingFlow, ranks: readonly number[]): boolean {
  return !inTop(ranks.at(-1)) && ranks.slice(Math.max(0, flow.cells - 1 - recentCells(flow))).some(inTop);
}

function drawnPath(ranks: readonly number[], rank: number | null): readonly number[] {
  const depths = ranks.map((each) => (each === 0 ? DRAWN_DEPTH : Math.min(each, DRAWN_DEPTH)));
  if (rank !== null) depths[depths.length - 1] = rank;
  return depths.map((depth, at) => {
    const before = depths[at - 1];
    const after = depths[at + 1];
    return before === undefined || after === undefined ? depth : (before + depth + after) / 3;
  });
}

export function flowStrands(flow: RankingFlow, rows: readonly RankingRow[]): { readonly current: readonly FlowStrand[]; readonly departed: readonly FlowStrand[] } {
  const top = rows.filter((row) => row.rank <= FLOW_TOP);
  const shown = new Set(top.map((row) => row.code));
  const current = top.map((row): FlowStrand => {
    const line = flow.lines.get(row.code) ?? null;
    return { code: row.code, name: row.name, rank: row.rank, rate: row.changeRate ?? line?.changeRate ?? 0, entered: line !== null && enteredRecently(flow, line.ranks), line, path: line === null ? [] : drawnPath(line.ranks, row.rank) };
  });
  const departed = [...flow.lines.values()]
    .filter((line) => !shown.has(line.symbol) && leftRecently(flow, line.ranks))
    .map((line): FlowStrand => ({ code: line.symbol, name: line.name, rank: null, rate: line.changeRate, entered: false, line, path: drawnPath(line.ranks, null) }));
  return { current, departed };
}

export function flowPlot(width: number, height: number): FlowPlot {
  const labelWidth = width < 360 ? 122 : width < 460 ? 146 : 170;
  const places = Math.max(1, Math.min(FLOW_TOP, Math.floor(height / PLACE_MIN_HEIGHT)));
  return { width, height, labelWidth, left: PLOT_LEFT, right: Math.max(PLOT_LEFT + 1, width - labelWidth - LABEL_GAP), places, step: height / places };
}

export const placeX = ({ left, right }: FlowPlot, at: number, cells: number) => left + ((right - left) * at) / Math.max(1, cells - 1);
export const placeY = ({ step }: FlowPlot, rank: number) => (rank - 0.5) * step;

export function pathAt(path: readonly number[], at: number): number | null {
  const low = path[Math.floor(at)];
  const high = path[Math.min(path.length - 1, Math.floor(at) + 1)];
  return low === undefined || high === undefined ? null : low + (high - low) * (at - Math.floor(at));
}

export function nearestFlow(strands: readonly FlowStrand[], plot: FlowPlot, at: number, y: number, reach = 22): SymbolCode | null {
  let best: SymbolCode | null = null;
  let distance = reach;
  for (const { code, path } of strands) {
    const rank = pathAt(path, at);
    if (rank === null) continue;
    const away = Math.abs(placeY(plot, rank) - y);
    if (away < distance) {
      best = code;
      distance = away;
    }
  }
  return best;
}

export function departedLabels(strands: readonly FlowStrand[], plot: FlowPlot, cells: number): readonly DepartedLabel[] {
  const exits = strands.flatMap((strand) => {
    const at = (strand.line?.ranks ?? []).findLastIndex((rank) => rank >= 1 && rank <= plot.places);
    const rank = at < 0 ? null : pathAt(strand.path, at);
    return rank === null ? [] : [{ strand, at, rank: Math.min(rank, plot.places) }];
  });
  let ceiling = Number.POSITIVE_INFINITY;
  return exits
    .sort((a, b) => b.rank - a.rank || b.at - a.at)
    .map(({ strand, at, rank }) => {
      ceiling = Math.min(placeY(plot, rank) - DEPARTED_LABEL_HEIGHT, ceiling - DEPARTED_LABEL_HEIGHT);
      return { strand, x: Math.min(plot.right, Math.max(DEPARTED_LABEL_ROOM, placeX(plot, at, cells) - LABEL_GAP)), y: ceiling };
    })
    .filter(({ y }) => y >= 0);
}

export function flowValueText(kind: Ranking["kind"], value: number): string {
  if (kind === "tradeAmount") return formatEok(value);
  return kind === "tradeVolume" ? formatVolume(value) : formatPercent(value);
}
