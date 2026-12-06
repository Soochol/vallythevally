import type { MarketOverviewBrokerBook } from "../../api/generated/MarketOverviewBrokerBook";
import type { MarketOverviewFlowLeader } from "../../api/generated/MarketOverviewFlowLeader";
import type { MarketOverviewOrderbookStock } from "../../api/generated/MarketOverviewOrderbookStock";
import type { MarketOverviewStreak } from "../../api/generated/MarketOverviewStreak";
import type { MarketOverviewStreakBoard } from "../../api/generated/MarketOverviewStreakBoard";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchMicroRow } from "../../api/generated/WatchMicroRow";
import type { WhaleStockSummary } from "../../api/generated/WhaleStockSummary";
import { formatSignedMillionWonCompact } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { signedEok, signedRate, toneOf } from "../market-page/marketFormat";
import type { ConsensusAxisKey, ConsensusAxisPoint, PhoneDirection } from "../phone-ui/types";
import { HOME_MOVER_LIMIT, type HomeMoverCardModel, type SpoofingCostTier } from "./types";

export interface StreakBoardPair {
  readonly buying: MarketOverviewStreakBoard | null;
  readonly selling: MarketOverviewStreakBoard | null;
}

export interface RankHomeMoversInput {
  readonly symbols: readonly SymbolCode[];
  readonly symbolNames: ReadonlyMap<SymbolCode, string>;
  readonly quotes: ReadonlyMap<SymbolCode, Quote>;
  readonly microRows: ReadonlyMap<SymbolCode, WatchMicroRow>;
  readonly whaleSummaries: ReadonlyMap<SymbolCode, WhaleStockSummary>;
  readonly brokerBook: MarketOverviewBrokerBook | null;
  readonly streakBoards: readonly StreakBoardPair[];
  readonly limit?: number;
}

interface SignedStreak {
  readonly days: number;
  readonly netEok: number;
  readonly name: string;
}

interface AxisScore {
  readonly axis: ConsensusAxisPoint;
  readonly weight: number;
}

interface RankedCandidate {
  readonly model: HomeMoverCardModel;
  readonly crossConfirmed: boolean;
  readonly alignedCount: number;
  readonly weightedScore: number;
  readonly magnitude: number;
  readonly order: number;
}

const AXIS_WEIGHT: Readonly<Record<ConsensusAxisKey, number>> = {
  whale: 3,
  program: 3,
  broker: 2,
  etf: 2,
  pressure: 1,
};

const COST_LABEL: Readonly<Record<SpoofingCostTier, string>> = {
  high: "비용 높음",
  medium: "비용 중간",
  low: "비용 낮음",
};

const WHALE_SATURATION_MILLION = 3_000;
const PROGRAM_SATURATION_MILLION = 2_000;
const BROKER_SATURATION_EOK = 500;
const MIN_MICRO_MILLION = 10;
const MIN_QUOTE_PRESSURE_RATE = 0.5;

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

function directionOf(value: number): PhoneDirection {
  if (!Number.isFinite(value) || value === 0) return "flat";
  return value > 0 ? "up" : "down";
}

function signalStrength(absValue: number, saturation: number, minActive = 0.25): number {
  if (!Number.isFinite(absValue) || absValue <= 0) return 0;
  return Math.max(minActive, clamp01(absValue / saturation));
}

function indexLeaders(leaders: readonly MarketOverviewFlowLeader[]): Map<SymbolCode, MarketOverviewFlowLeader> {
  const map = new Map<SymbolCode, MarketOverviewFlowLeader>();
  for (const item of leaders) {
    if (!map.has(item.code)) map.set(item.code, item);
  }
  return map;
}

function indexOrderbook(rows: readonly MarketOverviewOrderbookStock[]): Map<SymbolCode, MarketOverviewOrderbookStock> {
  const map = new Map<SymbolCode, MarketOverviewOrderbookStock>();
  for (const item of rows) {
    if (!map.has(item.code)) map.set(item.code, item);
  }
  return map;
}

function indexStreaks(
  boards: readonly StreakBoardPair[],
  side: "foreign" | "institution",
): Map<SymbolCode, SignedStreak> {
  const map = new Map<SymbolCode, SignedStreak>();
  const record = (items: readonly MarketOverviewStreak[], sign: 1 | -1) => {
    for (const item of items) {
      const absDays = Math.abs(Number(item.days));
      if (!Number.isFinite(absDays) || absDays === 0) continue;
      const existing = map.get(item.code);
      if (!existing || absDays > Math.abs(existing.days)) {
        map.set(item.code, {
          days: sign * absDays,
          netEok: sign * Math.abs(item.netEok),
          name: item.name,
        });
      }
    }
  };
  for (const pair of boards) {
    if (pair.buying) record(pair.buying[side], 1);
    if (pair.selling) record(pair.selling[side], -1);
  }
  return map;
}

function resolveWhaleMillion(micro: WatchMicroRow | undefined, summary: WhaleStockSummary | undefined): number | null {
  if (micro?.whaleNetMillionWon !== undefined && Number.isFinite(micro.whaleNetMillionWon)) {
    return micro.whaleNetMillionWon;
  }
  if (summary !== undefined && Number.isFinite(summary.netWon) && summary.netWon !== 0) {
    return summary.netWon / 1_000_000;
  }
  return null;
}

function resolveProgramMillion(micro: WatchMicroRow | undefined, leader: MarketOverviewFlowLeader | undefined): number | null {
  if (micro?.programNetMillionWon !== undefined && Number.isFinite(micro.programNetMillionWon)) {
    return micro.programNetMillionWon;
  }
  if (leader !== undefined && Number.isFinite(leader.netEok) && leader.netEok !== 0) {
    return leader.netEok * 100;
  }
  return null;
}

function buildWhaleAxis(millionWon: number | null): AxisScore {
  if (millionWon === null || Math.abs(millionWon) < MIN_MICRO_MILLION) {
    return {
      axis: { key: "whale", label: "고래", direction: "flat", strength: 0 },
      weight: AXIS_WEIGHT.whale,
    };
  }
  return {
    axis: {
      key: "whale",
      label: "고래",
      direction: directionOf(millionWon),
      strength: signalStrength(Math.abs(millionWon), WHALE_SATURATION_MILLION),
    },
    weight: AXIS_WEIGHT.whale,
  };
}

function buildProgramAxis(millionWon: number | null): AxisScore {
  if (millionWon === null || Math.abs(millionWon) < MIN_MICRO_MILLION) {
    return {
      axis: { key: "program", label: "프로그램", direction: "flat", strength: 0 },
      weight: AXIS_WEIGHT.program,
    };
  }
  return {
    axis: {
      key: "program",
      label: "프로그램",
      direction: directionOf(millionWon),
      strength: signalStrength(Math.abs(millionWon), PROGRAM_SATURATION_MILLION),
    },
    weight: AXIS_WEIGHT.program,
  };
}

function buildBrokerAxis(
  leader: MarketOverviewFlowLeader | undefined,
  streak: SignedStreak | undefined,
): AxisScore {
  const leaderEok = leader !== undefined && Number.isFinite(leader.netEok) ? leader.netEok : 0;
  const streakDays = streak !== undefined ? streak.days : 0;
  if (leaderEok === 0 && streakDays === 0) {
    return {
      axis: { key: "broker", label: "외국계 창구", direction: "flat", strength: 0 },
      weight: AXIS_WEIGHT.broker,
    };
  }
  const leaderSigned = leaderEok === 0 ? 0 : Math.sign(leaderEok) * signalStrength(Math.abs(leaderEok), BROKER_SATURATION_EOK, 0.35);
  const streakSigned = streakDays === 0 ? 0 : Math.sign(streakDays) * signalStrength(Math.abs(streakDays), 5, 0.35);
  const combined = leaderSigned + streakSigned;
  if (combined === 0) {
    return {
      axis: { key: "broker", label: "외국계 창구", direction: "flat", strength: 0 },
      weight: AXIS_WEIGHT.broker,
    };
  }
  return {
    axis: {
      key: "broker",
      label: "외국계 창구",
      direction: directionOf(combined),
      strength: clamp01(Math.max(Math.abs(leaderSigned), Math.abs(streakSigned))),
    },
    weight: AXIS_WEIGHT.broker,
  };
}

function buildInstitutionAxis(streak: SignedStreak | undefined): AxisScore {
  if (streak === undefined || streak.days === 0) {
    return {
      axis: { key: "etf", label: "기관 · ETF", direction: "flat", strength: 0 },
      weight: AXIS_WEIGHT.etf,
    };
  }
  return {
    axis: {
      key: "etf",
      label: "기관 · ETF",
      direction: directionOf(streak.days),
      strength: signalStrength(Math.abs(streak.days), 5, 0.35),
    },
    weight: AXIS_WEIGHT.etf,
  };
}

function buildPressureAxis(
  buyPressure: MarketOverviewOrderbookStock | undefined,
  sellPressure: MarketOverviewOrderbookStock | undefined,
  quote: Quote | undefined,
): AxisScore {
  if (buyPressure !== undefined) {
    return {
      axis: {
        key: "pressure",
        label: "체결 압력",
        direction: "up",
        strength: signalStrength(Math.max(10, buyPressure.bidAskRatio - 100), 120, 0.4),
      },
      weight: AXIS_WEIGHT.pressure,
    };
  }
  if (sellPressure !== undefined) {
    return {
      axis: {
        key: "pressure",
        label: "체결 압력",
        direction: "down",
        strength: signalStrength(Math.max(10, 100 - sellPressure.bidAskRatio), 60, 0.4),
      },
      weight: AXIS_WEIGHT.pressure,
    };
  }
  if (quote !== undefined && Number.isFinite(quote.changeRate) && Math.abs(quote.changeRate) >= MIN_QUOTE_PRESSURE_RATE) {
    return {
      axis: {
        key: "pressure",
        label: "체결 압력",
        direction: directionOf(quote.changeRate),
        strength: Math.min(0.85, signalStrength(Math.abs(quote.changeRate), 5, 0.25)),
      },
      weight: AXIS_WEIGHT.pressure,
    };
  }
  return {
    axis: { key: "pressure", label: "체결 압력", direction: "flat", strength: 0 },
    weight: AXIS_WEIGHT.pressure,
  };
}

function resolveCostTier(aligned: readonly ConsensusAxisPoint[]): SpoofingCostTier {
  if (aligned.some((axis) => axis.key === "whale" || axis.key === "program")) return "high";
  if (aligned.some((axis) => axis.key === "broker" || axis.key === "etf")) return "medium";
  return "low";
}

function buildEvidenceText(params: {
  readonly whaleMillion: number | null;
  readonly programMillion: number | null;
  readonly foreignLeader: MarketOverviewFlowLeader | undefined;
  readonly foreignStreak: SignedStreak | undefined;
  readonly instStreak: SignedStreak | undefined;
  readonly buyPressure: MarketOverviewOrderbookStock | undefined;
  readonly sellPressure: MarketOverviewOrderbookStock | undefined;
  readonly quote: Quote | undefined;
}): string {
  const parts: string[] = [];
  if (params.whaleMillion !== null && Math.abs(params.whaleMillion) >= MIN_MICRO_MILLION) {
    parts.push(`고래 ${formatSignedMillionWonCompact(params.whaleMillion)}`);
  }
  if (params.programMillion !== null && Math.abs(params.programMillion) >= MIN_MICRO_MILLION) {
    parts.push(`프로그램 ${formatSignedMillionWonCompact(params.programMillion)}`);
  }
  if (params.foreignStreak !== undefined && params.foreignStreak.days !== 0) {
    const label = params.foreignStreak.days > 0 ? "매수" : "매도";
    parts.push(`창구 ${Math.abs(params.foreignStreak.days)}일 ${label}`);
  } else if (params.foreignLeader !== undefined && params.foreignLeader.netEok !== 0) {
    parts.push(`창구 ${signedEok(params.foreignLeader.netEok)}`);
  }
  if (parts.length < 3 && params.instStreak !== undefined && params.instStreak.days !== 0) {
    const label = params.instStreak.days > 0 ? "매수" : "매도";
    parts.push(`기관 ${Math.abs(params.instStreak.days)}일 ${label}`);
  }
  if (parts.length < 3 && params.buyPressure !== undefined) {
    parts.push("호가 매수 우위");
  } else if (parts.length < 3 && params.sellPressure !== undefined) {
    parts.push("호가 매도 우위");
  }
  if (parts.length > 0) return parts.slice(0, 3).join(" · ");
  if (params.quote !== undefined && Number.isFinite(params.quote.changeRate)) {
    return `등락률 ${signedRate(params.quote.changeRate)} · 수급 교차 대기`;
  }
  return "수급 자료 대기";
}

function buildConsensusSummary(
  dominant: PhoneDirection,
  alignedCount: number,
  crossConfirmed: boolean,
  costTier: SpoofingCostTier,
): string {
  if (crossConfirmed && dominant !== "flat") {
    const verb = dominant === "up" ? "매수" : "매도";
    return `5축 중 ${alignedCount} ${verb} · ${COST_LABEL[costTier]}`;
  }
  if (alignedCount === 1) {
    return `단일 축 · ${COST_LABEL[costTier]}`;
  }
  return "교차 대기";
}

export function rankHomeMovers(input: RankHomeMoversInput): readonly HomeMoverCardModel[] {
  const limit = Math.max(0, input.limit ?? HOME_MOVER_LIMIT);
  if (limit === 0 || input.symbols.length === 0) return [];

  const foreignLeaders = indexLeaders(input.brokerBook?.foreignLeaders ?? []);
  const programLeaders = indexLeaders(input.brokerBook?.programLeaders ?? []);
  const buyPressures = indexOrderbook(input.brokerBook?.topBuyPressure ?? []);
  const sellPressures = indexOrderbook(input.brokerBook?.topSellPressure ?? []);
  const foreignStreaks = indexStreaks(input.streakBoards, "foreign");
  const instStreaks = indexStreaks(input.streakBoards, "institution");

  const seen = new Set<SymbolCode>();
  const ranked: RankedCandidate[] = [];

  for (const [order, symbol] of input.symbols.entries()) {
    if (seen.has(symbol) || isIndexCode(symbol)) continue;
    seen.add(symbol);

    const quote = input.quotes.get(symbol);
    const micro = input.microRows.get(symbol);
    const whaleSummary = input.whaleSummaries.get(symbol);
    const foreignLeader = foreignLeaders.get(symbol);
    const programLeader = programLeaders.get(symbol);
    const buyPressure = buyPressures.get(symbol);
    const sellPressure = sellPressures.get(symbol);
    const foreignStreak = foreignStreaks.get(symbol);
    const instStreak = instStreaks.get(symbol);

    const whaleMillion = resolveWhaleMillion(micro, whaleSummary);
    const programMillion = resolveProgramMillion(micro, programLeader);

    const scoredAxes: readonly AxisScore[] = [
      buildWhaleAxis(whaleMillion),
      buildProgramAxis(programMillion),
      buildBrokerAxis(foreignLeader, foreignStreak),
      buildInstitutionAxis(instStreak),
      buildPressureAxis(buyPressure, sellPressure, quote),
    ];

    let upWeight = 0;
    let downWeight = 0;
    let upCount = 0;
    let downCount = 0;
    let upStrength = 0;
    let downStrength = 0;

    for (const item of scoredAxes) {
      if (item.axis.direction === "up") {
        upWeight += item.weight;
        upCount += 1;
        upStrength += item.weight * item.axis.strength;
      } else if (item.axis.direction === "down") {
        downWeight += item.weight;
        downCount += 1;
        downStrength += item.weight * item.axis.strength;
      }
    }

    let dominant: PhoneDirection = "flat";
    let alignedCount = 0;
    let alignedStrength = 0;

    if (upWeight > 0 || downWeight > 0) {
      if (upWeight > downWeight || (upWeight === downWeight && upCount >= downCount)) {
        dominant = "up";
        alignedCount = upCount;
        alignedStrength = upStrength;
      } else {
        dominant = "down";
        alignedCount = downCount;
        alignedStrength = downStrength;
      }
    }

    const crossConfirmed = dominant !== "flat" && alignedCount >= 2;
    const alignedAxes = scoredAxes
      .map((item) => item.axis)
      .filter((axis) => dominant !== "flat" && axis.direction === dominant);
    const costTier = resolveCostTier(alignedAxes);
    const weightedScore = Math.abs(upWeight - downWeight) + alignedStrength;
    const changeRate =
      quote?.changeRate
      ?? foreignLeader?.changeRate
      ?? programLeader?.changeRate
      ?? buyPressure?.changeRate
      ?? sellPressure?.changeRate
      ?? null;
    const magnitude =
      Math.abs(whaleMillion ?? 0) / 100
      + Math.abs(programMillion ?? 0) / 100
      + Math.abs(foreignLeader?.netEok ?? 0)
      + Math.abs(changeRate ?? 0) * 10;

    const name =
      input.symbolNames.get(symbol)
      ?? foreignLeader?.name
      ?? programLeader?.name
      ?? buyPressure?.name
      ?? sellPressure?.name
      ?? foreignStreak?.name
      ?? instStreak?.name
      ?? symbol;

    const price = quote?.price ?? null;
    const direction = changeRate === null ? dominant : toneOf(changeRate);
    const evidenceText = buildEvidenceText({
      whaleMillion,
      programMillion,
      foreignLeader,
      foreignStreak,
      instStreak,
      buyPressure,
      sellPressure,
      quote,
    });
    const consensusSummary = buildConsensusSummary(dominant, alignedCount, crossConfirmed, costTier);

    ranked.push({
      model: {
        symbol,
        name,
        price,
        changeRate,
        direction,
        axes: scoredAxes.map((item) => item.axis),
        evidenceText,
        consensusSummary,
        costTier,
        crossConfirmed,
      },
      crossConfirmed,
      alignedCount,
      weightedScore,
      magnitude,
      order,
    });
  }

  ranked.sort((a, b) => {
    if (a.crossConfirmed !== b.crossConfirmed) return a.crossConfirmed ? -1 : 1;
    if (a.alignedCount !== b.alignedCount) return b.alignedCount - a.alignedCount;
    if (a.weightedScore !== b.weightedScore) return b.weightedScore - a.weightedScore;
    if (a.magnitude !== b.magnitude) return b.magnitude - a.magnitude;
    return a.order - b.order;
  });

  return ranked.slice(0, limit).map((item) => item.model);
}
