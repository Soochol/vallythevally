import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Navigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { loadScreenPart, ScreenPartBoundary, ScreenPartFailure } from "../shell/screenPart";
import { isPageShown, labelOfPage, type ContentPageId } from "./pages";
import "./pageRail.css";

function lazyPage<K extends string>(load: () => Promise<Record<K, ComponentType>>, key: K): ComponentType {
  return lazy<ComponentType>(() => loadScreenPart(load).then((module) => ({ default: module[key] })));
}

export type StagePageId = ContentPageId | "home";

const BODIES: Record<StagePageId, ComponentType> = {
  home: lazyPage(() => import("../home/HomePage"), "HomePage"),
  market: lazyPage(() => import("../market-page/MarketPage"), "MarketPage"),
  heatmap: lazyPage(() => import("../heatmap-page/HeatmapPage"), "HeatmapPage"),
  etf: lazyPage(() => import("../etf-page/EtfPage"), "EtfPage"),
  board: lazyPage(() => import("../board/BoardPage"), "BoardPage"),
  requests: lazyPage(() => import("../requests/RequestsPage"), "RequestsPage"),
  journal: lazyPage(() => import("../journal-page/JournalPage"), "JournalPage"),
  backtest: lazyPage(() => import("../backtest-page/BacktestPage"), "BacktestPage"),
  ops: lazyPage(() => import("../ops/OpsPage"), "OpsPage"),
};

export function PageStage({ page, fallback = null }: { page: StagePageId; fallback?: ReactNode }) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  if (!isPageShown(page, publicMode, { operator, signedIn })) return <Navigate to="/" replace />;
  const Body = BODIES[page];
  return (
    <main aria-label={labelOfPage(page)} className="page-stage">
      <ScreenPartBoundary key={page} fallback={<ScreenPartFailure />}>
        <Suspense fallback={fallback}>
          <Body />
        </Suspense>
      </ScreenPartBoundary>
    </main>
  );
}
