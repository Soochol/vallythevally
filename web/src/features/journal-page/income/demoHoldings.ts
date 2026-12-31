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
  holdings: [holding("196170", "알테오젠", 12, 334_000, 347_500), holding("034020", "두산에너빌리티", 180, 22_400, 21_950)],
  creditHoldings: [],
};
