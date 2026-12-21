import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import type { Broker } from "../../api/generated/contract/Broker";
import type { EgressRule } from "../../api/generated/contract/profile/EgressRule";
import { installedDirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import {
  IP_CHECK_ACTION,
  IP_COPIED_TEXT,
  IP_COPY_ACTION,
  IP_PC_LABEL,
  IP_RECHECK_ACTION,
  IP_RECONNECT_ACTION,
  IP_UNCHECKED_TEXT,
  IP_UNCONFIRMED_NOTE,
  ipNoticeText,
  ipPortalPathLabel,
  ipRefusedText,
} from "../../vault-client/directFeedCopy";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { PortalLink } from "./PortalLinks";
import { useIpCheck } from "./useIpCheck";

const IP_EGRESS_NOTE: Readonly<Record<EgressRule, string | null>> = {
  must_register: null,
  unconfirmed: IP_UNCONFIRMED_NOTE,
  not_required: null,
};

export function BrokerIpPanel({ broker, refused }: { broker: Broker; refused: boolean }) {
  const directIp = useIpCheck();
  const { copiedText, copy } = useClipboardCopy();
  const guide = BROKER_GUIDE[broker];
  const egressNote = IP_EGRESS_NOTE[BROKER_PROFILE[broker].egress];
  const { ip } = directIp;
  return (
    <div className="bk-ip" data-refused={refused ? "" : undefined} data-testid={`broker-ip-panel-${broker}`}>
      {refused && (
        <p role="alert" className="bk-ip-refused" data-testid="direct-ip-card">
          {ipRefusedText(guide.shortName)}
        </p>
      )}
      <div className="bk-ip-grid">
        <div className="bk-ip-cell">
          <small>{IP_PC_LABEL}</small>
          <span className="bk-ip-val bk-mono" data-off={ip === null ? "" : undefined} data-testid="ip-value">
            {ip ?? IP_UNCHECKED_TEXT}
          </span>
          {ip === null && <small>{ipNoticeText}</small>}
          {directIp.error !== null && (
            <p role="alert" className="bk-ip-err">
              {directIp.error}
            </p>
          )}
        </div>
        <div className="bk-ip-acts">
          {ip !== null && (
            <button type="button" className="btn" onClick={() => void copy(ip)}>
              {copiedText === ip ? IP_COPIED_TEXT : IP_COPY_ACTION}
            </button>
          )}
          <button type="button" className={ip === null ? "btn-primary" : "btn-ghost"} disabled={directIp.checking} onClick={directIp.onCheck}>
            {ip === null ? IP_CHECK_ACTION : IP_RECHECK_ACTION}
          </button>
        </div>
        <div className="bk-ip-cell">
          <small>{ipPortalPathLabel(guide.shortName)}</small>
          <span className="bk-ip-path">{guide.ipRegistrationPath}</span>
          {egressNote !== null && <small>{egressNote}</small>}
        </div>
        <div className="bk-ip-acts">
          <PortalLink broker={broker} className="btn" />
          {refused && (
            <button type="button" className="btn-primary" onClick={() => installedDirectControls()?.reconnect()}>
              {IP_RECONNECT_ACTION}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
