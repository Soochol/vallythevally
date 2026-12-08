import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";

export interface AccumulateSettingsState {
  readonly paused: boolean;
  readonly dailyLimitWon: number;
}

export interface AccumulateNextRunView {
  readonly ruleId: string;
  readonly nextRunDate: string | null;
}

export interface AccumulateWorkerSnapshot {
  readonly active: boolean;
  readonly paused: boolean;
  readonly dailyLimitWon: number;
  readonly ruleCount: number;
  readonly todaySpentWon: number;
  readonly nextWakeMs: number | null;
  readonly nextRuns: readonly AccumulateNextRunView[];
  readonly pendingCount: number;
}

export interface AccumulateMarketContext {
  readonly currentWon: number | null;
  readonly bestAskWon: number | null;
  readonly halted: boolean;
  readonly viActive: boolean;
}

export interface AccumulateCalendarSync {
  readonly closedDays?: readonly string[];
  readonly openOverrides?: readonly string[];
  readonly extraClosedDays?: readonly string[];
}

export interface AccumulateMarketReplyPayload {
  readonly requestId: number;
  readonly context: AccumulateMarketContext | null;
}

export interface AccumulateSignReplyPayload {
  readonly requestId: number;
  readonly order: SignedOrder | null;
}

export type AccumulateWorkerEvent =
  | { readonly kind: "snapshot"; readonly snapshot: AccumulateWorkerSnapshot }
  | { readonly kind: "market_context_request"; readonly requestId: number; readonly symbol: string; readonly needOrderBook: boolean }
  | { readonly kind: "sign_order_request"; readonly requestId: number; readonly command: OrderCommand; readonly idempotencyKey: string; readonly signedAtMs: number }
  | { readonly kind: "run_recorded"; readonly record: AccumulateRunRecord; readonly detailReason?: string }
  | { readonly kind: "settlement"; readonly ruleId: string; readonly runDate: string; readonly filledQuantity: number; readonly filledAmountWon: number; readonly outcome: "filled" | "unfilled" | "progress" };

export const DEFAULT_DAILY_LIMIT_WON = 1_000_000;
export const DEFAULT_CONFIRM_WON = 100_000_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isWorkerSnapshot(value: unknown): value is AccumulateWorkerSnapshot {
  if (!isRecord(value)) return false;
  return (
    typeof value.active === "boolean" &&
    typeof value.paused === "boolean" &&
    typeof value.dailyLimitWon === "number" &&
    typeof value.ruleCount === "number" &&
    typeof value.todaySpentWon === "number" &&
    (value.nextWakeMs === null || typeof value.nextWakeMs === "number") &&
    Array.isArray(value.nextRuns) &&
    typeof value.pendingCount === "number"
  );
}

export function parseAccumulateWorkerEvent(value: unknown): AccumulateWorkerEvent | null {
  if (!isRecord(value) || typeof value.kind !== "string") return null;
  switch (value.kind) {
    case "snapshot":
      return isWorkerSnapshot(value.snapshot) ? { kind: "snapshot", snapshot: value.snapshot } : null;
    case "market_context_request":
      return typeof value.requestId === "number" && typeof value.symbol === "string" && typeof value.needOrderBook === "boolean"
        ? { kind: "market_context_request", requestId: value.requestId, symbol: value.symbol, needOrderBook: value.needOrderBook }
        : null;
    case "sign_order_request":
      return typeof value.requestId === "number" && isRecord(value.command) && typeof value.idempotencyKey === "string" && typeof value.signedAtMs === "number"
        ? { kind: "sign_order_request", requestId: value.requestId, command: value.command as unknown as OrderCommand, idempotencyKey: value.idempotencyKey, signedAtMs: value.signedAtMs }
        : null;
    case "run_recorded":
      return isRecord(value.record) && typeof value.record.ruleId === "string" && typeof value.record.runDate === "string"
        ? {
            kind: "run_recorded",
            record: value.record as unknown as AccumulateRunRecord,
            ...(typeof value.detailReason === "string" ? { detailReason: value.detailReason } : {}),
          }
        : null;
    case "settlement":
      return typeof value.ruleId === "string" &&
        typeof value.runDate === "string" &&
        typeof value.filledQuantity === "number" &&
        typeof value.filledAmountWon === "number" &&
        (value.outcome === "filled" || value.outcome === "unfilled" || value.outcome === "progress")
        ? { kind: "settlement", ruleId: value.ruleId, runDate: value.runDate, filledQuantity: value.filledQuantity, filledAmountWon: value.filledAmountWon, outcome: value.outcome }
        : null;
    default:
      return null;
  }
}
