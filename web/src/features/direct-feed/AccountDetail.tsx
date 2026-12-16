import { menuOfDetail } from "../../lib/settingsPlace";
import { useSelectionStore } from "../../stores/selection";
import type { VaultLocation } from "../../vault-client/config";
import {
  ACCOUNT_HIDE_ACTION,
  ACCOUNT_SHOW_ACTION,
  ACCOUNT_UNKNOWN_TEXT,
  KEY_REMOVED_TOAST,
  KEY_REPLACED_TOAST,
  KEYS_SECTION_TITLE,
  REVEAL_HIDE_ACTION,
  REVEAL_SHOW_ACTION,
} from "../../vault-client/directFeedCopy";
import { openSystemSettings } from "../system-settings/open";
import "../../vault-client/broker-figures.css";
import { AccountLane } from "./AccountLane";
import { fullAccount, maskedAccount } from "./accountNumber";
import { isRevealed, useAccountReveal } from "./accountReveal";
import { useBrokerRows } from "./brokerRows";
import { useLeaveWithoutKeys } from "./useLeaveWithoutKeys";
import { VaultDetailFrame } from "./VaultDetailFrame";

function backToBroker(toast: string) {
  openSystemSettings(menuOfDetail.account);
  useSelectionStore.getState().showToast(toast);
}

export function AccountDetail({ vault, keyId }: { vault: VaultLocation; keyId: string }) {
  useLeaveWithoutKeys("account", keyId);
  const row = useBrokerRows().find((candidate) => candidate.rowId === keyId) ?? null;
  const shown = useAccountReveal((state) => isRevealed(state, keyId));
  const toggleRow = useAccountReveal((state) => state.toggleRow);
  if (row === null) return null;
  return (
    <div className="bk-stack">
      <div className="bk-fig bk-lanes">
        <div className="bk-lanes-top">
          {row.account === null ? (
            <span className="bk-num bk-mono" data-off="">
              {ACCOUNT_UNKNOWN_TEXT}
            </span>
          ) : (
            <>
              <span className="bk-num bk-mono" data-testid="direct-key-account">
                {shown ? fullAccount(row.broker, row.account) : maskedAccount(row.account)}
              </span>
              <button type="button" className="btn-ghost btn-sm bk-lanes-add" aria-label={shown ? ACCOUNT_HIDE_ACTION : ACCOUNT_SHOW_ACTION} onClick={() => toggleRow(keyId)}>
                {shown ? REVEAL_HIDE_ACTION : REVEAL_SHOW_ACTION}
              </button>
            </>
          )}
        </div>
        <ul className="bk-lane-list">
          <AccountLane row={row} solo />
        </ul>
      </div>
      <section aria-labelledby="bk-keys-title" className="bk-keys">
        <h3 id="bk-keys-title">{KEYS_SECTION_TITLE}</h3>
        <VaultDetailFrame vault={vault} view={{ kind: "key", key: keyId }} onKeySaved={() => backToBroker(KEY_REPLACED_TOAST)} onKeyRemoved={() => backToBroker(KEY_REMOVED_TOAST)} />
      </section>
    </div>
  );
}
