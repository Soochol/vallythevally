import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { buildHomeStocks, type HomeStock } from "./homeStocks";
import { type HomeRanking, useHomeRanking } from "./useHomeRanking";
import { type HomeThemeBoard, useHomeThemeBoard } from "./useHomeThemeBoard";

export interface HomeStocks {
  readonly tradeAmount: HomeRanking;
  readonly gainers: HomeRanking;
  readonly losers: HomeRanking;
  readonly themeBoard: HomeThemeBoard;
  readonly byCode: ReadonlyMap<SymbolCode, HomeStock>;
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

  return { tradeAmount, gainers, losers, themeBoard, byCode };
}
