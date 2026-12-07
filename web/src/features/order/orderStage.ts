import type { OrderAuditOrigin } from "../../api/generated/contract/OrderAuditOrigin";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderIntentOpen } from "../../api/generated/contract/OrderIntentOpen";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import { ORDER_WINDOW_MS } from "../../vault/engine/orderLedger";

export const STAGE_SHOW_AFTER_MS = 1_500;
export const CLOSED_SHOW_MS = 30_000;

export type EngineView = "probing" | "manual" | "decided" | "accepted";

export type OpenStage = "checking" | "manual" | "outside" | "recording";

export type ClosedView = { readonly kind: "placed"; readonly orderNo: string | null } | { readonly kind: "not_placed" } | { readonly kind: "acknowledged" };

const VIEW_ORDER: Readonly<Record<EngineView, number>> = { probing: 0, manual: 1, decided: 2, accepted: 3 };

export const ENGINE_VIEWS: readonly EngineView[] = ["probing", "manual", "decided", "accepted"];

export const advanceView = (held: EngineView | undefined, next: EngineView): EngineView => (held === undefined || VIEW_ORDER[next] > VIEW_ORDER[held] ? next : held);

export const fromOtherDevice = (origin: OrderAuditOrigin): boolean => origin === "app" || origin === "gateway";

export function openStageOf(row: OrderIntentOpen, view: EngineView | undefined, engineUp: boolean): OpenStage {
  if (view === "manual") return "manual";
  if (view === "accepted") return "recording";
  if (view !== undefined) return "checking";
  if (fromOtherDevice(row.origin)) return "outside";
  return engineUp ? "checking" : "manual";
}

export const shownYet = (firstSeenMs: number, nowMs: number): boolean => nowMs - firstSeenMs >= STAGE_SHOW_AFTER_MS;

export function closedViewOf(result: OrderAuditResult, origin: OrderAuditOrigin | null): ClosedView | null {
  switch (result.result) {
    case "accepted":
      return { kind: "placed", orderNo: result.orderNo };
    case "duplicate":
      return { kind: "placed", orderNo: null };
    case "refused":
      return { kind: "not_placed" };
    case "unknown":
      return null;
    case "resolved":
      if (result.orderNo !== undefined) return { kind: "placed", orderNo: result.orderNo };
      return result.by === "user" && origin !== null && fromOtherDevice(origin) ? { kind: "acknowledged" } : { kind: "not_placed" };
  }
}

export interface StageLine {
  readonly key: string;
  readonly row: OrderIntentOpen;
  readonly stage: OpenStage;
}

export function openLinesOf(snapshot: OrderLedgerSnapshot | null, views: ReadonlyMap<string, EngineView>, engineUp: boolean, firstSeen: ReadonlyMap<string, number>, nowMs: number): StageLine[] {
  if (snapshot === null) return [];
  return snapshot.open
    .filter((row) => row.command.type === "place" && row.atMs >= nowMs - ORDER_WINDOW_MS && shownYet(firstSeen.get(row.idempotencyKey) ?? nowMs, nowMs))
    .map((row) => ({ key: row.idempotencyKey, row, stage: openStageOf(row, views.get(row.idempotencyKey), engineUp) }));
}
