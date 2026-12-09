import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { usePublicMode } from "../../public-mode/serverMode";
import { PublicSetupWizard } from "../../public-mode/PublicSetupWizard";
import { useAccountStore } from "../../stores/account";
import { ReplaceLocalScreen } from "../account/ReplaceLocalScreen";
import { HotkeySheet } from "../hotkey-sheet/HotkeySheet";
import { IpDialog } from "../direct-feed/IpDialog";
import { KeyOwnerDialog } from "../direct-feed/KeyOwnerDialog";
import { Landing } from "../landing/Landing";
import { ConfirmHost } from "../overlay/Confirm";
import { TooltipHost } from "../overlay/Tooltip";
import { SetupWizard } from "../setup-wizard/SetupWizard";
import { useWizardOpening, useWizardStore, wizardVisible } from "../setup-wizard/wizardOpen";
import { SunsetNotice } from "../sunset/SunsetNotice";
import { SystemSettingsDialog } from "../system-settings/SystemSettingsDialog";
import { Toast } from "../toast/Toast";

interface RouteShellProps {
  children: ReactNode;
  signedOutRedirect?: boolean;
  overlaysEnabled?: boolean;
  accountDialogs?: boolean;
}

export function RouteShell({ children, signedOutRedirect = false, overlaysEnabled = true, accountDialogs = false }: RouteShellProps) {
  const publicMode = usePublicMode();
  const account = useAccountStore((s) => s.status);
  const wizardOpen = useWizardStore((s) => s.open);
  useWizardOpening(account);
  const wizardShown = wizardVisible(account, wizardOpen);
  if (account?.state === "signed_out") {
    return signedOutRedirect ? <Navigate to="/" replace /> : <Landing />;
  }
  if (account?.state === "owner_mismatch") return <ReplaceLocalScreen status={account} />;
  return (
    <>
      {children}
      {wizardShown && (publicMode ? <PublicSetupWizard /> : <SetupWizard />)}
      {overlaysEnabled && (
        <>
          <HotkeySheet />
          <SystemSettingsDialog />
          <IpDialog />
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
