import type { AccumulateBasis } from "../api/generated/contract/AccumulateBasis";
import type { AccumulatePlan } from "../api/generated/contract/AccumulatePlan";
import type { AccumulateSkip } from "../api/generated/contract/AccumulateSkip";
import type { OrderCommand } from "../api/generated/contract/OrderCommand";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import init, { accumulateEvaluate, accumulatePlanDay, accumulateSettle } from "../wasm/accumulate/accumulate.js";
import type { AccumulateNextRunView, AccumulateSettingsState } from "./protocol";

export interface PlanDayRequest {
  readonly rules: readonly SignedAccumulateRule[];
  readonly ranToday: readonly string[];
  readonly hasPendingToday: boolean;
  readonly nowMs: number;
  readonly closedDays: readonly string[];
  readonly openOverrides: readonly string[];
  readonly extraClosedDays: readonly string[];
}

export interface PlanDayResult {
  readonly tradingDay: string;
  readonly isTradingDay: boolean;
  readonly dueNow: readonly string[];
  readonly missed: readonly string[];
  readonly nextWakeMs: number;
  readonly nextRuns: readonly AccumulateNextRunView[];
}

export interface EvaluateRequest {
  readonly signed: SignedAccumulateRule;
  readonly settings: AccumulateSettingsState;
  readonly todayLiveSpentWon: number;
  readonly currentWon: number | null;
  readonly bestAskWon: number | null;
  readonly accountAvailable: boolean;
  readonly buyingPowerWon: number;
  readonly confirmWon: number;
  readonly halted: boolean;
  readonly viActive: boolean;
  readonly tradingDay: string;
}

export type EvaluateResult =
  | { readonly kind: "skip"; readonly reason: string; readonly contractSkip: AccumulateSkip; readonly priceWon: number }
  | {
      readonly kind: "place_order";
      readonly quantity: number;
      readonly priceWon: number;
      readonly amountWon: number;
      readonly plan: AccumulatePlan;
      readonly idempotencyKey: string;
      readonly command: OrderCommand;
    };

export interface SettleFillEntry {
  readonly orderNo: string;
  readonly isBuy: boolean;
  readonly quantity: number;
  readonly priceWon: number;
}

export interface SettleRequest {
  readonly orderNo: string;
  readonly orderedQuantity: number;
  readonly prevFilledQuantity: number;
  readonly prevFilledAmountWon: number;
  readonly basis: AccumulateBasis;
  readonly carryEnabled: boolean;
  readonly budgetWon: number;
  readonly fills: readonly SettleFillEntry[];
  readonly finalizeEod: boolean;
}

export type SettleResult =
  | { readonly kind: "filled"; readonly filled_quantity: number; readonly filled_amount_won: number; readonly carry_after: number }
  | { readonly kind: "unfilled"; readonly carry_after: number }
  | { readonly kind: "progress"; readonly filled_quantity: number; readonly filled_amount_won: number }
  | { readonly kind: "no_change" };

export interface AccumulateCoreBindings {
  planDay(input: PlanDayRequest): PlanDayResult;
  evaluate(input: EvaluateRequest): EvaluateResult;
  settle(input: SettleRequest): SettleResult;
}

function parseJsonOrThrow<T>(raw: string): T {
  const parsed = JSON.parse(raw) as T & { error?: string };
  if (typeof parsed === "object" && parsed !== null && typeof parsed.error === "string") {
    throw new Error(parsed.error);
  }
  return parsed;
}

let wasmInit: Promise<void> | null = null;

export function initAccumulateWasm(bytes: ArrayBuffer): Promise<void> {
  if (wasmInit !== null) return wasmInit;
  const loading = init({ module_or_path: bytes }).then(() => undefined);
  wasmInit = loading;
  loading.catch(() => {
    if (wasmInit === loading) wasmInit = null;
  });
  return loading;
}

export const wasmAccumulateCore: AccumulateCoreBindings = {
  planDay: (input) => parseJsonOrThrow<PlanDayResult>(accumulatePlanDay(JSON.stringify(input))),
  evaluate: (input) => parseJsonOrThrow<EvaluateResult>(accumulateEvaluate(JSON.stringify(input))),
  settle: (input) => parseJsonOrThrow<SettleResult>(accumulateSettle(JSON.stringify(input))),
};
