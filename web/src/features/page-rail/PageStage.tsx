import { lazy, Suspense } from "react";
import { Navigate } from "react-router";
import { usePublicMode } from "../../public-mode/serverMode";
import { useIsOperator } from "../../public-mode/session";
import { AccumulatePage } from "../accumulate-page/AccumulatePage";
import { BacktestPage } from "../backtest-page/BacktestPage";
import { EtfPage } from "../etf-page/EtfPage";
import { HeatmapPage } from "../heatmap-page/HeatmapPage";
import { JournalPage } from "../journal-page/JournalPage";
import { MarketPage } from "../market-page/MarketPage";
import { ALL_PAGES, isPageShown, type ContentPageId } from "./pages";
import "./pageRail.css";

const OpsPage = lazy(() => import("../ops/OpsPage").then((m) => ({ default: m.OpsPage })));

const BODIES = { market: MarketPage, heatmap: HeatmapPage, etf: EtfPage, journal: JournalPage, backtest: BacktestPage, accumulate: AccumulatePage, ops: OpsPage } as const;

export function PageStage({ page }: { page: ContentPageId }) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  if (!isPageShown(page, publicMode, operator)) return <Navigate to="/" replace />;
  const Body = BODIES[page];
  return (
    <main aria-label={ALL_PAGES.find((entry) => entry.id === page)!.label} className="page-stage">
      <Suspense fallback={null}>
        <Body />
      </Suspense>
    </main>
  );
}
