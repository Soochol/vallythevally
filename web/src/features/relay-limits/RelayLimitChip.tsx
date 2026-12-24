import { useMemo, useRef, useState } from "react";
import { useServerModeStore } from "../../api/serverMode";
import { useIsVisitor } from "../../stores/persist";
import { useRelayLimitsStore } from "../../stores/relayLimits";
import { Popover } from "../../ui/Popover";
import { brokerMenuAvailable } from "../../vault-client/config";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { STATUS_BUTTON } from "../status/statusButton";
import { SymbolNames } from "../status/SymbolNames";
import { openSystemSettings } from "../system-settings/open";
import { RELAY_CHIP_TEXT, RELAY_EXPLANATION_LINES, RELAY_LIMITED_LABEL, RELAY_REGISTER_ACTION, RELAY_REGISTER_PROMPT } from "./copy";
import { useKeylessRelay } from "./useKeylessRelay";

export function RelayLimitChip() {
  const keyless = useKeylessRelay();
  const visitor = useIsVisitor();
  const chartsOnly = useServerModeStore((state) => state.visitorAccess === "charts");
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const reasons = useRelayLimitsStore((state) => state.reasons);
  const limited = useMemo(() => Object.keys(reasons).sort(), [reasons]);
  if (!keyless || (visitor && chartsOnly)) return null;
  return (
    <>
      <button ref={anchor} type="button" data-testid="relay-limit-chip" className={`${STATUS_BUTTON} min-w-0`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
        <span className="min-w-0 truncate">{RELAY_CHIP_TEXT}</span>
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label="실시간 안내" placement="top" onClose={() => setOpen(false)} className="max-w-[360px] text-s" data-testid="relay-limit-explanation">
          <PopoverFrame head={{ title: "실시간 안내" }}>
            <div className="flex flex-col gap-2">
              <ul className="flex flex-col gap-1">
                {RELAY_EXPLANATION_LINES.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <SymbolNames label={RELAY_LIMITED_LABEL} codes={limited} />
              {brokerMenuAvailable() && (
                <>
                  <p className="font-medium">{RELAY_REGISTER_PROMPT}</p>
                  <button
                    type="button"
                    className="btn-primary btn-sm self-start"
                    onClick={() => {
                      setOpen(false);
                      openSystemSettings("kiwoom");
                    }}
                  >
                    {RELAY_REGISTER_ACTION}
                  </button>
                </>
              )}
            </div>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
