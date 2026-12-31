import type { Bar } from "../../api/generated/Bar";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { FeedProgramRow } from "../../api/generated/FeedProgramRow";
import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { ForeignBrokerSeriesPage } from "../../api/generated/ForeignBrokerSeriesPage";
import type { ForeignBrokerSeriesPoint } from "../../api/generated/ForeignBrokerSeriesPoint";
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
import { useServerCalendarStore } from "../../api/serverMode";
import { type TradingHoursByDate, tradingHoursForTime } from "../../lib/marketSession";
import { DAY_SECONDS, KST_OFFSET_SECONDS, kstDay } from "../../lib/kst";
import { feedTradeSide } from "../../feed/tradeSide";
import { isIndexCode, minutePeriodMinutes } from "../../lib/symbol";
import { HISTORY_EDGE_TITLE } from "../../lib/historyEdge";
import { kstDateOf } from "../barJump";
import { microRangeDays } from "../../session/sharedLimits";
import { type DateRange, dateInRange, missingFromRanges, missingUnchunked } from "../quotes/coverage";
import type { IndicatorConfig } from "../settings";
import { indicatorColorValue, signedTokens, type ThemeTokens } from "../theme";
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
import { isLineHidden } from "./lineLook";
import type { IndicatorRow, LegendValue } from "./layer";
import { bucketStartSec, type MicroFeedState, MicroSeries, type MicroTarget, sameTarget } from "./microSeries";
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

export function applyLiveTradeToPoints(
  points: Map<UnixSeconds, TickCvdPoint>,
  tick: FeedTrade,
  period: Period,
  maxTByDay?: Map<number, UnixSeconds>,
): TickCvdPoint | null {
  const bucketT = bucketStartSec(tick.t, period);
  if (bucketT === null || tick.qty === 0 || tick.price <= 0) return null;
  const valueWon = Math.abs(tick.price * tick.qty);
  const deltaMillionWon = feedTradeSide(tick) === "none" ? 0 : (tick.price * tick.qty) / 1_000_000;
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

function latestTradedWonByDay(points: readonly ProgramSeriesPoint[]): Map<string, { t: UnixSeconds; won: number }> {
  const byDay = new Map<string, { t: UnixSeconds; won: number }>();
  for (const point of points) {
    const won = tradedWonOfPoint(point);
    if (won === null) continue;
    const day = kstDateOf(point.t);
    const latest = byDay.get(day);
    if (latest === undefined || point.t >= latest.t) byDay.set(day, { t: point.t, won });
  }
  return byDay;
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
  private readonly getTradingHours: () => TradingHoursByDate;
  private readonly cvd: MicroSeries<TickCvdPoint, FeedTrade, TickCvdPage>;
  private readonly program: MicroSeries<ProgramSeriesPoint, FeedProgramRow, ProgramSeriesPage>;
  private readonly tape: MicroSeries<TapeVelocityPoint, FeedTrade, TapeVelocityPage>;
  private readonly foreignBroker: MicroSeries<ForeignBrokerSeriesPoint, FeedBrokers, ForeignBrokerSeriesPage>;
  private readonly cvdLatestByDay = new Map<number, UnixSeconds>();
  private readonly tapeBuckets = new Map<UnixSeconds, LiveTapeBucket>();
  private readonly programSeriesCache = new Map<string, ProgramSeriesCacheEntry>();
  private readonly foreignBrokerSeriesCache = new Map<string, ForeignBrokerSeriesCacheEntry>();
  private readonly dayTraded = new Map<string, DayTradedTracker>();
  private programFetchChunk: DateRange | null = null;
  private target: MicroTarget | null = null;
  private programShareActive = false;
  private liveEnabled = true;
  private disposed = false;

  constructor(private readonly host: MicroFamilyHost, deps: MicroFamilyDeps = {}) {
    this.getTradingHours = deps.tradingHours ?? (() => useServerCalendarStore.getState().tradingHours);
    const isRegular = (t: UnixSeconds) => this.isRegularAt(t);
    this.cvd = new MicroSeries(
      {
        fetch: deps.fetchTickCvd ?? fetchTickCvd,
        apply: (points, tick, period) => applyLiveTradeToPoints(points, tick, period, this.cvdLatestByDay),
        changed: (from) => host.onTickCvdChanged(from),
        onReset: () => this.cvdLatestByDay.clear(),
        onPageMerged: (_page, _range, _period, points) => this.rebuildCvdLatestByDay(points),
      },
      isRegular,
    );
    this.program = new MicroSeries(
      {
        fetch: deps.fetchProgramSeries ?? fetchProgramSeries,
        apply: (points, row, period) => {
          const bucketT = bucketStartSec(row.t, period);
          return applyLiveProgramToPoints(points, row, period, bucketT === null ? undefined : this.dayTradedWonFor(kstDateOf(bucketT)));
        },
        changed: (from) => host.onProgramChanged(from),
        missing: (need, have, period) => (isIntraday(period) ? missingFromRanges(need, have, microRangeDays()) : missingUnchunked(need, have)),
        onReset: () => this.clearProgramHttpTraded(),
        onFetchStarted: (range) => this.beginProgramFetchTurnover(range),
        onPageMerged: (page, range, period) => this.finishProgramFetchTurnover(range, period, latestTradedWonByDay(page.points)),
        onFetchFailed: () => this.abortProgramFetchTurnover(),
      },
      isRegular,
    );
    this.tape = new MicroSeries(
      {
        fetch: deps.fetchTapeVelocity ?? fetchTapeVelocity,
        apply: (points, tick, period) => applyLiveTradeToTape(this.tapeBuckets, points, tick, period),
        changed: (from) => host.onTapeVelocityChanged(from),
        onReset: () => this.tapeBuckets.clear(),
        onPageMerged: (_page, range) => {
          for (const t of [...this.tapeBuckets.keys()]) {
            if (dateInRange(kstDateOf(t), range)) this.tapeBuckets.delete(t);
          }
        },
      },
      isRegular,
    );
    this.foreignBroker = new MicroSeries(
      {
        fetch: deps.fetchForeignBrokerSeries ?? fetchForeignBrokerSeries,
        apply: applyLiveBrokersToPoints,
        changed: () => host.onForeignBrokerChanged(),
      },
      isRegular,
    );
  }


  setTarget(target: MicroTarget | null, sync = true): void {
    if (!sameTarget(this.target, target)) this.clearDayTraded();
    this.target = target;
    if (sync) this.syncFeeds();
  }

  setLiveEnabled(enabled: boolean): void {
    if (this.liveEnabled === enabled) return;
    this.liveEnabled = enabled;
    if (!enabled) {
      this.cvd.forgetLive();
      this.program.forgetLive();
      this.tape.forgetLive();
      this.tapeBuckets.clear();
      this.foreignBroker.forgetLive();
      this.clearLiveDayTraded();
    }
  }

  invalidateCoverage(): void {
    this.clearDayTraded();
    this.cvd.restart();
    this.program.restart();
    this.tape.restart();
    this.foreignBroker.restart();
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

    const intradayTarget = intradayEligible ? target : null;
    this.programShareActive = intradayEligible && hasProgramShare;
    this.cvd.sync(hasCvd, intradayTarget);
    this.program.sync(hasProgram, programEligible ? target : null);
    if (!prevShareActive && this.programShareActive && !this.cvd.active && !this.tape.active && this.program.hasCoverage) {
      this.program.restart();
      this.clearDayTraded();
    }
    this.tape.sync(hasTape, intradayTarget);
    this.foreignBroker.sync(hasForeignBroker, intradayTarget);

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
    this.cvd.cover(this.target, intradayNeed);
    if (this.program.active) {
      const programTo = isIntraday(this.target.period) ? toDate : bucketInclusiveEndDate(last.t, this.target.period);
      const programNeed: DateRange = fromDate <= programTo ? { from: fromDate, to: programTo } : { from: programTo, to: fromDate };
      this.program.cover(this.target, programNeed);
    }
    this.tape.cover(this.target, intradayNeed);
    this.foreignBroker.cover(this.target, intradayNeed);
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
        if (this.cvd.active) this.cvd.keepUntilFetched(tick, day);
        if (this.tape.active) this.tape.keepUntilFetched(tick, day);
      }
      const tickIsRegular =
        this.cvd.active || this.tape.active
          ? isRegularTradeTime(tick.t, tradingHoursForTime(tick.t, tradingHours))
          : false;
      if (this.cvd.active) {
        const updatedCvd = this.cvd.applyLive(tick, period, tickIsRegular);
        if (updatedCvd) {
          if (!this.regularFilterActive() || tickIsRegular) {
            if (earliestCvdT === null || updatedCvd.t < earliestCvdT) earliestCvdT = updatedCvd.t;
            if (latestCvdT === null || updatedCvd.t > latestCvdT) latestCvdT = updatedCvd.t;
          }
        }
      }
      if (this.tape.active) {
        const updatedTape = this.tape.applyLive(tick, period, tickIsRegular);
        if (updatedTape) {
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
    if (this.disposed || !this.liveEnabled || !this.target || !this.program.active || this.target.symbol !== symbol) return false;
    if (!isIntraday(this.target.period) || isIndexCode(symbol)) return false;
    const bucketT = bucketStartSec(row.t, this.target.period);
    if (bucketT === null) return false;
    this.program.keepUntilFetched(row, kstDateOf(bucketT));
    const isRegular = this.isRegularAt(row.t);
    const updated = this.program.applyLive(row, this.target.period, isRegular);
    if (!updated) return false;
    if (this.regularFilterActive() && !isRegular) return false;
    this.host.onProgramChanged(updated.t);
    return true;
  }

  applyLiveBrokers(symbol: SymbolCode, snapshot: FeedBrokers): boolean {
    if (this.disposed || !this.liveEnabled || !this.target || !this.foreignBroker.active || this.target.symbol !== symbol) return false;
    if (!isIntraday(this.target.period) || isIndexCode(symbol)) return false;
    const bucketT = bucketStartSec(snapshot.t, this.target.period);
    if (bucketT === null) return false;
    this.foreignBroker.keepUntilFetched(snapshot, kstDateOf(bucketT));
    const isRegular = this.isRegularAt(snapshot.t);
    if (!this.foreignBroker.applyLive(snapshot, this.target.period, isRegular)) return false;
    if (this.regularFilterActive() && !isRegular) return false;
    this.host.onForeignBrokerChanged();
    return true;
  }

  private regularFilterActive(): boolean {
    return Boolean(this.host.regularHoursOnly?.()) && this.target !== null && isIntraday(this.target.period);
  }

  private isRegularAt(t: UnixSeconds): boolean {
    return isRegularTradeTime(t, tradingHoursForTime(t, this.getTradingHours()));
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
    return this.cvd.liveLatestT(this.regularFilterActive());
  }

  programLiveLatestT(): UnixSeconds | null {
    return this.program.liveLatestT(this.regularFilterActive());
  }

  tapeLiveLatestT(): UnixSeconds | null {
    return this.tape.liveLatestT(this.regularFilterActive());
  }

  foreignBrokerLiveLatestT(): UnixSeconds | null {
    return this.foreignBroker.liveLatestT(this.regularFilterActive());
  }

  tickCvdRow(
    config: IndicatorConfig,
    time: UnixSeconds | null,
    tokens: ThemeTokens,
    panel: IndicatorRow["panel"],
  ): IndicatorRow {
    const lines = specLines(config.spec).filter((id) => !isLineHidden(config, id));
    const primary = lines[0] === undefined ? tokens.text2 : indicatorColorValue(tokens, partColor(config.spec, config.style.colors, lines[0]));
    if (!config.visible) return { id: config.id, name: specName(config.spec), color: primary, values: [], state: "hidden", panel };
    const state = this.cvd.state;
    const pt = this.resolvePoint(this.cvd, time);
    if (state === "loading" && !pt) return { id: config.id, name: specName(config.spec), color: primary, values: [], state: "pending", panel };
    const statusText = microStateMessage(state);
    if (statusText !== null) {
      return { id: config.id, name: specName(config.spec), color: primary, values: [{ text: statusText, color: tokens.text2 }], state: "ok", panel };
    }
    const values: LegendValue[] = lines.map((lineId) => {
      const color = indicatorColorValue(tokens, partColor(config.spec, config.style.colors, lineId));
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
      && cached.rev === this.program.revision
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
    this.programSeriesCache.set(config.id, { rev: this.program.revision, bars, barsLen: bars.length, lastBar, period, regularHoursOnly, spec: config.spec, data });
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
    const side = signedTokens(tokens, config.style.sign);
    const signed = (value: number | undefined, label = ""): LegendValue => ({
      text: `${label}${value === undefined ? "—" : formatFlowValue(value, spec.unit)}`,
      color: value === undefined || value === 0 ? tokens.text2 : value > 0 ? side.up : side.down,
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
    const side = signedTokens(tokens, config.style.sign);
    const values: LegendValue[] = lines.map((lineId, i) => {
      if (lineId === "tapeStrength") {
        const color = indicatorColorValue(tokens, lineColor(spec, config.style.colors, i));
        return { text: `${LINE_LABEL.tapeStrength} ${pt ? formatTapeStrength(pt.strength) : "—"}`, color };
      }
      const color = !pt ? tokens.text2 : pt.buyRatioPct > 50 ? side.up : pt.buyRatioPct < 50 ? side.down : tokens.text2;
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
      && cached.rev === this.foreignBroker.revision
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
    this.foreignBrokerSeriesCache.set(config.id, { rev: this.foreignBroker.revision, bars, barsLen: bars.length, lastBar, period, regularHoursOnly, spec: config.spec, data });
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
    const side = signedTokens(tokens, config.style.sign);
    const values: LegendValue[] = lines.map((lineId) => {
      const val = !entry ? null : lineId === "foreignBrokerBar" ? entry.bar : entry.cum;
      const color = val === null || val === 0 ? tokens.text2 : val > 0 ? side.up : side.down;
      return { text: `${LINE_LABEL[lineId]} ${val === null ? "—" : formatFlowValue(val, "shares")}`, color };
    });
    return { id: config.id, name: specName(spec), color: primary, values, state: "ok", panel };
  }

  dispose(): void {
    this.disposed = true;
    this.cvd.dispose();
    this.program.dispose();
    this.tape.dispose();
    this.foreignBroker.dispose();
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
    if (this.program.isFetchingDay(day)) return undefined;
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

  private resolvePoint<P>(
    series: { readonly points: ReadonlyMap<UnixSeconds, P>; readonly liveLatestT: (regularOnly: boolean) => UnixSeconds | null },
    time: UnixSeconds | null,
  ): P | undefined {
    if (time === null) return undefined;
    const lastBarT = this.host.bars().at(-1)?.t ?? null;
    const liveLatestT = series.liveLatestT(this.regularFilterActive());
    if (lastBarT !== null && time === lastBarT && liveLatestT !== null && liveLatestT > time) {
      const livePt = series.points.get(liveLatestT);
      if (livePt) return livePt;
    }
    return series.points.get(time);
  }

  private rebuildCvdLatestByDay(points: ReadonlyMap<UnixSeconds, TickCvdPoint>): void {
    this.cvdLatestByDay.clear();
    for (const t of points.keys()) {
      const day = kstDay(t);
      const latest = this.cvdLatestByDay.get(day);
      if (latest === undefined || t > latest) this.cvdLatestByDay.set(day, t);
    }
  }
}
