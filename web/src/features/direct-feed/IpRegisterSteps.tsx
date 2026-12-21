import { installedDirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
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

export function IpRegisterSteps() {
  const { ip, error, checking, onCheck } = useIpCheck();
  const { copiedText, copy } = useClipboardCopy();
  const guide = BROKER_GUIDE.kiwoom;
  const label = ipRegisterLabel(guide.shortName);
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
        {ip === null ? (
          <button type="button" className="btn btn-sm" disabled>
            {label}
          </button>
        ) : (
          <a className="btn btn-sm" href={guide.portalUrl} target="_blank" rel="noopener noreferrer" onClick={() => void copy(ip)}>
            {label}
          </a>
        )}
      </PopRow>
      <PopRow label={`3. ${IP_RECONNECT_TITLE}`} description={IP_RECONNECT_AFTER_HINT}>
        <button type="button" className="btn btn-sm" onClick={() => installedDirectControls()?.reconnect()}>
          {IP_RECONNECT_ACTION}
        </button>
      </PopRow>
    </div>
  );
}
