import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isIndexCode } from "../../lib/symbol";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS, type PhoneDirection } from "../phone-ui/types";
import { eokFromMillionWon } from "../program/program";

export const FLOW_SECTION_ITEMS = [
  { id: "whale", label: "고래" },
  { id: "program", label: "프로그램" },
  { id: "investors", label: "투자자" },
  { id: "brokers", label: "거래원" },
] as const;

export type FlowSectionId = (typeof FLOW_SECTION_ITEMS)[number]["id"];

export const FLOW_SECTIONS: readonly FlowSectionId[] = FLOW_SECTION_ITEMS.map((item) => item.id);

export function isFlowSectionId(value: string | null | undefined): value is FlowSectionId {
  return value !== null && value !== undefined && FLOW_SECTIONS.some((id) => id === value);
}

export function resolveFlowSection(value: string | null | undefined): FlowSectionId {
  return isFlowSectionId(value) ? value : "whale";
}

export function capFlowSymbols(
  symbols: readonly SymbolCode[],
  cap = PHONE_MAX_QUOTE_SUBSCRIPTIONS,
): readonly SymbolCode[] {
  const seen = new Set<SymbolCode>();
  const result: SymbolCode[] = [];
  for (const code of symbols) {
    if (isIndexCode(code) || seen.has(code)) continue;
    seen.add(code);
    result.push(code);
    if (result.length >= cap) break;
  }
  return result;
}

export type ScatterQuadrant = "both_buy" | "both_sell" | "diverged";

export interface ScatterClassification {
  readonly quadrant: ScatterQuadrant;
  readonly tone: PhoneDirection;
}

export function classifyScatterQuadrant(
  whaleNetMillionWon: number,
  programNetMillionWon: number,
): ScatterClassification {
  if (whaleNetMillionWon > 0 && programNetMillionWon > 0) {
    return { quadrant: "both_buy", tone: "up" };
  }
  if (whaleNetMillionWon < 0 && programNetMillionWon < 0) {
    return { quadrant: "both_sell", tone: "down" };
  }
  return { quadrant: "diverged", tone: "flat" };
}

export interface ScatterPointInput {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly whaleNetMillionWon: number;
  readonly programNetMillionWon: number;
  readonly turnoverMillionWon: number;
}

export interface ScatterPoint {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly whaleNetMillionWon: number;
  readonly programNetMillionWon: number;
  readonly turnoverMillionWon: number;
  readonly quadrant: ScatterQuadrant;
  readonly tone: PhoneDirection;
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly labelX: number;
  readonly labelAnchor: "start" | "end";
}

export interface ScatterPlotCounts {
  readonly bothBuy: number;
  readonly bothSell: number;
  readonly diverged: number;
}

export interface ScatterPlotLayout {
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly points: readonly ScatterPoint[];
  readonly counts: ScatterPlotCounts;
}

const SCATTER_PAD_X = 24;
const SCATTER_PAD_Y = 22;
const MIN_DOT_RADIUS = 4.5;
const MAX_DOT_RADIUS = 12;

export function buildScatterPlot(
  inputs: readonly ScatterPointInput[],
  width: number,
  height: number,
): ScatterPlotLayout {
  const centerX = width / 2;
  const centerY = height / 2;

  if (inputs.length === 0) {
    return {
      width,
      height,
      centerX,
      centerY,
      points: [],
      counts: { bothBuy: 0, bothSell: 0, diverged: 0 },
    };
  }

  let maxAbsWhale = 1;
  let maxAbsProgram = 1;
  let maxTurnover = 1;
  for (const item of inputs) {
    const absW = Math.abs(item.whaleNetMillionWon);
    const absP = Math.abs(item.programNetMillionWon);
    const turn = Math.max(0, item.turnoverMillionWon);
    if (absW > maxAbsWhale) maxAbsWhale = absW;
    if (absP > maxAbsProgram) maxAbsProgram = absP;
    if (turn > maxTurnover) maxTurnover = turn;
  }

  const usableHalfX = centerX - SCATTER_PAD_X;
  const usableHalfY = centerY - SCATTER_PAD_Y;
  let bothBuy = 0;
  let bothSell = 0;
  let diverged = 0;

  const points: ScatterPoint[] = inputs.map((item) => {
    const { quadrant, tone } = classifyScatterQuadrant(item.whaleNetMillionWon, item.programNetMillionWon);
    if (quadrant === "both_buy") bothBuy += 1;
    else if (quadrant === "both_sell") bothSell += 1;
    else diverged += 1;

    const normX = item.whaleNetMillionWon / maxAbsWhale;
    const normY = item.programNetMillionWon / maxAbsProgram;
    const cx = Number((centerX + normX * usableHalfX).toFixed(1));
    const cy = Number((centerY - normY * usableHalfY).toFixed(1));

    const safeTurnover = Math.max(0, item.turnoverMillionWon);
    const ratio = Math.sqrt(safeTurnover / maxTurnover);
    const radius = Number((MIN_DOT_RADIUS + ratio * (MAX_DOT_RADIUS - MIN_DOT_RADIUS)).toFixed(1));

    const placeLeft = cx > width * 0.68;
    const labelAnchor = placeLeft ? "end" : "start";
    const labelX = Number((placeLeft ? cx - radius - 4 : cx + radius + 4).toFixed(1));

    return {
      symbol: item.symbol,
      name: item.name,
      whaleNetMillionWon: item.whaleNetMillionWon,
      programNetMillionWon: item.programNetMillionWon,
      turnoverMillionWon: safeTurnover,
      quadrant,
      tone,
      cx,
      cy,
      radius,
      labelX,
      labelAnchor,
    };
  });

  return {
    width,
    height,
    centerX,
    centerY,
    points,
    counts: { bothBuy, bothSell, diverged },
  };
}

export interface ProgramKpiValues {
  readonly totalEok: number | null;
  readonly nonArbitrageEok: number | null;
  readonly arbitrageEok: number | null;
}

export interface ProgramOverviewModel {
  readonly kpis: ProgramKpiValues;
  readonly lineValues: readonly number[];
  readonly direction: PhoneDirection;
}

export function buildProgramOverview(
  flowCard: MarketOverviewFlowCard | undefined,
  intradayFlow: MarketOverviewIntradayFlow | undefined,
): ProgramOverviewModel {
  const programDays = flowCard?.program.status === "ok" ? flowCard.program.value : null;
  const latestDay = programDays?.at(-1);

  const intradaySeries: number[] = [];
  if (intradayFlow) {
    const ordered = [...intradayFlow.points].sort((a, b) => a.at - b.at);
    for (const point of ordered) {
      if (point.programEok !== null) {
        intradaySeries.push(point.programEok);
      }
    }
  }

  let lineValues: readonly number[] = intradaySeries;
  if (lineValues.length < 2 && programDays && programDays.length >= 2) {
    let running = 0;
    lineValues = programDays.map((day) => {
      running += day.totalEok;
      return running;
    });
  }

  const latestIntraday = intradaySeries.at(-1) ?? null;
  const totalEok = latestDay !== undefined ? latestDay.totalEok : latestIntraday;
  const nonArbitrageEok = latestDay !== undefined ? latestDay.nonArbitrageEok : null;
  const arbitrageEok = latestDay !== undefined ? latestDay.arbitrageEok : null;

  const metricForDirection = totalEok ?? lineValues.at(-1) ?? 0;
  const direction: PhoneDirection = metricForDirection > 0 ? "up" : metricForDirection < 0 ? "down" : "flat";

  return {
    kpis: { totalEok, nonArbitrageEok, arbitrageEok },
    lineValues,
    direction,
  };
}

export interface ProgramSymbolBar {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly netEok: number;
  readonly direction: PhoneDirection;
}

export interface ActiveSymbolProgramNet {
  readonly symbol: SymbolCode;
  readonly netAmountMillionWon: number;
}

export function buildProgramSymbolBars(
  symbols: readonly SymbolCode[],
  microNetMillionWonBySymbol: ReadonlyMap<SymbolCode, number>,
  activeSymbolProgram: ActiveSymbolProgramNet | null,
  nameOf: (code: SymbolCode) => string,
): readonly ProgramSymbolBar[] {
  const bySymbol = new Map<SymbolCode, number>();
  for (const code of symbols) {
    const val = microNetMillionWonBySymbol.get(code);
    if (val !== undefined) bySymbol.set(code, val);
  }
  if (
    activeSymbolProgram !== null
    && !isIndexCode(activeSymbolProgram.symbol)
    && !bySymbol.has(activeSymbolProgram.symbol)
  ) {
    bySymbol.set(activeSymbolProgram.symbol, activeSymbolProgram.netAmountMillionWon);
  }

  const bars: ProgramSymbolBar[] = [];
  for (const [symbol, netMillionWon] of bySymbol) {
    const netEok = eokFromMillionWon(netMillionWon);
    const direction: PhoneDirection = netEok > 0 ? "up" : netEok < 0 ? "down" : "flat";
    bars.push({
      symbol,
      name: nameOf(symbol),
      netEok,
      direction,
    });
  }

  bars.sort((a, b) => Math.abs(b.netEok) - Math.abs(a.netEok) || a.symbol.localeCompare(b.symbol));
  return bars;
}

export interface StreamPauseState {
  readonly manualPaused: boolean;
  readonly pressing: boolean;
}

export function isStreamFrozen(state: StreamPauseState): boolean {
  return state.manualPaused || state.pressing;
}
