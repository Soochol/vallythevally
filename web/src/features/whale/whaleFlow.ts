import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WhaleFlowPage } from "../../api/generated/WhaleFlowPage";
import type { WhaleFlowStock } from "../../api/generated/WhaleFlowStock";
import type { WhaleRankSide } from "./whaleModel";

export type WhalePeriod = "day" | "hour" | "tenMinutes";

export const PERIOD_MINUTES: Record<Exclude<WhalePeriod, "day">, number> = { hour: 60, tenMinutes: 10 };
export const LASTING_DAYS = 3;

export interface WhaleFlow {
  readonly earlierDays: readonly KstDate[];
  readonly stocks: ReadonlyMap<SymbolCode, WhaleFlowStock>;
}

export const whaleFlowOf = (page: WhaleFlowPage): WhaleFlow => ({
  earlierDays: page.earlierDays,
  stocks: new Map(page.stocks.map((stock) => [stock.symbol, stock])),
});

export function recentWonOf(flow: WhaleFlow, period: Exclude<WhalePeriod, "day">, symbol: SymbolCode): number {
  const stock = flow.stocks.get(symbol);
  if (stock === undefined) return 0;
  return period === "hour" ? stock.hourNetWon : stock.tenMinutesNetWon;
}

export function daysInARow(earlierNetWon: readonly number[], todayWon: number, side: WhaleRankSide): number {
  const direction = side === "buy" ? 1 : -1;
  const days = [...earlierNetWon, todayWon];
  const broken = days.findLastIndex((won) => won * direction <= 0);
  return days.length - 1 - broken;
}
