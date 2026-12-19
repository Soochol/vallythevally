import { readDirectEnabled } from "../../feed/direct/config";
import { detailOpenerKey } from "../../lib/settingsPlace";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { ChevronIcon, PlusIcon } from "../../ui/icons";
import { Notice } from "../ui/Notice";
import { Switch } from "../ui/Switch";
import { openKeyWizard } from "../../stores/setupWizardOpen";
import { openSystemSettings } from "../system-settings/open";
import "../../vault-client/broker-figures.css";
import { AccountLane, openIpDetail } from "./AccountLane";
import { isRevealed, useAccountReveal } from "./accountReveal";
import { type BrokerRow, useBrokerRows, useSeatTotal } from "./brokerRows";
import { useCheckedIp } from "./checkedIp";
import { useSyncSavedVersion } from "./useSyncSaved";
import {
  ACCOUNT_SHOW_ACTION,
  CONNECT_ACCOUNT_ACTION,
  ENGINE_UNAVAILABLE_TEXT,
  IP_DETAIL_TITLE,
  IP_LINK_HINT,
  IP_UNCHECKED_TEXT,
  KEYS_TITLE,
  LOADING_TEXT,
  NO_ACCOUNT_TITLE,
  SEATS_FIGURE_HINT,
  SEATS_FIGURE_TITLE,
  SYNC_ACTION,
  SYNC_LINK_HINT,
  SYNC_SAVED_TEXT,
} from "../../vault-client/directFeedCopy";

function LinkRow({ opener, title, hint, value, onOpen }: { opener: string; title: string; hint: string; value: string | null; onOpen(): void }) {
  return (
    <button type="button" className="bk-row bk-link" data-opens={opener} onClick={onOpen}>
      <span className="bk-row-text">
        <b>{title}</b>
        <small>{hint}</small>
      </span>
      <span className="bk-row-value">
        {value !== null && <span data-testid={`${opener}-value`}>{value}</span>}
        <span aria-hidden="true" className="bk-chev">
          <ChevronIcon size={16} />
        </span>
      </span>
    </button>
  );
}

function BrokerLinks({ rows }: { rows: readonly BrokerRow[] }) {
  const reveal = useAccountReveal();
  const ip = useCheckedIp((state) => state.ip);
  const savedVersion = useSyncSavedVersion();
  const allShown = rows.every((row) => isRevealed(reveal, row.rowId));
  return (
    <div className="bk-rows" data-testid="direct-broker-links">
      <LinkRow opener="ip" title={IP_DETAIL_TITLE} hint={IP_LINK_HINT} value={ip ?? IP_UNCHECKED_TEXT} onOpen={openIpDetail} />
      <LinkRow opener="vault-sync" title={SYNC_ACTION} hint={SYNC_LINK_HINT} value={savedVersion === null ? null : SYNC_SAVED_TEXT} onOpen={() => openSystemSettings({ kind: "vault-sync" })} />
      <Switch className="bk-row" label={ACCOUNT_SHOW_ACTION} checked={allShown} onChange={reveal.setAll} />
    </div>
  );
}

function SeatsHead({ total, action }: { total: number; action: { label: string; onClick(): void; opener?: string } | null }) {
  return (
    <div className="bk-lanes-top">
      <span className="bk-num" data-off={total === 0 ? "" : undefined} data-testid="direct-seat-total">
        {total}종목
      </span>
      <span className="bk-lanes-title">
        <b>{SEATS_FIGURE_TITLE}</b>
        <small>{SEATS_FIGURE_HINT}</small>
      </span>
      {action !== null && (
        <button type="button" className="btn-primary bk-lanes-add" data-opens={action.opener} onClick={action.onClick}>
          <PlusIcon />
          {action.label}
        </button>
      )}
    </div>
  );
}

export function DirectKeysPanel() {
  const enabled = readDirectEnabled();
  const rows = useBrokerRows();
  const total = useSeatTotal();
  const engine = useKeyPresenceStore((state) => state.engine);
  const closeDialog = useSelectionStore((state) => state.closeDialog);
  if (!enabled) return null;

  const launchWizard = () => {
    closeDialog();
    openKeyWizard();
  };
  const connect = { label: CONNECT_ACCOUNT_ACTION, onClick: () => openSystemSettings({ kind: "account-add" }), opener: detailOpenerKey({ kind: "account-add" }) };

  return (
    <section aria-label={KEYS_TITLE} className="bk-stack" data-testid="direct-keys">
      {engine === "unavailable" && <Notice tone="danger">{ENGINE_UNAVAILABLE_TEXT}</Notice>}
      {rows.length > 0 ? (
        <>
          <div className="bk-fig bk-lanes">
            <SeatsHead total={total} action={connect} />
            <ul className="bk-lane-list">
              {rows.map((row) => (
                <AccountLane key={row.rowId} row={row} />
              ))}
            </ul>
          </div>
          <BrokerLinks rows={rows} />
        </>
      ) : engine === "starting" ? (
        <div className="bk-fig bk-lanes">
          <p role="status" className="bk-lanes-top text-m text-text-3">
            {LOADING_TEXT}
          </p>
        </div>
      ) : (
        <div className="bk-fig bk-lanes">
          <SeatsHead total={0} action={{ label: CONNECT_ACCOUNT_ACTION, onClick: launchWizard }} />
          <p className="bk-lanes-empty text-m text-text-2">{NO_ACCOUNT_TITLE}</p>
        </div>
      )}
    </section>
  );
}
