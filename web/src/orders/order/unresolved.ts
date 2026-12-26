import { create } from "zustand";
import type { BrokerAccountRef } from "../../api/generated/contract/BrokerAccountRef";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderIntentOpen } from "../../api/generated/contract/OrderIntentOpen";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import type { OrderResolvedBy } from "../../api/generated/contract/OrderResolvedBy";
import type { OrderSide } from "../../api/generated/OrderSide";
import { accountRefOfRow, answerDueMs, holdsOrders as ledgerHolds, takesLedger } from "../../vault/engine/orderLedger";
import { CLOSED_SHOW_MS, advanceView, closedViewOf, openLinesOf, shownYet, STAGE_SHOW_AFTER_MS, type ClosedView, type EngineView, type OpenStage } from "./orderStage";

export type UnresolvedStage = OpenStage | "resolved";

export interface UnresolvedLine {
  readonly key: string;
  readonly accountRef: string;
  readonly stage: UnresolvedStage;
  readonly closed: ClosedView | null;
  readonly by: OrderResolvedBy | null;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly quantity: number;
  readonly price: number | null;
}

interface ClosedLine {
  readonly row: OrderIntentOpen;
  readonly view: ClosedView;
  readonly by: OrderResolvedBy | null;
}

export interface UnresolvedState {
  readonly ledger: OrderLedgerSnapshot | null;
  readonly views: Readonly<Record<string, EngineView>>;
  readonly engineUp: boolean;
  readonly firstSeen: Readonly<Record<string, number>>;
  readonly gone: Readonly<Record<string, OrderIntentOpen>>;
  readonly closed: Readonly<Record<string, ClosedLine>>;
  readonly nowMs: number;
  applyLedger(snapshot: OrderLedgerSnapshot, nowMs?: number): boolean;
  view(key: string, view: EngineView): void;
  setEngineUp(up: boolean): void;
  close(key: string, result: OrderAuditResult, nowMs?: number): void;
  forget(keys: readonly string[]): void;
  tick(nowMs: number): void;
  dismiss(key: string): void;
  reset(): void;
}

const MAX_KNOWN_RESULTS = 2_000;

export const RECHECK_MS = 600_000;

interface KnownResult {
  readonly view: ClosedView;
  readonly atMs: number;
  readonly replaceable: boolean;
  readonly shown: boolean;
}

const knownResults = new Map<string, KnownResult>();
const expiries = new Map<string, ReturnType<typeof setTimeout>>();

const numberedView = (view: ClosedView): boolean => view.kind === "placed" && view.orderNo !== null;

const sameView = (held: ClosedView, next: ClosedView): boolean => held.kind === next.kind && (held.kind !== "placed" || next.kind !== "placed" || held.orderNo === next.orderNo);

const serverMayReplace = (result: OrderAuditResult): boolean => result.result === "resolved" && result.orderNo === undefined;

const remember = (key: string, known: KnownResult): void => {
  knownResults.delete(key);
  knownResults.set(key, known);
  if (knownResults.size > MAX_KNOWN_RESULTS) {
    const oldest = knownResults.keys().next().value;
    if (oldest !== undefined) knownResults.delete(oldest);
  }
};

export const accountRefOfTarget = (target: { readonly broker: string; readonly brokerAccount: string }): string => `${target.broker}:${target.brokerAccount}`;

const omit = <T,>(record: Readonly<Record<string, T>>, keys: readonly string[]): Record<string, T> => {
  const next = { ...record };
  for (const key of keys) delete next[key];
  return next;
};

const drawnAsLine = (state: Pick<UnresolvedState, "closed" | "gone" | "firstSeen">, key: string, nowMs: number): boolean => {
  if (state.closed[key] !== undefined || state.gone[key] !== undefined) return true;
  const seen = state.firstSeen[key];
  return seen !== undefined && shownYet(seen, nowMs);
};

const lineOfRow = (row: OrderIntentOpen, stage: UnresolvedStage, closed: ClosedView | null, by: OrderResolvedBy | null): UnresolvedLine | null => {
  const command = row.command;
  if (command.type !== "place") return null;
  return { key: row.idempotencyKey, accountRef: accountRefOfRow(row), stage, closed, by, symbol: command.symbol, side: command.side, quantity: command.quantity, price: command.price.kind === "limit" ? command.price.price : command.price.kind === "stop_limit" ? command.price.limit : null };
};

export const useUnresolvedStore = create<UnresolvedState>((set, get) => {
  const drop = (key: string): void => {
    const timer = expiries.get(key);
    if (timer !== undefined) clearTimeout(timer);
    expiries.delete(key);
    set((state) => (state.closed[key] === undefined ? state : { closed: omit(state.closed, [key]) }));
  };
  return {
    ledger: null,
    views: {},
    engineUp: false,
    firstSeen: {},
    gone: {},
    closed: {},
    nowMs: 0,
    applyLedger: (snapshot, nowMs = Date.now()) => {
      const state = get();
      if (!takesLedger(state.ledger, snapshot)) return false;
      const open = new Set(snapshot.open.map((row) => row.idempotencyKey));
      const firstSeen: Record<string, number> = {};
      for (const row of snapshot.open) firstSeen[row.idempotencyKey] = state.firstSeen[row.idempotencyKey] ?? nowMs;
      const gone: Record<string, OrderIntentOpen> = { ...state.gone };
      for (const row of state.ledger?.open ?? []) {
        const seen = state.firstSeen[row.idempotencyKey];
        if (!open.has(row.idempotencyKey) && seen !== undefined && nowMs - seen >= STAGE_SHOW_AFTER_MS && row.command.type === "place") gone[row.idempotencyKey] = row;
      }
      const views: Record<string, EngineView> = {};
      for (const [key, view] of Object.entries(state.views)) if (open.has(key)) views[key] = view;
      set({ ledger: snapshot, firstSeen, gone: omit(gone, [...open]), views, nowMs: Math.max(state.nowMs, nowMs) });
      return true;
    },
    view: (key, view) => {
      const held = get().views[key];
      const next = advanceView(held, view);
      if (next !== held) set((state) => ({ views: { ...state.views, [key]: next } }));
    },
    setEngineUp: (up) => {
      if (get().engineUp !== up) set(up ? { engineUp: true } : { engineUp: false, views: {} });
    },
    close: (key, result, nowMs = Date.now()) => {
      const state = get();
      const row = state.gone[key] ?? state.ledger?.open.find((open) => open.idempotencyKey === key) ?? state.closed[key]?.row;
      const view = closedViewOf(result, row?.origin ?? null);
      if (view === null) return;
      const held = knownResults.get(key);
      if (held !== undefined && numberedView(held.view) && !numberedView(view)) {
        set({ gone: omit(state.gone, [key]) });
        return;
      }
      const repeated = held !== undefined && sameView(held.view, view);
      const shown = repeated && held.shown;
      const lineRow = row?.command.type === "place" && drawnAsLine(state, key, nowMs) ? row : null;
      const known = { view, atMs: repeated ? held.atMs : nowMs, replaceable: serverMayReplace(result), shown: shown || lineRow !== null };
      if (repeated) knownResults.set(key, known);
      else remember(key, known);
      set({ gone: omit(state.gone, [key]) });
      if (lineRow === null || shown) return;
      const by = result.result === "resolved" ? result.by : null;
      set((current) => ({ closed: { ...current.closed, [key]: { row: lineRow, view, by } } }));
      const previous = expiries.get(key);
      if (previous !== undefined) clearTimeout(previous);
      expiries.set(key, setTimeout(() => drop(key), CLOSED_SHOW_MS));
    },
    forget: (keys) => set((state) => ({ gone: omit(state.gone, keys) })),
    tick: (nowMs) => set((state) => (nowMs > state.nowMs ? { nowMs } : state)),
    dismiss: drop,
    reset: () => {
      for (const timer of expiries.values()) clearTimeout(timer);
      expiries.clear();
      knownResults.clear();
      set({ ledger: null, views: {}, engineUp: false, firstSeen: {}, gone: {}, closed: {}, nowMs: 0 });
    },
  };
});

export const closedResultOf = (key: string): ClosedView | undefined => knownResults.get(key)?.view;

export const settledKey = (state: Pick<UnresolvedState, "closed">, key: string): boolean => state.closed[key] !== undefined || knownResults.has(key);

export const recheckedKeys = (nowMs: number, max: number): string[] => {
  const keys: string[] = [];
  for (const [key, known] of knownResults) if (known.replaceable && known.atMs >= nowMs - RECHECK_MS) keys.push(key);
  return keys.slice(-max);
};

export function linesOf(state: Pick<UnresolvedState, "ledger" | "views" | "engineUp" | "firstSeen" | "closed" | "nowMs">, accountRef: string): UnresolvedLine[] {
  const views = new Map(Object.entries(state.views));
  const firstSeen = new Map(Object.entries(state.firstSeen));
  const open = openLinesOf(state.ledger, views, state.engineUp, firstSeen, state.nowMs).flatMap((line) => {
    const made = state.closed[line.key] === undefined ? lineOfRow(line.row, line.stage, null, null) : null;
    return made === null ? [] : [made];
  });
  const closed = Object.values(state.closed).flatMap((line) => {
    const made = lineOfRow(line.row, "resolved", line.view, line.by);
    return made === null ? [] : [made];
  });
  return [...open, ...closed].filter((line) => line.accountRef === accountRef);
}

const engineHolding = (view: EngineView | undefined): boolean => view === "probing" || view === "manual";

export const holdsOrders = (state: Pick<UnresolvedState, "ledger" | "nowMs" | "views">, accountRef: string, exceptKey: string | null = null, nowMs = state.nowMs): boolean =>
  ledgerHolds(state.ledger, accountRef, nowMs, exceptKey, (key) => engineHolding(state.views[key]));

export const nextRevealMs = (state: Pick<UnresolvedState, "firstSeen" | "nowMs" | "ledger">): number | null => {
  const lines = Object.values(state.firstSeen).map((seen) => seen + STAGE_SHOW_AFTER_MS);
  const fences = (state.ledger?.open ?? []).map(answerDueMs);
  const waiting = [...lines, ...fences].filter((at) => at > state.nowMs);
  return waiting.length === 0 ? null : Math.min(...waiting);
};

export interface OrderFence {
  engineRoute(target: BrokerAccountRef): boolean;
  held(accountRef: string, exceptKey: string | null): boolean;
  closedOf(key: string): ClosedView | undefined;
  ask(key: string): void;
  settled(key: string, result: OrderAuditResult | null, ledger: OrderLedgerSnapshot | null): void;
}

export interface OrderFenceDeps {
  readonly engineRoute: OrderFence["engineRoute"];
  readonly ask?: (key: string) => void;
  readonly apply?: (ledger: OrderLedgerSnapshot) => void;
  readonly now?: () => number;
}

export function createOrderFence(deps: OrderFenceDeps): OrderFence {
  return {
    engineRoute: deps.engineRoute,
    held: (accountRef, exceptKey) => {
      const state = useUnresolvedStore.getState();
      return holdsOrders(state, accountRef, exceptKey, Math.max(state.nowMs, deps.now?.() ?? state.nowMs));
    },
    closedOf: closedResultOf,
    ask: (key) => deps.ask?.(key),
    settled: (key, result, ledger) => {
      const store = useUnresolvedStore.getState();
      if (result !== null) {
        store.close(key, result, deps.now?.());
        const known = closedResultOf(key);
        if (known !== undefined && !numberedView(known)) deps.ask?.(key);
      }
      if (ledger === null) return;
      if (deps.apply !== undefined) deps.apply(ledger);
      else store.applyLedger(ledger);
    },
  };
}
