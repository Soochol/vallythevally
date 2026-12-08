import type { AccumulateRunReply } from "../api/generated/contract/AccumulateRunReply";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import { DEFAULT_DAILY_LIMIT_WON, isRecord, type AccumulateSettingsState } from "./protocol";

export interface PendingOrderState {
  readonly ruleId: string;
  readonly runDate: string;
  readonly target: BrokerAccountRef;
  readonly orderNo: string;
  readonly orderedQuantity: number;
  readonly basis: SignedAccumulateRule["rule"]["basis"];
  readonly budgetWon: number;
  filledQuantity: number;
  filledAmountWon: number;
}

export interface UnresolvedOrderState {
  readonly ruleId: string;
  readonly runDate: string;
  readonly target: BrokerAccountRef;
  readonly idempotencyKey: string;
  readonly orderedQuantity: number;
  readonly amountWon: number;
  readonly basis: SignedAccumulateRule["rule"]["basis"];
  readonly budgetWon: number;
}

export interface PendingRecordState {
  readonly ruleId: string;
  readonly runDate: string;
  readonly reply: AccumulateRunReply;
  readonly detailReason?: string;
}

export interface PersistedAccumulateState {
  readonly version: 1;
  readonly settings: AccumulateSettingsState;
  readonly tradingDay: string | null;
  readonly todayLiveSpentWon: number;
  readonly pendingOrders: readonly PendingOrderState[];
  readonly unresolvedOrders: readonly UnresolvedOrderState[];
  readonly pendingRecords: readonly PendingRecordState[];
}

function isTarget(value: unknown): value is BrokerAccountRef {
  return isRecord(value) && (value.broker === "kiwoom" || value.broker === "kis") && typeof value.brokerAccount === "string";
}

function isBasis(value: unknown): value is SignedAccumulateRule["rule"]["basis"] {
  if (!isRecord(value)) return false;
  if (value.kind === "amount") return typeof value.won === "number" && Number.isSafeInteger(value.won) && value.won > 0;
  if (value.kind === "quantity") return typeof value.shares === "number" && Number.isSafeInteger(value.shares) && value.shares > 0;
  return false;
}

function parsePendingOrder(value: unknown): PendingOrderState | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.ruleId !== "string" ||
    typeof value.runDate !== "string" ||
    !isTarget(value.target) ||
    typeof value.orderNo !== "string" ||
    typeof value.orderedQuantity !== "number" ||
    !Number.isSafeInteger(value.orderedQuantity) ||
    value.orderedQuantity <= 0 ||
    !isBasis(value.basis) ||
    typeof value.budgetWon !== "number" ||
    !Number.isSafeInteger(value.budgetWon) ||
    value.budgetWon < 0 ||
    typeof value.filledQuantity !== "number" ||
    !Number.isSafeInteger(value.filledQuantity) ||
    value.filledQuantity < 0 ||
    typeof value.filledAmountWon !== "number" ||
    !Number.isSafeInteger(value.filledAmountWon) ||
    value.filledAmountWon < 0
  ) {
    return null;
  }
  return {
    ruleId: value.ruleId,
    runDate: value.runDate,
    target: value.target,
    orderNo: value.orderNo,
    orderedQuantity: value.orderedQuantity,
    basis: value.basis,
    budgetWon: value.budgetWon,
    filledQuantity: value.filledQuantity,
    filledAmountWon: value.filledAmountWon,
  };
}

function parseUnresolvedOrder(value: unknown): UnresolvedOrderState | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.ruleId !== "string" ||
    typeof value.runDate !== "string" ||
    !isTarget(value.target) ||
    typeof value.idempotencyKey !== "string" ||
    typeof value.orderedQuantity !== "number" ||
    !Number.isSafeInteger(value.orderedQuantity) ||
    value.orderedQuantity <= 0 ||
    typeof value.amountWon !== "number" ||
    !Number.isSafeInteger(value.amountWon) ||
    value.amountWon < 0 ||
    !isBasis(value.basis) ||
    typeof value.budgetWon !== "number" ||
    !Number.isSafeInteger(value.budgetWon) ||
    value.budgetWon < 0
  ) {
    return null;
  }
  return {
    ruleId: value.ruleId,
    runDate: value.runDate,
    target: value.target,
    idempotencyKey: value.idempotencyKey,
    orderedQuantity: value.orderedQuantity,
    amountWon: value.amountWon,
    basis: value.basis,
    budgetWon: value.budgetWon,
  };
}

function isRunReply(value: unknown): value is AccumulateRunReply {
  return isRecord(value) && (value.type === "accepted" || value.type === "refused" || value.type === "skipped");
}

function parsePendingRecord(value: unknown): PendingRecordState | null {
  if (!isRecord(value) || typeof value.ruleId !== "string" || typeof value.runDate !== "string" || !isRunReply(value.reply)) return null;
  const record = { ruleId: value.ruleId, runDate: value.runDate, reply: value.reply };
  return typeof value.detailReason === "string" ? { ...record, detailReason: value.detailReason } : record;
}

export function parsePersistedState(raw: unknown): PersistedAccumulateState | null {
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.settings)) return null;
  const paused = typeof raw.settings.paused === "boolean" ? raw.settings.paused : false;
  const dailyLimitWon =
    typeof raw.settings.dailyLimitWon === "number" && Number.isSafeInteger(raw.settings.dailyLimitWon) && raw.settings.dailyLimitWon >= 1_000
      ? raw.settings.dailyLimitWon
      : DEFAULT_DAILY_LIMIT_WON;
  const tradingDay = typeof raw.tradingDay === "string" ? raw.tradingDay : null;
  const todayLiveSpentWon =
    typeof raw.todayLiveSpentWon === "number" && Number.isSafeInteger(raw.todayLiveSpentWon) && raw.todayLiveSpentWon >= 0
      ? raw.todayLiveSpentWon
      : 0;
  const pendingOrders = Array.isArray(raw.pendingOrders)
    ? raw.pendingOrders.map(parsePendingOrder).filter((item): item is PendingOrderState => item !== null)
    : [];
  const unresolvedOrders = Array.isArray(raw.unresolvedOrders)
    ? raw.unresolvedOrders.map(parseUnresolvedOrder).filter((item): item is UnresolvedOrderState => item !== null)
    : [];
  const pendingRecords = Array.isArray(raw.pendingRecords)
    ? raw.pendingRecords.map(parsePendingRecord).filter((item): item is PendingRecordState => item !== null)
    : [];
  return {
    version: 1,
    settings: { paused, dailyLimitWon },
    tradingDay,
    todayLiveSpentWon,
    pendingOrders,
    unresolvedOrders,
    pendingRecords,
  };
}
