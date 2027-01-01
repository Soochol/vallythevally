import type { ExcludeKind } from "../../api/generated/ExcludeKind";
import type { KstDate } from "../../api/generated/KstDate";
import type { SimilarDirectionFilter } from "../../api/generated/SimilarDirectionFilter";
import type { SimilarLastRef } from "../../api/generated/SimilarLastRef";
import type { SimilarPeriodFilter } from "../../api/generated/SimilarPeriodFilter";
import type { SimilarScopeFilter } from "../../api/generated/SimilarScopeFilter";
import type { SimilarSlopeFilter } from "../../api/generated/SimilarSlopeFilter";
import type { SimilarVolumeFilter } from "../../api/generated/SimilarVolumeFilter";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";
import { parseKstDate } from "../../lib/kstDate";
import { isBoolean, isRecord, oneOf, type Check } from "../../lib/shape";
import { isStockCode } from "../../lib/symbol";

const isValidKstDate = (v: unknown): v is KstDate => typeof v === "string" && parseKstDate(v) !== null;

const vol = oneOf({ off: true, similar: true, spike: true } satisfies Record<SimilarVolumeFilter, true>);
const slope = oneOf({ off: true, same: true } satisfies Record<SimilarSlopeFilter, true>);
const dir = oneOf({ all: true, most: true, any: true } satisfies Record<SimilarDirectionFilter, true>);
const period = oneOf({ "1y": true, "2y": true, "3y": true, "5y": true } satisfies Record<SimilarPeriodFilter, true>);
const LEGACY_PERIODS: Readonly<Record<string, SimilarPeriodFilter>> = { all: "5y", "6m": "1y" };
const scope = oneOf({ all: true, market: true, self: true } satisfies Record<SimilarScopeFilter, true>);

const stockKind = oneOf({ etf: true, etn: true, preferred: true, spac: true, reit: true, infrastructure: true, mutual_fund: true } satisfies Partial<Record<ExcludeKind, true>>);
const exclude: Check = (v) => v === undefined || (Array.isArray(v) && v.every(stockKind));

const FILTER_FIELDS: { [K in keyof SimilarWindowFilters]-?: Check } = {
  align: isBoolean,
  pos: isBoolean,
  dtw: isBoolean,
  vol,
  slope,
  slope60: isBoolean,
  barPosition: isBoolean,
  dir,
  period,
  scope,
  sameDates: (v) => v === undefined || isBoolean(v),
  exclude,
};

export function isSimilarLastRef(v: unknown): v is SimilarLastRef {
  return isRecord(v) && isStockCode(v.code) && isValidKstDate(v.start) && isValidKstDate(v.end) && v.start <= v.end;
}

export function isSimilarWindowFilters(v: unknown): v is SimilarWindowFilters {
  if (!isRecord(v)) return false;
  return Object.entries(FILTER_FIELDS).every(([field, check]) => check(v[field]));
}

export function readSimilarWindowFilters(v: unknown): SimilarWindowFilters | null {
  if (!isRecord(v)) return null;
  const legacy = typeof v.period === "string" ? LEGACY_PERIODS[v.period] : undefined;
  const upgraded = legacy ? { ...v, period: legacy } : v;
  return isSimilarWindowFilters(upgraded) ? upgraded : null;
}