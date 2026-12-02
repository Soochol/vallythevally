import type { SimilarDirectionFilter } from "../../api/generated/SimilarDirectionFilter";
import type { SimilarLastRef } from "../../api/generated/SimilarLastRef";
import type { SimilarPeriodFilter } from "../../api/generated/SimilarPeriodFilter";
import type { SimilarScopeFilter } from "../../api/generated/SimilarScopeFilter";
import type { SimilarSlopeFilter } from "../../api/generated/SimilarSlopeFilter";
import type { SimilarVolumeFilter } from "../../api/generated/SimilarVolumeFilter";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";
import { isStockCode } from "../../lib/symbol";

type Check = (value: unknown) => boolean;

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isBoolean: Check = (x) => typeof x === "boolean";
const oneOf =
  (allowed: Readonly<Record<string, true>>): Check =>
  (x) =>
    typeof x === "string" && Object.hasOwn(allowed, x);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidIsoDate(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = ISO_DATE.exec(v);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

const vol = oneOf({ off: true, similar: true, spike: true } satisfies Record<SimilarVolumeFilter, true>);
const slope = oneOf({ off: true, same: true } satisfies Record<SimilarSlopeFilter, true>);
const dir = oneOf({ all: true, most: true, any: true } satisfies Record<SimilarDirectionFilter, true>);
const period = oneOf({ all: true, "3y": true, "1y": true, "6m": true } satisfies Record<SimilarPeriodFilter, true>);
const scope = oneOf({ all: true, market: true, self: true } satisfies Record<SimilarScopeFilter, true>);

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
};

export function isSimilarLastRef(v: unknown): v is SimilarLastRef {
  return isRecord(v) && isStockCode(v.code) && isValidIsoDate(v.start) && isValidIsoDate(v.end) && v.start <= v.end;
}

export function isSimilarWindowFilters(v: unknown): v is SimilarWindowFilters {
  if (!isRecord(v)) return false;
  return Object.entries(FILTER_FIELDS).every(([field, check]) => check(v[field]));
}
