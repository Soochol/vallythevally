import { type ReactNode, useEffect } from "react";
import { bootVisitor } from "../../persist/visitorBoot";
import { usePersistStore } from "../../stores/persist";
import { HotkeySheet } from "../hotkey-sheet/HotkeySheet";
import { ConfirmHost } from "../overlay/Confirm";
import { TooltipHost } from "../overlay/Tooltip";
import { Toast } from "../toast/Toast";

export function VisitorWorkspace({ children, overlaysEnabled }: { readonly children: ReactNode; readonly overlaysEnabled: boolean }) {
  const phase = usePersistStore((s) => s.phase.kind);
  useEffect(() => bootVisitor(), []);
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
