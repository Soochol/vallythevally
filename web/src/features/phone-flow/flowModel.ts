import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import { MINUS } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS, type PhoneDirection } from "../phone-ui/types";
import { eokFromMillionWon } from "../program/program";

export const FLOW_SECTION_ITEMS = [
  { id: "whale", label: "고래" },
  { id: "program", label: "프로그램" },
  { id: "investors", label: "투자자" },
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

export interface WhaleProgramPairInput {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly whaleNetMillionWon: number;
  readonly programNetMillionWon: number;
}

export interface WhaleProgramPairItem {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly whaleNetMillionWon: number;
  readonly programNetMillionWon: number;
  readonly whaleNetEok: number;
  readonly programNetEok: number;
  readonly whaleDirection: PhoneDirection;
  readonly programDirection: PhoneDirection;
  readonly quadrant: ScatterQuadrant;
  readonly tone: PhoneDirection;
}

export interface WhaleProgramGroup {
  readonly id: ScatterQuadrant;
  readonly label: string;
  readonly tone: PhoneDirection;
  readonly items: readonly WhaleProgramPairItem[];
}

export interface WhaleProgramGroupsModel {
  readonly groups: readonly WhaleProgramGroup[];
  readonly maxAbsMillionWon: number;
  readonly totalCount: number;
}

const WHALE_GROUP_ORDER: readonly {
  readonly id: ScatterQuadrant;
  readonly label: string;
  readonly tone: PhoneDirection;
}[] = [
  { id: "both_buy", label: "둘 다 매수", tone: "up" },
  { id: "diverged", label: "엇갈림", tone: "flat" },
  { id: "both_sell", label: "둘 다 매도", tone: "down" },
];

function directionOf(value: number): PhoneDirection {
  return value > 0 ? "up" : value < 0 ? "down" : "flat";
}

export function buildWhaleProgramGroups(
  inputs: readonly WhaleProgramPairInput[],
): WhaleProgramGroupsModel {
  if (inputs.length === 0) {
    return { groups: [], maxAbsMillionWon: 1, totalCount: 0 };
  }

  let maxAbsMillionWon = 1;
  const buckets = new Map<ScatterQuadrant, WhaleProgramPairItem[]>([
    ["both_buy", []],
    ["diverged", []],
    ["both_sell", []],
  ]);

  for (const input of inputs) {
    const absWhale = Math.abs(input.whaleNetMillionWon);
    const absProgram = Math.abs(input.programNetMillionWon);
    if (absWhale > maxAbsMillionWon) maxAbsMillionWon = absWhale;
    if (absProgram > maxAbsMillionWon) maxAbsMillionWon = absProgram;

    const { quadrant, tone } = classifyScatterQuadrant(
      input.whaleNetMillionWon,
      input.programNetMillionWon,
    );
    const whaleNetEok = eokFromMillionWon(input.whaleNetMillionWon);
    const programNetEok = eokFromMillionWon(input.programNetMillionWon);

    buckets.get(quadrant)?.push({
      symbol: input.symbol,
      name: input.name,
      whaleNetMillionWon: input.whaleNetMillionWon,
      programNetMillionWon: input.programNetMillionWon,
      whaleNetEok,
      programNetEok,
      whaleDirection: directionOf(whaleNetEok),
      programDirection: directionOf(programNetEok),
      quadrant,
      tone,
    });
  }

  const groups: WhaleProgramGroup[] = [];
  for (const meta of WHALE_GROUP_ORDER) {
    const items = buckets.get(meta.id) ?? [];
    if (items.length === 0) continue;
    items.sort((a, b) => {
      const magA = Math.abs(a.whaleNetMillionWon) + Math.abs(a.programNetMillionWon);
      const magB = Math.abs(b.whaleNetMillionWon) + Math.abs(b.programNetMillionWon);
      return magB - magA || a.symbol.localeCompare(b.symbol);
    });
    groups.push({
      id: meta.id,
      label: meta.label,
      tone: meta.tone,
      items,
    });
  }

  return {
    groups,
    maxAbsMillionWon,
    totalCount: inputs.length,
  };
}

const wholeFormat = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const oneDecimalFormat = new Intl.NumberFormat("ko-KR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

export function formatSignedPairEok(eok: number): string {
  if (!Number.isFinite(eok) || eok === 0) return "0.0억";
  const sign = eok > 0 ? "+" : MINUS;
  const abs = Math.abs(eok);
  if (abs >= 10_000) return `${sign}${oneDecimalFormat.format(abs / 10_000)}조`;
  if (abs >= 1_000) return `${sign}${wholeFormat.format(Math.round(abs))}억`;
  return `${sign}${oneDecimalFormat.format(abs)}억`;
}

export type WhaleScope = "mine" | "all";

export type WhaleAmountPreset = 0 | 30_000_000 | 100_000_000 | 300_000_000;

export const WHALE_BIG_TRADE_WON = 300_000_000;

export const WHALE_AMOUNT_OPTIONS: readonly {
  readonly value: WhaleAmountPreset;
  readonly label: string;
}[] = [
  { value: 0, label: "전체 (1천만+)" },
  { value: 30_000_000, label: "3천만 이상" },
  { value: 100_000_000, label: "1억 이상" },
  { value: 300_000_000, label: "3억 이상" },
];

export function filterWhaleEvents(
  events: readonly WhaleEvent[],
  scope: WhaleScope,
  watchlistSet: ReadonlySet<SymbolCode>,
  minAmountWon: number,
): readonly WhaleEvent[] {
  return events.filter((ev) => {
    if (scope === "mine" && !watchlistSet.has(ev.symbol)) return false;
    if (minAmountWon > 0 && ev.amountWon < minAmountWon) return false;
    return true;
  });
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
  const direction: PhoneDirection = directionOf(metricForDirection);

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

export function buildProgramSymbolBars(
  symbols: readonly SymbolCode[],
  microNetMillionWonBySymbol: ReadonlyMap<SymbolCode, number>,
  nameOf: (code: SymbolCode) => string,
): readonly ProgramSymbolBar[] {
  const bars: ProgramSymbolBar[] = [];
  const seen = new Set<SymbolCode>();
  for (const symbol of symbols) {
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    const netMillionWon = microNetMillionWonBySymbol.get(symbol);
    if (netMillionWon === undefined) continue;
    const netEok = eokFromMillionWon(netMillionWon);
    bars.push({
      symbol,
      name: nameOf(symbol),
      netEok,
      direction: directionOf(netEok),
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
