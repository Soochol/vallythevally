import { useEffect, useId, useRef } from "react";
import { useSelectionStore } from "../../stores/selection";
import { DialogFrame } from "../../ui/DialogParts";
import { CLOSE_ACTION, IP_MENU_ACTION } from "../../vault-client/directFeedCopy";
import { DirectIpCard, IpCheckSection, useIpRegistrationNeeded } from "./DirectIpCard";
import { useIpDialog } from "./ipDialog";

function OpenIpDialog({ onClose }: { onClose(): void }) {
  const titleId = useId();
  const needed = useIpRegistrationNeeded();
  const wasNeeded = useRef(needed);
  useEffect(() => {
    if (wasNeeded.current && !needed) onClose();
    wasNeeded.current = needed;
  }, [needed, onClose]);
  return (
    <DialogFrame labelledBy={titleId} size="compact" solid width="w-[min(440px,calc(100vw-32px))]" onClose={onClose}>
      <div className="ui-dialog-head">
        <h2 id={titleId}>{IP_MENU_ACTION}</h2>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-[var(--ui-dlg-pad)]">{needed ? <DirectIpCard /> : <IpCheckSection />}</div>
      <div className="ui-dialog-foot justify-end">
        <button type="button" className="btn" onClick={onClose}>
          {CLOSE_ACTION}
        </button>
      </div>
    </DialogFrame>
  );
}

export function IpDialog() {
  const open = useIpDialog((state) => state.open);
  const hide = useIpDialog((state) => state.hide);
  const settingsOpen = useSelectionStore((s) => s.dialog?.kind === "system-settings");
  const settingsMounted = useSelectionStore((s) => s.systemSettingsMounted);
  if (!open || (settingsOpen && !settingsMounted)) return null;
  return <OpenIpDialog onClose={hide} />;
}
