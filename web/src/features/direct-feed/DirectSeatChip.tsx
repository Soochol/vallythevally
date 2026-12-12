import { useRef, useState } from "react";
import { readDirectEnabled } from "../../feed/direct/config";
import { useDirectUsable, useKeyPresenceStore } from "../../stores/keyPresence";
import { Popover } from "../../ui/Popover";
import { STATUS_BUTTON } from "../status/statusButton";
import { openSystemSettings } from "../system-settings/open";
import { IP_CARD_TITLE, SEAT_GROW_TEXT, SEAT_POPOVER_LABEL, seatChipText, seatOverflowText, seatUsageText } from "../../vault-client/directFeedCopy";
import { useIpRegistrationNeeded } from "./DirectIpCard";
import { useIpDialog } from "./ipDialog";
import { countsAsSeatKey } from "../../vault-client/keyStates";

export function DirectSeatChip() {
  const enabled = readDirectEnabled();
  const usable = useDirectUsable();
  const ipNeeded = useIpRegistrationNeeded();
  const keyCount = useKeyPresenceStore((state) => state.keys.filter(countsAsSeatKey).length);
  const used = useKeyPresenceStore((state) => state.seats.size);
  const overflow = useKeyPresenceStore((state) => state.overflow.size);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  if (!enabled) return null;
  if (ipNeeded) {
    return (
      <button type="button" data-testid="direct-ip-chip" className={`${STATUS_BUTTON} min-w-0 text-warning`} onClick={() => { useIpDialog.getState().show(); openSystemSettings("kiwoom"); }}>
        <span className="min-w-0 truncate">{IP_CARD_TITLE}</span>
      </button>
    );
  }
  if (!usable || keyCount === 0) return null;
  return (
    <>
      <button ref={anchor} type="button" data-testid="direct-seat-chip" className={`${STATUS_BUTTON} min-w-0`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
        <span className="min-w-0 truncate">{seatChipText(keyCount)}</span>
        {overflow > 0 && <span aria-label="넘침" data-testid="direct-seat-warning" className="conn-dot" data-tone="amber" />}
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label={SEAT_POPOVER_LABEL} placement="top" onClose={() => setOpen(false)} className="flex max-w-[360px] flex-col gap-2 p-3 text-s" data-testid="direct-seat-popover">
          <p className="font-semibold" data-testid="direct-seat-usage">
            {seatUsageText(used, keyCount, overflow)}
          </p>
          {overflow > 0 && <p data-testid="direct-seat-overflow">{seatOverflowText(keyCount)}</p>}
          <p className="text-text-2">{SEAT_GROW_TEXT}</p>
        </Popover>
      )}
    </>
  );
}
