import { installedDirectControls } from "../../feed/direct/controls";
import { readDirectEnabled } from "../../feed/direct/config";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { detailOpenerKey } from "../../lib/settingsPlace";
import { useSelectionStore } from "../../stores/selection";
import { PlusIcon } from "../../ui/icons";
import { EmptyState } from "../overlay/State";
import { openKeyWizard } from "../../stores/setupWizardOpen";
import { openSystemSettings } from "../system-settings/open";
import { Switch } from "../ui/Switch";
import "../system-settings/broker-tab.css";
import { fullAccount, maskedAccount } from "./accountNumber";
import { isRevealed, useAccountReveal } from "./accountReveal";
import { type BrokerRow, type RowFix, useBrokerRows } from "./brokerRows";
import {
  ACCOUNT_HIDE_ACTION,
  ACCOUNT_SHOW_ACTION,
  APP_ORDER_TEXT,
  CONNECT_ACCOUNT_ACTION,
  ENGINE_UNAVAILABLE_TEXT,
  FIX_ACTION,
  KEY_MANAGE_ACTION,
  IP_MENU_ACTION,
  KEY_USE_SWITCH_LABEL,
  KEYS_TITLE,
  LOADING_TEXT,
  NO_ACCOUNT_TITLE,
  ROW_OK_TEXT,
  SYNC_ACTION,
} from "../../vault-client/directFeedCopy";

const openAccount = (keyId: string) => openSystemSettings({ kind: "account", keyId });
const openIp = () => openSystemSettings({ kind: "ip" });

function AccountRow({ row }: { row: BrokerRow }) {
  const shown = useAccountReveal((state) => isRevealed(state, row.rowId));
  const toggleRow = useAccountReveal((state) => state.toggleRow);
  const { keyId, problem } = row;
  const manageKey = () => openAccount(row.rowId);
  const fixes: Readonly<Record<RowFix, () => void>> = {
    resume: () => keyId !== null && installedDirectControls()?.resume(keyId),
    takeover: () => keyId !== null && installedDirectControls()?.takeover(keyId),
    retry: () => keyId !== null && installedDirectControls()?.retry(keyId),
    ip: openIp,
    key: manageKey,
  };
  const fix = problem?.fix ?? null;
  const tone = problem === null ? (row.state === "app_only" ? undefined : "mint") : row.disabled || fix === null ? undefined : "amber";
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-2 border-b border-line py-1" data-testid="direct-key-row" data-state={row.state}>
      <span aria-hidden="true" className="conn-dot" data-tone={tone} />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
        <span className="text-s text-text-3">{BROKER_GUIDE[row.broker].shortName}</span>
        <span className="min-w-0 truncate text-m font-semibold">{row.alias}</span>
        {row.account !== null && (
          <span className="select-text font-mono text-s text-text-2" data-testid="direct-key-account">
            {shown ? fullAccount(row.broker, row.account) : maskedAccount(row.account)}
          </span>
        )}
        {row.appOrderOnly && <span className="text-s text-text-3">{APP_ORDER_TEXT}</span>}
        {problem !== null ? (
          <span className="text-s text-warning" data-testid="direct-key-state">
            {problem.text}
          </span>
        ) : (
          row.state === "active" && <span className="sr-only" data-testid="direct-key-state">{ROW_OK_TEXT}</span>
        )}
      </span>
      {fix !== null && (
        <button type="button" className="btn btn-sm flex-none phone:min-h-11" aria-label={`${row.alias} ${FIX_ACTION}`} onClick={fixes[fix]}>
          {FIX_ACTION}
        </button>
      )}
      {keyId !== null && (
        <Switch
          className="flex-none phone:min-h-11"
          label={KEY_USE_SWITCH_LABEL}
          ariaLabel={`${row.alias} ${KEY_USE_SWITCH_LABEL}`}
          checked={!row.disabled}
          onChange={(next) => (next ? installedDirectControls()?.resume(keyId) : installedDirectControls()?.keepOff(keyId))}
        />
      )}
      {row.account !== null && (
        <button type="button" className="btn btn-sm flex-none phone:min-h-11" aria-label={`${row.alias} ${shown ? ACCOUNT_HIDE_ACTION : ACCOUNT_SHOW_ACTION}`} onClick={() => toggleRow(row.rowId)}>
          {shown ? ACCOUNT_HIDE_ACTION : ACCOUNT_SHOW_ACTION}
        </button>
      )}
      <button type="button" className="btn btn-sm flex-none phone:min-h-11" aria-label={`${row.alias} ${KEY_MANAGE_ACTION}`} data-opens={detailOpenerKey({ kind: "account", keyId: row.rowId })} onClick={manageKey}>
        {KEY_MANAGE_ACTION}
      </button>
    </li>
  );
}

function HeadActions({ rows }: { rows: readonly BrokerRow[] }) {
  const reveal = useAccountReveal();
  const allShown = rows.every((row) => isRevealed(reveal, row.rowId));
  return (
    <div className="flex flex-wrap items-center gap-2 pb-2" data-testid="direct-head-actions">
      <button type="button" className="btn btn-sm phone:min-h-11" data-opens={detailOpenerKey({ kind: "vault-sync" })} onClick={() => openSystemSettings({ kind: "vault-sync" })}>
        {SYNC_ACTION}
      </button>
      <button type="button" className="btn btn-sm phone:min-h-11" data-opens={detailOpenerKey({ kind: "ip" })} onClick={openIp}>
        {IP_MENU_ACTION}
      </button>
      <button type="button" className="btn btn-sm phone:min-h-11" onClick={() => reveal.setAll(!allShown)}>
        {allShown ? ACCOUNT_HIDE_ACTION : ACCOUNT_SHOW_ACTION}
      </button>
    </div>
  );
}

export function DirectKeysPanel() {
  const enabled = readDirectEnabled();
  const rows = useBrokerRows();
  const engine = useKeyPresenceStore((state) => state.engine);
  const closeDialog = useSelectionStore((state) => state.closeDialog);
  if (!enabled) return null;

  const launchWizard = () => {
    closeDialog();
    openKeyWizard();
  };

  return (
    <section aria-label={KEYS_TITLE} className="flex flex-col" data-testid="direct-keys">
      {engine === "unavailable" && <p role="alert" className="text-m text-danger">{ENGINE_UNAVAILABLE_TEXT}</p>}
      {rows.length > 0 ? (
        <>
          <HeadActions rows={rows} />
          <ul className="flex flex-col">
            {rows.map((row) => (
              <AccountRow key={row.rowId} row={row} />
            ))}
          </ul>
          <button type="button" className="btn-ghost mt-1 flex min-h-11 items-center gap-1 self-start" data-opens={detailOpenerKey({ kind: "account-add" })} onClick={() => openSystemSettings({ kind: "account-add" })}>
            <PlusIcon />
            {CONNECT_ACCOUNT_ACTION}
          </button>
        </>
      ) : engine === "starting" ? (
        <p role="status" className="text-m text-text-3">{LOADING_TEXT}</p>
      ) : (
        <EmptyState title={NO_ACCOUNT_TITLE} action={CONNECT_ACCOUNT_ACTION} onAction={launchWizard} />
      )}
    </section>
  );
}
