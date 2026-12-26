import type { Bar } from "../../api/generated/Bar";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { FeedProgramRow } from "../../api/generated/FeedProgramRow";
import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { ForeignBrokerSeriesPage } from "../../api/generated/ForeignBrokerSeriesPage";
import type { ForeignBrokerSeriesPoint } from "../../api/generated/ForeignBrokerSeriesPoint";
import type { MicroSeriesState } from "../../api/generated/MicroSeriesState";
import type { Period } from "../../api/generated/Period";
import type { ProgramSeriesPage } from "../../api/generated/ProgramSeriesPage";
import type { ProgramSeriesPoint } from "../../api/generated/ProgramSeriesPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TapeVelocityPage } from "../../api/generated/TapeVelocityPage";
import type { TapeVelocityPoint } from "../../api/generated/TapeVelocityPoint";
import type { TickCvdPage } from "../../api/generated/TickCvdPage";
import type { TickCvdPoint } from "../../api/generated/TickCvdPoint";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import {
  fetchForeignBrokerSeries,
  fetchProgramSeries,
  fetchTapeVelocity,
  fetchTickCvd,
  type MicroRange,
} from "../../api/microSeries";
import { withReadRetry } from "../../api/retry";
import { useServerCalendarStore } from "../../api/serverMode";
import { type TradingHoursByDate, tradingHoursForTime } from "../../lib/marketSession";
import { DAY_SECONDS, KST_OFFSET_SECONDS, kstBucketStartSec, kstDay } from "../../lib/kst";
import { isIndexCode, minutePeriodMinutes } from "../../lib/symbol";
import { HISTORY_EDGE_TITLE } from "../../lib/historyEdge";
import { kstDateOf } from "../barJump";
import { microRangeDays } from "../../session/sharedLimits";
import { type DateRange, mergeRanges, missingFromRanges, missingUnchunked, rangesContain } from "../quotes/coverage";
import type { IndicatorConfig } from "../settings";
import { indicatorColorValue, type ThemeTokens } from "../theme";
import { isIntraday, isRegularTradeTime } from "../../lib/time";
import {
  bucketInclusiveEndDate,
  buildProgramFlowSeries,
  formatFlowValue,
  formatMillionWonValue,
  type ProgramFlowEntry,
  type ProgramFlowSeriesData,
} from "./flowSeries";
import {
  applyLiveBrokersToPoints,
  buildForeignBrokerFlowSeries,
  type ForeignBrokerFlowSeriesData,
} from "./foreignBrokerFlow";
import {
  colorLine,
  type ForeignBrokerFlowSpec,
  isForeignBrokerFlow,
  isProgramFlow,
  isTapeVelocity,
  isTickCvd,
  LINE_LABEL,
  lineColor,
  partColor,
  type PlotLineId,
  type ProgramFlowSpec,
  specLines,
  specName,
} from "./kinds";
import { type ForeignBrokerMaterial, type ProgramMaterial, type TapeMaterial, type TierMaterial, netOfDayTotals, usesFamily, usesProgramShare } from "./materials";
import type { IndicatorRow, LegendValue } from "./layer";
import {
  applyLiveTradeToTape,
  formatTapeMetric,
  formatTapeStrength,
  type LiveTapeBucket,
  tapeMetricLabel,
  tapeMetricValue,
} from "./tapeVelocity";

const PROGRAM_WON_SPEC: ProgramFlowSpec = { kind: "programFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "eok", showShare: false };
const PROGRAM_SHARES_SPEC: ProgramFlowSpec = { ...PROGRAM_WON_SPEC, unit: "shares" };
const FOREIGN_BROKER_SPEC: ForeignBrokerFlowSpec = { kind: "foreignBrokerFlow", view: "oscillator", source: "auto", displayMode: "histogram" };
const WON_PER_EOK = 1e8;
const WON_PER_MILLION = 1e6;

const TIER_VALUE: Record<TierMaterial, (point: TickCvdPoint) => number> = {
  whale_day: (point) => point.whaleNetMillionWon * WON_PER_MILLION,
  large_day: (point) => point.largeNetMillionWon * WON_PER_MILLION,
  mid_day: (point) => point.midNetMillionWon * WON_PER_MILLION,
  retail_day: (point) => point.retailNetMillionWon * WON_PER_MILLION,
};

const TAPE_VALUE: Record<TapeMaterial, (point: TapeVelocityPoint) => number | undefined> = {
  trade_speed: (point) => point.tps,
  trade_amount: (point) => point.turnoverMillionWon * WON_PER_MILLION,
  buy_ratio: (point) => point.buyRatioPct,
  trade_strength: (point) => point.strength,
};

const PROGRAM_VALUE: Record<ProgramMaterial, { readonly spec: ProgramFlowSpec; readonly dayOnly?: true; readonly read: (entry: ProgramFlowEntry) => number | null }> = {
  program_net: { spec: PROGRAM_WON_SPEC, read: (entry) => Math.round(entry.bar * WON_PER_EOK) },
  program_day: { spec: PROGRAM_WON_SPEC, dayOnly: true, read: (entry) => Math.round(entry.cum * WON_PER_EOK) },
  program_qty: { spec: PROGRAM_SHARES_SPEC, read: (entry) => entry.bar },
  program_qty_day: { spec: PROGRAM_SHARES_SPEC, dayOnly: true, read: (entry) => entry.cum },
  program_share: { spec: PROGRAM_WON_SPEC, read: (entry) => entry.sharePct },
};

export const MID_MIN_WON = 5_000_000;
export const LARGE_MIN_WON = 30_000_000;
export const WHALE_MIN_WON = 100_000_000;

export type TickTier = "retail" | "mid" | "large" | "whale";

export function classifyTickTier(valueWon: number): TickTier {
  if (valueWon >= WHALE_MIN_WON) return "whale";
  if (valueWon >= LARGE_MIN_WON) return "large";
  if (valueWon >= MID_MIN_WON) return "mid";
  return "retail";
}

const SESSION_CLOSE_SEC = 20 * 3600;
const CLOSE_GRACE_SEC = 10;

function kstDayStartSec(date: string): UnixSeconds {
  return Date.parse(`${date}T00:00:00+09:00`) / 1000;
}

function kstDayEndSec(date: string): UnixSeconds {
  return kstDayStartSec(date) + DAY_SECONDS - 1;
}

function dateInRange(day: string, range: DateRange): boolean {
  return day >= range.from && day <= range.to;
}

function expandNeed(prev: DateRange | null, next: DateRange): DateRange {
  if (!prev) return next;
  return {
    from: prev.from < next.from ? prev.from : next.from,
    to: prev.to > next.to ? prev.to : next.to,
  };
}

function tradedWonOfPoint(pt: ProgramSeriesPoint): number | null {
  if (pt.dayTradedMillionWon !== undefined && pt.dayTradedMillionWon !== null && Number.isFinite(pt.dayTradedMillionWon) && pt.dayTradedMillionWon > 0) {
    return pt.dayTradedMillionWon * 1_000_000;
  }
  if (pt.programSharePct !== null && Number.isFinite(pt.programSharePct) && pt.programSharePct > 0 && pt.programSharePct < 100) {
    const grossMillion = pt.buyAmountMillionWon + pt.sellAmountMillionWon;
    if (grossMillion > 0) return (grossMillion / (pt.programSharePct / 100)) * 1_000_000;
  }
  return null;
}

export function bucketStartSec(unixSec: UnixSeconds, period: Period): UnixSeconds | null {
  const minutes = minutePeriodMinutes(period);
  if (minutes === null) return null;
  const kstTod = (((unixSec + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  const effectiveSec = kstTod >= SESSION_CLOSE_SEC && kstTod < SESSION_CLOSE_SEC + CLOSE_GRACE_SEC
    ? unixSec - (kstTod - SESSION_CLOSE_SEC) - 1
    : unixSec;
  return kstBucketStartSec(effectiveSec, minutes);
}

function addTierDelta(point: TickCvdPoint, tier: TickTier, deltaMillionWon: number): TickCvdPoint {
  switch (tier) {
    case "whale":
      return { ...point, whaleNetMillionWon: point.whaleNetMillionWon + deltaMillionWon };
    case "large":
      return { ...point, largeNetMillionWon: point.largeNetMillionWon + deltaMillionWon };
    case "mid":
      return { ...point, midNetMillionWon: point.midNetMillionWon + deltaMillionWon };
    case "retail":
      return { ...point, retailNetMillionWon: point.retailNetMillionWon + deltaMillionWon };
  }
}

const MAX_PENDING_LIVE = 4_000;

export function applyLiveTradeToPoints(
  points: Map<UnixSeconds, TickCvdPoint>,
  tick: FeedTrade,
  period: Period,
  maxTByDay?: Map<number, UnixSeconds>,
): TickCvdPoint | null {
  const bucketT = bucketStartSec(tick.t, period);
  if (bucketT === null || tick.qty === 0 || tick.price <= 0) return null;
  const valueWon = Math.abs(tick.price * tick.qty);
  const deltaMillionWon = (tick.price * tick.qty) / 1_000_000;
  const tier = classifyTickTier(valueWon);
  const dayIdx = kstDay(bucketT);
  const dayStart = dayIdx * DAY_SECONDS - KST_OFFSET_SECONDS;
  const dayEnd = dayStart + DAY_SECONDS;
  const maxT = maxTByDay?.get(dayIdx);
  const existing = points.get(bucketT);
  if (existing !== undefined) {
    const updated = addTierDelta(existing, tier, deltaMillionWon);
    points.set(bucketT, updated);
    if (maxTByDay !== undefined && maxT !== undefined && bucketT >= maxT) {
      if (bucketT > maxT) maxTByDay.set(dayIdx, bucketT);
      return updated;
    }
    for (const [t, pt] of points) {
      if (t > bucketT && t < dayEnd) points.set(t, addTierDelta(pt, tier, deltaMillionWon));
    }
    if (maxTByDay !== undefined && maxT === undefined) maxTByDay.set(dayIdx, bucketT);
    return updated;
  }
  if (maxTByDay !== undefined && (maxT === undefined || bucketT > maxT)) {
    const prevSameDay = maxT !== undefined ? (points.get(maxT) ?? null) : null;
    const base: TickCvdPoint = prevSameDay
      ? {
          t: bucketT,
          whaleNetMillionWon: prevSameDay.whaleNetMillionWon,
          largeNetMillionWon: prevSameDay.largeNetMillionWon,
          midNetMillionWon: prevSameDay.midNetMillionWon,
          retailNetMillionWon: prevSameDay.retailNetMillionWon,
        }
      : {
          t: bucketT,
          whaleNetMillionWon: 0,
          largeNetMillionWon: 0,
          midNetMillionWon: 0,
          retailNetMillionWon: 0,
        };
    const created = addTierDelta(base, tier, deltaMillionWon);
    points.set(bucketT, created);
    maxTByDay.set(dayIdx, bucketT);
    return created;
  }
  let prevSameDay: TickCvdPoint | null = null;
  for (const [t, pt] of points) {
    if (t >= dayStart && t < bucketT && (prevSameDay === null || t > prevSameDay.t)) {
      prevSameDay = pt;
    }
  }
  const base: TickCvdPoint = prevSameDay
    ? {
        t: bucketT,
        whaleNetMillionWon: prevSameDay.whaleNetMillionWon,
        largeNetMillionWon: prevSameDay.largeNetMillionWon,
        midNetMillionWon: prevSameDay.midNetMillionWon,
        retailNetMillionWon: prevSameDay.retailNetMillionWon,
      }
    : {
        t: bucketT,
        whaleNetMillionWon: 0,
        largeNetMillionWon: 0,
        midNetMillionWon: 0,
        retailNetMillionWon: 0,
      };
  const created = addTierDelta(base, tier, deltaMillionWon);
  points.set(bucketT, created);
  for (const [t, pt] of points) {
    if (t > bucketT && t < dayEnd) points.set(t, addTierDelta(pt, tier, deltaMillionWon));
  }
  if (maxTByDay !== undefined && (maxT === undefined || bucketT > maxT)) maxTByDay.set(dayIdx, bucketT);
  return created;
}

export function applyLiveProgramToPoints(
  points: Map<UnixSeconds, ProgramSeriesPoint>,
  row: FeedProgramRow,
  period: Period,
  dayTradedWon?: number,
): ProgramSeriesPoint | null {
  const bucketT = bucketStartSec(row.t, period);
  if (bucketT === null) return null;
  const existing = points.get(bucketT);
  let programSharePct: number | null = existing?.programSharePct ?? null;
  if (dayTradedWon !== undefined && dayTradedWon > 0) {
    const raw = ((row.buyAmount + row.sellAmount) / (dayTradedWon / 1_000_000)) * 100;
    programSharePct = Math.min(100, Math.max(0, raw));
  }
  const next: ProgramSeriesPoint = {
    t: bucketT,
    netBuyAmountMillionWon: row.netAmount,
    netBuyQty: row.netQty,
    buyAmountMillionWon: row.buyAmount,
    sellAmountMillionWon: row.sellAmount,
    programSharePct,
  };
  points.set(bucketT, next);
  return next;
}

const dec1Fmt = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatMillionWon(value: number): string {
  return formatMillionWonValue(value);
}

export function formatSharePct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "—";
  return `${dec1Fmt.format(pct)}%`;
}

export type MicroFeedState = "loading" | MicroSeriesState | "unsupported" | "failed";

const MICRO_STATE_TEXT: Readonly<Partial<Record<MicroFeedState, string>>> = {
  disabled: "자료 폴더 미설정",
  not_collected: HISTORY_EDGE_TITLE.noSymbolData,
  unsupported: "주식·ETF 분봉 전용",
  failed: "수급 자료 조회 실패",
};

const PROGRAM_STATE_TEXT: Readonly<Partial<Record<MicroFeedState, string>>> = {
  disabled: "자료 폴더 미설정",
  not_collected: HISTORY_EDGE_TITLE.noSymbolData,
  unsupported: "주식·ETF 전용",
  failed: "수급 자료 조회 실패",
};

export function microStateMessage(state: MicroFeedState): string | null {
  return MICRO_STATE_TEXT[state] ?? null;
}

export function programStateMessage(state: MicroFeedState): string | null {
  return PROGRAM_STATE_TEXT[state] ?? null;
}

export function tickCvdLineValue(lineId: PlotLineId, point: TickCvdPoint): number {
  switch (lineId) {
    case "cvdWhale":
      return point.whaleNetMillionWon;
    case "cvdLarge":
      return point.largeNetMillionWon;
    case "cvdMid":
      return point.midNetMillionWon;
    case "cvdRetail":
      return point.retailNetMillionWon;
    default:
      return 0;
  }
}

export interface MicroTarget {
  readonly symbol: SymbolCode;
  readonly period: Period;
}

export interface MicroFamilyDeps {
  readonly fetchTickCvd?: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<TickCvdPage>;
  readonly fetchProgramSeries?: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<ProgramSeriesPage>;
  readonly fetchTapeVelocity?: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<TapeVelocityPage>;
  readonly fetchForeignBrokerSeries?: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<ForeignBrokerSeriesPage>;
  readonly tradingHours?: () => TradingHoursByDate;
}

export interface MicroFamilyHost {
  bars(): readonly Bar[];
  tokens(): ThemeTokens;
  configs(): readonly IndicatorConfig[];
  regularHoursOnly?(): boolean;
  onTickCvdChanged(from: UnixSeconds | null): void;
  onProgramChanged(from: UnixSeconds | null): void;
  onTapeVelocityChanged(from: UnixSeconds | null): void;
  onForeignBrokerChanged(): void;
}

interface SeriesStore<P extends { t: UnixSeconds }, L> {
  key: string | null;
  gen: number;
  state: MicroFeedState;
  points: Map<UnixSeconds, P>;
  maxTByDay: Map<number, UnixSeconds>;
  have: DateRange[];
  need: DateRange | null;
  liveLatestT: UnixSeconds | null;
  liveLatestRegularT: UnixSeconds | null;
  pendingLive: L[];
  fetching: boolean;
  fetchFailed: boolean;
  abort: AbortController | null;
}

function emptyStore<P extends { t: UnixSeconds }, L>(): SeriesStore<P, L> {
  return {
    key: null,
    gen: 0,
    state: "loading",
    points: new Map(),
    maxTByDay: new Map(),
    have: [],
    need: null,
    liveLatestT: null,
    liveLatestRegularT: null,
    pendingLive: [],
    fetching: false,
    fetchFailed: false,
    abort: null,
  };
}

function resetStore<P extends { t: UnixSeconds }, L>(store: SeriesStore<P, L>, key: string | null, state: MicroFeedState): void {
  store.gen++;
  store.abort?.abort();
  store.abort = null;
  store.fetching = false;
  store.fetchFailed = false;
  store.key = key;
  store.state = state;
  store.points.clear();
  store.maxTByDay.clear();
  store.have = [];
  store.need = null;
  store.liveLatestT = null;
  store.liveLatestRegularT = null;
  store.pendingLive = [];
}

function recordLiveLatest<P extends { t: UnixSeconds }, L>(
  store: SeriesStore<P, L>,
  t: UnixSeconds,
  isRegular: boolean,
): void {
  if (store.liveLatestT === null || t > store.liveLatestT) store.liveLatestT = t;
  if (isRegular && (store.liveLatestRegularT === null || t > store.liveLatestRegularT)) {
    store.liveLatestRegularT = t;
  }
}

function rebuildMaxTByDay<P extends { t: UnixSeconds }, L>(store: SeriesStore<P, L>): void {
  store.maxTByDay.clear();
  for (const t of store.points.keys()) {
    const dayIdx = kstDay(t);
    const prev = store.maxTByDay.get(dayIdx);
    if (prev === undefined || t > prev) store.maxTByDay.set(dayIdx, t);
  }
}

function targetKey(target: MicroTarget): string {
  return `${target.symbol}:${target.period}`;
}

interface ProgramSeriesCacheEntry {
  readonly rev: number;
  readonly bars: readonly Bar[];
  readonly barsLen: number;
  readonly lastBar: Bar | undefined;
  readonly period: Period;
  readonly regularHoursOnly: boolean;
  readonly spec: ProgramFlowSpec;
  readonly data: ProgramFlowSeriesData;
}

interface ForeignBrokerSeriesCacheEntry {
  readonly rev: number;
  readonly bars: readonly Bar[];
  readonly barsLen: number;
  readonly lastBar: Bar | undefined;
  readonly period: Period;
  readonly regularHoursOnly: boolean;
  readonly spec: ForeignBrokerFlowSpec;
  readonly data: ForeignBrokerFlowSeriesData;
}

type UnseededDayTraded = {
  readonly kind: "unseeded";
  readonly preFetch: Map<UnixSeconds, number>;
  inFlight: Map<UnixSeconds, number> | null;
};

type DayTradedTracker =
  | UnseededDayTraded
  | {
      readonly kind: "seeded";
      readonly httpT: UnixSeconds;
      readonly httpWon: number;
      liveAfterHttpWon: number;
    };

function mergeInFlightIntoPreFetch(entry: UnseededDayTraded): void {
  if (entry.inFlight === null) return;
  for (const [bucketT, won] of entry.inFlight) {
    entry.preFetch.set(bucketT, (entry.preFetch.get(bucketT) ?? 0) + won);
  }
  entry.inFlight = null;
}

export class MicroIndicatorController {
  private readonly fetchCvd: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<TickCvdPage>;
  private readonly fetchProgram: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<ProgramSeriesPage>;
  private readonly fetchTape: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<TapeVelocityPage>;
  private readonly fetchForeignBroker: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<ForeignBrokerSeriesPage>;
  private readonly getTradingHours: () => TradingHoursByDate;
  private readonly cvd = emptyStore<TickCvdPoint, FeedTrade>();
  private readonly program = emptyStore<ProgramSeriesPoint, FeedProgramRow>();
  private readonly tape = emptyStore<TapeVelocityPoint, FeedTrade>();
  private readonly tapeBuckets = new Map<UnixSeconds, LiveTapeBucket>();
  private readonly foreignBroker = emptyStore<ForeignBrokerSeriesPoint, FeedBrokers>();
  private readonly programSeriesCache = new Map<string, ProgramSeriesCacheEntry>();
  private readonly foreignBrokerSeriesCache = new Map<string, ForeignBrokerSeriesCacheEntry>();
  private programRev = 0;
  private foreignBrokerRev = 0;
  private readonly dayTraded = new Map<string, DayTradedTracker>();
  private programFetchChunk: DateRange | null = null;
  private target: MicroTarget | null = null;
  private cvdActive = false;
  private programActive = false;
  private programShareActive = false;
  private tapeActive = false;
  private foreignBrokerActive = false;
  private liveEnabled = true;
  private disposed = false;

  constructor(private readonly host: MicroFamilyHost, deps: MicroFamilyDeps = {}) {
    this.fetchCvd = deps.fetchTickCvd ?? fetchTickCvd;
    this.fetchProgram = deps.fetchProgramSeries ?? fetchProgramSeries;
    this.fetchTape = deps.fetchTapeVelocity ?? fetchTapeVelocity;
    this.fetchForeignBroker = deps.fetchForeignBrokerSeries ?? fetchForeignBrokerSeries;
    this.getTradingHours = deps.tradingHours ?? (() => useServerCalendarStore.getState().tradingHours);
  }

  private resetTape(key: string | null, state: MicroFeedState): void {
    resetStore(this.tape, key, state);
    this.tapeBuckets.clear();
  }

  setTarget(target: MicroTarget | null, sync = true): void {
    const prevKey = this.target ? targetKey(this.target) : null;
    const nextKey = target ? targetKey(target) : null;
    this.target = target;
    if (prevKey !== nextKey) {
      this.clearDayTraded();
    }
    if (sync) this.syncFeeds();
  }

  setLiveEnabled(enabled: boolean): void {
    if (this.liveEnabled === enabled) return;
    this.liveEnabled = enabled;
    if (!enabled) {
      this.cvd.liveLatestT = null;
      this.cvd.liveLatestRegularT = null;
      this.cvd.pendingLive = [];
      this.program.liveLatestT = null;
      this.program.liveLatestRegularT = null;
      this.program.pendingLive = [];
      this.programRev++;
      this.tape.liveLatestT = null;
      this.tape.liveLatestRegularT = null;
      this.tape.pendingLive = [];
      this.tapeBuckets.clear();
      this.foreignBroker.liveLatestT = null;
      this.foreignBroker.liveLatestRegularT = null;
      this.foreignBroker.pendingLive = [];
      this.foreignBrokerRev++;
      this.clearLiveDayTraded();
    }
  }

  invalidateCoverage(): void {
    this.clearDayTraded();
    if (this.cvdActive && this.cvd.key !== null) resetStore(this.cvd, this.cvd.key, "loading");
    if (this.programActive && this.program.key !== null) {
      resetStore(this.program, this.program.key, "loading");
      this.programRev++;
    }
    if (this.tapeActive && this.tape.key !== null) this.resetTape(this.tape.key, "loading");
    if (this.foreignBrokerActive && this.foreignBroker.key !== null) {
      resetStore(this.foreignBroker, this.foreignBroker.key, "loading");
      this.foreignBrokerRev++;
    }
  }

  syncFeeds(): void {
    const target = this.target;
    const configs = this.host.configs();
    const programEligible = target !== null && !isIndexCode(target.symbol);
    const intradayEligible = programEligible && isIntraday(target.period);
    const hasCvd = configs.some((c) => (isTickCvd(c.spec) || usesFamily(c.spec, "tier")) && c.visible);
    const hasProgram = configs.some((c) => (isProgramFlow(c.spec) || usesFamily(c.spec, "program")) && c.visible);
    const hasProgramShare = configs.some((c) => c.visible && (isProgramFlow(c.spec) ? c.spec.showShare : usesProgramShare(c.spec)));
    const hasTape = configs.some((c) => (isTapeVelocity(c.spec) || usesFamily(c.spec, "tape")) && c.visible);
    const hasForeignBroker = configs.some((c) => (isForeignBrokerFlow(c.spec) || usesFamily(c.spec, "foreignBroker")) && c.visible);
    const prevShareActive = this.programShareActive;

    this.cvdActive = intradayEligible && hasCvd;
    if (!hasCvd) {
      if (this.cvd.key !== null || this.cvd.points.size > 0) resetStore(this.cvd, null, "loading");
    } else if (!intradayEligible) {
      if (this.cvd.state !== "unsupported" || this.cvd.key !== null) {
        resetStore(this.cvd, null, "unsupported");
        this.host.onTickCvdChanged(null);
      }
    } else {
      const key = targetKey(target);
      if (this.cvd.key !== key) {
        resetStore(this.cvd, key, "loading");
        this.host.onTickCvdChanged(null);
      }
    }

    this.programActive = programEligible && hasProgram;
    this.programShareActive = intradayEligible && hasProgramShare;
    if (!hasProgram) {
      if (this.program.key !== null || this.program.points.size > 0) {
        resetStore(this.program, null, "loading");
        this.programRev++;
      }
      this.clearProgramHttpTraded();
    } else if (!programEligible) {
      if (this.program.state !== "unsupported" || this.program.key !== null) {
        resetStore(this.program, null, "unsupported");
        this.programRev++;
        this.clearProgramHttpTraded();
        this.host.onProgramChanged(null);
      }
    } else {
      const key = targetKey(target);
      if (this.program.key !== key) {
        resetStore(this.program, key, "loading");
        this.programRev++;
        this.clearProgramHttpTraded();
        this.host.onProgramChanged(null);
      } else if (!prevShareActive && this.programShareActive && !this.cvdActive && !this.tapeActive && this.program.have.length > 0) {
        resetStore(this.program, key, "loading");
        this.programRev++;
        this.clearDayTraded();
      }
    }

    this.tapeActive = intradayEligible && hasTape;
    if (!hasTape) {
      if (this.tape.key !== null || this.tape.points.size > 0) this.resetTape(null, "loading");
    } else if (!intradayEligible) {
      if (this.tape.state !== "unsupported" || this.tape.key !== null) {
        this.resetTape(null, "unsupported");
        this.host.onTapeVelocityChanged(null);
      }
    } else {
      const key = targetKey(target);
      if (this.tape.key !== key) {
        this.resetTape(key, "loading");
        this.host.onTapeVelocityChanged(null);
      }
    }

    this.foreignBrokerActive = intradayEligible && hasForeignBroker;
    if (!hasForeignBroker) {
      if (this.foreignBroker.key !== null || this.foreignBroker.points.size > 0) {
        resetStore(this.foreignBroker, null, "loading");
        this.foreignBrokerRev++;
      }
    } else if (!intradayEligible) {
      if (this.foreignBroker.state !== "unsupported" || this.foreignBroker.key !== null) {
        resetStore(this.foreignBroker, null, "unsupported");
        this.foreignBrokerRev++;
        this.host.onForeignBrokerChanged();
      }
    } else {
      const key = targetKey(target);
      if (this.foreignBroker.key !== key) {
        resetStore(this.foreignBroker, key, "loading");
        this.foreignBrokerRev++;
        this.host.onForeignBrokerChanged();
      }
    }

    this.cover(this.host.bars());
  }

  cover(bars: readonly Bar[]): void {
    if (this.disposed || !this.target) return;
    const first = bars[0];
    const last = bars[bars.length - 1];
    if (!first || !last) return;
    const fromDate = kstDateOf(first.t);
    const toDate = kstDateOf(last.t);
    const intradayNeed: DateRange = fromDate <= toDate ? { from: fromDate, to: toDate } : { from: toDate, to: fromDate };
    if (this.cvdActive) this.coverCvd(this.target, intradayNeed);
    if (this.programActive) {
      const programTo = isIntraday(this.target.period) ? toDate : bucketInclusiveEndDate(last.t, this.target.period);
      const programNeed: DateRange = fromDate <= programTo ? { from: fromDate, to: programTo } : { from: programTo, to: fromDate };
      this.coverProgram(this.target, programNeed);
    }
    if (this.tapeActive) this.coverTape(this.target, intradayNeed);
    if (this.foreignBrokerActive) this.coverForeignBroker(this.target, intradayNeed);
  }

  applyLiveTrade(symbol: SymbolCode, tick: FeedTrade): boolean {
    return this.applyLiveTrades(symbol, [tick]);
  }

  applyLiveTrades(symbol: SymbolCode, ticks: readonly FeedTrade[]): boolean {
    if (this.disposed || !this.liveEnabled || !this.target || this.target.symbol !== symbol || ticks.length === 0) return false;
    if (!isIntraday(this.target.period) || isIndexCode(symbol)) return false;
    const period = this.target.period;
    const tradingHours = this.getTradingHours();
    let earliestCvdT: UnixSeconds | null = null;
    let latestCvdT: UnixSeconds | null = null;
    let earliestTapeT: UnixSeconds | null = null;
    let latestTapeT: UnixSeconds | null = null;
    for (let i = 0; i < ticks.length; i++) {
      const tick = ticks[i]!;
      const bucketT = bucketStartSec(tick.t, period);
      if (bucketT !== null && tick.qty !== 0 && tick.price > 0) {
        const day = kstDateOf(bucketT);
        this.recordLiveTradeTurnover(day, bucketT, Math.abs(tick.price * tick.qty));
        if (this.cvdActive && !this.cvd.fetchFailed && !rangesContain(this.cvd.have, day)) {
          if (this.cvd.pendingLive.length < MAX_PENDING_LIVE) this.cvd.pendingLive.push(tick);
        }
        if (this.tapeActive && !this.tape.fetchFailed && !rangesContain(this.tape.have, day)) {
          if (this.tape.pendingLive.length < MAX_PENDING_LIVE) this.tape.pendingLive.push(tick);
        }
      }
      const tickIsRegular =
        this.cvdActive || this.tapeActive
          ? isRegularTradeTime(tick.t, tradingHoursForTime(tick.t, tradingHours))
          : false;
      if (this.cvdActive) {
        const updatedCvd = applyLiveTradeToPoints(this.cvd.points, tick, period, this.cvd.maxTByDay);
        if (updatedCvd) {
          if (this.cvd.state !== "ready") this.cvd.state = "ready";
          recordLiveLatest(this.cvd, updatedCvd.t, tickIsRegular);
          if (!this.regularFilterActive() || tickIsRegular) {
            if (earliestCvdT === null || updatedCvd.t < earliestCvdT) earliestCvdT = updatedCvd.t;
            if (latestCvdT === null || updatedCvd.t > latestCvdT) latestCvdT = updatedCvd.t;
          }
        }
      }
      if (this.tapeActive) {
        const updatedTape = applyLiveTradeToTape(this.tapeBuckets, this.tape.points, tick, period);
        if (updatedTape) {
          if (this.tape.state !== "ready") this.tape.state = "ready";
          recordLiveLatest(this.tape, updatedTape.t, tickIsRegular);
          if (!this.regularFilterActive() || tickIsRegular) {
            if (earliestTapeT === null || updatedTape.t < earliestTapeT) earliestTapeT = updatedTape.t;
            if (latestTapeT === null || updatedTape.t > latestTapeT) latestTapeT = updatedTape.t;
          }
        }
      }
    }
    if (earliestCvdT !== null) this.host.onTickCvdChanged(earliestCvdT === latestCvdT ? earliestCvdT : null);
    if (earliestTapeT !== null) this.host.onTapeVelocityChanged(earliestTapeT === latestTapeT ? earliestTapeT : null);
    return earliestCvdT !== null || earliestTapeT !== null;
  }

  applyLiveProgram(symbol: SymbolCode, row: FeedProgramRow): boolean {
    if (this.disposed || !this.liveEnabled || !this.target || !this.programActive || this.target.symbol !== symbol) return false;
    if (!isIntraday(this.target.period) || isIndexCode(symbol)) return false;
    const bucketT = bucketStartSec(row.t, this.target.period);
    if (bucketT === null) return false;
    const day = kstDateOf(bucketT);
    if (!this.program.fetchFailed && !rangesContain(this.program.have, day) && this.program.pendingLive.length < MAX_PENDING_LIVE) {
      this.program.pendingLive.push(row);
    }
    const dayTraded = this.dayTradedWonFor(day);
    const updated = applyLiveProgramToPoints(this.program.points, row, this.target.period, dayTraded);
    if (!updated) return false;
    const isRegular = isRegularTradeTime(row.t, tradingHoursForTime(row.t, this.getTradingHours()));
    if (this.program.state !== "ready") this.program.state = "ready";
    recordLiveLatest(this.program, updated.t, isRegular);
    this.programRev++;
    if (this.regularFilterActive() && !isRegular) return false;
    this.host.onProgramChanged(updated.t);
    return true;
  }

  applyLiveBrokers(symbol: SymbolCode, snapshot: FeedBrokers): boolean {
    if (this.disposed || !this.liveEnabled || !this.target || !this.foreignBrokerActive || this.target.symbol !== symbol) return false;
    if (!isIntraday(this.target.period) || isIndexCode(symbol)) return false;
    const bucketT = bucketStartSec(snapshot.t, this.target.period);
    if (bucketT === null) return false;
    const day = kstDateOf(bucketT);
    if (!this.foreignBroker.fetchFailed && !rangesContain(this.foreignBroker.have, day) && this.foreignBroker.pendingLive.length < MAX_PENDING_LIVE) {
      this.foreignBroker.pendingLive.push(snapshot);
    }
    const updated = applyLiveBrokersToPoints(this.foreignBroker.points, snapshot, this.target.period);
    if (!updated) return false;
    const isRegular = isRegularTradeTime(snapshot.t, tradingHoursForTime(snapshot.t, this.getTradingHours()));
    if (this.foreignBroker.state !== "ready") this.foreignBroker.state = "ready";
    recordLiveLatest(this.foreignBroker, updated.t, isRegular);
    this.foreignBrokerRev++;
    if (this.regularFilterActive() && !isRegular) return false;
    this.host.onForeignBrokerChanged();
    return true;
  }

  private regularFilterActive(): boolean {
    return Boolean(this.host.regularHoursOnly?.()) && this.target !== null && isIntraday(this.target.period);
  }

  private effectiveLiveLatestT<P extends { t: UnixSeconds }, L>(store: SeriesStore<P, L>): UnixSeconds | null {
    return this.regularFilterActive() ? store.liveLatestRegularT : store.liveLatestT;
  }

  cvdState(): MicroFeedState {
    return this.cvd.state;
  }

  programState(): MicroFeedState {
    return this.program.state;
  }

  tapeState(): MicroFeedState {
    return this.tape.state;
  }

  foreignBrokerState(): MicroFeedState {
    return this.foreignBroker.state;
  }

  cvdPointAt(t: UnixSeconds): TickCvdPoint | undefined {
    return this.cvd.points.get(t);
  }

  programPointAt(t: UnixSeconds): ProgramSeriesPoint | undefined {
    return this.program.points.get(t);
  }

  tapePointAt(t: UnixSeconds): TapeVelocityPoint | undefined {
    return this.tape.points.get(t);
  }

  foreignBrokerPointAt(t: UnixSeconds): ForeignBrokerSeriesPoint | undefined {
    return this.foreignBroker.points.get(t);
  }

  cvdLiveLatestT(): UnixSeconds | null {
    return this.effectiveLiveLatestT(this.cvd);
  }

  programLiveLatestT(): UnixSeconds | null {
    return this.effectiveLiveLatestT(this.program);
  }

  tapeLiveLatestT(): UnixSeconds | null {
    return this.effectiveLiveLatestT(this.tape);
  }

  foreignBrokerLiveLatestT(): UnixSeconds | null {
    return this.effectiveLiveLatestT(this.foreignBroker);
  }

  tickCvdRow(
    config: IndicatorConfig,
    time: UnixSeconds | null,
    tokens: ThemeTokens,
    panel: IndicatorRow["panel"],
  ): IndicatorRow {
    const lines = specLines(config.spec);
    const primary = lines.length > 0 ? indicatorColorValue(tokens, lineColor(config.spec, config.style.colors, 0)) : tokens.text2;
    if (!config.visible) return { id: config.id, name: specName(config.spec), color: primary, values: [], state: "hidden", panel };
    const state = this.cvd.state;
    const pt = this.resolvePoint(this.cvd, time);
    if (state === "loading" && !pt) return { id: config.id, name: specName(config.spec), color: primary, values: [], state: "pending", panel };
    const statusText = microStateMessage(state);
    if (statusText !== null) {
      return { id: config.id, name: specName(config.spec), color: primary, values: [{ text: statusText, color: tokens.text2 }], state: "ok", panel };
    }
    const values: LegendValue[] = lines.map((lineId, i) => {
      const color = indicatorColorValue(tokens, lineColor(config.spec, config.style.colors, i));
      const text = pt ? `${LINE_LABEL[lineId]} ${formatMillionWon(tickCvdLineValue(lineId, pt))}` : `${LINE_LABEL[lineId]} —`;
      return { text, color };
    });
    return { id: config.id, name: specName(config.spec), color: primary, values, state: "ok", panel };
  }

  programMaterials(names: readonly ProgramMaterial[], bars: readonly Bar[]): Float64Array[] {
    const period = this.target?.period ?? "1m";
    const built = new Map<ProgramFlowSpec, ProgramFlowSeriesData["byTime"]>();
    return names.map((name) => {
      const { spec, dayOnly, read } = PROGRAM_VALUE[name];
      if (dayOnly && !isIntraday(period)) return new Float64Array(bars.length).fill(Number.NaN);
      const points = built.get(spec) ?? buildProgramFlowSeries(bars, period, this.program.points, this.programLiveLatestT(), spec).byTime;
      built.set(spec, points);
      return Float64Array.from(bars, (bar) => {
        const entry = points.get(bar.t);
        return entry ? read(entry) ?? Number.NaN : Number.NaN;
      });
    });
  }

  tierMaterial(name: TierMaterial | "whale_net", bars: readonly Bar[]): Float64Array {
    if (name === "whale_net") {
      const nets = netOfDayTotals(new Map([...this.cvd.points].map(([t, point]) => [t, TIER_VALUE.whale_day(point)])));
      return Float64Array.from(bars, (bar) => nets.get(bar.t) ?? Number.NaN);
    }
    const read = TIER_VALUE[name];
    return Float64Array.from(bars, (bar) => {
      const point = this.cvd.points.get(bar.t);
      return point ? read(point) : Number.NaN;
    });
  }

  tapeMaterial(name: TapeMaterial, bars: readonly Bar[]): Float64Array {
    const read = TAPE_VALUE[name];
    return Float64Array.from(bars, (bar) => {
      const point = this.tape.points.get(bar.t);
      return point ? read(point) ?? Number.NaN : Number.NaN;
    });
  }

  foreignBrokerMaterials(names: readonly ForeignBrokerMaterial[], bars: readonly Bar[]): Float64Array[] {
    const points = buildForeignBrokerFlowSeries(bars, this.foreignBroker.points, this.foreignBrokerLiveLatestT(), FOREIGN_BROKER_SPEC).byTime;
    return names.map((name) =>
      Float64Array.from(bars, (bar) => {
        const entry = points.get(bar.t);
        return entry ? (name === "foreign_broker_net" ? entry.bar : entry.cum) : Number.NaN;
      }),
    );
  }

  programSeriesFor(config: IndicatorConfig): ProgramFlowSeriesData {
    if (!isProgramFlow(config.spec)) {
      return { bar: [], cum: [], share: [], byTime: new Map() };
    }
    const bars = this.host.bars();
    const period = this.target?.period ?? "1m";
    const regularHoursOnly = this.regularFilterActive();
    const lastBar = bars[bars.length - 1];
    const cached = this.programSeriesCache.get(config.id);
    if (
      cached
      && cached.rev === this.programRev
      && cached.bars === bars
      && cached.barsLen === bars.length
      && (isIntraday(period) ? cached.lastBar?.t === lastBar?.t : cached.lastBar === lastBar)
      && cached.period === period
      && cached.regularHoursOnly === regularHoursOnly
      && cached.spec === config.spec
    ) {
      return cached.data;
    }
    const data = buildProgramFlowSeries(bars, period, this.program.points, this.programLiveLatestT(), config.spec);
    this.programSeriesCache.set(config.id, { rev: this.programRev, bars, barsLen: bars.length, lastBar, period, regularHoursOnly, spec: config.spec, data });
    return data;
  }

  programFlowRow(
    config: IndicatorConfig,
    time: UnixSeconds | null,
    tokens: ThemeTokens,
    panel: IndicatorRow["panel"],
  ): IndicatorRow {
    if (!isProgramFlow(config.spec)) {
      return { id: config.id, name: specName(config.spec), color: tokens.text2, values: [], state: "ok", panel };
    }
    const spec = config.spec;
    const lines = specLines(spec);
    const shareColor = indicatorColorValue(tokens, partColor(spec, config.style.colors, "programShare"));
    const primary = spec.showShare ? shareColor : tokens.text2;
    if (!config.visible) return { id: config.id, name: specName(spec), color: primary, values: [], state: "hidden", panel };
    const state = this.program.state;
    const series = this.programSeriesFor(config);
    const lastBarT = this.host.bars().at(-1)?.t ?? null;
    const liveLatestT = this.programLiveLatestT();
    const resolvedTime =
      time !== null && lastBarT !== null && time === lastBarT && liveLatestT !== null && liveLatestT > time && series.byTime.has(liveLatestT)
        ? liveLatestT
        : time;
    const entry = resolvedTime !== null ? series.byTime.get(resolvedTime) : undefined;
    if (state === "loading" && !entry) return { id: config.id, name: specName(spec), color: primary, values: [], state: "pending", panel };
    const statusText = programStateMessage(state);
    if (statusText !== null) {
      return { id: config.id, name: specName(spec), color: primary, values: [{ text: statusText, color: tokens.text2 }], state: "ok", panel };
    }
    const signed = (value: number | undefined, label = ""): LegendValue => ({
      text: `${label}${value === undefined ? "—" : formatFlowValue(value, spec.unit)}`,
      color: value === undefined || value === 0 ? tokens.text2 : value > 0 ? tokens.up : tokens.down,
    });
    const values: LegendValue[] = [];
    if (lines.includes("flowCum")) values.push(signed(entry?.cum));
    if (lines.includes("flowBar")) values.push(signed(entry?.bar, spec.view === "oscillator" ? "" : "봉별 "));
    if (spec.showShare) values.push({ text: `${LINE_LABEL.programShare} ${entry ? formatSharePct(entry.sharePct) : "—"}`, color: shareColor });
    return { id: config.id, name: specName(spec), color: primary, values, state: "ok", panel };
  }

  tapeVelocityRow(
    config: IndicatorConfig,
    time: UnixSeconds | null,
    tokens: ThemeTokens,
    panel: IndicatorRow["panel"],
  ): IndicatorRow {
    if (!isTapeVelocity(config.spec)) {
      return { id: config.id, name: specName(config.spec), color: tokens.text2, values: [], state: "ok", panel };
    }
    const spec = config.spec;
    const lines = specLines(spec);
    const primaryIdx = colorLine(spec);
    const primary = primaryIdx !== null
      ? indicatorColorValue(tokens, lineColor(spec, config.style.colors, primaryIdx))
      : tokens.text2;
    if (!config.visible) return { id: config.id, name: specName(spec), color: primary, values: [], state: "hidden", panel };
    const state = this.tape.state;
    const pt = this.resolvePoint(this.tape, time);
    if (state === "loading" && !pt) return { id: config.id, name: specName(spec), color: primary, values: [], state: "pending", panel };
    const statusText = microStateMessage(state);
    if (statusText !== null) {
      return { id: config.id, name: specName(spec), color: primary, values: [{ text: statusText, color: tokens.text2 }], state: "ok", panel };
    }
    const values: LegendValue[] = lines.map((lineId, i) => {
      if (lineId === "tapeStrength") {
        const color = indicatorColorValue(tokens, lineColor(spec, config.style.colors, i));
        return { text: `${LINE_LABEL.tapeStrength} ${pt ? formatTapeStrength(pt.strength) : "—"}`, color };
      }
      const color = !pt ? tokens.text2 : pt.buyRatioPct > 50 ? tokens.up : pt.buyRatioPct < 50 ? tokens.down : tokens.text2;
      const text = `${tapeMetricLabel(spec.metric)} ${pt ? formatTapeMetric(tapeMetricValue(pt, spec.metric), spec.metric) : "—"}`;
      return { text, color };
    });
    return { id: config.id, name: specName(spec), color: primary, values, state: "ok", panel };
  }

  foreignBrokerSeriesFor(config: IndicatorConfig): ForeignBrokerFlowSeriesData {
    if (!isForeignBrokerFlow(config.spec)) {
      return { bar: [], cum: [], byTime: new Map() };
    }
    const bars = this.host.bars();
    const period = this.target?.period ?? "1m";
    const regularHoursOnly = this.regularFilterActive();
    const lastBar = bars[bars.length - 1];
    const cached = this.foreignBrokerSeriesCache.get(config.id);
    if (
      cached
      && cached.rev === this.foreignBrokerRev
      && cached.bars === bars
      && cached.barsLen === bars.length
      && cached.lastBar?.t === lastBar?.t
      && cached.period === period
      && cached.regularHoursOnly === regularHoursOnly
      && cached.spec === config.spec
    ) {
      return cached.data;
    }
    const data = buildForeignBrokerFlowSeries(bars, this.foreignBroker.points, this.foreignBrokerLiveLatestT(), config.spec);
    this.foreignBrokerSeriesCache.set(config.id, { rev: this.foreignBrokerRev, bars, barsLen: bars.length, lastBar, period, regularHoursOnly, spec: config.spec, data });
    return data;
  }

  foreignBrokerFlowRow(
    config: IndicatorConfig,
    time: UnixSeconds | null,
    tokens: ThemeTokens,
    panel: IndicatorRow["panel"],
  ): IndicatorRow {
    if (!isForeignBrokerFlow(config.spec)) {
      return { id: config.id, name: specName(config.spec), color: tokens.text2, values: [], state: "ok", panel };
    }
    const spec = config.spec;
    const lines = specLines(spec);
    const primary = tokens.text2;
    if (!config.visible) return { id: config.id, name: specName(spec), color: primary, values: [], state: "hidden", panel };
    const state = this.foreignBroker.state;
    const series = this.foreignBrokerSeriesFor(config);
    const lastBarT = this.host.bars().at(-1)?.t ?? null;
    const liveLatestT = this.foreignBrokerLiveLatestT();
    const resolvedTime =
      time !== null && lastBarT !== null && time === lastBarT && liveLatestT !== null && liveLatestT > time && series.byTime.has(liveLatestT)
        ? liveLatestT
        : time;
    const entry = resolvedTime !== null ? series.byTime.get(resolvedTime) : undefined;
    if (state === "loading" && !entry) return { id: config.id, name: specName(spec), color: primary, values: [], state: "pending", panel };
    const statusText = microStateMessage(state);
    if (statusText !== null) {
      return { id: config.id, name: specName(spec), color: primary, values: [{ text: statusText, color: tokens.text2 }], state: "ok", panel };
    }
    const values: LegendValue[] = lines.map((lineId) => {
      const val = !entry ? null : lineId === "foreignBrokerBar" ? entry.bar : entry.cum;
      const color = val === null || val === 0 ? tokens.text2 : val > 0 ? tokens.up : tokens.down;
      return { text: `${LINE_LABEL[lineId]} ${val === null ? "—" : formatFlowValue(val, "shares")}`, color };
    });
    return { id: config.id, name: specName(spec), color: primary, values, state: "ok", panel };
  }

  dispose(): void {
    this.disposed = true;
    resetStore(this.cvd, null, "loading");
    resetStore(this.program, null, "loading");
    this.resetTape(null, "loading");
    resetStore(this.foreignBroker, null, "loading");
    this.programSeriesCache.clear();
    this.foreignBrokerSeriesCache.clear();
    this.clearDayTraded();
  }

  private clearDayTraded(): void {
    this.dayTraded.clear();
    this.programFetchChunk = null;
  }

  private clearProgramHttpTraded(): void {
    this.programFetchChunk = null;
    for (const [day, entry] of this.dayTraded) {
      if (entry.kind === "seeded") this.dayTraded.delete(day);
      else mergeInFlightIntoPreFetch(entry);
    }
  }

  private clearLiveDayTraded(): void {
    for (const [day, entry] of this.dayTraded) {
      if (entry.kind === "seeded") entry.liveAfterHttpWon = 0;
      else this.dayTraded.delete(day);
    }
  }

  private recordLiveTradeTurnover(day: string, bucketT: UnixSeconds, won: number): void {
    const entry = this.dayTraded.get(day);
    if (!entry) {
      if (this.programFetchChunk !== null && dateInRange(day, this.programFetchChunk)) {
        this.dayTraded.set(day, { kind: "unseeded", preFetch: new Map(), inFlight: new Map([[bucketT, won]]) });
      } else {
        this.dayTraded.set(day, { kind: "unseeded", preFetch: new Map([[bucketT, won]]), inFlight: null });
      }
      return;
    }
    if (entry.kind === "seeded") {
      if (bucketT >= entry.httpT) entry.liveAfterHttpWon += won;
      return;
    }
    const target = entry.inFlight ?? entry.preFetch;
    target.set(bucketT, (target.get(bucketT) ?? 0) + won);
  }

  private beginProgramFetchTurnover(chunk: DateRange): void {
    this.programFetchChunk = chunk;
    for (const [day, entry] of this.dayTraded) {
      if (entry.kind === "unseeded" && dateInRange(day, chunk)) {
        entry.inFlight = new Map();
      }
    }
  }

  private finishProgramFetchTurnover(
    chunk: DateRange,
    period: Period,
    httpByDay: ReadonlyMap<string, { t: UnixSeconds; won: number }>,
  ): void {
    this.programFetchChunk = null;
    const periodSec = (minutePeriodMinutes(period) ?? 0) * 60;
    for (const [day, http] of httpByDay) {
      let liveAfterHttpWon = 0;
      const existing = this.dayTraded.get(day);
      if (existing?.kind === "unseeded") {
        if (periodSec > 0) {
          const httpEnd = http.t + periodSec;
          for (const [bucketT, won] of existing.preFetch) {
            if (bucketT >= httpEnd) liveAfterHttpWon += won;
          }
        }
        if (existing.inFlight !== null) {
          for (const [bucketT, won] of existing.inFlight) {
            if (bucketT >= http.t) liveAfterHttpWon += won;
          }
        }
      }
      this.dayTraded.set(day, { kind: "seeded", httpT: http.t, httpWon: http.won, liveAfterHttpWon });
    }
    for (const [day, entry] of this.dayTraded) {
      if (entry.kind === "unseeded" && dateInRange(day, chunk)) {
        mergeInFlightIntoPreFetch(entry);
      }
    }
  }

  private abortProgramFetchTurnover(): void {
    this.programFetchChunk = null;
    for (const entry of this.dayTraded.values()) {
      if (entry.kind === "unseeded") mergeInFlightIntoPreFetch(entry);
    }
  }

  private dayTradedWonFor(day: string): number | undefined {
    if (this.program.fetching && !rangesContain(this.program.have, day)) return undefined;
    const entry = this.dayTraded.get(day);
    if (!entry) return undefined;
    if (entry.kind === "seeded") {
      const total = entry.httpWon + entry.liveAfterHttpWon;
      return total > 0 ? total : undefined;
    }
    let total = 0;
    for (const won of entry.preFetch.values()) total += won;
    if (entry.inFlight !== null) {
      for (const won of entry.inFlight.values()) total += won;
    }
    return total > 0 ? total : undefined;
  }

  private resolvePoint<P extends { t: UnixSeconds }, L>(store: SeriesStore<P, L>, time: UnixSeconds | null): P | undefined {
    if (time === null) return undefined;
    const lastBarT = this.host.bars().at(-1)?.t ?? null;
    const liveLatestT = this.effectiveLiveLatestT(store);
    if (lastBarT !== null && time === lastBarT && liveLatestT !== null && liveLatestT > time) {
      const livePt = store.points.get(liveLatestT);
      if (livePt) return livePt;
    }
    return store.points.get(time);
  }

  private coverCvd(target: MicroTarget, need: DateRange): void {
    this.cvd.need = expandNeed(this.cvd.need, need);
    this.pumpCvd(target);
  }

  private pumpCvd(target: MicroTarget): void {
    const store = this.cvd;
    if (this.disposed || !this.cvdActive || store.fetching || !store.need) return;
    const chunks = missingFromRanges(store.need, store.have, microRangeDays());
    if (chunks.length === 0) return;
    const chunk = chunks[0]!;
    const gen = store.gen;
    const ac = new AbortController();
    store.fetching = true;
    store.abort = ac;
    withReadRetry(
      (s) => this.fetchCvd(target.symbol, target.period, { from: kstDayStartSec(chunk.from), to: kstDayEndSec(chunk.to) }, s ?? ac.signal),
      ac.signal,
    ).then(
      (page) => {
        if (this.disposed || gen !== store.gen) return;
        store.fetching = false;
        store.abort = null;
        store.have = mergeRanges(store.have, chunk);
        const toReplay: FeedTrade[] = [];
        const remaining: FeedTrade[] = [];
        for (const tick of store.pendingLive) {
          const bucketT = bucketStartSec(tick.t, target.period);
          if (bucketT !== null && dateInRange(kstDateOf(bucketT), chunk)) toReplay.push(tick);
          else remaining.push(tick);
        }
        store.pendingLive = remaining;
        for (const t of [...store.points.keys()]) {
          if (dateInRange(kstDateOf(t), chunk)) store.points.delete(t);
        }
        for (const pt of page.points) store.points.set(pt.t, pt);
        rebuildMaxTByDay(store);
        const tradingHours = this.getTradingHours();
        for (const tick of toReplay) {
          const updated = applyLiveTradeToPoints(store.points, tick, target.period, store.maxTByDay);
          if (updated) recordLiveLatest(store, updated.t, isRegularTradeTime(tick.t, tradingHoursForTime(tick.t, tradingHours)));
        }
        if (store.points.size > 0) store.state = "ready";
        else store.state = page.state;
        this.host.onTickCvdChanged(null);
        if (store.points.size > 0 || (page.state !== "disabled" && page.state !== "not_collected")) {
          this.pumpCvd(target);
        }
      },
      () => {
        if (this.disposed || gen !== store.gen) return;
        store.fetching = false;
        store.fetchFailed = true;
        store.pendingLive = [];
        store.abort = null;
        if (store.points.size === 0 && store.state === "loading") {
          store.state = "failed";
          this.host.onTickCvdChanged(null);
        }
      },
    );
  }

  private coverProgram(target: MicroTarget, need: DateRange): void {
    this.program.need = expandNeed(this.program.need, need);
    this.pumpProgram(target);
  }

  private pumpProgram(target: MicroTarget): void {
    const store = this.program;
    if (this.disposed || !this.programActive || store.fetching || !store.need) return;
    const chunks = isIntraday(target.period)
      ? missingFromRanges(store.need, store.have, microRangeDays())
      : missingUnchunked(store.need, store.have);
    if (chunks.length === 0) return;
    const chunk = chunks[0]!;
    const gen = store.gen;
    const ac = new AbortController();
    store.fetching = true;
    store.abort = ac;
    this.beginProgramFetchTurnover(chunk);
    withReadRetry(
      (s) => this.fetchProgram(target.symbol, target.period, { from: kstDayStartSec(chunk.from), to: kstDayEndSec(chunk.to) }, s ?? ac.signal),
      ac.signal,
    ).then(
      (page) => {
        if (this.disposed || gen !== store.gen) return;
        store.fetching = false;
        store.abort = null;
        store.have = mergeRanges(store.have, chunk);
        const toReplay: FeedProgramRow[] = [];
        const remaining: FeedProgramRow[] = [];
        for (const row of store.pendingLive) {
          const bucketT = bucketStartSec(row.t, target.period);
          if (bucketT !== null && dateInRange(kstDateOf(bucketT), chunk)) toReplay.push(row);
          else remaining.push(row);
        }
        store.pendingLive = remaining;
        for (const t of [...store.points.keys()]) {
          if (dateInRange(kstDateOf(t), chunk)) store.points.delete(t);
        }
        const httpByDay = new Map<string, { t: UnixSeconds; won: number }>();
        for (const pt of page.points) {
          store.points.set(pt.t, pt);
          const won = tradedWonOfPoint(pt);
          if (won !== null) {
            const day = kstDateOf(pt.t);
            const prev = httpByDay.get(day);
            if (!prev || pt.t >= prev.t) httpByDay.set(day, { t: pt.t, won });
          }
        }
        this.finishProgramFetchTurnover(chunk, target.period, httpByDay);
        const tradingHours = this.getTradingHours();
        for (const row of toReplay) {
          const bucketT = bucketStartSec(row.t, target.period);
          const dayTraded = bucketT !== null ? this.dayTradedWonFor(kstDateOf(bucketT)) : undefined;
          const updated = applyLiveProgramToPoints(store.points, row, target.period, dayTraded);
          if (updated) recordLiveLatest(store, updated.t, isRegularTradeTime(row.t, tradingHoursForTime(row.t, tradingHours)));
        }
        if (store.points.size > 0) store.state = "ready";
        else store.state = page.state;
        this.programRev++;
        this.host.onProgramChanged(null);
        if (store.points.size > 0 || (page.state !== "disabled" && page.state !== "not_collected")) {
          this.pumpProgram(target);
        }
      },
      () => {
        if (this.disposed || gen !== store.gen) return;
        store.fetching = false;
        store.fetchFailed = true;
        store.pendingLive = [];
        store.abort = null;
        this.abortProgramFetchTurnover();
        if (store.points.size === 0 && store.state === "loading") {
          store.state = "failed";
          this.programRev++;
          this.host.onProgramChanged(null);
        }
      },
    );
  }

  private coverTape(target: MicroTarget, need: DateRange): void {
    this.tape.need = expandNeed(this.tape.need, need);
    this.pumpTape(target);
  }

  private pumpTape(target: MicroTarget): void {
    const store = this.tape;
    if (this.disposed || !this.tapeActive || store.fetching || !store.need) return;
    const chunks = missingFromRanges(store.need, store.have, microRangeDays());
    if (chunks.length === 0) return;
    const chunk = chunks[0]!;
    const gen = store.gen;
    const ac = new AbortController();
    store.fetching = true;
    store.abort = ac;
    withReadRetry(
      (s) => this.fetchTape(target.symbol, target.period, { from: kstDayStartSec(chunk.from), to: kstDayEndSec(chunk.to) }, s ?? ac.signal),
      ac.signal,
    ).then(
      (page) => {
        if (this.disposed || gen !== store.gen) return;
        store.fetching = false;
        store.abort = null;
        store.have = mergeRanges(store.have, chunk);
        const toReplay: FeedTrade[] = [];
        const remaining: FeedTrade[] = [];
        for (const tick of store.pendingLive) {
          const bucketT = bucketStartSec(tick.t, target.period);
          if (bucketT !== null && dateInRange(kstDateOf(bucketT), chunk)) toReplay.push(tick);
          else remaining.push(tick);
        }
        store.pendingLive = remaining;
        for (const t of [...store.points.keys()]) {
          if (dateInRange(kstDateOf(t), chunk)) store.points.delete(t);
        }
        for (const t of [...this.tapeBuckets.keys()]) {
          if (dateInRange(kstDateOf(t), chunk)) this.tapeBuckets.delete(t);
        }
        for (const pt of page.points) store.points.set(pt.t, pt);
        const tradingHours = this.getTradingHours();
        for (const tick of toReplay) {
          const updated = applyLiveTradeToTape(this.tapeBuckets, store.points, tick, target.period);
          if (updated) recordLiveLatest(store, updated.t, isRegularTradeTime(tick.t, tradingHoursForTime(tick.t, tradingHours)));
        }
        if (store.points.size > 0) store.state = "ready";
        else store.state = page.state;
        this.host.onTapeVelocityChanged(null);
        if (store.points.size > 0 || (page.state !== "disabled" && page.state !== "not_collected")) {
          this.pumpTape(target);
        }
      },
      () => {
        if (this.disposed || gen !== store.gen) return;
        store.fetching = false;
        store.fetchFailed = true;
        store.pendingLive = [];
        store.abort = null;
        if (store.points.size === 0 && store.state === "loading") {
          store.state = "failed";
          this.host.onTapeVelocityChanged(null);
        }
      },
    );
  }

  private coverForeignBroker(target: MicroTarget, need: DateRange): void {
    this.foreignBroker.need = expandNeed(this.foreignBroker.need, need);
    this.pumpForeignBroker(target);
  }

  private pumpForeignBroker(target: MicroTarget): void {
    const store = this.foreignBroker;
    if (this.disposed || !this.foreignBrokerActive || store.fetching || !store.need) return;
    const chunks = missingFromRanges(store.need, store.have, microRangeDays());
    if (chunks.length === 0) return;
    const chunk = chunks[0]!;
    const gen = store.gen;
    const ac = new AbortController();
    store.fetching = true;
    store.abort = ac;
    withReadRetry(
      (s) => this.fetchForeignBroker(target.symbol, target.period, { from: kstDayStartSec(chunk.from), to: kstDayEndSec(chunk.to) }, s ?? ac.signal),
      ac.signal,
    ).then(
      (page) => {
        if (this.disposed || gen !== store.gen) return;
        store.fetching = false;
        store.abort = null;
        store.have = mergeRanges(store.have, chunk);
        const toReplay: FeedBrokers[] = [];
        const remaining: FeedBrokers[] = [];
        for (const snap of store.pendingLive) {
          const bucketT = bucketStartSec(snap.t, target.period);
          if (bucketT !== null && dateInRange(kstDateOf(bucketT), chunk)) toReplay.push(snap);
          else remaining.push(snap);
        }
        store.pendingLive = remaining;
        for (const t of [...store.points.keys()]) {
          if (dateInRange(kstDateOf(t), chunk)) store.points.delete(t);
        }
        for (const pt of page.points) store.points.set(pt.t, pt);
        const tradingHours = this.getTradingHours();
        for (const snap of toReplay) {
          const updated = applyLiveBrokersToPoints(store.points, snap, target.period);
          if (updated) recordLiveLatest(store, updated.t, isRegularTradeTime(snap.t, tradingHoursForTime(snap.t, tradingHours)));
        }
        if (store.points.size > 0) store.state = "ready";
        else store.state = page.state;
        this.foreignBrokerRev++;
        this.host.onForeignBrokerChanged();
        if (store.points.size > 0 || (page.state !== "disabled" && page.state !== "not_collected")) {
          this.pumpForeignBroker(target);
        }
      },
      () => {
        if (this.disposed || gen !== store.gen) return;
        store.fetching = false;
        store.fetchFailed = true;
        store.pendingLive = [];
        store.abort = null;
        if (store.points.size === 0 && store.state === "loading") {
          store.state = "failed";
          this.foreignBrokerRev++;
          this.host.onForeignBrokerChanged();
        }
      },
    );
  }
}
