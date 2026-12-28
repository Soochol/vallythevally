import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Navigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useCodePanelLayout } from "../../persist/codePanelLayout";
import { useAccountStore } from "../../stores/account";
import { useCodePanel } from "../../stores/codePanel";
import { codeSplitStyle } from "../code-panel/codeSplit";
import { loadScreenPart, ScreenPartBoundary, ScreenPartFailure } from "../shell/screenPart";
import { isPageShown, labelOfPage, type ContentPageId } from "./pages";
import "./pageRail.css";

interface LazyPage {
  readonly Body: ComponentType;
  readonly preload: () => Promise<void>;
}

function lazyPage<K extends string>(load: () => Promise<Record<K, ComponentType>>, key: K): LazyPage {
  let pending: Promise<Record<K, ComponentType>> | null = null;
  const loadOnce = () =>
    (pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    }));
  return {
    Body: lazy<ComponentType>(() => loadScreenPart(loadOnce).then((module) => ({ default: module[key] }))),
    preload: async () => void (await loadOnce()),
  };
}

export type StagePageId = ContentPageId | "home";

const PAGES: Record<StagePageId, LazyPage> = {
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

export const preloadPage = (page: StagePageId): Promise<void> => PAGES[page].preload();

function StageFrame({ label, children }: { label: string; children: ReactNode }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const besideCode = useCodePanel((s) => s.target?.kind === "strategy") && desktop;
  const share = useCodePanelLayout((s) => s.chartShare);
  return (
    <main aria-label={label} className="page-stage" data-beside-code={besideCode || undefined} style={besideCode ? codeSplitStyle(share) : undefined}>
      {children}
    </main>
  );
}

export function PageStage({ page, fallback = null }: { page: StagePageId; fallback?: ReactNode }) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  if (!isPageShown(page, publicMode, { operator, signedIn })) return <Navigate to="/" replace />;
  const { Body } = PAGES[page];
  return (
    <StageFrame label={labelOfPage(page)}>
      <ScreenPartBoundary key={page} fallback={<ScreenPartFailure />}>
        <Suspense fallback={fallback}>
          <Body />
        </Suspense>
      </ScreenPartBoundary>
    </StageFrame>
  );
}
