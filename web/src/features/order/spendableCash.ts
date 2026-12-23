import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { cashMarginLimit } from "../../orders/order/funds";
import { accountScopeOf } from "./orderQueryKeys";
import type { BuyingPower, Capacity } from "./orderRules";

export const TAKEN_HOLD_TTL_MS = 60_000;
export const MAX_TAKEN_HOLDS = 64;

export interface OrderableReading {
  readonly orderable: TradingOrderable;
  readonly startedSeq: number;
}

export interface CashBasis {
  readonly account: string | null;
  readonly startedSeq: number;
  readonly held: number;
}

export interface CashHold {
  taken(): void;
  returned(): void;
}

export interface SpendableCash {
  read(fetchOrderable: () => Promise<TradingOrderable>): Promise<OrderableReading>;
  hold(commandId: string, account: string | null, amount: number): CashHold;
  basisOf(account: string | null, reading: OrderableReading | undefined): CashBasis;
  capacityNow(capacity: Capacity): Capacity;
  subscribe(listener: () => void): () => void;
  clear(): void;
}

interface Held {
  readonly id: string;
  readonly account: string;
  readonly amount: number;
  readonly taken: { readonly seq: number; readonly at: number } | null;
}

function pruneTaken(holds: readonly Held[], nowMs: number): readonly Held[] {
  const fresh = holds.filter((held) => held.taken !== null && nowMs - held.taken.at <= TAKEN_HOLD_TTL_MS);
  const kept = new Set(fresh.slice(-MAX_TAKEN_HOLDS));
  return holds.filter((held) => held.taken === null || kept.has(held));
}

export function orderableAfterHolds(orderable: TradingOrderable | null, held: number): TradingOrderable | null {
  if (orderable === null || !(held > 0)) return orderable;
  const hadMargin = cashMarginLimit(orderable).marginAvailable;
  const cashAmount = Math.max(0, orderable.cashAmount - held);
  const cashQuantity = orderable.price > 0 ? Math.floor(cashAmount / orderable.price) : 0;
  const marginAmount = orderable.marginAmount === null ? null : hadMargin ? orderable.marginAmount : cashAmount;
  const marginQuantity = orderable.marginQuantity === null ? null : hadMargin ? orderable.marginQuantity : cashQuantity;
  const amount = hadMargin && marginAmount !== null ? marginAmount : cashAmount;
  const quantity = hadMargin && marginQuantity !== null ? marginQuantity : cashQuantity;
  return { ...orderable, amount, quantity, cashAmount, cashQuantity, marginAmount, marginQuantity };
}

function buyingAfterHolds(buying: BuyingPower | null, held: number): BuyingPower | null {
  if (buying === null || buying.funding === "credit") return buying;
  const cashAmount = Math.max(0, buying.cashAmount - held);
  const amount = buying.funding === "cash" || buying.marginAmount === null ? cashAmount : buying.amount;
  return { ...buying, amount, cashAmount };
}

const NOTHING_HELD: CashHold = { taken: () => undefined, returned: () => undefined };

export function createSpendableCash(now: () => number = Date.now): SpendableCash {
  let seq = 0;
  let holds: readonly Held[] = [];
  const listeners = new Set<() => void>();

  const set = (next: readonly Held[]) => {
    if (next.length === holds.length && next.every((held, index) => held === holds[index])) return;
    holds = next;
    for (const listener of listeners) listener();
  };

  const heldSince = (account: string | null, startedSeq: number): number => {
    const scope = accountScopeOf(account);
    return holds.reduce((sum, held) => (held.account === scope && (held.taken === null || held.taken.seq > startedSeq) ? sum + held.amount : sum), 0);
  };

  return {
    async read(fetchOrderable) {
      seq += 1;
      const startedSeq = seq;
      return { orderable: await fetchOrderable(), startedSeq };
    },
    hold(commandId, account, amount) {
      if (!Number.isFinite(amount) || !(amount > 0)) return NOTHING_HELD;
      set([...holds.filter((held) => held.id !== commandId), { id: commandId, account: accountScopeOf(account), amount, taken: null }]);
      return {
        taken() {
          if (!holds.some((held) => held.id === commandId && held.taken === null)) return;
          seq += 1;
          const taken = { seq, at: now() };
          set(pruneTaken(holds.map((held) => (held.id === commandId ? { ...held, taken } : held)), taken.at));
        },
        returned() {
          set(holds.filter((held) => held.id !== commandId));
        },
      };
    },
    basisOf(account, reading) {
      const startedSeq = reading?.startedSeq ?? 0;
      return { account, startedSeq, held: heldSince(account, startedSeq) };
    },
    capacityNow(capacity) {
      const basis = capacity.cashBasis;
      const extra = basis === undefined ? 0 : heldSince(basis.account, basis.startedSeq) - basis.held;
      if (!(extra > 0)) return capacity;
      return {
        ...capacity,
        buying: buyingAfterHolds(capacity.buying, extra),
        ...(capacity.cashBuying === undefined ? {} : { cashBuying: buyingAfterHolds(capacity.cashBuying, extra) }),
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear() {
      set([]);
    },
  };
}

export const spendableCash = createSpendableCash();
