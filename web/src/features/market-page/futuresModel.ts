import type { KstDate } from "../../api/generated/KstDate";
import type { MarketOverviewFuturesDay } from "../../api/generated/MarketOverviewFuturesDay";
import type { MarketOverviewFuturesNight } from "../../api/generated/MarketOverviewFuturesNight";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import { MINUS } from "../../lib/format";
import {
  FUTURES_DAY_START_SEC,
  FUTURES_NIGHT_END,
  FUTURES_NIGHT_END_SEC,
  FUTURES_NIGHT_START,
  FUTURES_NIGHT_START_SEC,
  FUTURES_TALLY_END_SEC,
  FUTURES_TALLY_START_SEC,
  OBSERVATION_ROLLOVER_SEC,
} from "../../lib/intradayTimeAxis";
import { addKstDays, DAY_SECONDS, KST_OFFSET_SECONDS, kstIsoDate } from "../../lib/kst";
import { isFuturesNightOpenForStartDate, secondOfKstDay, type NightCalendar } from "../../lib/marketSession";
import { PERIOD_DAYS, PERIOD_LABEL } from "./flowPeriod";
import { seriesSparkOf, type Spark } from "./indexSpark";
import { formatCount } from "./marketFormat";

export type FuturesFlowStatus = "provisional" | "tallying" | "confirmed";
export type FuturesSessionKind = "day" | "night";
export type FuturesDisplayStatus = FuturesFlowStatus | "night" | "nightClosed";

export const FUTURES_FLOW_STATUS_LABEL: Record<FuturesFlowStatus, string> = {
  provisional: "잠정",
  tallying: "집계 중",
  confirmed: "확정",
};

export const FUTURES_DISPLAY_STATUS_LABEL: Record<FuturesDisplayStatus, string> = {
  ...FUTURES_FLOW_STATUS_LABEL,
  night: "야간",
  nightClosed: "야간 마감",
};

export const FUTURES_SESSION_OPTIONS = [
  { value: "day", label: "주간" },
  { value: "night", label: "야간" },
] as const;

export const FUTURES_NIGHT_MAX_GAP_SEC = 60;

export interface FuturesAutoSession {
  readonly kind: FuturesSessionKind;
  readonly anchor: string;
}

export function resolveActiveFuturesSession(intraday: MarketOverviewIntradayFlow | undefined): FuturesAutoSession {
  let latestDayPriceAt: number | null = null;
  for (const point of intraday?.points ?? []) {
    if (point.futuresPrice !== undefined && (latestDayPriceAt === null || point.at > latestDayPriceAt)) {
      latestDayPriceAt = point.at;
    }
  }
  const night = intraday?.futuresNight;
  let latestNightPriceAt: number | null = null;
  for (const point of night?.points ?? []) {
    if (latestNightPriceAt === null || point.at > latestNightPriceAt) {
      latestNightPriceAt = point.at;
    }
  }
  if (night !== undefined && latestNightPriceAt !== null && (latestDayPriceAt === null || latestNightPriceAt > latestDayPriceAt)) {
    return { kind: "night", anchor: `night:${night.sessionDay}` };
  }
  return { kind: "day", anchor: `day:${intraday?.day ?? ""}` };
}

export function futuresNightStatusAt(nowSec: number, night: MarketOverviewFuturesNight): "night" | "nightClosed" {
  const nightEndSec = Date.parse(`${night.sessionDay}T00:00:00+09:00`) / 1000 + FUTURES_NIGHT_END * 60;
  return nowSec < nightEndSec ? "night" : "nightClosed";
}

export function isWaitingForNightAt(
  nowSec: number,
  intraday: MarketOverviewIntradayFlow | undefined,
  auto: FuturesAutoSession,
  calendar: NightCalendar,
): boolean {
  if (auto.kind !== "day") return false;
  const tod = secondOfKstDay(nowSec);
  const todayIso = kstIsoDate(nowSec);
  let startIso: string;
  if (tod >= FUTURES_NIGHT_START_SEC) {
    startIso = todayIso;
  } else if (tod < FUTURES_NIGHT_END_SEC) {
    startIso = addKstDays(todayIso, -1);
  } else {
    return false;
  }
  return isFuturesNightOpenForStartDate(startIso, nowSec, calendar) && intraday?.futuresNight?.sessionDay !== startIso;
}

export function futuresFlowStatusAt(nowSec: number, snapshotDay: KstDate | undefined): FuturesFlowStatus {
  if (snapshotDay !== undefined) return "confirmed";
  const tod = (((Math.floor(nowSec) + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  if (tod < OBSERVATION_ROLLOVER_SEC) return "confirmed";
  if (tod < FUTURES_TALLY_START_SEC) return "provisional";
  if (tod < FUTURES_TALLY_END_SEC) return "tallying";
  return "confirmed";
}

export function formatContractMonthLabel(contractMonth: string): string {
  const match = /^\d{4}(0[1-9]|1[0-2])$/.exec(contractMonth);
  return match === null ? "" : `${Number(match[1])}월물`;
}

export function formatSignedContracts(contracts: number): string {
  const rounded = Math.round(contracts);
  if (rounded === 0) return "0계약";
  const prefix = rounded > 0 ? "+" : MINUS;
  return `${prefix}${formatCount(Math.abs(rounded))}계약`;
}

export const FUTURES_FLOW_PERIODS = ["today", "5", "20", "60"] as const;
export type FuturesFlowPeriod = (typeof FUTURES_FLOW_PERIODS)[number];

export const FUTURES_PERIOD_OPTIONS = FUTURES_FLOW_PERIODS.map((period) => ({
  value: period,
  label: PERIOD_LABEL[period],
}));

export function futuresPriceSpark(
  day: KstDate,
  points: readonly MarketOverviewIntradayPoint[],
  basePrice: number,
  width: number,
  height: number,
): Spark | null {
  const dayStart = Date.parse(`${day}T00:00:00+09:00`) / 1000;
  const priced = points.flatMap((point) => (point.futuresPrice === undefined ? [] : [{ at: point.at, value: point.futuresPrice }]));
  return seriesSparkOf(priced, dayStart + FUTURES_DAY_START_SEC, dayStart + FUTURES_TALLY_START_SEC, basePrice, width, height);
}

export function futuresNightSpark(
  night: MarketOverviewFuturesNight,
  width: number,
  height: number,
): Spark | null {
  const dayStart = Date.parse(`${night.sessionDay}T00:00:00+09:00`) / 1000;
  const priced = night.points.map((point) => ({ at: point.at, value: point.price }));
  return seriesSparkOf(
    priced,
    dayStart + FUTURES_NIGHT_START * 60,
    dayStart + FUTURES_NIGHT_END * 60,
    night.quote.basePrice,
    width,
    height,
    FUTURES_NIGHT_MAX_GAP_SEC,
  );
}

export interface FuturesFlowSnapshot {
  readonly foreignEok: number | null;
  readonly institutionEok: number | null;
  readonly individualEok: number | null;
  readonly foreignContracts: number | null;
  readonly institutionContracts: number | null;
  readonly individualContracts: number | null;
}

const EMPTY_FUTURES_FLOW: FuturesFlowSnapshot = {
  foreignEok: null,
  institutionEok: null,
  individualEok: null,
  foreignContracts: null,
  institutionContracts: null,
  individualContracts: null,
};

function lastDefined(
  points: readonly MarketOverviewIntradayPoint[],
  read: (point: MarketOverviewIntradayPoint) => number | undefined,
): number | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const value = read(points[index]!);
    if (value !== undefined) return value;
  }
  return null;
}

export function latestFuturesFlow(points: readonly MarketOverviewIntradayPoint[]): FuturesFlowSnapshot {
  if (points.length === 0) return EMPTY_FUTURES_FLOW;
  const ordered = points.toSorted((a, b) => a.at - b.at);
  return {
    foreignEok: lastDefined(ordered, (point) => point.futuresForeignEok),
    institutionEok: lastDefined(ordered, (point) => point.futuresInstitutionEok),
    individualEok: lastDefined(ordered, (point) => point.futuresIndividualEok),
    foreignContracts: lastDefined(ordered, (point) => point.futuresForeignContracts),
    institutionContracts: lastDefined(ordered, (point) => point.futuresInstitutionContracts),
    individualContracts: lastDefined(ordered, (point) => point.futuresIndividualContracts),
  };
}

function sumContracts(
  days: readonly MarketOverviewFuturesDay[],
  read: (day: MarketOverviewFuturesDay) => number | undefined,
): number | null {
  let total = 0;
  for (const day of days) {
    const value = read(day);
    if (value === undefined) return null;
    total += value;
  }
  return total;
}

export function sumFuturesPeriodFlow(days: readonly MarketOverviewFuturesDay[]): FuturesFlowSnapshot {
  if (days.length === 0) return EMPTY_FUTURES_FLOW;
  return {
    foreignEok: days.reduce((total, day) => total + day.foreignEok, 0),
    institutionEok: days.reduce((total, day) => total + day.institutionEok, 0),
    individualEok: days.reduce((total, day) => total + day.individualEok, 0),
    foreignContracts: sumContracts(days, (day) => day.foreignContracts),
    institutionContracts: sumContracts(days, (day) => day.institutionContracts),
    individualContracts: sumContracts(days, (day) => day.individualContracts),
  };
}

export function formatLedgerCoverage(coverageDays: number, period: Exclude<FuturesFlowPeriod, "today">): string {
  return `${coverageDays}/${PERIOD_DAYS[period]}일`;
}
