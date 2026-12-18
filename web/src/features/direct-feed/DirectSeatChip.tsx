import { useMemo, useRef, useState } from "react";
import { readDirectEnabled } from "../../feed/direct/config";
import { countsAsSeatKey, useDirectUsable, useKeyPresenceStore } from "../../stores/keyPresence";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { REALTIME_STOPPED_LABEL, useRealtimeStopped } from "../status/shellAlerts";
import { STATUS_BUTTON } from "../status/statusButton";
import { SymbolNames } from "../status/SymbolNames";
import { openSystemSettings } from "../system-settings/open";
import { SEAT_GROW_TEXT, SEAT_OVERFLOW_LABEL, SEAT_POPOVER_LABEL, seatChipText, seatOverflowText, seatUsageText } from "../../vault-client/directFeedCopy";
import { useIpRegistrationNeeded } from "./DirectIpCard";

export function DirectSeatChip() {
  const enabled = readDirectEnabled();
  const usable = useDirectUsable();
  const ipNeeded = useIpRegistrationNeeded();
  const keyCount = useKeyPresenceStore((state) => state.keys.filter(countsAsSeatKey).length);
  const used = useKeyPresenceStore((state) => state.seats.size);
  const overflowSymbols = useKeyPresenceStore((state) => state.overflow);
  const overflowCodes = useMemo(() => [...overflowSymbols].sort(), [overflowSymbols]);
  const overflow = overflowCodes.length;
  const stopped = useRealtimeStopped();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  if (!enabled) return null;
  if (ipNeeded) {
    return (
      <button type="button" data-testid="direct-ip-chip" className={`${STATUS_BUTTON} min-w-0 text-warning`} onClick={() => openSystemSettings({ kind: "ip" })}>
        <span aria-hidden="true" className="conn-dot" data-tone="amber" />
        <span className="min-w-0 truncate">{REALTIME_STOPPED_LABEL}</span>
      </button>
    );
  }
  if (!usable || keyCount === 0) return null;
  return (
    <>
      <button ref={anchor} type="button" data-testid="direct-seat-chip" className={`${STATUS_BUTTON} min-w-0`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
        {stopped && <span aria-hidden="true" className="conn-dot" data-tone="amber" />}
        <span className="min-w-0 truncate">{stopped ? REALTIME_STOPPED_LABEL : seatChipText(keyCount)}</span>
        {!stopped && overflow > 0 && <span aria-label="넘침" data-testid="direct-seat-warning" className="conn-dot" data-tone="amber" />}
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label={SEAT_POPOVER_LABEL} placement="top" onClose={() => setOpen(false)} className="max-w-[360px] text-s" data-testid="direct-seat-popover">
          <PopoverFrame head={{ title: SEAT_POPOVER_LABEL }}>
            <div className="flex flex-col gap-2">
              <p className="font-medium" data-testid="direct-seat-usage">
                {seatUsageText(used, keyCount, overflow)}
              </p>
              {overflow > 0 && <p data-testid="direct-seat-overflow">{seatOverflowText(keyCount)}</p>}
              <SymbolNames label={SEAT_OVERFLOW_LABEL} codes={overflowCodes} />
              <p className="text-text-2">{SEAT_GROW_TEXT}</p>
            </div>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
