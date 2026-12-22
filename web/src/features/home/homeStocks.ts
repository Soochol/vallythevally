import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatEok } from "../market-page/marketFormat";

const WON_PER_EOK = 100_000_000;
const WON_PER_MILLION = 1_000_000;

export interface HomeStock {
  readonly code: SymbolCode;
  readonly name: string;
  readonly price: number | null;
  readonly rate: number;
  readonly amountWon: number;
  readonly approximate: boolean;
}

export interface HomeStockSources {
  readonly tradeAmount: readonly RankingRow[];
  readonly movers: readonly RankingRow[];
  readonly themes: readonly HeatmapBoardTheme[];
}

export function estimatedAmountWon(row: RankingRow): number {
  if (row.figures.kind === "tradeAmount") return row.figures.tradeAmount;
  if (row.figures.kind === "movers" && row.price !== null) return row.price * row.figures.volume;
  return 0;
}

export function buildHomeStocks({ tradeAmount, movers, themes }: HomeStockSources): readonly HomeStock[] {
  const stocks = new Map<SymbolCode, HomeStock>();
  for (const theme of themes) {
    for (const member of theme.members) {
      stocks.set(member.symbol, {
        code: member.symbol,
        name: member.name,
        price: member.price,
        rate: member.changeRate,
        amountWon: (member.tradedMillionWon ?? 0) * WON_PER_MILLION,
        approximate: false,
      });
    }
  }
  for (const row of movers) {
    if (row.changeRate === null) continue;
    const known = stocks.get(row.code);
    const hasExactAmount = known !== undefined && known.amountWon > 0 && !known.approximate;
    stocks.set(row.code, {
      code: row.code,
      name: row.name,
      price: row.price,
      rate: row.changeRate,
      amountWon: hasExactAmount ? known.amountWon : estimatedAmountWon(row),
      approximate: !hasExactAmount,
    });
  }
  for (const row of tradeAmount) {
    if (row.changeRate === null) continue;
    stocks.set(row.code, {
      code: row.code,
      name: row.name,
      price: row.price,
      rate: row.changeRate,
      amountWon: estimatedAmountWon(row),
      approximate: false,
    });
  }
  return [...stocks.values()]
    .filter((stock) => Number.isFinite(stock.rate) && stock.amountWon > 0)
    .toSorted((a, b) => b.amountWon - a.amountWon || a.code.localeCompare(b.code));
}

export function formatAmountWon(won: number): string {
  const eok = Math.round(won / WON_PER_EOK);
  return eok < 1 ? "1억 미만" : formatEok(eok);
}
