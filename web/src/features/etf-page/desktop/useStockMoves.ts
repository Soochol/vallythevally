import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { etfAccumulationQuery, type EtfAccumulationWindow, useEtfAccumulation } from "../../../api/etf";
import type { EtfAccumulationStyle } from "../../../api/generated/EtfAccumulationStyle";
import { dayText } from "./etfText";
import { type StockMoves, stockMovesOf } from "./stockMoves";
import type { MovePeriod } from "./wallStory";

const MIN_COLLECTED_DAYS = 2;

export interface ReadyStockMoves {
  readonly state: "ready";
  readonly stocks: readonly StockMoves[];
  readonly days: number;
  readonly on: string | null;
  readonly period: MovePeriod | null;
  readonly comparedDays: readonly string[];
}

export type StockMovesResult =
  | { readonly state: "pending" }
  | { readonly state: "failed"; readonly retry: () => void }
  | { readonly state: "too-few-days" }
  | ReadyStockMoves;

export const spanText = ({ on, days }: Pick<ReadyStockMoves, "on" | "days">): string => (on === null ? `최근 ${days}일 동안` : `${dayText(on)}에`);

export function useStockMoves(window: EtfAccumulationWindow, style: EtfAccumulationStyle, on: string | null = null): StockMovesResult {
  const buy = useEtfAccumulation(window, style, "buy", on);
  const sell = useEtfAccumulation(window, style, "sell", on);
  const { refetch: refetchBuy } = buy;
  const { refetch: refetchSell } = sell;
  return useMemo((): StockMovesResult => {
    if (buy.data !== undefined && sell.data !== undefined) {
      const { collectedDays, fromDate, toDate, comparedDays } = buy.data;
      if (collectedDays < MIN_COLLECTED_DAYS) return { state: "too-few-days" };
      return {
        state: "ready",
        stocks: stockMovesOf(buy.data.rows, sell.data.rows),
        days: Math.min(window, collectedDays - 1),
        on,
        period: fromDate === null || toDate === null ? null : { from: fromDate, to: toDate },
        comparedDays,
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
  }, [window, on, buy.data, buy.isError, sell.data, sell.isError, refetchBuy, refetchSell]);
}

export function usePrepareStockMoves(window: EtfAccumulationWindow, style: EtfAccumulationStyle): (on: string | null) => Promise<void> {
  const client = useQueryClient();
  return useCallback(
    async (on) => {
      await Promise.all([client.prefetchQuery(etfAccumulationQuery(window, style, "buy", on)), client.prefetchQuery(etfAccumulationQuery(window, style, "sell", on))]);
    },
    [client, window, style],
  );
}
