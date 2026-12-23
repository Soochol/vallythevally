import { brokerOrder } from "../../lib/brokers";
import { detailOpenerKey } from "../../lib/settingsPlace";
import {
  ADD_PICK_BROKER_HINT,
  KEY_RESTORE_ACTION,
  NEW_ACCOUNT_TITLE,
  NO_ACCOUNT_DESC,
  NO_ACCOUNT_RESTORE_HINT,
  SAVED_KEYS_DESC,
  SAVED_KEYS_RECHECK_ACTION,
  SAVED_KEYS_TITLE,
  SAVED_KEYS_UNCHECKED_DESC,
  SAVED_KEYS_UNCHECKED_TITLE,
} from "../../vault-client/directFeedCopy";
import { useSavedKeys } from "../../vault-client/savedKeys";
import { openSystemSettings } from "../system-settings/open";
import { BrokerPickText } from "./BrokerPickText";

function SavedKeysCard() {
  return (
    <div className="bk-grp bk-saved" data-testid="saved-keys">
      <div className="bk-row-text">
        <b>{SAVED_KEYS_TITLE}</b>
        <small>{SAVED_KEYS_DESC}</small>
      </div>
      <button type="button" className="btn-primary" data-opens={detailOpenerKey({ kind: "key-restore" })} onClick={() => openSystemSettings({ kind: "key-restore" })}>
        {KEY_RESTORE_ACTION}
      </button>
    </div>
  );
}

function SavedKeysUnchecked({ busy, onRecheck }: { readonly busy: boolean; readonly onRecheck: () => void }) {
  return (
    <div className="bk-grp bk-saved" data-testid="saved-keys-unchecked">
      <div className="bk-row-text">
        <b>{SAVED_KEYS_UNCHECKED_TITLE}</b>
        <small>{SAVED_KEYS_UNCHECKED_DESC}</small>
      </div>
      <button type="button" className="btn-ghost" disabled={busy} onClick={onRecheck}>
        {SAVED_KEYS_RECHECK_ACTION}
      </button>
    </div>
  );
}

export function NoAccounts() {
  const { state, rechecking, recheck } = useSavedKeys();
  const saved = state === "saved";
  return (
    <>
      {saved && <SavedKeysCard />}
      {state === "failed" && <SavedKeysUnchecked busy={rechecking} onRecheck={recheck} />}
      <div className="bk-grp bk-empty">
        <b>{saved ? NEW_ACCOUNT_TITLE : ADD_PICK_BROKER_HINT}</b>
        <p>{NO_ACCOUNT_DESC}</p>
        <div className="bk-pick" role="group" aria-label="증권사">
          {brokerOrder().map((broker) => (
            <button
              key={broker}
              type="button"
              className="bk-pick-btn"
              data-opens={detailOpenerKey({ kind: "account-add", broker })}
              onClick={() => openSystemSettings({ kind: "account-add", broker })}
            >
              <BrokerPickText broker={broker} />
            </button>
          ))}
        </div>
      </div>
      {state === "none" && <p className="bk-note">{NO_ACCOUNT_RESTORE_HINT}</p>}
    </>
  );
}
