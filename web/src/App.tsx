import { useRefetchNamesOnConnect } from "./session/refetchNamesOnConnect";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Navigate, useLocation } from "react-router";
import { useCommunityLiveSync } from "./features/community/useCommunityLiveSync";
import { preloadWorkspaceOverview } from "./features/overview/preload";
import { PageRail } from "./features/page-rail/PageRail";
import { PageStage, type StagePageId } from "./features/page-rail/PageStage";
import { preloadShellDialogs, RouteShell } from "./features/shell/RouteShell";
import { preloadSentenceFields } from "./features/screener/DeferredSentenceFields";
import { preloadWhenIdle } from "./features/shell/idlePreload";
import { ShellSkeleton } from "./features/shell/ShellSkeleton";
import { PageTopbar } from "./features/page-rail/PageTopbar";
import { useHiddenWorkspaceKeys } from "./features/page-rail/useHiddenWorkspaceKeys";
import { formerChartAddressTarget, useCurrentPage } from "./features/page-rail/currentPage";
import { isCardlessPage, isContentPage, showsPageRail, usesPageBackground, type PageId } from "./features/page-rail/pages";
import { recordVisitedScreen } from "./features/requests/screenTracker";
import { loadKiwoomLink } from "./session/system";
import { useSymbolInfo } from "./api/queries";
import { ChartPopHost, preloadChartPops } from "./features/indicator-command/ChartPopHost";
import { watchChartSettings } from "./chart/settingsHistory";
import { useAccountStore } from "./stores/account";
import { useCommPanelStore } from "./stores/commPanel";
import { useCustomIndicatorPanel } from "./stores/customIndicatorPanel";
import { useLayoutMenuPresentation } from "./features/layouts/presentation";
import { setIndicatorCodeOpener } from "./features/screener/indicatorCodeLink";
import { lazyDialog } from "./features/shell/lazyDialog";
import { loadScreenPart, ScreenPartBoundary, ScreenPartFailure } from "./features/shell/screenPart";
import { ConnectionViewHost } from "./features/status/ConnectionViewHost";
import { RealtimeStopHost } from "./features/status/RealtimeStopHost";
import { StatusBar } from "./features/status/StatusBar";
import { CoachTourHost } from "./features/coach/CoachTour";
import { TickReplayHost } from "./features/tick-replay/TickReplayHost";
import { Topbar } from "./features/topbar/Topbar";
import { useHotkeys } from "./features/useHotkeys";
import { useLayoutSaveKey } from "./features/layouts/useLayoutSaveKey";
import { useSimilarHotkeys } from "./features/similar/useSimilarHotkeys";
import { useArrangementKeys } from "./features/workspace/useArrangementKeys";
import { useWorkspaceTabGuard } from "./features/workspace/useWorkspaceTabGuard";
import { useOpenFromAddress } from "./features/useOpenFromAddress";
import { useCell, useLayoutStore } from "./stores/layout";
import { useIsVisitor, usePersistStore } from "./stores/persist";
import { followEtfAlertsInOtherTabs, useEtfAlertsStore } from "./stores/etfAlerts";
import { followIndicatorAlertsInOtherTabs, useIndicatorAlertsStore } from "./stores/indicatorAlerts";
import { followPriceAlertsInOtherTabs, usePriceAlertsStore } from "./stores/priceAlerts";
import { useCustomIndicators } from "./stores/customIndicators";
import { anyIndicatorAlertOn, useAlertDefinitions, useAnyIndicatorAlertOn } from "./features/price-alerts/indicatorAlertsOn";
import { useRingingStore } from "./features/price-alerts/ringing";
import { useSelectionStore } from "./stores/selection";
import { keepChosenClipsReady } from "./stores/eventSound";
import { useUiStore } from "./stores/ui";
import { DeferredWorkspaceDesk } from "./features/workspace/deferredDesk";
import { useWakeWorkspace } from "./features/workspace/workspaceAwake";
import { WorkspaceSeatKeeper } from "./features/workspace/workspaceSeats";
import { installKeyboardInset } from "./lib/keyboardInset";
import { DESKTOP_QUERY, useMediaQuery } from "./lib/media";
import { installSoundPrimer } from "./lib/sound/tonePlayer";
import { isTradeHighlightSoundEnabled } from "./layout/windows/tradeHighlight";
import { applyStoredDensity } from "./persist/density";
import { applyStoredTheme } from "./persist/theme";

applyStoredTheme();
applyStoredDensity();
watchChartSettings();

const ScreenDialog = lazyDialog("screen", () => import("./features/screen-dialog/ScreenDialog").then((module) => module.ScreenDialog));
const SearchDialog = lazyDialog("search", () => import("./features/search/SearchDialog").then((module) => module.SearchDialog));
const PhoneShell = lazy(() => import("./features/phone-shell/PhoneShell").then((module) => ({ default: module.PhoneShell })));
setIndicatorCodeOpener((indicatorId, reveal) => {
  loadScreenPart(() => import("./features/screener/openIndicatorCode")).then((module) => module.openIndicatorCodeOnDesktop(indicatorId, reveal), () => undefined);
});
const LazyCodeSplit = lazy(() => loadScreenPart(() => import("./features/custom-indicator/CodeSplit")).then((module) => ({ default: module.CodeSplit })));
const LazyPriceAlertHost = lazy(() => loadScreenPart(() => import("./features/price-alerts/PriceAlertHost")).then((module) => ({ default: module.PriceAlertHost })));
const LazyIndicatorAlertHost = lazy(() => loadScreenPart(() => import("./features/price-alerts/IndicatorAlertHost")).then((module) => ({ default: module.IndicatorAlertHost })));
const LazyAlertBanner = lazy(() => loadScreenPart(() => import("./features/price-alerts/AlertBanner")).then((module) => ({ default: module.AlertBanner })));
const LazyEtfAlertHost = lazy(() => loadScreenPart(() => import("./features/price-alerts/EtfAlertHost")).then((module) => ({ default: module.EtfAlertHost })));
const LazyChatWindow = lazy(() => loadScreenPart(() => import("./features/community/ChatWindow")).then((module) => ({ default: module.ChatWindow })));
const LazyImportantNoticeBanner = lazy(() => loadScreenPart(() => import("./features/community/ImportantNoticeBanner")).then((module) => ({ default: module.ImportantNoticeBanner })));

const isAnySoundEnabled = (): boolean => {
  const { orderSettings, tradeHighlight, sounds } = useUiStore.getState().prefs;
  return orderSettings.sound || isTradeHighlightSoundEnabled(tradeHighlight) || (sounds.priceAlert && (usePriceAlertsStore.getState().alerts.length > 0 || anyIndicatorAlertOn(useLayoutStore.getState().layout, useCustomIndicators.getState().entries)));
};

export function ChartRoute() {
  const { pathname, search } = useLocation();
  const page = useCurrentPage();
  const chartAddress = formerChartAddressTarget(page, search);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const restoring = usePersistStore((s) => s.phase.kind === "restoring");
  useRefetchNamesOnConnect();
  useEffect(() => {
    recordVisitedScreen(pathname, search);
  }, [pathname, search]);
  useEffect(() => installKeyboardInset(), []);
  useEffect(() => installSoundPrimer(isAnySoundEnabled), []);
  useEffect(() => keepChosenClipsReady(), []);
  useEffect(() => preloadWhenIdle([SearchDialog.preload, ScreenDialog.preload, () => void preloadSentenceFields().catch(() => {}), preloadShellDialogs]), []);
  useEffect(() => {
    if (!desktop) preloadWhenIdle([preloadChartPops]);
  }, [desktop]);
  if (chartAddress !== null) return <Navigate to={chartAddress} replace />;
  return (
    <RouteShell overlaysEnabled={!restoring} accountDialogs>
      {restoring ? <ShellSkeleton restoring={restoring} pageBackground={desktop && usesPageBackground(page)} railShown={showsPageRail(page)} /> : <ChartScreen page={page} />}
    </RouteShell>
  );
}

function useCloseCodeOnLeave(onWorkspace: boolean): void {
  const overviewOpen = useLayoutMenuPresentation((s) => s.surface.kind === "menu");
  const onCharts = onWorkspace && !overviewOpen;
  const wasOnCharts = useRef(onCharts);
  useEffect(() => {
    const left = wasOnCharts.current && !onCharts;
    wasOnCharts.current = onCharts;
    const { target, close } = useCustomIndicatorPanel.getState();
    if (left && target !== null) close();
  }, [onCharts]);
}

function DesktopWorkspaceShell({ page }: { page: PageId }) {
  const onWorkspace = page === "workspace";
  const railShown = showsPageRail(page);
  const cellId = useSelectionStore((s) => s.activeCell);
  const cell = useCell(cellId);
  const info = useSymbolInfo(cell.symbol).data;
  const pushRecent = useUiStore((s) => s.pushRecent);
  const visitor = useIsVisitor();
  const chatOpen = useCommPanelStore((s) => s.chatOpen) && !visitor;
  const importantBanner = useCommPanelStore((s) => s.importantBanner);
  const codeOpen = useCustomIndicatorPanel((s) => s.target !== null || (s.resume && !visitor));
  useEffect(() => followPriceAlertsInOtherTabs(), []);
  useEffect(() => followEtfAlertsInOtherTabs(), []);
  useEffect(() => followIndicatorAlertsInOtherTabs(), []);
  const hasPriceAlerts = usePriceAlertsStore((s) => s.alerts.length > 0) && !visitor;
  useAlertDefinitions();
  const indicatorAlertOn = useAnyIndicatorAlertOn();
  const unannounced = useIndicatorAlertsStore((s) => s.unannounced.length > 0);
  const hasIndicatorAlerts = (indicatorAlertOn || unannounced) && !visitor;
  const ringing = useRingingStore((s) => s.queue.length > 0);
  const hasEtfAlerts = useEtfAlertsStore((s) => s.rules.length > 0) && !visitor;
  const shellBodyRef = useRef<HTMLDivElement>(null);

  const awake = useWakeWorkspace(onWorkspace);
  const [pageSettled, setPageSettled] = useState(false);
  useEffect(() => preloadWhenIdle([() => setPageSettled(true)]), []);
  useEffect(() => {
    if (awake) preloadWhenIdle([() => { preloadWorkspaceOverview().catch(() => {}); }, preloadChartPops]);
  }, [awake]);
  useWorkspaceTabGuard(onWorkspace);
  useOpenFromAddress(onWorkspace);
  useCloseCodeOnLeave(onWorkspace);
  useEffect(() => {
    if (info) pushRecent(info.code);
  }, [info, pushRecent]);

  const shownPage: StagePageId | null = page === "home" ? "home" : isContentPage(page) ? page : null;

  return (
    <>
      <WorkspaceSeatKeeper />
      {page === "workspace" ? <Topbar /> : <PageTopbar page={page} />}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {importantBanner !== null && (
            <div className="mx-[var(--island-gap)] mt-[var(--island-gap)] flex-none phone:hidden">
              <ScreenPartBoundary>
                <Suspense fallback={null}>
                  <LazyImportantNoticeBanner />
                </Suspense>
              </ScreenPartBoundary>
            </div>
          )}
          <div ref={shellBodyRef} className="comm-shell-body relative flex min-h-0 min-w-0 flex-1">
            <div className="relative flex min-h-0 min-w-0 flex-1">
              <div inert={!onWorkspace} className={"absolute inset-0 flex" + (onWorkspace ? "" : " invisible")}>
                {(onWorkspace || awake || pageSettled) && (
                  <ScreenPartBoundary fallback={onWorkspace ? <ScreenPartFailure /> : null}>
                    <DeferredWorkspaceDesk shown={onWorkspace} />
                  </ScreenPartBoundary>
                )}
              </div>
              {shownPage && <PageStage page={shownPage} />}
            </div>
          </div>
        </div>
        {railShown && <PageRail page={page} />}
        {codeOpen && (
          <ScreenPartBoundary>
            <Suspense fallback={null}>
              <LazyCodeSplit staged={onWorkspace} railShown={railShown} />
            </Suspense>
          </ScreenPartBoundary>
        )}
        {chatOpen && (
          <ScreenPartBoundary>
            <Suspense fallback={null}>
              <LazyChatWindow containerRef={shellBodyRef} />
            </Suspense>
          </ScreenPartBoundary>
        )}
      </div>
      {hasPriceAlerts && (
        <ScreenPartBoundary>
          <Suspense fallback={null}>
            <LazyPriceAlertHost />
          </Suspense>
        </ScreenPartBoundary>
      )}
      {hasIndicatorAlerts && (
        <ScreenPartBoundary>
          <Suspense fallback={null}>
            <LazyIndicatorAlertHost />
          </Suspense>
        </ScreenPartBoundary>
      )}
      {(hasPriceAlerts || hasIndicatorAlerts || ringing) && (
        <ScreenPartBoundary>
          <Suspense fallback={null}>
            <LazyAlertBanner />
          </Suspense>
        </ScreenPartBoundary>
      )}
      {hasEtfAlerts && (
        <ScreenPartBoundary>
          <Suspense fallback={null}>
            <LazyEtfAlertHost />
          </Suspense>
        </ScreenPartBoundary>
      )}
      <StatusBar railShown={railShown} workspaceShown={onWorkspace} />
    </>
  );
}

function ChartScreen({ page }: { page: PageId }) {
  const onWorkspace = page === "workspace";
  const desktop = useMediaQuery(DESKTOP_QUERY);

  useCommunityLiveSync();
  useHiddenWorkspaceKeys(!onWorkspace);
  useHotkeys(onWorkspace);
  useLayoutSaveKey(onWorkspace);
  useSimilarHotkeys(onWorkspace);
  useArrangementKeys(onWorkspace);
  useEffect(() => {
    const { loginFailure, showLoginFailure } = useAccountStore.getState();
    if (loginFailure === null) return;
    useSelectionStore.getState().showToast(loginFailure, { tone: "error" });
    showLoginFailure(null);
  }, []);
  useEffect(() => {
    const load = new AbortController();
    void loadKiwoomLink(load.signal);
    return () => load.abort();
  }, []);

  return (
    <div
      data-page-bg={desktop && usesPageBackground(page) ? "" : undefined}
      data-cardless={desktop && isCardlessPage(page) ? "" : undefined}
      className="app-shell relative flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-bg"
    >
      <ConnectionViewHost />
      <RealtimeStopHost />
      {desktop ? (
        <DesktopWorkspaceShell page={page} />
      ) : (
        <Suspense fallback={null}>
          <PhoneShell page={page} />
        </Suspense>
      )}
      <SearchDialog />
      <ChartPopHost />
      <TickReplayHost />
      <ScreenDialog />
      <CoachTourHost page={page} />
    </div>
  );
}
