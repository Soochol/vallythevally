import type { OrderAuditOrigin } from "../../api/generated/contract/OrderAuditOrigin";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpen } from "../../api/generated/contract/OrderIntentOpen";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import { ORDER_ANSWER_LATEST_MS } from "../../api/generated/orderAnswerLimit";

export interface EngineSyncOrder {
  readonly key: string;
  readonly command: OrderCommand;
  readonly atMs: number;
  readonly sendStarted: boolean;
  readonly confirmHighValue?: boolean;
}

export interface EngineSync {
  readonly orders: readonly EngineSyncOrder[];
  readonly claimed: readonly string[];
}

export const ORDER_WINDOW_MS = 24 * 3_600_000;

export const accountRefOfTarget = (target: { readonly broker: string; readonly brokerAccount: string }): string => `${target.broker}:${target.brokerAccount}`;

export const accountRefOfRow = (row: OrderIntentOpen): string => accountRefOfTarget(row.command.target);

export const takesLedger = (held: OrderLedgerSnapshot | null, next: OrderLedgerSnapshot): boolean => held === null || next.version >= held.version;

export type TimedRow = OrderIntentOpen & { readonly dueHereMs?: number };

export const answerDueMs = (row: Pick<TimedRow, "atMs" | "dueHereMs">): number => row.dueHereMs ?? row.atMs + ORDER_ANSWER_LATEST_MS;

export const resultUnknown = (row: Pick<TimedRow, "atMs" | "unknownReported" | "dueHereMs">, nowMs: number): boolean => row.unknownReported || nowMs >= answerDueMs(row);

export const onThisClock = <T extends OrderLedgerSnapshot>(snapshot: T, receivedMs: number): T => ({
  ...snapshot,
  open: snapshot.open.map((row) => (Number.isSafeInteger(row.answerLeftMs) ? { ...row, dueHereMs: receivedMs + (row.answerLeftMs as number) } : row)),
});

export const holdsOrders = (snapshot: OrderLedgerSnapshot | null, accountRef: string, nowMs: number, exceptKey: string | null = null, engineHolds: (key: string) => boolean = () => false): boolean =>
  snapshot !== null &&
  snapshot.open.some((row) => row.command.type === "place" && row.atMs >= nowMs - ORDER_WINDOW_MS && (resultUnknown(row, nowMs) || engineHolds(row.idempotencyKey)) && row.idempotencyKey !== exceptKey && accountRefOfRow(row) === accountRef);

export const isOpen = (snapshot: OrderLedgerSnapshot | null, key: string): boolean => snapshot !== null && snapshot.open.some((row) => row.idempotencyKey === key);

export function engineSyncOf(snapshot: OrderLedgerSnapshot, skips: (key: string) => boolean = () => false, origin: OrderAuditOrigin = "web"): EngineSync {
  const orders = snapshot.open
    .filter((row) => row.origin === origin && row.command.type === "place" && !skips(row.idempotencyKey))
    .map((row) => ({ key: row.idempotencyKey, command: row.command, atMs: row.atMs, sendStarted: row.sendStarted, ...(row.confirmHighValue === true ? { confirmHighValue: true } : {}) }));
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

  isOpen(key: string): boolean {
    return isOpen(this.held, key);
  }

  listen(listener: LedgerListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  reset(): void {
    this.held = null;
  }
}
