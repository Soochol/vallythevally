import { useRefetchNamesOnConnect } from "./session/refetchNamesOnConnect";
import { lazy, Suspense, useEffect } from "react";
import { useLocation } from "react-router";
import { PageRail } from "./features/page-rail/PageRail";
import { PageStage } from "./features/page-rail/PageStage";
import { preloadShellDialogs, RouteShell } from "./features/shell/RouteShell";
import { preloadWhenIdle } from "./features/shell/idlePreload";
import { ShellSkeleton } from "./features/shell/ShellSkeleton";
import { PageTopbar } from "./features/page-rail/PageTopbar";
import { useHiddenWorkspaceKeys } from "./features/page-rail/useHiddenWorkspaceKeys";
import { isContentPage, pageOfPath, type PageId } from "./features/page-rail/pages";
import { loadKiwoomLink } from "./session/system";
import { useSymbolInfo } from "./api/queries";
import { ChartPopHost, preloadChartPops } from "./features/indicator-command/ChartPopHost";
import { watchChartSettings } from "./chart/settingsHistory";
import { Landing } from "./features/landing/Landing";
import { needsChoice } from "./stores/setupWizardOpen";
import { SetupChangedNotice } from "./features/status/SetupChangedNotice";
import { useAccountStore } from "./stores/account";
import { lazyDialog } from "./features/shell/lazyDialog";
import { ConnectionViewHost } from "./features/status/ConnectionViewHost";
import { ShellBanner } from "./features/status/ShellBanner";
import { StatusBar } from "./features/status/StatusBar";
import { CoachTourHost } from "./features/coach/CoachTour";
import { TickReplayHost } from "./features/tick-replay/TickReplayHost";
import { Topbar } from "./features/topbar/Topbar";
import { useHotkeys } from "./features/useHotkeys";
import { useSimilarHotkeys } from "./features/similar/useSimilarHotkeys";
import { useArrangementKeys } from "./features/workspace/useArrangementKeys";
import { useWorkspaceTabGuard } from "./features/workspace/useWorkspaceTabGuard";
import { useOpenFromAddress } from "./features/useOpenFromAddress";
import { useCell } from "./stores/layout";
import { usePersistStore } from "./stores/persist";
import { useSelectionStore } from "./stores/selection";
import { useUiStore } from "./stores/ui";
import { DrawingToolbar } from "./features/drawings/DrawingToolbar";
import { WindowVisibleProvider } from "./features/workspace/windowVisibility";
import { Workspace } from "./features/workspace/Workspace";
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

const isAnySoundEnabled = (): boolean => {
  const { orderSettings, tradeHighlight } = useUiStore.getState().prefs;
  return orderSettings.sound || isTradeHighlightSoundEnabled(tradeHighlight);
};

export function ChartRoute() {
  const rawPage = pageOfPath(useLocation().pathname) ?? "workspace";
  const page: PageId = rawPage;
  const restoring = usePersistStore((s) => s.phase.kind === "restoring");
  const account = useAccountStore((s) => s.status);
  useRefetchNamesOnConnect();
  useEffect(() => installKeyboardInset(), []);
  useEffect(() => installSoundPrimer(isAnySoundEnabled), []);
  useEffect(() => preloadWhenIdle([SearchDialog.preload, ScreenDialog.preload, preloadShellDialogs, preloadChartPops]), []);
  return (
    <RouteShell overlaysEnabled={!restoring} accountDialogs={page !== "home"}>
      {restoring || needsChoice(account) ? <ShellSkeleton restoring={restoring} /> : <ChartScreen page={page} />}
      {page === "home" && <div className="fixed inset-0 z-50 bg-bg"><Landing /></div>}
    </RouteShell>
  );
}

function DesktopWorkspaceShell({ page }: { page: PageId }) {
  const onWorkspace = page === "workspace";
  const cellId = useSelectionStore((s) => s.activeCell);
  const cell = useCell(cellId);
  const info = useSymbolInfo(cell.symbol).data;
  const pushRecent = useUiStore((s) => s.pushRecent);

  useWorkspaceTabGuard(onWorkspace);
  useOpenFromAddress(onWorkspace);
  useEffect(() => {
    if (info) pushRecent(info.code);
  }, [info, pushRecent]);

  const shownPage = isContentPage(page) ? page : null;

  return (
    <>
      {onWorkspace ? <Topbar /> : <PageTopbar />}
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1">
          <div inert={!onWorkspace} className={"absolute inset-0 flex" + (onWorkspace ? "" : " invisible")}>
            <WindowVisibleProvider value={onWorkspace}>
              <DrawingToolbar />
              <Workspace />
            </WindowVisibleProvider>
          </div>
          {shownPage && <PageStage page={shownPage} />}
        </div>
        <PageRail page={page} />
      </div>
      <StatusBar />
    </>
  );
}

function ChartScreen({ page }: { page: PageId }) {
  const onWorkspace = page === "workspace";
  const desktop = useMediaQuery(DESKTOP_QUERY);

  useHiddenWorkspaceKeys(!onWorkspace);
  useHotkeys(onWorkspace);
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
      inert={page === "home"}
      className={
        "app-shell relative flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-bg" +
        (page === "home" ? " invisible" : "")
      }
    >
      <ConnectionViewHost />
      {desktop ? (
        <DesktopWorkspaceShell page={page} />
      ) : (
        <Suspense fallback={null}>
          <PhoneShell page={page} />
        </Suspense>
      )}
      <ShellBanner />
      <SearchDialog />
      <ChartPopHost />
      <TickReplayHost />
      <ScreenDialog />
      <SetupChangedNotice />
      <CoachTourHost page={page} />
    </div>
  );
}
