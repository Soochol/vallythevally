import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isExpectedQuote } from "../../lib/expectedQuote";
import { useWatchQuote } from "../../stores/watchQuote";
import { useDayQuote } from "../market-window/MarketHead";

export function useNewestPrice(code: SymbolCode, venue: "combined" | "krx", enabled: boolean): { readonly price: number | null; readonly rate: number | null } {
  const day = useDayQuote(code, venue, enabled);
  const { quote } = useWatchQuote(code);
  if (quote !== undefined && !isExpectedQuote(quote) && quote.t > (day.tradedAt ?? 0)) return { price: quote.price, rate: quote.changeRate };
  return { price: day.price, rate: day.price !== null && day.previousClose ? (day.price / day.previousClose - 1) * 100 : null };
}
