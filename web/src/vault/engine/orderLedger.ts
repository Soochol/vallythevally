import type { OrderAuditOrigin } from "../../api/generated/contract/OrderAuditOrigin";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpen } from "../../api/generated/contract/OrderIntentOpen";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";

export interface EngineSyncOrder {
  readonly key: string;
  readonly command: OrderCommand;
  readonly atMs: number;
  readonly sendStarted: boolean;
}

export interface EngineSync {
  readonly orders: readonly EngineSyncOrder[];
  readonly claimed: readonly string[];
}

export const ORDER_WINDOW_MS = 24 * 3_600_000;

export const accountRefOfTarget = (target: { readonly broker: string; readonly brokerAccount: string }): string => `${target.broker}:${target.brokerAccount}`;

export const accountRefOfRow = (row: OrderIntentOpen): string => accountRefOfTarget(row.command.target);

export const takesLedger = (held: OrderLedgerSnapshot | null, next: OrderLedgerSnapshot): boolean => held === null || next.version >= held.version;

export const holdsOrders = (snapshot: OrderLedgerSnapshot | null, accountRef: string, exceptKey: string | null = null, sinceMs = -Infinity): boolean =>
  snapshot !== null && snapshot.open.some((row) => row.command.type === "place" && row.atMs >= sinceMs && row.idempotencyKey !== exceptKey && accountRefOfRow(row) === accountRef);

export const isOpen = (snapshot: OrderLedgerSnapshot | null, key: string): boolean => snapshot !== null && snapshot.open.some((row) => row.idempotencyKey === key);

export function engineSyncOf(snapshot: OrderLedgerSnapshot, skips: (key: string) => boolean = () => false, origin: OrderAuditOrigin = "web"): EngineSync {
  const orders = snapshot.open
    .filter((row) => row.origin === origin && row.command.type === "place" && !skips(row.idempotencyKey))
    .map((row) => ({ key: row.idempotencyKey, command: row.command, atMs: row.atMs, sendStarted: row.sendStarted }));
  return { orders, claimed: snapshot.claimed };
}

export type LedgerListener = (snapshot: OrderLedgerSnapshot) => void;

export class OrderLedgerCache {
  private held: OrderLedgerSnapshot | null = null;
  private readonly listeners = new Set<LedgerListener>();

  get snapshot(): OrderLedgerSnapshot | null {
    return this.held;
  }

  get version(): number | null {
    return this.held?.version ?? null;
  }

  apply(next: OrderLedgerSnapshot): boolean {
    if (!takesLedger(this.held, next)) return false;
    this.held = next;
    for (const listener of [...this.listeners]) listener(next);
    return true;
  }

  behind(heardVersion: number): boolean {
    return this.held === null || heardVersion > this.held.version;
  }

  holds(accountRef: string, exceptKey: string | null = null): boolean {
    return holdsOrders(this.held, accountRef, exceptKey);
  }

  isOpen(key: string): boolean {
    return isOpen(this.held, key);
  }

  listen(listener: LedgerListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
