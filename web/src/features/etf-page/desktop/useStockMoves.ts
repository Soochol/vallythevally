import { useMemo } from "react";
import { type EtfAccumulationWindow, useEtfAccumulation } from "../../../api/etf";
import type { EtfAccumulationStyle } from "../../../api/generated/EtfAccumulationStyle";
import { type StockMoves, stockMovesOf } from "./stockMoves";
import type { MovePeriod } from "./wallStory";

const MIN_COLLECTED_DAYS = 2;

export type StockMovesResult =
  | { readonly state: "pending" }
  | { readonly state: "failed"; readonly retry: () => void }
  | { readonly state: "too-few-days" }
  | { readonly state: "ready"; readonly stocks: readonly StockMoves[]; readonly days: number; readonly period: MovePeriod | null };

export function useStockMoves(window: EtfAccumulationWindow, style: EtfAccumulationStyle): StockMovesResult {
  const buy = useEtfAccumulation(window, style, "buy");
  const sell = useEtfAccumulation(window, style, "sell");
  const { refetch: refetchBuy } = buy;
  const { refetch: refetchSell } = sell;
  return useMemo((): StockMovesResult => {
    if (buy.data !== undefined && sell.data !== undefined) {
      const { collectedDays, fromDate, toDate } = buy.data;
      if (collectedDays < MIN_COLLECTED_DAYS) return { state: "too-few-days" };
      return {
        state: "ready",
        stocks: stockMovesOf(buy.data.rows, sell.data.rows),
        days: Math.min(window, collectedDays - 1),
        period: fromDate === null || toDate === null ? null : { from: fromDate, to: toDate },
      };
    }
    if (!buy.isError && !sell.isError) return { state: "pending" };
    return {
      state: "failed",
      retry: () => {
        void refetchBuy();
        void refetchSell();
      },
    };
  }, [window, buy.data, buy.isError, sell.data, sell.isError, refetchBuy, refetchSell]);
}
