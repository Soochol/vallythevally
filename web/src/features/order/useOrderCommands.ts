import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OrderConfirmRequest } from "./OrderConfirm";
import { createOrderCommands, type OrderCommandContext, type OrderCommands } from "./orderCommand";
import { cashBuyReserve, reservedCashFor } from "./cashBuyReserve";
import { pendingWrites } from "./pendingWrites";
import type { OrderWrites } from "./useOrderWrites";

export interface BoundOrderCommands extends OrderCommands {
  readonly confirm: OrderConfirmRequest | null;
  readonly clearConfirm: () => void;
}

export function useOrderCommands(
  context: OrderCommandContext,
  writes: OrderWrites,
  onRememberEntry: (quantity: number, usedAt: number) => void,
  onClearBuyRatio: () => void,
  onDisableBookReplay: () => void,
  isReplayLockedNow: () => boolean,
): BoundOrderCommands {
  const [confirm, setConfirm] = useState<OrderConfirmRequest | null>(null);
  const contextRef = useRef(context);
  contextRef.current = context;
  const writesRef = useRef(writes);
  writesRef.current = writes;
  const rememberRef = useRef(onRememberEntry);
  rememberRef.current = onRememberEntry;
  const clearBuyRatioRef = useRef(onClearBuyRatio);
  clearBuyRatioRef.current = onClearBuyRatio;
  const disableBookReplayRef = useRef(onDisableBookReplay);
  disableBookReplayRef.current = onDisableBookReplay;
  const replayLockedNowRef = useRef(isReplayLockedNow);
  replayLockedNowRef.current = isReplayLockedNow;

  const commands = useMemo(
    () =>
      createOrderCommands(() => contextRef.current, {
        place: (request) => writesRef.current.place(request),
        modifyAll: (orders, price) => writesRef.current.modifyAll(orders, price),
        amendAll: (batch) => writesRef.current.amendAll(batch),
        cancelOne: (orderNo) => writesRef.current.cancelOne(orderNo),
        cancelPrices: (targets) => writesRef.current.cancelPrices(targets),
        say: (status) => writesRef.current.say(status),
        setConfirm: (request) => setConfirm(request),
        rememberEntry: (quantity, usedAt) => rememberRef.current(quantity, usedAt),
        clearBuyRatio: () => clearBuyRatioRef.current(),
        disableBookReplay: () => disableBookReplayRef.current(),
        readPending: () => pendingWrites.snapshot(),
        readExtraCashReserved: (account, basis) => {
          if (basis === undefined) return 0;
          const live = reservedCashFor(cashBuyReserve.snapshot(), account, basis.fetchedSeq);
          return Math.max(0, live - basis.reserved);
        },
        nowMs: () => Date.now(),
      }, () => replayLockedNowRef.current()),
    [],
  );

  const replayLocked = context.replayLocked;
  useEffect(() => {
    if (replayLocked) setConfirm(null);
  }, [replayLocked]);

  const clearConfirm = useCallback(() => setConfirm(null), []);
  return useMemo(() => ({ ...commands, confirm, clearConfirm }), [commands, confirm, clearConfirm]);
}
