import type { TradingExecution } from "../api/generated/TradingExecution";
import type { TradingExecutionDay } from "../api/generated/TradingExecutionDay";
import { ApiRequestError } from "../api/http";
import type { ExecutionHistory } from "../api/trading";
import { gatewayRuntime } from "../gateway/start";
import { useAccountStore } from "../stores/account";
import {
  ANONYMOUS_ACCOUNT_BUCKET,
  isConfirmedDay,
  journalHistoryCache,
  MAX_CACHED_DAYS_PER_ACCOUNT,
  type ConfirmedDayBatchEntry,
  type JournalHistoryStore,
} from "./historyCache";
import { opaqueAccountRef } from "./opaqueAccount";

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;
const ALL_LOOKBACK_DAYS = MAX_CACHED_DAYS_PER_ACCOUNT;
const WEEKDAYS_PER_PIECE = 5;
const WEEKDAYS_PER_VISIT = 20;

export interface PublicHistoryDeps {
  readonly fetchFromRuntime: (accountRef: string | null, range: readonly [string, string] | null) => Promise<ExecutionHistory>;
  readonly cache: JournalHistoryStore;
  readonly accountId: () => string;
  readonly todayKst: () => string;
  readonly yieldLowPriority?: () => Promise<void>;
}

function kstToday(): string {
  return new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

function enumerateDays(from: string, to: string): string[] {
  if (from === "" || to === "" || from > to) return [];
  const out: string[] = [];
  for (let current = from; current <= to; current = addDays(current, 1)) {
    out.push(current);
  }
  return out;
}

function normalizeDay(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits.length === 8 ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : raw;
}

export function contiguousUncachedRanges(days: readonly string[], cached: ReadonlySet<string>): readonly (readonly [string, string])[] {
  const ranges: (readonly [string, string])[] = [];
  let start: string | null = null;
  let prev: string | null = null;
  for (const day of days) {
    if (cached.has(day)) {
      if (start !== null && prev !== null) {
        ranges.push([start, prev]);
        start = null;
        prev = null;
      }
      continue;
    }
    if (start === null) start = day;
    prev = day;
  }
  if (start !== null && prev !== null) ranges.push([start, prev]);
  return ranges.reverse();
}

function isWeekday(day: string): boolean {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

function weekdayCount([from, to]: readonly [string, string]): number {
  return enumerateDays(from, to).filter(isWeekday).length;
}

export function weekdayPiecesNewestFirst([from, to]: readonly [string, string]): readonly (readonly [string, string])[] {
  const pieces: (readonly [string, string])[] = [];
  let end = to;
  let weekdays = 0;
  for (let day = to; day >= from; day = addDays(day, -1)) {
    if (!isWeekday(day)) continue;
    if (weekdays === WEEKDAYS_PER_PIECE) {
      pieces.push([addDays(day, 1), end]);
      end = day;
      weekdays = 0;
    }
    weekdays += 1;
  }
  pieces.push([from, end]);
  return pieces;
}

function lowPriorityPause(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function currentSignedInAccountId(): string {
  const status = useAccountStore.getState().status;
  return status?.state === "signed_in" && status.accountId !== "" ? status.accountId : ANONYMOUS_ACCOUNT_BUCKET;
}

function defaultDeps(): PublicHistoryDeps {
  return {
    fetchFromRuntime: (accountRef, range) => {
      const runtime = gatewayRuntime();
      if (runtime === null) {
        return Promise.reject(new ApiRequestError("not_prepared", "지금 체결 내역을 받지 못합니다. 잠시 뒤 다시 시도하세요", { reason: "not_connected" }));
      }
      return runtime.orders.executionHistory(accountRef, range);
    },
    cache: journalHistoryCache(),
    accountId: currentSignedInAccountId,
    todayKst: kstToday,
    yieldLowPriority: lowPriorityPause,
  };
}

async function writeConfirmedBatch(
  cache: JournalHistoryStore,
  accountId: string,
  keyRef: string,
  entries: readonly ConfirmedDayBatchEntry[],
  today: string,
): Promise<void> {
  if (entries.length === 0) return;
  if (cache.putConfirmedBatch !== undefined) {
    await cache.putConfirmedBatch(accountId, keyRef, entries, today);
    return;
  }
  for (const entry of entries) {
    await cache.putConfirmed(accountId, keyRef, entry.day, today, entry.executions);
  }
}

export async function fetchPublicExecutionHistoryWith(
  deps: PublicHistoryDeps,
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
): Promise<ExecutionHistory> {
  const fallbackToday = deps.todayKst();
  const effectiveFrom = range !== null ? normalizeDay(range[0]) : addDays(fallbackToday, -(ALL_LOOKBACK_DAYS - 1));
  let effectiveTo = range !== null ? normalizeDay(range[1]) : fallbackToday;
  const clampedTo = effectiveTo < fallbackToday ? effectiveTo : fallbackToday;
  const allDays = enumerateDays(effectiveFrom, clampedTo);
  const confirmedCandidates = allDays.filter((day) => isConfirmedDay(day, fallbackToday));
  const accountId = deps.accountId();
  const opaqueRef = accountRef !== null && accountRef !== "" ? await opaqueAccountRef(accountRef) : null;

  const cachedMap =
    opaqueRef !== null && confirmedCandidates.length > 0
      ? await deps.cache.getMany(accountId, opaqueRef, confirmedCandidates)
      : new Map<string, readonly TradingExecution[]>();

  const merged = new Map<string, readonly TradingExecution[]>(cachedMap);
  const pendingRanges: (readonly [string, string])[] = contiguousUncachedRanges(allDays, new Set(cachedMap.keys())).flatMap(weekdayPiecesNewestFirst);

  let resolvedAccountRef = accountRef ?? "";
  let resolvedToday = fallbackToday;
  let clockSkewTailQueued = false;
  let unavailableDays = 0;
  let unservedBefore: string | undefined;
  let askedWeekdays = 0;
  let pendingDays = 0;

  for (let i = 0; i < pendingRanges.length; i += 1) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const subRange = pendingRanges[i]!;
    if (unservedBefore !== undefined && subRange[1] < unservedBefore) break;
    if (unavailableDays > 0) {
      unavailableDays += enumerateDays(subRange[0], subRange[1]).length;
      continue;
    }
    const weekdays = weekdayCount(subRange);
    if (opaqueRef !== null && askedWeekdays > 0 && askedWeekdays + weekdays > WEEKDAYS_PER_VISIT) {
      pendingDays = pendingRanges.slice(i).reduce((total, range) => total + weekdayCount(range), 0);
      break;
    }
    askedWeekdays += weekdays;
    if (i > 0 && deps.yieldLowPriority !== undefined) await deps.yieldLowPriority();
    const response = await deps.fetchFromRuntime(accountRef, subRange);
    if (response.accountRef !== "") resolvedAccountRef = response.accountRef;
    if (response.today !== "") resolvedToday = normalizeDay(response.today);
    if (range === null && resolvedToday > effectiveTo) {
      effectiveTo = resolvedToday;
    }
    const keyRef = resolvedAccountRef !== "" ? await opaqueAccountRef(resolvedAccountRef) : opaqueRef;

    const returnedDays = new Set<string>();
    const batchToCache: ConfirmedDayBatchEntry[] = [];
    for (const entry of response.days) {
      const day = normalizeDay(entry.day);
      returnedDays.add(day);
      merged.set(day, entry.executions);
      if (keyRef !== null && isConfirmedDay(day, resolvedToday)) {
        batchToCache.push({ day, executions: entry.executions });
      }
    }

    const subRangeUnavailable = response.unavailableDays ?? 0;
    unavailableDays += subRangeUnavailable;
    const servedFrom = response.unservedBefore;
    unservedBefore = servedFrom ?? unservedBefore;

    if (keyRef !== null && response.pendingDays === 0 && subRangeUnavailable === 0) {
      for (const day of enumerateDays(subRange[0], subRange[1])) {
        if (!returnedDays.has(day) && isConfirmedDay(day, resolvedToday) && (servedFrom === undefined || day >= servedFrom)) {
          merged.set(day, []);
          batchToCache.push({ day, executions: [] });
        }
      }
    }

    if (keyRef !== null && batchToCache.length > 0) {
      await writeConfirmedBatch(deps.cache, accountId, keyRef, batchToCache, resolvedToday);
    }

    if (!clockSkewTailQueued && resolvedToday > clampedTo && effectiveTo > clampedTo) {
      const tailStart = addDays(clampedTo, 1);
      const tailEnd = resolvedToday < effectiveTo ? resolvedToday : effectiveTo;
      if (tailStart <= tailEnd) {
        clockSkewTailQueued = true;
        pendingRanges.splice(i + 1, 0, [tailStart, tailEnd]);
      }
    }
  }

  const days: TradingExecutionDay[] = [...merged.entries()]
    .filter(([day, executions]) => day >= effectiveFrom && day <= effectiveTo && executions.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, executions]) => ({ day, executions: [...executions] }));

  return {
    accountRef: resolvedAccountRef,
    today: resolvedToday,
    from: effectiveFrom,
    to: effectiveTo,
    days,
    pendingDays,
    unavailableDays,
    ...(unservedBefore === undefined ? {} : { unservedBefore }),
  };
}

export function fetchPublicExecutionHistory(
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
): Promise<ExecutionHistory> {
  return fetchPublicExecutionHistoryWith(defaultDeps(), accountRef, range, signal);
}
