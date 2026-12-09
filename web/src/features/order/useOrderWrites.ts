import { type QueryClient, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderCommands } from "../../api/generated/OrderCommands";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { Venue } from "../../api/generated/Venue";
import { invalidateOrdersOnStaleError, ORDERS_QUERY_KEY } from "../../api/system";
import { EXECUTION_FORENSICS_QUERY_KEY } from "../../api/trading";
import { type AmendBatch, type AmendBatchResult, type AmendOutcome, runAmendBatch, statusOfAmendBatch, statusOfAmendingAll, unansweredIdOf } from "./amendBatch";
import type { CancelBatchResult } from "../../gateway/orders";
import { actionInAccount, amendBatchAction, cancelAction, cancelBatchAction, cancelPricesAction, modifyAction, newIdFor, orderLedger, placeAction, type Settlement } from "./commandLedger";
import { accountNumberText, type CurrentAccount, ORDER_LOCK_TEXT, webOrderLocked } from "./orderAccount";
import { batchesCancels, cancelAccepted, cancelOrder, cancelOrdersAtPrice, cancelOrdersAtPrices, fetchExecutions, fetchOpenOrders, modifyOrder, placeOrder, reconcileOrders } from "./orderApi";
import { cancelHolds, createOrderLanes } from "./orderLanes";
import { type CancelSweep, createCancelSweep, type PlaceFlight, placeFlights, type SweepOutcome } from "./orderLanesSweep";
import { noticesOf, type Reread, WRITE_REREADS } from "./orderLive";
import { refreshOrderQueries, refreshWhenQuiet } from "./orderRefresh";
import { needsHighValueConfirm, type PriceGroup } from "./orderRules";
import { playOrderSound, primeOrderSound, signalOrderRejected, subscribeOrderFills } from "./orderSound";
import { type PendingDraft, pendingWrites } from "./pendingWrites";
import { isUnanswered, type OrderStatus, retryLabelOf, statusOfCancelProgress, statusOfCanceling, statusOfCommand, statusOfFailure, statusOfFill, statusOfModifying, statusOfSending, withMargin } from "./statusText";
import { holdsOrders, settledKey, useUnresolvedStore } from "./unresolved";
import { AMEND_CANCEL_UNKNOWN_TEXT, UNRESOLVED_BAND_TEXT } from "./unresolvedText";

const OK_STATUS_MS = 4_000;

export const ORDER_QUERY_KEY = ["order"] as const;

const accountField = (ref: string | null): { account?: string } => (ref === null ? {} : { account: ref });

const rereadKey = (account: string, reread: Reread): QueryKey =>
  reread === "orderable" ? [...ORDER_QUERY_KEY, "orderable", account] : [...ORDER_QUERY_KEY, account, reread];

export function refreshAfterQuiet(client: QueryClient, account: string, rereads: readonly Reread[]): void {
  void client.invalidateQueries({ queryKey: [...ORDER_QUERY_KEY, account, "commands"] });
  refreshWhenQuiet(client, account, rereads.map((reread) => rereadKey(account, reread)));
}

export function refreshAfterWrite(client: QueryClient, account: string | null): void {
  if (account !== null && noticesOf(client).live(account)) refreshAfterQuiet(client, account, WRITE_REREADS);
  else refreshOrderQueries(client, ORDER_QUERY_KEY);
}

let placeSequence = 0;

export function statusOfAmendOrCancel(command: OrderCommand): OrderStatus {
  if (command.state === "unknown") return { tone: "warn", text: AMEND_CANCEL_UNKNOWN_TEXT };
  return statusOfCommand(command);
}

export function statusOfBatch(result: OrderCommands, alreadyDone: readonly string[] = []): OrderStatus {
  if (result.commands.length === 0) return { tone: "info", text: "취소할 주문이 없습니다" };
  const gone = new Set(alreadyDone);
  const live = result.commands.filter((c) => c.targetOrderNo === null || !gone.has(c.targetOrderNo));
  const skipped = result.commands.length - live.length;
  if (live.length === 0) return { tone: "info", text: `이미 체결·취소된 주문 · ${skipped}건` };
  const worst = live.find((c) => c.state === "unknown") ?? live.find((c) => c.state === "rejected") ?? live[0]!;
  const done = live.filter((c) => c.state === "accepted").length;
  if (worst.state === "accepted") return { tone: "ok", text: skipped > 0 ? `취소 접수 · ${done}건 (${skipped}건은 이미 체결·취소)` : `취소 접수 · ${done}건` };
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
  readonly lanes?: readonly string[];
  readonly holds?: readonly string[];
  readonly starting: OrderStatus;
  readonly coalesce: boolean;
  call(id: string, report: (status: OrderStatus) => void): Promise<T>;
  describe(result: T): OrderStatus;
  settled(result: T): readonly PendingDraft[];
  unansweredIn?(result: T): string | null;
  onResult?(result: T): void;
  failed?(error: unknown): OrderStatus | null;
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

const neverLeft = (command: OrderCommand): boolean => command.state === "rejected" && (command.reason === "not_sent" || command.reason === "not_connected");

function placeOutcomes(command: OrderCommand): readonly SweepOutcome[] {
  if (neverLeft(command)) return [{ kind: "unsent" }];
  return command.state === "unknown" || (command.state === "accepted" && command.orderNo === null) ? [{ kind: "unknownPlace" }] : [];
}

function cancelOutcomes(result: OrderCommands, alreadyDone: readonly string[], finished: "gone" | "filled"): readonly SweepOutcome[] {
  return result.commands.map((command): SweepOutcome => {
    const orderNo = command.targetOrderNo ?? command.commandId;
    if (command.state === "accepted") return { kind: "cancelled", orderNo };
    if (command.state === "unknown") return { kind: "unknownCancel" };
    return alreadyDone.includes(orderNo) ? { kind: finished, orderNo } : { kind: "refused", status: statusOfCommand(command) };
  });
}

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
  cancelPrices(targets: readonly PriceGroup[]): void;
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
  const [lanes] = useState(createOrderLanes);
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
    refreshAfterWrite(queryClient, accountRef);
    void queryClient.invalidateQueries({ queryKey: EXECUTION_FORENSICS_QUERY_KEY });
  }, [queryClient, accountRef]);
  useEffect(() => () => {
    pendingWrites.clear({ owner: windowId, scope: writeScope });
    flushInvalidation();
  }, [windowId, writeScope, flushInvalidation]);

  const setForPlan = useCallback((plan: Pick<Plan<unknown>, "symbolCode" | "symbolName">, next: OrderStatus, preserveAcrossScope = false, unansweredKey?: string) => {
    setStatusEntry({ status: next, symbolCode: plan.symbolCode, symbolName: plan.symbolName, preserveAcrossScope, ...(unansweredKey === undefined ? {} : { unansweredKey }) });
  }, []);

  const locked = webOrderLocked(broker);
  const enqueue: <T>(plan: Plan<T>) => string | null = useCallback(<T,>(plan: Plan<T>) => {
    if (locked) {
      setStatusEntry({ status: { tone: "error", text: ORDER_LOCK_TEXT }, symbolCode: null, symbolName: null });
      return null;
    }
    if (guardRef.current?.blocked) {
      setStatusEntry({ status: guardRef.current.onBlocked(), symbolCode: null, symbolName: null });
      return null;
    }
    const callWriteScope = writeScopeRef.current;
    const ledgerKey = actionInAccount(plan.action, accountRef);
    const coalesced = plan.coalesce ? orderLedger.issue(ledgerKey) : null;
    if (coalesced && !coalesced.send) return null;
    const commandId = coalesced?.id ?? orderLedger.issueEach(windowId, ledgerKey);
    setStatusEntry((prev) => (prev?.status.action ? null : prev));
    const marks = [plan.mark, ...(plan.alsoMarks ?? [])];
    for (const mark of marks) pendingWrites.begin({ ...mark, owner: windowId, scope: writeScope });
    const unmark = () => {
      for (const mark of marks) pendingWrites.resolve(mark.key, []);
    };
    pendingCountRef.current += 1;
    setQueued((n) => n + 1);
    const releases = (plan.holds ?? []).map((key) => cancelHolds.hold(key));
    const release = () => {
      for (const done of releases) done();
    };
    lanes.run(plan.lanes ?? [], async () => {
      if (guardRef.current?.blocked) {
        release();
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
        const notices = noticesOf(queryClient);
        pendingWrites.resolve(plan.mark.key, plan.settled(result).filter((draft) => !(draft.kind === "placed" && accountRef !== null && notices.finished(accountRef, draft.order.orderNo))));
        const unansweredId = plan.unansweredIn?.(result) ?? null;
        if (unansweredId !== null) settlement = "unanswered";
        if (unansweredId !== null || writeScopeRef.current === callWriteScope) {
          setForPlan(plan, plan.describe(result), unansweredId !== null, unansweredId ?? undefined);
        }
      } catch (error) {
        invalidateOrdersOnStaleError(queryClient, error);
        const unanswered = isUnanswered(error);
        if (unanswered) settlement = "unanswered";
        const own = plan.failed?.(error) ?? null;
        if (unanswered || writeScopeRef.current === callWriteScope) {
          const retry = () => {
            setStatusEntry(null);
            enqueue(plan);
          };
          setForPlan(plan, own ?? statusOfFailure(error, retry, accountText), unanswered, unanswered ? commandId : undefined);
        }
      } finally {
        release();
        unmark();
        if (coalesced) orderLedger.settle(ledgerKey, settlement);
        else orderLedger.settleEach(windowId, ledgerKey, commandId, settlement);
        needsInvalidateRef.current = true;
        pendingCountRef.current -= 1;
        setQueued((n) => n - 1);
        if (pendingCountRef.current === 0) flushInvalidation();
      }
    });
    return commandId;
  }, [queryClient, accountRef, accountText, windowId, writeScope, setForPlan, flushInvalidation, locked, lanes]);

  const say = useCallback((next: OrderStatus) => {
    setStatusEntry({ status: next, symbolCode: null, symbolName: null });
  }, []);

  const holdKeyOf = useCallback((orderNo: string) => actionInAccount(cancelAction(orderNo), accountRef), [accountRef]);

  const cancelFollowUp = useCallback((sweep: CancelSweep, orderNo: string, quantity: number) => {
    if (cancelHolds.held(holdKeyOf(orderNo))) {
      sweep.settle(1, []);
      return;
    }
    const action = cancelAction(orderNo);
    enqueue<CancelBatchResult>({
      action,
      symbolCode: code,
      symbolName,
      coalesce: true,
      lanes: [orderNo],
      holds: [holdKeyOf(orderNo)],
      mark: { kind: "canceling", key: action, code, orderNo },
      starting: sweep.status(),
      call: () => cancelAccepted({ ...accountField(accountRef), batchId: sweep.batchId, code, orderNo, quantity }),
      describe: () => sweep.status(),
      settled: (result) => (result.commands.some((command) => command.state === "accepted") ? [{ kind: "gone", code, orderNo }] : []),
      onResult: (result) => {
        sweep.settle(1, cancelOutcomes(result, result.alreadyDone, "filled"));
        if (result.commands.some(commandStalesOrders)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      },
      failed: () => {
        sweep.settle(1, []);
        return null;
      },
    });
  }, [code, symbolName, enqueue, accountRef, holdKeyOf, queryClient]);

  const place = useCallback((r: PlaceRequest) => {
    primeOrderSound();
    const action = placeAction(code, r.side, r.price, r.quantity, venue);
    let flight: PlaceFlight | null = null;
    const sweepOf = (): CancelSweep | null => flight?.sweep ?? null;
    enqueue<OrderCommand>({
      action,
      symbolCode: code,
      symbolName,
      coalesce: false,
      mark: { kind: "sending", key: `${action}|${++placeSequence}`, code, side: r.side, price: r.price, quantity: r.quantity, listedWhenIn: r.listedWhenIn },
      starting: statusOfSending(r.side, r.quantity, r.price),
      call: async (commandId) => {
        const mine = placeFlights.open({ account: accountRef, code, side: r.side, price: r.price });
        flight = mine;
        try {
          return await placeOrder({ ...accountField(accountRef), commandId, code, side: r.side, quantity: r.quantity, price: r.price, venue, confirmHighValue: r.confirmHighValue }, mine);
        } finally {
          mine.land();
        }
      },
      describe: (command) => {
        const sweep = sweepOf();
        if (sweep !== null && (command.state !== "rejected" || neverLeft(command))) return sweep.status();
        const orderNo = acceptedOrderNo(command);
        const filled = orderNo === null || accountRef === null || (r.margin ?? 0) > 0 ? null : noticesOf(queryClient).fillSeen(accountRef, orderNo);
        return filled === null ? withMargin(statusOfCommand(command), r.margin ?? 0) : statusOfFill(filled);
      },
      settled: (command) => {
        const orderNo = acceptedOrderNo(command);
        return orderNo === null ? [] : [{ kind: "placed", code, order: openOrderOf(orderNo, code, venue, r.side, r.price, r.quantity) }];
      },
      onResult: (command) => {
        const sweep = sweepOf();
        if (command.state === "accepted") playOrderSound(r.side === "buy" ? "buy-accepted" : "sell-accepted");
        if (command.state === "rejected" && !(sweep !== null && neverLeft(command))) signalOrderRejected();
        if (commandStalesOrders(command)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
        if (sweep === null) return;
        const orderNo = acceptedOrderNo(command);
        if (orderNo === null) sweep.settle(1, placeOutcomes(command));
        else cancelFollowUp(sweep, orderNo, r.quantity);
      },
      failed: (error) => {
        const sweep = sweepOf();
        if (sweep === null) return null;
        const unknown = isUnanswered(error);
        sweep.settle(1, unknown ? [{ kind: "unknownPlace" }] : []);
        return unknown ? sweep.status() : null;
      },
    });
  }, [code, symbolName, venue, enqueue, accountRef, broker, queryClient, cancelFollowUp]);

  const modifyAll = useCallback((targets: readonly TradingOpenOrder[], price: number) => {
    for (const order of targets) {
      pendingWrites.resolve(failedKey(order.orderNo), []);
      const action = modifyAction(order.orderNo, price);
      enqueue<OrderCommand>({
        action,
        symbolCode: code,
        symbolName,
        coalesce: true,
        lanes: [order.orderNo],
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
      lanes: batch.orders.map((order) => order.orderNo),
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
      lanes: [orderNo],
      holds: [actionInAccount(cancelAction(orderNo), accountRef)],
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

  const cancelAtPrice = useCallback(({ side, price, orders }: PriceGroup, sweep: CancelSweep | null) => {
    const action = cancelBatchAction(code, side, price);
    const orderNos = orders.map((order) => order.orderNo);
    if (orderNos.every((orderNo) => cancelHolds.held(holdKeyOf(orderNo)))) return;
    sweep?.expect(orderNos.length);
    enqueue<OrderCommands>({
      action,
      symbolCode: code,
      symbolName,
      coalesce: false,
      lanes: orderNos,
      holds: orderNos.map(holdKeyOf),
      mark: { kind: "canceling-price", key: action, code, side, price },
      starting: sweep?.status() ?? statusOfCanceling({ side, price }),
      call: (batchId) => cancelOrdersAtPrice({ ...accountField(accountRef), batchId, code, side, price }),
      describe: (result) => sweep?.status() ?? statusOfBatch(result),
      settled: (result) => result.commands.flatMap((command) => command.state === "accepted" && command.targetOrderNo !== null ? [{ kind: "gone", code, orderNo: command.targetOrderNo } satisfies PendingDraft] : []),
      onResult: (result) => {
        sweep?.settle(orderNos.length, cancelOutcomes(result, [], "gone"));
        if (result.commands.some(commandStalesOrders)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      },
      failed: () => {
        sweep?.settle(orderNos.length, []);
        return null;
      },
    });
  }, [code, symbolName, enqueue, accountRef, holdKeyOf, queryClient]);

  const cancelAsBatch = useCallback((targets: readonly PriceGroup[], sweep: CancelSweep | null) => {
    const mine = targets.flatMap((group) => group.orders.map((order) => order.orderNo)).filter((orderNo) => !cancelHolds.held(holdKeyOf(orderNo)));
    if (mine.length === 0) return null;
    sweep?.expect(mine.length);
    const prices = targets.filter((group) => group.orders.some((order) => mine.includes(order.orderNo))).map(({ side, price }) => ({ side, price }));
    const action = cancelPricesAction(code, prices);
    const priceMark = ({ side, price }: { readonly side: OrderSide; readonly price: number }) =>
      ({ kind: "canceling-price", key: cancelBatchAction(code, side, price), code, side, price }) as const;
    const orderMarkKey = (orderNo: string) => `${action}|order|${orderNo}`;
    const [first, ...rest] = prices;
    return enqueue<CancelBatchResult>({
      action,
      symbolCode: code,
      symbolName,
      coalesce: false,
      lanes: mine,
      holds: mine.map(holdKeyOf),
      mark: priceMark(first!),
      alsoMarks: rest.map(priceMark),
      starting: sweep?.status() ?? statusOfCanceling(rest.length === 0 ? first : undefined),
      call: async (batchId, report) => {
        const joined: (() => void)[] = [];
        const marked: string[] = [];
        try {
          return await cancelOrdersAtPrices({ ...accountField(accountRef), batchId, code, prices }, {
            claim: (orderNo) => {
              if (!mine.includes(orderNo)) {
                if (cancelHolds.held(holdKeyOf(orderNo))) return false;
                joined.push(cancelHolds.hold(holdKeyOf(orderNo)));
              }
              marked.push(orderMarkKey(orderNo));
              pendingWrites.begin({ kind: "canceling", key: orderMarkKey(orderNo), code, orderNo, owner: windowId, scope: writeScope });
              return true;
            },
            progress: (command, done, total) => {
              if (command !== null && command.targetOrderNo !== null) {
                const orderNo = command.targetOrderNo;
                pendingWrites.resolve(orderMarkKey(orderNo), command.state === "accepted" ? [{ kind: "gone", code, orderNo }] : []);
              }
              if (sweep === null && total > 1 && done < total) report(statusOfCancelProgress(done, total));
            },
          });
        } finally {
          for (const release of joined) release();
          for (const key of marked) pendingWrites.resolve(key, []);
        }
      },
      describe: (result) => sweep?.status() ?? statusOfBatch(result, result.alreadyDone),
      settled: () => [],
      onResult: (result) => {
        sweep?.settle(mine.length, cancelOutcomes(result, result.alreadyDone, "gone"));
        if (result.commands.some(commandStalesOrders)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      },
      failed: () => {
        sweep?.settle(mine.length, []);
        return null;
      },
    });
  }, [code, symbolName, enqueue, accountRef, holdKeyOf, windowId, writeScope, queryClient]);

  const cancelPrices = useCallback((targets: readonly PriceGroup[]) => {
    const flying = guardRef.current?.blocked ? [] : placeFlights.unswept(accountRef, code, targets);
    const sweep = flying.length === 0 ? null : createCancelSweep();
    sweep?.expect(flying.length);
    let batchId: string | null = null;
    if (batchesCancels()) batchId = cancelAsBatch(targets, sweep);
    else for (const group of targets) cancelAtPrice(group, sweep);
    if (sweep === null) {
      if (guardRef.current?.blocked) say(guardRef.current.onBlocked());
      return;
    }
    sweep.batchId = batchId ?? newIdFor("batch|");
    for (const flight of flying) flight.ask(sweep);
    setForPlan({ symbolCode: code, symbolName }, sweep.status());
  }, [accountRef, code, symbolName, cancelAsBatch, cancelAtPrice, setForPlan, say]);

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

  return { status, queued, place, modifyAll, amendAll, cancelOne, cancelPrices, reconcile, say, dismiss };
}
