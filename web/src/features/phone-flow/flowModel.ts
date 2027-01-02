import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleEvent } from "../../api/generated/WhaleEvent";
import { formatKstClock } from "../../lib/time";
import { isIndexCode } from "../../lib/symbol";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS, type PhoneDirection } from "../phone-ui/types";
import { eokFromMillionWon } from "../program/program";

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
    return { groups: [], totalCount: 0 };
  }

  const buckets = new Map<ScatterQuadrant, WhaleProgramPairItem[]>([
    ["both_buy", []],
    ["diverged", []],
    ["both_sell", []],
  ]);

  for (const input of inputs) {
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
    totalCount: inputs.length,
  };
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

export type ProgramKind = "total" | "nonArbitrage" | "arbitrage";

export interface ProgramKindRow {
  readonly kind: ProgramKind;
  readonly label: string;
  readonly kospiEok: number | null;
  readonly kosdaqEok: number | null;
  readonly sumEok: number | null;
}

export interface MarketProgramInput {
  readonly flowCard: MarketOverviewFlowCard | undefined;
  readonly intraday: MarketOverviewIntradayFlow | undefined;
}

export function sumPresent(first: number | null, second: number | null): number | null {
  return first === null || second === null ? null : first + second;
}

function programValuesOf({ flowCard, intraday }: MarketProgramInput): Readonly<Record<ProgramKind, number | null>> {
  const latestDay = flowCard?.program.status === "ok" ? flowCard.program.value.at(-1) : undefined;
  if (latestDay !== undefined) {
    return { total: latestDay.totalEok, nonArbitrage: latestDay.nonArbitrageEok, arbitrage: latestDay.arbitrageEok };
  }
  const latest = buildProgramTimeRows(intraday, []).at(0);
  return {
    total: latest?.totalEok ?? null,
    nonArbitrage: latest?.nonArbitrageEok ?? null,
    arbitrage: latest?.arbitrageEok ?? null,
  };
}

const PROGRAM_KINDS: readonly { readonly kind: ProgramKind; readonly label: string }[] = [
  { kind: "total", label: "전체" },
  { kind: "nonArbitrage", label: "비차익" },
  { kind: "arbitrage", label: "차익" },
];

export function buildProgramKindRows(kospi: MarketProgramInput, kosdaq: MarketProgramInput): readonly ProgramKindRow[] {
  const first = programValuesOf(kospi);
  const second = programValuesOf(kosdaq);
  return PROGRAM_KINDS.map(({ kind, label }) => ({
    kind,
    label,
    kospiEok: first[kind],
    kosdaqEok: second[kind],
    sumEok: sumPresent(first[kind], second[kind]),
  }));
}

export interface ProgramTimeRow {
  readonly at: number;
  readonly totalEok: number;
  readonly nonArbitrageEok: number | null;
  readonly arbitrageEok: number | null;
}

export const PROGRAM_TIME_MARKS = ["10:00", "09:30", "09:00"] as const;

export function buildProgramTimeRows(
  intraday: MarketOverviewIntradayFlow | undefined,
  marks: readonly string[] = PROGRAM_TIME_MARKS,
): readonly ProgramTimeRow[] {
  const ordered = (intraday?.points ?? [])
    .flatMap((point) =>
      point.programEok === null
        ? []
        : [
            {
              at: point.at,
              totalEok: point.programEok,
              nonArbitrageEok: point.programNonArbitrageEok ?? null,
              arbitrageEok: point.programArbitrageEok ?? null,
            },
          ],
    )
    .sort((a, b) => a.at - b.at);
  const latest = ordered.at(-1);
  if (latest === undefined) return [];
  const rows = [latest];
  for (const mark of marks) {
    const found = ordered.findLast((row) => formatKstClock(row.at) <= mark);
    if (found !== undefined && !rows.some((row) => row.at === found.at)) rows.push(found);
  }
  return rows.sort((a, b) => b.at - a.at);
}

export interface ProgramSymbolRow {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly netEok: number;
}

export function buildProgramSymbolRows(
  symbols: readonly SymbolCode[],
  microNetMillionWonBySymbol: ReadonlyMap<SymbolCode, number>,
  nameOf: (code: SymbolCode) => string,
): readonly ProgramSymbolRow[] {
  const rows: ProgramSymbolRow[] = [];
  for (const symbol of new Set(symbols)) {
    const netMillionWon = microNetMillionWonBySymbol.get(symbol);
    if (netMillionWon === undefined) continue;
    rows.push({ symbol, name: nameOf(symbol), netEok: eokFromMillionWon(netMillionWon) });
  }
  return rows;
}

export interface StreamPauseState {
  readonly manualPaused: boolean;
  readonly pressing: boolean;
}

export function isStreamFrozen(state: StreamPauseState): boolean {
  return state.manualPaused || state.pressing;
}
