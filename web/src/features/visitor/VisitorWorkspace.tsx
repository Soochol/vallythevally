import { type ReactNode, useEffect } from "react";
import { useServerModeStore } from "../../api/serverMode";
import { bootVisitor } from "../../persist/visitorBoot";
import { isVisitor, usePersistStore } from "../../stores/persist";
import { startVisitorRealtime } from "../../stores/realtime";
import { HotkeySheet } from "../hotkey-sheet/HotkeySheet";
import { ConfirmHost } from "../overlay/Confirm";
import { TooltipHost } from "../overlay/Tooltip";
import { Toast } from "../toast/Toast";

export function VisitorWorkspace({ children, overlaysEnabled }: { readonly children: ReactNode; readonly overlaysEnabled: boolean }) {
  const phase = usePersistStore((s) => s.phase.kind);
  const access = useServerModeStore((s) => s.visitorAccess);
  useEffect(() => {
    if (access === "closed" || isVisitor()) return;
    startVisitorRealtime(access);
    bootVisitor();
  }, [access]);
  if (phase !== "restoring" && phase !== "visitor") return null;
  return (
    <>
      {children}
      {overlaysEnabled && (
        <>
          <HotkeySheet />
          <Toast />
          <ConfirmHost />
          <TooltipHost />
        </>
      )}
    </>
  );
}
