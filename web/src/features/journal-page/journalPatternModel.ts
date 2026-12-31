import type { EntryContext } from "../../api/generated/EntryContext";
import type { EntryContextState } from "../../api/generated/EntryContextState";
import type { EntrySource } from "../../api/generated/EntrySource";
import {
  PATTERN_CONDITIONS,
  type PatternAxisId,
  type PatternBins,
  type PatternCondition,
  type PatternConditionId,
  type PatternIndex,
} from "./journalPatternConditions";
import type { JournalTrade } from "./journalTypes";
import { aggregateWhere, formatWhereWon, formatWinRate, medianOf, type WhereAgg, type WhereConclusionSegment } from "./journalWhereModel";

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
const STRONG_INFLOW = 5;
const INFLOW = 1;
const ACCELERATION = 1.5;
const SELL_HEAVY = 1.3;
const BUY_HEAVY = 0.77;
const NEAR_LEVELS = 3;
const WALL_MULTIPLE = 3;
const LAST_WINDOW_MINUTES = 10;
const PREVIOUS_WINDOW_MINUTES = 30;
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

export interface EntryReadings {
  readonly dayOpen: number | null;
  readonly prevClose: number | null;
  readonly lowSeen: number;
  readonly position: number | null;
  readonly change: number | null;
  readonly programShare: number | null;
  readonly volumeRatio: number | null;
  readonly prevVolumeRatio: number | null;
  readonly indexChange: number | null;
  readonly totalRatio: number | null;
  readonly nearRatio: number | null;
}

function quantity(levels: readonly (readonly [number, number])[], count: number): number {
  return levels.slice(0, count).reduce((sum, [, qty]) => sum + qty, 0);
}

const PRECISION = 1e9;

function steady(value: number): number {
  return Math.round(value * PRECISION) / PRECISION;
}

function ratio(top: number | null, bottom: number | null): number | null {
  return top !== null && bottom !== null && bottom > 0 ? steady(top / bottom) : null;
}

export function readEntry(ctx: EntryContext): EntryReadings {
  const p = ctx.price;
  const intraday = ctx.intraday.state === "measured" ? ctx.intraday : null;
  const high = intraday?.highToEntry ?? null;
  const low = intraday?.lowToEntry ?? null;
  const sameBasis = usable(ctx.daily.state);
  const dayOpen = sameBasis ? ctx.daily.dayOpen : null;
  const prevClose = sameBasis && ctx.daily.prevClose !== null && ctx.daily.prevClose > 0 ? ctx.daily.prevClose : null;
  const programShare =
    ctx.flow.state === "measured"
      ? ratio(ctx.flow.programNetWonToEntry, intraday?.valueWonToEntry ?? null)
      : ctx.flow.state === "approximate"
        ? ratio(ctx.flow.programNetWonDay, ctx.flow.valueWonDay)
        : null;
  return {
    dayOpen,
    prevClose,
    lowSeen: low ?? Math.min(p, dayOpen ?? p),
    position: high !== null && low !== null ? (high > low ? ((p - low) / (high - low)) * 100 : 50) : null,
    change: prevClose === null ? null : steady(((p - prevClose) / prevClose) * 100),
    programShare: programShare === null ? null : steady(programShare * 100),
    volumeRatio: ctx.volume.intradayState === "measured" ? ratio(ctx.volume.volumeToEntry, ctx.volume.prevVolumeToSameTime) : null,
    prevVolumeRatio: ctx.volume.state === "measured" ? ratio(ctx.volume.prevVolume, ctx.volume.avgVolume20d) : null,
    indexChange: ctx.market.intradayState === "measured" ? ctx.market.indexChangePctAtEntry : null,
    totalRatio: ctx.book.state === "measured" ? ratio(ctx.book.askTotal, ctx.book.bidTotal) : null,
    nearRatio: ctx.book.state === "measured" ? ratio(quantity(ctx.book.asks, NEAR_LEVELS), quantity(ctx.book.bids, NEAR_LEVELS)) : null,
  };
}

function balanceBin(value: number | null, bins: readonly [string, string, string]): string | null {
  if (value === null) return null;
  if (value >= SELL_HEAVY) return bins[0];
  return value <= BUY_HEAVY ? bins[2] : bins[1];
}

const BOOK_LEVELS = 10;

function tenLevelMedian(levels: readonly (readonly [number, number])[]): number {
  const quantities = levels.slice(0, BOOK_LEVELS).map(([, qty]) => qty);
  return medianOf([...quantities, ...Array<number>(BOOK_LEVELS - quantities.length).fill(0)]) ?? 0;
}

export function wallLevels(levels: readonly (readonly [number, number])[]): ReadonlySet<number> {
  const floor = tenLevelMedian(levels) * WALL_MULTIPLE;
  return new Set(levels.slice(0, NEAR_LEVELS).flatMap(([, qty], at) => (qty > floor ? [at] : [])));
}

function hasWall(levels: readonly (readonly [number, number])[]): boolean {
  return wallLevels(levels).size > 0;
}

function wallBin(ctx: EntryContext): string | null {
  if (ctx.book.state !== "measured" || (ctx.book.asks.length === 0 && ctx.book.bids.length === 0)) return null;
  const bestAsk = ctx.book.asks[0]?.[0] ?? Number.POSITIVE_INFINITY;
  if (hasWall(ctx.book.asks) && ctx.price >= bestAsk) return "매도벽 돌파";
  return hasWall(ctx.book.bids) ? "매수벽 받치기" : "벽 없음";
}

function rankBin(ctx: EntryContext): string | null {
  const rank = ctx.volume.rankState === "measured" ? ctx.volume.valueRankToEntry : null;
  if (rank === null) return null;
  if (rank <= 20) return "상위 20위 안";
  if (rank <= 100) return "21~100위";
  return rank <= 300 ? "101~300위" : "300위 밖";
}

function positionBin(position: number | null): string | null {
  if (position === null) return null;
  return ["저점권 0–20", "20–40", "중단 40–60", "60–80", "고점권 80–100"][Math.min(4, Math.max(0, Math.floor(position / 20)))] ?? null;
}

function vwapBin(ctx: EntryContext, open: number | null): string | null {
  const vwap = ctx.intraday.state === "measured" ? ctx.intraday.vwapToEntry : null;
  if (open === null || vwap === null) return null;
  return `시가${ctx.price >= open ? "↑" : "↓"} · VWAP${ctx.price >= vwap ? "↑" : "↓"}`;
}

function changeBin(change: number | null): string | null {
  if (change === null) return null;
  if (change < 0) return "하락 중";
  if (change < 3) return "0~3%";
  if (change < 7) return "3~7%";
  if (change < 15) return "7~15%";
  return "15% 이상";
}

function programBin(share: number | null): string | null {
  if (share === null) return null;
  if (share >= STRONG_INFLOW) return "강한 유입";
  if (share >= INFLOW) return "유입";
  return share >= -INFLOW ? "중립" : "유출";
}

function accelerationBin(ctx: EntryContext): string | null {
  const { programNetWonLast10m: last, programNetWonPrev30m: previous } = ctx.flow;
  if (ctx.flow.state !== "measured" || last === null || previous === null) return null;
  const recent = last / LAST_WINDOW_MINUTES;
  const before = previous / PREVIOUS_WINDOW_MINUTES;
  if (recent > 0) return recent > Math.max(before, 0) * ACCELERATION ? "유입 가속" : "유입 유지";
  return before > 0 ? "매도 전환" : "유출 지속";
}

function volumeBin(volumeRatio: number | null): string | null {
  if (volumeRatio === null) return null;
  if (volumeRatio >= 5) return "5배 이상";
  if (volumeRatio >= 2) return "2~5배";
  return volumeRatio >= 1 ? "1~2배" : "전일보다 적음";
}

function prevVolumeBin(prevVolumeRatio: number | null): string | null {
  if (prevVolumeRatio === null) return null;
  if (prevVolumeRatio >= 3) return "폭증 3배 이상";
  if (prevVolumeRatio >= 1.5) return "증가 1.5~3배";
  return prevVolumeRatio >= 0.5 ? "평소 수준" : "급감 0.5배 미만";
}

function indexChangeBin(indexChange: number | null): string | null {
  if (indexChange === null) return null;
  if (indexChange >= 1) return "강세 +1% 이상";
  if (indexChange >= 0) return "강보합 0~+1%";
  return indexChange > -1 ? "약보합 −1~0%" : "급락 −1% 이하";
}

export function classifyEntry(ctx: EntryContext): PatternBins {
  const bins = new Map<PatternConditionId, string>();
  const put = (id: PatternConditionId, bin: string | null) => {
    if (bin !== null) bins.set(id, bin);
  };
  const p = ctx.price;
  const read = readEntry(ctx);
  if (usable(ctx.daily.state)) {
    put("align", align(p, ctx.daily.ma5, ctx.daily.ma20, ctx.daily.ma60, ctx.daily.ma120));
    put("maPos", maPosition(ctx, read.lowSeen));
    put("vp", valueArea(ctx, read.lowSeen));
    put("high", highDistance(p, ctx.daily.high52w, ctx.daily.low52w));
    put("pat", candlePattern(ctx));
  }
  put("pos", positionBin(read.position));
  put("vwap", vwapBin(ctx, read.dayOpen));
  put("chg", changeBin(read.change));
  put("prog", programBin(read.programShare));
  put("accel", accelerationBin(ctx));
  put("tot", balanceBin(read.totalRatio, ["매도잔량 우위", "균형", "매수잔량 우위"]));
  put("near", balanceBin(read.nearRatio, ["매도 우위", "균형", "매수 우위"]));
  put("wall", wallBin(ctx));
  if (ctx.size.state !== "symbol_not_collected") {
    put("cap", capBin(ctx.size.marketCapWon));
    put("tv", valueBin(ctx.size.avgValueWon20d));
    if (ctx.size.market !== null) put("board", ctx.size.market === "kospi" ? "코스피" : "코스닥");
  }
  put("rvol", volumeBin(read.volumeRatio));
  put("pvol", prevVolumeBin(read.prevVolumeRatio));
  put("trank", rankBin(ctx));
  put("idx", indexChangeBin(read.indexChange));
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

export interface PatternCrossCell {
  readonly row: string;
  readonly col: string;
  readonly agg: WhereAgg;
}

export interface PatternCross {
  readonly rows: PatternCondition;
  readonly cols: PatternCondition;
  readonly cells: readonly (readonly PatternCrossCell[])[];
  readonly measured: number;
}

export function crossTable(rows: PatternCondition, cols: PatternCondition, trades: readonly JournalTrade[], index: PatternIndex, afterCost: boolean): PatternCross {
  const groups = new Map<string, JournalTrade[]>();
  let measured = 0;
  for (const trade of trades) {
    const bins = index.get(trade.id);
    const row = bins?.get(rows.id);
    const col = bins?.get(cols.id);
    if (row === undefined || col === undefined) continue;
    measured += 1;
    const key = `${row}\n${col}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [trade]);
    else group.push(trade);
  }
  return {
    rows,
    cols,
    measured,
    cells: rows.bins.map((row) => cols.bins.map((col) => ({ row, col, agg: aggregateWhere(groups.get(`${row}\n${col}`) ?? [], afterCost) }))),
  };
}

export function buildCrossConclusion(cross: PatternCross): readonly WhereConclusionSegment[] {
  const filled = cross.cells.flat().filter((cell) => cell.agg.n > 0);
  if (filled.length === 0) return [{ text: "두 조건이 함께 측정된 매매가 없습니다." }];
  const often = filled.reduce((a, b) => (b.agg.n > a.agg.n ? b : a));
  const segments: WhereConclusionSegment[] = [
    { text: "실제로 가장 자주 한 조합은 " },
    { text: `${often.row} × ${often.col}`, emphasis: "strong" },
    { text: `(${often.agg.n}건 · 승률 ${formatWinRate(often.agg.wr)}).` },
  ];
  const sampled = filled.filter((cell) => cell.agg.n >= PATTERN_MIN_TRADES);
  if (sampled.length === 0) return [...segments, { text: ` 표본 ${PATTERN_MIN_TRADES}건 이상인 조합이 아직 없습니다.` }];
  const best = sampled.reduce((a, b) => (b.agg.net > a.agg.net ? b : a));
  const worst = sampled.reduce((a, b) => (b.agg.net < a.agg.net ? b : a));
  if (best.agg.net > 0) segments.push({ text: " 가장 많이 번 조합은 " }, { text: `${best.row} × ${best.col} ${formatWhereWon(best.agg.net)}`, emphasis: "up" }, { text: "." });
  if (worst.agg.net < 0) segments.push({ text: " 가장 많이 잃은 조합은 " }, { text: `${worst.row} × ${worst.col} ${formatWhereWon(worst.agg.net)}`, emphasis: "dn" }, { text: "." });
  return segments;
}

export type CoverageNote = "young" | "held" | "broker" | "daily" | "retention" | "before" | "gap" | "notCollected" | "pending";

export const NOTE_LABELS: Readonly<Record<CoverageNote, string>> = {
  broker: "증권사 분봉으로 채움",
  daily: "일 단위로 대신",
  young: "상장 초기·자료 부족",
  held: "수정주가 불일치로 보류",
  retention: "분봉 보관 기간 밖",
  before: "자료 받기 전",
  gap: "자료 끊김",
  notCollected: "자료 받는 대상 아님",
  pending: "계산 대기",
};

export type PatternStatus = "loading" | "error" | "ready" | "demo";

export interface JournalPatternData {
  readonly readings: ReadonlyMap<string, PatternReading>;
  readonly index: PatternIndex;
  readonly status: PatternStatus;
  readonly retry: () => void;
}

export interface AxisCoverage {
  readonly total: number;
  readonly measured: number;
  readonly unmatched: number;
  readonly notes: Readonly<Partial<Record<CoverageNote, number>>>;
}

function axisStatus(axis: PatternAxisId, ctx: EntryContext): { readonly states: readonly EntryContextState[]; readonly source: EntrySource | null } {
  switch (axis) {
    case "daily":
      return { states: [ctx.daily.state], source: null };
    case "intra":
      return { states: [ctx.intraday.state], source: ctx.intraday.source };
    case "flow":
      return { states: [ctx.flow.state], source: ctx.flow.source };
    case "book":
      return { states: [ctx.book.state], source: null };
    case "size":
      return { states: [ctx.size.state], source: null };
    case "volume":
      return { states: [ctx.volume.intradayState, ctx.volume.rankState], source: ctx.volume.source };
    case "market":
      return { states: [ctx.market.intradayState], source: ctx.market.source };
  }
}

const STATE_NOTES: Partial<Record<EntryContextState, CoverageNote>> = {
  insufficient_history: "young",
  price_basis_mismatch: "held",
  out_of_retention: "retention",
  before_collection: "before",
  collection_gap: "gap",
  symbol_not_collected: "notCollected",
  pending: "pending",
};

const SOURCE_NOTES: Partial<Record<EntrySource, CoverageNote>> = {
  broker_minute: "broker",
  daily: "daily",
};

export function entryAxisNote(axis: PatternAxisId, ctx: EntryContext): CoverageNote | null {
  const status = axisStatus(axis, ctx);
  return status.states.map((state) => STATE_NOTES[state]).find((found) => found !== undefined) ?? (status.source !== null ? (SOURCE_NOTES[status.source] ?? null) : null);
}

export function axisCoverage(axis: PatternAxisId, trades: readonly JournalTrade[], readings: ReadonlyMap<string, PatternReading>): AxisCoverage {
  const conditions = PATTERN_CONDITIONS.filter((condition) => condition.axis === axis);
  let measured = 0;
  let unmatched = 0;
  const notes: Partial<Record<CoverageNote, number>> = {};
  for (const trade of trades) {
    const reading = readings.get(trade.id);
    if (reading === undefined) {
      unmatched += 1;
      continue;
    }
    if (conditions.some((condition) => reading.bins.has(condition.id))) measured += 1;
    const note = entryAxisNote(axis, reading.context);
    if (note !== null) notes[note] = (notes[note] ?? 0) + 1;
  }
  return { total: trades.length, measured, unmatched, notes };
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
  intra: {
    name: "당일 고저 대비 진입 위치",
    unit: "%",
    ticks: [0, 20, 40, 60, 80, 100],
    log: false,
    valueOf: (ctx) => readEntry(ctx).position,
  },
  flow: {
    name: "프로그램 순매수 ÷ 거래대금",
    unit: "%",
    ticks: [-10, -5, 0, 5, 10, 15],
    log: false,
    valueOf: (ctx) => readEntry(ctx).programShare,
  },
  book: {
    name: "총매도잔량 ÷ 총매수잔량",
    unit: "배",
    ticks: [0.25, 0.5, 1, 2, 4],
    log: true,
    valueOf: (ctx) => readEntry(ctx).totalRatio,
  },
  size: {
    name: "시가총액",
    unit: "조",
    ticks: [0.1, 1, 10, 100],
    log: true,
    valueOf: (ctx) => (ctx.size.marketCapWon !== null && ctx.size.marketCapWon > 0 ? ctx.size.marketCapWon / TRILLION : null),
  },
  volume: {
    name: "전일 동시간 대비 거래량",
    unit: "배",
    ticks: [0.25, 0.5, 1, 2, 5, 10, 20],
    log: true,
    valueOf: (ctx) => readEntry(ctx).volumeRatio,
  },
  market: {
    name: "진입 시점 지수 등락률",
    unit: "%",
    ticks: [-3, -2, -1, 0, 1, 2, 3],
    log: false,
    valueOf: (ctx) => readEntry(ctx).indexChange,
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
