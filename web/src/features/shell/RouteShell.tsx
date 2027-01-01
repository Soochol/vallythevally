import { lazy, type ReactNode, Suspense } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { useServerModeStore } from "../../api/serverMode";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useAccountStore } from "../../stores/account";
import { LazyHotkeySheet } from "../hotkey-sheet/lazyHotkeySheet";
import { KeyOwnerDialog } from "../direct-feed/KeyOwnerDialog";
import { MomentHelpHost } from "../moment-help/MomentHelpHost";
import { ConfirmHost } from "../overlay/Confirm";
import { TooltipHost } from "../overlay/Tooltip";
import { SymbolCardHost } from "../symbol-card/SymbolCardHost";
import { useLoginReturn } from "../../stores/loginReturn";
import { SunsetNotice } from "../sunset/SunsetNotice";
import { lazyDialog } from "./lazyDialog";
import { resolveSignedOutView } from "./signedOutRoute";
import { Toast } from "../toast/Toast";
import { ReleasePopupHost } from "../whats-new/ReleasePopupHost";

interface RouteShellProps {
  children: ReactNode;
  signedOutRedirect?: boolean;
  overlaysEnabled?: boolean;
  accountDialogs?: boolean;
}

const SignedOutHomeShell = lazy(() => import("./SignedOutHomeShell").then((module) => ({ default: module.SignedOutHomeShell })));
const VisitorWorkspace = lazy(() => import("../visitor/VisitorWorkspace").then((module) => ({ default: module.VisitorWorkspace })));
const SystemSettingsDialog = lazyDialog("system-settings", () => import("../system-settings/SystemSettingsDialog").then((module) => module.SystemSettingsDialog));

export function preloadShellDialogs(): void {
  SystemSettingsDialog.preload();
  LazyHotkeySheet.preload();
}

export function RouteShell({ children, signedOutRedirect = false, overlaysEnabled = true, accountDialogs = false }: RouteShellProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const account = useAccountStore((s) => s.status);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const visitorAccess = useServerModeStore((s) => s.visitorAccess);
  useLoginReturn(account, {
    desktop: () =>
      typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia(DESKTOP_QUERY).matches,
    onReturn: (path) => {
      if (typeof window === "undefined" || window.location.pathname + window.location.search !== path) {
        navigate(path, { replace: true });
      }
    },
  });
  if (account?.state === "signed_out") {
    const view = resolveSignedOutView({ pathname, signedOutRedirect, desktop, visitorAccess });
    switch (view.kind) {
      case "redirect":
        return <Navigate to={view.to} replace />;
      case "page":
        return (
          <>
            <Suspense fallback={null}>
              <SignedOutHomeShell page={view.page} />
            </Suspense>
            <Toast />
            <TooltipHost />
          </>
        );
      case "workspace":
        return (
          <Suspense fallback={null}>
            <VisitorWorkspace overlaysEnabled={overlaysEnabled}>{children}</VisitorWorkspace>
          </Suspense>
        );
      default: {
        const _exhaustive: never = view;
        return _exhaustive;
      }
    }
  }
  return (
    <>
      {children}
      {overlaysEnabled && (
        <>
          <LazyHotkeySheet />
          <MomentHelpHost />
          <ReleasePopupHost />
          <SystemSettingsDialog />
          {accountDialogs && (
            <>
              <KeyOwnerDialog />
              <SunsetNotice />
            </>
          )}
          <Toast />
          <ConfirmHost />
          <TooltipHost />
          <SymbolCardHost />
        </>
      )}
    </>
  );
}
