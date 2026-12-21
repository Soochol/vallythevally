import type { KstDate } from "../../api/generated/KstDate";
import type { MarketOverviewFuturesDay } from "../../api/generated/MarketOverviewFuturesDay";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import { MINUS } from "../../lib/format";
import {
  FUTURES_DAY_START_SEC,
  FUTURES_TALLY_END_SEC,
  FUTURES_TALLY_START_SEC,
  OBSERVATION_ROLLOVER_SEC,
} from "../../lib/intradayTimeAxis";
import { DAY_SECONDS, KST_OFFSET_SECONDS } from "../../lib/kst";
import { PERIOD_DAYS, PERIOD_LABEL } from "./flowPeriod";
import { seriesSparkOf, type Spark } from "./indexSpark";
import { formatCount } from "./marketFormat";

export type FuturesFlowStatus = "provisional" | "tallying" | "confirmed";

export const FUTURES_FLOW_STATUS_LABEL: Record<FuturesFlowStatus, string> = {
  provisional: "잠정",
  tallying: "집계 중",
  confirmed: "확정",
};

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
