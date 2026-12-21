import { type KeyboardEvent, useRef, useState } from "react";
import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import type { Broker } from "../../api/generated/contract/Broker";
import type { BrokerProfile } from "../../api/generated/contract/profile/BrokerProfile";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { brokerOrder } from "../../lib/brokers";
import { menuOfDetail } from "../../lib/settingsPlace";
import { useSelectionStore } from "../../stores/selection";
import type { VaultLocation } from "../../vault-client/config";
import {
  ACCOUNT_CONNECTED_TOAST,
  ADD_IP_PATH_LABEL,
  ADD_PICK_BROKER_HINT,
  APP_ORDER_TEXT,
  IP_CHECK_ACTION,
  IP_CHECK_NOTICE,
  IP_COPIED_TEXT,
  IP_COPY_ACTION,
  IP_EGRESS_NOTE,
  IP_PC_LABEL,
  IP_RECHECK_ACTION,
  IP_UNCHECKED_TEXT,
  WEB_ORDER_TEXT,
  addPasteStepHeading,
  addPortalStepHeading,
  portalLabel,
} from "../../vault-client/directFeedCopy";
import { FloatingPortalLink } from "../key-wizard/PortalGuide";
import { PORTAL_WALK } from "../key-wizard/portalWalks";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { rovingTarget } from "../ui/roving";
import { openSystemSettings } from "../system-settings/open";
import "../../vault-client/broker-figures.css";
import { PortalLink } from "./PortalLinks";
import { useIpCheck } from "./useIpCheck";
import { VaultDetailFrame } from "./VaultDetailFrame";

const PLACEMENT_SUB: Readonly<Record<BrokerProfile["placement"]["web"], string>> = {
  direct: WEB_ORDER_TEXT,
  app_only: APP_ORDER_TEXT,
};

function connected() {
  openSystemSettings(menuOfDetail["account-add"]);
  useSelectionStore.getState().showToast(ACCOUNT_CONNECTED_TOAST);
}

function BrokerPicker({ selected, onSelect }: { selected: Broker | null; onSelect(broker: Broker): void }) {
  const brokers = brokerOrder();
  const disabledFlags = brokers.map(() => false);
  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.nativeEvent.isComposing) return;
    const next = rovingTarget(disabledFlags, index, event.key);
    if (next === null) return;
    event.preventDefault();
    const chosen = brokers[next]!;
    onSelect(chosen);
    radioRefs.current[next]?.focus();
  };
  return (
    <div className="bk-pick" role="radiogroup" aria-label="증권사">
      {brokers.map((broker, index) => {
        const guide = BROKER_GUIDE[broker];
        const checked = selected === broker;
        return (
          <button
            key={broker}
            ref={(node) => {
              radioRefs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={selected === null ? (index === 0 ? 0 : -1) : checked ? 0 : -1}
            className="bk-pick-btn"
            onClick={() => onSelect(broker)}
            onKeyDown={(event) => onKeyDown(index, event)}
          >
            <b>{guide.name}</b>
            <small>{PLACEMENT_SUB[BROKER_PROFILE[broker].placement.web]}</small>
          </button>
        );
      })}
    </div>
  );
}

function BrokerPortalStep({ broker, onFinished }: { broker: Broker; onFinished(): void }) {
  const directIp = useIpCheck();
  const { copiedText, copy } = useClipboardCopy();
  const guide = BROKER_GUIDE[broker];
  const profile = BROKER_PROFILE[broker];
  const walk = PORTAL_WALK[broker];
  const needsIp = profile.egress !== "not_required";
  const egressNote = IP_EGRESS_NOTE[profile.egress];
  const { ip } = directIp;
  return (
    <div role="group" aria-label={guide.shortName} className="bk-add-step">
      <h3>{addPortalStepHeading(guide.shortName, profile.egress === "must_register")}</h3>
      <div className="bk-ip-grid">
        {needsIp && (
          <>
            <div className="bk-ip-cell">
              <small>{IP_PC_LABEL}</small>
              <span className="bk-ip-inline">
                <span className="bk-ip-val bk-mono" data-off={ip === null ? "" : undefined} data-testid="add-ip-value">
                  {ip ?? IP_UNCHECKED_TEXT}
                </span>
                {ip === null && <small>{IP_CHECK_NOTICE}</small>}
              </span>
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
              <button type="button" className={ip === null ? "btn" : "btn-ghost"} disabled={directIp.checking} onClick={directIp.onCheck}>
                {ip === null ? IP_CHECK_ACTION : IP_RECHECK_ACTION}
              </button>
            </div>
          </>
        )}
        <div className="bk-ip-cell">
          {needsIp && (
            <>
              <small>{ADD_IP_PATH_LABEL}</small>
              <span className="bk-ip-path">{guide.ipRegistrationPath}</span>
            </>
          )}
          {egressNote !== null && <small>{egressNote}</small>}
          <small>{guide.keyIssueShort}</small>
        </div>
        <div className="bk-ip-acts">
          {walk !== null ? (
            <FloatingPortalLink
              key={broker}
              walk={walk}
              portalUrl={guide.portalUrl}
              ip={ip}
              fallbackLabel={portalLabel(guide.shortName)}
              onFinished={onFinished}
            />
          ) : (
            <PortalLink broker={broker} className="btn" />
          )}
        </div>
      </div>
    </div>
  );
}

export function AccountAddDetail({ vault }: { vault: VaultLocation }) {
  const [selected, setSelected] = useState<Broker | null>(null);
  const keyFrame = useRef<HTMLDivElement>(null);
  return (
    <div className="bk-stack">
      <BrokerPicker selected={selected} onSelect={setSelected} />
      {selected === null ? (
        <p className="bk-note">{ADD_PICK_BROKER_HINT}</p>
      ) : (
        <>
          <BrokerPortalStep broker={selected} onFinished={() => keyFrame.current?.scrollIntoView({ block: "start" })} />
          <div ref={keyFrame}>
            <VaultDetailFrame
              vault={vault}
              view={{ kind: "add", broker: selected }}
              frameTitle={addPasteStepHeading(BROKER_GUIDE[selected].shortName)}
              onKeySaved={connected}
            />
          </div>
        </>
      )}
    </div>
  );
}
