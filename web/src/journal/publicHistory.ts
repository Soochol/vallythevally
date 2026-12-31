import type { TradingExecution } from "../api/generated/TradingExecution";
import type { TradingExecutionDay } from "../api/generated/TradingExecutionDay";
import { ApiRequestError } from "../api/http";
import type { BrokerExecutionHistory, BrokerPast, ExecutionHistory } from "../api/executionHistory";
import { ordersRuntime } from "../orders/start";
import { useAccountStore } from "../stores/account";
import { ANONYMOUS_ACCOUNT_BUCKET, isConfirmedDay, journalHistoryCache, type JournalHistoryStore } from "./historyCache";
import { createHistoryLedger } from "./historyLedger";
import { addDays, contiguousUncachedRanges, enumerateDays, isWeekday, MAX_CACHED_DAYS_PER_ACCOUNT, normalizeDay, piecesNewestFirst, weekdayCount, type HistoryPiece } from "./historyPlan";
import { opaqueAccountRef } from "./opaqueAccount";
import { findServedBoundary } from "./servedBoundary";

const KST_OFFSET_MS = 9 * 3_600_000;
const ALL_LOOKBACK_DAYS = MAX_CACHED_DAYS_PER_ACCOUNT;
const WEEKDAYS_PER_VISIT = 20;

export type AskedDays = "all" | readonly (readonly [from: string, to: string])[] | null;

const touches = ([from, to]: readonly [string, string], asked: AskedDays): boolean =>
  asked === "all" || (asked !== null && asked.some(([first, last]) => from <= last && to >= first));

export interface KnownCut {
  readonly today: string;
  readonly before: string;
}

export interface PublicHistoryDeps {
  readonly fetchFromRuntime: (accountRef: string, range: readonly [string, string]) => Promise<BrokerExecutionHistory>;
  readonly defaultAccountRef: () => Promise<string>;
  readonly cache: JournalHistoryStore;
  readonly accountId: () => string;
  readonly todayKst: () => string;
  readonly yieldLowPriority?: () => Promise<void>;
  readonly knownCuts?: Map<string, KnownCut>;
}

const sessionCuts = new Map<string, KnownCut>();

function kstToday(): string {
  return new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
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
  const runtime = ordersRuntime();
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

export async function fetchPublicExecutionHistoryWith(
  deps: PublicHistoryDeps,
  requestedAccountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
  onPartial?: (partial: ExecutionHistory) => void,
  wantedDay?: () => string | null,
  asked: AskedDays = "all",
): Promise<ExecutionHistory> {
  const clearCountAtStart = deps.cache.clearCount();
  const accountRef = requestedAccountRef !== null && requestedAccountRef !== "" ? requestedAccountRef : await deps.defaultAccountRef();
  const deviceToday = deps.todayKst();
  const from = range !== null ? normalizeDay(range[0]) : addDays(deviceToday, -(ALL_LOOKBACK_DAYS - 1));
  const requestedTo = range !== null ? normalizeDay(range[1]) : deviceToday;
  const clampedTo = requestedTo < deviceToday ? requestedTo : deviceToday;
  const allDays = enumerateDays(from, clampedTo);
  const confirmedCandidates = allDays.filter((day) => isConfirmedDay(day, deviceToday));
  const accountId = deps.accountId();
  const opaqueRef = await opaqueAccountRef(accountRef);
  const cached =
    confirmedCandidates.length > 0 ? await deps.cache.getMany(accountId, opaqueRef, confirmedCandidates) : new Map<string, readonly TradingExecution[]>();
  const ledger = createHistoryLedger(deps.cache, accountId, opaqueRef, deviceToday, cached, clearCountAtStart);
  const lastDay = (): string => (range === null && ledger.today() > requestedTo ? ledger.today() : requestedTo);

  const take = async ({ covered, ask }: HistoryPiece): Promise<BrokerPast> => {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return ledger.record(covered, ask === null ? null : await deps.fetchFromRuntime(accountRef, ask));
  };

  const pieces: HistoryPiece[] = contiguousUncachedRanges(allDays, new Set(cached.keys())).flatMap((uncached) => piecesNewestFirst(uncached, accountRef)).filter(({ covered }) => touches(covered, asked));
  const knownCut = deps.knownCuts?.get(opaqueRef);
  let cutBefore = knownCut?.today === deviceToday ? knownCut.before : undefined;
  let servedFloor: string | undefined;
  let clockSkewTailQueued = false;
  let askedWeekdays = 0;
  let pendingDays = 0;

  const weekdaysFrom = (index: number): number => pieces.slice(index).reduce((total, rest) => total + weekdayCount(rest.covered), 0);

  const answerWith = (waitingDays: number): ExecutionHistory => {
    const to = lastDay();
    const days: TradingExecutionDay[] = [...ledger.days.entries()]
      .filter(([day, executions]) => day >= from && day <= to && executions.length > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, executions]) => ({ day, executions: [...executions] }));

    const missingBefore = cutBefore !== undefined && allDays.some((day) => day < cutBefore! && isWeekday(day) && !ledger.days.has(day));

    return {
      history: { accountRef, today: ledger.today(), from, to, days, pendingDays: waitingDays },
      past: missingBefore ? { kind: "cut", before: cutBefore! } : { kind: "full" },
      missingDays: allDays.filter((day) => isWeekday(day) && !ledger.days.has(day) && (cutBefore === undefined || day >= cutBefore)),
    };
  };

  const firstServedAfter = (refused: string): Promise<string> => {
    const knownServed = [...cached.keys(), servedFloor ?? ledger.today()].filter((day) => day > refused && isWeekday(day)).sort()[0] ?? ledger.today();
    return findServedBoundary(refused, knownServed, async (day) => {
      await deps.yieldLowPriority?.();
      return (await take({ covered: [day, day], ask: [day, day] })).kind === "full";
    });
  };

  const bringWantedDayTo = (index: number): void => {
    const day = wantedDay?.() ?? null;
    if (day === null) return;
    const at = pieces.findIndex(({ covered }, order) => order > index && covered[0] <= day && day <= covered[1]);
    if (at > index) pieces.splice(index, 0, ...pieces.splice(at, 1));
  };

  for (let i = 0; i < pieces.length; i += 1) {
    bringWantedDayTo(i);
    const piece = pieces[i]!;
    if (cutBefore !== undefined && (piece.ask ?? piece.covered)[1] < cutBefore) continue;
    const weekdays = weekdayCount(piece.covered);
    if (askedWeekdays > 0 && askedWeekdays + weekdays > WEEKDAYS_PER_VISIT) {
      pendingDays = weekdaysFrom(i);
      break;
    }
    askedWeekdays += weekdays;
    const waitingDays = weekdaysFrom(i);
    if (waitingDays > 0 && !signal?.aborted) onPartial?.(answerWith(waitingDays));
    if (i > 0) await deps.yieldLowPriority?.();
    const past = await take(piece);
    if (past.kind !== "full") {
      cutBefore = past.kind === "served_from" ? past.day : await firstServedAfter(past.day);
      deps.knownCuts?.set(opaqueRef, { today: deviceToday, before: cutBefore });
    } else if (piece.ask !== null && (servedFloor === undefined || piece.ask[0] < servedFloor)) {
      servedFloor = piece.ask[0];
    }

    if (!clockSkewTailQueued && ledger.today() > clampedTo && lastDay() > clampedTo) {
      const tailStart = addDays(clampedTo, 1);
      const tailEnd = ledger.today() < lastDay() ? ledger.today() : lastDay();
      if (tailStart <= tailEnd) {
        clockSkewTailQueued = true;
        pieces.splice(i + 1, 0, ...piecesNewestFirst([tailStart, tailEnd], accountRef));
      }
    }
  }

  return answerWith(pendingDays);
}

export function fetchPublicExecutionHistory(
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
  onPartial?: (partial: ExecutionHistory) => void,
  wantedDay?: () => string | null,
  asked?: AskedDays,
): Promise<ExecutionHistory> {
  return fetchPublicExecutionHistoryWith(defaultDeps(), accountRef, range, signal, onPartial, wantedDay, asked);
}
