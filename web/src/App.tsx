import { useRefetchNamesOnConnect } from "./api/refetchNamesOnConnect";
import { ConfirmHost } from "./features/overlay/Confirm";
import { TooltipHost } from "./features/overlay/Tooltip";
import { lazy, Suspense, useEffect } from "react";
import { useLocation } from "react-router";
import { PageRail } from "./features/page-rail/PageRail";
import { ShellSkeleton } from "./features/shell/ShellSkeleton";
import { PageStage } from "./features/page-rail/PageStage";
import { PageTopbar } from "./features/page-rail/PageTopbar";
import { useHiddenWorkspaceKeys } from "./features/page-rail/useHiddenWorkspaceKeys";
import { isContentPage, pageOfPath, type PageId } from "./features/page-rail/pages";
import { loadKiwoomLink } from "./api/system";
import { SystemSettingsDialog } from "./features/system-settings/SystemSettingsDialog";
import { useSymbolInfo } from "./api/queries";
import { ChartPopHost } from "./features/indicator-command/ChartPopHost";
import { watchChartSettings } from "./features/indicator-command/settingsHistory";
import { ScreenDialog } from "./features/screen-dialog/ScreenDialog";
import { Landing } from "./features/landing/Landing";
import { PublicSetupWizard } from "./public-mode/PublicSetupWizard";
import { usePublicMode } from "./public-mode/serverMode";
import { SetupWizard } from "./features/setup-wizard/SetupWizard";
import { needsChoice, useWizardOpening, useWizardStore, wizardVisible } from "./features/setup-wizard/wizardOpen";
import { KeyOwnerDialog } from "./features/direct-feed/KeyOwnerDialog";
import { SunsetNotice } from "./features/sunset/SunsetNotice";
import { SetupChangedNotice } from "./features/status/SetupChangedNotice";
import { ReplaceLocalScreen } from "./features/account/ReplaceLocalScreen";
import { useAccountStore } from "./stores/account";
import { HotkeySheet } from "./features/hotkey-sheet/HotkeySheet";
import { SearchDialog } from "./features/search/SearchDialog";
import { ConnectionViewHost } from "./features/status/ConnectionViewHost";
import { ShellBanner } from "./features/status/ShellBanner";
import { StatusBar } from "./features/status/StatusBar";
import { Toast } from "./features/toast/Toast";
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
import { isTradeHighlightSoundEnabled } from "./features/trades/highlight";
import { applyStoredDensity } from "./persist/density";
import { applyStoredTheme } from "./persist/theme";

applyStoredTheme();
applyStoredDensity();
watchChartSettings();

const PhoneShell = lazy(() => import("./features/phone-shell/PhoneShell").then((module) => ({ default: module.PhoneShell })));

const isAnySoundEnabled = (): boolean => {
  const { orderSettings, tradeHighlight } = useUiStore.getState().prefs;
  return orderSettings.sound || isTradeHighlightSoundEnabled(tradeHighlight);
};

export function ChartRoute() {
  const publicMode = usePublicMode();
  const rawPage = pageOfPath(useLocation().pathname) ?? "workspace";
  const page: PageId = rawPage;
  const restoring = usePersistStore((s) => s.phase.kind === "restoring");
  const account = useAccountStore((s) => s.status);
  const wizardOpen = useWizardStore((s) => s.open);
  useWizardOpening(account);
  useRefetchNamesOnConnect();
  useEffect(() => installKeyboardInset(), []);
  useEffect(() => installSoundPrimer(isAnySoundEnabled), []);
  if (account?.state === "signed_out") return <Landing />;
  if (account?.state === "owner_mismatch") return <ReplaceLocalScreen status={account} />;
  return (
    <>
      {restoring || needsChoice(account) ? <ShellSkeleton restoring={restoring} /> : <ChartScreen page={page} />}
      {page === "home" && <div className="fixed inset-0 z-50 bg-bg"><Landing /></div>}
      {wizardVisible(account, wizardOpen) && (publicMode ? <PublicSetupWizard /> : <SetupWizard />)}
    </>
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
      {onWorkspace ? <Topbar /> : <PageTopbar page={page} />}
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
      <HotkeySheet />
      <ChartPopHost />
      <TickReplayHost />
      <ScreenDialog />
      <SystemSettingsDialog />
      <SetupChangedNotice />
      <KeyOwnerDialog />
      <SunsetNotice />
      <Toast />
      <CoachTourHost page={page} />
      <ConfirmHost />
      <TooltipHost />
    </div>
  );
}
