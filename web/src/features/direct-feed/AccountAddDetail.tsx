import { menuOfDetail } from "../../lib/settingsPlace";
import { useSelectionStore } from "../../stores/selection";
import type { VaultLocation } from "../../vault-client/config";
import { ACCOUNT_CONNECTED_TOAST, ADD_STEP_IP, ADD_STEP_ISSUE, ADD_STEP_PASTE, IP_CHECK_ACTION, IP_CHECK_NOTICE, IP_COPIED_TEXT, IP_COPY_ACTION } from "../../vault-client/directFeedCopy";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { openSystemSettings } from "../system-settings/open";
import "../../vault-client/broker-figures.css";
import { PortalLinks } from "./PortalLinks";
import { useIpCheck } from "./useIpCheck";
import { VaultDetailFrame } from "./VaultDetailFrame";

function connected() {
  openSystemSettings(menuOfDetail["account-add"]);
  useSelectionStore.getState().showToast(ACCOUNT_CONNECTED_TOAST);
}

function IpStep() {
  const directIp = useIpCheck();
  const { copiedText, copy } = useClipboardCopy();
  if (directIp.ip !== null) {
    return (
      <>
        <span className="bk-mono" data-testid="add-ip-value">
          {directIp.ip}
        </span>
        <button type="button" className="btn btn-sm" onClick={() => void copy(directIp.ip!)}>
          {copiedText === directIp.ip ? IP_COPIED_TEXT : IP_COPY_ACTION}
        </button>
      </>
    );
  }
  return (
    <>
      <button type="button" className="btn btn-sm" disabled={directIp.checking} onClick={directIp.onCheck}>
        {IP_CHECK_ACTION}
      </button>
      <small className="bk-step-note">{IP_CHECK_NOTICE}</small>
      {directIp.error !== null && (
        <small role="alert" className="text-danger">
          {directIp.error}
        </small>
      )}
    </>
  );
}

export function AccountAddDetail({ vault }: { vault: VaultLocation }) {
  return (
    <div className="bk-stack">
      <ol className="bk-fig bk-steps" aria-label="연결 순서">
        <li className="bk-step">
          <em aria-hidden="true">1</em>
          <b>{ADD_STEP_ISSUE}</b>
          <span className="bk-step-body">
            <PortalLinks />
          </span>
        </li>
        <li className="bk-step">
          <em aria-hidden="true">2</em>
          <b>{ADD_STEP_IP}</b>
          <span className="bk-step-body">
            <IpStep />
          </span>
        </li>
        <li className="bk-step">
          <em aria-hidden="true">3</em>
          <b>{ADD_STEP_PASTE}</b>
        </li>
      </ol>
      <VaultDetailFrame vault={vault} view={{ kind: "add" }} onKeySaved={connected} />
    </div>
  );
}
