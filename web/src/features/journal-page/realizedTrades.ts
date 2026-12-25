import type { RealizedDaySale } from "../../api/realizedSales";
import type { JournalFill, JournalFilters, JournalQuickFilter, JournalSort, JournalSummary, JournalSymbolGroup, JournalTrade } from "./journalTypes";

export interface OpenSale extends RealizedDaySale {
  readonly key: string;
}

export type SaleStatus = "receiving" | "unasked" | "failed" | "unmatched";

export const SALE_STATUS_TEXT: Record<SaleStatus, string> = {
  receiving: "체결 내역 받는 중",
  failed: "체결 내역 받지 못함",
  unasked: "체결 내역 받기 전",
  unmatched: "산 기록 없음",
};

export type JournalListRow =
  | { readonly kind: "group"; readonly key: string; readonly day: string; readonly net: number; readonly group: JournalSymbolGroup }
  | { readonly kind: "sale"; readonly key: string; readonly day: string; readonly net: number; readonly sale: OpenSale };

export const saleKey = (day: string, code: string): string => `${day}|${code}`;

export const salePnl = (sale: RealizedDaySale, afterCost: boolean): number =>
  sale.sellAmt - sale.buyAmt - (afterCost ? sale.fee + sale.tax : 0);

export const saleRetPct = (sale: RealizedDaySale, afterCost: boolean): number =>
  sale.buyAmt > 0 ? (salePnl(sale, afterCost) / sale.buyAmt) * 100 : 0;

const amountOf = (fill: JournalFill): number => fill.price * fill.qty;

export function withRealizedCosts(trades: readonly JournalTrade[], sales: readonly RealizedDaySale[]): readonly JournalTrade[] {
  if (sales.length === 0) return trades;
  const byKey = new Map(sales.map((sale) => [saleKey(sale.day, sale.code), sale]));
  return trades.map((trade) => {
    let fee = 0;
    let tax = 0;
    for (const fill of trade.sells) {
      const sale = byKey.get(saleKey(fill.day, trade.code));
      if (sale === undefined || sale.sellAmt <= 0) return trade;
      const share = Math.min(1, amountOf(fill) / sale.sellAmt);
      fee += sale.fee * share;
      tax += sale.tax * share;
    }
    fee = Math.round(fee);
    tax = Math.round(tax);
    const cost = fee + tax;
    return { ...trade, fee, tax, cost, costEstimated: false, net: trade.gross - cost };
  });
}

export function openSales(trades: readonly JournalTrade[], sales: readonly RealizedDaySale[]): readonly OpenSale[] {
  const matched = new Map<string, { qty: number; buyAmt: number; sellAmt: number }>();
  for (const trade of trades) {
    for (const fill of trade.sells) {
      const key = saleKey(fill.day, trade.code);
      const held = matched.get(key) ?? { qty: 0, buyAmt: 0, sellAmt: 0 };
      matched.set(key, {
        qty: held.qty + fill.qty,
        buyAmt: held.buyAmt + trade.avgBuy * fill.qty,
        sellAmt: held.sellAmt + amountOf(fill),
      });
    }
  }
  return sales.flatMap((sale) => {
    const key = saleKey(sale.day, sale.code);
    const held = matched.get(key);
    if (held === undefined) return [{ ...sale, key }];
    const qty = sale.qty - held.qty;
    if (qty <= 0) return [];
    const sellAmt = Math.max(0, sale.sellAmt - held.sellAmt);
    const share = sale.sellAmt > 0 ? sellAmt / sale.sellAmt : 0;
    return [{
      ...sale,
      key,
      qty,
      buyAmt: Math.max(0, Math.round(sale.buyAmt - held.buyAmt)),
      sellAmt,
      fee: Math.round(sale.fee * share),
      tax: Math.round(sale.tax * share),
    }];
  });
}

export function salesMatchingFilters(sales: readonly OpenSale[], filters: JournalFilters, quick: JournalQuickFilter): readonly OpenSale[] {
  const { sym, day, ...tradeOnly } = filters;
  if (quick !== "all" || Object.values(tradeOnly).some((value) => value !== null)) return [];
  return sales.filter((sale) => (sym === null || sale.code === sym) && (day === null || sale.day.startsWith(day)));
}

export function summaryWithSales(summary: JournalSummary, sales: readonly OpenSale[], afterCost: boolean): JournalSummary {
  if (sales.length === 0) return summary;
  const total = (pick: (sale: OpenSale) => number) => sales.reduce((sum, sale) => sum + pick(sale), 0);
  const buyAmt = summary.buyAmt + total((sale) => sale.buyAmt);
  const fee = summary.fee + total((sale) => sale.fee);
  const tax = summary.tax + total((sale) => sale.tax);
  const net = summary.net + total((sale) => salePnl(sale, afterCost));
  return {
    ...summary,
    buyAmt,
    sellAmt: summary.sellAmt + total((sale) => sale.sellAmt),
    fee,
    tax,
    cost: fee + tax,
    net,
    retPct: buyAmt > 0 ? (net / buyAmt) * 100 : 0,
  };
}

export function listRows(
  groups: readonly JournalSymbolGroup[],
  sales: readonly OpenSale[],
  sort: JournalSort,
  sortDir: 1 | -1,
  afterCost: boolean,
): readonly JournalListRow[] {
  const groupRows = groups.map((group) => ({ kind: "group", key: group.key, day: group.day, net: group.net, group }) as const);
  if (sales.length === 0) return groupRows;
  const saleRows = sales.map((sale) => ({ kind: "sale", key: sale.key, day: sale.day, net: salePnl(sale, afterCost), sale }) as const);
  const retOf = (row: JournalListRow) => (row.kind === "group" ? row.group.retPct : saleRetPct(row.sale, afterCost));
  const compare = (left: JournalListRow, right: JournalListRow): number => {
    if (sort === "pnl") return left.net - right.net;
    if (sort === "ret") return retOf(left) - retOf(right);
    return left.day.localeCompare(right.day);
  };
  return [...groupRows, ...saleRows].sort((left, right) => compare(left, right) * sortDir);
}
