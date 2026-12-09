import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderCommands } from "../../api/generated/OrderCommands";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { Venue } from "../../api/generated/Venue";
import { invalidateOrdersOnStaleError, ORDERS_QUERY_KEY } from "../../api/system";
import { EXECUTION_FORENSICS_QUERY_KEY } from "../../api/trading";
import { type AmendBatch, type AmendBatchResult, type AmendOutcome, runAmendBatch, statusOfAmendBatch, statusOfAmendingAll, unansweredIdOf } from "./amendBatch";
import { actionInAccount, amendBatchAction, cancelAction, cancelBatchAction, modifyAction, orderLedger, placeAction, type Settlement } from "./commandLedger";
import { accountNumberText, type CurrentAccount, ORDER_LOCK_TEXT, webOrderLocked } from "./orderAccount";
import { cancelOrder, cancelOrdersAtPrice, fetchExecutions, fetchOpenOrders, modifyOrder, placeOrder, reconcileOrders } from "./orderApi";
import { refreshOrderQueries } from "./orderRefresh";
import { needsHighValueConfirm } from "./orderRules";
import { playOrderSound, primeOrderSound, signalOrderRejected, subscribeOrderFills } from "./orderSound";
import { type PendingDraft, pendingWrites } from "./pendingWrites";
import { isUnanswered, type OrderStatus, retryLabelOf, statusOfCanceling, statusOfCommand, statusOfFailure, statusOfFill, statusOfModifying, statusOfSending, withMargin } from "./statusText";
import { holdsOrders, settledKey, useUnresolvedStore } from "./unresolved";
import { AMEND_CANCEL_UNKNOWN_TEXT, UNRESOLVED_BAND_TEXT } from "./unresolvedText";

const OK_STATUS_MS = 4_000;

export const ORDER_QUERY_KEY = ["order"] as const;

const accountField = (ref: string | null): { account?: string } => (ref === null ? {} : { account: ref });

let placeSequence = 0;

export function statusOfAmendOrCancel(command: OrderCommand): OrderStatus {
  if (command.state === "unknown") return { tone: "warn", text: AMEND_CANCEL_UNKNOWN_TEXT };
  return statusOfCommand(command);
}

export function statusOfBatch(result: OrderCommands): OrderStatus {
  if (result.commands.length === 0) return { tone: "info", text: "취소할 주문이 없습니다" };
  const worst = result.commands.find((c) => c.state === "unknown") ?? result.commands.find((c) => c.state === "rejected") ?? result.commands[0]!;
  const done = result.commands.filter((c) => c.state === "accepted").length;
  if (worst.state === "accepted") return { tone: "ok", text: `취소 접수 · ${done}건` };
  if (worst.state === "unknown") {
    return { tone: "warn", text: done > 0 ? `${AMEND_CANCEL_UNKNOWN_TEXT} (접수 ${done}건)` : AMEND_CANCEL_UNKNOWN_TEXT };
  }
  const status = statusOfCommand(worst);
  return done > 0 ? { ...status, text: `${status.text} (접수 ${done}건)` } : status;
}

interface Plan<T> {
  readonly action: string;
  readonly symbolCode: string;
  readonly symbolName: string | null;
  readonly mark: Extract<PendingDraft, { readonly key: string }>;
  readonly alsoMarks?: readonly Extract<PendingDraft, { readonly key: string }>[];
  readonly starting: OrderStatus;
  readonly coalesce: boolean;
  call(id: string, report: (status: OrderStatus) => void): Promise<T>;
  describe(result: T): OrderStatus;
  settled(result: T): readonly PendingDraft[];
  unansweredIn?(result: T): string | null;
  onResult?(result: T): void;
}

interface StatusEntry {
  readonly status: OrderStatus;
  readonly symbolCode: string | null;
  readonly symbolName: string | null;
  readonly preserveAcrossScope?: boolean;
  readonly unansweredKey?: string;
}

const acceptedOrderNo = (command: OrderCommand): string | null => command.state === "accepted" ? command.orderNo : null;

const commandStalesOrders = (command: OrderCommand): boolean =>
  command.state === "rejected" && (command.reason === "account_changed" || command.reason === "orders_off");

export interface PlaceRequest {
  readonly side: OrderSide;
  readonly price: number;
  readonly quantity: number;
  readonly confirmHighValue: boolean;
  readonly listedWhenIn: number;
  readonly margin?: number;
}

export interface OrderWriteGuard {
  readonly blocked: boolean;
  readonly onBlocked: () => OrderStatus;
}

export interface OrderWrites {
  readonly status: OrderStatus | null;
  readonly queued: number;
  place(request: PlaceRequest): void;
  modifyAll(orders: readonly TradingOpenOrder[], price: number): void;
  amendAll(batch: AmendBatch): void;
  cancelOne(orderNo: string): void;
  cancelAtPrice(side: OrderSide, price: number): void;
  reconcile(): void;
  say(status: OrderStatus): void;
  dismiss(): void;
}

const openOrderOf = (orderNo: string, code: string, venue: Venue, side: OrderSide, price: number, quantity: number): TradingOpenOrder =>
  ({ orderNo, code, name: "", side, quantity, price, openQuantity: quantity, status: "접수", orderedAt: "", originalOrderNo: null, venue });

const amendKey = (orderNo: string): string => `amend|${orderNo}`;
const failedKey = (orderNo: string): string => `failed|${orderNo}`;

function amendedDrafts(code: string, order: TradingOpenOrder, price: number, newOrderNo: string | null): readonly PendingDraft[] {
  const replaced: PendingDraft = { kind: "gone", code, orderNo: order.orderNo };
  return newOrderNo === null ? [replaced] : [replaced, { kind: "placed", code, replaces: order.orderNo, order: openOrderOf(newOrderNo, code, order.venue, order.side, price, order.openQuantity) }];
}

export function useOrderWrites(
  account: CurrentAccount | null,
  code: string,
  venue: Venue,
  windowId: string,
  guard?: OrderWriteGuard,
  symbolName: string | null = null,
): OrderWrites {
  const queryClient = useQueryClient();
  const [statusEntry, setStatusEntry] = useState<StatusEntry | null>(null);
  const [queued, setQueued] = useState(0);
  const guardRef = useRef(guard);
  guardRef.current = guard;
  const rawStatus = statusEntry?.status ?? null;
  useEffect(() => {
    if (rawStatus?.tone !== "ok" && rawStatus?.fades !== true) return;
    const timer = setTimeout(() => setStatusEntry(null), OK_STATUS_MS);
    return () => clearTimeout(timer);
  }, [rawStatus]);
  const tail = useRef<Promise<void>>(Promise.resolve());
  const pendingCountRef = useRef(0);
  const needsInvalidateRef = useRef(false);
  const accountRef = account?.ref ?? null;
  const fenceHeld = useUnresolvedStore((state) => accountRef !== null && holdsOrders(state, accountRef));
  const prevFenceHeld = useRef(fenceHeld);
  useEffect(() => {
    const released = prevFenceHeld.current && !fenceHeld;
    prevFenceHeld.current = fenceHeld;
    if (!released) return;
    setStatusEntry((prev) => (prev?.status.text.includes(UNRESOLVED_BAND_TEXT) ? null : prev));
  }, [fenceHeld]);
  const unansweredKey = statusEntry?.unansweredKey ?? null;
  const unansweredSettled = useUnresolvedStore((state) => unansweredKey !== null && settledKey(state, unansweredKey));
  useEffect(() => {
    if (!unansweredSettled) return;
    setStatusEntry((prev) => (prev?.unansweredKey === unansweredKey ? null : prev));
  }, [unansweredSettled, unansweredKey]);
  const broker = account?.broker ?? "kiwoom";
  const accountText = accountNumberText(account?.brokerTag ?? null, account?.tail ?? null);
  const writeScope = `${account?.state ?? ""}|${accountRef ?? ""}`;
  const writeScopeRef = useRef(writeScope);
  writeScopeRef.current = writeScope;
  const [statusScope, setStatusScope] = useState(writeScope);
  if (statusScope !== writeScope) {
    setStatusScope(writeScope);
    setStatusEntry((prev) => (prev?.preserveAcrossScope ? prev : null));
  }
  const flushInvalidation = useCallback(() => {
    if (!needsInvalidateRef.current) return;
    needsInvalidateRef.current = false;
    refreshOrderQueries(queryClient, ORDER_QUERY_KEY);
    void queryClient.invalidateQueries({ queryKey: EXECUTION_FORENSICS_QUERY_KEY });
  }, [queryClient]);
  useEffect(() => () => {
    pendingWrites.clear({ owner: windowId, scope: writeScope });
    flushInvalidation();
  }, [windowId, writeScope, flushInvalidation]);

  const setForPlan = useCallback((plan: Pick<Plan<unknown>, "symbolCode" | "symbolName">, next: OrderStatus, preserveAcrossScope = false, unansweredKey?: string) => {
    setStatusEntry({ status: next, symbolCode: plan.symbolCode, symbolName: plan.symbolName, preserveAcrossScope, ...(unansweredKey === undefined ? {} : { unansweredKey }) });
  }, []);

  const locked = webOrderLocked(broker);
  const enqueue: <T>(plan: Plan<T>) => void = useCallback(<T,>(plan: Plan<T>) => {
    if (locked) {
      setStatusEntry({ status: { tone: "error", text: ORDER_LOCK_TEXT }, symbolCode: null, symbolName: null });
      return;
    }
    if (guardRef.current?.blocked) {
      setStatusEntry({ status: guardRef.current.onBlocked(), symbolCode: null, symbolName: null });
      return;
    }
    const callWriteScope = writeScopeRef.current;
    const ledgerKey = actionInAccount(plan.action, accountRef);
    const coalesced = plan.coalesce ? orderLedger.issue(ledgerKey) : null;
    if (coalesced && !coalesced.send) return;
    const commandId = coalesced?.id ?? orderLedger.issueEach(windowId, ledgerKey);
    setStatusEntry((prev) => (prev?.status.action ? null : prev));
    const marks = [plan.mark, ...(plan.alsoMarks ?? [])];
    for (const mark of marks) pendingWrites.begin({ ...mark, owner: windowId, scope: writeScope });
    const unmark = () => {
      for (const mark of marks) pendingWrites.resolve(mark.key, []);
    };
    pendingCountRef.current += 1;
    setQueued((n) => n + 1);
    tail.current = tail.current.then(async () => {
      if (guardRef.current?.blocked) {
        unmark();
        if (coalesced) orderLedger.settle(ledgerKey, "answered");
        else orderLedger.settleEach(windowId, ledgerKey, commandId, "answered");
        pendingCountRef.current -= 1;
        setQueued((n) => n - 1);
        if (pendingCountRef.current === 0) flushInvalidation();
        if (writeScopeRef.current === callWriteScope) {
          setStatusEntry({ status: guardRef.current.onBlocked(), symbolCode: null, symbolName: null });
        }
        return;
      }
      let settlement: Settlement = "answered";
      if (writeScopeRef.current === callWriteScope) {
        setForPlan(plan, plan.starting);
      }
      try {
        const result = await plan.call(commandId, (progress) => {
          if (writeScopeRef.current === callWriteScope) setForPlan(plan, progress);
        });
        plan.onResult?.(result);
        pendingWrites.resolve(plan.mark.key, plan.settled(result));
        const unansweredId = plan.unansweredIn?.(result) ?? null;
        if (unansweredId !== null) settlement = "unanswered";
        if (unansweredId !== null || writeScopeRef.current === callWriteScope) {
          setForPlan(plan, plan.describe(result), unansweredId !== null, unansweredId ?? undefined);
        }
      } catch (error) {
        invalidateOrdersOnStaleError(queryClient, error);
        const unanswered = isUnanswered(error);
        if (unanswered) settlement = "unanswered";
        if (unanswered || writeScopeRef.current === callWriteScope) {
          const retry = () => {
            setStatusEntry(null);
            enqueue(plan);
          };
          setForPlan(plan, statusOfFailure(error, retry, accountText), unanswered, unanswered ? commandId : undefined);
        }
      } finally {
        unmark();
        if (coalesced) orderLedger.settle(ledgerKey, settlement);
        else orderLedger.settleEach(windowId, ledgerKey, commandId, settlement);
        needsInvalidateRef.current = true;
        pendingCountRef.current -= 1;
        setQueued((n) => n - 1);
        if (pendingCountRef.current === 0) flushInvalidation();
      }
    });
  }, [queryClient, accountRef, accountText, windowId, writeScope, setForPlan, flushInvalidation, locked]);

  const place = useCallback((r: PlaceRequest) => {
    primeOrderSound();
    const action = placeAction(code, r.side, r.price, r.quantity, venue);
    enqueue<OrderCommand>({
      action,
      symbolCode: code,
      symbolName,
      coalesce: false,
      mark: { kind: "sending", key: `${action}|${++placeSequence}`, code, side: r.side, price: r.price, quantity: r.quantity, listedWhenIn: r.listedWhenIn },
      starting: statusOfSending(r.side, r.quantity, r.price),
      call: (commandId) => placeOrder({ ...accountField(accountRef), commandId, code, side: r.side, quantity: r.quantity, price: r.price, venue, confirmHighValue: r.confirmHighValue }),
      describe: (command) => withMargin(statusOfCommand(command), r.margin ?? 0),
      settled: (command) => {
        const orderNo = acceptedOrderNo(command);
        return orderNo === null ? [] : [{ kind: "placed", code, order: openOrderOf(orderNo, code, venue, r.side, r.price, r.quantity) }];
      },
      onResult: (command) => {
        if (command.state === "accepted") playOrderSound(r.side === "buy" ? "buy-accepted" : "sell-accepted");
        if (command.state === "rejected") signalOrderRejected();
        if (commandStalesOrders(command)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      },
    });
  }, [code, symbolName, venue, enqueue, accountRef, broker, queryClient]);

  const modifyAll = useCallback((targets: readonly TradingOpenOrder[], price: number) => {
    for (const order of targets) {
      pendingWrites.resolve(failedKey(order.orderNo), []);
      const action = modifyAction(order.orderNo, price);
      enqueue<OrderCommand>({
        action,
        symbolCode: code,
        symbolName,
        coalesce: true,
        mark: { kind: "modifying", key: action, code, orderNo: order.orderNo },
        starting: statusOfModifying(order.price, price),
        call: (commandId) => modifyOrder({ ...accountField(accountRef), commandId, orderNo: order.orderNo, price, confirmHighValue: needsHighValueConfirm(price, order.openQuantity) }),
        describe: (command) => statusOfAmendOrCancel(command),
        settled: (command) => command.state === "accepted" ? amendedDrafts(code, order, price, command.orderNo) : [],
        onResult: (command) => {
          if (commandStalesOrders(command)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
        },
      });
    }
  }, [code, symbolName, enqueue, accountRef, broker, queryClient]);

  const amendAll = useCallback((batch: AmendBatch) => {
    const markOf = (order: TradingOpenOrder) => ({ kind: "modifying", key: amendKey(order.orderNo), code, orderNo: order.orderNo }) as const;
    const commandKey = (order: TradingOpenOrder) => actionInAccount(modifyAction(order.orderNo, batch.price), accountRef);
    const [first, ...rest] = batch.orders;
    if (!first) return;
    for (const order of batch.orders) pendingWrites.resolve(failedKey(order.orderNo), []);
    const draftsOf = (outcome: AmendOutcome): readonly PendingDraft[] => {
      if (outcome.kind === "accepted") return amendedDrafts(code, outcome.order, batch.price, outcome.orderNo);
      return outcome.kind === "failed" ? [{ kind: "failed", key: failedKey(outcome.order.orderNo), code, orderNo: outcome.order.orderNo }] : [];
    };
    enqueue<AmendBatchResult>({
      action: amendBatchAction(code, batch.side, batch.price, batch.orders.map((order) => order.orderNo)),
      symbolCode: code,
      symbolName,
      coalesce: true,
      mark: markOf(first),
      alsoMarks: rest.map(markOf),
      starting: statusOfAmendingAll(batch, 0),
      call: (_batchId, report) => runAmendBatch(batch, code, {
        openOrders: async () => (await fetchOpenOrders(accountRef)).orders,
        executions: async () => (await fetchExecutions(accountRef)).executions,
        awaitsAnswer: (order) => orderLedger.awaitsAnswer(commandKey(order)),
        claim: (order) => {
          const key = commandKey(order);
          const issued = orderLedger.issue(key);
          return issued.send ? { commandId: issued.id, settle: (settlement) => orderLedger.settle(key, settlement) } : null;
        },
        amend: (order, commandId) => modifyOrder({ ...accountField(accountRef), commandId, orderNo: order.orderNo, price: batch.price, confirmHighValue: needsHighValueConfirm(batch.price, order.openQuantity) }),
        refusal: () => (guardRef.current?.blocked ? guardRef.current.onBlocked().text : null),
        settled: (outcome, done) => {
          pendingWrites.resolve(amendKey(outcome.order.orderNo), draftsOf(outcome));
          report(statusOfAmendingAll(batch, done));
        },
      }),
      describe: (result) => statusOfAmendBatch(batch, result, { label: retryLabelOf(accountText), run: (orders) => amendAll({ ...batch, orders }) }),
      settled: () => [],
      unansweredIn: unansweredIdOf,
      onResult: (result) => {
        if (result.commands.some(commandStalesOrders)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      },
    });
  }, [code, symbolName, enqueue, accountRef, accountText, queryClient]);

  const cancelOne = useCallback((orderNo: string) => {
    const action = cancelAction(orderNo);
    enqueue<OrderCommand>({
      action,
      symbolCode: code,
      symbolName,
      coalesce: true,
      mark: { kind: "canceling", key: action, code, orderNo },
      starting: statusOfCanceling(),
      call: (commandId) => cancelOrder({ ...accountField(accountRef), commandId, orderNo }),
      describe: (command) => statusOfAmendOrCancel(command),
      settled: (command) => command.state === "accepted" ? [{ kind: "gone", code, orderNo }] : [],
      onResult: (command) => {
        if (commandStalesOrders(command)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      },
    });
  }, [code, symbolName, enqueue, accountRef, broker, queryClient]);

  const cancelAtPrice = useCallback((side: OrderSide, price: number) => {
    const action = cancelBatchAction(code, side, price);
    enqueue<OrderCommands>({
      action,
      symbolCode: code,
      symbolName,
      coalesce: true,
      mark: { kind: "canceling-price", key: action, code, side, price },
      starting: statusOfCanceling({ side, price }),
      call: (batchId) => cancelOrdersAtPrice({ ...accountField(accountRef), batchId, code, side, price }),
      describe: (result) => statusOfBatch(result),
      settled: (result) => result.commands.flatMap((command) => command.state === "accepted" && command.targetOrderNo !== null ? [{ kind: "gone", code, orderNo: command.targetOrderNo } satisfies PendingDraft] : []),
      onResult: (result) => {
        if (result.commands.some(commandStalesOrders)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      },
    });
  }, [code, symbolName, enqueue, accountRef, broker, queryClient]);

  const reconcile = useCallback(() => {
    const originWriteScope = writeScope;
    reconcileOrders(accountRef).then(
      (result) => {
        if (writeScopeRef.current === originWriteScope) {
          setStatusEntry({ status: { tone: "ok", text: `조회로 확인했습니다 · 미체결 ${result.openOrders.length}건, 정리 ${result.cleared}건` }, symbolCode: null, symbolName: null });
        }
      },
      (error: unknown) => {
        invalidateOrdersOnStaleError(queryClient, error);
        if (writeScopeRef.current === originWriteScope) {
          setStatusEntry({ status: statusOfFailure(error), symbolCode: null, symbolName: null });
        }
      },
    ).finally(() => {
      refreshOrderQueries(queryClient, ORDER_QUERY_KEY);
      void queryClient.invalidateQueries({ queryKey: EXECUTION_FORENSICS_QUERY_KEY });
    });
  }, [queryClient, accountRef, writeScope]);

  const say = useCallback((next: OrderStatus) => {
    setStatusEntry({ status: next, symbolCode: null, symbolName: null });
  }, []);

  const dismiss = useCallback(() => setStatusEntry(null), []);

  useEffect(() => subscribeOrderFills((report) => {
    if (report.code !== code) return;
    setStatusEntry((prev) => (prev?.status.coversFillsOf?.includes(report.orderNo) ? prev : { status: statusOfFill(report), symbolCode: null, symbolName: null }));
  }), [code]);

  const status: OrderStatus | null = statusEntry === null
    ? null
    : statusEntry.symbolCode !== null && statusEntry.symbolCode !== code
      ? { ...statusEntry.status, text: `${statusEntry.symbolName ?? statusEntry.symbolCode} · ${statusEntry.status.text}` }
      : statusEntry.status;

  return { status, queued, place, modifyAll, amendAll, cancelOne, cancelAtPrice, reconcile, say, dismiss };
}
