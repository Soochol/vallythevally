import { useRefetchNamesOnConnect } from "./session/refetchNamesOnConnect";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { usePublicMode } from "./api/serverMode";
import { PageRail } from "./features/page-rail/PageRail";
import { PageStage, type StagePageId } from "./features/page-rail/PageStage";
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
import { useAccountStore } from "./stores/account";
import { syncInboxToCommPanel, useCommPanelStore } from "./stores/commPanel";
import { lazyDialog } from "./features/shell/lazyDialog";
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
import { useCell } from "./stores/layout";
import { usePersistStore } from "./stores/persist";
import { useSelectionStore } from "./stores/selection";
import { useUiStore } from "./stores/ui";
import { DrawingToolbar } from "./features/drawings/DrawingToolbar";
import { WindowVisibleProvider } from "./features/workspace/windowVisibility";
import { Workspace } from "./features/workspace/Workspace";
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
const LazyCommPanel = lazy(() => import("./features/community/CommPanel").then((module) => ({ default: module.CommPanel })));
const LazyChatWindow = lazy(() => import("./features/community/ChatWindow").then((module) => ({ default: module.ChatWindow })));
const LazyImportantNoticeBanner = lazy(() => import("./features/community/ImportantNoticeBanner").then((module) => ({ default: module.ImportantNoticeBanner })));

const isAnySoundEnabled = (): boolean => {
  const { orderSettings, tradeHighlight } = useUiStore.getState().prefs;
  return orderSettings.sound || isTradeHighlightSoundEnabled(tradeHighlight);
};

function useCommunityLiveSync(): void {
  const queryClient = useQueryClient();
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");

  useEffect(() => {
    if (!publicMode || !signedIn) {
      const store = useCommPanelStore.getState();
      if (store.importantBanner !== null) store.setImportantBanner(null);
      if (store.unreadNews !== 0) store.setUnreadNews(0);
      return;
    }

    let cancelled = false;
    let stopLive: (() => void) | null = null;
    let unsubscribe: (() => void) | null = null;
    const controller = new AbortController();

    void Promise.all([
      import("./api/community"),
      import("./features/community/liveClient"),
    ])
      .then(([{ fetchInbox }, { liveClient }]) => {
        if (cancelled) return;
        const syncInbox = () =>
          queryClient
            .fetchQuery({
              queryKey: ["community", "inbox"],
              queryFn: ({ signal }) => fetchInbox(signal),
              staleTime: 0,
            })
            .then((data) => {
              if (cancelled) return;
              syncInboxToCommPanel(data);
            })
            .catch(() => {});

        unsubscribe = liveClient.subscribe((event) => {
          switch (event.type) {
            case "broadcast":
            case "broadcast_retracted":
            case "broadcast_dismissed":
            case "inbox":
              void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
              if (event.type === "broadcast_retracted") {
                void syncInbox();
              }
              break;
            case "chat":
            case "chat_deleted":
              void queryClient.invalidateQueries({ queryKey: ["community", "chat"] });
              break;
            case "symbol_note":
              void queryClient.invalidateQueries({ queryKey: ["community", "symbol-notes"] });
              break;
            default:
              break;
          }
        });

        stopLive = () => liveClient.stop();
        liveClient.start();
        void fetchInbox(controller.signal)
          .then((data) => {
            if (cancelled) return;
            queryClient.setQueryData(["community", "inbox"], data);
            syncInboxToCommPanel(data);
          })
          .catch(() => {});
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      controller.abort();
      unsubscribe?.();
      stopLive?.();
    };
  }, [publicMode, queryClient, signedIn]);
}

export function ChartRoute() {
  const rawPage = pageOfPath(useLocation().pathname) ?? "workspace";
  const page: PageId = rawPage;
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const restoring = usePersistStore((s) => s.phase.kind === "restoring");
  const showLandingOverlay = !desktop && page === "home";
  useRefetchNamesOnConnect();
  useEffect(() => installKeyboardInset(), []);
  useEffect(() => installSoundPrimer(isAnySoundEnabled), []);
  useEffect(() => preloadWhenIdle([SearchDialog.preload, ScreenDialog.preload, preloadShellDialogs, preloadChartPops]), []);
  return (
    <RouteShell overlaysEnabled={!restoring} accountDialogs={!showLandingOverlay}>
      {restoring ? <ShellSkeleton restoring={restoring} /> : <ChartScreen page={page} />}
      {showLandingOverlay && <div className="fixed inset-0 z-[var(--z-dialog)] bg-bg"><Landing /></div>}
    </RouteShell>
  );
}

function DesktopWorkspaceShell({ page }: { page: PageId }) {
  const onWorkspace = page === "workspace";
  const cellId = useSelectionStore((s) => s.activeCell);
  const cell = useCell(cellId);
  const info = useSymbolInfo(cell.symbol).data;
  const pushRecent = useUiStore((s) => s.pushRecent);
  const commPanelOpen = useCommPanelStore((s) => s.open);
  const commPanelTab = useCommPanelStore((s) => s.tab);
  const chatOpen = useCommPanelStore((s) => s.chatOpen);
  const closeCommPanel = useCommPanelStore((s) => s.close);
  const importantBanner = useCommPanelStore((s) => s.importantBanner);
  const shellBodyRef = useRef<HTMLDivElement>(null);

  useWorkspaceTabGuard(onWorkspace);
  useOpenFromAddress(onWorkspace);
  useEffect(() => {
    if (info) pushRecent(info.code);
  }, [info, pushRecent]);
  useEffect(() => {
    if (!onWorkspace && commPanelOpen && commPanelTab === "symbol") {
      closeCommPanel();
    }
  }, [closeCommPanel, commPanelOpen, commPanelTab, onWorkspace]);

  const shownPage: StagePageId | null = page === "home" ? "home" : isContentPage(page) ? page : null;
  const commPanelVisible = commPanelOpen && !(commPanelTab === "symbol" && !onWorkspace);

  return (
    <>
      <WorkspaceSeatKeeper />
      {page === "workspace" ? <Topbar /> : <PageTopbar page={page} />}
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {importantBanner !== null && (
            <div className="mx-[var(--island-gap)] mt-[var(--island-gap)] flex-none phone:hidden">
              <Suspense fallback={null}>
                <LazyImportantNoticeBanner />
              </Suspense>
            </div>
          )}
          <div ref={shellBodyRef} className="comm-shell-body relative flex min-h-0 min-w-0 flex-1">
            <div className="relative flex min-h-0 min-w-0 flex-1">
              <div inert={!onWorkspace} className={"absolute inset-0 flex" + (onWorkspace ? "" : " invisible")}>
                <WindowVisibleProvider value={onWorkspace}>
                  <DrawingToolbar />
                  <Workspace />
                </WindowVisibleProvider>
              </div>
              {shownPage && <PageStage page={shownPage} />}
            </div>
            {commPanelVisible && (
              <Suspense fallback={null}>
                <LazyCommPanel layer={onWorkspace ? "workspace" : "page"} containerRef={shellBodyRef} />
              </Suspense>
            )}
            {chatOpen && (
              <Suspense fallback={null}>
                <LazyChatWindow containerRef={shellBodyRef} />
              </Suspense>
            )}
          </div>
        </div>
        <PageRail page={page} />
      </div>
      <StatusBar rail={onWorkspace} sheetVisible={commPanelVisible} sheetContainerRef={shellBodyRef} />
    </>
  );
}

function ChartScreen({ page }: { page: PageId }) {
  const onWorkspace = page === "workspace";
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hideShellForLanding = !desktop && page === "home";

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
      inert={hideShellForLanding}
      className={
        "app-shell relative flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-bg" +
        (hideShellForLanding ? " invisible" : "")
      }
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
