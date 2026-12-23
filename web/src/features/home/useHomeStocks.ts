import { useEffect, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { buildHomeStocks, type HomeStock } from "./homeStocks";
import { type HomeRanking, useHomeRanking } from "./useHomeRanking";
import { type HomeThemeBoard, useHomeThemeBoard } from "./useHomeThemeBoard";

const STOCKS_WAIT_MS = 3000;

export type HomeSwarmState =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | { readonly kind: "empty" }
  | { readonly kind: "ready"; readonly stocks: readonly HomeStock[] };

export interface HomeStocks {
  readonly tradeAmount: HomeRanking;
  readonly gainers: HomeRanking;
  readonly losers: HomeRanking;
  readonly themeBoard: HomeThemeBoard;
  readonly byCode: ReadonlyMap<SymbolCode, HomeStock>;
  readonly swarm: HomeSwarmState;
}

const rankingSettled = ({ kindOn, feed }: HomeRanking): boolean => !kindOn || feed.page !== null || feed.error !== null;

function useWaited(ms: number, started: boolean): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => setWaited(true), ms);
    return () => clearTimeout(timer);
  }, [ms, started]);
  return waited;
}

export function useHomeStocks(moversShown: boolean): HomeStocks {
  const tradeAmount = useHomeRanking("tradeAmount", false);
  const gainers = useHomeRanking("gainers", !moversShown);
  const losers = useHomeRanking("losers", !moversShown);
  const themeBoard = useHomeThemeBoard(true);
  const themes = themeBoard.data?.themes;
  const stocks = useMemo(
    () => buildHomeStocks({ tradeAmount: tradeAmount.rows, movers: [...gainers.rows, ...losers.rows], themes: themes ?? [] }),
    [tradeAmount.rows, gainers.rows, losers.rows, themes],
  );
  const byCode = useMemo(() => new Map(stocks.map((stock) => [stock.code, stock])), [stocks]);
  const waited = useWaited(STOCKS_WAIT_MS, moversShown);
  const settled = [tradeAmount, gainers, losers].every(rankingSettled) && (themes !== undefined || themeBoard.isError);

  const swarm: HomeSwarmState = (() => {
    if (stocks.length > 0 && (settled || waited)) return { kind: "ready", stocks };
    if (!settled) return { kind: "loading" };
    if (tradeAmount.feed.error !== null && !tradeAmount.feed.notPrepared) return { kind: "failed", retry: tradeAmount.feed.retry };
    return { kind: "empty" };
  })();

  return { tradeAmount, gainers, losers, themeBoard, byCode, swarm };
}
