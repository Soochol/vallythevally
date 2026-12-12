import { lazy, type ReactNode, Suspense } from "react";
import { Navigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { ReplaceLocalScreen } from "../account/ReplaceLocalScreen";
import { HotkeySheet } from "../hotkey-sheet/HotkeySheet";
import { useIpDialog } from "../direct-feed/ipDialog";
import { KeyOwnerDialog } from "../direct-feed/KeyOwnerDialog";
import { Landing } from "../landing/Landing";
import { ConfirmHost } from "../overlay/Confirm";
import { TooltipHost } from "../overlay/Tooltip";
import { useWizardOpening, useWizardStore, wizardVisible } from "../../stores/setupWizardOpen";
import { SunsetNotice } from "../sunset/SunsetNotice";
import { lazyDialog } from "./lazyDialog";
import { Toast } from "../toast/Toast";

interface RouteShellProps {
  children: ReactNode;
  signedOutRedirect?: boolean;
  overlaysEnabled?: boolean;
  accountDialogs?: boolean;
}

const PublicSetupWizard = lazy(() => import("../../public-mode/PublicSetupWizard").then((module) => ({ default: module.PublicSetupWizard })));
const SetupWizard = lazy(() => import("../setup-wizard/SetupWizard").then((module) => ({ default: module.SetupWizard })));
const loadIpDialog = () => import("../direct-feed/IpDialog");
const IpDialog = lazy(() => loadIpDialog().then((module) => ({ default: module.IpDialog })));
const SystemSettingsDialog = lazyDialog("system-settings", () => import("../system-settings/SystemSettingsDialog").then((module) => module.SystemSettingsDialog));

export function preloadShellDialogs(): void {
  SystemSettingsDialog.preload();
  void loadIpDialog().catch(() => {});
}

export function RouteShell({ children, signedOutRedirect = false, overlaysEnabled = true, accountDialogs = false }: RouteShellProps) {
  const publicMode = usePublicMode();
  const account = useAccountStore((s) => s.status);
  const wizardOpen = useWizardStore((s) => s.open);
  useWizardOpening(account);
  const wizardShown = wizardVisible(account, wizardOpen);
  const ipDialogOpen = useIpDialog((state) => state.open);
  if (account?.state === "signed_out") {
    return signedOutRedirect ? <Navigate to="/" replace /> : <Landing />;
  }
  if (account?.state === "owner_mismatch") return <ReplaceLocalScreen status={account} />;
  return (
    <>
      {children}
      {wizardShown && <Suspense fallback={null}>{publicMode ? <PublicSetupWizard /> : <SetupWizard />}</Suspense>}
      {overlaysEnabled && (
        <>
          <HotkeySheet />
          <SystemSettingsDialog />
          {ipDialogOpen && (
            <Suspense fallback={null}>
              <IpDialog />
            </Suspense>
          )}
          {accountDialogs && !wizardShown && (
            <>
              <KeyOwnerDialog />
              <SunsetNotice />
            </>
          )}
          <Toast />
          <ConfirmHost />
          <TooltipHost />
        </>
      )}
    </>
  );
}
