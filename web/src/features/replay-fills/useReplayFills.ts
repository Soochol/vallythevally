import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { serverNow, useServerClock } from "../../api/serverClock";
import type { Broker } from "../../api/generated/Broker";
import type { OrderEvent } from "../../api/generated/contract/OrderEvent";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import { inLane } from "../../journal/historyLane";
import { normalizeDay } from "../../journal/historyPlan";
import { traceOpeningPosition } from "../../journal/openingPosition";
import { type FillClock, fillClockOf, fillsOfSymbol, fillsThrough, positionAfter, type ReplayFill, type ReplayHolding } from "../../journal/replayFills";
import { eventsOfSymbol, replayFillsOf, servesOrderEvents } from "../../journal/replayOrders";
import { settleTodayOpen, type TodayOpen } from "../../journal/todayOpen";
import { fetchTradingExecutionHistory, tradingExecutionHistoryQuery } from "../../journal/tradingApi";
import { kstDateOf } from "../../lib/time";
import { isIndexCode } from "../../lib/symbol";
import { ordersRuntime } from "../../orders/start";
import { fetchOrderEvents } from "../order/orderApi";
import { orderExecutionsQuery } from "../order/orderExecutionsQuery";
import { orderEventsQueryKey } from "../order/orderQueryKeys";
import { useIsPhoneSurface } from "../surface/surfacePort";

export interface FillAccount {
  readonly ref: string;
  readonly broker: Broker;
}

export interface ReplayMoment {
  readonly date: string;
  readonly today: string;
  readonly secondOfDay: number;
}

export type HeldNow =
  | { readonly kind: "loading" | "failed" }
  | { readonly kind: "held"; readonly quantity: number; readonly updatedAt: number };

export interface ReplayDayFills {
  readonly fills: readonly ReplayFill[];
  readonly clock: FillClock;
}

const NO_FILLS: readonly ReplayFill[] = [];
const NO_EXECUTIONS: readonly TradingExecution[] = [];
const TODAY_ORDER_EVENTS_MS = 30_000;
const LOADING: ReplayHolding = { kind: "loading" };
const HISTORY_FAILED: ReplayHolding = { kind: "unknown", reason: "history_failed" };
const BALANCE_FAILED: ReplayHolding = { kind: "unknown", reason: "balance_failed" };
const HISTORY_CUT: ReplayHolding = { kind: "unknown", reason: "history_cut" };

type DayExecutions =
  | { readonly status: "loading" | "failed" | "cut" }
  | { readonly status: "ready"; readonly executions: readonly TradingExecution[] };

const DAY_LOADING: DayExecutions = { status: "loading" };
const DAY_FAILED: DayExecutions = { status: "failed" };
const DAY_CUT: DayExecutions = { status: "cut" };

function useAskable(code: SymbolCode, account: FillAccount | null): boolean {
  const phone = useIsPhoneSurface();
  return !phone && account !== null && ordersRuntime() !== null && !isIndexCode(code);
}

export function useTodayKst(): string {
  const origin = useServerClock((state) => state.serverTimeOrigin);
  return kstDateOf(Math.floor(serverNow(origin) / 1000));
}

function sameFills(a: readonly ReplayFill[], b: readonly ReplayFill[]): boolean {
  return a === b || (a.length === b.length && a.every((fill, i) => fill.side === b[i]!.side && fill.price === b[i]!.price && fill.quantity === b[i]!.quantity && fill.secondOfDay === b[i]!.secondOfDay));
}

function useStableFills(next: readonly ReplayFill[]): readonly ReplayFill[] {
  const kept = useRef(NO_FILLS);
  if (!sameFills(kept.current, next)) kept.current = next;
  return kept.current;
}

function useTodayExecutions(account: FillAccount | null, enabled: boolean) {
  const client = useQueryClient();
  return useQuery({ ...orderExecutionsQuery(client, account?.ref ?? null), enabled });
}

function useDayExecutions(date: string | null, today: string, account: FillAccount | null, enabled: boolean): DayExecutions {
  const day = date === null ? "" : normalizeDay(date);
  const isToday = date !== null && day === normalizeDay(today);
  const todayQuery = useTodayExecutions(account, enabled && isToday);
  const pastQuery = useQuery(tradingExecutionHistoryQuery(account?.ref ?? null, [day, day], enabled && date !== null && !isToday));
  const failed = isToday ? todayQuery.isLoadingError : pastQuery.isLoadingError;
  const past = pastQuery.data;
  const todayExecutions = todayQuery.data?.executions;
  return useMemo((): DayExecutions => {
    if (!enabled || date === null) return DAY_LOADING;
    if (failed) return DAY_FAILED;
    if (isToday) return todayExecutions === undefined ? DAY_LOADING : { status: "ready", executions: todayExecutions };
    if (past === undefined) return DAY_LOADING;
    if (past.past.kind === "cut") return DAY_CUT;
    const found = past.history.days.find((entry) => normalizeDay(entry.day) === day);
    return { status: "ready", executions: found?.executions ?? NO_EXECUTIONS };
  }, [enabled, date, day, isToday, failed, todayExecutions, past]);
}

function useDayOrderEvents(code: SymbolCode, date: string | null, today: string, account: FillAccount | null, enabled: boolean): readonly OrderEvent[] | null {
  const day = date === null ? "" : normalizeDay(date);
  const isToday = date !== null && day === normalizeDay(today);
  const ref = account?.ref ?? null;
  const served = enabled && date !== null && account !== null && servesOrderEvents(account.broker);
  const query = useQuery({
    queryKey: orderEventsQueryKey(ref, day),
    queryFn: () => fetchOrderEvents(ref, day),
    enabled: served,
    staleTime: isToday ? TODAY_ORDER_EVENTS_MS : Number.POSITIVE_INFINITY,
    refetchInterval: isToday ? TODAY_ORDER_EVENTS_MS : false,
    retry: false,
  });
  const events = served ? query.data : undefined;
  return useMemo(() => (events === undefined ? null : eventsOfSymbol(events, code)), [events, code]);
}

function useFillsOf(day: DayExecutions, code: SymbolCode, events: readonly OrderEvent[] | null): readonly ReplayFill[] {
  const executions = day.status === "ready" ? day.executions : undefined;
  const fills = useMemo(() => replayFillsOf(events, executions === undefined ? null : fillsOfSymbol(executions, code)), [events, executions, code]);
  return useStableFills(fills);
}

export function useReplayDayOrderEvents(code: SymbolCode, date: string | null, account: FillAccount | null): readonly OrderEvent[] | null {
  const askable = useAskable(code, account);
  const today = useTodayKst();
  return useDayOrderEvents(code, date, today, account, askable && date !== null);
}

export function useReplayDayFills(code: SymbolCode, date: string | null, account: FillAccount | null): ReplayDayFills {
  const askable = useAskable(code, account);
  const today = useTodayKst();
  const day = useDayExecutions(date, today, account, askable && date !== null);
  const fills = useFillsOf(day, code, useDayOrderEvents(code, date, today, account, askable && date !== null));
  const clock = account === null ? "fill" : fillClockOf(account.broker);
  return useMemo(() => ({ fills, clock }), [fills, clock]);
}

function netBought(fills: readonly ReplayFill[]): number {
  return fills.reduce((net, fill) => net + (fill.side === "buy" ? fill.quantity : -fill.quantity), 0);
}

function useTodayOpen(code: SymbolCode, ref: string, heldNow: HeldNow, fills: readonly ReplayFill[] | null, fillsAt: number): number | null {
  const today = useTodayKst();
  const settled = useRef<TodayOpen | null>(null);
  if (heldNow.kind !== "held" || fills === null) return null;
  settled.current = settleTodayOpen(settled.current, { scope: `${ref}|${code}|${today}`, quantity: heldNow.quantity - netBought(fills), balanceAt: heldNow.updatedAt, fillsAt });
  return settled.current.quantity;
}

export function useReplayHolding(code: SymbolCode, moment: ReplayMoment | null, account: FillAccount | null, heldNow: HeldNow): ReplayHolding | null {
  const askable = useAskable(code, account) && moment !== null;
  const date = moment?.date ?? null;
  const today = moment?.today ?? "";
  const day = useDayExecutions(date, today, account, askable);
  const dayFills = useFillsOf(day, code, useDayOrderEvents(code, date, today, account, askable));
  const todayQuery = useTodayExecutions(account, askable);
  const todayExecutions = todayQuery.data?.executions;
  const todayFills = useMemo(() => (todayExecutions === undefined ? null : fillsOfSymbol(todayExecutions, code)), [todayExecutions, code]);
  const ref = account?.ref ?? "";
  const quantityAtTodayOpen = useTodayOpen(code, ref, heldNow, todayFills, todayQuery.dataUpdatedAt);
  const trace = useQuery({
    queryKey: ["trading-opening", ref, code, date, today, quantityAtTodayOpen],
    queryFn: ({ signal }) =>
      traceOpeningPosition({
        code,
        day: date!,
        today,
        quantityAtTodayOpen: quantityAtTodayOpen!,
        fetchDays: (from, to) => inLane(ref, signal, () => fetchTradingExecutionHistory(ref, [from, to], signal)),
        signal,
      }),
    enabled: askable && day.status === "ready" && quantityAtTodayOpen !== null,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 10 * 60 * 1000,
    placeholderData: (previous, previousQuery) => {
      const key = previousQuery?.queryKey;
      return key !== undefined && key[1] === ref && key[2] === code && key[3] === date ? previous : undefined;
    },
  });

  const base = ((): ReplayHolding | null => {
    if (!askable) return null;
    if (heldNow.kind === "failed") return BALANCE_FAILED;
    if (heldNow.kind === "loading") return LOADING;
    if (day.status === "failed" || todayQuery.isLoadingError || trace.isLoadingError) return HISTORY_FAILED;
    if (day.status === "cut") return HISTORY_CUT;
    if (day.status === "loading" || todayFills === null || trace.data === undefined) return LOADING;
    return trace.data;
  })();
  const through = fillsThrough(dayFills, moment?.secondOfDay ?? 0).length;
  return useMemo(() => {
    if (base === null || base.kind !== "known") return base;
    return positionAfter(base, dayFills.slice(0, through));
  }, [base, dayFills, through]);
}
