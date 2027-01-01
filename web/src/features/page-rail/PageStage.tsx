import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Navigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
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
  brief: lazyPage(() => import("../brief-page/BriefPage"), "BriefPage"),
  calendar: lazyPage(() => import("../calendar-page/CalendarPage"), "CalendarPage"),
  heatmap: lazyPage(() => import("../heatmap-page/HeatmapPage"), "HeatmapPage"),
  etf: lazyPage(() => import("../etf-page/EtfPage"), "EtfPage"),
  board: lazyPage(() => import("../board/BoardPage"), "BoardPage"),
  requests: lazyPage(() => import("../requests/RequestsPage"), "RequestsPage"),
  journal: lazyPage(() => import("../journal-page/JournalPage"), "JournalPage"),
  backtest: lazyPage(() => import("../backtest-page/BacktestPage"), "BacktestPage"),
  ops: lazyPage(() => import("../ops/OpsPage"), "OpsPage"),
  stock: lazyPage(() => import("../stock-page/StockPage"), "StockPage"),
};

export const preloadPage = (page: StagePageId): Promise<void> => PAGES[page].preload();

export type StageFrame = ComponentType<{ label: string; children: ReactNode }>;

const PlainStage: StageFrame = ({ label, children }) => (
  <main aria-label={label} className="page-stage">
    {children}
  </main>
);

export function PageStage({ page, fallback = null, frame: Frame = PlainStage }: { page: StagePageId; fallback?: ReactNode; frame?: StageFrame }) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  if (!isPageShown(page, publicMode, { operator, signedIn })) return <Navigate to="/" replace />;
  const { Body } = PAGES[page];
  return (
    <Frame label={labelOfPage(page)}>
      <ScreenPartBoundary key={page} fallback={<ScreenPartFailure />}>
        <Suspense fallback={fallback}>
          <Body />
        </Suspense>
      </ScreenPartBoundary>
    </Frame>
  );
}
