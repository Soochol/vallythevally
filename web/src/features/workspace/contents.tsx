import { lazy, type ComponentType } from "react";
import type { WindowId, WindowKind } from "../../layout/kinds";
import { ScreenerPanel } from "../screener/ScreenerPanel";
import { WatchPanel } from "../watch/Watchlist";
import { ChartWindow } from "./ChartWindow";

type WindowBody = ComponentType<{ id: WindowId }>;
export type WindowContent = { readonly Content: WindowBody; readonly overflow: "auto" | "hidden" };

function lazyWindow<K extends string>(load: () => Promise<Record<K, WindowBody>>, key: K): WindowContent {
  return { Content: lazy<WindowBody>(() => load().then((module) => ({ default: module[key] }))), overflow: "hidden" };
}

export const WINDOW_CONTENT: { readonly [K in WindowKind]: WindowContent } = {
  chart: { Content: ChartWindow, overflow: "hidden" },
  watchlist: { Content: WatchPanel, overflow: "hidden" },
  screener: { Content: ScreenerPanel, overflow: "hidden" },
  indicators: lazyWindow(() => import("../indicator-command/IndicatorAddWindow"), "IndicatorAddWindow"),
  trades: lazyWindow(() => import("../trades/TradesWindow"), "TradesWindow"),
  book: lazyWindow(() => import("../book/BookWindow"), "BookWindow"),
  program: lazyWindow(() => import("../program/ProgramWindow"), "ProgramWindow"),
  brokers: lazyWindow(() => import("../brokers/BrokersWindow"), "BrokersWindow"),
  order: lazyWindow(() => import("../order/OrderWindow"), "OrderWindow"),
  ranking: lazyWindow(() => import("../ranking/RankingWindow"), "RankingWindow"),
  premarket: lazyWindow(() => import("../premarket/PreMarketWindow"), "PreMarketWindow"),
  scanner: lazyWindow(() => import("../scanner/ScannerWindow"), "ScannerWindow"),
  themes: lazyWindow(() => import("../themes/ThemesWindow"), "ThemesWindow"),
  tape_matrix: lazyWindow(() => import("../tape-matrix/TapeMatrixWindow"), "TapeMatrixWindow"),
  whale: lazyWindow(() => import("../whale/WhaleWindow"), "WhaleWindow"),
  similar: lazyWindow(() => import("../similar/SimilarWindow"), "SimilarWindow"),
  index_intraday: lazyWindow(() => import("../index-intraday/IndexIntradayWindow"), "IndexIntradayWindow"),
  investors: lazyWindow(() => import("../investors/InvestorsWindow"), "InvestorsWindow"),
  portfolio: lazyWindow(() => import("../portfolio/PortfolioWindow"), "PortfolioWindow"),
};
