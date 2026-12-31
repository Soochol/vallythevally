import type { TradingBalance } from "../../../api/generated/TradingBalance";
import type { TradingHolding } from "../../../api/generated/TradingHolding";

const holding = (code: string, name: string, quantity: number, averagePrice: number, currentPrice: number): TradingHolding => ({
  code,
  name,
  quantity,
  sellableQuantity: quantity,
  averagePrice,
  currentPrice,
  evaluationProfit: (currentPrice - averagePrice) * quantity,
  profitRateCenti: Math.round((currentPrice / averagePrice - 1) * 10_000),
});

export const DEMO_HOLDINGS: Pick<TradingBalance, "holdings" | "creditHoldings"> = {
  holdings: [holding("196170", "알테오젠", 12, 334_000, 347_500), holding("034020", "두산에너빌리티", 180, 22_400, 21_950), holding("005930", "삼성전자", 140, 58_700, 61_300), holding("000660", "SK하이닉스", 35, 188_500, 197_000), holding("064350", "현대로템", 60, 63_900, 61_200), holding("329180", "HD현대중공업", 14, 309_000, 324_500)],
  creditHoldings: [],
};
