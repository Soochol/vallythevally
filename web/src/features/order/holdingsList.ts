import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import { formatPrice, formatShares } from "../../lib/format";
import { FUNDING_LABEL } from "../../orders/order/funds";
import type { WatchQuote } from "../../stores/quoteBook";
import { atWatchQuote, holdingsForFunding, liveWatchQuote } from "./holdingSummary";

export type HoldingsSortKey = "evaluation" | "changeRate" | "profit";
export type HoldingsSortTrigger = "changeRate" | "profit";

export interface ResolvedHolding {
  readonly holding: TradingHolding;
  readonly changeRate: number | null;
  readonly purchaseAmount: number;
  readonly evaluationAmount: number;
  readonly counterpartQuantity: number | null;
}

export interface HoldingsTotals {
  readonly totalProfit: number;
  readonly totalPurchase: number;
  readonly totalEvaluation: number;
  readonly totalReturnPct: number | null;
}

export interface OtherFundingSummary {
  readonly funding: OrderFunding;
  readonly count: number;
  readonly totalProfit: number;
}

export function oppositeFunding(funding: OrderFunding): OrderFunding {
  return funding === "credit" ? "cash" : "credit";
}

export function counterpartQuantities(balance: TradingBalance | null, funding: OrderFunding): ReadonlyMap<string, number> {
  const quantities = new Map<string, number>();
  for (const holding of holdingsForFunding(balance, oppositeFunding(funding))) {
    if (holding.quantity > 0) quantities.set(holding.code, holding.quantity);
  }
  return quantities;
}

export function resolveHolding(input: {
  readonly holding: TradingHolding;
  readonly activeHolding: TradingHolding | null;
  readonly watch: WatchQuote;
  readonly counterpartQuantity: number | null;
}): ResolvedHolding {
  const effective = input.activeHolding !== null && input.activeHolding.code === input.holding.code
    ? input.activeHolding
    : atWatchQuote(input.holding, input.watch);
  const quote = liveWatchQuote(input.watch);
  return {
    holding: effective,
    changeRate: quote === null ? null : quote.changeRate,
    purchaseAmount: Math.round(effective.averagePrice * effective.quantity),
    evaluationAmount: Math.round(effective.currentPrice * effective.quantity),
    counterpartQuantity: input.counterpartQuantity,
  };
}

export function summarizeHoldings(rows: readonly ResolvedHolding[]): HoldingsTotals {
  let totalProfit = 0;
  let totalPurchase = 0;
  let totalEvaluation = 0;
  for (const row of rows) {
    totalProfit += row.holding.evaluationProfit;
    totalPurchase += row.purchaseAmount;
    totalEvaluation += row.evaluationAmount;
  }
  return {
    totalProfit,
    totalPurchase,
    totalEvaluation,
    totalReturnPct: totalPurchase > 0 ? (totalProfit / totalPurchase) * 100 : null,
  };
}

export function summarizeOtherFunding(balance: TradingBalance | null, funding: OrderFunding): OtherFundingSummary | null {
  const otherFunding = oppositeFunding(funding);
  const other = holdingsForFunding(balance, otherFunding).filter((holding) => holding.quantity > 0);
  if (other.length === 0) return null;
  let totalProfit = 0;
  for (const holding of other) totalProfit += holding.evaluationProfit;
  return { funding: otherFunding, count: other.length, totalProfit };
}

export function nextHoldingsSort(current: HoldingsSortKey, trigger: HoldingsSortTrigger): HoldingsSortKey {
  return current === trigger ? "evaluation" : trigger;
}

function compareByEvaluationThenCode(a: ResolvedHolding, b: ResolvedHolding): number {
  return b.evaluationAmount - a.evaluationAmount || a.holding.code.localeCompare(b.holding.code);
}

export function sortResolvedHoldings(rows: readonly ResolvedHolding[], sort: HoldingsSortKey): readonly ResolvedHolding[] {
  const copy = [...rows];
  switch (sort) {
    case "evaluation":
      return copy.sort(compareByEvaluationThenCode);
    case "changeRate":
      return copy.sort((a, b) => {
        if (a.changeRate === null && b.changeRate === null) return compareByEvaluationThenCode(a, b);
        if (a.changeRate === null) return 1;
        if (b.changeRate === null) return -1;
        return b.changeRate - a.changeRate || compareByEvaluationThenCode(a, b);
      });
    case "profit":
      return copy.sort((a, b) => b.holding.evaluationProfit - a.holding.evaluationProfit || compareByEvaluationThenCode(a, b));
    default: {
      const exhaustive: never = sort;
      return exhaustive;
    }
  }
}

export function sortedHoldingCodes(rows: readonly ResolvedHolding[], sort: HoldingsSortKey): readonly string[] {
  return sortResolvedHoldings(rows, sort).map((row) => row.holding.code);
}

export function reconcileOrderedCodes(frozenCodes: readonly string[], rows: readonly ResolvedHolding[], sort: HoldingsSortKey): readonly string[] {
  const present = new Set(rows.map((row) => row.holding.code));
  const kept = frozenCodes.filter((code) => present.has(code));
  const keptSet = new Set(kept);
  const added = sortedHoldingCodes(rows.filter((row) => !keptSet.has(row.holding.code)), sort);
  if (added.length === 0 && kept.length === frozenCodes.length) return frozenCodes;
  return [...kept, ...added];
}

export function holdingRowTitle(row: ResolvedHolding, funding: OrderFunding): string {
  const base = `${row.holding.name} · ${formatShares(row.holding.quantity)} · 평단 ${formatPrice(row.holding.averagePrice, false)}원`;
  if (row.counterpartQuantity === null) return base;
  return `${base} · ${FUNDING_LABEL[oppositeFunding(funding)]} ${formatShares(row.counterpartQuantity)}`;
}
