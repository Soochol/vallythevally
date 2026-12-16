import { installedDirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { detailOpenerKey } from "../../lib/settingsPlace";
import { isDesktopApp } from "../../shell";
import {
  APP_ORDER_TEXT,
  KEY_MANAGE_ACTION,
  KEY_USE_SWITCH_LABEL,
  LANE_APP_LABEL,
  LANE_BROWSER_LABEL,
  LANE_RELAY_LABEL,
  laneDirectLabel,
} from "../../vault-client/directFeedCopy";
import { openSystemSettings } from "../system-settings/open";
import { Switch } from "../ui/Switch";
import { fullAccount, maskedAccount } from "./accountNumber";
import { isRevealed, useAccountReveal } from "./accountReveal";
import type { BrokerRow, RowFix } from "./brokerRows";

export const openAccountDetail = (keyId: string) => openSystemSettings({ kind: "account", keyId });
export const openIpDetail = () => openSystemSettings({ kind: "ip" });

function fixOf(row: BrokerRow, fix: RowFix): () => void {
  const { keyId } = row;
  switch (fix) {
    case "resume":
      return () => keyId !== null && installedDirectControls()?.resume(keyId);
    case "takeover":
      return () => keyId !== null && installedDirectControls()?.takeover(keyId);
    case "retry":
      return () => keyId !== null && installedDirectControls()?.retry(keyId);
    case "ip":
      return openIpDetail;
    case "key":
      return () => openAccountDetail(row.rowId);
  }
}

function LaneReason({ row }: { row: BrokerRow }) {
  const { problem } = row;
  if (problem === null) {
    const note = row.directNote;
    return note === null ? null : <small data-testid="direct-key-state">{note}</small>;
  }
  if (problem.fix === null) return <small data-testid="direct-key-state">{problem.text}</small>;
  return (
    <button type="button" className="bk-lane-fix" data-testid="direct-key-state" data-off={row.disabled ? "" : undefined} aria-label={`${row.alias} ${problem.text}`} onClick={fixOf(row, problem.fix)}>
      {problem.text}
    </button>
  );
}

function LaneTarget({ row }: { row: BrokerRow }) {
  if (row.link === "app_only") return <span className="bk-lane-to"><small>{APP_ORDER_TEXT}</small></span>;
  return (
    <span className="bk-lane-to">
      <b>{row.link === "direct" ? laneDirectLabel(BROKER_GUIDE[row.broker].shortName) : LANE_RELAY_LABEL}</b>
      <LaneReason row={row} />
      {row.appOrderOnly && <small>{APP_ORDER_TEXT}</small>}
    </span>
  );
}

export function AccountLane({ row, solo = false }: { row: BrokerRow; solo?: boolean }) {
  const shown = useAccountReveal((state) => isRevealed(state, row.rowId));
  const { keyId } = row;
  return (
    <li className="bk-lane" data-testid="direct-key-row" data-state={row.state} data-link={row.link}>
      {solo ? (
        <span className="bk-lane-from">
          <b>{isDesktopApp() ? LANE_APP_LABEL : LANE_BROWSER_LABEL}</b>
        </span>
      ) : (
        <button type="button" className="bk-lane-from bk-lane-open" aria-label={`${row.alias} ${KEY_MANAGE_ACTION}`} data-opens={detailOpenerKey({ kind: "account", keyId: row.rowId })} onClick={() => openAccountDetail(row.rowId)}>
          <b>{row.alias}</b>
          {row.account !== null && (
            <span className="bk-mono" data-testid="direct-key-account">
              {shown ? fullAccount(row.broker, row.account) : maskedAccount(row.account)}
            </span>
          )}
        </button>
      )}
      {row.link !== "app_only" && <i aria-hidden="true" className="bk-line" data-linked={row.link === "direct" ? "" : undefined} />}
      <LaneTarget row={row} />
      {keyId !== null && (
        <Switch
          className="bk-lane-switch phone:min-h-11"
          ariaLabel={`${row.alias} ${KEY_USE_SWITCH_LABEL}`}
          checked={!row.disabled}
          onChange={(next) => (next ? installedDirectControls()?.resume(keyId) : installedDirectControls()?.keepOff(keyId))}
        />
      )}
    </li>
  );
}
