import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";

export const PENDING_MEMORY_MS = 30_000;

export type PendingState = "sending" | "canceling" | "modifying";

interface Stamped {
  readonly code: string;
  readonly since: number;
  readonly owner?: string;
  readonly scope?: string;
  readonly afterHours?: AfterHoursSession;
}

export type PendingWriteFilter =
  | { readonly code: string; readonly owner?: string; readonly scope?: string }
  | { readonly owner: string; readonly code?: string; readonly scope?: string }
  | { readonly scope: string; readonly code?: string; readonly owner?: string };

export type PendingWrite = Stamped & (
  | { readonly kind: "sending"; readonly key: string; readonly side: OrderSide; readonly price: number; readonly stopPrice?: number; readonly quantity: number; readonly listedWhenIn: number; readonly credit?: boolean }
  | { readonly kind: "canceling"; readonly key: string; readonly orderNo: string }
  | { readonly kind: "canceling-price"; readonly key: string; readonly side: OrderSide; readonly price: number }
  | { readonly kind: "modifying"; readonly key: string; readonly orderNo: string }
  | { readonly kind: "failed"; readonly key: string; readonly orderNo: string }
  | { readonly kind: "placed"; readonly order: TradingOpenOrder; readonly replaces?: string }
  | { readonly kind: "gone"; readonly orderNo: string }
);

type Unstamped<T> = T extends unknown ? Omit<T, "since"> : never;

export type PendingDraft = Unstamped<PendingWrite>;

const isRemembered = (write: PendingWrite | PendingDraft): boolean => write.kind === "placed" || write.kind === "gone" || write.kind === "failed";

export const isExpired = (write: PendingWrite, now: number): boolean => isRemembered(write) && now - write.since > PENDING_MEMORY_MS;

export interface OpenOrdersFetch {
  readonly orders: readonly TradingOpenOrder[];
  readonly at: number;
}

export function settleAgainstOpenOrders(writes: readonly PendingWrite[], code: string, fetched: OpenOrdersFetch): readonly PendingWrite[] {
  const listed = new Set(fetched.orders.map((order) => order.orderNo));
  return writes.filter((write) => {
    if (write.code !== code) return true;
    if (write.kind === "placed") return fetched.at < write.since || (!listed.has(write.order.orderNo) && write.replaces !== undefined && listed.has(write.replaces));
    if (write.kind === "gone") return listed.has(write.orderNo);
    if (write.kind === "failed") return fetched.at < write.since || listed.has(write.orderNo);
    return true;
  });
}

export interface PendingWrites {
  begin(draft: PendingDraft): void;
  resolve(key: string, replacements: readonly PendingDraft[]): void;
  observe(code: string, fetched: OpenOrdersFetch): void;
  forget(code: string, orderNo: string): void;
  has(key: string): boolean;
  clear(target?: string | PendingWriteFilter): void;
  sweep(): void;
  subscribe(listener: () => void): () => void;
  snapshot(): readonly PendingWrite[];
}

const keyOf = (write: PendingWrite): string | null => "key" in write ? write.key : null;

const matchesFilter = (write: PendingWrite, filter: PendingWriteFilter): boolean =>
  (filter.code === undefined || write.code === filter.code)
  && (filter.owner === undefined || write.owner === filter.owner)
  && (filter.scope === undefined || write.scope === filter.scope);

export function createPendingWrites(now: () => number = Date.now): PendingWrites {
  let writes: readonly PendingWrite[] = [];
  const listeners = new Set<() => void>();
  const set = (next: readonly PendingWrite[]) => {
    if (next.length === writes.length && next.every((write, index) => write === writes[index])) return;
    writes = next;
    for (const listener of listeners) listener();
  };
  const stamp = (draft: PendingDraft): PendingWrite => ({ ...draft, since: now() }) as PendingWrite;
  const sweep = () => set(writes.filter((write) => !isExpired(write, now())));
  const remember = (drafts: readonly PendingDraft[]) => {
    if (drafts.some(isRemembered)) setTimeout(sweep, PENDING_MEMORY_MS + 1);
  };
  return {
    begin: (draft) => set([...writes, stamp(draft)]),
    resolve(key, replacements) {
      const live = writes.find((write) => keyOf(write) === key);
      if (live === undefined) return;
      const inherited = {
        ...(live.owner !== undefined ? { owner: live.owner } : {}),
        ...(live.scope !== undefined ? { scope: live.scope } : {}),
        ...(live.afterHours !== undefined ? { afterHours: live.afterHours } : {}),
      };
      set([...writes.filter((write) => keyOf(write) !== key), ...replacements.map((draft) => stamp({ ...inherited, ...draft }))]);
      remember(replacements);
    },
    observe: (code, fetched) => set(settleAgainstOpenOrders(writes, code, fetched)),
    forget: (code, orderNo) => set(writes.filter((write) => !(write.kind === "placed" && write.code === code && write.order.orderNo === orderNo))),
    has: (key) => writes.some((write) => keyOf(write) === key),
    clear(target) {
      if (target === undefined) set([]);
      else if (typeof target === "string") set(writes.filter((write) => write.code !== target));
      else set(writes.filter((write) => !matchesFilter(write, target)));
    },
    sweep,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => writes,
  };
}

export const pendingWrites = createPendingWrites();
