import { useState } from "react";
import { installedDirectControls } from "../../feed/direct/controls";
import { readDirectEnabled } from "../../feed/direct/config";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import type { VaultLocation } from "../../vault-client/config";
import { PlusIcon } from "../icons";
import { EmptyState } from "../overlay/State";
import { openKeyWizard } from "../setup-wizard/wizardOpen";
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
  KEY_SWITCH_LABEL,
  KEYS_TITLE,
  LOADING_TEXT,
  NO_ACCOUNT_TITLE,
  ROW_OK_TEXT,
  rowMenuLabel,
} from "./copy";
import { IpDialog } from "./IpDialog";
import { useIpDialog } from "./ipDialog";
import { MoreMenu } from "./MoreMenu";
import { VaultDialog, type VaultDialogRequest } from "./VaultDialog";

function AccountRow({ row, open }: { row: BrokerRow; open(request: VaultDialogRequest): void }) {
  const shown = useAccountReveal((state) => isRevealed(state, row.rowId));
  const toggleRow = useAccountReveal((state) => state.toggleRow);
  const showIp = useIpDialog((state) => state.show);
  const { keyId, problem } = row;
  const manageKey = () => open({ kind: "key", broker: row.broker });
  const fixes: Readonly<Record<RowFix, () => void>> = {
    resume: () => keyId !== null && installedDirectControls()?.resume(keyId),
    takeover: () => keyId !== null && installedDirectControls()?.takeover(keyId),
    retry: () => keyId !== null && installedDirectControls()?.retry(keyId),
    ip: showIp,
    key: manageKey,
  };
  const fix = problem?.fix ?? null;
  const tone = problem === null ? (row.state === "app_only" ? undefined : "mint") : row.disabled || fix === null ? undefined : "amber";
  return (
    <li className="flex min-h-11 items-center gap-2 border-b border-line py-1" data-testid="direct-key-row" data-state={row.state}>
      <span aria-hidden="true" className="conn-dot" data-tone={tone} />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
        <span className="text-s text-text-3">{BROKER_GUIDE[row.broker].shortName}</span>
        <span className="min-w-0 truncate text-m font-semibold">{row.alias}</span>
        {row.account !== null && (
          <span className="font-mono text-s text-text-2" data-testid="direct-key-account">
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
      <MoreMenu
        label={rowMenuLabel(row.alias)}
        switchesFirst
        switches={keyId === null ? [] : [{ label: KEY_SWITCH_LABEL, checked: row.disabled, onChange: (next) => (next ? installedDirectControls()?.keepOff(keyId) : installedDirectControls()?.resume(keyId)) }]}
        actions={[
          { label: KEY_MANAGE_ACTION, onSelect: manageKey },
          ...(row.account === null ? [] : [{ label: shown ? ACCOUNT_HIDE_ACTION : ACCOUNT_SHOW_ACTION, onSelect: () => toggleRow(row.rowId) }]),
        ]}
      />
    </li>
  );
}

export function DirectKeysPanel({ vault }: { vault: VaultLocation }) {
  const enabled = readDirectEnabled();
  const rows = useBrokerRows();
  const engine = useKeyPresenceStore((state) => state.engine);
  const closeDialog = useSelectionStore((state) => state.closeDialog);
  const [request, setRequest] = useState<VaultDialogRequest | null>(null);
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
          <ul className="flex flex-col">
            {rows.map((row) => (
              <AccountRow key={row.keyId ?? row.rowId} row={row} open={setRequest} />
            ))}
          </ul>
          <button type="button" className="btn-ghost mt-1 flex min-h-11 items-center gap-1.5 self-start" onClick={() => setRequest({ kind: "add" })}>
            <PlusIcon />
            {CONNECT_ACCOUNT_ACTION}
          </button>
        </>
      ) : engine === "starting" ? (
        <p role="status" className="text-m text-text-3">{LOADING_TEXT}</p>
      ) : (
        <EmptyState title={NO_ACCOUNT_TITLE} action={CONNECT_ACCOUNT_ACTION} onAction={launchWizard} />
      )}
      {request !== null && <VaultDialog vault={vault} request={request} onClose={() => setRequest(null)} />}
      <IpDialog />
    </section>
  );
}
