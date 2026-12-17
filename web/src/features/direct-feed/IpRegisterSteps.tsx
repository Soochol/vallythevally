import { useMemo } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { installedDirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { brokerOrder } from "../../lib/brokers";
import { isBrokerDirectHere } from "../../shell";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import {
  IP_CHECK_ACTION,
  IP_COPIED_TEXT,
  IP_COPY_ACTION,
  IP_FIGURE_LABEL,
  IP_PASTE_HINT,
  IP_PORTAL_TITLE,
  IP_RECONNECT_ACTION,
  IP_RECONNECT_AFTER_HINT,
  IP_RECONNECT_TITLE,
  ipNoticeText,
  ipRegisterLabel,
} from "../../vault-client/directFeedCopy";
import { PopRow } from "../overlay/PopoverFrame";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { useIpCheck } from "./useIpCheck";

function useBrokersNeedingIp(): readonly Broker[] {
  const keys = useKeyPresenceStore((state) => state.keys);
  return useMemo(() => {
    const direct = brokerOrder().filter((broker) => isBrokerDirectHere(broker));
    const held = direct.filter((broker) => keys.some((key) => key.broker === broker && !key.disabled));
    return held.length > 0 ? held : direct;
  }, [keys]);
}

export function IpRegisterSteps() {
  const { ip, error, checking, onCheck } = useIpCheck();
  const { copiedText, copy } = useClipboardCopy();
  const brokers = useBrokersNeedingIp();
  return (
    <div data-testid="ip-register-steps">
      <PopRow label={`1. ${IP_FIGURE_LABEL}`} description={ip ?? error ?? ipNoticeText}>
        {ip === null ? (
          <button type="button" className="btn btn-sm" disabled={checking} onClick={onCheck}>
            {IP_CHECK_ACTION}
          </button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => void copy(ip)}>
            {copiedText === ip ? IP_COPIED_TEXT : IP_COPY_ACTION}
          </button>
        )}
      </PopRow>
      <PopRow label={`2. ${IP_PORTAL_TITLE}`} description={IP_PASTE_HINT}>
        {brokers.map((broker) => {
          const label = ipRegisterLabel(BROKER_GUIDE[broker].shortName, brokers.length);
          return ip === null ? (
            <button key={broker} type="button" className="btn btn-sm" disabled>
              {label}
            </button>
          ) : (
            <a key={broker} className="btn btn-sm" href={BROKER_GUIDE[broker].portalUrl} target="_blank" rel="noopener noreferrer" onClick={() => void copy(ip)}>
              {label}
            </a>
          );
        })}
      </PopRow>
      <PopRow label={`3. ${IP_RECONNECT_TITLE}`} description={IP_RECONNECT_AFTER_HINT}>
        <button type="button" className="btn btn-sm" onClick={() => installedDirectControls()?.reconnect()}>
          {IP_RECONNECT_ACTION}
        </button>
      </PopRow>
    </div>
  );
}
