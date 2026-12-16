import { useEffect, useMemo, useRef } from "react";
import { installedDirectControls } from "../../feed/direct/controls";
import { menuOfDetail } from "../../lib/settingsPlace";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import {
  IP_CHECK_ACTION,
  IP_COPIED_TEXT,
  IP_COPY_ACTION,
  IP_FIGURE_LABEL,
  IP_PORTAL_HINT,
  IP_PORTAL_TITLE,
  IP_RECHECK_ACTION,
  IP_RECONNECT_ACTION,
  IP_RECONNECT_HINT,
  IP_RECONNECT_TITLE,
  IP_UNCHECKED_TEXT,
  ipNoticeText,
} from "../../vault-client/directFeedCopy";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { openSystemSettings } from "../system-settings/open";
import "../../vault-client/broker-figures.css";
import { DirectIpCard, useIpRegistrationNeeded } from "./DirectIpCard";
import { PortalLinks } from "./PortalLinks";
import { useIpCheck } from "./useIpCheck";

export function IpDetail() {
  const needed = useIpRegistrationNeeded();
  const wasNeeded = useRef(needed);
  const directIp = useIpCheck();
  const { copiedText, copy } = useClipboardCopy();
  const keys = useKeyPresenceStore((state) => state.keys);
  const brokers = useMemo(() => keys.map((key) => key.broker), [keys]);
  useEffect(() => {
    if (wasNeeded.current && !needed) openSystemSettings(menuOfDetail.ip);
    wasNeeded.current = needed;
  }, [needed]);
  const { ip } = directIp;
  return (
    <div className="bk-stack">
      <div className="bk-fig bk-ipfig">
        <div>
          <small>{IP_FIGURE_LABEL}</small>
          <span className="bk-num bk-mono" data-off={ip === null ? "" : undefined} data-testid="ip-value">
            {ip ?? IP_UNCHECKED_TEXT}
          </span>
        </div>
        <div className="bk-ipfig-actions">
          {ip !== null && (
            <button type="button" className="btn" onClick={() => void copy(ip)}>
              {copiedText === ip ? IP_COPIED_TEXT : IP_COPY_ACTION}
            </button>
          )}
          <button type="button" className={ip === null ? "btn-primary" : "btn-ghost"} disabled={directIp.checking} onClick={directIp.onCheck}>
            {ip === null ? IP_CHECK_ACTION : IP_RECHECK_ACTION}
          </button>
        </div>
      </div>
      <p className="bk-note">{ipNoticeText}</p>
      {directIp.error !== null && (
        <p role="alert" className="text-s text-danger">
          {directIp.error}
        </p>
      )}
      <DirectIpCard />
      <div className="bk-rows">
        <div className="bk-row">
          <span className="bk-row-text">
            <b>{IP_PORTAL_TITLE}</b>
            <small>{IP_PORTAL_HINT}</small>
          </span>
          <span className="bk-row-value">
            <PortalLinks brokers={brokers} />
          </span>
        </div>
        {needed && (
          <div className="bk-row">
            <span className="bk-row-text">
              <b>{IP_RECONNECT_TITLE}</b>
              <small>{IP_RECONNECT_HINT}</small>
            </span>
            <span className="bk-row-value">
              <button type="button" className="btn btn-sm" onClick={() => installedDirectControls()?.reconnect()}>
                {IP_RECONNECT_ACTION}
              </button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
