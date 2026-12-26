import { useMemo, useRef, useState } from "react";
import { useRelayLimitsStore } from "../../stores/relayLimits";
import { useVisitorRealtimeClosed } from "../../stores/visitorGate";
import { Popover } from "../../ui/Popover";
import { brokerMenuAvailable } from "../../vault-client/config";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { STATUS_BUTTON } from "../status/statusButton";
import { SymbolNames } from "../status/SymbolNames";
import { openSystemSettings } from "../system-settings/open";
import { relayChipText, relayExplanationLines, RELAY_LIMITED_LABEL, RELAY_REGISTER_ACTION, RELAY_REGISTER_PROMPT } from "./copy";
import { useKeylessRelay } from "./useKeylessRelay";
import { useRelaySymbolLimit } from "./useRelaySymbolLimit";

export function RelayLimitChip() {
  const keyless = useKeylessRelay();
  const realtimeClosed = useVisitorRealtimeClosed();
  const limit = useRelaySymbolLimit();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const reasons = useRelayLimitsStore((state) => state.reasons);
  const limited = useMemo(() => Object.keys(reasons).sort(), [reasons]);
  if (!keyless || realtimeClosed || limit === null) return null;
  return (
    <>
      <button ref={anchor} type="button" data-testid="relay-limit-chip" className={`${STATUS_BUTTON} min-w-0`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
        <span className="min-w-0 truncate">{relayChipText(limit)}</span>
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label="실시간 안내" placement="top" onClose={() => setOpen(false)} className="max-w-[360px] text-s" data-testid="relay-limit-explanation">
          <PopoverFrame head={{ title: "실시간 안내" }}>
            <div className="flex flex-col gap-2">
              <ul className="flex flex-col gap-1">
                {relayExplanationLines(limit).map((line) => (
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
