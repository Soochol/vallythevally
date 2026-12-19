import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderType } from "../../api/generated/OrderType";
import type { NotedCommand } from "../../orders/order/notedCommand";
import type { OrderCommands } from "../../api/generated/OrderCommands";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { Venue } from "../../api/generated/Venue";
import { invalidateOrdersOnStaleError, ORDERS_QUERY_KEY } from "../../session/system";
import { EXECUTION_FORENSICS_QUERY_KEY } from "../../journal/tradingApi";
import { type AmendBatch, type AmendBatchResult, type AmendOutcome, runAmendBatch, statusOfAmendBatch, statusOfAmendingAll, unansweredIdOf } from "./amendBatch";
import { type CancelBatchResult } from "../../orders/orders";
import { OrderNotSent } from "../../orders/notSent";
import { actionInAccount, amendBatchAction, cancelAction, cancelBatchAction, cancelPricesAction, modifyAction, newIdFor, orderLedger, placeAction, type Settlement } from "./commandLedger";
import { cashBuyReserve } from "./cashBuyReserve";
import { accountNumberText, type CurrentAccount, ORDER_LOCK_TEXT, webOrderLocked } from "./orderAccount";
import { cancelAccepted, cancelOrder, type CancelRoute, cancelRoute, fetchExecutions, fetchOpenOrders, modifyOrder, placeOrder, reconcileOrders } from "./orderApi";
import { cancelHolds, createOrderLanes } from "./orderLanes";
import { type CancelSweep, createCancelSweep, type PlaceFlight, placeFlights, type SweepOutcome, type SweepRetry } from "./orderLanesSweep";
import { noticesOf } from "./orderLive";
import { ORDER_QUERY_KEY } from "./orderQueryKeys";
import { refreshAfterQuiet, refreshOrderQueries } from "./orderRefresh";
import { afterHoursAcceptedText, type AfterHoursPlacement } from "./afterHoursOrder";
import { needsHighValueConfirm, orderSideLabel, type PriceGroup } from "./orderRules";
import { playOrderSound, primeOrderSound, signalOrderRejected, subscribeOrderFills } from "../../stores/orderSound";
import { type PendingDraft, pendingWrites } from "./pendingWrites";
import { isUnanswered, type OrderStatus, retryLabelOf, statusOfCancelProgress, statusOfCanceling, statusOfCommand, statusOfFailure, statusOfFill, statusOfModifying, statusOfSending, statusOfSendingAfterHours, withMargin } from "./statusText";
import { holdsOrders, settledKey, useUnresolvedStore } from "../../orders/order/unresolved";
import { AMEND_CANCEL_UNKNOWN_TEXT, UNRESOLVED_BAND_TEXT } from "./unresolvedText";

const OK_STATUS_MS = 4_000;

export { ORDER_QUERY_KEY };

const accountField = (ref: string | null): { account?: string } => (ref === null ? {} : { account: ref });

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
  readonly sweepShare?: SweepShare;
  sweepNow?(): CancelSweep | null;
  readonly starting: OrderStatus;
  readonly coalesce: boolean;
  readonly cashReserveAmount?: number;
  reserveAccepted?(result: T): boolean;
  call(id: string, report: (status: OrderStatus) => void): Promise<T>;
  describe(result: T): OrderStatus;
  settled(result: T): readonly PendingDraft[];
  unansweredIn?(result: T): string | null;
  onResult?(result: T): void;
  failed?(error: unknown): OrderStatus | null;
}

interface SweepShare {
  readonly sweep: CancelSweep;
  readonly units: number;
}

interface StatusEntry {
  readonly status: OrderStatus;
  readonly sweep?: CancelSweep;
  readonly symbolCode: string | null;
  readonly symbolName: string | null;
  readonly preserveAcrossScope?: boolean;
  readonly unansweredKey?: string;
}

const acceptedOrderNo = (command: OrderCommand): string | null => command.state === "accepted" ? command.orderNo : null;

const commandStalesOrders = (command: OrderCommand): boolean =>
  command.state === "rejected" && (command.reason === "account_changed" || command.reason === "orders_off");

const neverLeft = (command: OrderCommand): boolean => command.state === "rejected" && command.reason === "not_sent";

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

function failedCancelShare(error: unknown, retry: SweepRetry): readonly SweepOutcome[] {
  return isUnanswered(error) ? [{ kind: "unknownCancel", retry }] : [{ kind: "refused", status: statusOfFailure(error), retry }];
}

export interface PlaceRequest {
  readonly side: OrderSide;
  readonly price: number;
  readonly quantity: number;
  readonly orderType?: OrderType;
  readonly afterHours?: AfterHoursPlacement;
  readonly confirmHighValue: boolean;
  readonly listedWhenIn: number;
  readonly margin?: number;
  readonly funding?: OrderFunding;
}

export interface OrderWriteGuard {
  readonly isBlocked: () => boolean;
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

const openOrderOf = (orderNo: string, code: string, venue: Venue, side: OrderSide, price: number, quantity: number, credit = false, afterHours?: AfterHoursSession): TradingOpenOrder =>
  ({ orderNo, code, name: "", side, quantity, price, openQuantity: quantity, status: "접수", orderedAt: "", originalOrderNo: null, venue, credit, ...(afterHours === undefined ? {} : { afterHours }) });

const amendKey = (orderNo: string): string => `amend|${orderNo}`;
const failedKey = (orderNo: string): string => `failed|${orderNo}`;

function amendedDrafts(code: string, order: TradingOpenOrder, price: number, newOrderNo: string | null): readonly PendingDraft[] {
  const replaced: PendingDraft = { kind: "gone", code, orderNo: order.orderNo };
  return newOrderNo === null ? [replaced] : [replaced, { kind: "placed", code, replaces: order.orderNo, order: openOrderOf(newOrderNo, code, order.venue, order.side, price, order.openQuantity, order.credit) }];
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
    if (accountRef !== null && noticesOf(queryClient).live(accountRef)) refreshAfterQuiet(queryClient, accountRef);
    else refreshOrderQueries(queryClient, ORDER_QUERY_KEY);
    void queryClient.invalidateQueries({ queryKey: EXECUTION_FORENSICS_QUERY_KEY });
  }, [queryClient, accountRef]);
  useEffect(() => () => {
    pendingWrites.clear({ owner: windowId, scope: writeScope });
    flushInvalidation();
  }, [windowId, writeScope, flushInvalidation]);

  const followed = useRef(new WeakSet<CancelSweep>());
  const followSweep = useCallback((sweep: CancelSweep) => {
    if (followed.current.has(sweep)) return;
    followed.current.add(sweep);
    sweep.watch(() => setStatusEntry((prev) => (prev?.sweep === sweep ? { ...prev, status: sweep.status() } : prev)));
  }, []);

  const setForPlan = useCallback((plan: Pick<Plan<unknown>, "symbolCode" | "symbolName" | "sweepShare" | "sweepNow">, next: OrderStatus, preserveAcrossScope = false, unansweredKey?: string) => {
    const sweep = plan.sweepShare?.sweep ?? plan.sweepNow?.() ?? null;
    if (sweep !== null) followSweep(sweep);
    setStatusEntry({
      status: next,
      symbolCode: plan.symbolCode,
      symbolName: plan.symbolName,
      preserveAcrossScope,
      ...(sweep === null ? {} : { sweep }),
      ...(unansweredKey === undefined ? {} : { unansweredKey }),
    });
  }, [followSweep]);

  const locked = webOrderLocked(broker);
  const enqueue: <T>(plan: Plan<T>) => string | null = useCallback(<T,>(plan: Plan<T>) => {
    const refuse = (refusal: OrderStatus | null) => {
      const share = plan.sweepShare;
      share?.sweep.settle(share.units, refusal === null ? [] : [{ kind: "refused", status: refusal }]);
      if (refusal === null) return;
      if (share === undefined) setStatusEntry({ status: refusal, symbolCode: null, symbolName: null });
      else setForPlan(plan, share.sweep.status());
    };
    if (locked) {
      refuse({ tone: "error", text: ORDER_LOCK_TEXT });
      return null;
    }
    if (guardRef.current?.isBlocked()) {
      refuse(guardRef.current.onBlocked());
      return null;
    }
    const callWriteScope = writeScopeRef.current;
    const ledgerKey = actionInAccount(plan.action, accountRef);
    const coalesced = plan.coalesce ? orderLedger.issue(ledgerKey) : null;
    if (coalesced && !coalesced.send) {
      refuse(null);
      return null;
    }
    const commandId = coalesced?.id ?? orderLedger.issueEach(windowId, ledgerKey);
    setStatusEntry((prev) => (prev?.status.action ? null : prev));
    const marks = [plan.mark, ...(plan.alsoMarks ?? [])];
    for (const mark of marks) pendingWrites.begin({ ...mark, owner: windowId, scope: writeScope });
    const reserveAmount = plan.cashReserveAmount ?? 0;
    if (reserveAmount > 0) cashBuyReserve.begin(commandId, accountRef, reserveAmount);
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
      if (guardRef.current?.isBlocked()) {
        if (reserveAmount > 0) cashBuyReserve.release(commandId);
        release();
        unmark();
        if (coalesced) orderLedger.settle(ledgerKey, "answered");
        else orderLedger.settleEach(windowId, ledgerKey, commandId, "answered");
        pendingCountRef.current -= 1;
        setQueued((n) => n - 1);
        if (pendingCountRef.current === 0) flushInvalidation();
        const blockedStatus = guardRef.current.onBlocked();
        const share = plan.sweepShare;
        share?.sweep.settle(share.units, [{ kind: "refused", status: blockedStatus }]);
        if (writeScopeRef.current === callWriteScope) {
          if (share === undefined) setStatusEntry({ status: blockedStatus, symbolCode: null, symbolName: null });
          else setForPlan(plan, share.sweep.status());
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
        if (reserveAmount > 0) {
          if (plan.reserveAccepted?.(result) === true) cashBuyReserve.accept(commandId);
          else cashBuyReserve.release(commandId);
        }
        plan.onResult?.(result);
        const notices = noticesOf(queryClient);
        pendingWrites.resolve(plan.mark.key, plan.settled(result).filter((draft) => !(draft.kind === "placed" && accountRef !== null && notices.finished(accountRef, draft.order.orderNo))));
        const unansweredId = plan.unansweredIn?.(result) ?? null;
        if (unansweredId !== null) settlement = "unanswered";
        if (unansweredId !== null || writeScopeRef.current === callWriteScope) {
          setForPlan(plan, plan.describe(result), unansweredId !== null, unansweredId ?? undefined);
        }
      } catch (error) {
        if (reserveAmount > 0) {
          if (isUnanswered(error) && !(error instanceof OrderNotSent)) cashBuyReserve.accept(commandId);
          else cashBuyReserve.release(commandId);
        }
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

  const cancelListed: (sweep: CancelSweep | null, orderNo: string, quantity: number, finished: "gone" | "filled") => void = useCallback((sweep: CancelSweep | null, orderNo: string, quantity: number, finished: "gone" | "filled") => {
    if (cancelHolds.held(holdKeyOf(orderNo))) {
      sweep?.settle(1, []);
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
      ...(sweep === null ? {} : { sweepShare: { sweep, units: 1 } }),
      mark: { kind: "canceling", key: action, code, orderNo },
      starting: sweep?.status() ?? statusOfCanceling(),
      call: (commandId) => cancelAccepted({ ...accountField(accountRef), batchId: sweep?.batchId ?? commandId, code, orderNo, quantity }),
      describe: (result) => sweep?.status() ?? statusOfBatch(result, result.alreadyDone),
      settled: (result) => (result.commands.some((command) => command.state === "accepted") ? [{ kind: "gone", code, orderNo }] : []),
      onResult: (result) => {
        sweep?.settle(1, cancelOutcomes(result, result.alreadyDone, finished));
        if (result.commands.some(commandStalesOrders)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      },
      failed: (error) => {
        if (sweep === null) return null;
        sweep.settle(1, failedCancelShare(error, (renewed) => {
          renewed.expect(1);
          cancelListed(renewed, orderNo, quantity, finished);
        }));
        return sweep.status();
      },
    });
  }, [code, symbolName, enqueue, accountRef, holdKeyOf, queryClient]);

  const place = useCallback((r: PlaceRequest) => {
    primeOrderSound();
    const afterHours = r.afterHours;
    const orderType: OrderType = r.orderType ?? "limit";
    const isLimit = afterHours === undefined && orderType === "limit";
    const sendVenue: Venue = afterHours === undefined ? venue : "krx";
    const action = placeAction(code, r.side, r.price, r.quantity, sendVenue, afterHours === undefined ? orderType : `after_hours_close:${afterHours.session}`);
    const reservePrice = afterHours === undefined ? (isLimit ? r.price : 0) : (afterHours.closePrice ?? 0);
    const cashReserveAmount = r.side === "buy" && r.funding !== "credit" && reservePrice > 0 && r.quantity > 0
      ? reservePrice * r.quantity
      : 0;
    let flight: PlaceFlight | null = null;
    const sweepOf = (): CancelSweep | null => flight?.sweep ?? null;
    enqueue<NotedCommand>({
      action,
      sweepNow: sweepOf,
      symbolCode: code,
      symbolName,
      coalesce: false,
      cashReserveAmount,
      reserveAccepted: (command) => command.state === "accepted" || command.state === "unknown",
      mark: { kind: "sending", key: `${action}|${++placeSequence}`, code, side: r.side, price: isLimit ? r.price : 0, quantity: r.quantity, listedWhenIn: r.listedWhenIn, credit: r.funding === "credit", ...(afterHours === undefined ? {} : { afterHours: afterHours.session }) },
      starting: afterHours === undefined ? statusOfSending(r.side, r.quantity, r.price, orderType) : statusOfSendingAfterHours(r.side, r.quantity, afterHours.session),
      call: async (commandId) => {
        const mine = placeFlights.open({ account: accountRef, code, side: r.side, price: isLimit ? r.price : 0 });
        flight = mine;
        try {
          const funding = r.funding === undefined || r.funding === "cash" ? {} : { funding: r.funding };
          const typeFields = afterHours !== undefined
            ? { afterHours: afterHours.session }
            : r.orderType === undefined
              ? { price: r.price }
              : isLimit
                ? { price: r.price, orderType: "limit" as const }
                : { orderType };
          return await placeOrder({ ...accountField(accountRef), commandId, code, side: r.side, quantity: r.quantity, venue: sendVenue, confirmHighValue: r.confirmHighValue, ...typeFields, ...funding }, mine);
        } finally {
          mine.land();
        }
      },
      describe: (command) => {
        const sweep = sweepOf();
        if (sweep !== null && (command.state !== "rejected" || neverLeft(command))) return sweep.status();
        const orderNo = acceptedOrderNo(command);
        const noted = command.note !== undefined;
        const filled = orderNo === null || accountRef === null || (r.margin ?? 0) > 0 || noted ? null : noticesOf(queryClient).fillSeen(accountRef, orderNo);
        const reported = statusOfCommand(command);
        const shown = afterHours !== undefined && command.state === "accepted" && !noted ? { ...reported, text: afterHoursAcceptedText(orderSideLabel(r.side, r.funding === "credit"), r.quantity, afterHours) } : reported;
        return filled === null ? withMargin(shown, r.margin ?? 0) : statusOfFill(filled);
      },
      settled: (command) => {
        if (!isLimit && afterHours === undefined) return [];
        const orderNo = acceptedOrderNo(command);
        if (orderNo === null) return [];
        const order = afterHours === undefined
          ? openOrderOf(orderNo, code, venue, r.side, r.price, r.quantity, r.funding === "credit")
          : openOrderOf(orderNo, code, sendVenue, r.side, 0, r.quantity, r.funding === "credit", afterHours.session);
        return [{ kind: "placed", code, order }];
      },
      onResult: (command) => {
        const sweep = sweepOf();
        if (command.state === "accepted") playOrderSound(r.side === "buy" ? "buy-accepted" : "sell-accepted");
        if (command.state === "rejected" && !(sweep !== null && neverLeft(command))) signalOrderRejected();
        if (commandStalesOrders(command)) void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
        if (sweep === null) return;
        const orderNo = acceptedOrderNo(command);
        if (orderNo === null) sweep.settle(1, placeOutcomes(command));
        else cancelListed(sweep, orderNo, r.quantity, "filled");
      },
      failed: (error) => {
        const sweep = sweepOf();
        if (sweep === null) return null;
        const unsent = error instanceof OrderNotSent;
        const unknown = isUnanswered(error) && !unsent;
        sweep.settle(1, unknown ? [{ kind: "unknownPlace" }] : unsent ? [{ kind: "unsent" }] : []);
        return unknown || unsent ? sweep.status() : null;
      },
    });
  }, [code, symbolName, venue, enqueue, accountRef, broker, queryClient, cancelListed]);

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
        refusal: () => (guardRef.current?.isBlocked() ? guardRef.current.onBlocked().text : null),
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

  const cancelAsBatch: (targets: readonly PriceGroup[], sweep: CancelSweep | null, cancelPrices: CancelRoute["cancelPrices"]) => void = useCallback((targets: readonly PriceGroup[], sweep: CancelSweep | null, cancelPrices: CancelRoute["cancelPrices"]) => {
    const mine = targets.flatMap((group) => group.orders.map((order) => order.orderNo)).filter((orderNo) => !cancelHolds.held(holdKeyOf(orderNo)));
    if (mine.length === 0) return;
    sweep?.expect(mine.length);
    const prices = targets.filter((group) => group.orders.some((order) => mine.includes(order.orderNo))).map(({ side, price }) => ({ side, price }));
    const action = cancelPricesAction(code, prices);
    const priceMark = ({ side, price }: { readonly side: OrderSide; readonly price: number }) =>
      ({ kind: "canceling-price", key: cancelBatchAction(code, side, price), code, side, price }) as const;
    const orderMarkKey = (orderNo: string) => `${action}|order|${orderNo}`;
    const [first, ...rest] = prices;
    enqueue<CancelBatchResult>({
      action,
      symbolCode: code,
      symbolName,
      coalesce: false,
      lanes: mine,
      holds: mine.map(holdKeyOf),
      ...(sweep === null ? {} : { sweepShare: { sweep, units: mine.length } }),
      mark: priceMark(first!),
      alsoMarks: rest.map(priceMark),
      starting: sweep?.status() ?? statusOfCanceling(rest.length === 0 ? first : undefined),
      call: async (batchId, report) => {
        const joined: (() => void)[] = [];
        const marked: string[] = [];
        try {
          return await cancelPrices({ ...accountField(accountRef), batchId: sweep?.batchId ?? batchId, code, prices }, {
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
      failed: (error) => {
        if (sweep === null) return null;
        sweep.settle(mine.length, failedCancelShare(error, (renewed) => cancelAsBatch(targets, renewed, cancelPrices)));
        return sweep.status();
      },
    });
  }, [code, symbolName, enqueue, accountRef, holdKeyOf, windowId, writeScope, queryClient]);

  const cancelPrices = useCallback((targets: readonly PriceGroup[]) => {
    const flying = guardRef.current?.isBlocked() ? [] : placeFlights.unswept(accountRef, code, targets);
    const route = cancelRoute();
    const sweep = flying.length === 0 ? null : createCancelSweep(newIdFor("batch|"), retryLabelOf(accountText), (renewed) => {
      followSweep(renewed);
      setStatusEntry({ status: renewed.status(), symbolCode: code, symbolName, sweep: renewed });
    });
    if (sweep !== null) {
      sweep.expect(flying.length);
      followSweep(sweep);
    }
    if (route !== null) cancelAsBatch(targets, sweep, route.cancelPrices);
    if (sweep === null) {
      if (guardRef.current?.isBlocked()) say(guardRef.current.onBlocked());
      return;
    }
    for (const flight of flying) flight.ask(sweep);
    setStatusEntry({ status: sweep.status(), symbolCode: code, symbolName, sweep });
  }, [accountRef, accountText, code, symbolName, cancelAsBatch, followSweep, say]);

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
