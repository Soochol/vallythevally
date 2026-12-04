import type { MarketOverviewFuturesFlow } from "../../api/generated/MarketOverviewFuturesFlow";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import { MINUS } from "../../lib/format";
import { signedEok } from "./marketFormat";

export const FUTURES_SUBJECTS = ["individual", "foreign", "institution"] as const;
export type FuturesSubject = (typeof FUTURES_SUBJECTS)[number];
export type FuturesUnit = "eok" | "contracts";

export interface FuturesTotals {
  eok: Record<FuturesSubject, number | null>;
  contracts: Record<FuturesSubject, number | null>;
  coverageDays: number;
  targetDays: number;
  hasContracts: boolean;
}

export interface SyncVerdict {
  state: "sync" | "split" | "none";
  deltaFuturesEok: number | null;
  deltaProgramEok: number | null;
  label: string;
}

const whole = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const MIN_SYNC_POINTS = 20;
const MIN_FUTURES_DELTA_EOK = 20;
const MIN_PROGRAM_DELTA_EOK = 10;

export function futuresTotals(flow: MarketOverviewFuturesFlow | null, targetDays: number): FuturesTotals {
  if (flow === null || flow.days.length === 0) {
    return {
      eok: { individual: null, foreign: null, institution: null },
      contracts: { individual: null, foreign: null, institution: null },
      coverageDays: flow?.coverageDays ?? 0,
      targetDays,
      hasContracts: false,
    };
  }
  const eok = { individual: 0, foreign: 0, institution: 0 };
  let hasContracts = true;
  const contracts = { individual: 0, foreign: 0, institution: 0 };
  for (const day of flow.days) {
    eok.individual += day.individualEok;
    eok.foreign += day.foreignEok;
    eok.institution += day.institutionEok;
    if (
      day.individualContracts === undefined ||
      day.foreignContracts === undefined ||
      day.institutionContracts === undefined
    ) {
      hasContracts = false;
    } else if (hasContracts) {
      contracts.individual += day.individualContracts;
      contracts.foreign += day.foreignContracts;
      contracts.institution += day.institutionContracts;
    }
  }
  return {
    eok,
    contracts: hasContracts ? contracts : { individual: null, foreign: null, institution: null },
    coverageDays: flow.coverageDays,
    targetDays,
    hasContracts,
  };
}

export function syncVerdict(points: readonly MarketOverviewIntradayPoint[], windowMinutes = 30): SyncVerdict {
  const matched = points
    .filter((point) => point.programEok !== null && point.futuresForeignEok !== undefined)
    .toSorted((a, b) => a.at - b.at);
  if (matched.length < MIN_SYNC_POINTS) {
    return { state: "none", deltaFuturesEok: null, deltaProgramEok: null, label: "동조 판단 표본 부족" };
  }
  const latest = matched.at(-1)!;
  const cutoff = latest.at - windowMinutes * 60;
  const candidate = matched.find((point) => point.at >= cutoff) ?? matched[0]!;
  const anchor = candidate.at === latest.at ? matched[0]! : candidate;
  const deltaFuturesEok = latest.futuresForeignEok! - anchor.futuresForeignEok!;
  const deltaProgramEok = latest.programEok! - anchor.programEok!;
  const sameDirection =
    Math.sign(deltaFuturesEok) === Math.sign(deltaProgramEok) &&
    Math.abs(deltaFuturesEok) > MIN_FUTURES_DELTA_EOK &&
    Math.abs(deltaProgramEok) > MIN_PROGRAM_DELTA_EOK;
  const state = sameDirection ? "sync" : "split";
  const prefix = sameDirection ? `최근 ${windowMinutes}분 동조` : `최근 ${windowMinutes}분 괴리`;
  return {
    state,
    deltaFuturesEok,
    deltaProgramEok,
    label: `${prefix} · 선물 ${signedEok(deltaFuturesEok)} / 프로그램 ${signedEok(deltaProgramEok)}`,
  };
}

export function signedContracts(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const rounded = Math.round(value);
  const sign = rounded > 0 ? "+" : rounded < 0 ? MINUS : "";
  return `${sign}${whole.format(Math.abs(rounded))}계약`;
}

export function hasIntradayFutures(points: readonly MarketOverviewIntradayPoint[]): boolean {
  return points.some((point) => point.futuresForeignEok !== undefined);
}
