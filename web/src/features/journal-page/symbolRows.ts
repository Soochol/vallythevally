import { parseDayUtcMs, tradePnl } from "./journalEngine";
import { salePnl, type OpenSale, type SaleStatus } from "./realizedTrades";
import type { JournalSort, JournalTrade } from "./journalTypes";

const MINUTES_PER_DAY = 1440;

export interface SymbolRow {
  readonly key: string;
  readonly code: string;
  readonly name: string;
  readonly held: boolean;
  readonly trades: readonly JournalTrade[];
  readonly sales: readonly OpenSale[];
  readonly net: number;
  readonly retPct: number;
  readonly latest: number;
}

export const ordinalOfDay = (day: string): number => Math.floor(parseDayUtcMs(day) / 864e5) * MINUTES_PER_DAY;

const symbolRowKey = (code: string, held: boolean): string => (held ? `held:${code}` : code);

export function symbolRows(
  trades: readonly JournalTrade[],
  sales: readonly OpenSale[],
  sort: JournalSort,
  sortDir: 1 | -1,
  afterCost: boolean,
): readonly SymbolRow[] {
  const byKey = new Map<string, { code: string; name: string; held: boolean; trades: JournalTrade[]; sales: OpenSale[] }>();
  const rowOf = (code: string, name: string, held: boolean) => {
    const key = symbolRowKey(code, held);
    const row = byKey.get(key) ?? { code, name, held, trades: [], sales: [] };
    byKey.set(key, row);
    return row;
  };
  for (const trade of trades) rowOf(trade.code, trade.name, trade.held !== undefined).trades.push(trade);
  for (const sale of sales) rowOf(sale.code, sale.name, false).sales.push(sale);

  const rows = [...byKey].map(([key, row]): SymbolRow => {
    const ordered = row.trades.sort((left, right) => left.entryOrd - right.entryOrd || left.exitOrd - right.exitOrd);
    const net = ordered.reduce((sum, trade) => sum + tradePnl(trade, afterCost), 0) + row.sales.reduce((sum, sale) => sum + salePnl(sale, afterCost), 0);
    const bought = [...ordered, ...row.sales].reduce((sum, { buyAmt }) => sum + buyAmt, 0);
    return {
      ...row,
      key,
      trades: ordered,
      net,
      retPct: bought > 0 ? (net / bought) * 100 : 0,
      latest: Math.max(...ordered.map((trade) => trade.exitOrd), ...row.sales.map((sale) => ordinalOfDay(sale.day))),
    };
  });
  const valueOf = (row: SymbolRow): number => (sort === "pnl" ? row.net : sort === "ret" ? row.retPct : row.latest);
  return rows.sort((left, right) => (valueOf(left) - valueOf(right)) * sortDir || (left.latest - right.latest) * sortDir || left.key.localeCompare(right.key));
}

const STATUS_ORDER: readonly SaleStatus[] = ["receiving", "failed", "unasked", "unavailable", "unmatched"];

export const openStatus = (statuses: readonly SaleStatus[]): SaleStatus | null => STATUS_ORDER.find((status) => statuses.includes(status)) ?? null;

export function mergedSale(sales: readonly OpenSale[]): OpenSale | null {
  const [latest, ...rest] = [...sales].sort((left, right) => right.day.localeCompare(left.day));
  return latest === undefined
    ? null
    : rest.reduce(
        (sum, sale) => ({
          ...sum,
          qty: sum.qty + sale.qty,
          buyAmt: sum.buyAmt + sale.buyAmt,
          sellAmt: sum.sellAmt + sale.sellAmt,
          fee: sum.fee + sale.fee,
          tax: sum.tax + sale.tax,
        }),
        latest,
      );
}
