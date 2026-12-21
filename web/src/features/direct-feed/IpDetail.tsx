import { useEffect, useMemo, useRef } from "react";
import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import type { EgressRule } from "../../api/generated/contract/profile/EgressRule";
import { installedDirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { brokerOrder } from "../../lib/brokers";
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
  IP_UNCONFIRMED_NOTE,
  ipNoticeText,
} from "../../vault-client/directFeedCopy";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { openSystemSettings } from "../system-settings/open";
import "../../vault-client/broker-figures.css";
import { DirectIpCard, useIpRegistrationNeeded } from "./DirectIpCard";
import { PortalLink } from "./PortalLinks";
import { useIpCheck } from "./useIpCheck";

const IP_EGRESS_NOTE: Readonly<Record<EgressRule, string | null>> = {
  must_register: null,
  unconfirmed: IP_UNCONFIRMED_NOTE,
  not_required: null,
};

export function IpDetail() {
  const needed = useIpRegistrationNeeded();
  const wasNeeded = useRef(needed);
  const directIp = useIpCheck();
  const { copiedText, copy } = useClipboardCopy();
  const keys = useKeyPresenceStore((state) => state.keys);
  const appOnlyAccounts = useKeyPresenceStore((state) => state.appOnlyAccounts);
  const brokers = useMemo(() => {
    const held = new Set([...keys, ...appOnlyAccounts].map((item) => item.broker));
    return held.size === 0 ? brokerOrder() : brokerOrder().filter((broker) => held.has(broker));
  }, [keys, appOnlyAccounts]);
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
      <section aria-labelledby="bk-ip-portals-title" className="bk-keys">
        <h3 id="bk-ip-portals-title">{IP_PORTAL_TITLE}</h3>
        <p className="bk-note">{IP_PORTAL_HINT}</p>
        <div className="bk-rows">
          {brokers.map((broker) => {
            const guide = BROKER_GUIDE[broker];
            const egressNote = IP_EGRESS_NOTE[BROKER_PROFILE[broker].egress];
            return (
              <div key={broker} className="bk-row">
                <span className="bk-row-text">
                  <b>{guide.name}</b>
                  <small>{guide.ipRegistrationPath}</small>
                  {egressNote !== null && <small>{egressNote}</small>}
                </span>
                <span className="bk-row-value">
                  <PortalLink broker={broker} />
                </span>
              </div>
            );
          })}
        </div>
      </section>
      {needed && (
        <div className="bk-rows">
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
        </div>
      )}
    </div>
  );
}
