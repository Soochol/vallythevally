import type { TradingExecution } from "../api/generated/TradingExecution";
import type { TradingExecutionDay } from "../api/generated/TradingExecutionDay";
import { ApiRequestError } from "../api/http";
import type { ExecutionHistory, PastCoverage } from "../api/trading";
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
const WEEKDAYS_PER_VISIT = 20;
const BOUNDARY_SEARCH_WEEKDAYS = 400;

export interface KnownCut {
  readonly today: string;
  readonly before: string;
}

export interface PublicHistoryDeps {
  readonly fetchFromRuntime: (accountRef: string, range: readonly [string, string]) => Promise<ExecutionHistory>;
  readonly defaultAccountRef: () => Promise<string>;
  readonly cache: JournalHistoryStore;
  readonly accountId: () => string;
  readonly todayKst: () => string;
  readonly yieldLowPriority?: () => Promise<void>;
  readonly knownCuts?: Map<string, KnownCut>;
}

interface HistoryPiece {
  readonly covered: readonly [string, string];
  readonly ask: readonly [string, string] | null;
}

const sessionCuts = new Map<string, KnownCut>();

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

const answersOneDayPerCall = (accountRef: string): boolean => !accountRef.startsWith("kis:");

function oneWeekdayPiecesNewestFirst([from, to]: readonly [string, string]): readonly HistoryPiece[] {
  const pieces: HistoryPiece[] = [];
  let end = to;
  let weekday: string | null = null;
  for (let day = to; day >= from; day = addDays(day, -1)) {
    if (!isWeekday(day)) continue;
    if (weekday !== null) {
      pieces.push({ covered: [addDays(day, 1), end], ask: [weekday, weekday] });
      end = day;
    }
    weekday = day;
  }
  pieces.push({ covered: [from, end], ask: weekday === null ? null : [weekday, weekday] });
  return pieces;
}

function piecesNewestFirst(range: readonly [string, string], accountRef: string): readonly HistoryPiece[] {
  return answersOneDayPerCall(accountRef) ? oneWeekdayPiecesNewestFirst(range) : [{ covered: range, ask: range }];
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

function notConnected(): ApiRequestError {
  return new ApiRequestError("not_prepared", "지금 체결 내역을 받지 못합니다. 잠시 뒤 다시 시도하세요", { reason: "not_connected" });
}

function connectedOrders() {
  const runtime = gatewayRuntime();
  if (runtime === null) throw notConnected();
  return runtime.orders;
}

function defaultDeps(): PublicHistoryDeps {
  return {
    fetchFromRuntime: async (accountRef, range) => connectedOrders().executionHistory(accountRef, range),
    defaultAccountRef: async () => {
      const { accountRef } = await connectedOrders().status();
      if (accountRef === null) throw notConnected();
      return accountRef;
    },
    cache: journalHistoryCache(),
    accountId: currentSignedInAccountId,
    todayKst: kstToday,
    yieldLowPriority: lowPriorityPause,
    knownCuts: sessionCuts,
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
  requestedAccountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
): Promise<ExecutionHistory> {
  const accountRef = requestedAccountRef !== null && requestedAccountRef !== "" ? requestedAccountRef : await deps.defaultAccountRef();
  const fallbackToday = deps.todayKst();
  const effectiveFrom = range !== null ? normalizeDay(range[0]) : addDays(fallbackToday, -(ALL_LOOKBACK_DAYS - 1));
  let effectiveTo = range !== null ? normalizeDay(range[1]) : fallbackToday;
  const clampedTo = effectiveTo < fallbackToday ? effectiveTo : fallbackToday;
  const allDays = enumerateDays(effectiveFrom, clampedTo);
  const confirmedCandidates = allDays.filter((day) => isConfirmedDay(day, fallbackToday));
  const accountId = deps.accountId();
  const opaqueRef = await opaqueAccountRef(accountRef);

  const cachedMap =
    confirmedCandidates.length > 0
      ? await deps.cache.getMany(accountId, opaqueRef, confirmedCandidates)
      : new Map<string, readonly TradingExecution[]>();

  const merged = new Map<string, readonly TradingExecution[]>(cachedMap);
  const pieces: HistoryPiece[] = contiguousUncachedRanges(allDays, new Set(cachedMap.keys())).flatMap((uncached) => piecesNewestFirst(uncached, accountRef));

  let resolvedAccountRef = accountRef;
  let resolvedToday = fallbackToday;

  const take = async ({ covered, ask }: HistoryPiece): Promise<PastCoverage> => {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const response = ask === null ? null : await deps.fetchFromRuntime(accountRef, ask);
    if (response !== null && response.history.accountRef !== "") resolvedAccountRef = response.history.accountRef;
    if (response !== null && response.history.today !== "") resolvedToday = normalizeDay(response.history.today);
    if (range === null && resolvedToday > effectiveTo) effectiveTo = resolvedToday;
    const past: PastCoverage = response?.past ?? { kind: "full" };
    const keyRef = await opaqueAccountRef(resolvedAccountRef);

    const returnedDays = new Set<string>();
    const batchToCache: ConfirmedDayBatchEntry[] = [];
    for (const entry of response?.history.days ?? []) {
      const day = normalizeDay(entry.day);
      returnedDays.add(day);
      merged.set(day, entry.executions);
      if (isConfirmedDay(day, resolvedToday)) {
        batchToCache.push({ day, executions: entry.executions });
      }
    }

    if (response === null || response.history.pendingDays === 0) {
      for (const day of enumerateDays(covered[0], covered[1])) {
        if (!returnedDays.has(day) && isConfirmedDay(day, resolvedToday) && (past.kind === "full" || day >= past.before)) {
          merged.set(day, []);
          batchToCache.push({ day, executions: [] });
        }
      }
    }

    if (batchToCache.length > 0) {
      await writeConfirmedBatch(deps.cache, accountId, keyRef, batchToCache, resolvedToday);
    }
    return past;
  };

  let servedFloor: string | undefined;

  const oldestServedAfter = async (refused: string): Promise<string> => {
    const knownServed = [...cachedMap.keys(), servedFloor ?? resolvedToday].filter((day) => day > refused && isWeekday(day)).sort()[0] ?? resolvedToday;
    const between = enumerateDays(addDays(refused, 1), addDays(knownServed, -1)).filter(isWeekday);
    const candidates = between.slice(-BOUNDARY_SEARCH_WEEKDAYS);
    let low = 0;
    let high = candidates.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const day = candidates[middle]!;
      await deps.yieldLowPriority?.();
      if ((await take({ covered: [day, day], ask: [day, day] })).kind === "cut") low = middle + 1;
      else high = middle;
    }
    if (low === 0 && candidates.length < between.length) return addDays(refused, 1);
    return candidates[low] ?? knownServed;
  };

  const knownCut = deps.knownCuts?.get(opaqueRef);
  let cutBefore = knownCut?.today === fallbackToday ? knownCut.before : undefined;
  let clockSkewTailQueued = false;
  let askedWeekdays = 0;
  let pendingDays = 0;

  for (let i = 0; i < pieces.length; i += 1) {
    const piece = pieces[i]!;
    if (cutBefore !== undefined && (piece.ask ?? piece.covered)[1] < cutBefore) break;
    const weekdays = weekdayCount(piece.covered);
    if (askedWeekdays > 0 && askedWeekdays + weekdays > WEEKDAYS_PER_VISIT) {
      pendingDays = pieces.slice(i).reduce((total, rest) => total + weekdayCount(rest.covered), 0);
      break;
    }
    askedWeekdays += weekdays;
    if (i > 0 && deps.yieldLowPriority !== undefined) await deps.yieldLowPriority();
    const past = await take(piece);
    if (past.kind === "cut") {
      cutBefore = piece.ask !== null && answersOneDayPerCall(accountRef) ? await oldestServedAfter(piece.ask[1]) : past.before;
      deps.knownCuts?.set(opaqueRef, { today: fallbackToday, before: cutBefore });
    } else if (piece.ask !== null && (servedFloor === undefined || piece.ask[0] < servedFloor)) {
      servedFloor = piece.ask[0];
    }

    if (!clockSkewTailQueued && resolvedToday > clampedTo && effectiveTo > clampedTo) {
      const tailStart = addDays(clampedTo, 1);
      const tailEnd = resolvedToday < effectiveTo ? resolvedToday : effectiveTo;
      if (tailStart <= tailEnd) {
        clockSkewTailQueued = true;
        pieces.splice(i + 1, 0, ...piecesNewestFirst([tailStart, tailEnd], accountRef));
      }
    }
  }

  const days: TradingExecutionDay[] = [...merged.entries()]
    .filter(([day, executions]) => day >= effectiveFrom && day <= effectiveTo && executions.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, executions]) => ({ day, executions: [...executions] }));

  const missingBefore = cutBefore !== undefined && allDays.some((day) => day < cutBefore! && isWeekday(day) && !merged.has(day));

  return {
    history: { accountRef: resolvedAccountRef, today: resolvedToday, from: effectiveFrom, to: effectiveTo, days, pendingDays },
    past: missingBefore ? { kind: "cut", before: cutBefore! } : { kind: "full" },
  };
}

export function fetchPublicExecutionHistory(
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
): Promise<ExecutionHistory> {
  return fetchPublicExecutionHistoryWith(defaultDeps(), accountRef, range, signal);
}
