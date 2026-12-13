import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { Connection } from "../../api/connection";
import { gatewayRuntime } from "../../gateway/start";
import type { WatchQuote } from "../../stores/quoteBook";
import { maskedTail } from "../direct-feed/accountNumber";
import { newestFirst } from "../order/accountLists";
import { atWatchQuote } from "../order/holdingSummary";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS, type PhoneTableSort } from "../phone-ui/types";

export const ACCOUNT_UNAVAILABLE_TEXT = "이 기기에서는 계좌를 볼 수 없습니다";

export interface AccountReachabilityInput {
  readonly publicMode: boolean;
  readonly connection: Connection;
  readonly hasGateway?: boolean;
}

export function isPersonalEngineReachable({ publicMode, connection, hasGateway = gatewayRuntime() !== null }: AccountReachabilityInput): boolean {
  if (publicMode || !hasGateway) return false;
  if (connection.socket === "closed") return false;
  return true;
}

export function neutralAccountLabel(tail: string | null): string {
  if (tail === null || tail.trim() === "") return "계좌";
  return `계좌 ${maskedTail(tail.trim())}`;
}

export type HoldingSortKey = "name" | "profit" | "rate" | "qty" | "avg" | "weight";

export interface AccountHoldingRow {
  readonly holding: TradingHolding;
  readonly code: string;
  readonly name: string;
  readonly evaluationProfit: number;
  readonly profitRatePct: number | null;
  readonly quantity: number;
  readonly averagePrice: number;
  readonly currentPrice: number;
  readonly evaluationAmount: number;
  readonly weightPct: number;
}

export interface AccountSummaryView {
  readonly totalEvaluation: number;
  readonly totalPurchase: number;
  readonly totalProfit: number;
  readonly totalReturnPct: number | null;
  readonly holdings: readonly AccountHoldingRow[];
  readonly openOrders: readonly TradingOpenOrder[];
}

export function buildAccountSummaryView(
  balance: TradingBalance,
  openOrders: readonly TradingOpenOrder[],
  watchQuotes: ReadonlyMap<string, WatchQuote>,
): AccountSummaryView {
  let liveDeltaTotal = 0;
  const adjustedHoldings = balance.holdings
    .filter((holding) => holding.quantity > 0)
    .map((holding) => {
      const watch = watchQuotes.get(holding.code);
      const live = watch === undefined ? holding : atWatchQuote(holding, watch);
      liveDeltaTotal += live.evaluationProfit - holding.evaluationProfit;
      return live;
    });

  const evalByCode = adjustedHoldings.map((holding) => ({
    holding,
    evaluationAmount: Math.max(0, holding.currentPrice * holding.quantity),
  }));

  const holdingsEvalSum = evalByCode.reduce((sum, item) => sum + item.evaluationAmount, 0);
  const weightDenominator = holdingsEvalSum > 0 ? holdingsEvalSum : Math.max(0, balance.totalEvaluation + liveDeltaTotal);

  const holdings: AccountHoldingRow[] = evalByCode.map(({ holding, evaluationAmount }) => ({
    holding,
    code: holding.code,
    name: holding.name,
    evaluationProfit: holding.evaluationProfit,
    profitRatePct: holding.profitRateCenti === null ? null : holding.profitRateCenti / 100,
    quantity: holding.quantity,
    averagePrice: holding.averagePrice,
    currentPrice: holding.currentPrice,
    evaluationAmount,
    weightPct: weightDenominator > 0 ? Math.min(100, (evaluationAmount / weightDenominator) * 100) : 0,
  }));

  const totalEvaluation = balance.totalEvaluation + liveDeltaTotal;
  const totalProfit = balance.totalProfit + liveDeltaTotal;
  const totalPurchase = balance.totalPurchase;
  const totalReturnPct = totalPurchase > 0 ? (totalProfit / totalPurchase) * 100 : null;

  const timedOrders = openOrders.map((order) => ({ ...order, time: order.orderedAt }));
  const orderedOpenOrders: TradingOpenOrder[] = newestFirst(timedOrders).map(({ time: _time, ...order }) => order);

  return {
    totalEvaluation,
    totalPurchase,
    totalProfit,
    totalReturnPct,
    holdings,
    openOrders: orderedOpenOrders,
  };
}

export function sortAccountHoldings(
  rows: readonly AccountHoldingRow[],
  sort: PhoneTableSort<HoldingSortKey> | null,
): readonly AccountHoldingRow[] {
  if (sort === null) return rows;
  const dir = sort.direction === "asc" ? 1 : -1;
  return rows.slice().sort((a, b) => {
    switch (sort.key) {
      case "name":
        return a.name.localeCompare(b.name, "ko-KR") * dir;
      case "profit":
        return (a.evaluationProfit - b.evaluationProfit) * dir;
      case "rate":
        return ((a.profitRatePct ?? -Infinity) - (b.profitRatePct ?? -Infinity)) * dir;
      case "qty":
        return (a.quantity - b.quantity) * dir;
      case "avg":
        return (a.averagePrice - b.averagePrice) * dir;
      case "weight":
        return (a.weightPct - b.weightPct) * dir;
    }
  });
}

export function selectVisibleHoldingCodes(
  rows: readonly Pick<AccountHoldingRow, "code">[],
  visibleCodes: ReadonlySet<string> | null,
  maxQuotes = PHONE_MAX_QUOTE_SUBSCRIPTIONS,
): readonly string[] {
  if (rows.length === 0 || maxQuotes <= 0) return [];
  const cap = Math.min(maxQuotes, PHONE_MAX_QUOTE_SUBSCRIPTIONS);
  const picked: string[] = [];
  const seen = new Set<string>();
  const list = visibleCodes === null ? rows : rows.filter((row) => visibleCodes.has(row.code));
  for (const row of list) {
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    picked.push(row.code);
    if (picked.length >= cap) break;
  }
  return picked;
}
