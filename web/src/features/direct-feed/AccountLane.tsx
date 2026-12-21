import { installedDirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { isDesktopApp } from "../../shell";
import {
  APP_ORDER_TEXT,
  KEY_USE_SWITCH_LABEL,
  LANE_APP_LABEL,
  LANE_BROWSER_LABEL,
  LANE_RELAY_LABEL,
  laneDirectLabel,
} from "../../vault-client/directFeedCopy";
import { Switch } from "../ui/Switch";
import type { BrokerRow } from "./brokerRows";
import { fixOf } from "./rowActions";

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

export function AccountLane({ row }: { row: BrokerRow }) {
  const { keyId } = row;
  return (
    <li className="bk-lane" data-testid="direct-key-row" data-state={row.state} data-link={row.link}>
      <span className="bk-lane-from">
        <b>{isDesktopApp() ? LANE_APP_LABEL : LANE_BROWSER_LABEL}</b>
      </span>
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
