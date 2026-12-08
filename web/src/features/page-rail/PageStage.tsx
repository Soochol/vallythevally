import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Navigate } from "react-router";
import { usePublicMode } from "../../public-mode/serverMode";
import { useIsOperator } from "../../public-mode/session";
import { ALL_PAGES, isPageShown, type ContentPageId } from "./pages";
import "./pageRail.css";

function lazyPage<K extends string>(load: () => Promise<Record<K, ComponentType>>, key: K): ComponentType {
  return lazy<ComponentType>(() => load().then((module) => ({ default: module[key] })));
}

const BODIES: Record<ContentPageId, ComponentType> = {
  market: lazyPage(() => import("../market-page/MarketPage"), "MarketPage"),
  heatmap: lazyPage(() => import("../heatmap-page/HeatmapPage"), "HeatmapPage"),
  etf: lazyPage(() => import("../etf-page/EtfPage"), "EtfPage"),
  journal: lazyPage(() => import("../journal-page/JournalPage"), "JournalPage"),
  backtest: lazyPage(() => import("../backtest-page/BacktestPage"), "BacktestPage"),
  accumulate: lazyPage(() => import("../accumulate-page/AccumulatePage"), "AccumulatePage"),
  ops: lazyPage(() => import("../ops/OpsPage"), "OpsPage"),
};

export function PageStage({ page, fallback = null }: { page: ContentPageId; fallback?: ReactNode }) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  if (!isPageShown(page, publicMode, { operator })) return <Navigate to="/" replace />;
  const Body = BODIES[page];
  return (
    <main aria-label={ALL_PAGES.find((entry) => entry.id === page)!.label} className="page-stage">
      <Suspense fallback={fallback}>
        <Body />
      </Suspense>
    </main>
  );
}
