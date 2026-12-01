import type { EntryContext } from "../../api/generated/EntryContext";
import type { EntryContextState } from "../../api/generated/EntryContextState";
import {
  PATTERN_CONDITIONS,
  type PatternAxisId,
  type PatternBins,
  type PatternCondition,
  type PatternConditionId,
  type PatternIndex,
} from "./journalPatternConditions";
import type { JournalTrade } from "./journalTypes";
import { aggregateWhere, formatWhereWon, formatWinRate, type WhereAgg, type WhereConclusionSegment } from "./journalWhereModel";

export const PATTERN_MIN_TRADES = 8;
const SUMMARY_ROWS = 5;
const OVERHEATED = 0.15;
const SUPPORT_ABOVE = 0.015;
const SUPPORT_BELOW = 0.01;
const SHORT_ALIGN_SPREAD = 0.03;
const VALUE_AREA_SUPPORT = 0.02;
const NEAR_HIGH = 0.93;
const NEAR_LOW_SHARE = 0.25;
const BIG_CANDLE = 0.07;
const PULLBACK = 1.01;
const GAP_UP = 0.03;
const TRILLION = 1e12;
const HUNDRED_MILLION = 1e8;

export function entryKeyOf(day: string, orderNo: string, code: string): string {
  return `${day}|${orderNo}|${code}`;
}

function usable(state: EntryContextState): boolean {
  return state === "measured" || state === "insufficient_history";
}

function align(p: number, a5: number | null, a20: number | null, a60: number | null, a120: number | null): string | null {
  if (a5 === null || a20 === null || a60 === null || a120 === null) return null;
  if (a5 > a20 && a20 > a60 && a60 > a120) return "정배열";
  if (a5 < a20 && a20 < a60 && a60 < a120) return "역배열";
  const spread = (Math.max(a5, a20, a60) - Math.min(a5, a20, a60)) / p;
  return a5 > a20 && spread >= SHORT_ALIGN_SPREAD ? "단기 정배열" : "수렴·혼조";
}

function maPosition(ctx: EntryContext, lowSeen: number): string | null {
  const p = ctx.price;
  const { ma5, ma20, ma60, ma120, prevMa20, prevMa60, prevMa120, prevClose } = ctx.daily;
  if (ma5 === null || ma20 === null || prevMa20 === null || prevClose === null) return null;
  const touched = (ma: number | null) => ma !== null && lowSeen <= ma * (1 + SUPPORT_ABOVE) && p >= ma * (1 - SUPPORT_BELOW);
  const crossed = (prevMa: number | null, ma: number | null) => prevMa !== null && ma !== null && prevClose < prevMa && p > ma;
  if (p / ma20 - 1 >= OVERHEATED) return "이격 과열";
  if (crossed(prevMa20, ma20)) return "20일선 돌파";
  if (touched(ma20)) return "20일선 지지";
  if (crossed(prevMa60, ma60) || crossed(prevMa120, ma120) || touched(ma60) || touched(ma120)) return "60·120일선";
  if (p > ma5 && ma5 > ma20) return "5일선 위 추세";
  return p < ma20 ? "20일선 아래" : "5·20일선 사이";
}

function valueArea(ctx: EntryContext, lowSeen: number): string | null {
  const { vah, val, prevClose } = ctx.daily;
  if (vah === null || val === null || prevClose === null) return null;
  const p = ctx.price;
  if (p > vah) return prevClose <= vah ? "상단 돌파" : "매물대 위";
  if (p < val) return "매물대 아래";
  return lowSeen <= val * (1 + VALUE_AREA_SUPPORT) ? "하단 지지" : "매물대 내부";
}

function highDistance(p: number, high: number | null, low: number | null): string | null {
  if (high === null || low === null) return null;
  if (p >= high) return "신고가 돌파";
  if (p >= high * NEAR_HIGH) return "전고점 근접";
  return high > low && (p - low) / (high - low) <= NEAR_LOW_SHARE ? "바닥권" : "박스권";
}

function candlePattern(ctx: EntryContext): string | null {
  const closes = ctx.daily.recentCloses;
  const { dayOpen, low5d, low60d } = ctx.daily;
  if (closes.length < 4 || low5d === null || low60d === null) return null;
  const [c4, c3, c2, c1] = closes.slice(-4) as [number, number, number, number];
  const p = ctx.price;
  if (c1 / c2 - 1 >= BIG_CANDLE) return p <= c1 * PULLBACK ? "장대양봉 뒤 눌림" : "장대양봉 뒤 추격";
  if (dayOpen !== null && dayOpen / c1 - 1 >= GAP_UP) return "갭상승";
  if (c1 > c2 && c2 > c3 && c3 > c4) return "연속 양봉";
  if (low5d <= low60d && p > c1) return "바닥 반등";
  const falls = [c1 < c2, c2 < c3, c3 < c4].filter(Boolean).length;
  return falls >= 2 ? "음봉 조정 중" : "특징 없음";
}

function capBin(won: number | null): string | null {
  if (won === null) return null;
  if (won >= 10 * TRILLION) return "대형 10조 이상";
  if (won >= TRILLION) return "중대형 1~10조";
  if (won >= 0.3 * TRILLION) return "중소형 3천억~1조";
  return "소형 3천억 미만";
}

function valueBin(won: number | null): string | null {
  if (won === null) return null;
  if (won >= 1000 * HUNDRED_MILLION) return "1,000억 이상";
  if (won >= 300 * HUNDRED_MILLION) return "300~1,000억";
  if (won >= 100 * HUNDRED_MILLION) return "100~300억";
  return "100억 미만";
}

function indexTrend(ctx: EntryContext): string | null {
  const { indexPrevClose, indexMa20, indexMa5, indexMa5Prev } = ctx.market;
  if (indexPrevClose === null || indexMa20 === null || indexMa5 === null || indexMa5Prev === null) return null;
  const above = indexPrevClose > indexMa20;
  const rising = indexMa5 > indexMa5Prev;
  if (above) return rising ? "20일선 위 · 상승" : "20일선 위 · 꺾임";
  return rising ? "20일선 아래 · 반등" : "20일선 아래 · 하락";
}

export function classifyEntry(ctx: EntryContext): PatternBins {
  const bins = new Map<PatternConditionId, string>();
  const put = (id: PatternConditionId, bin: string | null) => {
    if (bin !== null) bins.set(id, bin);
  };
  const p = ctx.price;
  if (usable(ctx.daily.state)) {
    const lowSeen = Math.min(p, ctx.daily.dayOpen ?? p);
    put("align", align(p, ctx.daily.ma5, ctx.daily.ma20, ctx.daily.ma60, ctx.daily.ma120));
    put("maPos", maPosition(ctx, lowSeen));
    put("vp", valueArea(ctx, lowSeen));
    put("high", highDistance(p, ctx.daily.high52w, ctx.daily.low52w));
    put("pat", candlePattern(ctx));
  }
  if (ctx.size.state !== "symbol_not_collected") {
    put("cap", capBin(ctx.size.marketCapWon));
    put("tv", valueBin(ctx.size.avgValueWon20d));
    if (ctx.size.market !== null) put("board", ctx.size.market === "kospi" ? "코스피" : "코스닥");
  }
  if (usable(ctx.market.state)) put("itrend", indexTrend(ctx));
  return bins;
}

export interface PatternReading {
  readonly bins: PatternBins;
  readonly context: EntryContext;
}

export function buildPatternReadings(trades: readonly JournalTrade[], contexts: readonly EntryContext[]): ReadonlyMap<string, PatternReading> {
  const byEntry = new Map(contexts.map((ctx) => [entryKeyOf(ctx.day, ctx.orderNo, ctx.code), ctx]));
  const readings = new Map<string, PatternReading>();
  for (const trade of trades) {
    const first = trade.buys[0];
    const context = first === undefined ? undefined : byEntry.get(entryKeyOf(first.day, first.orderNo, trade.code));
    if (context !== undefined && context.price === first?.price) readings.set(trade.id, { bins: classifyEntry(context), context });
  }
  return readings;
}

export function patternIndexOf(readings: ReadonlyMap<string, PatternReading>): PatternIndex {
  return new Map([...readings].map(([id, reading]) => [id, reading.bins]));
}

export interface PatternBinRow {
  readonly condition: PatternCondition;
  readonly bin: string;
  readonly agg: WhereAgg;
  readonly share: number;
}

export interface PatternConditionTable {
  readonly condition: PatternCondition;
  readonly measured: number;
  readonly missing: number;
  readonly rows: readonly PatternBinRow[];
}

export function conditionTable(condition: PatternCondition, trades: readonly JournalTrade[], index: PatternIndex, afterCost: boolean): PatternConditionTable {
  const groups = new Map<string, JournalTrade[]>(condition.bins.map((bin) => [bin, []]));
  for (const trade of trades) {
    const bin = index.get(trade.id)?.get(condition.id);
    if (bin !== undefined) groups.get(bin)?.push(trade);
  }
  const measured = [...groups.values()].reduce((sum, group) => sum + group.length, 0);
  return {
    condition,
    measured,
    missing: trades.length - measured,
    rows: condition.bins.map((bin) => {
      const agg = aggregateWhere(groups.get(bin) ?? [], afterCost);
      return { condition, bin, agg, share: measured > 0 ? (agg.n / measured) * 100 : 0 };
    }),
  };
}

export interface PatternSplit {
  readonly condition: PatternCondition;
  readonly high: PatternBinRow;
  readonly low: PatternBinRow;
  readonly gap: number;
}

export interface PatternSummary {
  readonly best: readonly PatternBinRow[];
  readonly worst: readonly PatternBinRow[];
  readonly splits: readonly PatternSplit[];
}

function winRateOf(row: PatternBinRow): number {
  return row.agg.wr ?? 0;
}

export function summarizePatterns(tables: readonly PatternConditionTable[]): PatternSummary {
  const sampled = tables.flatMap((table) => table.rows).filter((row) => row.agg.n >= PATTERN_MIN_TRADES);
  const splits = tables
    .map((table): PatternSplit | null => {
      const rows = table.rows.filter((row) => row.agg.n >= PATTERN_MIN_TRADES);
      if (rows.length < 2) return null;
      const high = rows.reduce((a, b) => (winRateOf(b) > winRateOf(a) ? b : a));
      const low = rows.reduce((a, b) => (winRateOf(b) < winRateOf(a) ? b : a));
      return { condition: table.condition, high, low, gap: winRateOf(high) - winRateOf(low) };
    })
    .filter((split): split is PatternSplit => split !== null && split.gap > 0)
    .sort((a, b) => b.gap - a.gap)
    .slice(0, SUMMARY_ROWS);
  return {
    best: sampled.filter((row) => row.agg.net > 0).sort((a, b) => b.agg.net - a.agg.net).slice(0, SUMMARY_ROWS),
    worst: sampled.filter((row) => row.agg.net < 0).sort((a, b) => a.agg.net - b.agg.net).slice(0, SUMMARY_ROWS),
    splits,
  };
}

export function buildAxisConclusion(tables: readonly PatternConditionTable[]): readonly WhereConclusionSegment[] {
  const first = tables.find((table) => table.measured > 0);
  const sampled = tables.flatMap((table) => table.rows).filter((row) => row.agg.n >= PATTERN_MIN_TRADES);
  if (first === undefined) return [{ text: "잰 매매가 없습니다." }];
  const often = first.rows.reduce((a, b) => (b.agg.n > a.agg.n ? b : a));
  const segments: WhereConclusionSegment[] = [
    { text: `가장 자주 산 자리는 ${first.condition.name} ` },
    { text: often.bin, emphasis: "strong" },
    { text: `(${often.agg.n}건 · ${Math.round(often.share)}%).` },
  ];
  if (sampled.length === 0) return [...segments, { text: ` 표본 ${PATTERN_MIN_TRADES}건 이상인 구간이 아직 없습니다.` }];
  const best = sampled.reduce((a, b) => (b.agg.net > a.agg.net ? b : a));
  const worst = sampled.reduce((a, b) => (b.agg.net < a.agg.net ? b : a));
  if (best.agg.net > 0) {
    segments.push({ text: ` 가장 많이 번 자리는 ${best.condition.name} ` }, { text: `${best.bin} ${formatWhereWon(best.agg.net)}`, emphasis: "up" }, { text: `(승률 ${formatWinRate(best.agg.wr)}).` });
  }
  if (worst.agg.net < 0) {
    segments.push({ text: ` 가장 많이 잃은 자리는 ${worst.condition.name} ` }, { text: `${worst.bin} ${formatWhereWon(worst.agg.net)}`, emphasis: "dn" }, { text: `(승률 ${formatWinRate(worst.agg.wr)}).` });
  }
  return segments;
}

export interface AxisCoverage {
  readonly total: number;
  readonly measured: number;
  readonly unmatched: number;
  readonly held: number;
  readonly young: number;
}

export function axisCoverage(axis: PatternAxisId, trades: readonly JournalTrade[], readings: ReadonlyMap<string, PatternReading>): AxisCoverage {
  const conditions = PATTERN_CONDITIONS.filter((condition) => condition.axis === axis);
  let measured = 0;
  let unmatched = 0;
  let held = 0;
  let young = 0;
  for (const trade of trades) {
    const reading = readings.get(trade.id);
    if (reading === undefined) {
      unmatched += 1;
      continue;
    }
    if (conditions.some((condition) => reading.bins.has(condition.id))) measured += 1;
    const state = axis === "daily" ? reading.context.daily.state : axis === "size" ? reading.context.size.state : reading.context.market.state;
    if (state === "price_basis_mismatch") held += 1;
    if (state === "insufficient_history") young += 1;
  }
  return { total: trades.length, measured, unmatched, held, young };
}

export interface PatternStripPoint {
  readonly trade: JournalTrade;
  readonly value: number;
}

export interface PatternStripSpec {
  readonly name: string;
  readonly unit: string;
  readonly ticks: readonly number[];
  readonly log: boolean;
  readonly valueOf: (ctx: EntryContext) => number | null;
}

export const PATTERN_STRIPS: Readonly<Record<PatternAxisId, PatternStripSpec>> = {
  daily: {
    name: "20일선 이격도",
    unit: "%",
    ticks: [-20, -10, 0, 10, 20, 30],
    log: false,
    valueOf: (ctx) => (ctx.daily.ma20 !== null && usable(ctx.daily.state) ? (ctx.price / ctx.daily.ma20 - 1) * 100 : null),
  },
  size: {
    name: "시가총액",
    unit: "조",
    ticks: [0.1, 1, 10, 100],
    log: true,
    valueOf: (ctx) => (ctx.size.marketCapWon !== null && ctx.size.marketCapWon > 0 ? ctx.size.marketCapWon / TRILLION : null),
  },
  market: {
    name: "지수 전일 종가의 20일선 이격도",
    unit: "%",
    ticks: [-6, -3, 0, 3, 6],
    log: false,
    valueOf: (ctx) => (ctx.market.indexPrevClose !== null && ctx.market.indexMa20 !== null ? (ctx.market.indexPrevClose / ctx.market.indexMa20 - 1) * 100 : null),
  },
};

export function stripPoints(axis: PatternAxisId, trades: readonly JournalTrade[], readings: ReadonlyMap<string, PatternReading>): readonly PatternStripPoint[] {
  const spec = PATTERN_STRIPS[axis];
  return trades.flatMap((trade) => {
    const reading = readings.get(trade.id);
    const value = reading === undefined ? null : spec.valueOf(reading.context);
    return value === null || !Number.isFinite(value) ? [] : [{ trade, value }];
  });
}
