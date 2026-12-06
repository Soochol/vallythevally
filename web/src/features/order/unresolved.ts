import { create } from "zustand";
import type { BrokerAccountRef } from "../../api/generated/contract/BrokerAccountRef";
import type { OrderAuditOrigin } from "../../api/generated/contract/OrderAuditOrigin";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderResolvedBy } from "../../api/generated/contract/OrderResolvedBy";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderUnresolved } from "../../api/generated/contract/OrderUnresolved";

export type UnresolvedStage = "checking" | "manual" | "outside" | "resolved";

export type UnresolvedListEntry = OrderUnresolved & { readonly origin?: OrderAuditOrigin };

export interface UnresolvedLine {
  readonly key: string;
  readonly accountRef: string;
  readonly stage: UnresolvedStage;
  readonly orderNo: string | null;
  readonly by: OrderResolvedBy | null;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly quantity: number;
  readonly price: number | null;
}

export type UnresolvedNote = Omit<UnresolvedLine, "stage" | "orderNo" | "by">;

export const RESOLVED_SHOW_MS = 30_000;

interface UnresolvedState {
  readonly lines: Readonly<Record<string, UnresolvedLine>>;
  note(line: UnresolvedNote): void;
  merge(orders: readonly UnresolvedListEntry[]): void;
  manual(key: string): void;
  outside(key: string): void;
  resolved(key: string, orderNo: string | null, by: OrderResolvedBy): void;
  cleared(key: string): void;
  dismiss(key: string): void;
  reset(): void;
}

const MAX_SETTLED_KEYS = 2_000;
const settledKeys = new Set<string>();
const manualKeys = new Set<string>();
const outsideKeys = new Set<string>();
const expiries = new Map<string, ReturnType<typeof setTimeout>>();

export const accountRefOfTarget = (target: { readonly broker: string; readonly brokerAccount: string }): string => `${target.broker}:${target.brokerAccount}`;

export function noteOfCommand(key: string, command: OrderCommand): UnresolvedNote | null {
  if (command.type !== "place") return null;
  return { key, accountRef: accountRefOfTarget(command.target), symbol: command.symbol, side: command.side, quantity: command.quantity, price: command.price.kind === "limit" ? command.price.price : null };
}

export const useUnresolvedStore = create<UnresolvedState>((set, get) => {
  const add = (note: UnresolvedNote): void => {
    if (settledKeys.has(note.key) || get().lines[note.key] !== undefined) return;
    const stage: UnresolvedStage = outsideKeys.has(note.key) ? "outside" : manualKeys.has(note.key) ? "manual" : "checking";
    set((state) => ({ lines: { ...state.lines, [note.key]: { ...note, stage, orderNo: null, by: null } } }));
  };
  const drop = (key: string): void => {
    const timer = expiries.get(key);
    if (timer !== undefined) clearTimeout(timer);
    expiries.delete(key);
    set((state) => {
      if (state.lines[key] === undefined) return state;
      const { [key]: _gone, ...rest } = state.lines;
      return { lines: rest };
    });
  };
  const settle = (key: string): void => {
    if (!settledKeys.has(key) && settledKeys.size >= MAX_SETTLED_KEYS) {
      const oldest = settledKeys.values().next().value;
      if (oldest !== undefined) settledKeys.delete(oldest);
    }
    settledKeys.add(key);
    manualKeys.delete(key);
    outsideKeys.delete(key);
  };
  return {
    lines: {},
    note: add,
    merge: (orders) => {
      for (const order of orders) {
        const note = noteOfCommand(order.idempotencyKey, order.command);
        if (note === null) continue;
        const fromOutside = order.origin === "app" || order.origin === "gateway";
        if (fromOutside && !settledKeys.has(note.key)) {
          outsideKeys.add(note.key);
          manualKeys.delete(note.key);
        }
        add(note);
        if (fromOutside) {
          const line = get().lines[note.key];
          if (line !== undefined && line.stage !== "resolved" && line.stage !== "outside") {
            set((state) => ({ lines: { ...state.lines, [note.key]: { ...line, stage: "outside" } } }));
          }
        }
      }
    },
    manual: (key) => {
      if (settledKeys.has(key) || outsideKeys.has(key)) return;
      manualKeys.add(key);
      const line = get().lines[key];
      if (line === undefined || line.stage !== "checking") return;
      set((state) => ({ lines: { ...state.lines, [key]: { ...line, stage: "manual" } } }));
    },
    outside: (key) => {
      if (settledKeys.has(key)) return;
      outsideKeys.add(key);
      manualKeys.delete(key);
      const line = get().lines[key];
      if (line === undefined || line.stage === "resolved" || line.stage === "outside") return;
      set((state) => ({ lines: { ...state.lines, [key]: { ...line, stage: "outside" } } }));
    },
    resolved: (key, orderNo, by) => {
      settle(key);
      const line = get().lines[key];
      if (line === undefined) return;
      set((state) => ({ lines: { ...state.lines, [key]: { ...line, stage: "resolved", orderNo, by } } }));
      const previous = expiries.get(key);
      if (previous !== undefined) clearTimeout(previous);
      expiries.set(key, setTimeout(() => drop(key), RESOLVED_SHOW_MS));
    },
    cleared: (key) => {
      settle(key);
      if (get().lines[key]?.stage !== "resolved") drop(key);
    },
    dismiss: drop,
    reset: () => {
      for (const timer of expiries.values()) clearTimeout(timer);
      expiries.clear();
      settledKeys.clear();
      manualKeys.clear();
      outsideKeys.clear();
      set({ lines: {} });
    },
  };
});

export const linesOf = (lines: UnresolvedState["lines"], accountRef: string): UnresolvedLine[] => Object.values(lines).filter((line) => line.accountRef === accountRef);

export const holdsOrders = (lines: UnresolvedState["lines"], accountRef: string, exceptKey: string | null = null): boolean =>
  Object.values(lines).some((line) => line.accountRef === accountRef && line.stage !== "resolved" && line.key !== exceptKey);

export interface OrderFence {
  engineRoute(target: BrokerAccountRef): boolean;
  held(accountRef: string, exceptKey: string | null): boolean;
  lineOf(key: string): UnresolvedLine | undefined;
  note(line: UnresolvedNote): void;
  resolved?(key: string, orderNo: string | null, by: OrderResolvedBy): void;
}

export function createOrderFence(engineRoute: OrderFence["engineRoute"]): OrderFence {
  return {
    engineRoute,
    held: (accountRef, exceptKey) => holdsOrders(useUnresolvedStore.getState().lines, accountRef, exceptKey),
    lineOf: (key) => useUnresolvedStore.getState().lines[key],
    note: (line) => useUnresolvedStore.getState().note(line),
    resolved: (key, orderNo, by) => useUnresolvedStore.getState().resolved(key, orderNo, by),
  };
}
